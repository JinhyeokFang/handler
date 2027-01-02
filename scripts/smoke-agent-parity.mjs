import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import net from "node:net";
import { basename, dirname, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import Ajv from "ajv";
import Ajv2020 from "ajv/dist/2020.js";
import { DAEMON_STRIPPED_ENV_KEYS } from "@handler/shared";
import { ownHome } from "./own-home.mjs";
import { root, testEnv } from "./test-env.mjs";

const { home, configDir } = await testEnv("smoke-agent-parity");
const fixtures = join(root, "scripts/fixtures/agents");
const { features, agents } = JSON.parse(readFileSync(join(fixtures, "parity.json"), "utf8"));
const only = process.argv.slice(2);
const sock = join(configDir, "handler.sock");
const bin = join(home, "fake-bin");
const logs = join(home, "logs");
for (const dir of [bin, logs, configDir]) mkdirSync(dir, { recursive: true });

const FAKES = { codex: "codex.mjs", pi: "pi.mjs" };
const COMMANDS = { cursor: "cursor-agent", kiro: "kiro-cli", amp: "amp-acp", letta: "letta-acp" };

function install(agent, command, settings) {
  const values = { FAKE_AGENT: agent, FAKE_AGENT_LOG: join(logs, `${agent}.jsonl`), FAKE_AGENT_HOME: home, ...settings };
  const given = Object.entries(values).map(([key, value]) => `${key}='${value}'`).join(" ");
  writeFileSync(join(bin, command), `#!/bin/sh\nexec env ${given} '${process.execPath}' '${join(fixtures, FAKES[agent] ?? "acp.mjs")}' "$@"\n`, { mode: 0o755 });
}

let failed = 0;
let passed = 0;
function check(name, ok, detail = "") {
  if (ok) passed += 1;
  else failed += 1;
  if (!ok || process.env.SHOW_ALL) console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail && !ok ? ` — ${String(detail).slice(0, 500)}` : ""}`);
}

const env = ownHome(home, { HANDLER_CONFIG_DIR: configDir, HANDLER_SOCKET_PATH: sock, PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin:/usr/sbin:/sbin`, SHELL: "/bin/bash", TERM: "xterm-256color", USER: process.env.USER, TMPDIR: process.env.TMPDIR });
for (const key of DAEMON_STRIPPED_ENV_KEYS) delete env[key];
writeFileSync(join(configDir, "config.toml"), "onboarding = false\n");

async function call(method, params = {}) {
  return await new Promise((resolve, reject) => {
    const socket = net.createConnection(sock, () => socket.write(`${JSON.stringify({ id: "smoke", method, params })}\n`));
    let text = "";
    socket.on("data", (data) => {
      text += data;
      if (!text.includes("\n")) return;
      socket.end();
      resolve(JSON.parse(text.slice(0, text.indexOf("\n"))));
    });
    socket.on("error", reject);
  });
}

async function ask(method, params) {
  const { result, error } = await call(method, params);
  if (error) throw new Error(`${method}: ${error.code} ${error.message}`);
  return result;
}

async function until(what, look, ms = 12000) {
  const deadline = Date.now() + ms;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > deadline) throw new Error(`didn't happen: ${what}`);
    await sleep(40);
  }
}

let turnstile = Promise.resolve();
function alone(work) {
  const done = turnstile.then(work);
  turnstile = done.catch(() => undefined);
  return done;
}

const textOf = (content) => (typeof content === "string" ? content : (content ?? []).map((block) => block.text ?? "").join("\n"));

class Pane {
  constructor(agent, id, folder) {
    Object.assign(this, { agent, id, folder });
  }

  static async open(agent, folder, extra = {}) {
    const { pane } = await ask("agent.ui.open", { agent, placement: "tab", cwd: folder, focus: false, ...extra });
    const made = new Pane(agent, pane.pane_id, folder);
    await made.idle();
    return made;
  }

  ask(method, params = {}) {
    return ask(`agent.ui.${method}`, { pane_id: this.id, ...params });
  }

  call(method, params = {}) {
    return call(`agent.ui.${method}`, { pane_id: this.id, ...params });
  }

  history() {
    return this.ask("history");
  }

  async state() {
    return (await this.history()).state;
  }

  idle() {
    return until(`${this.agent} is idle`, async () => {
      const { state } = await this.history();
      if (state.status === "exited") throw new Error(`${this.agent} ended: ${state.error}`);
      return state.status === "idle" && state.queued.length === 0;
    });
  }

  async messages() {
    return (await this.history()).messages.map(({ message }) => message);
  }

  async answers() {
    return (await this.messages()).filter(({ type, parent_tool_use_id: parent }) => type === "assistant" && !parent).map(({ message }) => textOf(message.content.filter(({ type }) => type === "text"))).join("\n");
  }

  async send(text, extra = {}) {
    const before = (await this.history()).messages.length;
    await this.ask("send", { text, ...extra });
    await until(`${this.agent} took "${text}"`, async () => (await this.history()).messages.length > before);
  }

  async say(text, extra = {}) {
    await this.send(text, extra);
    await this.idle();
    return await this.answers();
  }

  card() {
    return until(`${this.agent} asks`, async () => (await this.history()).requests[0]);
  }

  async respond(request, kind, extra = {}) {
    const choice = (request.choices?.find((item) => item.kind === kind) ?? request.choices?.find((item) => item.kind === "choice" && item.name === (kind.startsWith("allow") ? "Allow" : "Block")))?.id;
    await this.ask("respond", { request_id: request.id, result: { behavior: kind.startsWith("allow") ? "allow" : "deny", ...(choice ? { choice } : {}), ...extra } });
  }

  async told() {
    return (await this.messages()).filter(({ type, message, parent_tool_use_id: parent }) => type === "user" && !parent && !(Array.isArray(message.content) && message.content.some((block) => block.type === "tool_result")) && !/^\[Request interrupted/.test(textOf(message.content))).map(({ message }) => `${textOf(message.content)}${Array.isArray(message.content) ? message.content.filter((block) => block.type === "image").map(({ source }) => ` [${source.data.length}]`).join("") : ""}`);
  }

  async knows(text) {
    const answers = await this.say("recall it");
    return answers.slice(answers.lastIndexOf("[knows ")).includes(text);
  }

  async uuidOf(text) {
    return (await this.messages()).find(({ type, message }) => type === "user" && textOf(message.content) === text)?.uuid;
  }

  async used(name) {
    return (await this.messages()).some(({ type, message }) => type === "assistant" && message.content.some((block) => block.type === "tool_use" && block.name === name));
  }
}

const FLAGS = { steer: "steer", plan: "plan", pictures: "images", mcp: "mcp", mcp_login: "mcpSignIn", background: "tasks", resume: "resume", sessions: "sessions", rewind: "rewind", rewind_files: "rewindFiles", fork: "fork", fork_at: "forkAt", compact: "compact", limits: "limits", limit_continue: "limit", aside: "aside", report: "aside", add_dir: "addFolder", move: "move", remote: "remote", accounts: "profiles" };
const PICTURE = { media_type: "image/png", data: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" };
function keepFile(folder, files) {
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(home, folder, name)), { recursive: true });
    writeFileSync(join(home, folder, name), content);
  }
}
const note = (pane) => join(pane.folder, "note.txt");

async function rewindsWhole({ agent, folder }) {
  const fresh = await Pane.open(agent, folder);
  await fresh.send("slow middle");
  await sleep(150);
  await fresh.ask("send", { text: "look left" });
  await fresh.idle();
  await fresh.ask("rewind", { user_message_uuid: await fresh.uuidOf("look left"), mode: "conversation", text: "slow is over", typed: true });
  await fresh.ask("interrupt");
  await fresh.idle();
  const told = (await fresh.told()).join("|");
  return told === (agent === "pi" ? "slow middle|slow is over" : "slow middle\nslow is over");
}

const DOES = {
  open: async (pane) => (await pane.state()).agent === pane.agent,
  async login(pane) {
    writeFileSync(join(home, `signed-out-${pane.agent}`), "");
    const { pane: made } = await ask("agent.ui.open", { agent: pane.agent, placement: "tab", cwd: pane.folder, focus: false });
    const fresh = new Pane(pane.agent, made.pane_id, pane.folder);
    if (pane.agent === "codex") {
      const told = await until("the way to sign in", async () => (await fresh.state()).error);
      rmSync(join(home, "signed-out-codex"));
      await fresh.ask("resume", {});
      await fresh.idle();
      return /codex login/.test(told) && /signed in now/.test(await fresh.say("signed in now"));
    }
    const card = await fresh.card();
    await fresh.ask("respond", { request_id: card.id, result: { behavior: "allow", choice: card.choices[0].id } });
    await fresh.idle();
    return card.tool_name === "Login" && !existsSync(join(home, `signed-out-${pane.agent}`)) && /signed in now/.test(await fresh.say("signed in now"));
  },
  async send(pane) {
    await pane.send("slow first");
    await pane.ask("send", { text: "second one", priority: "later" });
    const waited = (await pane.state()).queued.length === 1;
    await pane.ask("interrupt");
    await pane.idle();
    return waited && /second one/.test(await pane.answers());
  },
  async steer(pane) {
    await pane.send("slow work");
    await sleep(150);
    await pane.ask("send", { text: "look left" });
    await pane.idle();
    const heard = /\[also [^\]]*look left\]/.test(await pane.answers());
    if (pane.agent !== "agy") return heard;
    await pane.send("slow refusal");
    await sleep(150);
    await pane.ask("send", { text: "refuse me" });
    const kept = await until("it waits", async () => (await pane.state()).queued.length === 1);
    await pane.ask("interrupt");
    await pane.idle();
    return heard && kept && /: refuse me/.test(await pane.answers());
  },
  async stop(pane) {
    await pane.send("slow again");
    await pane.ask("interrupt");
    await pane.idle();
    return (await pane.messages()).some(({ type, message }) => type === "user" && /interrupted/.test(textOf(message.content)));
  },
  async answer(pane) {
    await pane.say("think first");
    return (await pane.messages()).some(({ type, message }) => type === "assistant" && message.content.some((block) => block.type === "thinking")) && /think first/.test(await pane.answers());
  },
  async approve(pane) {
    writeFileSync(note(pane), "first\nsecond\n");
    await pane.send("edit it");
    await pane.respond(await pane.card(), "allow");
    await pane.idle();
    return readFileSync(note(pane), "utf8") === "first\nchanged\n";
  },
  async tools(pane) {
    writeFileSync(note(pane), "first\nsecond\n");
    await pane.send("edit it");
    await pane.respond(await pane.card(), "allow");
    await pane.idle();
    return await pane.used("Edit");
  },
  async changes(pane) {
    return (await pane.messages()).some(({ tool_use_result: result }) => result?.structuredPatch?.some(({ lines }) => lines.includes("+changed")));
  },
  async approve_always(pane) {
    await pane.send("edit more");
    const card = await pane.card();
    const offered = card.choices.some(({ kind }) => kind === "allow_always");
    await pane.respond(card, "allow_always");
    await pane.idle();
    return offered;
  },
  async deny_say(pane) {
    const fresh = await Pane.open(pane.agent, pane.folder);
    writeFileSync(note(pane), "first\nsecond\n");
    await fresh.send("edit it");
    await fresh.respond(await fresh.card(), "deny", { message: "use the other file" });
    await until("the words arrive", async () => /use the other file/.test(await fresh.answers()));
    await fresh.idle();
    if (pane.agent === "codex") {
      await fresh.send("edit again");
      await fresh.respond(await fresh.card(), "stop", { message: "do something else" });
      await until("the words arrive after stopping", async () => /: do something else/.test(await fresh.answers()));
      await fresh.idle();
    }
    return readFileSync(note(pane), "utf8").includes("second");
  },
  async modes(pane) {
    const { modes, permission_mode: before } = await pane.state();
    const next = modes.find(({ id }) => id !== before).id;
    await pane.ask("set_permission_mode", { mode: next });
    const changed = (await pane.state()).permission_mode === next;
    await pane.ask("set_permission_mode", { mode: before });
    return changed;
  },
  async plan(pane) {
    const { plan_mode: plan, permission_mode: before } = await pane.state();
    await pane.ask("set_permission_mode", { mode: plan });
    await pane.send("propose it");
    const proposes = pane.agent === "codex" || ACP_PROFILES[profileFor(pane.agent)].planExit;
    if (proposes) {
      const card = await pane.card();
      if (card.tool_name !== "ExitPlanMode" || !/The plan/.test(card.input.plan)) return false;
      await pane.respond(card, "allow");
    }
    await pane.idle();
    const after = (await pane.state()).permission_mode;
    await pane.ask("set_permission_mode", { mode: before });
    return proposes ? after !== plan : after === plan;
  },
  async question(pane) {
    await pane.send(FAKES[pane.agent] ? "choose one" : "form please");
    const card = await pane.card();
    if (card.kind === "elicitation") await pane.ask("respond", { request_id: card.id, result: { action: "accept", content: { name: "Ann" } } });
    else if (pane.agent === "pi") await pane.ask("respond", { request_id: card.id, result: { choice: card.choices.find(({ name }) => name === "Blue").id } });
    else await pane.ask("respond", { request_id: card.id, result: { behavior: "allow", updatedInput: { ...card.input, answers: { [card.input.questions[0].question]: "Blue" } } } });
    await pane.idle();
    return /You chose Blue|Form: accept Ann/.test(await pane.answers());
  },
  async model(pane) {
    const { models } = await pane.ask("commands");
    const { model } = await pane.state();
    const other = models.find(({ value }) => value !== model).value;
    await pane.ask("set_model", { model: other });
    return (await pane.say("which model")).includes(other);
  },
  async effort(pane) {
    const { efforts, effort } = await pane.state();
    const other = efforts.find((value) => value !== effort);
    await pane.ask("set_effort", { effort: other });
    return (await pane.state()).effort === other;
  },
  pictures: async (pane) => /image\]/.test(await pane.say("see this", { images: [PICTURE] })),
  async mentions(pane) {
    writeFileSync(note(pane), "first\nsecond\n");
    return (pane.agent === "pi" ? /read @note\.txt/ : /\[file note\.txt\]/).test(await pane.say("read @note.txt"));
  },
  async commands(pane) {
    const { commands } = await pane.ask("commands");
    if (commands.length < 2) return false;
    const { name } = commands.find((command) => !/^(clear|compact|compress)$/.test(command.name));
    const fresh = await Pane.open(pane.agent, pane.folder);
    const answer = await fresh.say(`/${name}`);
    if (!answer.includes(`: /${name}`)) throw new Error(answer.slice(0, 300));
    return true;
  },
  async mcp(pane) {
    const servers = async () => (await ask("mcp.list", { pane_id: pane.id })).servers;
    const before = (await servers()).find(({ name }) => name === "files");
    await ask("mcp.toggle", { pane_id: pane.id, name: "files", enabled: false });
    const after = (await servers()).find(({ name }) => name === "files");
    return before.status === "connected" && before.tools.length === 1 && after.status === "disabled";
  },
  async mcp_login(pane) {
    const { url } = await ask("mcp.sign_in", { pane_id: pane.id, name: "tracker" });
    await until("signed in", async () => (await ask("mcp.list", { pane_id: pane.id })).servers.find(({ name }) => name === "tracker").status === "connected");
    return url === null || url.startsWith("https://");
  },
  async plan_list(pane) {
    await pane.say("list the steps");
    return (await pane.history()).work.plan.length === 2;
  },
  async subagents(pane) {
    await pane.send("delegate it");
    await until("the child ends", async () => {
      const { requests, state } = await pane.history();
      if (requests[0]) await pane.respond(requests[0], "allow");
      return state.status === "idle";
    });
    const messages = await pane.messages();
    const inside = messages.filter(({ parent_tool_use_id: parent }) => parent);
    const calls = messages.flatMap(({ type, message }) => (type === "assistant" ? message.content.filter((block) => block.type === "tool_use") : []));
    return inside.length > 0 && inside.every(({ parent_tool_use_id: parent }) => calls.some(({ id }) => id === parent));
  },
  async background(pane) {
    await pane.say("background it");
    const [task] = await until("the background task", async () => ((await pane.history()).work.tasks.length > 0 ? (await pane.history()).work.tasks : null));
    await pane.ask("control", { op: "stopTask", args: [task.id] });
    await until("it stops", async () => (await pane.state()).background.length === 0);
    return task.command === "sleep 600" && task.can_stop;
  },
  async resume(pane) {
    const fresh = await Pane.open(pane.agent, pane.folder);
    await fresh.say("remember this");
    const { features: can } = await fresh.state();
    if (can.images) await fresh.say("see this", { images: [PICTURE] });
    await fresh.send("slow work");
    if (can.steer) {
      await sleep(150);
      await fresh.ask("send", { text: "look left" });
      await fresh.idle();
      await fresh.send("slow again");
    }
    await fresh.ask("interrupt");
    await fresh.idle();
    await fresh.say("right after");
    const told = await fresh.told();
    const { pane: info } = await ask("pane.get", { pane_id: fresh.id });
    const { pane: back } = await alone(async () => {
      await ask("tab.close", { tab_id: info.tab_id });
      return await ask("tab.reopen", {});
    });
    const again = new Pane(pane.agent, back.pane_id, pane.folder);
    await again.idle();
    const back2 = await again.told();
    if (back2.join("\n") !== told.join("\n")) throw new Error(`before: ${told.join(" / ")} — after: ${back2.join(" / ")}`);
    return /remember this/.test(await again.answers()) && /and now/.test(await again.say("and now"));
  },
  async sessions(pane) {
    const talk = [{ sessionId: "past-1", kind: "main", messages: [{ type: "user", content: "an old question" }] }, { cwd: pane.folder, prompt: "an old question" }];
    if (pane.agent === "gemini") keepFile(".gemini/tmp/project", { ".project_root": pane.folder, "chats/session-past-1.json": JSON.stringify(talk[0]) });
    if (pane.agent === "cline") keepFile(".cline/data/sessions/past-1", { "past-1.messages.json": JSON.stringify({ messages: [{ role: "user", content: "an old question" }] }), "past-1.json": JSON.stringify(talk[1]) });
    if (pane.agent === "pi") keepFile(".pi/agent/sessions/project", { "2027_past-1.jsonl": [{ type: "session", id: "past-1", cwd: pane.folder }, { type: "message", message: { role: "user", content: "an old question" } }].map((line) => JSON.stringify(line)).join("\n") });
    return (await pane.ask("sessions")).sessions.length > 0;
  },
  async rewind(pane) {
    const fresh = await Pane.open(pane.agent, pane.folder);
    await fresh.say("keep me");
    const { features: can } = await fresh.state();
    if (can.steer) {
      await fresh.send("slow middle");
      await sleep(150);
      await fresh.ask("send", { text: "look left" });
      await fresh.idle();
    }
    if (can.compact) await fresh.say("/compact");
    await fresh.say("drop me");
    await fresh.ask("rewind", { user_message_uuid: await fresh.uuidOf("drop me"), mode: "conversation", text: "instead", typed: true });
    await until("the new words", async () => /: instead/.test(await fresh.answers()));
    await fresh.idle();
    const answers = await fresh.answers();
    if (!/keep me/.test(answers) || /drop me/.test(answers) || !(await fresh.knows("keep me")) || (await fresh.knows("drop me"))) throw new Error((await fresh.told()).join(" / ") + " — " + (await fresh.answers()).split("\n").slice(-3).join(" / "));
    if (!can.steer) return true;
    await fresh.ask("rewind", { user_message_uuid: await fresh.uuidOf("look left"), mode: "conversation" });
    await fresh.idle();
    const shown = (await fresh.told()).join("\n");
    return !/look left|instead/.test(shown) && /keep me/.test(shown) && /slow middle/.test(shown) === (pane.agent === "pi") && !(await fresh.knows("look left")) && (await rewindsWhole(pane));
  },
  async rewind_files(pane) {
    const fresh = await Pane.open(pane.agent, pane.folder);
    const content = () => readFileSync(note(pane), "utf8");
    writeFileSync(note(pane), "first\nsecond\n");
    await fresh.say("keep me");
    await fresh.send("edit it");
    await fresh.respond(await fresh.card(), "allow");
    await fresh.idle();
    await fresh.say("drop me");
    const user_message_uuid = await fresh.uuidOf("edit it");
    const { can_restore_code: can } = await fresh.ask("rewind_info", { user_message_uuid });
    const changed = content();
    await fresh.ask("rewind", { user_message_uuid, mode: "code" });
    const onlyFiles = content() === "first\nsecond\n" && (await fresh.told()).join() === "keep me,edit it,drop me" && (await fresh.knows("drop me"));
    writeFileSync(note(pane), changed);
    await fresh.ask("rewind", { user_message_uuid, mode: "conversation" });
    const onlyTalk = content() === changed && (await fresh.told()).join() === "keep me" && !(await fresh.knows("edit it"));
    if (!onlyFiles || !onlyTalk) throw new Error(`files ${onlyFiles}, talk ${onlyTalk}: ${(await fresh.told()).join(" / ")}`);
    return can === true && changed.includes("changed");
  },
  async fork(pane) {
    const { pane: made, session_id: id, source_session_id: from } = await pane.ask("fork", { placement: "tab", focus: false });
    const copy = new Pane(pane.agent, made.pane_id, pane.folder);
    await copy.idle();
    await copy.ask("resume", { session_id: id, fork_session: true });
    await copy.idle();
    const { session_id: branched } = await copy.state();
    return id !== from && branched !== id && /think first/.test(await copy.answers()) && /on the branch/.test(await copy.say("on the branch"));
  },
  async fork_at(pane) {
    const fresh = await Pane.open(pane.agent, pane.folder);
    await fresh.say("one here");
    await fresh.say("two here");
    const { pane: made } = await fresh.ask("fork", { placement: "tab", focus: false, message_uuid: await fresh.uuidOf("two here") });
    const copy = new Pane(pane.agent, made.pane_id, pane.folder);
    await copy.idle();
    const answers = await copy.answers();
    return /one here/.test(answers) && !/two here/.test(answers) && (await copy.history()).opening_draft === "two here";
  },
  async compact(pane) {
    const { commands } = await pane.ask("commands");
    if (!commands.some(({ name }) => name === "compact")) return false;
    await pane.say("/compact");
    return (await pane.messages()).some(({ subtype }) => subtype === "compact_boundary");
  },
  context: async (pane) => (await pane.messages()).some(({ type, modelUsage }) => type === "result" && Object.values(modelUsage ?? {}).some(({ contextWindow }) => contextWindow > 0)),
  cost: async (pane) => (await pane.messages()).some(({ type, total_cost_usd: cost }) => type === "result" && cost > 0),
  limits: async (pane) => (await pane.ask("rate_limits")).windows.five_hour?.used_percentage > 0,
  async limit_continue(pane) {
    const fresh = await Pane.open(pane.agent, pane.folder);
    await fresh.send("exhaust it");
    const limit = await until("the limit", async () => (await fresh.state()).limit);
    await until("it goes on", async () => (await fresh.state()).limit === null && (await fresh.state()).status === "idle", 60000);
    return limit.resume === true && limit.resets_at > 0 && (await fresh.answers()).length > 0;
  },
  async accounts(pane) {
    await pane.ask("set_profile", { profile: "second" });
    await pane.idle();
    const { profile } = await pane.state();
    await pane.ask("set_profile", { profile: "default" });
    await pane.idle();
    return profile === "second" && /still/.test(await pane.say("still there"));
  },
  async instructions(pane) {
    const { memory } = await pane.ask("settings");
    const own = memory.find(({ path, writable }) => writable && path.startsWith(pane.folder));
    await pane.ask("write_file", { path: own.path, content: "# Rules\n" });
    return readFileSync(own.path, "utf8") === "# Rules\n" && (await pane.ask("read_file", { path: own.path })).exists;
  },
  async config(pane) {
    const { configs } = await pane.ask("settings");
    const refused = await pane.call("write_file", { path: join(home, "elsewhere.txt"), content: "x" });
    return configs.length > 0 && configs.every(({ path }) => path.startsWith(home)) && refused.error?.code === "invalid_request";
  },
  async team_rules(pane) {
    return /rules by system prompt|Always answer politely/.test(readFileSync(join(logs, `${pane.agent}.jsonl`), "utf8"));
  },
  async aside(pane) {
    const before = (await pane.history()).messages.length;
    const { answer } = await pane.ask("btw", { question: "what is this" });
    return /what is this/.test(answer) && (await pane.history()).messages.length === before;
  },
  async report(pane) {
    const { path } = await pane.ask("report");
    return readFileSync(path, "utf8").length > 0;
  },
  async add_dir(pane) {
    const extra = join(home, "extra-place");
    mkdirSync(extra, { recursive: true });
    await pane.ask("add_dir", { path: extra });
    await pane.idle();
    return /\[folders [^\]]*extra-place/.test(await pane.say("see the folders"));
  },
  async move(pane) {
    const next = join(home, "moved-place");
    mkdirSync(next, { recursive: true });
    await pane.ask("cd", { path: next, trust: true });
    const answers = await pane.say("where now");
    await pane.ask("cd", { path: pane.folder, trust: true });
    return /\[in moved-place\]/.test(answers);
  },
  async remote(pane) {
    await pane.ask("remote", { enabled: true });
    const remote = await until("connected", async () => {
      const { remote: now } = await pane.state();
      return now.status === "on" ? now : null;
    });
    await pane.ask("remote", { enabled: false });
    return remote.status === "on" && remote.code === "ABCD-EFGH" && (await pane.state()).remote.status === "off";
  },
};

const { ACP_PROFILES } = await import("./fixtures/agents/profiles.mjs");
const profileFor = (agent) => (ACP_PROFILES[agent] ? agent : "minimal");

function offered({ features: given, modes, efforts }, models, feature) {
  if (feature === "modes") return modes.length > 0;
  if (feature === "effort") return efforts.length > 0;
  if (feature === "model") return models.length > 0;
  return FLAGS[feature] ? given[FLAGS[feature]] === true : false;
}

async function walk(agent, row) {
  const folder = join(home, "work", agent);
  mkdirSync(folder, { recursive: true });
  let pane;
  try {
    pane = await Pane.open(agent, realpathSync(folder));
  } catch (err) {
    return check(`${agent}: opens`, false, err.message);
  }
  opened.push(pane);
  const first = await pane.history();
  const { models } = await pane.ask("commands");
  for (const [feature, title] of features) {
    const expected = row[feature];
    if (expected === "unknown") continue;
    if (expected === "todo") check(`${agent}: ${feature} (${title})`, false, "the table says Handler doesn't do it yet");
    else if (expected === "none") check(`${agent}: ${feature} is not offered`, !offered(first.state, models, feature));
    else {
      try {
        const shown = !FLAGS[feature] || offered(first.state, models, feature);
        check(`${agent}: ${feature} (${title})`, shown && (await DOES[feature](pane)) === true, shown ? "" : "the button is hidden");
      } catch (err) {
        check(`${agent}: ${feature} (${title})`, false, err.message);
        await pane.call("interrupt");
        for (const { id } of (await pane.history()).requests) await pane.call("respond", { request_id: id, result: { behavior: "deny", action: "cancel" } });
        await pane.idle().catch(() => undefined);
      }
    }
  }
}

function validators() {
  const read = (name) => JSON.parse(readFileSync(join(fixtures, "specs", name), "utf8"));
  const options = { strict: false, allErrors: false, validateFormats: false, logger: false };
  const acp = new Ajv2020(options).addSchema(read("acp.json"), "acp");
  const spec = read("codex.json");
  const codex = new Ajv(options);
  for (const key of Object.keys(spec)) codex.addSchema(spec[key], key);
  const part = (name) => acp.compile({ $ref: `acp#/$defs/${name}` });
  return { acp: { client: part("ClientRequest") && part("InitializeRequest"), part }, codex: (key) => codex.getSchema(key) };
}

const ACP_PARTS = { initialize: "InitializeRequest", "session/new": "NewSessionRequest", "session/load": "LoadSessionRequest", "session/resume": "ResumeSessionRequest", "session/fork": "ForkSessionRequest", "session/list": "ListSessionsRequest", "session/delete": "DeleteSessionRequest", "session/close": "CloseSessionRequest", "session/prompt": "PromptRequest", "session/cancel": "CancelNotification", "session/set_mode": "SetSessionModeRequest", "session/set_config_option": "SetSessionConfigOptionRequest", "session/update": "SessionNotification", "session/request_permission": "RequestPermissionRequest", "elicitation/create": "CreateElicitationRequest" };
const CODEX_EXPERIMENTAL = /^(collaborationMode|remoteControl|thread\/backgroundTerminals)\//;

function checkWire(agent) {
  const path = join(logs, `${agent}.jsonl`);
  if (!existsSync(path) || agent === "pi") return;
  const records = readFileSync(path, "utf8").trim().split("\n").map((line) => JSON.parse(line)).filter(({ record }) => record.method);
  const { acp, codex } = validators();
  const made = new Map();
  let wrong = null;
  let count = 0;
  for (const { from, record } of records) {
    let test;
    if (agent === "codex") {
      if (CODEX_EXPERIMENTAL.test(record.method) || (from === "client" && record.id === undefined)) continue;
      test = codex(from === "client" ? "client" : record.id === undefined ? "notification" : "request");
    } else {
      const name = ACP_PARTS[record.method];
      if (!name) continue;
      if (!made.has(name)) made.set(name, acp.part(name));
      test = made.get(name);
    }
    count += 1;
    if (!test(agent === "codex" ? record : record.params) && !wrong) wrong = `${from} ${record.method}: ${JSON.stringify(test.errors[0])} ${JSON.stringify(record).slice(0, 300)}`;
  }
  check(`${agent}: ${count} messages fit the public schema`, wrong === null && count > 0, wrong);
}

let daemon;
const opened = [];
async function startDaemon() {
  daemon = spawn(process.execPath, [join(root, "packages/daemon/dist/main.js")], { env, stdio: ["ignore", "ignore", process.env.SHOW_ALL ? "inherit" : "ignore"] });
  await until("daemon", async () => existsSync(sock) && (await call("ping").catch(() => null)));
}

const wanted = Object.entries(agents).filter(([agent]) => only.length === 0 || only.includes(agent));
for (const [agent] of wanted) install(agent, COMMANDS[agent] ?? agent, FAKES[agent] ? {} : { FAKE_PROFILE: profileFor(agent) });

try {
  await startDaemon();
  await ask("plugin.link", { path: join(fixtures, "plugin") });
  const { workspace } = await ask("workspace.create", { cwd: home, focus: true });
  await ask("workspace.update_settings", { workspace_id: workspace.workspace_id, settings: { instructions: "Always answer politely" } });
  await Promise.all(wanted.map(([agent, row]) => walk(agent, row)));
  await ask("workspace.update_settings", { workspace_id: workspace.workspace_id, settings: { instructions: "Always answer in verse" } });
  await Promise.all(opened.map(async (pane) => {
    const told = await pane.say("after the change").catch((err) => err.message);
    const again = (await pane.say("once more").catch((err) => err.message)).split("once more").length;
    check(`${pane.agent}: changed workspace instructions reach an open pane once`, told.split("Always answer in verse").length === 2 && again > 1 && (await pane.answers()).split("Always answer in verse").length === 2, told.slice(-400));
  }));
  for (const [agent] of wanted) checkWire(agent);

  if (only.length === 0 || only.includes("adapts")) {
    for (const [profile, expected] of [["minimal", false], ["full", true]]) {
      install("cursor", COMMANDS.cursor, { FAKE_PROFILE: profile });
      const folder = join(home, "work", profile);
      mkdirSync(folder, { recursive: true });
      const pane = await Pane.open("cursor", realpathSync(folder));
      const { features: given, modes, plan_mode: plan } = await pane.state();
      const names = ["images", "resume", "sessions", "fork", "steer", "plan", "compact", "aside", "addFolder"];
      check(`an agent that reports ${expected ? "everything" : "nothing"} gets ${expected ? "every button" : "no button"}`, names.every((name) => given[name] === expected) && (modes.length > 0) === expected && (plan !== null) === expected, JSON.stringify(given));
    }
    const own = await Pane.open("own-agent", realpathSync(home));
    const said = await own.say("hello");
    check("an agent made by a plugin answers and uses the same places", /Own: [\s\S]*hello/.test(said) && (await own.state()).features.aside === true && /Aside: why/.test((await own.ask("btw", { question: "why" })).answer));
    daemon.kill("SIGTERM");
    await new Promise((resolve) => daemon.once("exit", resolve));
    await startDaemon();
    const back = (await ask("pane.get", { pane_id: own.id })).pane.agent;
    check("its pane keeps the agent's name while it opens", back === "own-agent", back);
    await until("the plugin's pane is back", async () => (await call("agent.ui.history", { pane_id: own.id })).result?.state.status === "idle", 60000);
    check("its pane goes on after the background program starts again", /Own: [\s\S]*again/.test(await own.say("again")) && (await ask("pane.get", { pane_id: own.id })).pane.restore_error == null);
  }
} catch (err) {
  check(err.message, false, err.stack);
} finally {
  daemon?.kill("SIGTERM");
}
console.log(`${passed} passed, ${failed} failed (${wanted.map(([agent]) => basename(agent)).join(", ")})`);
process.exit(failed > 0 ? 1 : 0);

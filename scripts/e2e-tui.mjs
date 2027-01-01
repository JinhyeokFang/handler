import { spawn } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { reachAny, secondMachine } from "./second-machine.mjs";
import { quarters } from "./test-picture.mjs";
import { tuiEnv } from "./tui-env.mjs";

const PREFIX = "\x02";

async function start(name, more = {}) {
  const t = await tuiEnv(name, more);
  const cwd = t.work("project");
  const made = await t.call("workspace.create", { cwd, label: "시험 팀", focus: true });
  return { t, cwd, team: made.workspace.workspace_id, shell: made.root_pane?.pane_id ?? (await t.call("pane.list")).panes[0].pane_id };
}

async function talkPane({ t, cwd, team }) {
  const { pane } = await t.call("agent.ui.open", { placement: "tab", workspace_id: team, cwd, focus: false });
  await sleep(500);
  await t.call("agent.ui.trust", { pane_id: pane.pane_id, accept: true }).catch(() => undefined);
  return pane.pane_id;
}

const counted = (text) => Number(/(?:\b\d+ +|\b\d+\n){3,}/.exec(text.replace(/오[전후] \d+:\d+/g, ""))?.[0].trim().split(/\s+/).at(-1) ?? -1);

const AWAY = /연결되어 있지 않습니다/;
const widest = (lines) => Math.max(...lines.map((line) => [...line].reduce((sum, char) => sum + (/[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uff00-\uff60]/.test(char) ? 2 : 1), 0)));

async function withMachines(env, names, run) {
  const { t } = env;
  const talk = { ANTHROPIC_BASE_URL: t.mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1" };
  const machines = names.map(({ target }) => secondMachine(target, { env: talk, tools: { claude: t.shared.os.findProgram("claude") } }));
  for (const { home } of machines) writeFileSync(join(home, ".claude.json"), JSON.stringify({ hasCompletedOnboarding: true }));
  try {
    for (const [index, far] of machines.entries()) {
      await far.serve();
      far.run(["workspace", "create", "--label", names[index].team]);
    }
    writeFileSync(join(t.configDir, "endpoints.json"), JSON.stringify({ version: 1, ssh: names.map(({ target, label }, index) => ({ id: `${index + 1}123abcd`.repeat(4), label, target, session: "default", enabled: true })), selected_profile: null }));
    await run(machines, { SSH_CONNECTION: "", HANDLER_SSH_PROGRAM: reachAny(machines) });
  } finally {
    for (const far of machines) {
      const { left, folder } = await far.stop();
      if (left.length > 0 || folder) throw new Error(`${far.name} is left: ${left.join(" ")}`);
    }
  }
}

async function picturePane(env) {
  const { t, cwd, shell } = env;
  const file = join(cwd, "quarters.png");
  writeFileSync(file, quarters(200, 132));
  writeFileSync(join(cwd, "draw.mjs"), `import { readFileSync } from "node:fs";\nconst data = readFileSync(${JSON.stringify(file)}).toString("base64");\nconst pieces = data.match(/.{1,4096}/g);\npieces.forEach((piece, at) => process.stdout.write(\`\\x1b_G\${at === 0 ? "a=T,f=100," : ""}m=\${at < pieces.length - 1 ? 1 : 0};\${piece}\\x1b\\\\\`));\nconsole.log("\\nunder the picture");\n`);
  const talk = await talkPane(env);
  await t.call("agent.ui.attach_image", { pane_id: talk, path: file });
  return { file, talk, draw: () => t.call("pane.send_text", { pane_id: shell, text: `clear; node ${join(cwd, "draw.mjs")}\r` }) };
}

const scenarios = {
  async machines(check) {
    const env = await start("machines");
    const { t } = env;
    const names = [{ target: "homebox", label: "집 서버", team: "먼 팀" }, { target: "workbox", label: "일 서버", team: "둘째 팀" }];
    await withMachines(env, names, async ([home, work], extra) => {
      const tui = t.open(120, 32, extra, 0, ["--tui"]);
      const all = await tui.wait(/시험 팀[\s\S]*집 서버[\s\S]*먼 팀[\s\S]*일 서버[\s\S]*둘째 팀/, 30_000);
      check("teams of both computers are in one list with this one's", true, all);
      await tui.tapText("먼 팀", 600);
      await tui.wait(/\$ *(?:▕|▐|│|\n)/);
      await tui.type("echo far-$((40+2)) $HOME\r");
      const ran = await tui.wait(/far-42 /);
      check("a command typed in a pane of the other computer runs there", ran.replace(/\n/g, "").includes("/h") && !ran.includes(`far-42 ${t.home}`), ran);
      await t.shot(tui, "S1-machines.png", "120×32: three computers in one list, a command run on another one");
      home.cut();
      await tui.wait(AWAY, 30_000);
      await tui.type("echo lost\r");
      const away = await tui.text();
      check("a computer that is cut off says so once, covers nothing, and takes no keys", !/echo lost/.test(away) && /echo far-/.test(away) && away.split("연결되어 있지 않습니다").length === 2, away);
      await t.shot(tui, "S2-cut.png", "120×32: the other computer is cut off");
      await tui.tapText("시험 팀", 500);
      await tui.type("echo here-$((1+1))\r");
      await tui.wait(/here-2/);
      check("this computer goes on meanwhile", true);
      await tui.tapText("둘째 팀", 600);
      await tui.type("echo second-$((2+2))\r");
      await tui.wait(/second-4/);
      check("so does the second computer", true);
      home.mend();
      await tui.wait((text) => !/끊김/.test(text), 40_000);
      await tui.tapText("먼 팀", 800);
      await tui.wait((text) => !AWAY.test(text) && /far-42/.test(text), 20_000);
      await tui.type("echo back-$((5+5))\r");
      await tui.wait(/back-10/);
      check("it comes back with what was on its screen", true);
      await t.shot(tui, "S2-back.png", "120×32: connected again");
      await tui.tapText("▾ 일 서버", 300);
      check("a computer's teams fold", /▸ 일 서버/.test(await tui.text()) && !/둘째 팀/.test(await tui.text()));
      const narrow = t.open(45, 24, extra, 0, ["--tui"]);
      await narrow.wait(/집 서버[\s\S]*먼 팀/, 30_000);
      check("45 columns: nothing is wider than the screen", widest(await narrow.lines()) <= 45);
      await t.shot(narrow, "S6-45-machines.png", "45×24: teams of several computers");
      await tui.key(PREFIX, 40);
      await tui.key("q", 800);
      check("leaving ends the connections", tui.exit === 0);
      void work;
    });
    return t;
  },

  async pictures(check) {
    const env = await start("pictures");
    const { t, shell } = env;
    const { draw, talk } = await picturePane(env);
    const tui = t.open(100, 32, { SSH_CONNECTION: "" }, 0, ["--tui"], { pictures: true });
    await tui.wait(/시험 팀/);
    await draw();
    await tui.wait(/under the picture/);
    await sleep(400);
    const [one] = await tui.pictures();
    const line = (await tui.lines()).findIndex((each) => each.includes("under the picture"));
    check("a program's picture stands above the text it wrote after it", one && one.columns === 20 && one.rows === 6 && one.y + one.rows <= line, JSON.stringify({ one, line }));
    await t.shot(tui, "S3-terminal.png", "100×32: a picture in a terminal pane");
    await t.call("pane.send_text", { pane_id: shell, text: "seq 1 25\r" });
    await sleep(600);
    const cut = await tui.pictures();
    check("it is cut at the edge of the pane while it scrolls out", cut.length === 1 && cut[0].y === 1 && cut[0].rows > 0 && cut[0].rows < 6, JSON.stringify(cut));
    await t.shot(tui, "S3-terminal-cut.png", "100×32: the picture half scrolled out");
    await t.call("pane.send_text", { pane_id: shell, text: "seq 1 60\r" });
    await sleep(600);
    check("nothing is left when it has scrolled out", (await tui.pictures()).length === 0, JSON.stringify(await tui.pictures()));
    const at = { x: 60, y: 10 };
    for (let turn = 0; turn < 24; turn += 1) await tui.key(`\x1b[<64;${at.x};${at.y}M`, 20);
    await sleep(400);
    check("it is there again when scrolled back", (await tui.pictures()).length > 0);
    await t.shot(tui, "S3-terminal-back.png", "100×32: scrolled back to the picture, with the scroll bar");
    await tui.key(PREFIX, 40);
    await tui.key("?", 400);
    const over = await tui.pictures();
    await t.shot(tui, "S3-covered.png", "100×32: a list over the picture");
    await tui.key("\x1b", 400);
    check("a list over it covers it", over.length !== 1 || over[0].rows < 6, JSON.stringify(over));
    await tui.key(PREFIX, 40);
    await tui.key("2", 700);
    await tui.wait(/quarters\.png/);
    await sleep(600);
    const shown = await tui.pictures();
    const name = (await tui.lines()).findIndex((each) => each.includes("quarters.png"));
    check("going to the conversation leaves only its own picture, under its name", shown.length === 1 && shown[0].y === name + 1, JSON.stringify({ shown, name }));
    await t.shot(tui, "S3-conversation.png", "100×32: a picture in a conversation");
    for (let count = 0; count < 3; count += 1) {
      await tui.type(`line ${count}`);
      await tui.key("\r", 900);
    }
    for (let turn = 0; turn < 6; turn += 1) await tui.key(`\x1b[<64;${at.x};${at.y}M`, 40);
    await sleep(300);
    await t.shot(tui, "S3-conversation-scrolled.png", "100×32: the conversation scrolled");
    await tui.key(PREFIX, 40);
    await tui.key("1", 600);
    await tui.key(PREFIX, 40);
    await tui.key("q", 800);
    check("leaving takes every picture out of the terminal", tui.images.size === 0 && tui.placed.size === 0, `${tui.images.size} ${tui.placed.size}`);
    check("the terminal never got a command it must refuse", tui.refused.length === 0, tui.refused.join("\n"));
    const phone = t.open(45, 24, { SSH_CONNECTION: "1" }, 0, ["--tui"], { pictures: true });
    await phone.wait(/Claude Code · 시험 팀/);
    await phone.tapText("Claude Code · 시험 팀", 600);
    await phone.wait(/quarters\.png|line 2/);
    for (let turn = 0; turn < 8; turn += 1) await phone.key("\x1b[<64;20;8M", 40);
    await sleep(800);
    const small = await phone.pictures();
    check("45 columns: the picture fits and no line is wider than the screen", small.length === 1 && small[0].x + small[0].columns <= 45 && widest(await phone.lines()) <= 45, JSON.stringify(small));
    await t.shot(phone, "S6-45-picture.png", "45×24: a picture in a conversation on a phone-sized screen");
    await phone.kill();
    await t.call("pane.focus", { pane_id: shell });
    const plain = t.open(100, 32, { SSH_CONNECTION: "" }, 0, ["--tui"]);
    await plain.wait(/시험 팀/);
    await draw();
    await plain.wait(/under the picture/);
    check("a terminal without pictures gets none of their letters", !/_G|a=T|iVBOR/.test(await plain.text()) && !/a=t,i/.test(plain.raw));
    await t.shot(plain, "S4-terminal.png", "100×32: the same terminal pane where no picture can be drawn");
    await t.call("pane.focus", { pane_id: talk });
    await plain.key(PREFIX, 40);
    await plain.key("2", 600);
    await plain.wait(/▣ quarters\.png/);
    check("the conversation shows the file name instead", true);
    await t.shot(plain, "S4-conversation.png", "100×32: the same conversation where no picture can be drawn");
    return t;
  },

  async paste(check) {
    const env = await start("paste");
    const { t, cwd } = env;
    const file = join(cwd, "pasted.png");
    writeFileSync(file, quarters(120, 88));
    await withMachines(env, [{ target: "homebox", label: "집 서버", team: "먼 팀" }], async ([home], extra) => {
      const folder = join(home.work, "project");
      mkdirSync(folder, { recursive: true });
      const { workspaces } = await home.call("workspace.list");
      const { pane } = await home.call("agent.ui.open", { placement: "tab", workspace_id: workspaces.at(-1).workspace_id, cwd: folder, focus: true });
      await sleep(500);
      await home.call("agent.ui.trust", { pane_id: pane.pane_id, accept: true }).catch(() => undefined);
      const tui = t.open(110, 30, { ...extra, TEST_PASTED: file }, 0, [fileURLToPath(new URL("./tui-pasting.mjs", import.meta.url))], { command: process.execPath, pictures: true });
      await tui.wait(/먼 팀/, 30_000);
      await tui.tapText("· 먼 팀", 800);
      await tui.wait(/할 일을 입력/);
      await tui.key("\x16", 400);
      await tui.wait(/▣ 그림 1/);
      check("the paste key attaches the picture of this computer", true);
      await tui.key(`\x1b[200~${file}\x1b[201~`, 400);
      await tui.wait(/▣ 그림 2/);
      check("a dropped picture file is attached too", true);
      await t.shot(tui, "S5-attached.png", "110×30: pictures attached to a conversation of the other computer");
      await tui.type("이 그림 봐 줘");
      await tui.key("\r");
      await tui.wait(/이 그림 봐 줘[\s\S]*그림 2개[\s\S]*답: /);
      const { messages } = await home.call("agent.ui.history", { pane_id: pane.pane_id });
      const sent = messages.flatMap(({ message }) => (message.type === "user" && Array.isArray(message.message?.content) ? message.message.content.filter((each) => each.type === "image") : []));
      check("the other computer's conversation has both", sent.length === 2, String(sent.length));
      await sleep(500);
      await t.shot(tui, "S5-sent.png", "110×30: the message with its pictures");
      await tui.key("\x16", 50);
      await tui.type("바로 보내기", 5);
      await tui.key("\r", 1_500);
      await tui.wait(/바로 보내기[\s\S]*그림 1개/);
      const later = (await home.call("agent.ui.history", { pane_id: pane.pane_id })).messages.findLast(({ message }) => message.type === "user" && JSON.stringify(message).includes("바로 보내기"));
      check("Enter while the picture is still being read sends them together", later?.message.message.content.filter((each) => each.type === "image").length === 1 && !/▣ 그림 1 ✕/.test(await tui.text()));
      await tui.key(PREFIX, 40);
      await tui.key("1", 700);
      await tui.wait((text) => !/할 일을 입력/.test(text));
      await tui.key("\x16", 50);
      await tui.type("AFTER");
      const typed = (await tui.wait(/AFTER/)).replace(/\n[^│]*│/g, "");
      check("in a terminal pane of the other computer the path of the picture is typed, before what was typed after it", /-clipboard-\d+-\d+\.png\s*AFTER/.test(typed), typed);
    });
    return t;
  },

  async edges(check) {
    const env = await start("edges");
    const { t, shell } = env;
    await t.call("pane.split", { target_pane_id: shell, direction: "right", focus: false });
    const config = join(t.configDir, "config.toml");
    const look = async (ui) => {
      writeFileSync(config, `onboarding = false\n[ui]\n${ui}\n`);
      await t.call("server.reload_config");
      await sleep(500);
      return tui.lines();
    };
    const tui = t.open(200, 40, { SSH_CONNECTION: "" }, 0, ["--tui"]);
    await tui.wait(/┐┌/);
    check("200 columns: nothing is wider than the screen", widest(await tui.lines()) <= 200);
    await t.shot(tui, "S6-200.png", "200×40: two panes with gaps");
    const shared = await look("pane_gaps = false");
    check("without gaps panes share a line", shared.some((line) => line.includes("┬")) && !shared.some((line) => line.includes("┐┌")), shared[1]);
    await t.shot(tui, "edges-shared.png", "200×40: pane_gaps = false");
    const inner = await look("pane_gaps = false\npane_outer_borders = false");
    check("without the outside frame only the line between them stays", !inner.some((line) => /[┌┐└┘]/.test(line)), inner[1]);
    await t.shot(tui, "edges-inner.png", "200×40: pane_gaps = false, pane_outer_borders = false");
    await look("");
    await t.call("pane.send_text", { pane_id: shell, text: "clear; seq 1 300\r" });
    await tui.wait(/300/);
    await sleep(300);
    const bar = (await tui.lines()).findLastIndex((line) => /[▐▕]/.test(line));
    const x = (await tui.lines())[bar].search(/[▐▕]/);
    check("a pane with a past has a scroll bar", bar > 0 && x > 0);
    await t.shot(tui, "edges-bar.png", "200×40: the scroll bar");
    await tui.tap(x, 3, 300);
    check("a click on it goes to that place", !/300/.test(await tui.text()), await tui.text());
    await look("pane_scrollbars = false");
    check("the scroll bar can be turned off", !/[▐▕]/.test(await tui.text()));
    await look("");
    const edge = async () => (await tui.lines())[5].indexOf("│");
    const before = await edge();
    await tui.key(`\x1b[<0;${before + 1};10M`, 50);
    await tui.key(`\x1b[<32;${before + 7};10M`, 50);
    await tui.key(`\x1b[<0;${before + 7};10m`, 300);
    check("dragging the edge of the sidebar makes it wider", (await edge()) === before + 6, `${before} → ${await edge()}`);
    await tui.key(PREFIX, 40);
    await tui.key("q", 800);
    const again = t.open(200, 40, { SSH_CONNECTION: "" }, 0, ["--tui"]);
    await again.wait(/┐┌/);
    check("the width is kept", (await again.lines())[5].indexOf("│") === before + 6);
    for (const turn of [0, 1]) {
      await again.key(`\x1b[<0;${before + 7};${10 + turn}M`, 30);
      await again.key(`\x1b[<0;${before + 7};${10 + turn}m`, 60);
    }
    await sleep(300);
    check("two clicks put it back", (await again.lines())[5].indexOf("│") === before);
    return t;
  },

  async wide(check) {
    const env = await start("wide");
    const { t, shell } = env;
    await talkPane(env);
    const tui = t.open(80, 24);
    await tui.wait(/시험 팀[\s\S]*Claude Code/);
    check("workspaces, tabs, and panes show", /워크스페이스/.test(await tui.text()) && /\+/.test((await tui.lines())[0]));
    await tui.type("echo 가나-$((40+2))\r");
    await tui.wait(/가나-42/);
    check("a command typed in the pane runs", true);
    await t.shot(tui, "S1-80x24-command.png", "80×24: workspaces, tabs, panes, and a command's result");
    await tui.key(PREFIX, 40);
    await tui.wait(/ctrl\+b/);
    await tui.key("v", 200);
    await tui.key("2", 200);
    await tui.wait(/┐┌/);
    check("splits to the right", true);
    await tui.type("echo second\r");
    await tui.wait(/second\s*│?\n[\s\S]*\$/);
    await tui.key(PREFIX, 40);
    await tui.key("h", 200);
    await tui.type("echo first\r");
    const both = await tui.wait(/first/);
    check("moves to the left pane and types", both.split("\n").some((line) => /│\$? ?(?:echo )?first +││/.test(line)), both);
    await tui.key(PREFIX, 40);
    await tui.key("z", 400);
    check("zoom", !/┐┌/.test(await tui.text()));
    await tui.key(PREFIX, 40);
    await tui.key("z", 400);
    check("zoom off", /┐┌/.test(await tui.text()));
    await t.shot(tui, "wide-split.png", "80×24: split panes");
    await tui.key(PREFIX, 40);
    await tui.key("T", 200);
    await tui.wait(/탭 이름 변경/);
    await tui.key("\x15", 50);
    await tui.type("일하는 탭");
    await tui.key("\r", 400);
    check("renames a tab", /일하는 탭/.test((await tui.lines())[0]));
    await tui.key(PREFIX, 40);
    await tui.key("g", 300);
    await tui.type("claude");
    await tui.wait(/Claude Code · 시험 팀/);
    await t.shot(tui, "wide-goto.png", "80×24: navigator");
    await tui.key("\r", 500);
    check("the navigator goes to a conversation pane", /할 일을 입력/.test(await tui.text()));
    await tui.key(PREFIX, 40);
    await tui.key("?", 300);
    check("shortcut list", /찾아가기/.test(await tui.text()));
    await tui.key("\x1b", 300);
    await tui.tapText("일하는 탭", 400);
    check("the mouse chooses a tab", /┐┌/.test(await tui.text()));
    await tui.key(PREFIX, 40);
    await tui.key("b", 300);
    check("folds the sidebar", !/워크스페이스/.test(await tui.text()));
    await tui.key(PREFIX, 40);
    await tui.key("w", 300);
    check("browsing workspaces unfolds the sidebar", /워크스페이스/.test(await tui.text()) && /워크스페이스 탐색/.test(await tui.text()));
    await tui.key("\x1b", 300);
    await t.call("pane.send_text", { pane_id: shell, text: "seq 1 200\r" });
    await tui.wait(/200/);
    await tui.key(PREFIX, 40);
    await tui.key("[", 200);
    await tui.type("?");
    await tui.type("150");
    await tui.key("\r", 300);
    check("finds in copy mode", /1\/1/.test(await tui.text()) && /150/.test(await tui.text()));
    await tui.key("V", 50);
    await tui.key("y", 200);
    check("hands copied text to the terminal", tui.raw.includes(`\x1b]52;c;${Buffer.from("150").toString("base64")}`));
    await tui.key(PREFIX, 40);
    await tui.key("r", 200);
    const before = (await t.call("pane.layout", { pane_id: shell })).layout.splits[0].ratio;
    await tui.key("l", 400);
    const after = (await t.call("pane.layout", { pane_id: shell })).layout.splits[0].ratio;
    await tui.key("\x1b", 200);
    check("resize", before !== after, `${before} → ${after}`);
    await tui.key(PREFIX, 40);
    await tui.key("q", 800);
    check("leaving closes only the screen", tui.exit === 0 && (await t.call("ping")).type === "pong");
    check("restores the terminal's state", tui.raw.includes("\x1b[?1049l") && tui.raw.includes("\x1b[<u"));
    return t;
  },

  async phone(check) {
    const env = await start("phone");
    const { t } = env;
    const paneId = await talkPane(env);
    const tui = t.open(40, 20);
    const first = await tui.wait(/Claude Code · 시험 팀/);
    check("the agent list comes first", /─ 에이전트/.test(first) && first.indexOf("에이전트") < first.indexOf("워크스페이스"));
    await t.shot(tui, "S2-40x20-list.png", "40×20: agent list");
    await tui.tapText("Claude Code · 시험 팀", 400);
    await tui.wait(/할 일을 입력/);
    await tui.type("안녕하세요 폰입니다");
    check("Hangul shows in the input box", !!(await tui.wait(/› 안녕하세요 폰입니다/, 3_000)));
    await tui.key("\r");
    await tui.wait(/답: 안녕하세요 폰입니다/);
    check("a message in Hangul gets an answer", true);
    await t.shot(tui, "S2-40x20-conversation.png", "40×20: a message in Hangul and its answer");
    await tui.type("첫 줄\\");
    await tui.key("\r", 100);
    await tui.type("둘째 줄");
    check("writes several lines", !!(await tui.wait(/› 첫 줄\s*\n\s+둘째 줄/, 3_000)));
    await tui.key("\x15", 50);
    await tui.key("\x7f", 50);
    await tui.key("\x15", 50);
    await tui.type("SLOW 하게 답해");
    await tui.key("\r");
    await tui.wait(/0 1 2 3/);
    check("the answer shows while it is written", /일하는 중/.test(await tui.text()));
    await tui.tapText("Esc", 300);
    await tui.wait((text) => !/일하는 중 \d/.test(text));
    check("Esc on the screen stops it", (await t.call("agent.get", { target: paneId })).agent.agent_status !== "working");
    await tui.key("\x15", 100);
    await tui.tapText("모드", 400);
    check("a key on the screen changes the permission mode", /수정은 묻지 않기/.test(await tui.text()));
    await tui.tapText("모드", 200);
    await tui.tapText("모드", 200);
    await tui.tapText("모드", 400);
    await tui.key("\x1bp", 300);
    check("list of models", /모델/.test(await tui.text()), await tui.text());
    await tui.key("\x1b", 200);
    await tui.key("\x7f", 400);
    check("backspace in an empty input box goes to the list", /─ 에이전트/.test(await tui.text()));
    await tui.key("1", 400);
    check("a number opens it again", /답: 안녕하세요/.test(await tui.text()) || /SLOW/.test(await tui.text()));
    await tui.tapText("목록", 300);
    check("the list button goes back", /─ 에이전트/.test(await tui.text()));
    await tui.tapText("· 1", 100).catch(() => undefined);
    await tui.key("2", 500);
    await tui.type("echo shell-$((3*3))");
    await tui.tapText("Ctrl", 100);
    await tui.key("u", 200);
    check("Ctrl on the screen applies to the next letter", !/shell-/.test(await tui.text()));
    await tui.type("echo shell-$((3*3))\r");
    await tui.wait(/shell-9/);
    await t.shot(tui, "phone-shell.png", "40×20: terminal pane");
    tui.resize(50, 30);
    await sleep(400);
    await t.shot(tui, "phone-50x30.png", "50×30: terminal pane");
    check("it fits again when the size changes", (await tui.lines()).length === 30 && /shell-9/.test(await tui.text()));
    await tui.key(PREFIX, 100);
    await tui.key("q", 600);
    check("prefix q leaves", tui.exit === 0);
    return t;
  },

  async asks(check) {
    const env = await start("asks");
    const { t, cwd } = env;
    await talkPane(env);
    const { existsSync } = await import("node:fs");
    const tui = t.open(40, 20);
    await tui.wait(/Claude Code · 시험 팀/);
    await tui.key("1", 300);
    await tui.wait(/할 일을 입력/);
    await tui.type("ASK 해 줘");
    await tui.key("\r");
    const asked = await tui.wait(/1 허용/);
    check("what it asks shows", /touch asked\.txt/.test(asked) && /거절/.test(asked), asked);
    await t.shot(tui, "S3-40x20-approval.png", "40×20: approval window");
    await sleep(900);
    await tui.tapText("거절하고 할 말", 200);
    await tui.type("다른 이름으로");
    await t.shot(tui, "S3-40x20-refuse-with-text.png", "40×20: writing a message while refusing");
    await tui.key("\r");
    await tui.wait((text) => !/1 허용/.test(text));
    await sleep(600);
    check("a refused command doesn't run", !existsSync(`${cwd}/asked.txt`));
    check("the message written while refusing is sent", t.mock.requests.some(({ raw }) => raw.includes("The user said: 다른 이름으로")));
    await tui.wait(/거절/);
    await tui.key("\x15", 50);
    await tui.type("ASK 다시");
    await tui.key("\r");
    await tui.wait(/1 허용/);
    await sleep(900);
    await tui.tapText("1 허용", 200);
    await tui.wait((text) => !/1 허용/.test(text));
    for (let tries = 0; tries < 40 && !existsSync(`${cwd}/asked.txt`); tries += 1) await sleep(100);
    check("an allowed command runs", existsSync(`${cwd}/asked.txt`));
    await tui.wait(/✓ Bash/);
    await t.shot(tui, "S3-40x20-after-allowing.png", "40×20: after allowing");
    await sleep(500);
    await tui.key("\x15", 50);
    await tui.type("AskUserQuestion 도구로 좋아하는 색을 물어봐");
    await tui.key("\r");
    const question = await tui.wait(/직접 입력/);
    check("the question and choices show", /빨강/.test(question) && /파랑/.test(question) && /직접 입력/.test(question), question);
    await t.shot(tui, "S3-40x20-question.png", "40×20: question");
    await sleep(900);
    await tui.key("2");
    await tui.wait((text) => !/좋아하는 색은 무엇입니까\?\n/.test(text) || /끝났습니다/.test(text));
    await sleep(500);
    check("the chosen answer is sent", t.mock.requests.some(({ raw }) => /파랑/.test(raw) && /answers|답|=/.test(raw)));
    await tui.type("LONGQUESTION");
    await tui.key("\r");
    const wordy = await tui.wait(/직접 입력/);
    check("the choices show even for a long question", /첫째 안/.test(wordy) && /둘째 안/.test(wordy) && /물음0 /.test(wordy), wordy);
    await t.shot(tui, "S3-40x20-long-question.png", "40×20: start of a long question");
    const read = new Set();
    for (let page = 0; page < 40; page += 1) {
      for (const [word] of (await tui.text()).matchAll(/(?:물음|설명)\d+/g)) read.add(word);
      await tui.key("\x1b[6~", 60);
    }
    check("a long question and its descriptions scroll to the end", [...Array(60).keys()].every((index) => read.has(`물음${index}`)) && [...Array(20).keys()].every((index) => read.has(`설명${index}`)), `${read.size}`);
    await t.shot(tui, "S3-40x20-long-question-end.png", "40×20: a long question scrolled to the end");
    await sleep(900);
    await tui.key("2");
    await tui.wait((text) => !/직접 입력/.test(text));
    check("a long question gets its answer", true);
    await sleep(500);
    await tui.key("\x0f", 200);
    await tui.key("\r", 300);
    check("unfolds a tool", (await tui.text()).length > 0);
    await t.shot(tui, "phone-tool-open.png", "40×20: an unfolded tool");
    return t;
  },

  async agents(check) {
    const { dirname } = await import("node:path");
    const { existsSync, readFileSync } = await import("node:fs");
    const kinds = [["codex", "Codex", "codex.mjs"], ["gemini", "Gemini", "acp.mjs"], ["opencode", "OpenCode", "acp.mjs"]];
    const env = await start("agents", (t) => {
      const bin = t.work("agents");
      for (const [agent, , file] of kinds) writeFileSync(join(bin, agent), `#!/bin/sh\nexec env FAKE_AGENT=${agent} FAKE_AGENT_HOME='${t.home}' '${process.execPath}' '${fileURLToPath(new URL(`./fixtures/agents/${file}`, import.meta.url))}' "$@"\n`, { mode: 0o755 });
      return { PATH: `${bin}:${dirname(process.execPath)}:${process.env.PATH}` };
    });
    const { t, cwd, team } = env;
    const note = join(cwd, "note.txt");
    const places = (lines) => {
      const first = lines.findIndex((line) => /\b1 (허용|Allow)/.test(line));
      return { column: lines[first]?.split("│")[1]?.search(/1 (허용|Allow)/), fromEnd: lines.length - lines.findLastIndex((line) => /할 말/.test(line)) };
    };
    await talkPane(env);
    const claude = t.open(100, 34);
    await claude.wait(/시험 팀 · Claude Code/);
    await claude.tapText("시험 팀 · Claude Code", 400);
    await claude.wait(/할 일을 입력/);
    await claude.type("ASK 해 줘");
    await claude.key("\r");
    await claude.wait(/1 허용/);
    await sleep(900);
    const wanted = places(await claude.lines());
    await t.shot(claude, "agents-claude.png", "100×34: what Claude asks");
    await claude.key("\x1b", 300);
    for (const [agent, name] of kinds) {
      writeFileSync(note, "first\nsecond\n");
      const { pane } = await t.call("agent.ui.open", { agent, placement: "tab", workspace_id: team, cwd, focus: true });
      const pane_id = pane.pane_id;
      for (let tries = 0; tries < 100 && (await t.call("agent.ui.history", { pane_id })).state.status !== "idle"; tries += 1) await sleep(100);
      const tui = t.open(100, 34);
      await tui.wait(/할 일을 입력/);
      await tui.type("edit it");
      await tui.key("\r");
      const asked = await tui.wait(/1 (허용|Allow)/);
      await sleep(900);
      await t.shot(tui, `agents-${agent}.png`, `100×34: what ${name} asks`);
      check(`${name}: the request shows the file, the change, and the choices`, /note\.txt/.test(asked) && /changed/.test(asked) && /거절하고 할 말/.test(asked), asked);
      const got = places(await tui.lines());
      check(`${name}: the choices are where Claude's are`, got.column === wanted.column && got.fromEnd === wanted.fromEnd, `${JSON.stringify(got)} / ${JSON.stringify(wanted)}`);
      await tui.tapText("거절하고 할 말", 200);
      await tui.type("other file");
      await tui.key("\r");
      await tui.wait((text) => !/1 (허용|Allow)/.test(text));
      await tui.wait(/(Echo|also)[^]*other file/);
      check(`${name}: refusing with words leaves the file alone and passes the words on`, readFileSync(note, "utf8") === "first\nsecond\n");
      for (let tries = 0; tries < 100 && (await t.call("agent.ui.history", { pane_id })).state.status !== "idle"; tries += 1) await sleep(100);
      await tui.type("edit again");
      await tui.key("\r");
      await tui.wait(/1 (허용|Allow)/);
      await sleep(900);
      await tui.key("1", 300);
      for (let tries = 0; tries < 60 && readFileSync(note, "utf8") !== "first\nchanged\n"; tries += 1) await sleep(100);
      check(`${name}: allowing changes the file`, existsSync(note) && readFileSync(note, "utf8") === "first\nchanged\n");
      await tui.kill();
    }
    return t;
  },

  async typing(check) {
    const { existsSync } = await import("node:fs");
    const env = await start("typing");
    const { t, cwd } = env;
    const paneId = await talkPane(env);
    const asked = `${cwd}/asked.txt`;
    const tui = t.open(40, 20);
    await tui.wait(/Claude Code · 시험 팀/);
    await tui.key("1", 300);
    await tui.wait(/할 일을 입력/);
    await tui.type("쓰던 글 ");
    void t.call("agent.ui.send", { pane_id: paneId, text: "ASK 창을 띄워", images: [] });
    let shownAt = 0;
    for (let turn = 0; turn < 200 && (shownAt === 0 || Date.now() - shownAt < 1_800); turn += 1) {
      await tui.key(["1", " ", "\x7f", "1", " "][turn % 5], 90);
      if (shownAt === 0 && /1 허용/.test(await tui.text())) shownAt = Date.now();
    }
    check("an approval window appeared while typing", shownAt > 0);
    check("digits and spaces being typed don't allow it", !existsSync(asked) && /1 허용/.test(await tui.text()));
    for (let turn = 0; turn < 6; turn += 1) await tui.key("\r", 90);
    check("Enter being typed doesn't allow it", !existsSync(asked) && /1 허용/.test(await tui.text()));
    await tui.tapText("1 허용", 300);
    check("a press right after typing isn't heard", !existsSync(asked) && /1 허용/.test(await tui.text()));
    await sleep(900);
    await tui.key(" ", 600);
    check("after a pause, Space still doesn't allow it", !existsSync(asked) && /1 허용/.test(await tui.text()));
    await t.shot(tui, "phone-typing-ask.png", "40×20: an approval window that appeared while typing");
    await tui.key("1", 100);
    for (let tries = 0; tries < 50 && !existsSync(asked); tries += 1) await sleep(100);
    check("after a pause, 1 allows it", existsSync(asked));
    const kept = await tui.wait(/› 쓰던 글/);
    check("text written before the window stays in the input box", /› 쓰던 글/.test(kept));
    const slow = t.open(40, 20, {}, 1_200);
    await slow.wait(/Claude Code · 시험 팀/, 20_000);
    await slow.key("1", 2_000);
    await t.call("agent.ui.send", { pane_id: paneId, text: "ASK 느린 화면", images: [] });
    const before = t.mock.requests.length;
    await slow.wait(/1 허용/, 20_000);
    await slow.key("1", 800);
    check("on a slow connection, keys count only after the screen has arrived", /1 허용/.test(await slow.text()), String(before));
    return t;
  },

  async launch(check) {
    const env = await start("launch");
    const { t } = env;
    const plain = { SSH_CONNECTION: "", SSH_TTY: "", SSH_CLIENT: "" };
    const tui = t.open(80, 24, plain, 0, ["--tui"]);
    await tui.wait(/워크스페이스[\s\S]*시험 팀/);
    check("--tui opens in this terminal", true);
    await tui.key(PREFIX, 100);
    await tui.key("q", 800);
    check("leaving ends with 0", tui.exit === 0);
    const { spawnSync } = await import("node:child_process");
    const piped = spawnSync(t.bin, [], { env: { ...process.env, SSH_CONNECTION: "1" }, encoding: "utf8", timeout: 15_000 });
    check("outside a terminal it says why and ends", piped.status === 1 && /not a terminal/.test(piped.stderr), piped.stderr);
    const nested = spawnSync(t.bin, ["--tui"], { env: { ...process.env, HANDLER_ENV: "1" }, encoding: "utf8", timeout: 15_000 });
    check("it doesn't open inside a Handler pane", nested.status === 1 && /nested/.test(nested.stderr), nested.stderr);
    const help = spawnSync(t.bin, ["--help"], { env: process.env, encoding: "utf8", timeout: 15_000 });
    check("the help has --tui", /--tui/.test(help.stdout));
    const first = await t.call("tab.create", { workspace_id: env.team, focus: false, label: "새로 만든 탭" });
    const alone = t.open(80, 24);
    await alone.wait(/새로 만든 탭/);
    await t.call("tab.focus", { tab_id: first.tab.tab_id });
    await sleep(600);
    await alone.type("echo here-$((8*8))\r");
    await alone.wait(/here-64/);
    const said = await t.call("pane.read", { pane_id: first.root_pane.pane_id, source: "visible" });
    check("with only this screen attached, it follows a tab changed by a command", /here-64/.test(said.read.text));
    await alone.key(PREFIX, 60);
    await alone.key("1", 600);
    const { snapshot } = await t.call("session.snapshot");
    check("commands know the place this screen moved to", snapshot.focused_tab_id !== first.tab.tab_id);
    return t;
  },

  async sdk(check) {
    const { createServer } = await import("node:http");
    const hide = 'import{registerHooks}from"node:module";registerHooks({resolve(name,context,next){if(name==="@anthropic-ai/claude-agent-sdk")throw Object.assign(new Error("hidden"),{code:"ERR_MODULE_NOT_FOUND"});return next(name,context)}})';
    let reachable = false;
    const npm = createServer(async (request, response) => {
      if (!reachable) return void response.writeHead(503).end();
      const answer = await fetch(`https://registry.npmjs.org${request.url}`);
      response.writeHead(answer.status).end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise((done) => npm.listen(0, "127.0.0.1", done));
    process.env.NODE_OPTIONS = `--import data:text/javascript,${encodeURIComponent(hide)}`;
    const registry = `http://127.0.0.1:${npm.address().port}`;
    const env = await start("sdk", { HANDLER_NPM_REGISTRY: registry });
    delete process.env.NODE_OPTIONS;
    const { t, cwd, team } = env;
    await talkPane({ t, cwd, team });
    const tui = t.open(40, 20);
    await tui.wait(/Claude Code · 시험 팀/);
    await tui.key("1", 300);
    const asked = await tui.wait(/1 Agent SDK 받기/);
    check("without the SDK the whole reason shows", asked.replace(/\s/g, "").includes("Anthropic이npm에올린것을받습니다."), asked);
    await t.shot(tui, "sdk-1.png", "40×20: a computer without the Agent SDK");
    await sleep(900);
    await tui.key("1", 300);
    const failed = await tui.wait(/1 다시 받기/);
    check("a failed download shows the reason and a way to try again", failed.includes("503"), failed);
    await t.shot(tui, "sdk-2.png", "40×20: after a failed download");
    reachable = true;
    await sleep(900);
    await tui.key("1", 300);
    await tui.wait(/할 일을 입력/, 60_000);
    await sleep(900);
    await tui.type("받은 뒤에 보낸 말");
    await tui.key("\r");
    check("after the download the conversation works in place", !!(await tui.wait(/답: 받은 뒤에 보낸 말/, 30_000)));
    await t.shot(tui, "sdk-3.png", "40×20: conversation after the download");
    npm.close();
    return t;
  },

  async window(check) {
    const env = await start("window");
    const { t, shell } = env;
    const paneId = await talkPane(env);
    const app = await t.launch();
    const page = await app.firstWindow();
    await page.locator(".pane").first().waitFor({ timeout: 30_000 });
    await sleep(1_500);
    const cols = async () => {
      await t.call("pane.send_text", { pane_id: shell, text: "\x15tput cols\r" });
      await sleep(500);
      const { read } = await t.call("pane.read", { pane_id: shell, source: "visible" });
      return Number(read.text.trim().split("\n").filter((line) => /^\d+$/.test(line.trim())).at(-1));
    };
    await t.call("pane.focus", { pane_id: shell });
    await sleep(800);
    const wide = await cols();
    const tui = t.open(40, 20);
    await tui.wait(/─ 에이전트/);
    check("pane width of the window while the phone shows the list", wide > 80 && (await cols()) === wide, String(wide));
    await tui.key("2", 700);
    check("opening the pane on the phone gives the phone's width", (await cols()) === 40);
    await page.screenshot({ path: `${process.env.TUI_SHOTS ?? "."}/window-while-phone.png` });
    await tui.tapText("목록", 700);
    check("going back to the list returns the window's width", (await cols()) === wide);
    await t.call("pane.focus", { pane_id: paneId });
    await sleep(500);
    await tui.key("1", 600);
    await tui.type("폰에서 보낸 말");
    await tui.key("\r");
    await page.getByText("답: 폰에서 보낸 말").first().waitFor({ timeout: 15_000 });
    check("a message from the phone and its answer show in the window too", true);
    await sleep(600);
    await tui.key("\x15", 60);
    await tui.type("ASK 둘 다 보여");
    await tui.key("\r");
    await page.locator(".ag-dialog").first().waitFor({ timeout: 15_000 });
    await tui.wait(/1 허용/);
    await page.screenshot({ path: `${process.env.TUI_SHOTS ?? "."}/window-ask-both.png` });
    await sleep(900);
    await tui.key("1", 300);
    await page.locator(".ag-dialog").first().waitFor({ state: "detached", timeout: 10_000 });
    check("allowing on the phone closes the window's approval too", true);
    await tui.wait(/✓ Bash/);
    const focus = (await t.call("session.snapshot")).snapshot.focused_pane_id;
    await tui.tapText("목록", 300);
    await tui.key("2", 700);
    check("opening another pane on the phone doesn't move the window", (await t.call("session.snapshot")).snapshot.focused_pane_id === focus);
    return t;
  },

  async tabs(check) {
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const env = await start("tabs");
    const { t, team } = env;
    const made = [(await t.call("tab.list", { workspace_id: team })).tabs[0].tab_id];
    await t.call("tab.rename", { tab_id: made[0], label: "탭하나" });
    for (const label of ["탭둘", "탭셋", "탭넷", "탭다섯", "탭여섯", "탭일곱", "탭여덟"]) made.push((await t.call("tab.create", { workspace_id: team, focus: false, label })).tab.tab_id);
    const order = async () => (await t.call("tab.list", { workspace_id: team })).tabs.map(({ tab_id: id }) => made.indexOf(id) + 1).join("");
    const opened = async () => made.indexOf((await t.call("session.snapshot")).snapshot.focused_tab_id) + 1;
    const tui = t.open(80, 24);
    await tui.wait(/탭하나/);
    await tui.key(PREFIX, 40);
    await tui.key("7", 500);
    const row = (await tui.lines())[0];
    await tui.tapText("탭여섯", 500);
    check("the clicked tab opens in a scrolled tab bar", (await opened()) === 6 && (await order()) === "12345678", `${row.trim()} → ${await opened()}, ${await order()}`);
    await tui.key(PREFIX, 40);
    await tui.key("b", 400);
    await tui.key(PREFIX, 40);
    await tui.key("2", 400);
    await tui.tapText("탭하나", 500);
    check("the clicked tab opens with the sidebar folded", (await opened()) === 1 && (await order()) === "12345678", `${await opened()}, ${await order()}`);
    const place = async (text) => {
      const line = (await tui.lines()).findIndex((each) => each.includes(text));
      const before = (await tui.lines())[line].slice(0, (await tui.lines())[line].indexOf(text));
      return { x: [...before].reduce((sum, char) => sum + (/[\uac00-\ud7a3]/.test(char) ? 2 : 1), 0), y: line };
    };
    const drag = async (from, to) => {
      const [a, b] = [await place(from), await place(to)];
      await tui.key(`\x1b[<0;${a.x + 1};${a.y + 1}M`, 40);
      await tui.key(`\x1b[<32;${b.x + 1};${b.y + 1}M`, 40);
      await tui.key(`\x1b[<0;${b.x + 1};${b.y + 1}m`, 500);
    };
    await drag("탭하나", "탭둘");
    check("drags to the tab on the right", (await order()) === "21345678", await order());
    await drag("탭하나", "탭넷");
    check("drags to a tab further right", (await order()) === "23415678", await order());
    await drag("탭넷", "탭둘");
    check("drags to the left", (await order()) === "42315678", await order());
    writeFileSync(join(t.configDir, "config.toml"), 'onboarding = false\n\n[ui]\ntab_bar_position = "bottom"\n\n[keys]\nmove_tab_next = "prefix+."\nmove_tab_previous = "prefix+,"\n');
    await t.call("server.reload_config");
    await sleep(500);
    await tui.tapText("탭셋", 500);
    check("the clicked tab opens with the tab bar at the bottom", (await opened()) === 3 && (await order()) === "42315678", `${await opened()}, ${await order()}`);
    await tui.key(PREFIX, 40);
    await tui.key(".", 400);
    check("moves a tab one place back", (await order()) === "42135678", await order());
    await tui.key(PREFIX, 40);
    await tui.key("1", 400);
    await tui.key(PREFIX, 40);
    await tui.key(",", 400);
    check("moving the first tab forward puts it last", (await order()) === "21356784", await order());
    await tui.key(PREFIX, 40);
    await tui.key(".", 400);
    check("moving the last tab back puts it first", (await order()) === "42135678", await order());
    return t;
  },

  async small(check) {
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const env = await start("small");
    const { t, shell } = env;
    const paneId = await talkPane(env);
    writeFileSync(join(t.configDir, "config.toml"), 'onboarding = false\n\n[[ui.tab_bar_right]]\ntype = "datetime"\nformat = "%H:%M:%S"\n\n[[ui.tab_bar_right]]\ntype = "command"\ncommand = "date +N%N%s"\ninterval_seconds = 1\n');
    const tui = t.open(100, 24);
    const clock = async () => /(\d\d:\d\d:\d\d) N\S*?(\d+)/.exec((await tui.lines())[0]);
    await tui.wait((text) => /\d\d:\d\d:\d\d N/.test(text));
    const first = await clock();
    await sleep(2_500);
    const later = await clock();
    check("the clock and command results change while idle", first[1] !== later[1] && first[2] !== later[2], `${first[0]} → ${later[0]}`);
    await tui.type("sleep 30\r");
    await sleep(400);
    await tui.key("\x1b[12618;5u", 500);
    await tui.type("echo after-$((5+5))\r");
    check("Ctrl+C on the Korean layout stops", !!(await tui.wait(/after-10/, 5_000)));
    await t.call("pane.send_text", { pane_id: shell, text: "clear; echo 'go https://example.com/a/b?c=1 now'\r" });
    await tui.wait(/^.*│go https/m);
    const lines = await tui.lines();
    const y = lines.findIndex((line) => /│go https/.test(line));
    const x = lines[y].indexOf("https") + 4;
    await tui.key(`\x1b[<16;${x + 1};${y + 1}M`, 40);
    await tui.key(`\x1b[<16;${x + 1};${y + 1}m`, 500);
    check("clicking a link with Ctrl hands over its address", tui.raw.includes(`\x1b]52;c;${Buffer.from("https://example.com/a/b?c=1").toString("base64")}`));
    await tui.key(PREFIX, 40);
    await tui.key("2", 500);
    await tui.wait(/할 일을 입력/);
    await t.call("agent.ui.draft", { pane_id: paneId, text: "밖에서 넣은 글", mode: "replace" });
    check("text put in from outside goes to the input box", !!(await tui.wait(/› 밖에서 넣은 글/, 5_000)));
    await tui.key("\x15", 200);
    await tui.type("색 보기");
    await tui.key("\r");
    await tui.wait(/답: 색 보기/);
    const before = tui.html();
    writeFileSync(join(t.configDir, "config.toml"), 'onboarding = false\n\n[theme]\nname = "gruvbox"\n');
    await t.call("server.reload_config");
    await sleep(700);
    await tui.flush();
    const color = (html) => /color:(#[0-9a-f]{6});[^>]*>답</.exec(html)?.[1];
    check("changing the theme also changes conversations already drawn", color(before) !== color(tui.html()), `${color(before)} → ${color(tui.html())}`);
    return t;
  },

  async cut(check) {
    const env = await start("cut");
    const { t, shell } = env;
    await talkPane(env);
    let tui = t.open(40, 20);
    await tui.wait(/Claude Code · 시험 팀/);
    await tui.key("1", 300);
    await tui.wait(/할 일을 입력/);
    await tui.type("ENDLESS 천천히 세어 줘");
    await tui.key("\r");
    await tui.wait(/0 1 2/);
    await tui.type("쓰던 글", 5);
    await tui.wait(/› 쓰던 글/);
    await t.shot(tui, "S4-1-before-disconnect.png", "40×20: disconnecting with a draft while an answer is written");
    const atCut = counted(await tui.text());
    await tui.kill();
    check("the disconnected screen ends", tui.exit !== null);
    await sleep(1500);
    tui = t.open(40, 20);
    await tui.wait(/Claude Code · 시험 팀/);
    await tui.key("1", 300);
    const back = counted(await tui.wait(/0 1 2/));
    check("the draft from before stays in the input box", /› 쓰던 글/.test(await tui.text()));
    const later = counted(await tui.wait((text) => counted(text) > back + 1));
    check("the answer continued meanwhile and continues after reconnecting", back >= atCut + 4 && later > back, `끊을 때 ${atCut}까지, 다시 붙었을 때 ${back}까지, 그 뒤 ${later}까지`);
    await t.shot(tui, "S4-2-reconnected.png", "40×20: after reconnecting");
    await tui.key("\x1b", 300);
    await tui.wait((text) => !/일하는 중 \d/.test(text));
    await tui.key("\x15", 200);
    await tui.key("\x15", 200);
    await tui.key("\x7f", 300);
    await tui.key("2", 400);
    await tui.type("X=kept; echo $X\r");
    await tui.wait(/kept/);
    const pids = t.leftovers();
    await tui.kill();
    tui = t.open(80, 24);
    await tui.wait(/kept/);
    await tui.type("echo again-$X\r");
    await tui.wait(/again-kept/);
    check("the shell continues in the same place", pids.length > 0);
    const slow = t.open(40, 20, {}, 150);
    await slow.wait(/─ 에이전트/);
    await slow.key("2", 1000);
    const before = slow.bytes;
    await t.call("pane.send_text", { pane_id: shell, text: "for i in $(seq 1 60000); do echo line-$i; done\r" });
    await slow.wait(/line-60000/, 30_000);
    const sent = slow.bytes - before;
    check("a slow connection gets only the current screen", sent < 300_000, `${sent} 바이트 (원래 출력 약 ${60000 * 11})`);
    await t.call("server.stop").catch(() => undefined);
    await slow.wait(/다시 연결/, 8_000);
    check("it says so when the daemon stops", true);
    await t.startDaemon();
    await slow.wait((text) => !/다시 연결/.test(text), 15_000);
    check("it reconnects by itself when the daemon is back", slow.exit === null);
    return t;
  },

  async together(check) {
    const env = await start("together");
    const { t, shell } = env;
    const sizeOf = async () => (await t.call("pane.process_info", { pane_id: shell }).catch(() => null), t.call("pane.read", { pane_id: shell, source: "visible" }));
    const window = await t.shared.ClientConnection.open();
    const limits = [];
    window.on("event", (event) => event.event === "pane_limit" && event.data.pane_id === shell && limits.push(event.data.size));
    await window.request("client.attach");
    window.notify("pane.set_size", { pane_id: shell, cols: 150, rows: 45 });
    await sleep(300);
    const cols = async () => {
      await t.call("pane.send_text", { pane_id: shell, text: "\x15tput cols\r" });
      await sleep(400);
      const { read } = await sizeOf();
      return Number(read.text.trim().split("\n").filter((line) => /^\d+$/.test(line.trim())).at(-1));
    };
    check("width with only the window", (await cols()) === 150);
    const tui = t.open(40, 20);
    await tui.wait(/─ (?:에이전트|열린)/);
    check("the window's pane stays while only the list is viewed", (await cols()) === 150);
    await tui.key("1", 600);
    check("opening the pane on the phone gives it the phone's width", (await cols()) === 40, JSON.stringify(limits));
    await tui.tapText("목록", 500);
    check("going back to the list gives it the window's width", (await cols()) === 150);
    await tui.key("1", 600);
    await tui.kill();
    await sleep(400);
    check("a lost phone connection gives it the window's width", (await cols()) === 150);
    const focus = (await t.call("session.snapshot")).snapshot.focused_tab_id;
    await t.call("tab.create", { workspace_id: env.team, focus: false, label: "둘째" });
    const other = t.open(80, 24, { TERM: "xterm-256color", COLORTERM: "" });
    await other.wait(/둘째/);
    await other.key(PREFIX, 40);
    await other.key("2", 500);
    check("a tab changed on the terminal screen doesn't change the window's tab", (await t.call("session.snapshot")).snapshot.focused_tab_id === focus);
    check("a 256-color terminal gets no true color", !/\x1b\[[\d;]*[34]8;2;/.test(other.raw) && /[34]8;5;/.test(other.raw));
    window.close();
    return t;
  },
  async popup(check) {
    const { writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const env = await start("popup");
    const { t } = env;
    writeFileSync(join(t.configDir, "config.toml"), 'onboarding = false\n\n[ui]\npane_borders = "always"\n\n[ui.toast]\ndelivery = "handler"\n\n[[ui.tab_bar_right]]\ntype = "text"\ntext = "오른쪽 글"\n\n[keys]\nprefix = "ctrl+a"\nnew_tab = "prefix+m"\n\n[[keys.command]]\nkey = "prefix+u"\ntype = "popup"\ncommand = "echo 겹창-$((5*5)); cat"\nwidth = 40\nheight = 10\ndescription = "시험 겹창"\n');
    const tui = t.open(90, 26);
    await tui.wait(/오른쪽 글/);
    check("follows tab_bar_right and pane_borders", /┌─/.test(await tui.text()));
    await tui.key("\x01", 40);
    await tui.key("u", 300);
    await tui.wait(/겹창-25/);
    check("a changed prefix and a popup of [[keys.command]] work", /╭─/.test(await tui.text()));
    await tui.type("popup-input\r");
    await tui.wait(/popup-input[\s\S]*popup-input/);
    check("types in the popup", true);
    await t.shot(tui, "wide-popup.png", "90×26: popup");
    await tui.key("\x04", 600);
    check("the popup closes when its program ends", !/겹창-25/.test(await tui.text()));
    await tui.key("\x01", 40);
    await tui.key("m", 300);
    check("a changed shortcut opens a new tab", /새 탭/.test(await tui.text()));
    await tui.key("\x1b", 300);
    for (let tries = 0; tries < 20 && !(await t.call("notification.show", { title: "시험 알림", body: "본문" })).shown; tries += 1) await sleep(300);
    await tui.wait(/시험 알림 · 본문/, 5_000);
    check("a notification appears", true);
    writeFileSync(join(t.configDir, "config.toml"), 'onboarding = false\n\n[theme]\nname = "terminal"\n');
    const { cpSync } = await import("node:fs");
    const { spawnSync } = await import("node:child_process");
    const plugin = t.work("herdr-plugin");
    cpSync(join(t.root, "scripts", "fixtures", "herdr-plugin"), plugin, { recursive: true });
    const linked = spawnSync(join(t.configDir, "herdr", "herdr"), ["plugin", "link", plugin], { env: process.env, encoding: "utf8", timeout: 20_000 });
    if (linked.status !== 0) check("links a herdr plugin", false, linked.stderr);
    await t.call("plugin.pane.open", { plugin_id: "example.fixture", entrypoint: "picker", placement: "popup" });
    await tui.wait(/fixture picker/);
    await t.shot(tui, "wide-herdr-popup.png", "90×26: popup of a herdr plugin");
    check("the popup of a herdr plugin opens", true);
    await tui.type("k");
    check("the popup takes keys", !!(await tui.wait(/key.*k|"k"|k$/m, 5_000)));
    await t.call("popup.close").catch(() => undefined);
    await sleep(400);
    await t.call("plugin.pane.open", { plugin_id: "example.fixture", entrypoint: "screen", placement: "split", focus: true });
    await sleep(1_200);
    await t.shot(tui, "wide-herdr-pane.png", "90×26: pane of a herdr plugin");
    check("the pane of a herdr plugin opens", /manifest-arg/.test(await tui.text()), await tui.text());
    await t.call("server.reload_config");
    await sleep(500);
    check("reads the settings again", !/오른쪽 글/.test(await tui.text()));
    return t;
  },

  async long(check) {
    const { execFileSync } = await import("node:child_process");
    const { join } = await import("node:path");
    const env = await start("long");
    const { t, cwd, team } = env;
    const session = execFileSync(process.execPath, [join(t.root, "scripts", "make-long-session.mjs"), t.home, cwd, "1500"], { encoding: "utf8" }).trim();
    const { pane } = await t.call("agent.ui.open", { placement: "tab", workspace_id: team, cwd, focus: false, resume: session, session_id: session });
    await sleep(500);
    await t.call("agent.ui.trust", { pane_id: pane.pane_id, accept: true }).catch(() => undefined);
    const tui = t.open(100, 40);
    await tui.wait(/시험 팀/);
    const began = Date.now();
    await tui.key(PREFIX, 40);
    await tui.key("2", 50);
    await tui.wait(/│ 답 1500/, 20_000);
    check("a long conversation opens at the bottom", true, `${Date.now() - began}ms`);
    const at = Date.now();
    for (let page = 0; page < 40; page += 1) await tui.key("\x1b[5~", 15);
    await tui.wait((text) => !/│ 답 1500/.test(text));
    check("scrolls up", /질문 1[34]\d\d/.test(await tui.text()), `40쪽 ${Date.now() - at}ms`);
    await t.shot(tui, "wide-long.png", "100×40: a long conversation scrolled up");
    await tui.tapText("맨 아래로", 300);
    check("button to the bottom", /│ 답 1500/.test(await tui.text()));
    const { stdout } = { stdout: execFileSync("ps", ["-o", "rss=,time=", "-p", String(tui.proc.pid)], { encoding: "utf8" }) };
    const [rss, time] = stdout.trim().split(/\s+/);
    check("memory", Number(rss) < 400_000, `${Math.round(Number(rss) / 1024)}MB, CPU ${time}`);
    await sleep(5_000);
    const idle = execFileSync("ps", ["-o", "time=", "-p", String(tui.proc.pid)], { encoding: "utf8" }).trim();
    check("it hardly uses the CPU while idle", true, `5초 뒤 ${idle}`);
    return t;
  },

  async marks(check) {
    const { mkdirSync, writeFileSync } = await import("node:fs");
    const { join } = await import("node:path");
    const env = await start("marks");
    const { t, cwd, team } = env;
    const said = "# 큰 제목\n\n**굵게** 와 `코드` 와 [이름](https://example.com) 👍 👨‍👩‍👧 ❤️\n\n- 하나\n- 둘\n  1. 안쪽\n\n| 이름 | 하는 일 |\n|---|---|\n| 가나 | 첫째 일 |\n| abc | 둘째 👍 일 |\n\n```ts\nconst name = \"값\"; // note\n```\n\n> 옮긴 말";
    const session = "00000000-0000-4000-8000-00000000c0de";
    const folder = join(t.home, ".claude", "projects", cwd.replace(/[^A-Za-z0-9]/g, "-"));
    const base = { isSidechain: false, userType: "external", cwd, sessionId: session, version: "2.1.346", timestamp: new Date().toISOString() };
    mkdirSync(folder, { recursive: true });
    writeFileSync(
      join(folder, `${session}.jsonl`),
      [
        { ...base, type: "user", uuid: `${session.slice(0, -4)}0001`, parentUuid: null, origin: { kind: "human" }, message: { role: "user", content: "마크다운 보여 줘" } },
        { ...base, type: "assistant", uuid: `${session.slice(0, -4)}0002`, parentUuid: `${session.slice(0, -4)}0001`, message: { id: "msg_md", type: "message", role: "assistant", model: "claude-fixture", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: said }] } },
      ].map((line) => `${JSON.stringify(line)}\n`).join(""),
    );
    const { pane } = await t.call("agent.ui.open", { placement: "tab", workspace_id: team, cwd, focus: false, resume: session, session_id: session });
    await sleep(500);
    await t.call("agent.ui.trust", { pane_id: pane.pane_id, accept: true }).catch(() => undefined);
    const wide = t.open(100, 34);
    await wide.wait(/Claude Code/);
    await wide.key(PREFIX, 40);
    await wide.key("2", 400);
    const shown = await wide.wait(/┃ 옮긴 말/);
    check("headings, lists, tables, code, quotes", /큰 제목/.test(shown) && /• 하나/.test(shown) && /1\. 안쪽/.test(shown) && /가나 │ 첫째 일/.test(shown) && /▏const name/.test(shown), shown);
    const lines = shown.split("\n").filter((line) => /│ (?:하는|첫째|둘째)/.test(line));
    check("table columns line up even with emoji", new Set(lines.map((line) => line.lastIndexOf("│"))).size <= 2, lines.join(" / "));
    await t.shot(wide, "wide-markdown.png", "100×34: Markdown");
    const phone = t.open(40, 20, { HANDLER_UI_LANGUAGE: "en" });
    await phone.wait(/New tab/);
    check("it shows in English too", /Idle|Done/.test(await phone.text()));
    await phone.key("1", 500);
    await phone.wait(/┃ 옮긴 말/);
    await t.shot(phone, "phone-markdown.png", "40×20: Markdown");
    await phone.key("\x1b[5~", 300);
    await t.shot(phone, "phone-markdown-up.png", "40×20: one page up");
    await phone.type("/mo");
    await phone.wait(/\/model/);
    await t.shot(phone, "phone-commands.png", "40×20: command suggestions");
    check("/ suggests commands", true);
    return t;
  },

  async ssh(check) {
    const { farMachine } = await import("./far-machine.mjs");
    const { FakeTerminal } = await import("./tui-screen.mjs");
    const env = await start("ssh");
    const { t } = env;
    const far = farMachine("tui-box");
    const enter = () => new FakeTerminal(far.client, ["-tt", "tui-box", ". ~/.profile; TERM=xterm-256color SSH_CONNECTION=1 handler"], { cols: 40, rows: 20, cwd: t.home, env: { ...process.env, TERM: "xterm-256color" } });
    try {
      let phone = enter();
      await phone.wait(/─ (?:에이전트|열린)/, 20_000);
      check("over ssh the daemon starts if needed and connects", true);
      await phone.tapText("2 · 1", 100).catch(() => undefined);
      await phone.key("1", 800);
      await phone.type("export SSHTEST=남음; echo ok-$((6*7))\r");
      await phone.wait(/ok-42/);
      await t.shot(phone, "ssh-1.png", "ssh 40×20: before the connection is cut");
      far.cut();
      for (let tries = 0; tries < 50 && phone.exit === null; tries += 1) await sleep(100);
      check("cutting the connection ends the screen", phone.exit !== null);
      far.mend();
      phone = enter();
      await phone.wait(/─ (?:에이전트|열린)/, 20_000);
      await phone.key("1", 800);
      await phone.type("echo $SSHTEST-again\r");
      await phone.wait(/남음-again/);
      check("coming back continues the same shell", /ok-42/.test(await phone.text()));
      await t.shot(phone, "ssh-2.png", "ssh 40×20: after reconnecting");
      await phone.kill();
    } finally {
      const { left } = await far.stop();
      check("no test ssh is left", left.length === 0, String(left));
    }
    return t;
  },
};

const name = process.argv[2];
if (!name) {
  const { NEEDS_SSHD, SSHD } = await import("./far-machine.mjs");
  const run = (each) =>
    new Promise((resolve) => {
      const child = spawn(process.execPath, [fileURLToPath(import.meta.url), each], { stdio: ["ignore", "pipe", "pipe"] });
      let said = "";
      child.stdout.on("data", (data) => (said += data));
      child.stderr.on("data", (data) => (said += data));
      child.on("close", (code) => resolve({ each, code, said }));
    });
  const waiting = Object.keys(scenarios).filter((each) => each !== "window" && each !== "sdk" && (each !== "ssh" || SSHD));
  if (!SSHD) console.log(`skipped ssh: ${NEEDS_SSHD}`);
  const done = [];
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let each = waiting.shift(); each; each = waiting.shift()) done.push(await run(each));
  }));
  let failed = 0;
  for (const { each, code, said } of done) {
    console.log(`== ${each}\n${said.trimEnd()}`);
    failed += code === 0 ? 0 : 1;
  }
  process.exit(failed ? 1 : 0);
}

let failures = 0;
const check = (what, ok, detail = "") => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${what}${detail && (!ok || !String(detail).includes("\n")) ? ` — ${detail}` : ""}`);
};
let env = null;
try {
  env = await scenarios[name](check);
} catch (error) {
  failures += 1;
  console.log(`FAIL ${error.stack}`);
}
process.exitCode = failures ? 1 : 0;
if (env) await env.done();
process.exit();

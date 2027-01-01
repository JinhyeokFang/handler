import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import net from "node:net";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import Ajv2020 from "ajv/dist/2020.js";
import { testEnv } from "./test-env.mjs";

const env = await testEnv("smoke-events", { zdotdir: true });
const { root, home, shared, requestOnce: call } = env;
const doc = JSON.parse(readFileSync(join(root, "packages", "cli", "assets", "api-schema.json"), "utf8"));
const ajv = new Ajv2020({ strict: false, validateFormats: false });
ajv.addSchema({ ...doc, $id: "handler" });
const vEvent = ajv.getSchema("handler#/schemas/event");
const vSub = ajv.getSchema("handler#/schemas/subscription_event");
const repo = env.work("repo");
execFileSync("git", ["init", "-q", "-b", "main", repo]);
execFileSync("git", ["-C", repo, "-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-q", "--allow-empty", "-m", "first"]);
await shared.ensureDaemon();
const socketPath = shared.apiSocketPath();
let failed = 0;

const events = [];
function subscribe(subscriptions) {
  return new Promise((resolve, reject) => {
    const s = net.createConnection(socketPath);
    let buf = "";
    let started = false;
    s.setEncoding("utf8");
    s.on("data", (d) => {
      buf += d;
      let i;
      while ((i = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, i);
        buf = buf.slice(i + 1);
        const msg = JSON.parse(line);
        if (!started) {
          started = true;
          msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(s);
          continue;
        }
        events.push(msg);
      }
    });
    s.on("error", reject);
    s.write(JSON.stringify({ id: "sub", method: "events.subscribe", params: { subscriptions } }) + "\n");
  });
}

const lifecycle = [
  "workspace.created", "workspace.updated", "workspace.metadata_updated", "workspace.renamed", "workspace.moved",
  "workspace.reordered", "workspace.closed", "workspace.focused", "worktree.created", "worktree.opened", "worktree.removed",
  "tab.created", "tab.closed", "tab.renamed", "tab.moved", "tab.focused", "pane.created", "pane.closed", "pane.updated",
  "pane.focused", "pane.moved", "pane.exited", "pane.agent_detected", "layout.updated",
];

const main = await subscribe(lifecycle.map((type) => ({ type })));

const ws = await call("workspace.create", { cwd: repo, label: "ev", focus: true });
const W = ws.workspace.workspace_id;
const P1 = ws.root_pane.pane_id;
await sleep(2500);
const ws2 = await call("workspace.create", { cwd: home, label: "ev2", focus: false });
const W2 = ws2.workspace.workspace_id;
await call("workspace.rename", { workspace_id: W2, label: "ev2b" });
await call("workspace.report_metadata", { workspace_id: W2, source: "ev", tokens: { a: "1" } });
await call("workspace.move", { workspace_id: W2, insert_index: 0 });
await call("workspace.move_block", { workspace_ids: [W2] });
await call("workspace.focus", { workspace_id: W });
const wt = await call("worktree.create", { workspace_id: W, branch: `ev-${Date.now()}`, focus: false });
const WT = wt.workspace.workspace_id;
await call("worktree.open", { workspace_id: W, path: wt.workspace.worktree.checkout_path });
await call("worktree.remove", { workspace_id: WT, force: true });
const t2 = await call("tab.create", { workspace_id: W, cwd: home, label: "evt", focus: false });
await call("tab.rename", { tab_id: t2.tab.tab_id, label: "evt2" });
await call("tab.move", { tab_id: t2.tab.tab_id, insert_index: 0 });
await call("tab.focus", { tab_id: t2.tab.tab_id });
const sp = await call("pane.split", { target_pane_id: P1, direction: "right", focus: false });
const P2 = sp.pane.pane_id;
await call("pane.rename", { pane_id: P2, label: "evp" });
await call("pane.focus", { pane_id: P2 });
const t3 = await call("tab.create", { workspace_id: W, cwd: home, focus: false });
await call("pane.move", { pane_id: t3.root_pane.pane_id, destination: { type: "tab", tab_id: t2.tab.tab_id, split: "right", target_pane_id: t2.root_pane.pane_id }, focus: false });
await sleep(2500);

const sub2 = await subscribe([
  { type: "pane.output_matched", pane_id: P1, source: "recent", match: { type: "substring", value: "ev-matched-line" } },
  { type: "pane.agent_status_changed", pane_id: P1 },
  { type: "pane.scroll_changed", pane_id: P1 },
]);
await call("pane.send_input", { pane_id: P1, text: "seq 1 200; echo ev-matched-line", keys: ["Enter"] });
await sleep(1500);
await call("pane.scroll", { pane_id: P1, offset_from_bottom: 10 });
await sleep(500);
await call("pane.scroll", { pane_id: P1, offset_from_bottom: 0 });
await call("pane.send_input", { pane_id: P1, text: "(exec -a claude sleep 40)", keys: ["Enter"] });
await sleep(20000);
await call("pane.send_keys", { pane_id: P1, keys: ["ctrl+c"] });
await sleep(4000);
await call("pane.send_input", { pane_id: P2, text: "exit", keys: ["Enter"] });
await sleep(2500);
await call("pane.close", { pane_id: t3.root_pane.pane_id });
await call("tab.close", { tab_id: t2.tab.tab_id });
await call("workspace.close", { workspace_id: W2 });
await sleep(1500);
main.destroy();
sub2.destroy();
await env.stop();

const byEvent = new Map();
for (const msg of events) {
  const validate = msg.event.includes(".") ? vSub : vEvent;
  const error = validate(msg) ? null : ajv.errorsText(validate.errors).slice(0, 200);
  byEvent.set(msg.event, [...(byEvent.get(msg.event) ?? []), error]);
}
for (const name of [...lifecycle.map((type) => type.replace(".", "_")), "pane.output_matched", "pane.agent_status_changed", "pane.scroll_changed"]) {
  const errors = byEvent.get(name) ?? [];
  const error = errors.length === 0 ? "오지 않음" : errors.find(Boolean);
  if (error) failed += 1;
  console.log(`${error ? "FAIL" : "ok"} ${name}: ${error ?? `${errors.length} times`}`);
}
process.exit(failed === 0 ? 0 : 1);

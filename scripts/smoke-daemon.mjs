import { spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { ClientConnection, ensureDaemon, requestOnce, requestResponse } from "@handler/shared";
import { takeOwner } from "./own-home.mjs";
import { testEnv } from "./test-env.mjs";

if (!process.argv[2]) {
  takeOwner();
  const codes = ["first", "reattach", "stop", "restored", "stop"].map((phase) => {
    console.log(`== ${phase}`);
    return spawnSync(process.execPath, [import.meta.filename, phase], { stdio: "inherit" }).status;
  });
  process.exit(codes.every((code) => code === 0) ? 0 : 1);
}
const phase = process.argv[2];
const testenv = await testEnv("smoke-daemon", { fresh: phase === "first", freshHome: phase === "first" });
let wrong = 0;
const check = (label, ok) => {
  if (!ok) wrong += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${label}`);
};

const log = (label, value) => console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);

async function waitFor(paneId, needle, timeoutMs = 8000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { read } = await requestOnce("pane.read", { pane_id: paneId, source: "recent", lines: 50 });
    if (read.text.includes(needle)) return read.text;
    await sleep(150);
  }
  throw new Error(`timeout waiting for ${needle} in ${paneId}`);
}

await ensureDaemon();
const pong = await requestOnce("ping");
log("ping", pong);

if (phase === "first") {
  if ((await requestOnce("session.snapshot")).snapshot.workspaces.length === 0) await requestOnce("workspace.create", { cwd: testenv.home, focus: true });
  const { snapshot } = await requestOnce("session.snapshot");
  const root = snapshot.focused_pane_id;
  log("root pane", root);
  const { pane: right } = await requestOnce("pane.split", { target_pane_id: root, direction: "right", focus: true });
  log("split pane", right.pane_id);
  await requestOnce("pane.send_input", { pane_id: right.pane_id, text: "env | grep -E '^(HANDLE|HERDR)_' | sort; echo SMOKE-$((40+2))", keys: ["Enter"] });
  log("pane output", await waitFor(right.pane_id, "SMOKE-42"));
  await requestOnce("pane.send_input", { pane_id: root, text: "sleep 600; echo done", keys: ["Enter"] });
  await requestOnce("pane.send_keys", { pane_id: right.pane_id, keys: ["ctrl+l"] });

  const client = await ClientConnection.open();
  const screens = [];
  const outputs = [];
  client.on("event", (e) => {
    if (e.event === "pane_screen") screens.push(e.data.pane_id);
    if (e.event === "pane_output") outputs.push(e.data.data);
  });
  const attached = await client.request("client.attach");
  log("attach screens", screens);
  log("attach tab layouts", attached.tab_layouts.map((t) => t.root));
  client.notify("pane.write", { pane_id: right.pane_id, data: "echo LIVE-$((1+1))\r" });
  await sleep(800);
  check("new output of a pane reaches the window", outputs.join("").includes("LIVE-2"));
  client.close();
  log("bad method", await requestResponse("nope.method", {}, "t1"));
  log("bad pane", await requestResponse("pane.get", { pane_id: "w9:p9" }, "t2"));
}

if (phase === "reattach") {
  const { snapshot } = await requestOnce("session.snapshot");
  log("panes after client restart", snapshot.panes.map((p) => [p.pane_id, p.cwd]));
  const root = snapshot.panes[0].pane_id;
  const client = await ClientConnection.open();
  const screens = new Map();
  client.on("event", (e) => {
    if (e.event === "pane_screen") screens.set(e.data.pane_id, e.data.data);
  });
  await client.request("client.attach");
  check("a window that reconnects shows the earlier screen", [...screens.values()].some((s) => s.includes("LIVE-2")));
  client.close();
  check("pane programs run while there is no window", (await requestOnce("pane.read", { pane_id: root, source: "visible" })).read.text.includes("sleep 600"));
}

if (phase === "stop") {
  log("stop", await requestResponse("server.stop", {}, "cli:server:stop"));
}

if (phase === "restored") {
  const { snapshot } = await requestOnce("session.snapshot");
  log("restored layout", snapshot.layouts.map((l) => l.panes.map((p) => p.pane_id)));
  log("restored workspaces", snapshot.workspaces.map((w) => [w.workspace_id, w.label, w.tab_count, w.pane_count]));
  if (snapshot.workspaces.length === 0 || snapshot.panes.length < 2) throw new Error("saved workspaces or panes didn't come back");
}
if (wrong > 0) process.exit(1);

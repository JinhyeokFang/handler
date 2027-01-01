import { execFile, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, watch, writeFileSync } from "node:fs";
import { basename, join, sep } from "node:path";
import { stripVTControlCharacters } from "node:util";

const SETTLE_MS = 300;
const KEEP = 20_000;
const BUSY_MS = 1_100;
const SKIP = new Set([".git", "node_modules", "dist", "coverage", "__pycache__", ".venv"]);

export function activate(api) {
  const file = join(api.paths.state, "folders.json");
  const folders = new Map();

  const publish = () => api.events.publish("testonsave.changed", {});
  const shown = ({ folder, command, state, settled, output, ms, at }) => ({ folder, command, state, settled, output, ms, at });

  function save() {
    mkdirSync(api.paths.state, { recursive: true });
    writeFileSync(file, JSON.stringify([...folders.values()].map(({ folder, command }) => ({ folder, command }))));
  }

  async function tell(entry) {
    const { values } = await api.request("plugin.settings.get", { plugin_id: api.id });
    if (!values.notify) return;
    const line = entry.output.split("\n").filter((text) => text.trim()).at(-1)?.trim();
    const { reason } = await api.request("notification.show", { title: `${basename(entry.folder)}: ${api.t(entry.settled)}`, body: line });
    if (reason === "rate_limited") setTimeout(() => void tell(entry).catch((error) => api.log(error.message)), BUSY_MS);
  }

  function run(entry) {
    clearTimeout(entry.timer);
    if (entry.child) {
      entry.again = true;
      return;
    }
    const started = Date.now();
    let output = "";
    const child = spawn(entry.command, { cwd: entry.folder, shell: true, detached: true, env: api.environment(), stdio: ["ignore", "pipe", "pipe"] });
    const read = (chunk) => (output = (output + chunk).slice(-KEEP));
    child.stdout.on("data", read);
    child.stderr.on("data", read);
    child.on("error", (error) => read(error.message));
    child.on("close", (code) => {
      entry.child = null;
      if (folders.get(entry.folder) !== entry) return;
      const before = entry.settled;
      const settled = code === 0 ? "passed" : "failed";
      Object.assign(entry, { state: settled, settled, output: stripVTControlCharacters(output).trim(), ms: Date.now() - started, at: Date.now() });
      publish();
      if (before && before !== settled) tell(entry).catch((error) => api.log(error.message));
      if (entry.again) run(entry);
    });
    Object.assign(entry, { child, again: false, state: "running" });
    publish();
  }

  function changed(entry, name) {
    if (!name || name.split(sep).some((part) => SKIP.has(part))) return;
    execFile("git", ["check-ignore", "-q", name], { cwd: entry.folder }, (error) => {
      if (!error || folders.get(entry.folder) !== entry) return;
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => run(entry), SETTLE_MS);
    });
  }

  function stop(folder) {
    const entry = folders.get(folder);
    if (!entry) return;
    folders.delete(folder);
    clearTimeout(entry.timer);
    entry.watcher.close();
    if (entry.child) process.kill(-entry.child.pid, "SIGTERM");
  }

  function start({ folder, command }) {
    stop(folder);
    const entry = { folder, command, state: "waiting", settled: null, output: "", ms: 0, at: null, child: null, again: false, timer: undefined };
    entry.watcher = watch(folder, { recursive: true }, (_, name) => changed(entry, name));
    entry.watcher.on("error", (error) => api.log(error.message));
    folders.set(folder, entry);
    run(entry);
  }

  api.registerMethod("testonsave.list", () => [...folders.values()].map(shown));
  api.registerMethod("testonsave.start", (params) => {
    start({ folder: String(params.folder), command: String(params.command) });
    save();
  });
  api.registerMethod("testonsave.run", ({ folder }) => void (folders.has(folder) && run(folders.get(folder))));
  api.registerMethod("testonsave.stop", ({ folder }) => {
    stop(folder);
    save();
    publish();
  });
  api.onDispose(() => [...folders.keys()].forEach(stop));

  const before = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : [];
  for (const entry of before) if (existsSync(entry.folder)) start(entry);
}

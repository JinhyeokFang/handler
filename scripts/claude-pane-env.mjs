import { join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { guardedShared } from "./test-env.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const tmp = join(root, ".tmp");

function mine(path) {
  const full = resolve(path);
  if (!full.startsWith(tmp + sep)) return false;
  const first = full.slice(tmp.length + 1).split(sep)[0];
  return first.startsWith("dev-agent-ui") || first.startsWith("dau");
}

export async function guard(configDir) {
  for (const key of Object.keys(process.env)) {
    if (key.startsWith("HERDR_") || key.startsWith("CLAUDE") || key === "CLAUDECODE" || (/^HANDLER?_/.test(key) && key !== "HANDLER_CONFIG_DIR")) delete process.env[key];
  }
  if (process.env.HANDLER_CONFIG_DIR !== configDir) throw new Error(`guard: HANDLER_CONFIG_DIR ${process.env.HANDLER_CONFIG_DIR} is not ${configDir}`);
  const shared = await guardedShared();
  const checks = { config: configDir, home: process.env.HOME ?? "", api: shared.apiSocketPath(), client: shared.clientSocketPath() };
  const bad = Object.entries(checks).filter(([, path]) => !mine(path));
  if (bad.length) {
    console.error(`guard: stop, not inside .tmp/dev-agent-ui*/dau*: ${JSON.stringify(Object.fromEntries(bad))}`);
    process.exit(2);
  }
  console.log(`guard: ok ${JSON.stringify(checks)}`);
  if (await shared.requestOnce("server.stop").then(() => true, () => false)) await new Promise((done) => setTimeout(done, 1500));
  return shared;
}

export async function waitDaemon(requestOnce) {
  for (let i = 0; i < 100; i += 1) {
    if (await requestOnce("ping", {}).then(() => true, () => false)) return;
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("guard: daemon did not answer ping");
}

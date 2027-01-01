import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { testEnv } from "./test-env.mjs";
import { FakeTerminal } from "./tui-screen.mjs";

export async function tuiEnv(name, more = {}) {
  const env = await testEnv(`dev-tui-${name}`, { zdotdir: true });
  env.seedAccount();
  writeFileSync(join(env.home, ".zshrc"), "PS1='$ '\n");
  writeFileSync(join(env.home, ".bashrc"), "PS1='$ '\n");
  const { GraphicsReader } = await import("@handler/shared/kitty");
  const { startMockAnthropic } = await import("./mock-anthropic.mjs");
  const mock = await startMockAnthropic();
  Object.assign(process.env, { ANTHROPIC_BASE_URL: mock.url, ANTHROPIC_API_KEY: "sk-mock", CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ...(typeof more === "function" ? more(env) : more) });
  await env.shared.ensureDaemon();
  const opened = [];
  const shots = process.env.TUI_SHOTS ?? join(env.root, ".tmp", "dev-tui", "shots");
  mkdirSync(shots, { recursive: true });
  const caches = join(env.realHome, "Library", "Caches", "ms-playwright");
  const shells = (existsSync(caches) ? readdirSync(caches) : []).filter((each) => each.startsWith("chromium_headless_shell-")).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1]));
  const executablePath = shells.map((each) => join(caches, each)).flatMap((dir) => readdirSync(dir, { withFileTypes: true }).filter((each) => each.isDirectory()).map((each) => join(dir, each.name, "chrome-headless-shell"))).find((path) => existsSync(path));
  let browser = null;
  return {
    ...env,
    mock,
    startDaemon: () => env.shared.ensureDaemon(),
    call: (method, params = {}) => env.requestOnce(method, params),
    open(cols, rows, extra = {}, delay = 0, args = [], { command = env.bin, pictures = false } = {}) {
      const terminal = new FakeTerminal(command, args, { pictures: pictures ? new GraphicsReader() : null, cols, rows, cwd: env.home, env: { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", SSH_CONNECTION: "1", ...extra }, delay });
      opened.push(terminal);
      return terminal;
    },
    async shot(terminal, file, title) {
      await sleep(150);
      await terminal.flush();
      browser ??= await (await import("playwright")).chromium.launch(executablePath ? { executablePath } : {});
      const page = await browser.newPage({ viewport: { width: terminal.term.cols * 10 + 40, height: terminal.term.rows * 22 + 70 }, deviceScaleFactor: 2 });
      const text = await terminal.text();
      await page.setContent(terminal.html(title));
      await page.screenshot({ path: join(shots, file) });
      await page.close();
      writeFileSync(join(shots, file.replace(/\.png$/, ".txt")), `${text}\n`);
      return join(shots, file);
    },
    async done() {
      for (const terminal of opened) await terminal.kill();
      await browser?.close();
      mock.close();
      return await env.stop();
    },
  };
}

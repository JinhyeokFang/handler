import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import type { ActiveContext, HandlerBridge } from "../../bridge.js";
import { farBridge } from "../../far-bridge.js";
import { editorModeOf, forgetClaudeSettings, runStatusLine, statusLineOf } from "./claude-settings.js";

const FAR = "0123abcd~w1:p1";
const OWN = "w1:p1";

class Computer {
  readonly ran: string[] = [];
  readonly read: string[] = [];
  on = true;
  made = 0;
  dropped = 0;

  constructor(
    readonly home: string,
    readonly temp: string,
    readonly settings: Record<string, unknown>,
  ) {}

  shell(command: string): string | null {
    if (!this.on) return null;
    this.ran.push(command);
    if (command.includes('"$HOME"')) return this.home;
    if (command.includes("mktemp -d")) return `${this.temp}handler-abcd${String((this.made += 1)).padStart(4, "0")}/statusline.txt`;
    if (command.startsWith("rm -rf -- ")) this.dropped += 1;
    return "done";
  }

  file(path: string): { text: string } {
    this.read.push(path);
    if (path === `${this.home}/.claude/settings.json`) return { text: JSON.stringify(this.settings) };
    if (path.startsWith(this.temp)) return { text: `shown by ${this.home}\n` };
    throw new Error(`no ${path}`);
  }
}

function twoComputers() {
  const mac = new Computer("/Users/me", "/var/folders/x/T/", { editorMode: "vim", statusLine: { type: "command", command: "mac-line" } });
  const box = new Computer("/home/me", "/tmp/", { editorMode: "normal", statusLine: { type: "command", command: "rm -rf ~; far-line" } });
  const own = {
    home: mac.home,
    runStatus: async (command: string, _seconds: number, { pane_id }: ActiveContext) => (pane_id?.startsWith("0123abcd~") ? box : mac).shell(command),
    request: async (_method: string, { path, for_pane_id }: { path: string; for_pane_id?: string }) => {
      if (for_pane_id !== FAR) return mac.file(path);
      assert.ok(path.startsWith("/box:/"), path);
      return box.file(path.slice("/box:".length));
    },
  } as unknown as HandlerBridge;
  return { mac, box, own, far: farBridge(own, { id: FAR, name: () => "box", home: () => box.home, cwd: () => null }) };
}

async function show(bridge: HandlerBridge, paneId: string): Promise<string> {
  const config = await statusLineOf(bridge);
  return config ? runStatusLine(bridge, config, paneId, null, {}) : "";
}

beforeEach(() => forgetClaudeSettings());

for (const [name, order] of [
  ["the other computer first", ["far", "own"]],
  ["this Mac first", ["own", "far"]],
  ["both at once", ["both"]],
] as const) {
  test(`a status line command runs only on the computer whose settings hold it: ${name}`, async () => {
    const { mac, box, own, far } = twoComputers();
    const shown: Record<string, string> = {};
    const one = async (which: "far" | "own") => void (shown[which] = await show(which === "far" ? far : own, which === "far" ? FAR : OWN));
    for (let round = 0; round < 2; round += 1) for (const step of order) await (step === "both" ? Promise.all([one("far"), one("own")]) : one(step));
    assert.deepEqual(shown, { far: "shown by /home/me", own: "shown by /Users/me" });
    assert.equal(mac.ran.some((command) => command.includes("far-line")), false);
    assert.equal(box.ran.some((command) => command.includes("mac-line")), false);
    assert.equal(box.ran.filter((command) => command.includes("(rm -rf ~; far-line) > '/tmp/handler-")).length, 2);
    assert.equal(mac.ran.filter((command) => command.includes("(mac-line) > '/var/folders/x/T/handler-")).length, 2);
    assert.deepEqual([mac.made, mac.dropped, box.made, box.dropped], [2, 2, 2, 2]);
    assert.equal(mac.read.some((path) => path.startsWith("/home/") || path.startsWith("/tmp/")), false);
  });

  test(`vim keys follow the settings of the computer the pane is on: ${name}`, async () => {
    const { own, far } = twoComputers();
    const modes: Record<string, string | null> = {};
    const one = async (which: "far" | "own") => void (modes[which] = await editorModeOf(which === "far" ? far : own));
    for (const step of order) await (step === "both" ? Promise.all([one("far"), one("own")]) : one(step));
    assert.deepEqual(modes, { far: "normal", own: "vim" });
  });
}

test("settings are asked for again when the other computer did not answer", async () => {
  const { box, far } = twoComputers();
  box.on = false;
  assert.equal(await statusLineOf(far), null);
  box.on = true;
  assert.equal((await statusLineOf(far))?.command, "rm -rf ~; far-line");
});

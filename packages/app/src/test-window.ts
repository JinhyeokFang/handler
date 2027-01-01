import type { ActiveContext, HandlerBridge } from "./renderer/bridge.js";
import type { SessionSnapshot } from "@handler/shared";

export const BOX = "0123abcd";
export const calls: [string, ...unknown[]][] = [];
export const answers: Record<string, (...given: never[]) => unknown> = {};

class FakeElement {
  children: unknown[] = [];
  dataset: Record<string, string> = {};
  style = { setProperty: () => undefined };
  classList = { add: () => undefined, remove: () => undefined, toggle: () => undefined, contains: () => false };
  className = "";
  textContent = "";
  innerHTML = "";

  constructor(readonly tag: string) {}

  append(...given: unknown[]): void {
    this.children.push(...given);
  }

  appendChild(given: unknown): void {
    this.children.push(given);
  }

  prepend(...given: unknown[]): void {
    this.children.unshift(...given);
  }

  querySelector(): null {
    return null;
  }

  setAttribute(): void {}
  addEventListener(): void {}
  removeEventListener(): void {}
  remove(): void {}

  get text(): string {
    return [this.textContent, ...this.children.map((each) => (each instanceof FakeElement ? each.text : typeof each === "string" ? each : ""))].filter(Boolean).join(" ");
  }
}

const own = new Proxy({ home: "/Users/me" } as Record<string, unknown>, {
  get: (known, name: string) => known[name] ?? ((...given: unknown[]) => (calls.push([name, ...given]), answers[name]?.(...(given as never[])))),
  has: () => true,
  ownKeys: () => ["home", ...METHODS],
  getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }),
});
const METHODS = ["request", "notify", "runShell", "runStatus", "gitInfo", "resolvePaths", "findFiles", "openPath", "openExternal", "readFileData", "readSheet", "savePaste", "sendFiles", "pickFiles", "stageDrop", "pickFolder", "readPref", "prefKeys", "writePref", "onPref", "onEvent", "leadWindows"];

const element = (tag = "div") => new FakeElement(tag);
Object.assign(globalThis, {
  window: Object.assign(globalThis, { handler: own, addEventListener: () => undefined, removeEventListener: () => undefined }),
  document: { createElement: element, createElementNS: (_space: string, tag: string) => element(tag), createTextNode: (text: string) => text, getElementById: () => null, querySelectorAll: () => [], addEventListener: () => undefined, body: element("body"), documentElement: element("html"), head: element("head") },
  location: { search: "", href: "http://x/", protocol: "http:" },
  Highlight: class {},
  CSS: { highlights: new Map() },
  ResizeObserver: class {
    observe(): void {}
  },
  MutationObserver: class {
    observe(): void {}
  },
  HTMLElement: FakeElement,
  Element: FakeElement,
  Node: FakeElement,
});
answers.prefKeys = () => [];

export function textOf(node: unknown): string {
  return node instanceof FakeElement ? node.text : String(node ?? "");
}

export function snapshotOf(more: { panes?: object[]; workspaces?: object[]; tabs?: object[] } = {}, far = true): SessionSnapshot {
  const team = (mark: string, machine?: object) => ({
    workspace: { workspace_id: `${mark}w1`, kind: "team", label: "a", active_tab_id: `${mark}w1:t1`, ...(machine ? { machine } : {}) },
    tab: { tab_id: `${mark}w1:t1`, workspace_id: `${mark}w1`, label: "1", number: 1, side: { console_pane_id: `${mark}w1:p9` } },
    pane: { pane_id: `${mark}w1:p1`, workspace_id: `${mark}w1`, tab_id: `${mark}w1:t1`, kind: "agent", cwd: mark ? "/box:/work" : "/Users/me/work" },
  });
  const teams = [team(""), ...(far ? [team(`${BOX}~`, { id: BOX, name: "box", label: "Box", home: "/home/me", online: true })] : [])];
  return {
    focused_workspace_id: "w1",
    focused_tab_id: "w1:t1",
    focused_pane_id: "w1:p1",
    workspaces: [...teams.map(({ workspace }) => workspace), ...(more.workspaces ?? [])],
    tabs: [...teams.map(({ tab }) => tab), ...(more.tabs ?? [])],
    panes: [...teams.map(({ pane }) => pane), ...(more.panes ?? [])],
    layouts: [],
    agents: [],
  } as unknown as SessionSnapshot;
}

export function made(name: keyof HandlerBridge): unknown[][] {
  return calls.filter(([each]) => each === name).map(([, ...given]) => given);
}

export type { ActiveContext };

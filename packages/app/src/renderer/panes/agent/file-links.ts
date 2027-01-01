import { tr } from "@handler/shared/i18n";
import type { FoundFile, HandlerBridge } from "../../bridge.js";
import { fileCandidates } from "../terminal-links.js";

const ASK_DELAY_MS = 120;
const MISSING_FOR_MS = 10_000;

interface Known {
  file: FoundFile | null;
  at: number;
}

export function webAddress(text: string): string | null {
  return /^https?:\/\/\S+$/i.test(text) && URL.canParse(text) ? text : null;
}

export class FileLinks {
  private readonly known = new Map<string, Known>();
  private readonly asking = new Set<string>();
  private readonly waiting = new Set<string>();
  private timer = 0;

  constructor(
    private readonly bridge: HandlerBridge,
    private readonly cwd: () => string | null,
    private readonly shown: () => Iterable<HTMLElement>,
  ) {}

  mark(root: HTMLElement): void {
    for (const anchor of root.querySelectorAll<HTMLElement>("a[data-target]")) {
      const target = fileCandidates(anchor.dataset.target!)[0]?.map((option) => ({ option, file: this.find(option.path) })).find(({ file }) => file);
      if (target) this.dress(anchor, target.file!, target.option.line);
    }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => (node instanceof Element && node.matches("a, pre") ? NodeFilter.FILTER_REJECT : node instanceof Text ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP));
    const texts: Text[] = [];
    for (let node = walker.nextNode(); node; node = walker.nextNode()) texts.push(node as Text);
    for (const text of texts) this.markText(text);
  }

  dispose(): void {
    window.clearTimeout(this.timer);
  }

  private markText(node: Text): void {
    const code = node.parentElement?.tagName === "CODE";
    const address = code && node.parentElement!.childNodes.length === 1 ? webAddress(node.data) : null;
    if (address) {
      const anchor = document.createElement("a");
      anchor.href = address;
      anchor.textContent = node.data;
      node.replaceWith(anchor);
      return;
    }
    const quoted = code && /\s/.test(node.data);
    const shift = quoted ? 1 : 0;
    const hits: { start: number; end: number; file: FoundFile; line: number | null }[] = [];
    for (const group of fileCandidates(quoted ? `\`${node.data}\`` : node.data)) {
      const found = group.map((option) => ({ option, file: this.find(option.path) })).find(({ file }) => file);
      if (!found) continue;
      const start = found.option.start - shift;
      const end = found.option.end - shift;
      if (!hits.some((hit) => start < hit.end && hit.start < end)) hits.push({ start, end, file: found.file!, line: found.option.line });
    }
    if (hits.length === 0) return;
    const parts: (Node | string)[] = [];
    let at = 0;
    for (const { start, end, file, line } of hits.sort((a, b) => a.start - b.start)) {
      const anchor = document.createElement("a");
      anchor.textContent = node.data.slice(start, end);
      this.dress(anchor, file, line);
      parts.push(node.data.slice(at, start), anchor);
      at = end;
    }
    node.replaceWith(...[...parts, node.data.slice(at)].filter((part) => part !== ""));
  }

  private dress(anchor: HTMLElement, file: FoundFile, line: number | null): void {
    anchor.classList.add("ag-path");
    anchor.dataset.path = file.path;
    if (file.folder) anchor.dataset.folder = "";
    if (line) anchor.dataset.line = String(line);
    anchor.title = file.folder ? tr("chat.click_to_show_in_finder", { path: file.path }) : tr("chat.click_to_open_here_or_click", { path: file.path });
  }

  private find(path: string): FoundFile | null {
    const key = `${this.cwd() ?? ""}\0${path}`;
    const known = this.known.get(key);
    if (known?.file) return known.file;
    if ((!known || Date.now() - known.at > MISSING_FOR_MS) && !this.asking.has(key)) {
      this.waiting.add(path);
      this.timer ||= window.setTimeout(() => void this.ask(), ASK_DELAY_MS);
    }
    return null;
  }

  private async ask(): Promise<void> {
    this.timer = 0;
    const cwd = this.cwd();
    const paths = [...this.waiting];
    const keys = paths.map((path) => `${cwd ?? ""}\0${path}`);
    this.waiting.clear();
    for (const key of keys) this.asking.add(key);
    const files = await this.bridge.findFiles(paths, cwd).catch(() => paths.map(() => null));
    keys.forEach((key, index) => {
      this.asking.delete(key);
      this.known.set(key, { file: files[index] ?? null, at: Date.now() });
    });
    const found = paths.filter((_, index) => files[index]);
    if (found.length === 0) return;
    for (const body of this.shown()) {
      const text = body.textContent ?? "";
      if (found.some((path) => text.includes(path)) || body.querySelector("a[data-target]:not(.ag-path)")) this.mark(body);
    }
  }
}

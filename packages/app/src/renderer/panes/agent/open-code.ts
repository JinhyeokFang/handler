import { on } from "../../patch.js";
import { safeMarkdown } from "./sanitize.js";

const PIECE = 2000;

export interface OpenFence {
  head: string;
  mark: string;
  from: number;
}

export function openFence(text: string): OpenFence | null {
  const found = /^(`{3,}|~{3,})([^\n]*)\n/.exec(text);
  if (!found || (found[1]![0] === "`" && found[2]!.includes("`"))) return null;
  return { head: found[0], mark: found[1]!, from: found[0].length };
}

export function fenceCloses(text: string, mark: string, from: number): boolean {
  return new RegExp(`^ {0,3}\\${mark[0]}{${mark.length},}[ \\t]*$`, "m").test(text.slice(from));
}

export function pieceEnd(text: string, from: number): number {
  return text.length - from < PIECE ? from : text.lastIndexOf("\n") + 1 || from;
}

export class OpenCode {
  private readonly tail = document.createElement("span");
  private at: number;

  constructor(
    private readonly code: HTMLElement,
    private readonly fence: OpenFence,
    text: string,
    copy?: (text: string) => void,
  ) {
    this.at = fence.from;
    code.replaceChildren(this.tail);
    const button = code.closest(".ag-block")?.querySelector<HTMLElement>(".ag-block-copy");
    if (button && copy)
      on(button, "click", (event) => {
        event.stopPropagation();
        copy((code.textContent ?? "").replace(/\n+$/, ""));
      });
    this.write(text);
  }

  goesOn(text: string): boolean {
    return this.code.isConnected && !fenceCloses(text, this.fence.mark, this.at);
  }

  write(text: string): void {
    const end = pieceEnd(text, this.at);
    if (end > this.at) this.tail.before(...this.colored(text.slice(this.at, end)));
    this.at = Math.max(this.at, end);
    this.tail.replaceChildren(...this.colored(text.slice(this.at)));
  }

  private colored(text: string): ChildNode[] {
    const { head, mark } = this.fence;
    return text ? [...(safeMarkdown(`${head}${text}\n${mark}`).querySelector("code")?.childNodes ?? [])] : [];
  }
}

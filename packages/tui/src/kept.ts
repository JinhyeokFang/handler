import { readFileSync, writeFileSync } from "node:fs";

export interface View {
  sidebar_width?: number;
  folded?: string[];
}

export class KeptView {
  readonly view: View;

  constructor(private readonly path: string) {
    let view: View = {};
    try {
      view = JSON.parse(readFileSync(path, "utf8")) as View;
    } catch {
      view = {};
    }
    this.view = { ...(typeof view.sidebar_width === "number" ? { sidebar_width: view.sidebar_width } : {}), folded: Array.isArray(view.folded) ? view.folded.filter((each) => typeof each === "string") : [] };
  }

  save(change: View): void {
    Object.assign(this.view, change);
    writeFileSync(this.path, JSON.stringify(this.view), { mode: 0o600 });
  }
}

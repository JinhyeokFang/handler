import type { Pull } from "./pulls.js";

export interface MadeBy {
  pane_id: string | null;
  tab: string;
}

export interface MadeScreen {
  url: string;
  folder: string;
  branch: string | null;
  by: MadeBy | null;
}

export interface MadePull extends Pick<Pull, "url" | "repo" | "number" | "title" | "state" | "draft" | "conflict" | "checks" | "updated_at"> {
  by: MadeBy | null;
}

export interface MadeFile {
  path: string;
  at: number;
}

export interface PaneMade {
  pane_id: string;
  screens: MadeScreen[];
  pulls: MadePull[];
  files: MadeFile[];
}

export interface MadeList {
  type: "made_list";
  panes: PaneMade[];
}

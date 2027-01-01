export interface HerdrImportValues {
  count: number;
  kept: string[];
  unsupported: string[];
}

export interface HerdrImportWorkspace {
  key: string;
  session: string | null;
  label: string;
  cwd: string;
  tabs: { label: string; panes: number; agents: string[] }[];
  imported: boolean;
}

export interface HerdrImportPlugin {
  id: string;
  name: string;
  version: string;
  enabled: boolean;
  state: "new" | "present" | "broken";
  reason: string | null;
}

export interface HerdrImportPreview {
  from: string;
  settings: HerdrImportValues;
  keys: HerdrImportValues;
  workspaces: HerdrImportWorkspace[];
  plugins: HerdrImportPlugin[];
  problems: string[];
}

export interface HerdrImportPicks {
  settings: boolean;
  keys: boolean;
  workspaces: string[];
  agents: boolean;
  plugins: string[];
}

export interface HerdrImportResult {
  settings: number;
  keys: number;
  workspaces: { workspace_id: string; label: string }[];
  agents: number;
  plugins: string[];
  left: { what: string; why: string }[];
}

export function herdrImportLeft(preview: HerdrImportPreview): boolean {
  return preview.settings.count > 0 || preview.keys.count > 0 || preview.workspaces.some((workspace) => !workspace.imported) || preview.plugins.some((plugin) => plugin.state === "new");
}

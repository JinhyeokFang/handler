export const HERDR_MANIFEST_FILE = "herdr-plugin.toml";
export const HERDR_RIGHT_CLICK = "herdr";
export const AGENT_SOURCE = "herdr:";

const HERDR_TOAST = "herdr";

type Table = Record<string, unknown>;

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function agentSource(source: string): string {
  return source.replace(/^handler:/, AGENT_SOURCE);
}

export function currentConfig(table: Table): Table {
  if (!isTable(table.ui) || !isTable(table.ui.toast)) return table;
  const { [HERDR_TOAST]: given, ...toast } = table.ui.toast;
  if (toast.delivery === HERDR_TOAST) toast.delivery = "handler";
  if (isTable(given)) toast.handler = isTable(toast.handler) ? { ...given, ...toast.handler } : (toast.handler ?? given);
  else if (given !== undefined) toast[HERDR_TOAST] = given;
  return { ...table, ui: { ...table.ui, toast } };
}

export function herdrConfigSection(section: string | null): string | null {
  return section === "ui.toast.handler" ? `ui.toast.${HERDR_TOAST}` : null;
}

import { tr } from "@handler/shared/i18n";
import { on } from "../patch.js";

const STATUS_ICONS = new Set(["blocked", "working", "done", "limit", "idle", "unknown"]);
const SVG = "http://www.w3.org/2000/svg";

const PATHS: Record<string, string> = {
  blocked: '<circle cx="8" cy="8" r="7" fill="currentColor"/><rect x="7.1" y="3.6" width="1.8" height="5.6" rx="0.9" style="fill:var(--hx-on-accent)"/><circle cx="8" cy="11.6" r="1.1" style="fill:var(--hx-on-accent)"/>',
  working: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-opacity="0.25" stroke-width="2"/><path d="M8 2a6 6 0 0 1 6 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>',
  done: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M4.8 8.3l2.2 2.2 4.2-4.6" fill="none" style="stroke:var(--hx-on-accent)" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>',
  limit: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M6.2 5.3v5.4M9.8 5.3v5.4" fill="none" style="stroke:var(--hx-on-accent)" stroke-width="1.8" stroke-linecap="round"/>',
  idle: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M5.3 8.2l1.9 1.9 3.6-3.9" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  unknown: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4" stroke-dasharray="2.4 2.2"/>',
  none: '<circle cx="8" cy="8" r="2.2" fill="currentColor"/>',
  error: '<circle cx="8" cy="8" r="7" fill="currentColor"/><path d="M5.6 5.6l4.8 4.8M10.4 5.6l-4.8 4.8" style="stroke:var(--hx-on-accent)" stroke-width="1.7" stroke-linecap="round"/>',
  search: '<circle cx="7" cy="7" r="4.6" fill="none" stroke="currentColor" stroke-width="1.6"/><path d="M10.4 10.4l3.6 3.6" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  pencil: '<path d="M3 13l1-3.5L10.8 2.7a1.4 1.4 0 0 1 2 0l.5.5a1.4 1.4 0 0 1 0 2L6.5 12 3 13z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/>',
  chevronRight: '<path d="M6 3.5L10.5 8 6 12.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  chevronDown: '<path d="M3.5 6L8 10.5 12.5 6" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  folder: '<path d="M1.8 4.2A1.2 1.2 0 0 1 3 3h3.2l1.4 1.5H13a1.2 1.2 0 0 1 1.2 1.2v6.1A1.2 1.2 0 0 1 13 13H3a1.2 1.2 0 0 1-1.2-1.2z" fill="currentColor" fill-opacity="0.85"/>',
  file: '<path d="M4 1.8h5l3 3v9.4H4z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/><path d="M9 1.8v3h3" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round"/>',
  globe: '<circle cx="8" cy="8" r="6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M2 8h12M8 2c2 1.8 2.8 3.8 2.8 6S10 12.2 8 14C6 12.2 5.2 10.2 5.2 8S6 3.8 8 2z" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  pull: '<circle cx="4.5" cy="3.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="4.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><circle cx="11.5" cy="12.5" r="1.6" fill="none" stroke="currentColor" stroke-width="1.3"/><path d="M4.5 5.1v5.8M11.5 10.9V6a2 2 0 0 0-2-2H7.5" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round"/>',
  agent: '<rect x="2.2" y="3.2" width="11.6" height="9.6" rx="3" fill="none" stroke="currentColor" stroke-width="1.4"/><circle cx="6" cy="8" r="1.1" fill="currentColor"/><circle cx="10" cy="8" r="1.1" fill="currentColor"/>',
  terminal: '<rect x="1.8" y="2.8" width="12.4" height="10.4" rx="2" fill="none" stroke="currentColor" stroke-width="1.4"/><path d="M4.6 6.4l2 1.6-2 1.6M8 10h3.4" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>',
  space: '<rect x="1.8" y="2.6" width="5.4" height="5.4" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="8.8" y="2.6" width="5.4" height="5.4" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.3"/><rect x="1.8" y="9.4" width="12.4" height="4" rx="1.3" fill="none" stroke="currentColor" stroke-width="1.3"/>',
  code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  changes: '<path d="M5 2.5v7M1.5 6h7M8.5 12.5h6" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>',
  tasks: '<path d="M2 4.2l1.3 1.3L5.6 3M2 11.2l1.3 1.3 2.3-2.5M8.2 4.5H14M8.2 11.5H14" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  ring: '<circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" stroke-width="1.4"/>',
  close: '<path d="m4 4 8 8M12 4l-8 8" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  pin: '<path d="M6 2h4l-.6 4 2.6 2.4H4L6.6 6z" fill="currentColor"/><path d="M8 8.4V14" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
  toTab: '<path d="M1.8 6.2V4.4A1.4 1.4 0 0 1 3.2 3h9.6a1.4 1.4 0 0 1 1.4 1.4v7.2a1.4 1.4 0 0 1-1.4 1.4H3.2a1.4 1.4 0 0 1-1.4-1.4V6.2zm0 0h5.4V3M8 11.2V7.6M6.3 9.2 8 7.5l1.7 1.7" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>',
  closed: '<rect x="2.5" y="2.5" width="11" height="11" rx="2.5" fill="currentColor"/>',
  prev: '<path d="m10 3-5 5 5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  next: '<path d="m6 3 5 5-5 5" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  list: '<path d="M3 4h10M3 8h10M3 12h10" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  open: '<path d="M9 2.5h4.5V7M13.5 2.5 7.5 8.5M11.5 9.5v3a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1h3" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/>',
  latest: '<path d="m4 3 5 5-5 5M12 3v10" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>',
  diff: '<path d="M5 2v8M2 6h6M10 11h4" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.5-3.6M13 2.5v3h-3" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>',
  edit: '<path d="M10.5 2.5 13.5 5.5 6 13H3v-3z" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"/>',
  ledger: '<path d="M4 2h7l2 2v10H4z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M6 7h5M6 10h5" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"/>',
};

export function icon(name: string, className = ""): SVGSVGElement {
  const node = document.createElementNS(SVG, "svg");
  node.setAttribute("viewBox", "0 0 16 16");
  node.setAttribute("aria-hidden", "true");
  node.setAttribute("data-icon", STATUS_ICONS.has(name) ? `status-${name}` : name);
  node.setAttribute("class", `hx-icon ${className}`.trim());
  node.innerHTML = PATHS[name] ?? PATHS.unknown!;
  return node;
}

const STATUS_TITLES: Record<string, string> = { blocked: tr("common.needs_approval"), limit: tr("common.stopped_by_limit"), working: tr("common.working"), done: tr("common.done"), idle: tr("common.idle"), none: tr("common.no_agent"), unknown: tr("common.unknown") };

export function statusTitle(status: string): string {
  return STATUS_TITLES[status] ?? STATUS_TITLES.unknown!;
}

export function statusIcon(status: string): SVGSVGElement {
  const known = ["blocked", "limit", "working", "done", "idle", "none"].includes(status) ? status : "unknown";
  const node = icon(known, `hx-st-${known}${known === "working" ? " hx-spin" : ""}`);
  const title = document.createElementNS(SVG, "title");
  title.textContent = statusTitle(known);
  node.appendChild(title);
  return node;
}

export function toolIcon(status: "ok" | "error" | "pending"): SVGSVGElement {
  if (status === "ok") return icon("done", "hx-st-done");
  if (status === "error") return icon("error", "hx-st-blocked");
  return icon("working", "hx-st-working hx-spin");
}

export function iconButton(name: string, label: string, hint: string, onClick: () => void): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = "pl-button pl-icon-button";
  button.title = `${label} (${hint})`;
  button.setAttribute("aria-label", label);
  button.appendChild(icon(name));
  on(button, "mousedown", (event) => event.preventDefault());
  on(button, "click", onClick);
  return button;
}

export function textButton(label: string, hint: string | null, onClick: () => void, primary = false): HTMLButtonElement {
  const button = document.createElement("button");
  button.type = "button";
  button.className = `pl-button${primary ? " primary" : ""}`;
  button.textContent = label;
  if (hint) button.title = hint;
  on(button, "mousedown", (event) => event.preventDefault());
  on(button, "click", onClick);
  return button;
}

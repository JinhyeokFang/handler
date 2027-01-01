import { tr } from "@handler/shared/i18n";
import { focusPane } from "./actions.js";
import { bridge } from "./bridge.js";
import { passMessage } from "./message-send.js";
import type { PluginWaiting } from "@handler/shared/plugin-api";
import { waited, type NeedRow } from "./dashboard-model.js";
import { skip, toggleHold, unskip } from "./holds.js";
import { ICONS, iconElement } from "./icons.js";
import { contextMenu, h, showToast } from "./layers.js";
import { quoted } from "@handler/shared/quote";
import { safeMarkdown } from "./panes/agent/sanitize.js";
import { rendererFor } from "./panes-view.js";
import { on } from "./patch.js";
import { store } from "./store.js";

const UNDO_MS = 8000;
const UNDO_TEXT = 60;

type Row = (key: string, className: string, run: () => void, ...children: (Node | string | null)[]) => HTMLElement;

const drafts = new Map<string, string>();
const failures = new Map<string, string>();
const answering = new Set<string>();
let openKey: string | null = null;

export function needsModel(needs: NeedRow[]): unknown {
  return [needs, openKey, [...failures], [...answering]];
}

function takesReply(need: NeedRow): boolean {
  return !!need.ask || need.plugin?.reply === true;
}

export function toggleNeed(needs: NeedRow[], key: string, view: HTMLElement, redraw: () => void): void {
  if (!needs.some((need) => need.key === key && takesReply(need))) return;
  openKey = openKey === key ? null : key;
  redraw();
  if (openKey) view.querySelector<HTMLElement>(".dash-need-reply")?.focus();
  else view.focus();
}

export function skipNeed({ key, skip: asked, text }: NeedRow, view: HTMLElement): void {
  if (openKey === key) openKey = null;
  view.focus({ preventScroll: true });
  skip(asked);
  showToast({ title: tr("dashboard.dismissed"), body: text.length > UNDO_TEXT ? `${text.slice(0, UNDO_TEXT)}…` : text, action: tr("dashboard.undo"), position: store.config.ui.toast.handler.position, durationMs: UNDO_MS, onClick: () => unskip(asked) });
}

function goToNeed({ paneId, workspaceId, ask }: NeedRow): void {
  if (!paneId) {
    if (workspaceId) void bridge.request("workspace.focus", { workspace_id: workspaceId }).catch(() => undefined);
    return;
  }
  void focusPane(paneId).then(() => {
    if (ask) rendererFor(paneId).show?.(ask.uuid);
  });
}

function decide(key: string, waiting: PluginWaiting, answer: string, redraw: () => void): Promise<unknown> {
  answering.add(key);
  failures.delete(key);
  redraw();
  return Promise.resolve(waiting.answer?.(answer)).catch((error: unknown) => {
    answering.delete(key);
    throw error;
  });
}

function failed(key: string, error: unknown, redraw: () => void): void {
  failures.set(key, error instanceof Error ? error.message : String(error));
  redraw();
}

function send({ key, paneId, ask, plugin }: NeedRow, text: string, redraw: () => void): Promise<unknown> {
  if (plugin) return decide(key, plugin, text, redraw);
  return passMessage({ paneId, text: quoted(ask!.text, text) }, (message) => bridge.request("agent.ui.send", { pane_id: paneId, text: message.text, images: message.images, typed: true }));
}

function reply(need: NeedRow, own: string, close: () => void, redraw: () => void): HTMLElement {
  const input = h("textarea", { class: "dash-need-reply", rows: "1", placeholder: tr("dashboard.write_an_answer"), "aria-label": tr("dashboard.write_an_answer_to", { where: need.where }), dataset: { key: `reply:${need.key}`, own } });
  input.value = drafts.get(need.key) ?? "";
  on(input, "input", (event) => drafts.set(need.key, (event.currentTarget as HTMLTextAreaElement).value));
  on(input, "keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      close();
      return;
    }
    if (event.key !== "Enter" || event.shiftKey) return;
    event.preventDefault();
    const field = event.currentTarget as HTMLTextAreaElement;
    const text = field.value.trim();
    if (!text || field.readOnly) return;
    field.readOnly = true;
    failures.delete(need.key);
    void send(need, text, redraw)
      .then(() => {
        drafts.delete(need.key);
        if (openKey === need.key) close();
      })
      .catch((error: unknown) => {
        field.readOnly = false;
        failed(need.key, error, redraw);
      });
  });
  return input;
}

function choices(key: string, waiting: PluginWaiting, redraw: () => void): HTMLElement {
  const { title, text, about = [], options = [], link } = waiting;
  const busy = answering.has(key);
  const picks = options.map(({ label: option, primary }) => {
    const button = h("button", { class: `dash-button${primary ? " primary" : ""}`, type: "button", disabled: busy, dataset: { key: `option:${option}` } }, option);
    on(button, "click", () => void decide(key, waiting, option, redraw).catch((error: unknown) => failed(key, error, redraw)));
    return button;
  });
  const open = link ? h("button", { class: `dash-button${link.primary ? " primary" : ""}`, type: "button", dataset: { key: "link" } }, link.label) : null;
  if (open) on(open, "click", () => bridge.openExternal(link!.url));
  return h(
    "div",
    { class: "dash-need-decision" },
    h("p", { class: "dash-need-about" }, [...(text.includes(title) ? [] : [title]), ...about].join(" · ")),
    picks.length > 0 || open ? h("div", { class: "dash-need-choices" }, open, ...picks) : null,
  );
}

function needRow(need: NeedRow, now: number, row: Row, view: HTMLElement, needs: NeedRow[], redraw: () => void): HTMLElement {
  const { ask, plugin, key, paneId } = need;
  const open = takesReply(need) && openKey === key;
  const toggle = () => toggleNeed(needs, key, view, redraw);
  const line = row(key, "dash-need", () => goToNeed(need), h("span", { class: "dash-need-where", title: need.where }, need.where), h("span", { class: "dash-text", title: open ? "" : need.text }, open ? "" : need.text), h("span", { class: "dash-time" }, waited(need.at, now)));
  on(line, "contextmenu", (event) => {
    event.preventDefault();
    contextMenu(event.clientX, event.clientY, [{ label: tr("dashboard.dismiss_2"), action: () => skipNeed(need, view) }, ...(paneId ? [{ label: tr("dashboard.hold"), action: () => toggleHold(paneId) }] : [])]);
  });
  const ignore = h("button", { class: "icon-button dash-need-skip", type: "button", tabindex: "-1", title: tr("dashboard.remove_from_this_list") }, tr("dashboard.dismiss_2"));
  on(ignore, "click", () => skipNeed(need, view));
  const fold = takesReply(need) ? h("button", { class: "icon-button", type: "button", tabindex: "-1", title: open ? tr("dashboard.collapse_space") : tr("dashboard.expand_to_answer_space"), "aria-expanded": String(open) }, iconElement(open ? ICONS.chevronDown : ICONS.chevronRight)) : null;
  if (fold) on(fold, "click", toggle);
  const failure = failures.get(key);
  const own = ask?.uuid ?? key;
  return h(
    "div",
    { class: "dash-need-item", dataset: { key: `item:${key}` } },
    h("div", { class: "dash-need-line" }, line, ignore, fold),
    open ? h("div", { class: "dash-need-body" }, h("div", { class: "dash-need-full", dataset: { own } }, safeMarkdown(ask?.text ?? need.text))) : null,
    plugin ? choices(key, plugin, redraw) : null,
    open ? h("div", { class: "dash-need-body dash-need-write" }, reply(need, own, toggle, redraw)) : null,
    failure ? h("p", { class: "dash-need-failure" }, tr("dashboard.couldnt_send", { failure })) : null,
  );
}

export function needsSection(needs: NeedRow[], now: number, row: Row, view: HTMLElement, redraw: () => void): (Node | null)[] {
  if (needs.length === 0) return [];
  return [h("h2", { class: "dash-heading" }, tr("dashboard.waiting_for_an_answer")), h("div", { class: "dash-card" }, ...needs.map((need) => needRow(need, now, row, view, needs, redraw)))];
}

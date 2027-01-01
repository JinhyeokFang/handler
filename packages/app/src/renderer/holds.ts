import { tr } from "@handler/shared/i18n";
import { bridge } from "./bridge.js";
import { requestSkip, skipRemains } from "./dashboard-model.js";
import { pluginWaitings } from "./plugin-host.js";
import { promptDialog } from "./layers.js";
import { store } from "./store.js";

const SKIP = "skip:";

let render: () => void = () => undefined;

export function initHolds(value: () => void): void {
  render = value;
}

export function isHeld(paneId: string): boolean {
  return store.holdKey(paneId) !== null;
}

export function holdReason(paneId: string): string | null {
  return store.holdKey(paneId)?.slice(`hold:${paneId}`.length).trim() || null;
}

function remains(key: string): boolean {
  const { snapshot } = store;
  if (key.startsWith("hold:")) return (snapshot?.panes ?? []).some((pane) => pane.pane_id === key.slice("hold:".length).split(" ")[0]);
  return !key.startsWith(SKIP) || !snapshot || skipRemains(key.slice(SKIP.length), snapshot, pluginWaitings());
}

function save(change: (keys: string[]) => string[]): void {
  const keys = change((store.ui.collapsed_space_keys ?? []).filter(remains));
  store.ui.collapsed_space_keys = keys;
  store.uiEdits += 1;
  void bridge.request("client.ui_state.set", { collapsed_space_keys: keys }).catch(() => undefined);
  render();
}

export function release(paneId: string): void {
  const held = store.holdKey(paneId);
  save((keys) => keys.filter((key) => key !== held));
}

export function toggleHold(paneId: string): void {
  if (isHeld(paneId)) return release(paneId);
  promptDialog(tr("window.hold"), "", (reason) => save((keys) => [...keys, `hold:${paneId} ${reason.trim()}`.trimEnd()]), { placeholder: tr("window.reason_optional"), submitLabel: tr("window.hold") });
}

export function isSkipped(key: string): boolean {
  return (store.ui.collapsed_space_keys ?? []).includes(SKIP + key);
}

export function skip(...skipped: string[]): void {
  const added = skipped.map((key) => SKIP + key);
  save((keys) => [...keys.filter((item) => !added.includes(item)), ...added]);
}

export function unskip(...skipped: string[]): void {
  const removed = skipped.filter(isSkipped).map((key) => SKIP + key);
  if (removed.length > 0) save((keys) => keys.filter((item) => !removed.includes(item)));
}

export function unblocked(paneId: string): void {
  unskip(requestSkip(paneId));
}

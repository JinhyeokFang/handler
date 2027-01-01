import { tr } from "@handler/shared/i18n";
import { bridge } from "./bridge.js";
import { h } from "./layers.js";
import { patch } from "./patch.js";
import { toggle } from "./settings/ui.js";

let on: boolean | null = null;
let busy = false;
let failure: string | null = null;
let changes = 0;
let shown = "";

const element = h("div", { class: "dash-awake", title: tr("dashboard.stay_awake_help") });

function paint(): void {
  const next = JSON.stringify([on, busy, failure]);
  if (next === shown) return;
  shown = next;
  const note = failure ?? (on ? tr("dashboard.stay_awake_note") : null);
  patch(element, [
    note ? h("span", { class: `dash-awake-note${failure ? " failed" : ""}` }, note) : null,
    h("span", { class: "dash-awake-label" }, tr("dashboard.stay_awake")),
    toggle(on === true, tr("dashboard.stay_awake"), (value) => void change(value), on === null || busy),
  ]);
}

export function stayAwakeChanged(value: boolean): void {
  changes += 1;
  on = value;
  failure = null;
  paint();
}

export async function loadStayAwake(): Promise<void> {
  const before = changes;
  try {
    const { on: value, supported } = (await bridge.request("stay_awake.get")) as unknown as { on: boolean; supported?: boolean };
    element.classList.toggle("hidden", supported === false);
    if (before !== changes || busy) return;
    on = value;
  } catch {
    if (before !== changes || busy) return;
    on = null;
  }
  paint();
}

async function change(value: boolean): Promise<void> {
  busy = true;
  failure = null;
  paint();
  try {
    const result = (await bridge.request("stay_awake.set", { on: value })) as unknown as { on: boolean };
    changes += 1;
    on = result.on;
  } catch (error) {
    failure = tr(value ? "dashboard.stay_awake_not_on" : "dashboard.stay_awake_not_off", { error: error instanceof Error ? error.message : String(error) });
  } finally {
    busy = false;
    paint();
  }
}

export function stayAwakeSwitch(): HTMLElement {
  paint();
  return element;
}

import type { MachineState } from "@handler/shared";
import { tr } from "@handler/shared/i18n";
import { bridge } from "./bridge.js";
import { ICONS, iconElement } from "./icons.js";
import { h, showToast } from "./layers.js";
import { on } from "./patch.js";
import { store } from "./store.js";

const STATES: Record<MachineState["status"], string> = { checking: tr("window.checking"), reachable: "", reconnecting: tr("window.connecting_again"), "auth required": tr("window.sign_in_required"), error: tr("window.error") };

export const machineKey = (machine: Pick<MachineState, "place">) => `machine:${machine.place}`;

export function machineHeading(machine: MachineState, folded: boolean, count: number | null, toggle: () => void): HTMLElement {
  const { status, error, target, label } = machine;
  const row = h(
    "button",
    { class: `machine-item machine-${status.split(" ")[0]}${folded ? " folded" : ""}`, type: "button", "aria-expanded": String(!folded), dataset: { machineId: machine.id, key: machineKey(machine) }, title: [target, error].filter(Boolean).join("\n") },
    iconElement(folded ? ICONS.chevronRight : ICONS.chevronDown),
    h("span", { class: "machine-name" }, label),
    STATES[status] ? h("span", { class: "machine-state" }, STATES[status]) : folded && count ? h("span", { class: "section-count" }, String(count)) : null,
  );
  on(row, "click", (event) => {
    if (status !== "reachable") bridge.hurryMachine(machine.id);
    if (error && (count === null || (event.target as HTMLElement).closest(".machine-state"))) showToast({ title: tr("window.couldnt_connect_to", { label }), body: error, position: store.config.ui.toast.handler.position });
    else toggle();
  });
  return row;
}

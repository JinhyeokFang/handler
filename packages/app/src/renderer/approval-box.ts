import css from "handler:approval-css";
import { onApprovalColors } from "./approval-colors.js";
import { safeText, safeVar } from "./safe-vars.js";
import { approvalSheet } from "./themes/approval-sheet.js";

interface Dialog {
  readonly element: HTMLElement;
}

export interface ApprovalBox {
  host: HTMLElement;
  root: ShadowRoot;
}

const SEALED = ".ag-permission, .ag-plan, .ag-trust";
const OPEN = new URLSearchParams(location.search).has("open-approvals");
const FIXED: Record<string, string> = { all: "initial", display: "flex", "flex-direction": "column", flex: "0 1 auto", "min-height": "0", direction: "ltr", "unicode-bidi": "normal" };
const boxes = new WeakMap<EventTarget, ApprovalBox>();
const base = new CSSStyleSheet();
const chosen = new CSSStyleSheet();
base.replaceSync(safeText(css).replaceAll(":root", ".ag-safe").replaceAll("@container ag-pane", "@container "));
chosen.insertRule(".ag-safe {}");

onApprovalColors((name, value) => (chosen.cssRules[0] as CSSStyleRule).style.setProperty(safeVar(name), value));

export function sealed<D extends Dialog>(dialog: D, accent: string | null = null): D {
  const { element } = dialog;
  if (!element.matches(SEALED)) return dialog;
  const host = document.createElement("div");
  const kind = ["permission", "plan", "trust"].find((each) => element.classList.contains(`ag-${each}`))!;
  host.className = `ag-sealed ag-sealed-${kind}`;
  for (const [name, value] of Object.entries(FIXED)) host.style.setProperty(name, value, "important");
  const root = host.attachShadow({ mode: OPEN ? "open" : "closed", delegatesFocus: true });
  const safe = document.createElement("div");
  safe.className = "ag-safe agent-text";
  if (accent) safe.style.setProperty(safeVar("--ag-accent"), accent);
  safe.append(element);
  root.append(safe);
  root.adoptedStyleSheets = [base, chosen, approvalSheet()];
  const mark = () => {
    host.classList.toggle("ag-sealed-four", element.querySelectorAll(".ag-choice").length >= 4);
    host.classList.toggle("ag-sealed-noted", element.querySelector(".ag-note:not([hidden])") !== null);
    host.classList.toggle("ag-sealed-editing", element.querySelector(".ag-plan-editor:not([hidden])") !== null);
  };
  mark();
  new MutationObserver(mark).observe(element, { subtree: true, childList: true, attributes: true, attributeFilter: ["hidden"] });
  boxes.set(host, { host, root });
  return { ...dialog, element: host };
}

export function boxOf(element: EventTarget | null): ApprovalBox | null {
  return (element && boxes.get(element)) ?? null;
}

export function innerTarget<T extends EventTarget>(target: T | null): T | null {
  return ((boxOf(target)?.root.activeElement as unknown as T | undefined) ?? null) || target;
}

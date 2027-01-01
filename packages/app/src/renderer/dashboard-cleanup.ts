import { tr } from "@handler/shared/i18n";
import { bridge } from "./bridge.js";
import { machineOf } from "./far-panes.js";
import type { IdleRow } from "./dashboard-model.js";
import { ago } from "./dashboard-model.js";
import { h } from "./layers.js";
import { on as listen } from "./patch.js";

interface Plan {
  pane_id: string;
  can_close: boolean;
  reason: string | null;
  worktree: { path: string; branch: string | null; dirty: number; unpushed: number } | null;
}

interface Outcome {
  closed: boolean;
  worktree_removed: boolean;
  error: string | null;
}

const picked = new Set<string>();
const keepWorktree = new Set<string>();
let plans: Map<string, Plan> | null = null;
let busy = false;
let notes: string[] = [];

function clean(plan: Plan): boolean {
  return plan.worktree !== null && plan.worktree.dirty === 0 && plan.worktree.unpushed === 0;
}

function worktreeText(plan: Plan): string {
  const { branch, path, dirty, unpushed } = plan.worktree!;
  const name = branch ?? path;
  if (clean(plan)) return tr("dashboard.delete_the_worktree_too_the_branch", { name });
  return tr("dashboard.the_worktree_stays", { name, reason: [dirty ? tr("dashboard.changed_files", { count: dirty }) : "", unpushed ? tr("dashboard.unpushed_commits", { count: unpushed }) : ""].filter(Boolean).join(", ") });
}

export function cleanupModel(idle: IdleRow[]): unknown {
  const live = new Set(idle.map((row) => row.paneId));
  for (const id of picked) if (!live.has(id) && !busy) picked.delete(id);
  return [idle, [...picked], [...keepWorktree], plans ? [...plans.values()] : null, busy, notes];
}

export function cleanupSection(idle: IdleRow[], now: number, redraw: () => void, goTo: (paneId: string) => void, made: (paneId: string) => HTMLElement | null): (Node | null)[] {
  if (idle.length === 0 && notes.length === 0) return [];
  const chosen = idle.filter((row) => picked.has(row.paneId));
  const fail = (error: unknown) => {
    busy = false;
    notes = [error instanceof Error ? error.message : String(error)];
    redraw();
  };
  const plan = () => {
    busy = true;
    notes = [];
    redraw();
    const computers = new Set(chosen.map((row) => machineOf(row.paneId)?.id));
    Promise.all([...computers].map((computer) => bridge.request("cleanup.plan", { pane_ids: chosen.map((row) => row.paneId).filter((id) => machineOf(id)?.id === computer) })))
      .then((results) => {
        busy = false;
        plans = new Map((results as unknown as { plans: Plan[] }[]).flatMap((result) => result.plans.map((item) => [item.pane_id, item])));
        redraw();
      })
      .catch(fail);
  };
  const run = async () => {
    busy = true;
    notes = [];
    redraw();
    const targets = chosen.flatMap((row) => {
      const item = plans?.get(row.paneId);
      return item?.can_close ? [{ row, item }] : [];
    });
    const kept = new Set(targets.filter(({ row }) => keepWorktree.has(row.paneId)).map(({ item }) => item.worktree?.path));
    const lastUser = new Map(targets.map(({ row, item }) => [item.worktree?.path, row.paneId]));
    for (const { row, item } of targets) {
      const path = item.worktree?.path;
      const wanted = clean(item) && !kept.has(path) && lastUser.get(path) === row.paneId;
      try {
        const outcome = (await bridge.request("cleanup.run", { pane_id: row.paneId, remove_worktree: wanted })) as unknown as Outcome;
        if (outcome.error) notes.push(`${row.where}: ${outcome.error}`);
        if (outcome.closed) picked.delete(row.paneId);
      } catch (error) {
        notes.push(`${row.where}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    busy = false;
    plans = null;
    keepWorktree.clear();
    redraw();
  };
  const button = (label: string, action: () => void, className = "") => {
    const element = h("button", { class: `dash-button ${className}`, disabled: busy }, label);
    listen(element, "click", action);
    return element;
  };
  const closable = chosen.filter((row) => plans?.get(row.paneId)?.can_close).length;
  const actions = plans
    ? [button(tr("dashboard.cancel"), () => ((plans = null), redraw())), closable > 0 ? button(busy ? tr("dashboard.closing") : tr("dashboard.close", { closable }), () => void run(), "danger") : null]
    : [notes.length > 0 ? button(tr("dashboard.dismiss"), () => ((notes = []), redraw())) : null, chosen.length > 0 ? button(busy ? tr("dashboard.checking") : tr("dashboard.close_selected", { count: chosen.length }), plan) : null];
  const line = (row: IdleRow) => {
    const on = picked.has(row.paneId);
    const item = plans?.get(row.paneId);
    const pick = h(
      "button",
      { class: "dash-row dash-idle", type: "button", tabindex: "-1", role: "checkbox", "aria-checked": String(on), dataset: { key: `idle:${row.paneId}` }, disabled: plans !== null || busy },
      h("span", { class: `dash-check-box${on ? " on" : ""}` }),
      h("span", { class: "dash-need-where", title: row.where }, row.where),
      h("span", { class: "dash-text", title: row.text }, row.text),
      h("span", { class: "dash-time" }, ago(row.at, now)),
    );
    listen(pick, "click", () => {
      if (on) picked.delete(row.paneId);
      else picked.add(row.paneId);
      redraw();
    });
    const go = h("button", { class: "dash-button", type: "button", tabindex: "-1" }, tr("dashboard.go_to_pane"));
    listen(go, "click", () => goTo(row.paneId));
    const parts: Node[] = [h("div", { class: "dash-idle-line" }, pick, go)];
    const links = made(row.paneId);
    if (links) parts.push(links);
    if (on && item && !item.can_close) parts.push(h("p", { class: "dash-idle-note" }, tr("dashboard.cant_be_closed", { reason: item.reason ?? tr("dashboard.no_reason_was_given") })));
    if (on && item?.can_close && item.worktree) {
      const box = h("input", { type: "checkbox", disabled: !clean(item) || busy });
      box.checked = clean(item) && !keepWorktree.has(row.paneId);
      listen(box, "change", (event) => {
        if ((event.currentTarget as HTMLInputElement).checked) keepWorktree.delete(row.paneId);
        else keepWorktree.add(row.paneId);
      });
      parts.push(h("label", { class: "dash-idle-note", title: item.worktree.path }, box, worktreeText(item)));
    }
    return h("div", { dataset: { key: `line:${row.paneId}` } }, ...parts);
  };
  const shown = plans ? chosen : idle;
  return [
    h("h2", { class: "dash-heading" }, h("span", {}, tr("dashboard.ready_to_clean_up")), h("span", { class: "dash-note" }, tr("dashboard.panes_quiet_for_more_than_6")), h("span", { class: "dash-heading-actions" }, ...actions)),
    shown.length > 0 ? h("div", { class: "dash-card" }, ...shown.map(line)) : null,
    ...notes.map((note) => h("p", { class: "dash-idle-note error" }, note)),
  ];
}

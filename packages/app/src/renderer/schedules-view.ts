import { formatDate, hourCycle, tr } from "@handler/shared/i18n";
import { describeScheduleWhen, parseScheduleTimes, scheduleDayNames, type ScheduleInfo, type ScheduleRun, type ScheduleWhen } from "@handler/shared/schedules";
import { errorText } from "./kit/call.js";
import { bridge } from "./bridge.js";
import { h, pushLayer, showToast, type Layer } from "./layers.js";
import { on, patch } from "./patch.js";
import { store } from "./store.js";

let open: Layer | null = null;
let refresh: (() => void) | null = null;

export function schedulesChanged(): void {
  refresh?.();
}

function when(iso: string | null): string {
  if (!iso) return "—";
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "—" : formatDate(date, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: hourCycle() });
}

const STATUS_TEXT: Record<ScheduleRun["status"], string> = { running: tr("schedules.running"), success: tr("schedules.succeeded"), failed: tr("schedules.failed"), timeout: tr("schedules.timed_out"), stopped: tr("schedules.stopped"), interrupted: tr("schedules.interrupted") };

function failed(title: string): (error: unknown) => void {
  return (error) => showToast({ title, body: errorText(error), position: store.config.ui.toast.handler.position });
}

function input(value: string, placeholder = ""): HTMLInputElement {
  const el = h("input", { class: "text-field", type: "text", spellcheck: "false", placeholder }) as HTMLInputElement;
  el.value = value;
  return el;
}

function checkbox(label: string, checked: boolean): { row: HTMLElement; box: HTMLInputElement } {
  const box = h("input", { type: "checkbox" }) as HTMLInputElement;
  box.checked = checked;
  return { row: h("label", { class: "sched-check" }, box, label), box };
}

function editor(schedule: ScheduleInfo | null, done: () => void): HTMLElement {
  const name = input(schedule?.name ?? "", tr("schedules.name"));
  const command = input(schedule?.command ?? "", tr("schedules.shell_command"));
  const cwd = input(schedule?.cwd ?? store.paneCwd(store.focusedPaneId()) ?? "", tr("schedules.folder"));
  const kind = h("select", { class: "sched-select" }, h("option", { value: "every" }, tr("schedules.every_n_minutes")), h("option", { value: "daily" }, tr("schedules.day_and_time"))) as HTMLSelectElement;
  kind.value = schedule?.when.kind ?? "every";
  const minutes = input(schedule?.when.kind === "every" ? String(schedule.when.minutes) : "60", tr("schedules.minutes"));
  const times = input(schedule?.when.kind === "daily" ? schedule.when.times.join(", ") : "09:00", "09:00, 18:00");
  const dayBoxes = scheduleDayNames().map((day, index) => checkbox(day, schedule?.when.kind === "daily" ? schedule.when.days.includes(index) : index >= 1 && index <= 5));
  const timeout = input(String(schedule?.timeout_minutes ?? 30), tr("schedules.minutes"));
  const enabled = checkbox(tr("schedules.on"), schedule?.enabled ?? true);
  const notify = checkbox(tr("schedules.notify_on_failure"), schedule?.notify_on_fail ?? true);
  const catchUp = checkbox(tr("schedules.run_once_on_launch_if_missed"), schedule?.catch_up ?? true);
  const every = h("div", { class: "sched-field" }, h("span", {}, tr("schedules.interval_minutes")), minutes);
  const daily = h("div", { class: "sched-field" }, h("span", {}, tr("schedules.time")), times, h("div", { class: "sched-days" }, ...dayBoxes.map((d) => d.row)));
  const syncKind = () => {
    every.classList.toggle("hidden", kind.value !== "every");
    daily.classList.toggle("hidden", kind.value !== "daily");
  };
  kind.addEventListener("change", syncKind);
  syncKind();
  const error = h("div", { class: "sched-error" });
  const save = h("button", { class: "sched-button primary" }, schedule ? tr("schedules.save") : tr("schedules.create"));
  const cancel = h("button", { class: "sched-button" }, tr("schedules.cancel"));
  cancel.addEventListener("click", done);
  save.addEventListener("click", () => {
    const whenValue: ScheduleWhen = kind.value === "every" ? { kind: "every", minutes: Number(minutes.value) } : { kind: "daily", times: parseScheduleTimes(times.value), days: dayBoxes.flatMap((d, i) => (d.box.checked ? [i] : [])) };
    const payload = { id: schedule?.id, name: name.value.trim(), command: command.value, cwd: cwd.value.trim(), when: whenValue, enabled: enabled.box.checked, timeout_minutes: Number(timeout.value), notify_on_fail: notify.box.checked, catch_up: catchUp.box.checked };
    void bridge
      .request("schedule.save", { schedule: payload })
      .then(done)
      .catch((err: Error) => {
        error.textContent = err.message;
      });
  });
  return h(
    "div",
    { class: "sched-editor" },
    h("div", { class: "sched-field" }, h("span", {}, tr("schedules.name")), name),
    h("div", { class: "sched-field" }, h("span", {}, tr("schedules.command")), command),
    h("div", { class: "sched-field" }, h("span", {}, tr("schedules.folder")), cwd),
    h("div", { class: "sched-field" }, h("span", {}, tr("schedules.when")), kind),
    every,
    daily,
    h("div", { class: "sched-field" }, h("span", {}, tr("schedules.time_limit_minutes")), timeout),
    h("div", { class: "sched-checks" }, enabled.row, notify.row, catchUp.row),
    error,
    h("div", { class: "sched-actions" }, cancel, save),
  );
}

export function openSchedules(): void {
  open?.close();
  const body = h("div", { class: "sched-body" });
  const create = h("button", { class: "sched-button primary" }, tr("schedules.new_schedule"));
  const panel = h("div", { class: "sched-panel" }, h("div", { class: "sched-header" }, h("span", { class: "sched-title" }, tr("schedules.schedules")), create), body);
  let editing: ScheduleInfo | "new" | null = null;
  let expanded: string | null = null;
  let log: { runId: string; text: string } | null = null;
  const load = async () => {
    if (editing) return;
    const data = (await bridge.request("schedule.list", {}).catch((error: unknown) => {
      if (body.childElementCount === 0) body.replaceChildren(h("div", { class: "sched-empty" }, tr("schedules.couldnt_read_the_schedules", { error: errorText(error) })));
      return null;
    })) as unknown as { schedules: ScheduleInfo[]; runs: ScheduleRun[] } | null;
    if (!data || editing) return;
    if (data.schedules.length === 0) {
      body.replaceChildren(h("div", { class: "sched-empty" }, tr("schedules.no_scheduled_commands_click_new_schedule")));
      return;
    }
    patch(
      body,
      data.schedules.map((schedule) => {
        const runs = data.runs.filter((r) => r.schedule_id === schedule.id).sort((a, b) => b.started_at.localeCompare(a.started_at));
        const last = runs[0];
        const act = (label: string, method: string) => {
          const b = h("button", { class: "sched-button" }, label);
          on(b, "click", (event) => {
            event.stopPropagation();
            void bridge.request(method, { schedule_id: schedule.id }).then(() => void load(), failed(tr("schedules.failed_2", { label, name: schedule.name })));
          });
          return b;
        };
        const edit = h("button", { class: "sched-button" }, tr("schedules.edit"));
        on(edit, "click", (event) => {
          event.stopPropagation();
          editing = schedule;
          body.replaceChildren(editor(schedule, close));
        });
        const remove = h("button", { class: "sched-button danger" }, tr("schedules.delete"));
        on(remove, "click", (event) => {
          event.stopPropagation();
          void bridge.confirm(tr("schedules.delete_schedule"), tr("schedules.delete_the_schedule", { name: schedule.name }), tr("schedules.delete")).then((ok) => ok && void bridge.request("schedule.delete", { schedule_id: schedule.id }).then(() => void load(), failed(tr("schedules.couldnt_delete_the_schedule"))));
        });
        const toggle = h("input", { type: "checkbox", title: schedule.enabled ? tr("schedules.on_2") : tr("schedules.off") }) as HTMLInputElement;
        toggle.checked = schedule.enabled;
        on(toggle, "click", (event) => event.stopPropagation());
        on(toggle, "change", (event) => void bridge.request("schedule.save", { schedule: { id: schedule.id, enabled: (event.currentTarget as HTMLInputElement).checked } }).catch(failed(tr("schedules.couldnt_change_the_schedule"))).then(() => void load()));
        const row = h(
          "div",
          { class: `sched-row${schedule.enabled ? "" : " disabled"}` },
          toggle,
          h("div", { class: "sched-main" }, h("div", { class: "sched-name" }, schedule.name), h("div", { class: "sched-sub" }, tr("schedules.next", { when: describeScheduleWhen(schedule.when), detail: schedule.enabled ? when(schedule.next) : "—", command: schedule.command }))),
          h("span", { class: `sched-status ${schedule.running ? "running" : (last?.status ?? "none")}` }, schedule.running ? tr("schedules.running") : last ? `${STATUS_TEXT[last.status]} ${when(last.started_at)}` : tr("schedules.never_run")),
          schedule.running ? act(tr("schedules.stop"), "schedule.stop") : act(tr("schedules.run_now"), "schedule.run"),
          edit,
          remove,
        );
        on(row, "click", () => {
          expanded = expanded === schedule.id ? null : schedule.id;
          log = null;
          void load();
        });
        const box = h("div", { class: "sched-item", dataset: { key: schedule.id } }, row);
        if (expanded === schedule.id) {
          box.append(
            h(
              "div",
              { class: "sched-runs" },
              ...(runs.length
                ? runs.map((run) => {
                    const line = h("button", { class: `sched-run ${run.status}`, dataset: { key: run.id } }, h("span", {}, when(run.started_at)), h("span", {}, STATUS_TEXT[run.status]), h("span", {}, run.exit_code === null ? "" : tr("schedules.code", { exitCode: run.exit_code })), h("span", { class: "sched-run-tail" }, run.tail.split("\n").filter(Boolean).pop() ?? ""));
                    on(line, "click", () => {
                      void bridge.request("schedule.log", { run_id: run.id }).then((res) => {
                        const r = res as unknown as { log: string; truncated: boolean };
                        log = { runId: run.id, text: (r.truncated ? tr("schedules.beginning_omitted") : "") + r.log };
                        void load();
                      });
                    });
                    return line;
                  })
                : [h("div", { class: "sched-empty" }, tr("schedules.no_runs_yet"))]),
              log && runs.some((r) => r.id === log!.runId) ? h("pre", { class: "sched-log" }, log.text || tr("schedules.no_output")) : null,
            ),
          );
        }
        return box;
      }),
    );
  };
  const close = () => {
    editing = null;
    void load();
  };
  create.addEventListener("click", () => {
    editing = "new";
    body.replaceChildren(editor(null, close));
  });
  refresh = () => void load();
  open = pushLayer({
    element: panel,
    kind: "schedules",
    onClose: () => {
      open = null;
      refresh = null;
    },
    handleKey: (event) => {
      if (event.key === "Escape") {
        if (editing) close();
        else open?.close();
        return true;
      }
      return false;
    },
  });
  void load();
}

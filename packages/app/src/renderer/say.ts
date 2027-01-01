import { tr } from "@handler/shared/i18n";
import type { SessionSnapshot } from "@handler/shared";
import { errorText } from "./kit/call.js";
import { bridge } from "./bridge.js";
import { passMessage } from "./message-send.js";
import { sessionsOf, STATUS_LABEL } from "./dashboard-model.js";
import { statusElement } from "./icons.js";
import { h, layerOfKind, pushLayer } from "./layers.js";
import { on } from "./patch.js";
import { store } from "./store.js";

let unsent = "";

export function openSayDialog(checked: string[] = []): void {
  layerOfKind("say")?.close();
  const teams = sessionsOf(store.snapshot as SessionSnapshot);
  const boxes = new Map<string, HTMLInputElement>();
  const failures = new Map<string, HTMLElement>();
  let sending = false;

  const prompt = h("textarea", { class: "text-field task-prompt", rows: "3", placeholder: tr("window.enter_a_message"), "aria-label": tr("window.message") });
  prompt.value = unsent;
  const problem = h("div", { class: "task-error" });
  const cancel = h("button", { class: "dialog-button", type: "button" }, tr("window.cancel"));
  const send = h("button", { class: "dialog-button primary", type: "button" }, tr("window.send"));
  const chosen = () => [...boxes].filter(([, box]) => box.checked && !box.disabled).map(([paneId]) => paneId);
  const paint = () => {
    const count = chosen().length;
    send.textContent = sending ? tr("window.sending") : count > 0 ? tr("window.send_to_session", { count }) : tr("window.send");
    send.disabled = sending || count === 0 || !prompt.value.trim();
    prompt.readOnly = sending;
  };
  const list = h(
    "div",
    { class: "say-list" },
    ...teams.map((team) => {
      const open = team.sessions.filter((session) => session.status !== "blocked");
      const all = h("button", { class: "say-team", type: "button", disabled: open.length === 0, title: tr("window.selects_or_deselects_this_whole_workspace") }, team.label);
      on(all, "click", () => {
        const every = open.every((session) => boxes.get(session.paneId)!.checked);
        for (const session of open) boxes.get(session.paneId)!.checked = !every;
        paint();
      });
      return h(
        "div",
        { class: "say-group" },
        all,
        ...team.sessions.map((session) => {
          const box = h("input", { type: "checkbox", disabled: session.status === "blocked" });
          box.checked = session.status !== "blocked" && checked.includes(session.paneId);
          box.addEventListener("change", paint);
          boxes.set(session.paneId, box);
          const failure = h("span", { class: "say-failure" });
          failures.set(session.paneId, failure);
          return h("label", { class: "say-session" }, box, statusElement(session.status, store.config.ui.status_indicators), h("span", { class: "say-name" }, session.tab), failure, h("span", { class: "dash-time" }, session.status === "blocked" ? tr("window.cant_send", { blocked: STATUS_LABEL.blocked }) : STATUS_LABEL[session.status]));
        }),
      );
    }),
  );
  if (teams.length === 0) list.append(h("div", { class: "task-empty" }, tr("window.no_open_claude_sessions")));
  const panel = h("div", { class: "dialog task-dialog", role: "dialog", "aria-label": tr("window.send_a_message_to_several_sessions") }, h("div", { class: "task-title" }, tr("window.send_a_message_to_several_sessions")), h("div", { class: "task-label" }, tr("window.message")), prompt, h("div", { class: "task-label" }, tr("window.send_to")), list, problem, h("div", { class: "dialog-buttons" }, cancel, send));

  const run = async () => {
    const text = prompt.value.trim();
    const targets = chosen();
    if (sending || !text || targets.length === 0) return;
    sending = true;
    problem.textContent = "";
    paint();
    const results = await Promise.allSettled(targets.map((paneId) => passMessage({ paneId, text }, (message) => bridge.request("agent.ui.send", { pane_id: paneId, text: message.text, images: message.images, typed: true }))));
    sending = false;
    let failed = 0;
    results.forEach((result, index) => {
      const paneId = targets[index]!;
      const lost = result.status === "rejected";
      failures.get(paneId)!.textContent = lost ? errorText(result.reason) : "";
      boxes.get(paneId)!.checked = lost;
      if (lost) failed += 1;
    });
    if (failed === 0) {
      prompt.value = "";
      layer.close();
      return;
    }
    unsent = text;
    problem.textContent = tr("window.couldnt_send_to_of_session_only", { count: targets.length, failed });
    paint();
  };

  prompt.addEventListener("input", paint);
  cancel.addEventListener("click", () => layer.close());
  send.addEventListener("click", () => void run());
  const layer = pushLayer({
    element: panel,
    kind: "say",
    onClose: () => {
      unsent = sending ? "" : prompt.value;
    },
    handleKey(event) {
      if (event.isComposing || event.keyCode === 229) return false;
      const target = event.target as HTMLElement | null;
      if (event.key === "Escape") {
        layer.close();
        return true;
      }
      if (event.key === "Tab") {
        const stops = [prompt, ...panel.querySelectorAll<HTMLButtonElement | HTMLInputElement>(".say-team, .say-session input"), cancel, send].filter((element) => !element.disabled);
        const index = stops.indexOf(document.activeElement as (typeof stops)[number]);
        stops[(index + (event.shiftKey ? -1 : 1) + stops.length) % stops.length]!.focus();
        return true;
      }
      if (event.key === "Enter" && !event.shiftKey) {
        if (target instanceof HTMLButtonElement && target !== send) target.click();
        else void run();
        return true;
      }
      if (event.key === " " && target !== prompt && (target instanceof HTMLButtonElement || target instanceof HTMLInputElement)) {
        target.click();
        return true;
      }
      return false;
    },
  });
  paint();
  requestAnimationFrame(() => {
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  });
}

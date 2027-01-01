import { nameOf } from "@handler/shared/talk/home";
import { paneCan } from "@handler/shared/agent-features";
import { agentDisplayName } from "@handler/shared/agent-names";
import { tr } from "@handler/shared/i18n";
import type { AgentUiForkedResult, AgentUiForkInfo, AgentUiForkInfoResult, AgentUiForkPlacement } from "@handler/shared";
import { errorText } from "./kit/call.js";
import { bridge } from "./bridge.js";
import { passedText } from "./message-send.js";
import { ICONS, iconElement } from "./icons.js";
import { h, layerOfKind, pushLayer, showToast } from "./layers.js";
import { patch } from "./patch.js";
import { registerAppAction } from "./plugin-host.js";
import { store } from "./store.js";

export interface CloneRequest {
  paneId: string;
  messageUuid?: string | null;
  placement?: AgentUiForkPlacement;
  prompt?: string;
}

const PLACES: { placement: AgentUiForkPlacement; label: string; icon: string }[] = [
  { placement: "right", label: tr("window.right"), icon: ICONS.splitRight },
  { placement: "down", label: tr("window.down"), icon: ICONS.splitDown },
  { placement: "tab", label: tr("window.new_tab"), icon: ICONS.newTab },
];
const PERMISSIONS: Record<string, string> = {
  default: tr("window.ask_before_edits"),
  acceptEdits: tr("window.accept_edits"),
  bypassPermissions: tr("window.bypass_permissions"),
  plan: tr("window.plan_mode"),
  dontAsk: tr("window.deny_if_approval_is_needed"),
  auto: tr("window.auto_mode"),
};
const REFRESH_MS = 250;

let lastPlacement: AgentUiForkPlacement = "right";

function toast(title: string, body: string | null): void {
  showToast({ title, body, position: store.config.ui.toast.handler.position, durationMs: 6000 });
}

export function canClonePane(paneId: string | null | undefined): paneId is string {
  return paneCan(store.pane(paneId), "fork");
}

export const canMovePane = (paneId: string | null | undefined): boolean => paneCan(store.pane(paneId), "move");
export const canCloneFrom = (paneId: string | null | undefined): boolean => paneCan(store.pane(paneId), "forkAt");

export async function cloneSession(request: CloneRequest): Promise<boolean> {
  try {
    const result = (await bridge.request("agent.ui.fork", {
      pane_id: request.paneId,
      placement: request.placement ?? "right",
      focus: true,
      ...(request.messageUuid ? { message_uuid: request.messageUuid } : {}),
      ...(request.prompt ? { prompt: await passedText(null, request.prompt), typed: true } : {}),
    })) as unknown as AgentUiForkedResult;
    if (result.info.busy && !request.messageUuid && result.info.left_text.length > 0) toast(tr("window.opened", { label: result.info.label }), tr("window.not_carried_over", { left: result.info.left_text.join(", ") }));
    return true;
  } catch (error) {
    toast(tr("window.couldnt_duplicate_the_session"), errorText(error));
    return false;
  }
}

function describe(info: AgentUiForkInfo, fromMessage: boolean, agent: string): (HTMLElement | null)[] {
  const folder = nameOf(info.cwd);
  const speaker = info.last?.role === "user" ? tr("window.me") : agent;
  const facts: [string, string][] = [
    [tr("window.new_name"), info.label],
    [tr("window.model"), [info.model ?? tr("window.default"), info.effort].filter(Boolean).join(" · ")],
    [tr("window.permissions"), info.permission_name ?? PERMISSIONS[info.permission_mode] ?? info.permission_mode],
    [tr("window.folder"), folder],
  ];
  return [
    h(
      "div",
      { class: "clone-block" },
      h("div", { class: "clone-heading" }, tr("window.conversation_to_carry_over"), h("span", { class: "clone-count" }, tr("window.request", { prompts: info.prompts }))),
      info.last ? h("div", { class: "clone-quote" }, h("span", { class: "clone-speaker" }, speaker), info.last.text) : h("div", { class: "clone-quote empty" }, tr("window.starts_with_an_empty_conversation")),
    ),
    info.draft ? h("div", { class: "clone-block" }, h("div", { class: "clone-heading" }, tr("window.text_for_the_new_panes_input")), h("div", { class: "clone-quote" }, info.draft)) : null,
    info.left_text.length > 0
      ? h(
          "div",
          { class: `clone-block clone-left${info.busy && !fromMessage ? " busy" : ""}` },
          h("div", { class: "clone-heading" }, info.busy && !fromMessage ? tr("window.still_in_progress_so_not_carried") : tr("window.not_carried_over_2")),
          h("ul", {}, ...info.left_text.map((text) => h("li", {}, text))),
        )
      : null,
    h("dl", { class: "clone-facts" }, ...facts.flatMap(([name, value]) => [h("dt", {}, name), h("dd", { title: name === tr("window.folder") ? info.cwd : value }, value)])),
  ];
}

export function openCloneDialog(request: CloneRequest): void {
  if (!canClonePane(request.paneId)) {
    toast(tr("window.this_conversation_cant_be_duplicated"), null);
    return;
  }
  layerOfKind("clone")?.close();
  const messageUuid = request.messageUuid ?? null;
  let selected = PLACES.findIndex((place) => place.placement === lastPlacement);
  let ready = false;
  let busy = false;
  let closed = false;
  let asked = 0;
  let timer = 0;

  const body = h("div", { class: "clone-body" }, h("div", { class: "clone-loading" }, tr("window.loading_the_conversation")));
  const name = h("div", { class: "clone-source" });
  const buttons = PLACES.map((place, index) => {
    const button = h("button", { class: "clone-place", type: "button" }, iconElement(place.icon, "icon clone-place-icon"), h("span", {}, place.label), h("kbd", {}, String(index + 1)));
    button.addEventListener("click", () => choose(index));
    button.addEventListener("focus", () => select(index));
    return button;
  });
  const places = h("div", { class: "clone-places" }, ...buttons);
  const panel = h("div", { class: "dialog clone-dialog", role: "dialog", tabindex: "-1", "aria-label": tr("window.duplicate_session") }, h("div", { class: "clone-title" }, messageUuid ? tr("window.duplicate_from_here") : tr("window.duplicate_session")), name, body, places);

  const paint = () => {
    buttons.forEach((button, index) => {
      button.classList.toggle("selected", index === selected);
      button.disabled = !ready || busy;
    });
  };
  const select = (index: number) => {
    selected = (index + PLACES.length) % PLACES.length;
    paint();
  };
  const choose = (index: number) => {
    select(index);
    if (!ready || busy) return;
    busy = true;
    paint();
    lastPlacement = PLACES[selected]!.placement;
    void cloneSession({ ...request, placement: lastPlacement }).then((done) => {
      busy = false;
      if (done) layer.close();
      else paint();
    });
  };
  const load = async () => {
    const turn = ++asked;
    try {
      const { info } = (await bridge.request("agent.ui.fork_info", { pane_id: request.paneId, ...(messageUuid ? { message_uuid: messageUuid } : {}) })) as unknown as AgentUiForkInfoResult;
      if (closed || turn !== asked) return;
      name.textContent = info.name;
      patch(body, describe(info, messageUuid !== null, agentDisplayName(store.pane(request.paneId)?.agent)));
      ready = true;
      paint();
      if (!panel.contains(document.activeElement) || document.activeElement === panel) buttons[selected]!.focus();
    } catch (error) {
      if (closed || turn !== asked) return;
      body.replaceChildren(h("div", { class: "clone-error" }, errorText(error)));
      ready = false;
    }
    paint();
  };
  const unsubscribe = bridge.onEvent((event) => {
    if (event.event !== "agent_state" || (event.data as { pane_id?: string } | undefined)?.pane_id !== request.paneId) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void load(), REFRESH_MS);
  });
  const layer = pushLayer({
    element: panel,
    kind: "clone",
    onClose: () => {
      closed = true;
      window.clearTimeout(timer);
      unsubscribe();
    },
    handleKey(event) {
      if (event.metaKey || event.ctrlKey || event.altKey) return false;
      if (event.key === "Escape") {
        layer.close();
        return true;
      }
      const digit = /^Digit([1-3])$/.exec(event.code);
      if (digit) {
        choose(Number(digit[1]) - 1);
        return true;
      }
      if (event.key === "Enter") {
        choose(selected);
        return true;
      }
      if (event.key === "ArrowRight" || event.key === "ArrowDown" || (event.key === "Tab" && !event.shiftKey)) {
        select(selected + 1);
        return true;
      }
      if (event.key === "ArrowLeft" || event.key === "ArrowUp" || event.key === "Tab") {
        select(selected - 1);
        return true;
      }
      return false;
    },
  });
  paint();
  panel.focus();
  void load();
}

export function cloneFocused(placement?: AgentUiForkPlacement): void {
  const paneId = store.focusedPaneId();
  if (!paneId) return;
  if (!placement) openCloneDialog({ paneId });
  else if (canClonePane(paneId)) void cloneSession({ paneId, placement });
  else toast(tr("window.this_conversation_cant_be_duplicated"), null);
}

for (const placement of ["right", "tab"] as const) {
  registerAppAction(`handler.clone.${placement}`, async (context) => {
    if (canClonePane(context.focused_pane_id)) await cloneSession({ paneId: context.focused_pane_id, placement });
    else await bridge.request("plugin.action.invoke", { action_id: `handler.clone.${placement}`, context });
  });
}

window.addEventListener("handler:clone-session", (event) => {
  const request = (event as CustomEvent<CloneRequest>).detail;
  if (request.placement) void cloneSession(request);
  else openCloneDialog(request);
});

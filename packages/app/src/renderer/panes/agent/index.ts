import { lastAnswerMark } from "@handler/shared/speaker";
import { formatDate, locale, tr } from "@handler/shared/i18n";
import type {
  AgentDraftEvent,
  AgentMessageEvent,
  AgentRequestEvent,
  AgentRequestResolvedEvent,
  AgentStateEvent,
  AgentWorkEvent,
  AgentUiFile,
  AgentUiEarlierResult,
  AgentUiHistoryResult,
  AgentUiImage,
  AgentUiRequest,
  AgentUiState,
  ClaudeSdkStatus,
  AgentUiUnqueuedResult,
  EventEnvelope,
  PaneInfo,
} from "@handler/shared";
import type { HandlerBridge } from "../../bridge.js";
import { registerPaneRenderer, type PaneRenderer } from "../registry.js";
import { hasAppAction, host, onAgentProfilesChanged, pluginAgentProfiles, runAppAction } from "../../plugin-host.js";
import { provideTalk } from "./pick.js";
import { openFile } from "../../side/side.js";
import { isModifierOnly, typedKey } from "../../keys.js";
import { pickSessionFolder } from "../../folders.js";
import { openLink } from "../../link-click.js";
import { innerTarget, sealed, sealedPick, watchApproval } from "../../approval-box.js";
import { passedText, passMessage } from "../../message-send.js";
import { shortenHome } from "../../home.js";
import { store } from "../../store.js";
import { isFar, pathOf } from "../../far-panes.js";
import "./agent.css";
import { AGENT_UI_EVENTS, AGENT_UI_METHODS } from "./constants.js";
import { dropTempFile, newTempFile, onWindows, shellQuote } from "./own-temp.js";
import { FileLinks } from "./file-links.js";
import { Composer, type ComposerDraft, type SlashCommandInfo } from "./composer.js";
import {
  elicitationDialog,
  helpBody,
  infoDialog,
  listDialog,
  choiceDialog,
  permissionDialog,
  planChoiceDialog,
  planDialog,
  questionDialog,
  rewindActionDialog,
  rewindDialog,
  trustDialog,
  refusalDialog,
  remoteDialog,
  userDialog,
  type Dialog,
  type PermissionResultLike,
} from "./dialogs.js";
import { leads } from "../../windows.js";
import { kindOf, onWorkspaceKindsChanged } from "../../workspace-kinds.js";
import { draftOf, keepDraft, pictureFiles, readPictures, savedDraft } from "./drafts.js";
import { EarlierTalk, type EarlierSource } from "./earlier.js";
import { createFind, type SavedConversationFind } from "./find.js";
import { icon } from "./icons.js";
import { laterAsk } from "./later.js";
import { createLightbox } from "./lightbox.js";
import { collectOutputs, MentionReader, type Output } from "./outputs.js";
import { Pictures } from "./pictures.js";
import { changesPull } from "./pull-request.js";
import { OPENED_OUTSIDE, openFileViewer, VIEWED } from "./viewer.js";
import { TodoPanel, type TodoList } from "./todos.js";
import { findNeighbors, type Neighbor } from "./neighbors.js";
import { Keybindings } from "./keybindings.js";
import { createManager, MANAGE_COMMANDS } from "./manage.js";
import { createSelectionMenu } from "./selection-menu.js";
import { createSentBar, isSent } from "./sent.js";
import { RESUME_TEXT, type StopAction } from "./stops.js";
import { editorModeOf, forgetClaudeSettings } from "./claude-settings.js";
import { modesOf, StatusArea } from "./status.js";
import { agentCan, type AgentFeature } from "@handler/shared/agent-features";
import { agentDisplayName } from "@handler/shared/agent-names";
import { CLAUDE_EFFORTS } from "@handler/shared/claude-modes";
import { stillTyping } from "@handler/shared/talk/typing";
import { Transcript, type Item } from "./transcript.js";
import { el, restoreFolds, toolText, TranscriptView, type ScrollAnchor } from "./view.js";
import { intercepted, intercepting, onInterceptsChanged } from "../../intercepts.js";
import { focusPart, livePart, onPartsChanged, partReplaced, steadyPart } from "../../parts.js";
import { onThemeFonts, playThemeSound } from "../../themes/index.js";

const QUICK_PAINT_MS = 8;
const LONGEST_REST_MS = 150;
const SHOW_FRAMES = 120;
const EARLIER_WAIT_MS = 1500;

type Json = Record<string, any>;

const GUI_COMMANDS: SlashCommandInfo[] = [
  { name: "help", description: tr("chat.show_shortcuts_and_commands"), argumentHint: "" },
  { name: "resume", description: tr("chat.continue_a_past_conversation"), argumentHint: tr("chat.session_id"), aliases: ["continue"] },
  { name: "branch", description: tr("chat.branch_the_conversation_into_a_new"), argumentHint: "" },
  { name: "exit", description: tr("chat.end_the_session"), argumentHint: "", aliases: ["quit"] },
  { name: "model", description: tr("chat.change_model"), argumentHint: "[model]" },
  { name: "effort", description: tr("chat.change_effort"), argumentHint: "[low|medium|high|xhigh|max]" },
  { name: "plan", description: tr("chat.switch_to_plan_mode"), argumentHint: "[description]" },
  { name: "rewind", description: tr("chat.rewind_the_conversation"), argumentHint: "", aliases: ["checkpoint"] },
  { name: "tasks", description: tr("chat.view_or_stop_background_tasks"), argumentHint: "", aliases: ["bashes"] },
  { name: "open", description: tr("chat.open_prs_urls_and_files_from"), argumentHint: "" },
  { name: "report", description: tr("chat.write_a_report_of_what_this"), argumentHint: "" },
  { name: "review", description: tr("chat.review_files_this_session_changed_and"), argumentHint: "", aliases: ["changes"] },
  { name: "todos", description: tr("chat.show_this_sessions_to_dos"), argumentHint: tr("chat.text_to_add"), aliases: ["todo"] },
  { name: "copy", description: tr("chat.copy_the_last_answer"), argumentHint: "[N]" },
  { name: "export", description: tr("chat.copy_the_whole_conversation_as_text"), argumentHint: "" },
  { name: "status", description: tr("chat.show_session_model_and_connection_status"), argumentHint: "" },
  { name: "clone", description: tr("chat.choose_where_to_duplicate_this_session"), argumentHint: "" },
  { name: "fork", description: tr("chat.duplicate_this_conversation_into_a_new"), argumentHint: "[prompt]" },
  { name: "focus", description: tr("chat.show_only_your_messages_tool_counts"), argumentHint: "" },
  { name: "remote-control", description: tr("chat.continue_this_conversation_on_your_phone"), argumentHint: "", aliases: ["rc"] },
  { name: "color", description: tr("chat.change_this_panes_color"), argumentHint: "[color|default]" },
  ...MANAGE_COMMANDS,
];

const NEEDS: Record<string, AgentFeature> = {
  resume: "sessions",
  continue: "sessions",
  branch: "fork",
  fork: "fork",
  clone: "fork",
  plan: "plan",
  rewind: "rewind",
  checkpoint: "rewind",
  report: "aside",
  btw: "aside",
  "remote-control": "remote",
  rc: "remote",
  "add-dir": "addFolder",
  cd: "move",
  plugin: "settings",
  skills: "settings",
  keybindings: "settings",
  statusline: "statusLine",
};
const COMPACTS = /^\/(?:compact|compress)\s*$/;
const OPENS_FILES = new Set(["config", "settings", "permissions", "allowed-tools", "memory", "hooks"]);

function shellsOf(state: AgentUiState | null): string[] {
  return state?.background.flatMap(({ kind, name }) => (kind === "shell" ? [name] : [])) ?? [];
}

function shortTime(ms: number): string {
  const date = new Date(ms);
  return `${date.toLocaleDateString(locale())} ${formatDate(date, { hour: "2-digit", minute: "2-digit" })}`;
}

interface SavedAgentView {
  draft: ComposerDraft | null;
  scroll: ScrollAnchor | null;
  folds: [string, boolean][];
  opened?: string[];
  reach?: number | null;
  planHidden?: boolean;
  expanded: boolean;
  focusMode: boolean;
  file: string | null;
  openingDraftUsed: boolean;
  find?: SavedConversationFind | null;
}

export function createAgentRenderer(paneId: string, bridge: HandlerBridge, info: PaneInfo | undefined): PaneRenderer {
  const element = el("div", "pane-agent");
  element.dataset.paneId = paneId;
  element.tabIndex = -1;
  const transcript = new Transcript();
  let state: AgentUiState | null = null;
  let requests: AgentUiRequest[] = [];
  let sdkCommands: SlashCommandInfo[] = [];
  let models: Json[] = [];
  let snippets: { name: string; text: string }[] = [];
  let expanded = false;
  let focusMode = false;
  let overlay: Dialog | null = null;
  let remoteOverlay: Dialog | null = null;
  let requestDialog: { id: string; dialog: Dialog } | null = null;
  let accent: string | null = null;
  let trust: Dialog | null = null;
  let loaded = false;
  let loads = 0;
  let unfilled = false;
  let stale = false;
  let pending: EventEnvelope[] = [];
  let lastEscape = 0;
  let lastCtrlC = 0;
  let ctrlX = 0;
  let thinkingOff = false;
  let frame = 0;
  let resting = 0;
  let paintCost = 0;
  let statusDue = true;
  let disposed = false;
  let openingDraftUsed = false;
  let draftsOf: string | null = null;
  let typing = false;
  let adopting: string | null = null;
  let carried = false;
  let toastTimer = 0;

  let asked = new Set<string>();
  const pictures = new Pictures();
  const imageCache = new Map<string, Promise<string>>();
  const loadOnce = (key: string, params: Record<string, unknown>): Promise<string> => {
    let promise = imageCache.get(key);
    if (!promise) {
      promise = call(AGENT_UI_METHODS.image, params).then((result) => {
        const r = result as unknown as { media_type: string; data: string };
        return pictures.url(key, r.media_type, r.data);
      });
      promise.catch(() => imageCache.delete(key));
      imageCache.set(key, promise);
    }
    return promise;
  };
  const loadImage = (uuid: string) => loadOnce(uuid, { uuid });
  const loadPicture = (url: string) => {
    const { uuid, tool_use_id, index, at } = laterAsk(url)!;
    return loadOnce(url, { uuid, tool_use_id, index, ...(at === undefined ? {} : { at }) });
  };
  const profilesHere = () => pluginAgentProfiles(state?.agent ?? "claude");
  const can = (feature: AgentFeature) => agentCan(state, feature);
  const agentName = () => agentDisplayName(state?.agent ?? info?.agent);
  const cwdNow = () => state?.cwd ?? transcript.info.cwd ?? info?.cwd ?? null;
  const resumeLimit = (on: boolean) => void call(AGENT_UI_METHODS.limitResume, { on }).catch(showError);
  const afterStop = (action: StopAction) => {
    if (action === "profile") return profilesHere()?.pick(paneId);
    view.scrollToEnd();
    void call(AGENT_UI_METHODS.send, { text: RESUME_TEXT, images: [] }).catch((error: unknown) => {
      const stop = transcript.lastStop();
      if (stop) transcript.refresh(stop);
      schedule();
      showError(error);
    });
  };
  const showText = (text: string) => String(intercepted("message.show", { paneId, text }, (value) => value.text) ?? text);
  const dressMessage = (item: Item, node: HTMLElement) =>
    livePart("chat.message", `${paneId} ${item.id}`, node, () => ({
      paneId,
      id: item.id,
      kind: item.kind,
      text: item.kind === "tool" ? toolText(item, cwdNow()) : item.kind === "incoming" ? item.body : "text" in item ? item.text : "",
      tool: item.kind === "tool" ? item.name : null,
      streaming: "streaming" in item && item.streaming === true,
    }));
  const links = new FileLinks(bridge, cwdNow, () => view.element.querySelectorAll<HTMLElement>(".ag-md"));
  const view: TranscriptView = new TranscriptView(transcript, dressMessage, () => ({ cwd: cwdNow(), links, show: intercepting("message.show") ? showText : undefined, expanded, focus: focusMode, working: busy(), loadImage, loadPicture, shellRuns, asking: (toolUseId) => asked.has(toolUseId), limit: state?.limit ?? null, resumeLimit, afterStop, edits: can("rewind"), skipsEdit: (text) => (state?.agent ?? "claude") !== "claude" && COMPACTS.test(text), forks: can("forkAt"), agent: agentName() }));
  const copyText = (text: string) => {
    bridge.writeClipboard(text);
    showToast(tr("chat.copied"));
  };
  view.onCopy = copyText;
  view.onReply = (text) => composer.replyTo(text);
  view.onReuse = (text) => composer.reuse(text);
  view.onEditClose = () => composer.focus();
  view.onEdit = async (uuid, text) => {
    try {
      await call(AGENT_UI_METHODS.rewind, { user_message_uuid: uuid, mode: "conversation", text: await passedText(paneId, text), typed: true });
    } catch (error) {
      showError(error);
      return false;
    }
    view.closeEditor();
    await loadHistory();
    composer.focus();
    return true;
  };
  let selecting = false;
  element.addEventListener("mousedown", (event) => {
    selecting = event.button === 0 && !(event.target as HTMLElement).closest("textarea, input");
  });
  const finishSelecting = ({ clientX, clientY }: MouseEvent) => {
    if (!selecting) return;
    selecting = false;
    requestAnimationFrame(() => {
      selectionMenu.show(clientX, clientY);
      if (window.getSelection()?.isCollapsed === false || lightbox.open || fileViewer || trust || requestDialog || overlay) return;
      const active = document.activeElement;
      if (active === element || (view.element.contains(active) && !view.editing)) composer.focus();
    });
  };
  window.addEventListener("mouseup", finishSelecting);
  const selectedText = (): string | null => {
    const selection = window.getSelection();
    return selection && !selection.isCollapsed && element.contains(selection.anchorNode) ? selection.toString() : (sealedPick(element)?.text ?? null);
  };
  const selectionMenu = createSelectionMenu(element, selectedText, () => view.element.contains(window.getSelection()?.anchorNode ?? null), copyText, view.onReply, undefined, () => sealedPick(element));
  const toBottom = el("button", "ag-to-bottom");
  toBottom.type = "button";
  toBottom.title = tr("chat.go_to_the_bottom");
  toBottom.hidden = true;
  toBottom.append(icon("down"), el("span", undefined, tr("chat.new_text")));
  let seenItems = 0;
  toBottom.addEventListener("click", () => {
    view.scrollToEnd();
    composer.focus();
  });
  view.onFollowChange = (follow) => {
    toBottom.hidden = follow;
    seenItems = transcript.items.length;
    toBottom.classList.remove("fresh");
    if (!follow) toBottom.style.bottom = `${element.clientHeight - view.element.offsetTop - view.element.clientHeight + 12}px`;
  };
  const requestClone = (detail: { messageUuid?: string; placement?: "right"; prompt?: string }) => window.dispatchEvent(new CustomEvent("handler:clone-session", { detail: { paneId, ...detail } }));
  let fileViewer: HTMLElement | null = null;
  let viewedFile: string | null = null;
  let loading: Promise<unknown> = Promise.resolve();
  let details: Promise<unknown> = Promise.resolve();
  let keptScroll: { anchor: ScrollAnchor | null } | null = null;
  let keptReach: number | null = null;
  let keptFind: SavedConversationFind | null = null;
  const closeViewer = () => {
    fileViewer?.remove();
    fileViewer = null;
    viewedFile = null;
    composer.focus();
  };
  const showFile = (path: string) => {
    fileViewer?.remove();
    viewedFile = path;
    fileViewer = openFileViewer(bridge, element, path, closeViewer);
  };
  const openLinked = (named: string, line: number | null, outside: boolean) => {
    const path = pathOf(paneId, named);
    const extension = path.toLowerCase().split(".").pop() ?? "";
    const tabId = store.pane(paneId)?.tab_id;
    if (!outside && VIEWED.has(extension)) return showFile(path);
    const opening = outside || OPENED_OUTSIDE.has(extension) || !tabId ? bridge.openPath(path, line, null).then((error) => (error ? Promise.reject(new Error(error)) : undefined)) : openFile(host(), tabId, path, line);
    opening.catch((error: unknown) => showError(error as Error));
  };
  const lightbox = createLightbox(() => [...view.element.querySelectorAll<HTMLImageElement>("img.ag-img")].filter((image) => image.src && !image.classList.contains("coming")), () => composer.focus());
  const dialogArea = el("div", "ag-dialog-area");
  const toast = el("div", "ag-toast");
  toast.hidden = true;
  const call = (method: string, params: Record<string, unknown> = {}) => bridge.request(method, { pane_id: paneId, ...params });

  const status = new StatusArea(paneId, bridge, transcript, () => state, {
    cycleMode,
    pickMode,
    pickModel,
    pickEffort,
    reopen: () => {
      if (state?.session_id || can("blankStart")) void call(AGENT_UI_METHODS.resume, { session_id: state?.session_id ?? null }).then(() => loadHistory()).catch(showError);
    },
    getSdk: async () => void (await bridge.request("claude_sdk.install")),
    openSdkTerms: () => void bridge.request("claude_sdk.status").then((status) => bridge.openExternal((status as unknown as ClaudeSdkStatus).terms)).catch(showError),
    review: () => openReview(),
    related: () => openNeighbors(),
    pickProfile: () => profilesHere()?.pick(paneId),
    pickFolder: () => void pickSessionFolder(paneId),
    openTasks: () => openTasks(),
    openOutputs: () => openOutputs(),
    remote: () => openRemote(),
  });

  const commands = (): SlashCommandInfo[] => {
    const names = new Set(sdkCommands.map((c) => c.name));
    const own = can("settings") ? GUI_COMMANDS : [];
    return [...sdkCommands.map((command) => own.find(({ name }) => name === command.name) ?? command), ...GUI_COMMANDS.filter((c) => !names.has(c.name) && offers(c.name))];
  };

  const offers = (name: string): boolean => {
    if (can("settings")) return true;
    const own = !sdkCommands.some((command) => command.name === name);
    if (name === "model") return !!state?.model;
    if (name === "effort") return !!state?.efforts?.length;
    if (name === "mcp") return can("mcp") || (own && can("files"));
    if (OPENS_FILES.has(name)) return own && can("files");
    const needed = NEEDS[name];
    return needed ? can(needed) : own;
  };

  const busy = () => state?.status === "working" || state?.status === "blocked";
  const shellRuns = (command: string) => !!state?.background.some(({ kind, name }) => kind === "shell" && name === command);
  const runsShell = () => {
    const last = transcript.items.findLast((item) => item.kind === "shell");
    return !!last && !last.done && shellRuns(last.command);
  };

  const composer = new Composer({
    send: (text, images, priority) => send(text, images, priority),
    files: async (query: string) => {
      const result = (await call(AGENT_UI_METHODS.files, { query, limit: 50 })) as unknown as { files: AgentUiFile[] };
      return result.files ?? [];
    },
    commands,
    unqueue: async (uuid) => {
      const result = (await call(AGENT_UI_METHODS.unqueue, uuid ? { uuid } : {}).catch((error: unknown) => {
        showError(error);
        return { texts: [], images: [] };
      })) as unknown as AgentUiUnqueuedResult;
      return { texts: result.texts, images: result.images };
    },
    keep: (draft) => {
      if (draftsOf) keepDraft(draftsOf, draft);
    },
    typing: (value) => tellTyping(value),
    queued: () => state?.queued ?? [],
    key: (event) => handleSharedKey(event),
    busy,
    interrupt: () => interrupt(),
    suggestion: () => transcript.suggestion,
    placeholder: () => kindOf(store.workspace(store.pane(paneId)?.workspace_id))?.texts.message ?? tr("chat.tell_claude_what_to_do", { agent: agentName() }),
    sendQueuedNow: () => {
      view.scrollToEnd();
      void (async () => {
        const result = (await call(AGENT_UI_METHODS.unqueue)) as unknown as AgentUiUnqueuedResult;
        if (!result.texts.length && !result.images.length) return;
        await stopAndSend(result.texts.join("\n"), result.images, result.typed);
      })().catch(showError);
    },
    pathForFile: async (file) => {
      const path = bridge.pathForFile(file);
      return path && isFar(paneId) ? (await bridge.sendFiles(paneId, [path]))[0]! : path;
    },
    pickFiles: () => bridge.pickFiles(),
    readImage: (path) => bridge.readFileData(path),
    takesImages: () => !state || state.status === "starting" || state.status === "exited" || can("images"),
    refuseImages: () => showToast(tr("agent.no_images", { agent: agentName() })),
    savePaste: (text) => bridge.savePaste(paneId, text),
    addTodo: (text) => todos.add(text),
    snippets: () => snippets,
    refreshSnippets: () => loadSnippets(),
  });

  const todos = new TodoPanel({ call, showError });
  const earlierSource: EarlierSource = {
    ask: (params) => call(AGENT_UI_METHODS.earlier, { ...params, pictures: "later" }) as Promise<unknown> as Promise<AgentUiEarlierResult>,
    prepend(messages) {
      const items = transcript.prepend(messages);
      seenItems += items.length;
      return { items: items.length, sent: items.filter(isSent).length };
    },
    shown: () => view.extendUp(),
  };
  let earlier = new EarlierTalk(earlierSource, false);
  const readUp = async () => {
    if (earlier.more && (await earlier.page()) && view.following && !disposed) view.fillScreen();
  };
  view.onNearTop = () => void readUp();
  const sent = createSentBar(view, () => composer.focus(), { above: () => earlier.above, more: () => earlier.more, page: () => earlier.page(), all: () => readRest() });
  const find = createFind(view, element, () => composer.focus(), () => (earlier.more ? readRest() : null));
  const showParts = () => {
    if (disposed) return;
    const now = state?.status ?? null;
    steadyPart("chat.header", paneId, status.footer, () => ({ paneId, status: now }));
    steadyPart("chat.activity", paneId, status.activity, () => ({ paneId, status: now }));
    steadyPart("chat.approval", paneId, dialogArea, () => ({ paneId, title: requests[0]?.title ?? requests[0]?.tool_name ?? null }));
    steadyPart("chat.input", paneId, composer.element, () => ({
      paneId,
      busy: busy(),
      locked: !!(trust ?? requestDialog),
      text: composer.value,
      send: (text) => send(text, []),
      write: (text) => composer.setText(text),
      stop: () => interrupt(),
    }));
  };
  composer.focusInstead = () => focusPart("chat.input", paneId);
  const offParts = onPartsChanged((name) => {
    if (name === "chat.message") view.redress();
    else if (name.startsWith("chat.")) showParts();
  });
  const offShown = onInterceptsChanged((point) => {
    if (point !== "message.show") return;
    for (const item of transcript.items) if (item.kind === "text") transcript.refresh(item);
    schedule();
  });
  element.append(status.footer, sent.element, view.element, status.activity, todos.element, dialogArea, composer.queue, composer.element, toast, toBottom, lightbox.element);
  composer.acceptDrops(element);
  view.onRender = () => {
    sent.refresh();
    find.refresh();
    toBottom.classList.toggle("fresh", !view.following && transcript.items.length > seenItems);
  };

  const manager = createManager({
    paneId,
    call: (method, params) => call(method, params),
    bridge,
    state: () => state,
    transcript,
    commands: () => commands(),
    open: (dialog) => openOverlay(dialog),
    toast: (text) => showToast(text),
    error: (error) => showError(error),
    reloadCommands: () => loadCommands(),
    reloadKeybindings: () => void loadKeybindings(),
    refreshStatusLine: () => {
      forgetClaudeSettings();
      void status.refreshStatusLine(true);
    },
    scrollElement: view.element,
  });

  const keybindings = new Keybindings({
    readFile: async () => {
      const settings = (await call(AGENT_UI_METHODS.settings)) as unknown as { keybindings: { path: string; exists: boolean } };
      if (!settings.keybindings.exists) return null;
      const file = (await call(AGENT_UI_METHODS.readFile, { path: settings.keybindings.path })) as unknown as { exists: boolean; content: string };
      return file.exists ? file.content : null;
    },
    target: () => composer.textarea,
    enabled: () => !(trust ?? requestDialog ?? overlay) && !lightbox.open,
    runCommand: (name) => send(`/${name}`, []),
  });

  async function loadKeybindings(): Promise<void> {
    const warnings = await keybindings.reload();
    if (warnings.length) showError(warnings.join("\n"));
  }

  element.addEventListener(
    "keydown",
    (event) => {
      if (keybindings.handle(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    },
    true,
  );

  function showToast(text: string): void {
    toast.textContent = text;
    toast.hidden = false;
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => (toast.hidden = true), 1800);
  }

  let neighbors: Neighbor[] = [];

  function refreshNeighbors(): void {
    void findNeighbors(bridge, paneId, state?.cwd ?? transcript.info.cwd ?? info?.cwd ?? null)
      .then((found) => {
        neighbors = found;
        status.setRelated(found.length);
      })
      .catch(() => undefined);
  }

  function openNeighbors(): void {
    if (!neighbors.length) return;
    openOverlay(
      listDialog(
        tr("chat.related_sessions"),
        neighbors.map((n) => ({ label: n.name, detail: n.why, meta: n.status, value: n.paneId })),
        {
          hint: tr("chat.enter_to_select_esc_to_close"),
          onClose: closeOverlay,
          onChoose: (target) => {
            const neighbor = neighbors.find((n) => n.paneId === target);
            if (!neighbor) return;
            const answer = lastAnswers().at(-1) ?? "";
            openOverlay(
              listDialog(
                neighbor.name,
                [
                  { label: tr("chat.go_to_that_session"), value: "focus" },
                  ...(answer ? [{ label: tr("chat.send_my_last_answer"), detail: answer.split("\n")[0]!.slice(0, 80), value: "send" }] : []),
                ],
                {
                  onClose: closeOverlay,
                  onChoose: (action) => {
                    closeOverlay();
                    if (action === "focus") void bridge.request("pane.focus", { pane_id: neighbor.paneId }).catch(showError);
                    else {
                      const from = store.workspace(store.pane(paneId)?.workspace_id)?.label ?? paneId;
                      void bridge
                        .request(AGENT_UI_METHODS.send, { pane_id: neighbor.paneId, text: `${lastAnswerMark(from)}\n\n${answer}`, images: [] })
                        .then(() => showToast(tr("chat.sent_to", { name: neighbor.name })))
                        .catch(showError);
                    }
                  },
                },
              ),
            );
          },
        },
      ),
    );
  }

  const mentions = new MentionReader((path) => {
    const extension = path.toLowerCase().split(".").pop() ?? "";
    return VIEWED.has(extension) || OPENED_OUTSIDE.has(extension);
  });

  function refreshOutputs(): Promise<void> {
    const answers = transcript.answers();
    const shown = new Set(answers);
    return collectOutputs(mentions.newest([...earlier.said.filter((text) => !shown.has(text)), ...answers], store.config.links), (paths, cwd) => bridge.findFiles(paths, cwd), cwdNow())
      .then((outputs) => status.setOutputs(outputs))
      .catch(showError);
  }

  function openOutput({ kind, target }: Output): void {
    if (kind === "file") openLinked(target, null, false);
    else openLink(paneId, target);
  }

  function openOutputs(): void {
    const found = status.found;
    if (!found.length) return showToast(tr("chat.this_conversation_has_no_prs_urls"));
    if (found.length === 1) return openOutput(found[0]!);
    openOverlay(
      listDialog(
        tr("chat.open"),
        found.map(({ kind, label, target }, index) => ({ label, detail: kind === "file" ? shortenHome(target) : target, value: String(index) })),
        {
          filter: true,
          hint: tr("chat.to_select_enter_to_open_esc"),
          onChoose: (value) => {
            closeOverlay();
            openOutput(found[Number(value)]!);
          },
          onClose: closeOverlay,
        },
      ),
    );
  }

  let reportPending = false;

  function writeReport(): void {
    if (reportPending) {
      showToast(tr("chat.a_report_is_already_being_written"));
      return;
    }
    reportPending = true;
    transcript.notice = { text: tr("chat.writing_a_report"), level: "info", until: Date.now() + 30 * 60_000 };
    status.renderFooter();
    void call(AGENT_UI_METHODS.report)
      .then((result) => {
        const report = result as { path?: string; text?: string } | null;
        if (report?.path) showFile(report.path);
        else showToast(tr("chat.the_report_is_empty"));
      })
      .catch(showError)
      .finally(() => {
        reportPending = false;
        if (transcript.notice?.text === tr("chat.writing_a_report")) transcript.notice = null;
        status.renderFooter();
      });
  }

  const stopFonts = onThemeFonts(() => status.refit());

  function showRemote(): void {
    if (!state) return;
    remoteOverlay = remoteDialog(state.remote, {
      copy: copyText,
      set: setRemote,
      setAll: (on) => void setRemoteAll(on).catch(showError),
      close: closeOverlay,
    });
    openOverlay(remoteOverlay);
  }

  function setRemote(on: boolean): void {
    if (!on) closeOverlay();
    void call(AGENT_UI_METHODS.remote, { enabled: on })
      .then(() => {
        if (!on) showToast(tr("chat.remote_control_is_off_2"));
      })
      .catch((error: unknown) => {
        if (overlay === remoteOverlay) closeOverlay();
        showError(error);
      });
  }

  async function setRemoteAll(on: boolean): Promise<void> {
    closeOverlay();
    if (on && !(await bridge.confirm(tr("chat.turn_on_remote_control_for_all"), tr("chat.each_conversation_is_stored_on_claudes"), tr("chat.turn_on_all")))) return;
    const { changed, failed } = (await call(AGENT_UI_METHODS.remoteAll, { enabled: on })) as unknown as { changed: number; failed: number };
    showToast([tr(on ? "chat.remote_turned_on" : "chat.remote_turned_off", { count: changed }), ...(failed ? [tr("chat.remote_not_turned_on", { count: failed })] : [])].join(". "));
  }

  function openRemote(): void {
    if (!state?.remote) return;
    if (state.remote.status === "off") setRemote(true);
    showRemote();
  }

  function openReview(): void {
    if (!hasAppAction("handler.side.changes")) {
      showToast(tr("chat.changes_cant_be_shown"));
      return;
    }
    const pane = store.pane(paneId);
    const workspace = pane ? store.workspace(pane.workspace_id) : undefined;
    void runAppAction("handler.side.changes", {
      workspace_id: pane?.workspace_id ?? null,
      workspace_label: workspace?.label ?? null,
      workspace_cwd: pane ? store.workspaceCwd(pane.workspace_id) : null,
      tab_id: pane?.tab_id ?? null,
      tab_label: null,
      focused_pane_id: paneId,
      focused_pane_cwd: state?.cwd ?? store.paneCwd(paneId),
      focused_pane_agent: pane?.agent ?? null,
      focused_pane_status: pane?.agent_status ?? null,
      selected_text: null,
      invocation_source: "menu",
      clicked_url: null,
      link_handler_id: null,
    });
  }

  function loadSnippets(): void {
    void bridge
      .request("settings.snippets", {})
      .then((result) => {
        const list = (result as { snippets?: { name: string; text: string }[] } | null)?.snippets;
        if (Array.isArray(list)) snippets = list;
      })
      .catch(() => undefined);
  }

  function showError(error: unknown): void {
    transcript.notice = { text: error instanceof Error ? error.message : String(error), level: "error", until: Date.now() + 15_000 };
    status.renderFooter();
  }

  function paint(): void {
    cancelAnimationFrame(frame);
    window.clearTimeout(resting);
    frame = 0;
    resting = 0;
    const started = performance.now();
    view.update();
    if (!statusDue) {
      paintCost = performance.now() - started;
      return;
    }
    statusDue = false;
    status.render();
    composer.renderQueue(state?.queued ?? []);
    composer.refreshButton();
    composer.setPlaceholder(transcript.suggestion ? `${transcript.suggestion}  (tab)` : null);
    if (transcript.commandsChanged) {
      sdkCommands = transcript.commandsChanged as SlashCommandInfo[];
      transcript.commandsChanged = null;
    }
    showParts();
    paintCost = performance.now() - started;
  }

  function schedule(onlyText = false): void {
    statusDue ||= !onlyText;
    if (frame || resting || disposed || element.parentElement?.id === "holder") return;
    if (paintCost < QUICK_PAINT_MS) {
      frame = requestAnimationFrame(paint);
      return;
    }
    resting = window.setTimeout(() => {
      resting = 0;
      frame = requestAnimationFrame(paint);
    }, Math.min(paintCost * 2, LONGEST_REST_MS));
  }

  function requestDialogFor(request: AgentUiRequest): Dialog {
    const respondRaw = (result: unknown) => {
      requests = requests.filter((r) => r.id !== request.id);
      requestDialog = null;
      syncDialogs();
      void call(AGENT_UI_METHODS.respond, { request_id: request.id, result }).catch(showError);
    };
    const respond = (result: PermissionResultLike) => respondRaw(result);
    if (request.kind === "elicitation") return elicitationDialog(request, respondRaw, (url) => bridge.openExternal(url));
    if (request.kind === "dialog" && request.tool_name === "refusal_fallback_prompt") return refusalDialog(request, respondRaw);
    if (request.kind === "dialog") return userDialog(request, respondRaw);
    const cwd = state?.cwd ?? transcript.info.cwd ?? null;
    if (request.tool_name === "AskUserQuestion") return questionDialog(request, respond);
    const follow = (text: string) => void passMessage({ paneId, text }, (message) => call(AGENT_UI_METHODS.send, { text: message.text, images: message.images, typed: true })).catch(showError);
    if (request.tool_name === "ExitPlanMode" && request.choices) return planChoiceDialog(request, respondRaw, () => composer.focus(), agentName());
    if (request.tool_name === "ExitPlanMode")
      return planDialog(request, respond, () => composer.focus(), (plan) => {
        void (async () => {
          await call(AGENT_UI_METHODS.setPermissionMode, { mode: "acceptEdits" });
          await call(AGENT_UI_METHODS.send, { text: "/clear", images: [], typed: true });
          await passMessage({ paneId, text: `Implement the following plan:\n\n${plan}` }, (message) => call(AGENT_UI_METHODS.send, { text: message.text, images: message.images }));
        })().catch(showError);
      });
    if (request.choices?.length) return choiceDialog(request, cwd, respondRaw, follow, agentName());
    return permissionDialog(request, cwd, respond, follow);
  }

  function syncAsked(): void {
    const next = new Set(requests.map((r) => r.tool_use_id).filter((id): id is string => !!id));
    const changed = [...next].filter((id) => !asked.has(id)).concat([...asked].filter((id) => !next.has(id)));
    asked = next;
    for (const id of changed) transcript.refreshTool(id);
    if (changed.length) schedule();
  }

  function syncDialogs(): void {
    syncAsked();
    const activeRequest = requests[0] ?? null;
    if (requestDialog && requestDialog.id !== activeRequest?.id) requestDialog = null;
    if (!requestDialog && activeRequest) requestDialog = { id: activeRequest.id, dialog: sealed(requestDialogFor(activeRequest), accent) };
    if (state?.trust_required && !trust) {
      trust = sealed(
        trustDialog(state.cwd, (accept) => {
          trust = null;
          syncDialogs();
          void call(AGENT_UI_METHODS.trust, { accept }).catch(showError);
        }),
        accent,
      );
    } else if (!state?.trust_required) {
      trust = null;
    }
    const active = trust ?? requestDialog?.dialog ?? overlay;
    const hadFocus = element.contains(document.activeElement);
    const shown = dialogArea.firstElementChild;
    composer.setLocked(!!(trust ?? requestDialog));
    showParts();
    if (shown === (active?.element ?? null)) return;
    dialogArea.replaceChildren();
    if (active) {
      dialogArea.appendChild(active.element);
      watchApproval(active.element);
      if (hadFocus || document.activeElement === document.body) active.focus();
      if (view.following) view.scrollToEnd();
    } else if (hadFocus && !composer.element.contains(document.activeElement)) {
      composer.focus();
    }
  }

  function setState(next: AgentUiState): void {
    const previous = state?.status;
    const previousSession = state?.session_id ?? null;
    const remoteChanged = !!state && !!next.remote && next.remote.status !== "off" && JSON.stringify(state.remote) !== JSON.stringify(next.remote);
    const trustCleared = !!state?.trust_required && !next.trust_required;
    const startedEmpty = previous === "starting" && next.status !== "starting" && (unfilled || !transcript.items.length);
    const limited = transcript.lastLimit();
    if (limited && JSON.stringify(state?.limit ?? null) !== JSON.stringify(next.limit)) transcript.refresh(limited);
    const stop = transcript.lastStop();
    if (stop && previous !== next.status) transcript.refresh(stop);
    const shellsBefore = JSON.stringify(shellsOf(state));
    state = next;
    if (shellsBefore !== JSON.stringify(shellsOf(next))) for (const item of transcript.items) if (item.kind === "shell" && !item.done) transcript.refresh(item);
    if (remoteChanged && overlay && overlay === remoteOverlay) showRemote();
    if (loaded && ((next.session_id && previousSession !== next.session_id) || trustCleared || startedEmpty)) {
      if (unfilled) reload();
      else void loadHistory();
      return;
    }
    if (previous === "working" && next.status === "idle") {
      refreshNeighbors();
      void status.refreshStatusLine();
      void status.refreshPr(next.cwd, transcript.commandsOfTurn().some(changesPull));
      void refreshOutputs();
    }
    syncDialogs();
    schedule();
  }

  function applyEvent(event: EventEnvelope): void {
    const data = event.data as Json;
    switch (event.event) {
      case AGENT_UI_EVENTS.message: {
        const message = (data as AgentMessageEvent).message as Json;
        if (message.type === "conversation_reset") earlier.close();
        transcript.apply(message, (data as AgentMessageEvent).seq);
        if (message.type === "system" && message.subtype === "init") void status.refreshStatusLine(true);
        schedule(message.type === "stream_event" && message.event?.type === "content_block_delta");
        break;
      }
      case AGENT_UI_EVENTS.request: {
        const request = (data as AgentRequestEvent).request;
        if (!requests.some((r) => r.id === request.id)) requests.push(request);
        syncDialogs();
        break;
      }
      case AGENT_UI_EVENTS.requestResolved: {
        const id = (data as AgentRequestResolvedEvent).request_id;
        requests = requests.filter((r) => r.id !== id);
        syncDialogs();
        break;
      }
      case AGENT_UI_EVENTS.state:
        setState((data as AgentStateEvent).state);
        break;
      case AGENT_UI_EVENTS.work:
        status.plan = (data as AgentWorkEvent).work.plan;
        status.renderActivity();
        break;
      case AGENT_UI_EVENTS.todos:
        todos.setList((data as { list: TodoList }).list);
        break;
      case AGENT_UI_EVENTS.draft: {
        const draft = data as AgentDraftEvent;
        if (leads()) composer.setText(draft.text, draft.mode);
        composer.focus();
        break;
      }
      default:
        break;
    }
  }

  const offKinds = onWorkspaceKindsChanged(() => schedule());
  const unsubscribe = bridge.onEvent((event) => {
    if (!event.event.startsWith("agent_") || (event.data as Json)?.pane_id !== paneId) return;
    if (!loaded) pending.push(event);
    else applyEvent(event);
  });

  function loadHistory(): Promise<void> {
    const work = readHistory();
    loading = work;
    return work;
  }

  function tellTyping(value: boolean): void {
    if (value === typing) return;
    typing = value;
    void call(AGENT_UI_METHODS.typing, { typing: value }).catch(() => undefined);
  }

  function reload(): void {
    stale = false;
    if (loaded) keptScroll = { anchor: view.saveScroll() };
    void loadHistory();
  }

  function adoptDraft(sessionId: string | null): void {
    if (!sessionId || sessionId === draftsOf || sessionId === adopting) return;
    const own = composer.save();
    if (own && draftsOf) keepDraft(draftsOf, null);
    draftsOf = null;
    const saved = own && carried ? null : savedDraft(sessionId);
    carried = false;
    const take = (pictures: Awaited<ReturnType<typeof readPictures>>) => {
      adopting = null;
      draftsOf = sessionId;
      const typed = composer.save();
      const kept = saved && draftOf(saved, pictures);
      if (kept) composer.join(kept.draft);
      if (kept?.lost) showToast(tr("chat.attached_image_wasnt_kept", { lost: kept.lost }));
      if (typed) keepDraft(sessionId, composer.save());
    };
    if (!saved || !pictureFiles(saved).length) return take(new Map());
    adopting = sessionId;
    void readPictures(saved).then((pictures) => {
      if (adopting === sessionId && !disposed) take(pictures);
    });
  }

  function fill(history: AgentUiHistoryResult, before: Json[] | null): void {
    for (const entry of history.messages) transcript.apply(entry.message as Json, entry.seq, true);
    for (const message of history.partial ?? []) transcript.apply(message);
    transcript.lastSeq = Math.max(transcript.lastSeq, history.seq ?? 0);
    if (history.state.status !== "working" && history.state.status !== "blocked") transcript.totals.turnStartedAt = null;
    if (before?.length) earlier.added(transcript.prepend(before).filter(isSent).length);
  }

  function keepPlace(): void {
    if (keptScroll && transcript.items.length) keptScroll = { anchor: view.saveScroll() };
  }

  async function readHistory(): Promise<void> {
    const turn = ++loads;
    loaded = false;
    let late: Promise<Json[]> | null = null;
    try {
      const history = (await call(AGENT_UI_METHODS.history, { pictures: "later" })) as unknown as AgentUiHistoryResult;
      if (turn !== loads) return;
      unfilled = history.state.status === "starting" && !history.messages.length;
      const talk = new EarlierTalk(earlierSource, (history.messages as { message: Json }[]).some(({ message }) => (message.type === "system" && !message.subtype) || message.isCompactSummary));
      const reach = state && state.session_id !== history.state.session_id ? null : (earlier.reach ?? keptReach);
      let added: Json[] | null = null;
      if (reach !== null && !unfilled) {
        const wanted = talk.downTo(keptScroll?.anchor || find.opened() ? reach : Infinity);
        added = await Promise.race([wanted, new Promise<null>((resolve) => window.setTimeout(resolve, EARLIER_WAIT_MS, null))]);
        if (turn !== loads) return;
        if (!added) late = wanted;
        keptReach = null;
      }
      if (!unfilled || !transcript.items.length) {
        earlier.close();
        earlier = talk;
      }
      keepPlace();
      state = history.state;
      if (!unfilled || !transcript.items.length) view.refill(() => transcript.refill(() => fill(history, added)));
      requests = [...(history.requests ?? [])];
      status.plan = history.work.plan;
      adoptDraft(state.session_id);
      if (history.opening_draft && !openingDraftUsed && !composer.value) composer.setText(history.opening_draft, "replace");
      openingDraftUsed ||= !!history.opening_draft;
      composer.setHistory(transcript.userMessages.map((m) => m.text));
    } catch (error) {
      if (turn !== loads) return;
      keepPlace();
      showError(error);
    }
    loaded = true;
    const queued = pending;
    pending = [];
    for (const event of queued) applyEvent(event);
    if (turn !== loads) return;
    view.update();
    const kept = keptScroll;
    keptScroll = null;
    view.scrollToEnd();
    syncDialogs();
    if (kept) returnTo(kept.anchor);
    if (view.following) view.fillScreen();
    if (keptFind) find.restore(keptFind);
    keptFind = null;
    schedule();
    const known = loadCommands();
    const listed = todos.load();
    const signedIn = loadProfiles();
    loadSnippets();
    refreshNeighbors();
    void loadInputHistory();
    const pr = status.refreshPr(state?.cwd ?? null);
    const outputs = refreshOutputs();
    void editorModeOf(bridge).then((mode) => composer.enableVim(mode === "vim"));
    const extended = extend(earlier, late);
    details = Promise.allSettled([known, listed, signedIn, pr, outputs, extended, status.refreshStatusLine(true)]);
  }

  function returnTo(anchor: ScrollAnchor | null): void {
    view.restoreScroll(anchor);
    if (anchor?.key && !view.has(anchor)) void earlier.to(anchor.key.split(" ")[1]!);
  }

  async function extend(talk: EarlierTalk, late: Promise<Json[]> | null): Promise<void> {
    if (late) talk.add(await late);
    await talk.head();
    while (!transcript.items.some(isSent) && (await talk.page()));
    if (disposed || talk !== earlier) return;
    sent.refresh();
    if (talk.said.length) await refreshOutputs();
  }

  async function loadCommands(): Promise<void> {
    if (state?.trust_required) return;
    try {
      const result = (await call(AGENT_UI_METHODS.commands)) as unknown as { commands: SlashCommandInfo[]; models: Json[] };
      sdkCommands = result.commands ?? [];
      models = result.models ?? [];
    } catch {
      sdkCommands = transcript.info.slashCommands.map((name) => ({ name, description: "", argumentHint: "" }));
    }
  }

  async function loadInputHistory(): Promise<void> {
    try {
      const result = (await call(AGENT_UI_METHODS.inputHistory, { limit: 500 })) as unknown as { entries: { display: string }[] };
      if (Array.isArray(result.entries) && result.entries.length) composer.setHistory(result.entries.map((e) => e.display));
    } catch {
      void 0;
    }
  }

  function openOverlay(dialog: Dialog | null): void {
    overlay = dialog;
    syncDialogs();
    if (!dialog) composer.focus();
  }

  const closeOverlay = () => openOverlay(null);

  function pickMode(): void {
    const modes = modesOf(state).filter((mode) => !mode.hidden);
    if (modes.length === 0) return;
    openOverlay(
      listDialog(tr("chat.run_mode"), modes.map(({ id, name, description }) => ({ label: name, detail: description ?? "", value: id })), {
        current: state?.permission_mode ?? null,
        onChoose: (value) => {
          closeOverlay();
          void call(AGENT_UI_METHODS.setPermissionMode, { mode: value }).catch(showError);
        },
        onClose: closeOverlay,
      }),
    );
  }

  function cycleMode(): void {
    const turns = modesOf(state).filter((mode) => !mode.skipped).map(({ id }) => id);
    if (turns.length < 2) return pickMode();
    const index = turns.indexOf(state?.permission_mode ?? "default");
    const next = turns[(index + 1) % turns.length]!;
    if (state) state = { ...state, permission_mode: next };
    status.renderFooter();
    void call(AGENT_UI_METHODS.setPermissionMode, { mode: next }).catch(showError);
  }

  function setModel(value: string): void {
    void call(AGENT_UI_METHODS.setModel, { model: value })
      .then(() => showToast(tr("chat.model_changed_to", { value })))
      .catch(showError);
  }

  transcript.loginCommand = () => profilesHere()?.loginCommand?.(state?.profile ?? null) ?? "claude auth login";

  async function loadProfiles(): Promise<void> {
    status.setProfiles((await profilesHere()?.list().catch(() => [])) ?? []);
  }
  const offProfiles = onAgentProfilesChanged(() => void loadProfiles());
  const offTalk = provideTalk(paneId, {
    pick: (title, rows, current, chosen) =>
      openOverlay(
        listDialog(title, rows, {
          current,
          onClose: closeOverlay,
          onChoose: (value) => {
            closeOverlay();
            chosen(value);
          },
        }),
      ),
    say: showToast,
    fail: showError,
  });

  const choosesMode = (): boolean => modesOf(state).some((mode) => !mode.hidden);
  const choosesModel = (): boolean => can("settings") || models.length > 0;

  function pickModel(): void {
    if (choosesModel()) showModels();
    else void loadCommands().then(() => choosesModel() && showModels());
  }

  function showModels(): void {
    const rows = models.length
      ? models.map((m) => ({ label: String(m.displayName ?? m.value), detail: String(m.description ?? ""), value: String(m.value) }))
      : [{ label: state?.model ?? "default", value: state?.model ?? "default" }];
    openOverlay(
      listDialog(tr("chat.select_a_model"), rows, {
        current: state?.model ?? null,
        onChoose: (value) => {
          closeOverlay();
          setModel(value);
        },
        onClose: closeOverlay,
      }),
    );
  }

  function setEffort(value: string): void {
    void call(AGENT_UI_METHODS.setEffort, { effort: value })
      .then(() => showToast(tr("chat.effort_changed_to", { value })))
      .catch(showError);
  }

  function pickEffort(): void {
    const rows = (state?.efforts ?? CLAUDE_EFFORTS).map((v) => ({ label: v, value: v }));
    openOverlay(
      listDialog(tr("chat.select_effort"), rows, {
        current: state?.effort ?? null,
        onChoose: (value) => {
          closeOverlay();
          setEffort(value);
        },
        onClose: closeOverlay,
      }),
    );
  }

  function openRewind(): void {
    if (!can("rewind") || !transcript.userMessages.length) return;
    openOverlay(
      rewindDialog(transcript.userMessages.filter((message) => !message.text.startsWith("[Request interrupted by user") && ((state?.agent ?? "claude") === "claude" || !COMPACTS.test(message.text))), (uuid, text) => {
        void (async () => {
          let canRestoreCode = true;
          try {
            const info = (await call(AGENT_UI_METHODS.rewindInfo, { user_message_uuid: uuid })) as unknown as { can_restore_code: boolean };
            canRestoreCode = !!info.can_restore_code;
          } catch {
            canRestoreCode = true;
          }
          openOverlay(
            rewindActionDialog(text, canRestoreCode, (mode) => {
              closeOverlay();
              void call(AGENT_UI_METHODS.rewind, { user_message_uuid: uuid, mode })
                .then(async (result) => {
                  await loadHistory();
                  composer.setText(String((result as { draft?: string }).draft ?? text));
                })
                .catch(showError);
            }, () => openRewind()),
          );
        })();
      }, closeOverlay),
    );
  }

  function openHistorySearch(): void {
    const unique = [...new Set([...composer.historyEntries].reverse())];
    openOverlay(
      listDialog(tr("chat.search_sent_messages"), unique.map((text, i) => ({ label: text.replace(/\s+/g, " ").slice(0, 200), value: String(i) })), {
        filter: true,
        hint: tr("chat.enter_to_send_tab_to_edit"),
        onChoose: (value) => {
          const text = unique[Number(value)] ?? "";
          closeOverlay();
          composer.setText(text);
          composer.submit();
        },
        onClose: closeOverlay,
        onKey: (event, value) => {
          if (event.key !== "Tab" || value === null) return false;
          closeOverlay();
          composer.setText(unique[Number(value)] ?? "");
          return true;
        },
      }),
    );
  }

  async function openSessions(fork: boolean, query: string): Promise<void> {
    try {
      const result = (await call(AGENT_UI_METHODS.sessions)) as unknown as { sessions: Json[] };
      const sessions = (result.sessions ?? []).slice().sort((a, b) => (b.lastModified ?? 0) - (a.lastModified ?? 0));
      const direct = query ? sessions.find((s) => s.sessionId === query || String(s.sessionId).startsWith(query)) : null;
      const resume = (sessionId: string) =>
        void call(AGENT_UI_METHODS.resume, { session_id: sessionId, fork_session: fork })
          .then(() => loadHistory())
          .catch(showError);
      if (direct) {
        resume(String(direct.sessionId));
        return;
      }
      openOverlay(
        listDialog(
          fork ? tr("chat.conversation_to_branch") : tr("chat.conversation_to_continue"),
          sessions.map((s) => ({
            label: String(s.customTitle ?? s.summary ?? s.firstPrompt ?? s.sessionId).replace(/\s+/g, " ").slice(0, 160),
            meta: `${shortTime(s.lastModified ?? 0)}${s.gitBranch ? ` · ${s.gitBranch}` : ""}`,
            value: String(s.sessionId),
          })),
          {
            filter: true,
            current: state?.session_id ?? null,
            onChoose: (value) => {
              closeOverlay();
              resume(value);
            },
            onClose: closeOverlay,
          },
        ),
      );
    } catch (error) {
      showError(error);
    }
  }

  function stopTask(taskId: string): Promise<unknown> {
    return call(AGENT_UI_METHODS.control, { op: "stopTask", args: [taskId] });
  }

  function openTasks(): void {
    void call("side.open", { view: "tasks" }).catch(showError);
  }

  function lastAnswers(): string[] {
    const answers: string[] = [];
    let current = "";
    for (const item of transcript.items) {
      if (item.kind === "user") {
        if (current) answers.push(current);
        current = "";
      } else if (item.kind === "text") current += (current ? "\n\n" : "") + item.text;
    }
    if (current) answers.push(current);
    return answers;
  }

  async function answerBack(back: number): Promise<string | undefined> {
    while (lastAnswers().length <= back && (await earlier.page()));
    return lastAnswers().at(-back);
  }

  async function readRest(): Promise<void> {
    await earlier.all();
    if (earlier.more) showToast(tr("chat.couldnt_read_the_earlier_conversation"));
  }

  async function readAll(): Promise<void> {
    if (earlier.more) showToast(tr("chat.loading_the_earlier_conversation_2"));
    await readRest();
  }

  function transcriptText(): string {
    const lines: string[] = [];
    for (const item of transcript.items) {
      if (item.kind === "user") lines.push(`> ${item.text}`);
      else if (item.kind === "text") lines.push(item.text);
      else if (item.kind === "tool") lines.push(`⏺ ${item.name}(${JSON.stringify(item.input)})${item.result ? `\n  ⎿ ${item.result.text.split("\n").slice(0, 20).join("\n    ")}` : ""}`);
      else if (item.kind === "shell") lines.push(`! ${item.command}\n${item.stdout}${item.stderr}`);
      else if (item.kind === "system" || item.kind === "local" || item.kind === "compact") lines.push(item.text);
      lines.push("");
    }
    return lines.join("\n");
  }

  function showStatus(): void {
    const body = el("div", "ag-help-grid");
    const rows: [string, string][] = [
      [tr("chat.session"), state?.session_id ?? "-"],
      [tr("chat.model"), state?.model ?? transcript.info.model ?? "-"],
      [tr("settings.effort"), state?.effort ?? "default"],
      [tr("chat.permission_mode"), state?.permission_mode ?? "-"],
      [tr("chat.working_folder"), state?.cwd ?? "-"],
      ...(can("settings") ? [["Claude Code", transcript.info.version ?? "-"] as [string, string]] : [[tr("chat.agent"), agentName()] as [string, string]]),
      ...(!can("settings") ? [] : ([[tr("chat.mcp_servers"), transcript.info.mcpServers.map((s) => `${s.name} (${s.status})`).join(", ") || "-"], [tr("chat.conversation_file"), state?.transcript_path ?? "-"]] as [string, string][])),
      [tr("chat.cost"), `$${transcript.totals.costUsd.toFixed(4)}`],
    ];
    for (const [k, v] of rows) body.append(el("span", "ag-session-meta", k), el("span", undefined, v));
    openOverlay(infoDialog(tr("chat.status"), body, closeOverlay));
    if (!can("settings")) return;
    void manager
      .accountRows()
      .then((extra) => {
        for (const [k, v] of extra) body.append(el("span", "ag-session-meta", k), el("span", undefined, v));
      })
      .catch(() => body.append(el("span", "ag-session-meta", tr("chat.account")), el("span", undefined, "-")));
  }

  function runGuiCommand(text: string): boolean {
    const match = /^\/(\S+)\s*([\s\S]*)$/.exec(text.trim());
    if (!match) return false;
    const name = match[1]!.toLowerCase();
    const args = match[2]!.trim();
    if (!offers(name)) return false;
    switch (name) {
      case "help":
        openOverlay(infoDialog(tr("chat.keyboard_shortcuts"), helpBody(agentName(), can, { mode: choosesMode(), model: choosesModel() }), closeOverlay));
        return true;
      case "resume":
      case "continue":
        void openSessions(false, args);
        return true;
      case "branch":
        if (state?.session_id) {
          void call(AGENT_UI_METHODS.resume, { session_id: state.session_id, fork_session: true })
            .then(() => loadHistory())
            .then(() => showToast(tr("chat.the_conversation_was_branched_into_a")))
            .catch(showError);
        }
        return true;
      case "exit":
      case "quit":
        void call(AGENT_UI_METHODS.close).catch(showError);
        return true;
      case "model":
        if (args) setModel(args);
        else pickModel();
        return true;
      case "effort":
        if (args) setEffort(args);
        else pickEffort();
        return true;
      case "plan":
        void call(AGENT_UI_METHODS.setPermissionMode, { mode: state?.plan_mode ?? "plan" })
          .then(() => (args ? passMessage({ paneId, text: args }, (message) => call(AGENT_UI_METHODS.send, { text: message.text, images: message.images, typed: true })) : undefined))
          .catch(showError);
        return true;
      case "rewind":
      case "checkpoint":
        openRewind();
        return true;
      case "tasks":
      case "bashes":
        openTasks();
        return true;
      case "open":
        openOutputs();
        return true;
      case "review":
      case "changes":
        openReview();
        return true;
      case "report":
        writeReport();
        return true;
      case "todos":
      case "todo":
        if (args) todos.add(args);
        else todos.toggle();
        return true;
      case "copy": {
        void answerBack(Math.max(1, Math.floor(Number(args)) || 1)).then((answer) => (answer ? copyText(answer) : showToast(tr("chat.nothing_to_copy"))));
        return true;
      }
      case "export":
        void readAll().then(() => {
          bridge.writeClipboard(transcriptText());
          showToast(earlier.more ? tr("chat.couldnt_read_the_earlier_conversation_so") : tr("chat.conversation_copied"));
        });
        return true;
      case "status":
        showStatus();
        return true;
      case "fork":
        if (!state?.session_id) return true;
        requestClone({ placement: "right", ...(args ? { prompt: args } : {}) });
        return true;
      case "clone":
        requestClone({});
        return true;
      case "remote-control":
      case "rc":
        openRemote();
        return true;
      case "focus":
        focusMode = !focusMode;
        view.update(true);
        showToast(focusMode ? tr("chat.brief_view_is_on") : tr("chat.brief_view_is_off"));
        return true;
      case "color":
        accent = !args || args === "default" ? null : args;
        element.style.setProperty("--ag-accent", accent);
        return true;
      default:
        return manager.run(name, args);
    }
  }

  function send(text: string, images: AgentUiImage[], priority?: "now" | "force"): void {
    if (!images.length && text.trim().startsWith("/") && runGuiCommand(text)) return;
    view.scrollToEnd();
    if (store.config.ui.sound.enabled) playThemeSound("send");
    if (priority === "force" && busy() && !text.startsWith("!")) {
      void stopAndSend(text, images, true);
      return;
    }
    void deliver(text, images, true, !!priority && busy());
  }

  function deliver(text: string, images: AgentUiImage[], typed: boolean, now: boolean): Promise<void> {
    return passMessage({ paneId, text, images, priority: now ? "now" : null }, (value) => call(AGENT_UI_METHODS.send, { text: value.text, images: value.images, typed, ...(value.priority ? { priority: value.priority } : {}) })).then(
      () => undefined,
      (error: Error) => {
        if (!composer.takeBack(text)) composer.keepUnsent(text, images, error.message);
        showError(error);
      },
    );
  }

  function interrupt(): void {
    const text = busy() ? transcript.unansweredText() : null;
    void call(AGENT_UI_METHODS.interrupt).catch(showError);
    if (text === null || !composer.takeBack(text)) return;
    lastEscape = 0;
    showToast(tr("chat.your_message_was_returned_to_the"));
  }

  async function stopAndSend(text: string, images: AgentUiImage[], typed: boolean): Promise<void> {
    await call(AGENT_UI_METHODS.interrupt).catch(showError);
    await deliver(text, images, typed, true);
  }

  async function openExternalEditor(): Promise<void> {
    const file = await newTempFile(bridge, "prompt.md", composer.value);
    if (!file) {
      showToast(tr("chat.couldnt_open_the_editor"));
      return;
    }
    const command = onWindows(bridge) ? `if defined VISUAL (%VISUAL% "${file}") else if defined EDITOR (%EDITOR% "${file}") else (start /wait notepad "${file}")` : `\${VISUAL:-\${EDITOR:-vi}} ${shellQuote(file)}`;
    const opened = await bridge.request("pane.split", { target_pane_id: paneId, direction: "down", focus: true, overlay: true, command }).catch((error: Error) => showError(error));
    const editorPane = (opened as { pane?: { pane_id: string } } | undefined)?.pane?.pane_id;
    if (!editorPane) return dropTempFile(bridge, file);
    showToast(tr("chat.editing_in_the_editor_save_and"));
    const stop = bridge.onEvent((event) => {
      if ((event.event !== "pane_closed" && event.event !== "pane_exited") || (event.data as Json)?.pane_id !== editorPane && (event.data as Json)?.pane?.pane_id !== editorPane) return;
      stop();
      void (async () => {
        try {
          const read = (await bridge.request("ext.fs.read", { path: file })) as unknown as { text: string };
          composer.setText(read.text.replace(/\n$/, ""));
        } catch (error) {
          showError(error);
        }
        void dropTempFile(bridge, file);
        void bridge.request("pane.focus", { pane_id: paneId }).catch(() => null);
        composer.focus();
      })();
    });
  }

  function stopAllBackground(): void {
    const agents = transcript.liveTasks.filter((t) => t.taskType === "local_agent" || t.subagentType);
    if (!agents.length) {
      showToast(tr("chat.no_background_agents"));
      return;
    }
    void Promise.all(agents.map((t) => stopTask(t.taskId)))
      .then(() => showToast(tr("chat.stopped_background_agent", { count: agents.length })))
      .catch(showError);
  }

  function handleSharedKey(event: KeyboardEvent): boolean {
    if (event.key === "Escape" && overlay && dialogArea.contains(overlay.element)) return overlay.handleKey(event);
    const plain = !event.metaKey && !event.ctrlKey && !event.altKey;
    const stoppable = busy() || runsShell();
    const ctrl = event.ctrlKey && !event.metaKey && !event.altKey;
    const key = event.key.toLowerCase();
    if (ctrl && key === "x") {
      ctrlX = Date.now();
      return true;
    }
    if (ctrl && key === "k" && Date.now() - ctrlX < 3000) {
      ctrlX = 0;
      stopAllBackground();
      return true;
    }
    if (ctrl && (key === "g" || (key === "e" && Date.now() - ctrlX < 3000))) {
      ctrlX = 0;
      void openExternalEditor();
      return true;
    }
    if (event.key === "Escape" && status.closeMore()) return true;
    if (event.key === "Escape" && !event.shiftKey && !event.metaKey) {
      const now = Date.now();
      const double = now - lastEscape < 800;
      lastEscape = now;
      if (stoppable) {
        interrupt();
        return true;
      }
      if (double) {
        lastEscape = 0;
        if (composer.value) composer.clear();
        else openRewind();
      } else if (composer.value) {
        showToast(tr("chat.press_esc_again_to_clear"));
      }
      return true;
    }
    if (ctrl && key === "c") {
      if (stoppable) {
        interrupt();
        return true;
      }
      if (composer.value) return false;
      const now = Date.now();
      if (now - lastCtrlC < 1500) {
        lastCtrlC = 0;
        void call(AGENT_UI_METHODS.close).catch(showError);
      } else {
        lastCtrlC = now;
        showToast(tr("chat.press_c_again_to_quit"));
      }
      return true;
    }
    if (ctrl && key === "d" && !composer.value) {
      void call(AGENT_UI_METHODS.close).catch(showError);
      return true;
    }
    if (event.key === "Tab" && event.shiftKey && !event.metaKey && !event.ctrlKey && choosesMode()) {
      cycleMode();
      return true;
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && event.code === "KeyP" && choosesModel()) {
      pickModel();
      return true;
    }
    if (can("fast") && event.altKey && !event.metaKey && !event.ctrlKey && event.code === "KeyO") {
      void call(AGENT_UI_METHODS.send, { text: "/fast", images: [], typed: true }).catch(showError);
      return true;
    }
    if (can("thinking") && event.altKey && !event.metaKey && !event.ctrlKey && event.code === "KeyT") {
      thinkingOff = !thinkingOff;
      void call(AGENT_UI_METHODS.control, { op: "setMaxThinkingTokens", args: [thinkingOff ? 0 : null] })
        .then(() => showToast(thinkingOff ? tr("chat.thinking_is_off") : tr("chat.thinking_is_on")))
        .catch(showError);
      return true;
    }
    if (ctrl && key === "o") {
      expanded = !expanded;
      view.update(true);
      return true;
    }
    if (ctrl && key === "t") {
      status.showTodos = !status.showTodos;
      status.renderActivity();
      return true;
    }
    if (ctrl && key === "r") {
      openHistorySearch();
      return true;
    }
    if (ctrl && key === "l") {
      view.update(true);
      return true;
    }
    if (event.key === "PageUp" || event.key === "PageDown") {
      view.scrollBy(event.key === "PageUp" ? -1 : 1);
      return true;
    }
    if (event.metaKey && event.altKey && !event.ctrlKey && !event.shiftKey && (event.key === "ArrowUp" || event.key === "ArrowDown")) {
      sent.step(event.key === "ArrowUp" ? -1 : 1);
      return true;
    }
    if (event.metaKey && event.key === "ArrowDown") {
      view.scrollToEnd();
      return true;
    }
    if ((event.key === "End" || event.key === "Home") && !event.shiftKey && !event.metaKey && !event.altKey && !composer.value) {
      if (event.key === "End") view.scrollToEnd();
      else void readAll().then(() => view.scrollToTop());
      return true;
    }
    return false;
  }

  let typedAt = 0;

  function handleKey(event: KeyboardEvent): boolean {
    if (event.type !== "keydown") return false;
    if (event.key === "Escape" && selectionMenu.dismiss()) return true;
    if (keybindings.handle(event)) return true;
    if (lightbox.open && lightbox.key(event)) return true;
    if (fileViewer && event.key === "Escape") {
      closeViewer();
      return true;
    }
    if ((event.target as HTMLElement).closest?.("[data-part-view]")) return false;
    const typing = innerTarget(event.target);
    if (typing instanceof HTMLInputElement || typing instanceof HTMLSelectElement || (typing instanceof HTMLTextAreaElement && typing === composer.textarea)) return false;
    const dialog = trust ?? requestDialog?.dialog ?? overlay;
    if (dialog && dialog !== overlay && stillTyping(typedAt)) {
      typedAt = Date.now();
      return true;
    }
    if (dialog) return dialog.handleKey(event);
    if (handleSharedKey(event)) return true;
    if (partReplaced("chat.input", paneId)) return false;
    if (!event.metaKey && !event.ctrlKey && !event.altKey && event.key.length === 1) {
      const typed = typedKey(event);
      if (composer.typeJamo(typed)) {
        window.getSelection()?.removeAllRanges();
        return true;
      }
      composer.focus();
      composer.insertText(typed);
      return true;
    }
    if (composer.assembling) return !isModifierOnly(event) && composer.press(event);
    if (event.key === "Enter") {
      composer.focus();
      if (event.metaKey && !event.shiftKey && !event.ctrlKey && !event.altKey && !event.repeat) composer.submit("force");
      return true;
    }
    return false;
  }

  element.addEventListener(
    "keydown",
    (event) => {
      if (event.key !== "Escape" || !selectionMenu.dismiss()) return;
      event.preventDefault();
      event.stopPropagation();
    },
    true,
  );
  element.addEventListener("mousedown", (event) => overlay?.closesOutside && !overlay.element.contains(event.target as Node) && closeOverlay(), true);
  composer.textarea.addEventListener("keydown", () => (typedAt = Date.now()), true);
  element.addEventListener("keydown", (event) => {
    if (handleKey(event)) {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  view.element.addEventListener("click", (event) => {
    const forkUuid = (event.target as HTMLElement).closest(".ag-fork-point")?.closest<HTMLElement>("[data-fork-uuid]")?.dataset.forkUuid;
    if (forkUuid) {
      requestClone({ messageUuid: forkUuid });
      return;
    }
    const more = (event.target as HTMLElement).closest(".ag-user-more");
    if (more) return view.toggleMessage(more);
    const quote = (event.target as HTMLElement).closest<HTMLElement>(".ag-quote");
    if (quote) {
      void showQuoted(quote);
      return;
    }
    const fileChip = (event.target as HTMLElement).closest(".ag-file-chip") as HTMLElement | null;
    if (fileChip?.dataset.path) {
      showFile(fileChip.dataset.path);
      return;
    }
    const image = (event.target as HTMLElement).closest("img.ag-img") as HTMLImageElement | null;
    if (image?.src && !image.classList.contains("coming")) {
      lightbox.show(image);
      return;
    }
    const link = (event.target as HTMLElement).closest<HTMLElement>("a.ag-path");
    if (link) {
      event.preventDefault();
      if (!window.getSelection()?.toString()) openLinked(link.dataset.path!, Number(link.dataset.line ?? 0) || null, event.metaKey || link.dataset.folder !== undefined);
      return;
    }
    const anchor = (event.target as HTMLElement).closest("a");
    if (anchor?.getAttribute("href")) {
      event.preventDefault();
      const url = anchor.getAttribute("href")!;
      if (event.metaKey || event.ctrlKey) bridge.openExternal(url);
      else openLink(paneId, url);
      return;
    }
    const head = (event.target as HTMLElement).closest(".ag-tool-head");
    const card = head?.parentElement;
    if (card && !window.getSelection()?.toString()) {
      const toolId = card.dataset.toolUseId;
      if (toolId) view.toggleTool(toolId);
    }
  });

  function flash(node: HTMLElement): void {
    node.classList.remove("ag-flash");
    void node.offsetWidth;
    node.classList.add("ag-flash");
  }

  async function showQuoted(quote: HTMLElement): Promise<void> {
    let source = view.moveToQuoted(quote);
    if (!source && earlier.more) {
      await readAll();
      source = view.moveToQuoted(quote);
    }
    if (source) flash(source);
    else showToast(tr("chat.couldnt_find_the_text_this_replies"));
  }

  async function showAnswer(uuid: string, tool?: string): Promise<void> {
    await loading;
    for (let left = SHOW_FRAMES; left > 0 && view.element.clientHeight === 0; left -= 1) await new Promise(requestAnimationFrame);
    await loading;
    const find = () => {
      const passages = view.passages();
      if (tool) return passages.find(({ item }) => item.kind === "tool" && item.id === tool);
      return passages.findLast(({ item }) => item.kind === "text" && item.uuid === uuid) ?? passages.find(({ item }) => item.uuid === uuid);
    };
    if (!find()) await earlier.to(uuid);
    if (tool && !find()) await earlier.page();
    if (!find()) await details;
    if (disposed) return;
    const found = find();
    if (!found) {
      showToast(tr("chat.couldnt_find_that_place_in_this"));
      return;
    }
    const { item, top, folds } = found;
    view.unfold(folds, true);
    if (item.kind === "user") view.openMessage(item, true);
    view.moveTo(top);
    const node = view.rootOf(found);
    if (!node) return;
    for (let box: HTMLElement | null = node; box && box !== view.element; box = box.parentElement) if (box instanceof HTMLDetailsElement) box.open = true;
    if (item !== top) {
      const range = document.createRange();
      range.selectNodeContents(node);
      view.moveToRange(top, range);
    }
    flash(node);
  }

  void loadHistory();
  void loadKeybindings();

  return {
    element,
    screen() {},
    output() {},
    layout() {
      view.restore();
      statusDue = true;
      paint();
      if (stale && element.parentElement?.id !== "holder") reload();
    },
    focus() {
      const dialog = trust ?? requestDialog?.dialog ?? overlay;
      if (dialog) dialog.focus();
      else composer.focus();
    },
    dispose() {
      disposed = true;
      stopFonts();
      cancelAnimationFrame(frame);
      window.clearTimeout(resting);
      window.clearTimeout(toastTimer);
      window.removeEventListener("mouseup", finishSelecting);
      selectionMenu.dispose();
      view.dispose();
      sent.dispose();
      find.dispose();
      links.dispose();
      unsubscribe();
      offKinds();
      offParts();
      offShown();
      offProfiles();
      offTalk();
      status.dispose();
      manager.dispose();
      transcript.dispose();
      pictures.clear();
      element.remove();
    },
    update(next: PaneInfo) {
      info = next;
    },
    handleKey,
    paste(text: string) {
      composer.focus();
      composer.insertText(text);
    },
    quote: (text) => composer.replyTo(text),
    copySelection: selectedText,
    find: () => find.open(),
    linkPath(link) {
      const path = pathOf(paneId, link.dataset.path!);
      if (link.dataset.folder !== undefined || OPENED_OUTSIDE.has(path.toLowerCase().split(".").pop() ?? "")) return null;
      return { path, line: Number(link.dataset.line ?? 0) || null };
    },
    show: (uuid, tool) => void showAnswer(uuid, tool),
    reconnect() {
      typing = false;
      tellTyping(composer.writing());
      if (element.parentElement?.id === "holder") stale = true;
      else reload();
    },
    saveView(): SavedAgentView | null {
      const scroll = view.saveScroll();
      const saved = { draft: composer.save(), scroll, reach: scroll && earlier.reach, folds: view.savedFolds(), opened: view.savedOpen(), planHidden: !status.showTodos, expanded, focusMode, file: viewedFile, openingDraftUsed, find: keptFind ?? find.save() };
      return saved.draft || saved.scroll || saved.folds.length || saved.opened.length || saved.planHidden || expanded || focusMode || viewedFile || openingDraftUsed || saved.find ? saved : null;
    },
    restoreView(value) {
      const saved = value as SavedAgentView | null;
      openingDraftUsed = saved?.openingDraftUsed ?? false;
      composer.restore(saved?.draft ?? null);
      carried = draftsOf === null;
      expanded = saved?.expanded ?? false;
      focusMode = saved?.focusMode ?? false;
      restoreFolds(saved?.folds ?? []);
      view.restoreOpen(saved?.opened ?? []);
      status.showTodos = !saved?.planHidden;
      if (saved?.file && saved.file !== viewedFile) showFile(saved.file);
      else if (!saved?.file && viewedFile) closeViewer();
      if (loaded) {
        view.update(true);
        returnTo(saved?.scroll ?? null);
        find.restore(saved?.find ?? null);
        schedule();
      } else {
        keptScroll = { anchor: saved?.scroll ?? null };
        keptReach = saved?.reach ?? null;
        keptFind = saved?.find ?? null;
      }
    },
    settled: () => loading.then(() => details),
  };
}

registerPaneRenderer("agent", createAgentRenderer);

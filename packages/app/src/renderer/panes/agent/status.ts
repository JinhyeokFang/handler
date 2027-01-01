import { tr } from "@handler/shared/i18n";
import type { AgentUiMode, AgentUiPlanItem, AgentUiRemote, AgentUiState } from "@handler/shared";
import type { PluginTalkLine } from "@handler/shared/plugin-api";
import { agentCan, PERCENT_WINDOW } from "@handler/shared/agent-features";
import { agentDisplayName } from "@handler/shared/agent-names";
import { claudeModes } from "@handler/shared/claude-modes";
import { backgroundText } from "@handler/shared/agent-pane";
import type { HandlerBridge } from "../../bridge.js";
import type { Transcript } from "./transcript.js";
import { errorText, shortenHome } from "../../kit/call.js";
import { josa } from "../../kit/josa.js";
import { morph, on, patch } from "../../patch.js";
import { icon, spinner } from "./icons.js";
import { AGENT_UI_METHODS } from "./constants.js";
import { runStatusLine, statusLineOf } from "./claude-settings.js";
import { pluginAgentProfiles, pluginTalkLines } from "../../plugin-host.js";
import { isSeen } from "../../seen.js";
import { store } from "../../store.js";
import type { Output } from "./outputs.js";
import { pullRequestOf, type PullRequest } from "./pull-request.js";
import { lasted } from "./times.js";
import { el, renderTodos, toolLabel } from "./view.js";

const REMOTE_TEXT: Record<AgentUiRemote["status"], string> = {
  off: tr("chat.remote_control"),
  connecting: tr("chat.remote_starting"),
  on: tr("chat.remote_on"),
  lost: tr("chat.remote_lost"),
  failed: tr("chat.remote_off"),
};

export const modesOf = (state: AgentUiState | null): AgentUiMode[] => state?.modes ?? claudeModes();

export const listsModes = (state: AgentUiState | null): boolean => modesOf(state).some((mode) => mode.skipped && !mode.hidden) || modesOf(state).filter((mode) => !mode.skipped).length < 2;

function formatTokens(n: number): string {
  return n >= 1000 ? `${(n / 1000).toFixed(1)}k` : String(n);
}

function shortModel(model: string | null): string {
  if (!model) return "";
  const match = /claude-([a-z]+)-(\d+)-(\d+)/.exec(model);
  if (match) return `${match[1]![0]!.toUpperCase()}${match[1]!.slice(1)} ${match[2]}.${match[3]}`;
  return model;
}

const ANSI_16 = ["var(--hd-ansi-0, #000000)", "var(--hd-ansi-1, #cd3131)", "var(--hd-ansi-2, #0dbc79)", "var(--hd-ansi-3, #e5e510)", "var(--hd-ansi-4, #2472c8)", "var(--hd-ansi-5, #bc3fbc)", "var(--hd-ansi-6, #11a8cd)", "var(--hd-ansi-7, #e5e5e5)", "var(--hd-ansi-8, #666666)", "var(--hd-ansi-9, #f14c4c)", "var(--hd-ansi-10, #23d18b)", "var(--hd-ansi-11, #f5f543)", "var(--hd-ansi-12, #3b8eea)", "var(--hd-ansi-13, #d670d6)", "var(--hd-ansi-14, #29b8db)", "var(--hd-ansi-15, #ffffff)"];

function ansi256(n: number): string {
  if (n < 16) return ANSI_16[n]!;
  if (n >= 232) {
    const v = 8 + (n - 232) * 10;
    return `rgb(${v},${v},${v})`;
  }
  const i = n - 16;
  const c = (x: number) => (x === 0 ? 0 : 55 + x * 40);
  return `rgb(${c(Math.floor(i / 36))},${c(Math.floor(i / 6) % 6)},${c(i % 6)})`;
}

function ansiLine(text: string): HTMLElement {
  const line = el("div", "ag-statusline");
  let fg: string | null = null;
  let bold = false;
  let dim = false;
  const parts = text.split(/(\x1b\[[0-9;]*m)/);
  for (const part of parts) {
    const match = /^\x1b\[([0-9;]*)m$/.exec(part);
    if (match) {
      const codes = match[1] ? match[1].split(";").map(Number) : [0];
      for (let i = 0; i < codes.length; i += 1) {
        const code = codes[i]!;
        if (code === 0) {
          fg = null;
          bold = false;
          dim = false;
        } else if (code === 1) bold = true;
        else if (code === 2) dim = true;
        else if (code === 22) bold = dim = false;
        else if (code === 39) fg = null;
        else if (code >= 30 && code <= 37) fg = ANSI_16[code - 30]!;
        else if (code >= 90 && code <= 97) fg = ANSI_16[code - 90 + 8]!;
        else if (code === 38 && codes[i + 1] === 5) {
          fg = ansi256(codes[i + 2] ?? 7);
          i += 2;
        } else if (code === 38 && codes[i + 1] === 2) {
          fg = `rgb(${codes[i + 2] ?? 0},${codes[i + 3] ?? 0},${codes[i + 4] ?? 0})`;
          i += 4;
        }
      }
      continue;
    }
    if (!part) continue;
    const span = el("span", undefined, part);
    if (fg) span.style.color = fg;
    if (bold) span.style.fontWeight = "600";
    if (dim) span.style.opacity = "0.6";
    line.appendChild(span);
  }
  return line;
}

function shellQuote(text: string): string {
  return `'${text.replaceAll("'", "'\\''")}'`;
}

interface FooterPart {
  key: string;
  node: HTMLElement;
  label?: string;
}

const TOOL_SHOWN_AFTER = 3;
const FOLD_ORDER = ["cwd", "cost", "profile", "related", "changes", "background", "remote", "pr", "notice", "context", "model"];
const LEFT = new Set(["mode", "turn-mode", "approval", "model", "context"]);

export class StatusArea {
  readonly activity = el("div", "ag-activity");
  readonly footer = el("div", "ag-footer");
  private readonly row = el("div", "ag-footer-row");
  private readonly more = el("div", "ag-footer-more");
  private readonly folded = new Set<string>();
  private fitted = "";
  private fittedWidth = 0;
  private moreOpen = false;
  private readonly closeOutside = (event: Event): void => {
    if (!this.footer.contains(event.target as Node)) this.closeMore();
  };
  private readonly resized = new ResizeObserver(() => {
    const width = this.row.clientWidth;
    if (!width || width === this.fittedWidth) return;
    this.fittedWidth = width;
    this.fitted = "";
    this.renderFooter();
  });
  private timer = 0;
  private statusLineText = "";
  private related = 0;
  private profiles: { value: string; label: string }[] = [];
  private sdkBusy = false;
  private sdkProblem: string | null = null;
  private statusLineTimer = 0;
  private lastStatusRun = 0;
  private pr: PullRequest | null = null;
  private prCwd: string | null = null;
  private outputs: Output[] = [];
  private linesShown = "[]";
  private shown = true;
  private readonly visibility = new IntersectionObserver((entries) => {
    this.shown = entries.at(-1)!.isIntersecting;
  });
  showTodos = true;
  plan: AgentUiPlanItem[] = [];

  constructor(
    private paneId: string,
    private bridge: HandlerBridge,
    private transcript: Transcript,
    private state: () => AgentUiState | null,
    private actions: { cycleMode(): void; pickMode(): void; pickModel(): void; pickFolder(): void; pickEffort(): void; reopen(): void; getSdk(): Promise<void>; openSdkTerms(): void; review(): void; related(): void; pickProfile(): void; openTasks(): void; openOutputs(): void; remote(): void },
  ) {
    this.visibility.observe(this.footer);
    this.more.hidden = true;
    this.footer.append(this.row, this.more);
    this.resized.observe(this.row);
    on(this.more, "click", (event) => {
      if ((event.target as HTMLElement).closest("button")) this.closeMore();
    });
    this.timer = window.setInterval(() => {
      if (!isSeen()) return;
      if (this.working()) this.tickActivity();
      if (this.shown && this.pluginLines() !== this.linesShown) this.renderActivity();
      if (this.transcript.notice && this.transcript.notice.until < Date.now()) {
        this.transcript.notice = null;
        this.renderFooter();
      }
    }, 500);
  }

  dispose(): void {
    this.visibility.disconnect();
    this.resized.disconnect();
    document.removeEventListener("pointerdown", this.closeOutside, true);
    window.clearInterval(this.timer);
    window.clearTimeout(this.statusLineTimer);
  }

  private working(): boolean {
    const status = this.state()?.status;
    return status === "working" || this.transcript.compacting;
  }

  render(): void {
    this.renderActivity();
    this.renderFooter();
  }

  private activityText(): { label: string; meta: string } {
    const active = this.plan.find((item) => item.status === "in_progress");
    const started = this.transcript.totals.turnStartedAt;
    const seconds = started ? Math.max(0, Math.floor((Date.now() - started) / 1000)) : 0;
    const parts = [lasted(seconds)];
    if (this.transcript.totals.turnOutputTokens) parts.push(tr("chat.tokens", { tokens: formatTokens(this.transcript.totals.turnOutputTokens) }));
    parts.push(tr("chat.esc_to_stop"));
    return { label: this.transcript.compacting ? tr("chat.compacting_the_conversation") : `${active?.active ?? tr("chat.working")}…`, meta: parts.join(" · ") };
  }

  private toolText(): string {
    const tool = this.transcript.compacting ? null : this.transcript.runningTool();
    if (!tool?.startedAt) return "";
    const seconds = Math.floor((Date.now() - tool.startedAt) / 1000);
    return seconds < TOOL_SHOWN_AFTER ? "" : `${toolLabel(tool, this.state()?.cwd ?? null)} · ${lasted(seconds)}`;
  }

  private tickActivity(): void {
    if (!this.shown) return;
    const line = this.activity.querySelector(".ag-spinner");
    if (line) morph(line, this.workingLine());
    else this.renderActivity();
  }

  private workingLine(): HTMLElement {
    const { label, meta } = this.activityText();
    const line = el("div", "ag-spinner");
    const tool = this.toolText();
    line.append(spinner(), el("span", "ag-spinner-label", label), ...(tool ? [el("span", "ag-spinner-tool", tool)] : []), el("span", "ag-spinner-meta", meta));
    return line;
  }

  private pluginLines(): string {
    return JSON.stringify(pluginTalkLines(this.paneId));
  }

  private sdkBox(why: string): HTMLElement {
    const box = el("div", "ag-system ag-exited");
    const get = el("button", undefined, tr(this.sdkBusy ? "chat.sdk_getting" : this.sdkProblem ? "chat.sdk_again" : "chat.sdk_get"));
    get.type = "button";
    get.disabled = this.sdkBusy;
    on(get, "click", () => void this.getSdk());
    const terms = el("button", undefined, tr("chat.sdk_terms"));
    terms.type = "button";
    on(terms, "click", () => this.actions.openSdkTerms());
    box.append(icon("stop"), el("span", "ag-system-text", this.sdkProblem ?? why), get, terms);
    return box;
  }

  private async getSdk(): Promise<void> {
    this.sdkBusy = true;
    this.sdkProblem = null;
    this.renderActivity();
    try {
      await this.actions.getSdk();
    } catch (error) {
      this.sdkProblem = errorText(error);
    }
    this.sdkBusy = false;
    this.renderActivity();
  }

  renderActivity(): void {
    const status = this.state()?.status;
    const error = this.state()?.error;
    const parts: HTMLElement[] = [];
    if (this.working()) parts.push(this.workingLine());
    if (status === "starting" && !error && !this.state()?.trust_required) {
      const line = el("div", "ag-spinner");
      line.append(spinner(), el("span", "ag-spinner-label", tr("chat.starting_agent", { agent: agentDisplayName(this.state()?.agent) })));
      parts.push(line);
    } else if (this.state()?.needs_sdk) {
      parts.push(this.sdkBox(error ?? ""));
    } else if ((status === "exited" || error) && !this.state()?.trust_required) {
      const box = el("div", "ag-system ag-exited");
      box.append(icon("stop"), el("span", "ag-system-text", status === "exited" ? tr("chat.the_session_ended", { detail: error ? `: ${error}` : "" }) : error!));
      if (this.state()?.session_id || agentCan(this.state(), "blankStart")) {
        const reopen = el("button", undefined, tr("chat.reopen"));
        reopen.type = "button";
        on(reopen, "click", () => this.actions.reopen());
        box.appendChild(reopen);
      }
      parts.push(box);
    }
    const behind = status === "idle" && !this.working() ? backgroundText(this.state()?.background ?? []) : null;
    if (behind) {
      const line = el("button", "ag-spinner ag-behind");
      line.type = "button";
      line.title = tr("chat.click_to_see_tasks_in_the");
      line.append(spinner(), el("span", "ag-spinner-label", behind));
      on(line, "click", () => this.actions.openTasks());
      parts.push(line);
    }
    this.linesShown = this.pluginLines();
    for (const { text, time = "", title, working } of JSON.parse(this.linesShown) as PluginTalkLine[]) {
      const line = el("button", "ag-spinner ag-behind ag-plugin-line");
      line.type = "button";
      line.title = title ?? text;
      line.append(working ? spinner() : icon("clock"), el("span", "ag-spinner-label", text), el("span", "ag-spinner-meta", time));
      on(line, "click", () => this.actions.openTasks());
      parts.push(line);
    }
    if (this.showTodos && this.plan.some((item) => item.status !== "completed")) {
      const box = renderTodos(this.plan.map(({ text, active, status }) => ({ content: text, activeForm: active, status })));
      box.classList.add("ag-todos-live");
      parts.push(box);
    }
    patch(this.activity, parts);
  }

  setProfiles(profiles: { value: string; label: string }[]): void {
    const changed = profiles.length !== this.profiles.length;
    this.profiles = profiles;
    if (changed) this.renderFooter();
  }

  get found(): Output[] {
    const pr = this.pr;
    if (!pr) return this.outputs;
    const rest = this.outputs.filter((output) => output.target !== pr.url);
    return [this.outputs.find((output) => output.target === pr.url) ?? { kind: "pr", label: `PR #${pr.number}`, target: pr.url }, ...rest];
  }

  setOutputs(outputs: Output[]): void {
    this.outputs = outputs;
    this.renderFooter();
  }

  setRelated(count: number): void {
    if (count === this.related) return;
    this.related = count;
    this.renderFooter();
  }

  private footerParts(): FooterPart[] {
    const state = this.state();
    const { totals } = this.transcript;
    const parts: FooterPart[] = [];
    const pill = (className: string, text: string, title: string, run: (event: MouseEvent) => void): HTMLButtonElement => {
      const button = el("button", `ag-pill ${className}`);
      button.type = "button";
      button.title = title;
      button.appendChild(el("span", undefined, text));
      on(button, "click", run);
      return button;
    };
    const mode = state?.permission_mode ?? this.transcript.info.permissionMode ?? "default";
    const modes = modesOf(state);
    if (modes.length > 0) {
      const picked = modes.find(({ id }) => id === mode);
      const plans = mode === (state?.plan_mode ?? "plan");
      const look = plans ? "plan" : picked?.skipped && !picked.hidden ? "bypassPermissions" : mode;
      const lists = listsModes(state);
      const modeButton = pill(`ag-mode ag-mode-${look}`, picked?.name ?? mode, tr(lists ? "chat.run_mode_hint" : "chat.permission_mode_tab_to_change"), () => (lists ? this.actions.pickMode() : this.actions.cycleMode()));
      modeButton.prepend(icon(plans ? "plan" : "shield"));
      parts.push({ key: "mode", node: modeButton });
    }
    const before = state?.turn_mode ? modes.find(({ id }) => id === state.turn_mode) : null;
    if (before) {
      const still = el("span", "ag-pill ag-turn-mode", tr("chat.this_answer_still_runs_as", { mode: before.name }));
      still.title = tr("chat.new_mode_starts_with_the_next_answer");
      parts.push({ key: "turn-mode", node: still });
    }
    if (state?.approval) {
      const agent = agentDisplayName(state.agent);
      const never = state.approval === "never";
      const asks = el("span", `ag-pill ag-approval ${state.approval}`, tr(never ? "chat.runs_without_asking" : "chat.asks_by_its_own_settings", { agent }));
      asks.title = tr(never ? "chat.runs_without_asking_detail" : "chat.asks_by_its_own_settings_detail", { agent });
      parts.push({ key: "approval", node: asks });
    }
    const model = [shortModel(state?.model ?? this.transcript.info.model) || tr("chat.select_a_model"), state?.effort].filter(Boolean).join(" · ");
    if (!agentCan(state, "blankStart") || state?.model) parts.push({
      key: "model",
      label: tr("chat.model"),
      node: pill("ag-model", model, tr("chat.click_to_change_the_model_or"), (event) => (event.altKey ? this.actions.pickEffort() : this.actions.pickModel())),
    });
    if (totals.contextWindow && totals.contextTokens) {
      const left = Math.max(0, Math.round(100 - (totals.contextTokens / totals.contextWindow) * 100));
      const meter = el("span", `ag-context${left <= 20 ? " low" : ""}`);
      if (totals.contextWindow !== PERCENT_WINDOW) meter.title = tr("chat.of_tokens_used", { tokens: formatTokens(totals.contextWindow), total: formatTokens(totals.contextTokens) });
      const bar = el("span", "ag-meter");
      const fill = el("span", "ag-meter-fill");
      fill.style.width = `${left}%`;
      bar.appendChild(fill);
      meter.append(bar, el("span", "ag-context-long", left <= 20 ? tr("chat.left_until_auto_compact", { left }) : tr("chat.of_context_left", { left })), el("span", "ag-context-short", tr("chat.left", { left })));
      parts.push({ key: "context", label: tr("chat.context"), node: meter });
    }
    const notice = this.transcript.notice;
    if (notice) {
      const line = el("button", `ag-notice ${notice.level}`, notice.text);
      line.type = "button";
      line.title = notice.text;
      on(line, "click", () => this.toggleMore());
      parts.push({ key: "notice", label: tr("chat.notifications"), node: line });
    }
    const remote = agentCan(state, "remote") ? state?.remote : null;
    if (remote) {
      const button = pill(`ag-remote-pill ${remote.status}`, REMOTE_TEXT[remote.status], remote.reason ?? (remote.status === "off" ? tr("chat.continue_this_conversation_on_your_phone_2") : tr("chat.see_the_url_to_open_or")), () => this.actions.remote());
      button.prepend(icon("remote"));
      parts.push({ key: "remote", label: tr("chat.remote"), node: button });
    }
    const live = state?.background?.length ?? 0;
    if (live) {
      const tasks = pill("ag-bg", tr("chat.background_task", { live }), tr("chat.view_background_tasks"), () => this.actions.openTasks());
      tasks.prepend(spinner());
      parts.push({ key: "background", label: tr("chat.tasks"), node: tasks });
    }
    if (totals.linesAdded || totals.linesRemoved) {
      const changes = pill("ag-changes", "", tr("chat.review_changed_files_and_leave_comments"), () => this.actions.review());
      changes.replaceChildren(el("span", "ag-changes-add", `+${totals.linesAdded}`), el("span", "ag-changes-del", `−${totals.linesRemoved}`));
      parts.push({ key: "changes", label: tr("chat.changes"), node: changes });
    }
    const found = this.found;
    if (found.length) {
      const pr = this.pr;
      const name = pr ? `PR #${pr.number}` : found[0]!.label;
      const title = found.length > 1 ? tr("chat.open_prs_urls_and_files_from_2") : `${pr ? `${pr.state} · ` : ""}${found[0]!.target}`;
      parts.push({ key: "pr", label: tr("chat.open"), node: pill(`ag-pr${pr ? ` ag-pr-${pr.state.toLowerCase()}` : ""}`, found.length > 1 ? tr("chat.and_more", { name, count: found.length - 1 }) : name, title, () => this.actions.openOutputs()) });
    }
    if (this.related) {
      parts.push({ key: "related", label: tr("chat.sessions"), node: pill("ag-related", tr("chat.related_sessions_2", { related: this.related }), tr("chat.other_sessions_on_the_same_ticket"), () => this.actions.related()) });
    }
    const own = pluginAgentProfiles(state?.agent ?? "claude");
    if (own && state && agentCan(state, "profiles") && (this.profiles.length > 1 || state.profile)) {
      parts.push({ key: "profile", label: own.title, node: pill("ag-profile", state.profile ?? "default", own.hint, () => this.actions.pickProfile()) });
    }
    if (totals.costUsd && totals.costUsd >= 0.005) parts.push({ key: "cost", label: tr("chat.cost"), node: el("span", "ag-cost", `$${totals.costUsd.toFixed(2)}`) });
    const cwd = state?.cwd ?? this.transcript.info.cwd;
    if (cwd && !agentCan(state, "move")) {
      const folder = el("span", "ag-pill ag-cwd");
      folder.append(el("span", undefined, shortenHome(cwd)));
      folder.title = cwd;
      parts.push({ key: "cwd", label: tr("chat.folder"), node: folder });
    } else if (cwd) {
      const next = state?.next_cwd;
      const folder = pill("ag-cwd", next ? `${shortenHome(cwd)} → ${shortenHome(next)}` : shortenHome(cwd), next ? tr("chat.changes_to_the_folder_when_the", { next }) : tr("chat.click_to_change_this_sessions_folder", { cwd }), () => this.actions.pickFolder());
      parts.push({ key: "cwd", label: tr("chat.folder"), node: folder });
    }
    for (const { key, node } of parts) node.dataset.key = key;
    return parts;
  }

  renderFooter(): void {
    const parts = this.footerParts();
    const signature = [this.statusLineText ? "more" : "", ...parts.map(({ key, node }) => `${key} ${node.textContent}`)].join("|");
    const changed = signature !== this.fitted;
    for (const { key, node } of parts) node.hidden = this.folded.has(key);
    const more = el("button", "ag-pill ag-more-button", tr("chat.more"));
    more.type = "button";
    more.dataset.key = "more";
    const notice = this.transcript.notice;
    if (notice && this.folded.has("notice")) more.classList.add("ag-notice", notice.level);
    more.hidden = !this.folded.size && !this.statusLineText;
    on(more, "mousedown", (event) => event.preventDefault());
    on(more, "click", () => this.toggleMore());
    const fixed = parts.filter((part) => LEFT.has(part.key));
    const rest = parts.filter((part) => !LEFT.has(part.key));
    patch(this.row, [...fixed.map((part) => part.node), el("span", "ag-footer-gap"), ...rest.map((part) => part.node), more]);
    if (changed) this.fit(signature);
    this.renderMore();
  }

  refit(): void {
    this.fitted = "";
    this.renderFooter();
  }

  private fit(signature: string): void {
    const width = this.row.clientWidth;
    if (!width) return;
    this.fitted = signature;
    this.row.classList.add("measuring");
    const nodes = [...this.row.children] as HTMLElement[];
    for (const node of nodes) node.hidden = false;
    const gap = parseFloat(getComputedStyle(this.row).columnGap) || 0;
    const widths = new Map(nodes.map((node) => [node.dataset.key ?? "", node.offsetWidth + gap]));
    this.row.classList.remove("measuring");
    const moreWidth = widths.get("more") ?? 0;
    let used = [...widths.values()].reduce((sum, value) => sum + value, 0) - gap - (this.statusLineText ? 0 : moreWidth);
    this.folded.clear();
    for (const key of FOLD_ORDER) {
      if (used <= width) break;
      if (!widths.has(key)) continue;
      if (!this.folded.size && !this.statusLineText) used += moreWidth;
      used -= widths.get(key)!;
      this.folded.add(key);
    }
    this.renderFooter();
  }

  private renderMore(): void {
    this.more.hidden = !this.moreOpen;
    if (!this.moreOpen) {
      this.more.replaceChildren();
      return;
    }
    const rows: HTMLElement[] = [];
    const add = (key: string, label: string, ...nodes: HTMLElement[]) => {
      const row = el("div", "ag-more-row");
      row.dataset.key = key;
      const value = el("div", "ag-more-value");
      value.append(...nodes);
      row.append(el("span", "ag-more-label", label), value);
      rows.push(row);
    };
    for (const { key, label, node } of this.footerParts()) {
      if (key === "notice") add(key, label!, el("div", `ag-more-notice ${this.transcript.notice!.level}`, this.transcript.notice!.text));
      else if (label && (key === "cwd" || this.folded.has(key))) add(key, label, node);
    }
    if (this.statusLineText) add("status", tr("chat.status_line"), ...this.statusLineText.split("\n").map(ansiLine));
    patch(this.more, rows);
  }

  private toggleMore(): void {
    this.moreOpen = !this.moreOpen;
    if (this.moreOpen) document.addEventListener("pointerdown", this.closeOutside, true);
    else document.removeEventListener("pointerdown", this.closeOutside, true);
    this.renderMore();
  }

  closeMore(): boolean {
    if (!this.moreOpen) return false;
    this.toggleMore();
    return true;
  }

  async refreshPr(cwd: string | null, changed = false): Promise<void> {
    if (!cwd) return;
    this.prCwd = cwd;
    const pr = await pullRequestOf(this.bridge, this.paneId, cwd, changed);
    if (this.prCwd !== cwd) return;
    this.pr = pr;
    this.renderFooter();
  }

  async refreshStatusLine(force = false): Promise<void> {
    const config = agentCan(this.state(), "statusLine") ? await statusLineOf(this.bridge) : null;
    if (!config) {
      window.clearTimeout(this.statusLineTimer);
      if (this.statusLineText) {
        this.statusLineText = "";
        this.renderFooter();
      }
      return;
    }
    const interval = Math.max(1, config.refreshInterval ?? 0) * 1000;
    if (!force && Date.now() - this.lastStatusRun < 300) return;
    this.lastStatusRun = Date.now();
    const state = this.state();
    const totals = this.transcript.totals;
    const contextSize = totals.contextWindow ?? null;
    const usedPct = contextSize && totals.contextTokens ? Math.round((totals.contextTokens / contextSize) * 100) : null;
    const { windows: rateLimits } = (await this.bridge.request(AGENT_UI_METHODS.rateLimits, { pane_id: this.paneId }).catch(() => ({ windows: {} }))) as { windows: Record<string, { used_percentage: number; resets_at: number }> };
    const cwd = state?.cwd ?? this.transcript.info.cwd;
    const input = {
      hook_event_name: "Status",
      session_id: state?.session_id ?? null,
      transcript_path: state?.transcript_path ?? null,
      cwd,
      model: { id: state?.model ?? this.transcript.info.model, display_name: shortModel(state?.model ?? this.transcript.info.model) },
      workspace: { current_dir: cwd, project_dir: cwd, added_dirs: [] as string[] },
      version: this.transcript.info.version,
      output_style: { name: this.transcript.info.outputStyle ?? "default" },
      cost: {
        total_cost_usd: totals.costUsd,
        total_duration_ms: totals.lastDurationMs ?? 0,
        total_api_duration_ms: totals.apiDurationMs,
        total_lines_added: totals.linesAdded,
        total_lines_removed: totals.linesRemoved,
      },
      context_window: {
        total_input_tokens: totals.contextTokens,
        total_output_tokens: totals.lastUsage?.output_tokens ?? 0,
        context_window_size: contextSize,
        current_usage: totals.lastUsage,
        used_percentage: usedPct,
        remaining_percentage: usedPct === null ? null : 100 - usedPct,
      },
      exceeds_200k_tokens: totals.contextTokens > 200_000,
      effort: { level: state?.effort ?? null },
      fast_mode: false,
      ...(Object.keys(rateLimits).length ? { rate_limits: rateLimits } : {}),
    };
    this.statusLineText = await runStatusLine(this.bridge, config, this.paneId, cwd ?? null, input);
    this.renderFooter();
    window.clearTimeout(this.statusLineTimer);
    if (config.refreshInterval) this.statusLineTimer = window.setTimeout(() => void this.refreshStatusLine(true), interval);
  }
}

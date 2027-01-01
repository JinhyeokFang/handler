import { formatDate, formatTime, locale, tr } from "@handler/shared/i18n";
import { registerPluginView, type PluginView, type PluginViewContext } from "./plugin-host.js";
import { absTime, el, emptyText, errorText, ext, openPopup, relTime, usageBar } from "./kit/call.js";

interface DetailLimit {
  key: string;
  label: string;
  group: string;
  used: number;
  used_precise: number | null;
  remaining: number;
  resets_at: number;
  active: boolean;
  severity: string | null;
  empty_at?: number | null;
}

interface ModelTotals {
  model: string;
  messages: number;
  input: number;
  output: number;
  cache_read: number;
  cache_write: number;
}

interface Details {
  tz: string;
  limits: DetailLimit[];
  spend: { used: number; right: string | null } | null;
  extra_usage: { enabled: boolean; monthly_limit: unknown; used_credits: unknown; currency: unknown } | null;
  latest_session: {
    session_id: string | null;
    name: string | null;
    model: string | null;
    cost_usd: number | null;
    duration_ms: number | null;
    api_duration_ms: number | null;
    lines_added: number | null;
    lines_removed: number | null;
    context_used_percent: number | null;
    context_size: number | null;
  } | null;
  models_session: ModelTotals[];
  models_week: ModelTotals[];
  session_window_start_ms: number;
  week_window_start_ms: number;
  usage_age_seconds: number | null;
}

interface Insights {
  since_ms: number;
  sessions: number;
  insights: { id: string; title: string; what: string; rule: string; suggestion: string; tokens: number; share: number; sessions: number; examples: { session_id: string; title: string | null; tokens: number; note: string }[] }[];
}

interface SdkUsage {
  account?: { email?: string; organization?: string; subscriptionType?: string; apiProvider?: string } | null;
  sessions: { pane_id: string; session_id: string | null; model: string | null; total_cost_usd: number | null; model_usage: Record<string, { inputTokens?: number; outputTokens?: number; cacheReadInputTokens?: number; cacheCreationInputTokens?: number; costUSD?: number }> }[];
}

const number = new Intl.NumberFormat(locale());
const usd = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 });

function compact(value: number): string {
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(1)}K`;
  return number.format(value);
}

function age(seconds: number | null): string {
  if (seconds === null) return tr("usage.none");
  if (seconds < 60) return tr("usage.s_ago", { seconds });
  if (seconds < 3600) return tr("usage.m_ago", { minutes: Math.floor(seconds / 60) });
  return tr("usage.h_ago", { hours: Math.floor(seconds / 3600) });
}

function duration(ms: number | null): string {
  if (ms === null) return "-";
  const minutes = Math.floor(ms / 60000);
  return minutes >= 60 ? tr("usage.h_m", { hours: Math.floor(minutes / 60), minutes: minutes % 60 }) : tr("usage.m", { minutes });
}

function section(title: string): HTMLElement {
  const box = el("div", "hx-card");
  box.appendChild(el("div", "hx-title", title));
  return box;
}

function table(headers: string[], rows: (string | number)[][]): HTMLElement {
  const node = el("table", "hx-table");
  const head = el("tr");
  for (const header of headers) head.appendChild(el("th", undefined, header));
  node.appendChild(head);
  for (const row of rows) {
    const line = el("tr");
    row.forEach((cell, index) => {
      const td = el("td", index > 0 ? "hx-num" : undefined, typeof cell === "number" ? compact(cell) : cell);
      if (typeof cell === "number") td.title = number.format(cell);
      line.appendChild(td);
    });
    node.appendChild(line);
  }
  return node;
}

function modelTable(models: ModelTotals[]): HTMLElement {
  if (models.length === 0) return el("div", "hx-muted", tr("usage.no_responses_were_recorded_in_this"));
  return table(
    [tr("usage.model"), tr("usage.responses"), tr("usage.input"), tr("usage.output"), tr("usage.cache_reads"), tr("usage.cache_writes")],
    models.map((model) => [model.model, model.messages, model.input, model.output, model.cache_read, model.cache_write]),
  );
}

function insightCards(result: Insights): HTMLElement[] {
  if (result.insights.length === 0) return [el("div", "hx-muted", tr("usage.none_of_the_session_in_the", { sessions: result.sessions }))];
  return result.insights.map((insight) => {
    const box = el("div", "hx-section");
    const line = el("div", "hx-line");
    const gap = el("span");
    gap.style.flex = "1";
    line.append(el("strong", undefined, insight.title), gap, el("span", "hx-muted", tr("usage.of_the_total_session_tokens", { share: (insight.share * 100).toFixed(1), sessions: insight.sessions, compact: compact(insight.tokens) })));
    const rule = el("div", "hx-muted", insight.what);
    rule.title = tr("usage.based_on", { rule: insight.rule });
    box.append(
      line,
      rule,
      table([tr("usage.session"), tr("usage.tokens"), tr("usage.details")], insight.examples.map((example) => [example.title ?? example.session_id.slice(0, 8), example.tokens, example.note])),
      el("div", "hx-muted", insight.suggestion),
    );
    return box;
  });
}

export function createDetails(ctx: PluginViewContext): PluginView {
  const root = el("div", "hx-root");
  root.tabIndex = 0;
  const header = el("div", "hx-header");
  const title = el("span", "hx-title", tr("usage.claude_usage"));
  const updated = el("span", "hx-muted");
  const spacer = el("span");
  spacer.style.flex = "1";
  const refresh = el("button", "hx-button", tr("usage.refresh"));
  const close = el("button", "hx-button", tr("usage.close"));
  header.append(title, updated, spacer, refresh, close);
  const body = el("div", "hx-list");
  root.append(header, body);
  let loading = false;
  const insights = section(tr("usage.heaviest_sessions_last_7_days"));
  const found = el("div", undefined, tr("usage.reads_your_conversations_to_find_the"));
  const find = el("button", "hx-button", tr("usage.find"));
  insights.append(found, find);
  find.addEventListener("click", () => {
    find.disabled = true;
    find.textContent = tr("usage.loading");
    ext<Insights>(ctx.host, "ext.usage.insights")
      .then((result) => found.replaceChildren(...insightCards(result)))
      .catch((error: unknown) => found.replaceChildren(errorText(error)))
      .finally(() => {
        find.disabled = false;
        find.textContent = tr("usage.find_again");
      });
  });

  const draw = (details: Details, sdk: SdkUsage | null) => {
    body.replaceChildren();
    updated.textContent = details.usage_age_seconds === null ? details.tz : tr("usage.received", { age: age(details.usage_age_seconds), tz: details.tz });

    const limits = section(tr("usage.limits"));
    if (details.limits.length === 0) limits.appendChild(el("div", "hx-muted", tr("usage.no_data_yet_it_arrives_within")));
    for (const limit of details.limits) {
      const line = el("div", "hx-line");
      const gap = el("span");
      gap.style.flex = "1";
      const used = limit.used_precise ?? limit.used;
      line.append(el("strong", undefined, limit.label), limit.active ? el("span", "hx-chip", tr("usage.active_now")) : el("span"), gap, el("span", "hx-muted", limit.resets_at > 0 ? tr("usage.resets_in", { relTime: relTime(limit.resets_at), absTime: absTime(limit.resets_at) }) : ""));
      const note = el("div", "hx-muted", `${tr("usage.used_and_left", { used: used.toFixed(1), left: limit.remaining.toFixed(1) })}${limit.empty_at ? ` · ${emptyText(limit.empty_at)}` : ""}`);
      note.style.marginBottom = "12px";
      limits.append(line, usageBar(used), note);
    }
    body.appendChild(limits);

    if (details.spend || details.extra_usage) {
      const extra = section(tr("usage.extra_usage"));
      if (details.extra_usage) extra.appendChild(el("div", "hx-muted", details.extra_usage.enabled ? tr("usage.on") : tr("usage.off")));
      if (details.spend) extra.append(usageBar(details.spend.used), el("div", "hx-muted", details.spend.right ?? ""));
      body.appendChild(extra);
    }

    const session = section(tr("usage.usage_by_model_this_session_window", { time: formatTime(new Date(details.session_window_start_ms)) }));
    session.append(modelTable(details.models_session));
    body.appendChild(session);
    const week = section(tr("usage.usage_by_model_this_weekly_window", { date: formatDate(new Date(details.week_window_start_ms), { month: "long", day: "numeric" }) }));
    week.append(modelTable(details.models_week), el("div", "hx-dim", tr("usage.the_total_of_the_tokens_recorded")));
    body.appendChild(week);

    body.appendChild(insights);

    const latest = details.latest_session;
    if (latest) {
      const card = section(tr("usage.the_claude_code_session_that_last"));
      card.appendChild(
        table(
          [tr("usage.item"), tr("usage.value")],
          [
            [tr("usage.session"), latest.name ?? latest.session_id ?? "-"],
            [tr("usage.model"), latest.model ?? "-"],
            [tr("usage.cost"), latest.cost_usd === null ? "-" : usd.format(latest.cost_usd)],
            [tr("usage.duration"), duration(latest.duration_ms)],
            [tr("usage.api_time"), duration(latest.api_duration_ms)],
            [tr("usage.lines_changed"), latest.lines_added === null ? "-" : `+${number.format(latest.lines_added)} / -${number.format(latest.lines_removed ?? 0)}`],
            [tr("usage.context"), latest.context_used_percent === null ? "-" : `${latest.context_used_percent}% / ${compact(latest.context_size ?? 0)}`],
          ],
        ),
      );
      body.appendChild(card);
    }

    if (sdk?.account) {
      const card = section(tr("usage.account"));
      card.appendChild(table([tr("usage.item"), tr("usage.value")], [[tr("usage.email"), sdk.account.email ?? "-"], [tr("usage.organization"), sdk.account.organization ?? "-"], [tr("usage.plan"), sdk.account.subscriptionType ?? "-"]]));
      body.insertBefore(card, body.firstChild);
    }

    if (sdk && sdk.sessions.length > 0) {
      const card = section(tr("usage.claude_panes_in_handler"));
      const rows: (string | number)[][] = [];
      for (const item of sdk.sessions) {
        for (const [model, usage] of Object.entries(item.model_usage)) {
          rows.push([`${item.pane_id} · ${model}`, usage.inputTokens ?? 0, usage.outputTokens ?? 0, usage.cacheReadInputTokens ?? 0, usage.costUSD === undefined ? "-" : usd.format(usage.costUSD)]);
        }
      }
      card.appendChild(table([tr("usage.pane_model"), tr("usage.input"), tr("usage.output"), tr("usage.cache_reads"), tr("usage.cost")], rows));
      body.appendChild(card);
    }
  };

  const load = async (refreshFirst: boolean) => {
    if (loading) return;
    loading = true;
    refresh.disabled = true;
    refresh.textContent = tr("usage.loading");
    try {
      const details = await ext<Details>(ctx.host, "ext.usage.details", { refresh: refreshFirst });
      const sdk = await ext<SdkUsage>(ctx.host, "agent.ui.usage").catch(() => null);
      draw(details, sdk);
    } catch (error) {
      body.replaceChildren(el("div", "hx-empty", errorText(error)));
    } finally {
      loading = false;
      refresh.disabled = false;
      refresh.textContent = tr("usage.refresh");
    }
  };

  refresh.addEventListener("click", () => void load(true));
  close.addEventListener("click", () => ctx.close());
  const handleKey = (event: KeyboardEvent): boolean => {
    if (event.key === "Escape" || event.key === "q") {
      ctx.close();
      return true;
    }
    if (event.key === "r" || (event.metaKey && event.key === "r")) {
      void load(true);
      return true;
    }
    return false;
  };
  root.addEventListener("keydown", (event) => {
    if (handleKey(event)) event.preventDefault();
  });
  void load(false).then(() => load(true));
  return {
    element: root,
    focus() {
      root.focus();
    },
    handleKey,
    dispose() {
      root.remove();
    },
  };
}

const USAGE = { pluginId: "handler.usage", entrypointId: "details" };

export function createUsage(host: PluginViewContext["host"], close: () => void): PluginView {
  return createDetails({ ...USAGE, placement: "overlay", params: null, paneId: null, popupId: null, host, saved: null, close, changed: () => undefined });
}

export async function openUsage(host: PluginViewContext["host"]): Promise<void> {
  await openPopup(host, USAGE.pluginId, USAGE.entrypointId, "72%", "82%", null);
}

registerPluginView(USAGE.pluginId, USAGE.entrypointId, createDetails);

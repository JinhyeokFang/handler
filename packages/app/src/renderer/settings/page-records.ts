import { locale, tr } from "@handler/shared/i18n";
import type { ErrorRecord, NotificationRecord } from "@handler/shared";
import { bridge } from "../bridge.js";
import { h } from "../layers.js";
import type { Page, PageContext } from "./page.js";
import { errorText } from "./state.js";
import { ago, badge, button, card, empty, note, searchBox, segmented } from "./ui.js";

type View = "notifications" | "errors";
type Tone = "good" | "plain" | "bad";

const RESULT: Record<NotificationRecord["result"], [string, Tone]> = {
  shown: [tr("settings.shown"), "good"],
  published: [tr("settings.sent_to_the_window"), "good"],
  skipped: [tr("settings.not_sent"), "plain"],
  failed: [tr("settings.failed"), "bad"],
};

const REASON: Record<string, string> = {
  in_window: tr("settings.shown_in_handler"),
  disabled: tr("settings.notifications_were_off"),
  visible: tr("settings.you_were_looking_at_the_pane"),
  changed: tr("settings.the_status_changed_while_waiting"),
  held: tr("settings.the_pane_is_on_hold"),
  team_muted: tr("settings.notifications_are_off_for_this_workspace"),
  starter_hears: tr("settings.the_session_that_started_this_one"),
  helpers_working: tr("settings.sessions_started_by_this_one_are"),
  decision_told: tr("settings.you_were_already_notified_about_the"),
  dismissed: tr("settings.you_dismissed_this_question"),
  nothing_new: tr("settings.nothing_new_was_said_since_the"),
  no_foreground_client: tr("settings.no_handler_window_was_open"),
  rate_limited: tr("settings.it_was_too_soon_after_the"),
  "Notification.isSupported=false": tr("settings.macos_notifications_arent_available"),
};

function withoutRelayed(records: NotificationRecord[]): NotificationRecord[] {
  return records.filter((item) => item.result !== "published" || !records.some((other) => other.source === "app" && other.title === item.title && other.body === item.body && Math.abs(Date.parse(other.at) - Date.parse(item.at)) < 5000));
}

function sourceLabel(source: string): string {
  if (source === "daemon") return tr("settings.daemon");
  if (source === "app:attach") return tr("settings.window_connection");
  if (source.startsWith("api:")) return source.slice(4);
  return source;
}

export function recordsPage(ctx: PageContext, _find: string, saved?: unknown): Page {
  let { view, query } = (saved as { view: View; query: string } | undefined) ?? { view: "notifications", query: "" };
  let notifications: NotificationRecord[] | null = null;
  let errors: ErrorRecord[] | null = null;
  let problem: string | null = null;
  let disposed = false;

  const load = async () => {
    try {
      const [sent, failed] = await Promise.all([bridge.request("notification.log", { limit: 300 }), bridge.request("server.errors", { limit: 300 })]);
      notifications = (sent as unknown as { records: NotificationRecord[] }).records;
      errors = (failed as unknown as { errors: ErrorRecord[] }).errors;
      problem = null;
    } catch (error) {
      problem = errorText(error);
    }
    if (!disposed) ctx.render();
  };

  const time = (at: string) => h("span", { class: "st-time", title: new Date(at).toLocaleString(locale()) }, ago(Date.parse(at)));

  const notificationRow = (item: NotificationRecord): HTMLElement => {
    const [label, tone] = RESULT[item.result];
    const reason = item.reason ? (REASON[item.reason] ?? item.reason) : null;
    return h("div", { class: "st-row" }, h("div", { class: "st-row-main" }, h("span", { class: "st-row-title" }, item.title, badge(label, tone)), h("span", { class: "st-row-sub", title: item.body ?? undefined }, [reason, item.body].filter(Boolean).join(" · "))), time(item.at));
  };

  const errorRow = (item: ErrorRecord): HTMLElement =>
    h("div", { class: "st-row" }, h("div", { class: "st-row-main" }, h("span", { class: "st-row-title" }, sourceLabel(item.source), item.pane_id ? badge(item.pane_id) : null), h("div", { class: "st-record" }, item.message)), time(item.at));

  void load();

  return {
    render() {
      if (!notifications || !errors) return [note(problem ?? tr("settings.loading"), problem ? "bad" : "plain")];
      const needle = query.toLowerCase();
      const sent = withoutRelayed(notifications).filter((item) => `${item.title} ${item.body ?? ""} ${item.reason ?? ""}`.toLowerCase().includes(needle));
      const failed = errors.filter((item) => `${item.source} ${item.message}`.toLowerCase().includes(needle));
      const rows = view === "notifications" ? sent.map(notificationRow) : failed.map(errorRow);
      return [
        h(
          "div",
          { class: "st-toolbar" },
          segmented<View>([{ value: "notifications", label: tr("settings.notifications") }, { value: "errors", label: tr("settings.errors") }], view, (value) => {
            view = value;
            ctx.render();
          }, tr("settings.log_to_show")),
          searchBox(query, tr("settings.search_the_log"), (value) => {
            query = value;
            ctx.render();
          }),
          button(tr("settings.refresh"), () => void load()),
        ),
        problem ? note(problem, "bad") : null,
        rows.length > 0 ? card(...rows) : empty(query ? tr("settings.no_results") : tr("settings.nothing_logged")),
      ].filter((node) => node !== null);
    },
    refresh: () => void load(),
    save: () => ({ view, query }),
    dispose() {
      disposed = true;
    },
  };
}

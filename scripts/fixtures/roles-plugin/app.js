export function activate(api) {
  const started = Date.now() - 42 * 60_000;
  const tabOf = (id) => api.host.snapshot()?.tabs.find((tab) => tab.tab_id === id);
  api.registerTalkPatterns({ sent: "team message", waiting: "news-watch --follow" });
  api.registerTeamRecords({
    id: "work",
    member: (tabId) => (tabOf(tabId)?.role?.rank === "member" ? { text: "matching the file format", since: started, moved_at: Date.now() - 180_000, owes: true } : null),
  });
}

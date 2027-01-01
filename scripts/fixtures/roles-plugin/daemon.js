export function activate(api) {
  api.registerTabRoles(({ label }) => {
    if (label === "lead") return { rank: "lead", name: label };
    return label.startsWith("w:") ? { rank: "member", name: label.slice(2) } : null;
  });
  api.registerTalkPatterns({ sent: "team message", waiting: "news-watch --follow" });
}

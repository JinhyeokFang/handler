const AGENTS = ["codex", "gemini", "opencode", "cursor", "copilot", "qwen", "kimi", "kiro", "droid", "devin", "grok", "agy", "cline", "kilo", "qodercli", "hermes", "omp", "mastracode", "maki", "muse", "pi", "amp", "letta"];

function connect(_config, host) {
  const text = { type: "text" };
  return {
    pid: null,
    async start() {
      host.update({ sessionId: "own-1", model: "own", models: [], resumes: true });
    },
    async send(said) {
      host.writer.begin();
      host.writer.whole(text.type, `Own: ${said}`);
      return { status: "done", error: null };
    },
    async interrupt() {},
    async reset() {},
    close() {},
    async aside(question) {
      return `Aside: ${question}`;
    },
  };
}

export function activate(api) {
  for (const agent of AGENTS) api.registerAgentProfiles(agent, { has: (name) => name === "second", environment: (name, env) => ({ ...env, FAKE_ACCOUNT: name }), prepare() {} });
  api.registerAgent({ id: "own-agent", name: "Own Agent", command: process.execPath, connect });
}

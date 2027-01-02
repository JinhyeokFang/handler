import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { AGENT_NAMES } from "../packages/shared/dist/agent-names.js";
import { root } from "./test-env.mjs";

const { features, agents, why, sources } = JSON.parse(readFileSync(join(root, "scripts/fixtures/agents/parity.json"), "utf8"));
const PER_TABLE = 6;
const TEXT = {
  en: {
    path: "docs/agents.md",
    marks: { yes: "Yes", none: "No", unknown: "—" },
    intro: [
      "# What each agent can do",
      "<!-- Written by `node scripts/agent-table.mjs`. Edit scripts/fixtures/agents/parity.json instead. -->",
      "Claude can do everything in this table. For the other agents, the table is based on their public documentation, protocols, and source code as of January 2, 2027.",
      "- **Yes**: Works in Handler. Tested with a fake server that follows the published protocol. **None of these has been tested with the real program.**",
      "- **No**: The agent, or the protocol it offers to other apps, doesn’t have the feature. Handler hides the button.",
      "- **—**: Public material doesn’t say. The button appears if the agent reports the feature when it connects.",
      "These work with every agent: queued messages, to-dos, `!` shell commands, notifications, “Waiting for your answer” on the dashboard, conversation search, the terminal screen over SSH, `handler agent` commands, and the conversation features of the plugin API.",
    ],
    sources: "## Sources",
    feature: "Feature",
  },
  ko: {
    path: "docs/agents.ko.md",
    marks: { yes: "됨", none: "없음", unknown: "—" },
    intro: [
      "# 에이전트마다 할 수 있는 것",
      "<!-- `node scripts/agent-table.mjs` 가 쓴다. scripts/fixtures/agents/parity.json 을 고친다. -->",
      "Claude 는 이 표의 것을 모두 합니다. 나머지는 2027년 1월 2일의 공개 문서, 프로토콜, 소스를 보고 정리했습니다.",
      "- **됨**: Handler 에서 됩니다. 공개된 규격대로 만든 가짜 서버로 시험했습니다. **진짜 프로그램으로 확인한 것은 없습니다.**",
      "- **없음**: 에이전트에 없거나, 다른 앱에 열어 둔 프로토콜에 없습니다. Handler 는 그 단추를 숨깁니다.",
      "- **—**: 공개된 자료로는 알 수 없습니다. 연결할 때 에이전트가 된다고 알리면 단추가 나옵니다.",
      "말 대기 줄, 할 일, `!` 셸 명령, 알림, 대시보드의 「답을 기다리는 것」, 대화 찾기, SSH 터미널 화면, `handler agent` 명령, 플러그인 API 의 대화 기능은 모든 에이전트에서 됩니다.",
    ],
    sources: "## 근거",
    feature: "기능",
  },
};
const ENGLISH = JSON.parse(readFileSync(join(root, "scripts/fixtures/agents/feature-names.json"), "utf8"));
const ids = Object.keys(agents);
let stale = false;

for (const [language, text] of Object.entries(TEXT)) {
  const tables = [];
  for (let at = 0; at < ids.length; at += PER_TABLE) {
    const part = ids.slice(at, at + PER_TABLE);
    const rows = features.map(([id, title]) => `| ${language === "ko" ? title : ENGLISH[id]} | ${part.map((agent) => text.marks[agents[agent][id]]).join(" | ")} |`);
    tables.push([`| ${text.feature} | ${part.map((agent) => AGENT_NAMES[agent]).join(" | ")} |`, `|---|${"---|".repeat(part.length)}`, ...rows].join("\n"));
  }
  const notes = (agent) => (language === "ko" ? Object.entries(why[agent] ?? {}).map(([id, note]) => `  - ${features.find(([name]) => name === id)[1]}: ${note}`) : []);
  const list = ids.flatMap((agent) => [`- **${AGENT_NAMES[agent]}**: ${sources[agent].map((url) => `<${url}>`).join(", ")}`, ...notes(agent)]);
  const page = `${[...text.intro.slice(0, 3), text.intro.slice(3, 6).join("\n"), text.intro[6], ...tables, text.sources, list.join("\n")].join("\n\n")}\n`;
  const path = join(root, text.path);
  if (!process.argv.includes("--check")) writeFileSync(path, page);
  else if (readFileSync(path, "utf8") !== page) {
    stale = true;
    console.log(`${text.path} is out of date. Run node scripts/agent-table.mjs`);
  }
}
process.exit(stale ? 1 : 0);

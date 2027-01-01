import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { tuiEnv } from "./tui-env.mjs";

const t = await tuiEnv("tabs");
let failed = 0;
const check = (name, ok, detail = null) => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"} ${name}${ok || detail === null ? "" : ` ${JSON.stringify(detail)}`}`);
};
const work = t.work("project");
writeFileSync(join(work, "note.txt"), `${Array.from({ length: 80 }, (_, at) => `line ${at + 1}`).join("\n")}\n`);
execFileSync("git", ["init", "-q", work]);
try {
  await t.call("workspace.create", { cwd: work, label: "team-a", focus: true });
  const { snapshot } = await t.call("session.snapshot");
  const home = snapshot.focused_tab_id;
  const open = (view, more = {}) => t.call("side.tab", { tab_id: home, view, folder: work, focus: true, ...more });
  const file = await open("folder", { title: "note.txt", params: { file: join(work, "note.txt"), line: null } });
  const tui = t.open(90, 26);
  const first = await tui.wait(/line 12/);
  check("the name of the tab shows", /note\.txt/.test(first));
  check("a file tab shows its text", /line 1\b/.test(first));
  await t.shot(tui, "tabs-file.png", "90x26: a file tab");
  await tui.key("\x1b[6~", 300);
  check("PageDown moves through the file", !/line 1\n/.test(await tui.text()) && /line 3\d/.test(await tui.text()), await tui.text());
  await open("changes", { title: "changes" });
  check("a changes tab shows the diff", /\+line 1\b/.test(await tui.wait(/\+line 1\b/)));
  await t.shot(tui, "tabs-changes.png", "90x26: a changes tab");
  await open("tasks", { title: "tasks" });
  check("a tasks tab shows that nothing is running", Boolean(await tui.wait(/No tasks|작업이 없습니다/)));
  await open("files", { title: "files" });
  check("a tab without text says to look in the window", Boolean(await tui.wait(/Handler window|Handler 창/)));
  await t.shot(tui, "tabs-window.png", "90x26: a tab that only the window can show");
  execFileSync(fileURLToPath(new URL("../packages/daemon/shell/bin/showside", import.meta.url)), [join(work, "note.txt")], { env: { ...process.env, HANDLER_PANE_ID: snapshot.focused_pane_id, HANDLER_SOCKET_PATH: t.shared.apiSocketPath(), HANDLER_BIN_PATH: t.bin } });
  check("a files tab shows the text that showside showed", Boolean(await tui.wait(/line 3\b/)));
  await t.shot(tui, "tabs-files.png", "90x26: a files tab");
  await t.call("plugin.pane.keep", { pane_id: file.pane.pane_id, badge: { text: "prod", tone: "danger" } });
  await t.call("tab.focus", { tab_id: file.tab.tab_id });
  check("the badge shows next to the name", Boolean(await tui.wait(/note\.txt · prod/)));
  const phone = t.open(40, 20);
  await sleep(1200);
  await t.shot(phone, "tabs-phone.png", "40x20: a phone");
} catch (error) {
  check("ran to the end", false, error.message.slice(-600));
} finally {
  await t.done();
  process.exit(failed ? 1 : 0);
}

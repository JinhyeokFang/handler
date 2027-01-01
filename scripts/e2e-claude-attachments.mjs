import { _electron as electron } from "playwright";
import { guard, waitDaemon } from "./claude-pane-env.mjs";
import { shotRoot } from "./test-env.mjs";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { ownHome } from "./own-home.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const configDir = join(root, ".tmp", "dev-agent-ui-d8d");
process.env.HANDLER_CONFIG_DIR = configDir;
ownHome(join(root, ".tmp", "dau-home"));
const { requestOnce } = await guard(configDir);
const work = join(configDir, process.env.E2E_WORK ?? "work");
mkdirSync(work, { recursive: true });
const shotDir = shotRoot;
let failures = 0;
const check = (label, ok, detail) => {
  if (!ok) failures += 1;
  console.log(`${ok ? "PASS" : "FAIL"} ${label}: ${JSON.stringify(detail ?? {}).slice(0, 300)}`);
};

const files = {
  md: join(work, "회의 메모.md"),
  csv: join(work, "cities.csv"),
  xlsx: join(work, "날씨.xlsx"),
  png: join(work, "dot.png"),
  pdf: join(work, "poster.pdf"),
};
writeFileSync(files.md, "# 회의 메모\n\n- 첫째 줄\n- **굵게** 둘째 줄\n");
writeFileSync(files.csv, 'city,sky,rain\n"C-1","맑음, 조금",3\nC-2,흐림,5\n');
writeFileSync(files.png, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
writeFileSync(files.pdf, "%PDF-1.4\n%\xff\xff\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
execFileSync("python3", ["-I", "-c", `
import zipfile, sys
z = zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED)
z.writestr("[Content_Types].xml", '<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>')
z.writestr("xl/workbook.xml", '<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="날씨" sheetId="1" r:id="rId1"/><sheet name="두번째" sheetId="2" r:id="rId2"/></sheets></workbook>')
z.writestr("xl/_rels/workbook.xml.rels", '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Target="worksheets/sheet2.xml"/></Relationships>')
z.writestr("xl/sharedStrings.xml", '<sst><si><t>하늘</t></si><si><t>기온</t></si><si><t>해 &amp; 구름</t></si></sst>')
z.writestr("xl/worksheets/sheet1.xml", '<worksheet><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42</v></c></row></sheetData></worksheet>')
z.writestr("xl/worksheets/sheet2.xml", '<worksheet><sheetData><row r="1"><c r="C1" t="inlineStr"><is><t>둘째 시트</t></is></c></row></sheetData></worksheet>')
z.close()
`, files.xlsx]);

const app = await electron.launch({ args: ["--use-mock-keychain", "--disable-backgrounding-occluded-windows", "--disable-renderer-backgrounding", join(root, "packages", "app")], env: { ...process.env } });
const page = await app.firstWindow();
page.on("pageerror", (e) => console.log("pageerror", e.message));
await page.waitForSelector("#panes", { timeout: 20_000 });
await waitDaemon(requestOnce);
await sleep(1000);
const id = (await requestOnce("agent.ui.open", { placement: "workspace", cwd: work, model: "haiku", focus: true })).pane.pane_id;
for (let i = 0; i < 40; i += 1) {
  const h = await requestOnce("agent.ui.history", { pane_id: id });
  if (h.state.trust_required) {
    await requestOnce("agent.ui.trust", { pane_id: id, accept: true });
    break;
  }
  if (["idle", "working"].includes(h.state.status)) break;
  await sleep(250);
}
await sleep(2000);
const pane = `.pane-agent[data-pane-id="${id}"]`;
let step = 0;
const shot = async (name) => {
  step += 1;
  await page.screenshot({ path: join(shotDir, `handler-dev-agent-ui-d8d-${String(step).padStart(2, "0")}-${name}.png`) });
};

await app.evaluate(({ ipcMain }, picked) => {
  const handlers = ipcMain._invokeHandlers;
  handlers.set("handler:pick-files", () => Promise.resolve(picked));
  const original = handlers.get("handler:request");
  globalThis.__calls = [];
  globalThis.__intercept = false;
  handlers.set("handler:request", (event, method, params) => {
    if (globalThis.__intercept && ["agent.ui.interrupt", "agent.ui.send", "agent.ui.unqueue"].includes(method)) {
      globalThis.__calls.push({ method, params, at: Date.now() });
      if (method === "agent.ui.unqueue") return Promise.resolve({ type: "agent_unqueued", texts: ["대기 중 메시지"], images: [{ media_type: "image/png", data: "iVBORw0KGgo=" }] });
      return Promise.resolve({ type: "ok" });
    }
    return original(event, method, params);
  });
}, Object.values(files));

await page.click(`${pane} .ag-attach`);
await sleep(800);
const chips = await page.$$eval(`${pane} .ag-attachments .ag-attachment`, (els) => els.map((e) => e.textContent));
await shot("attached");
check("attach button adds image and file chips", chips.length === 5 && chips.some((c) => c.includes("그림 1")) && chips.some((c) => c.includes("날씨.xlsx")), chips);
await page.click(`${pane} .ag-input`);
await page.keyboard.type("첨부 확인");
await page.keyboard.press("Enter");
await sleep(2500);
const hist = await requestOnce("agent.ui.history", { pane_id: id });
const userMsg = hist.messages.map((m) => m.message).filter((m) => m?.type === "user").pop();
const content = JSON.stringify(userMsg?.message?.content ?? "");
check("sent message has image block and @paths", content.includes('"type":"image"') && content.includes('@\\"' + files.md + '\\"') && content.includes("@" + files.csv), content.slice(0, 400));
const bubbleChips = await page.$$eval(`${pane} .ag-user .ag-file-chip`, (els) => els.map((e) => e.dataset.path));
const thumbs = await page.$$eval(`${pane} .ag-user img`, (els) => els.length);
await shot("sent");
check("transcript shows file chips and image", bubbleChips.length === 4 && thumbs >= 1, { bubbleChips, thumbs });
const bubbleText = await page.$eval(`${pane} .ag-user .ag-user-text`, (e) => e.textContent).catch(() => null);
check("bubble text hides @paths", bubbleText === "첨부 확인", bubbleText);

const openChip = async (path) => {
  await page.click(`${pane} .ag-user .ag-file-chip[data-path="${path}"]`);
  await page.waitForSelector(`${pane} .ag-viewer .ag-viewer-body :is(h1, table, img, pre, .ag-viewer-empty)`, { timeout: 5000 }).catch(() => null);
  await sleep(300);
};
await openChip(files.md);
await shot("view-md");
check("markdown renders", await page.$eval(`${pane} .ag-viewer-body`, (b) => !!b.querySelector("h1") && !!b.querySelector("strong")), {});
await page.keyboard.press("Escape");
await page.waitForSelector(`${pane} .ag-viewer`, { state: "detached", timeout: 3000 }).catch(() => null);
check("Esc closes viewer", !(await page.$(`${pane} .ag-viewer`)), {});
await openChip(files.csv);
await shot("view-csv");
check("csv renders table", await page.$$eval(`${pane} .ag-viewer-body tr`, (rows) => rows.map((r) => [...r.children].map((c) => c.textContent))).then((r) => JSON.stringify(r) === JSON.stringify([["1", "city", "sky", "rain"], ["2", "C-1", "맑음, 조금", "3"], ["3", "C-2", "흐림", "5"]])), {});
await page.click(`${pane} .ag-viewer-close`);
await openChip(files.xlsx);
await shot("view-xlsx");
const xl = await page.$$eval(`${pane} .ag-viewer-body tr`, (rows) => rows.map((r) => [...r.children].map((c) => c.textContent)));
const tabs = await page.$$eval(`${pane} .ag-viewer-tab`, (els) => els.map((e) => e.textContent));
check("xlsx renders first sheet with tabs", JSON.stringify(xl) === JSON.stringify([["1", "하늘", "기온"], ["2", "해 & 구름", "42"]]) && tabs.join() === "날씨,두번째", { xl, tabs });
await page.click(`${pane} .ag-viewer-tab:nth-child(2)`);
await sleep(400);
const xl2 = await page.$$eval(`${pane} .ag-viewer-body tr`, (rows) => rows.map((r) => [...r.children].map((c) => c.textContent)));
check("xlsx second sheet tab", JSON.stringify(xl2) === JSON.stringify([["1", "", "", "둘째 시트"]]), xl2);
await page.click(`${pane} .ag-viewer-close`);
await openChip(files.pdf);
await shot("view-pdf");
check("pdf shows no-preview with Open", (await page.textContent(`${pane} .ag-viewer-body`)).includes("미리 볼 수 없는 파일입니다") && (await page.isVisible(`${pane} .ag-viewer-open`)), {});
await page.click(`${pane} .ag-viewer-close`);

const inject = (state) => app.evaluate(({ BrowserWindow }, envelope) => {
  for (const w of BrowserWindow.getAllWindows()) w.webContents.send("handler:events", [envelope]);
}, { event: "agent_state", data: { pane_id: id, state } });
const base = (await requestOnce("agent.ui.history", { pane_id: id })).state;
await app.evaluate(() => { globalThis.__intercept = true; globalThis.__calls = []; });
await inject({ ...base, status: "working" });
await sleep(300);
await page.click(`${pane} .ag-input`);
check("force button hidden when empty", !(await page.isVisible(`${pane} .ag-force`)), {});
await page.keyboard.type("멈추고 이것부터");
await sleep(200);
check("force button shown when busy with text", await page.isVisible(`${pane} .ag-force`), {});
await shot("force-button");
await page.keyboard.press("Meta+Enter");
await sleep(600);
let calls = await app.evaluate(() => globalThis.__calls);
const sentNow = (list, text) => list.map((c) => c.method).join() === "agent.ui.interrupt,agent.ui.send" && list[1].params.priority === "now" && list[1].params.text === text;
check("Cmd+Enter stops the turn, then sends once with priority now", sentNow(calls, "멈추고 이것부터"), calls.map((c) => [c.method, c.params?.priority, c.params?.text]));

await app.evaluate(() => { globalThis.__calls = []; });
await page.keyboard.type("단추로 강제");
await page.click(`${pane} .ag-force`);
await sleep(400);
calls = await app.evaluate(() => globalThis.__calls);
check("force button stops the turn, then sends with priority now", sentNow(calls, "단추로 강제"), calls.map((c) => [c.method, c.params?.priority, c.params?.text]));

await app.evaluate(() => { globalThis.__calls = []; globalThis.__unqueue = true; });
await inject({ ...base, status: "working", queued: [{ uuid: "q1", text: "대기 중 메시지", images: 2 }] });
await sleep(400);
await shot("queued-send-now");
check("queued item has Send now", await page.isVisible(`${pane} .ag-queued-now`), {});
check("queued item shows image count", (await page.textContent(`${pane} .ag-queued .ag-chip`).catch(() => "")) === "2", {});
await page.click(`${pane} .ag-queued-now`);
await sleep(500);
calls = await app.evaluate(() => globalThis.__calls);
check("Send now unqueues, stops the turn, then resends with priority now", calls[0]?.method === "agent.ui.unqueue" && sentNow(calls.slice(1), "대기 중 메시지") && calls[2].params.images.length === 1, calls.map((c) => [c.method, c.params?.priority, c.params?.text, c.params?.images?.length]));

await app.evaluate(() => { globalThis.__calls = []; });
await inject({ ...base, status: "idle", queued: [] });
await sleep(300);
await page.click(`${pane} .ag-input`);
await page.keyboard.type("한가할 때");
check("force button hidden when idle", !(await page.isVisible(`${pane} .ag-force`)), {});
await page.keyboard.press("Meta+Enter");
await sleep(400);
calls = await app.evaluate(() => globalThis.__calls);
check("Cmd+Enter when idle is a plain send", calls.map((c) => c.method).join() === "agent.ui.send" && !calls[0].params.priority, calls.map((c) => [c.method, c.params?.priority]));

console.log(failures ? `result: ${failures} failed` : "result: all passed");
await app.close();

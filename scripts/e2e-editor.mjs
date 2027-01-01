import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { shotRoot, testEnv } from "./test-env.mjs";

const LIMIT_MS = 16;
const PICK_LIMIT_MS = 80;
const UNDO_LIMIT_MS = 250;
const env = await testEnv("dev-editor");
const { requestOnce } = env;
const work = env.work("work");
const big = (count) => Array.from({ length: count }, (_, i) => (i % 9 === 0 ? `// ${i} 번째 줄 설명을 적은 글입니다` : `  const value${i} = compute(${i}, "text ${i}"); // 값`)).join("\n");
writeFileSync(join(work, "big20000.ts"), big(20_000));
writeFileSync(join(work, "mid4000.ts"), big(4000));
writeFileSync(join(work, "small.ts"), "const a = 1;\n  let b = 2;\nend\n");
execFileSync("git", ["init", "-q", work]);
const shots = join(shotRoot, "editor");
mkdirSync(shots, { recursive: true });
let failed = 0;
const check = (name, ok, detail = "") => {
  if (!ok) failed += 1;
  console.log(`${ok ? "ok" : "FAIL"}: ${name}${detail ? ` — ${typeof detail === "string" ? detail : JSON.stringify(detail)}` : ""}`);
};
const until = async (test, ms = 8000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const value = await test();
    if (value) return value;
  }
  return null;
};

const app = await env.launch({ args: ["--disable-renderer-accessibility"] });
await app.evaluate(({ app: electronApp, BrowserWindow, clipboard }) => {
  electronApp.setActivationPolicy("accessory");
  for (const window of BrowserWindow.getAllWindows()) window.blur();
  globalThis.copied = [];
  clipboard.writeText = (text) => globalThis.copied.push(text);
});
try {
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.waitForSelector(".sidebar-dashboard", { timeout: 20_000 });
  const command = (name) => app.evaluate(({ BrowserWindow }, name) => BrowserWindow.getAllWindows()[0].webContents.send("handler:command", name), name);
  const menu = (label) =>
    app.evaluate(({ BrowserWindow, Menu, webContents }, label) => {
      const contents = BrowserWindow.getAllWindows()[0].webContents;
      webContents.getFocusedWebContents = () => contents;
      BrowserWindow.getFocusedWindow = () => BrowserWindow.getAllWindows()[0];
      Menu.getApplicationMenu().items.flatMap((item) => item.submenu?.items ?? []).find((item) => item.label === label).click();
    }, label);
  await requestOnce("workspace.create", { cwd: work, label: "파일", focus: true });
  const paneId = (await requestOnce("session.snapshot")).snapshot.focused_pane_id;
  await requestOnce("side.open", { pane_id: paneId, view: "folder", focus: true });
  const text = () => page.evaluate(() => [...document.querySelectorAll(".hx-editor-line")].map((row) => row.textContent).join("\n"));
  const openFile = async (name) => {
    await page.locator(`text=${name}`).first().click();
    await page.waitForSelector(`.hx-editor-area[aria-label$="${name}"]`);
  };
  const typing = async (keys, gap = 40) => {
    await page.evaluate(() => {
      window.took = [];
      window.timer?.abort();
      window.timer = new AbortController();
      addEventListener("keydown", () => {
        const start = performance.now();
        requestAnimationFrame(() => {
          const channel = new MessageChannel();
          channel.port1.onmessage = () => window.took.push(performance.now() - start);
          channel.port2.postMessage(0);
        });
      }, { capture: true, signal: window.timer.signal });
    });
    for (const key of keys) {
      await page.keyboard.press(key);
      await sleep(gap);
    }
    await sleep(100);
    const took = (await page.evaluate(() => window.took)).sort((a, b) => a - b);
    return { middle: took[took.length >> 1], most: took.at(-1), text: `중간 ${took[took.length >> 1].toFixed(1)}ms, 최대 ${took.at(-1).toFixed(1)}ms, ${took.length}번` };
  };

  await openFile("small.ts");
  await page.locator(".hx-editor-line").first().click();
  await page.keyboard.press("Meta+ArrowRight");
  await page.keyboard.type(" // 끝");
  check("typed text shows", (await text()).startsWith("const a = 1; // 끝\n"), await text());
  const cdp = await page.context().newCDPSession(page);
  for (const part of ["ㅎ", "하", "한"]) await cdp.send("Input.imeSetComposition", { text: part, selectionStart: part.length, selectionEnd: part.length });
  await sleep(500);
  await cdp.send("Input.insertText", { text: "한" });
  check("Hangul composition", (await text()).startsWith("const a = 1; // 끝한\n"), await text());
  await sleep(400);
  await page.keyboard.press("Meta+z");
  check("⌘Z undoes", (await text()).startsWith("const a = 1;\n"), await text());
  await menu("다시 실행");
  check("Redo in the menu", !!(await until(async () => (await text()).startsWith("const a = 1; // 끝한\n"), 2000)), await text());
  await menu("실행 취소");
  check("Undo in the menu", !!(await until(async () => (await text()).startsWith("const a = 1;\n"), 2000)), await text());
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Meta+ArrowRight");
  await page.keyboard.press("Enter");
  await page.keyboard.type("c");
  check("Enter keeps the indentation", (await text()).startsWith("const a = 1;\n  let b = 2;\n  c\n"), await text());
  await command("select-all");
  await sleep(100);
  await command("copy");
  check("Select All and Copy in the menu", !!(await until(() => app.evaluate(() => globalThis.copied.at(-1) === "const a = 1;\n  let b = 2;\n  c\nend\n"), 2000)), await app.evaluate(() => globalThis.copied));
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("Meta+s");
  check("⌘S saves", !!(await until(() => readFileSync(join(work, "small.ts"), "utf8") === "const a = 1;\n  let b = 2;\n  c\nend\n", 3000)));
  writeFileSync(join(work, "small.ts"), "머리\nconst a = 1;\n  let b = 2;\n  c\nend\n");
  await page.evaluate(() => document.activeElement.blur());
  await page.locator(".hx-editor-line").nth(1).click();
  await page.screenshot({ path: join(shots, "edit-small-file.png") });

  for (const name of ["mid4000.ts", "big20000.ts"]) {
    await openFile(name);
    const box = await page.locator(".hx-editor").boundingBox();
    await page.locator(".hx-editor").evaluate((node) => (node.scrollTop = node.scrollHeight / 2));
    await sleep(300);
    await page.mouse.click(box.x + 200, box.y + 200);
    await page.keyboard.press("Meta+ArrowRight");
    await sleep(300);
    const letters = await typing([..."abcdefghijklmnop"]);
    check(`${name} one character within ${LIMIT_MS}ms`, letters.middle < LIMIT_MS, letters.text);
    const enter = await typing(["Enter", "Enter", "Enter", "Enter", "Enter"]);
    check(`${name} Enter within ${LIMIT_MS}ms`, enter.middle < LIMIT_MS, enter.text);
    const slow = await typing([..."qrstuvw"], 420);
    check(`${name} typing with pauses within ${LIMIT_MS}ms`, slow.middle < LIMIT_MS, slow.text);
    await page.screenshot({ path: join(shots, `edit-${name}.png`) });
  }

  const whole = await text();
  const blank = () =>
    page.locator(".hx-editor").evaluate((node) => {
      const box = node.getBoundingClientRect();
      const shown = [...node.querySelectorAll(".hx-editor-area > .hx-editor-block")].filter((block) => block.getBoundingClientRect().bottom > box.top && block.getBoundingClientRect().top < box.bottom);
      return shown.length === 0 ? 1 : shown.flatMap((block) => [...block.children]).filter((row) => row.getClientRects().length === 0).length;
    });
  const all = await typing(["Meta+a"]);
  check(`selecting 20,000 lines within ${PICK_LIMIT_MS}ms`, all.most < PICK_LIMIT_MS, all.text);
  const gaps = [];
  for (const part of [0, 0.3, 0.7, 1]) {
    await page.locator(".hx-editor").evaluate((node, part) => {
      node.scrollTop = (node.scrollHeight - node.clientHeight) * part - 60 * part;
      return new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
    }, part);
    gaps.push(await blank());
  }
  check("no empty rows when scrolling with everything selected", gaps.every((count) => count === 0), gaps);
  await command("copy");
  check("copying with everything selected gives the whole file", !!(await until(() => app.evaluate((_, length) => globalThis.copied.at(-1)?.length === length, whole.length), 3000)));
  await page.keyboard.press("Backspace");
  check("everything deleted", (await text()) === "");
  const back = await typing(["Meta+z"]);
  check(`undoing 20,000 lines within ${UNDO_LIMIT_MS}ms`, back.most < UNDO_LIMIT_MS, back.text);
  check("undo brings the original text back", (await text()) === whole);
  await page.keyboard.press("ArrowLeft");
  check("no window errors", errors.length === 0, errors.slice(0, 3));
} catch (error) {
  failed += 1;
  console.log(String(error).slice(0, 600));
  await (await app.firstWindow()).screenshot({ path: join(env.configDir, "fail.png") }).catch(() => undefined);
} finally {
  const left = await env.stop();
  if (left.length > 0) console.log(`ended leftover PID ${left.join(", ")}`);
}
console.log(failed === 0 ? "ok" : `failed ${failed}`);
process.exit(failed === 0 ? 0 : 1);

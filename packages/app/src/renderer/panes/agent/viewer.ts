import { tr } from "@handler/shared/i18n";
import { shortenHome } from "../../kit/call.js";
import type { HandlerBridge } from "../../bridge.js";
import { icon } from "./icons.js";
import { safeMarkdown } from "./sanitize.js";
import { el, fileIcon, fileName } from "./view.js";

export const VIEWED = new Set(["md", "markdown", "mdx", "csv", "tsv", "xlsx", "xlsm", "png", "jpg", "jpeg", "gif", "webp"]);
export const OPENED_OUTSIDE = new Set(["html", "htm", "pdf", "doc", "docx", "ppt", "pptx", "key", "pages", "numbers", "xls", "zip", "dmg", "svg", "mov", "mp4", "webm", "mp3", "m4a", "wav"]);
const MAX_TABLE_ROWS = 200;

export function extension(path: string): string {
  return path.toLowerCase().split(".").pop() ?? "";
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length && rows.length < MAX_TABLE_ROWS; i += 1) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === delimiter) {
      row.push(cell);
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  if (cell || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

function table(rows: string[][]): HTMLElement {
  const wrap = el("div", "ag-viewer-table");
  const grid = el("table");
  const width = Math.max(0, ...rows.map((r) => r.length));
  rows.forEach((row, index) => {
    const tr = el("tr");
    tr.appendChild(el("th", "ag-viewer-rownum", String(index + 1)));
    for (let c = 0; c < width; c += 1) tr.appendChild(el(index === 0 ? "th" : "td", undefined, row[c] ?? ""));
    grid.appendChild(tr);
  });
  wrap.appendChild(grid);
  return wrap;
}

async function readText(bridge: HandlerBridge, path: string): Promise<{ text: string; binary: boolean; truncated: boolean } | null> {
  const file = (await bridge.request("ext.fs.read", { path, max_bytes: 2 * 1024 * 1024 }).catch(() => null)) as { text?: string; binary?: boolean; truncated?: boolean } | null;
  return file && typeof file.text === "string" ? { text: file.text, binary: !!file.binary, truncated: !!file.truncated } : null;
}

export function openFileViewer(bridge: HandlerBridge, host: HTMLElement, path: string, onClose: () => void): HTMLElement {
  const box = el("div", "ag-viewer");
  box.tabIndex = -1;
  const header = el("div", "ag-viewer-header");
  const title = el("div", "ag-viewer-title");
  title.append(icon(fileIcon(path)), el("span", "ag-viewer-name", fileName(path)), el("span", "ag-viewer-path", shortenHome(path)));
  const open = el("button", "ag-viewer-open", tr("chat.open")) as HTMLButtonElement;
  open.type = "button";
  open.title = tr("chat.open_in_the_default_app");
  open.addEventListener("click", () => void bridge.openPath(path, null, null));
  const close = el("button", "ag-viewer-close", "×") as HTMLButtonElement;
  close.type = "button";
  close.title = tr("chat.close_esc");
  close.addEventListener("click", onClose);
  header.append(title, open, close);
  const body = el("div", "ag-viewer-body", tr("chat.loading"));
  const note = el("div", "ag-viewer-note");
  note.hidden = true;
  box.append(header, body, note);
  host.appendChild(box);
  box.focus();

  const fail = (message: string) => {
    body.replaceChildren(el("div", "ag-viewer-empty", message));
  };
  const ext = extension(path);
  void (async () => {
    if (["png", "jpg", "jpeg", "gif", "webp"].includes(ext)) {
      const image = await bridge.readFileData(path);
      if (!image) return fail(tr("chat.couldnt_read_the_image"));
      const img = el("img", "ag-viewer-image") as HTMLImageElement;
      img.src = `data:${image.media_type};base64,${image.data}`;
      body.replaceChildren(img);
      return;
    }
    if (["xlsx", "xlsm"].includes(ext)) {
      const show = async (index: number) => {
        const sheet = await bridge.readSheet(path, index);
        if ("error" in sheet) return fail(tr("chat.couldnt_read_the_excel_file", { error: sheet.error }));
        const content: HTMLElement[] = [];
        if (sheet.sheets.length > 1) {
          const tabs = el("div", "ag-viewer-tabs");
          sheet.sheets.forEach((name, i) => {
            const tab = el("button", `ag-viewer-tab${name === sheet.sheet ? " selected" : ""}`, name) as HTMLButtonElement;
            tab.type = "button";
            tab.addEventListener("click", () => void show(i));
            tabs.appendChild(tab);
          });
          content.push(tabs);
        }
        content.push(sheet.rows.length ? table(sheet.rows) : el("div", "ag-viewer-empty", tr("chat.this_sheet_is_empty")));
        body.replaceChildren(...content);
        note.hidden = !sheet.truncated;
        note.textContent = tr("chat.only_the_first_200_rows_and");
      };
      await show(0);
      return;
    }
    if (["pdf", "doc", "docx", "ppt", "pptx", "key", "pages", "numbers", "xls", "zip", "dmg", "mov", "mp4", "mp3", "m4a"].includes(ext)) {
      return fail(tr("chat.this_file_cant_be_previewed_click"));
    }
    const file = await readText(bridge, path);
    if (!file) return fail(tr("chat.couldnt_read_the_file"));
    if (file.binary) return fail(tr("chat.this_file_cant_be_previewed_click"));
    note.hidden = !file.truncated;
    note.textContent = tr("chat.only_the_first_2_mb_is");
    if (["md", "markdown", "mdx"].includes(ext)) {
      const md = el("div", "ag-md ag-viewer-md");
      md.appendChild(safeMarkdown(file.text));
      body.replaceChildren(md);
      return;
    }
    if (["csv", "tsv"].includes(ext)) {
      const rows = parseDelimited(file.text, ext === "tsv" ? "\t" : ",");
      body.replaceChildren(table(rows));
      note.hidden = rows.length < MAX_TABLE_ROWS && !file.truncated;
      note.textContent = tr("chat.only_the_first_200_lines_are");
      return;
    }
    body.replaceChildren(el("pre", "ag-viewer-text", file.text));
  })().catch((error: Error) => fail(error.message));
  return box;
}

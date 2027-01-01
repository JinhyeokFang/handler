import { lastPart } from "@handler/shared/talk/home";
import hljs from "highlight.js/lib/common";
import { Marked } from "marked";

const STRONG = /^\*\*(?![\s*])((?:\\.|`[^`\n]+`|[^*`\\\n])+)(?<!\s)\*\*(?!\*)/;

const marked = new Marked({
  gfm: true,
  breaks: false,
  tokenizer: {
    emStrong(src) {
      const match = STRONG.exec(src);
      if (!match) return false;
      return { type: "strong", raw: match[0], text: match[1]!, tokens: this.lexer.inlineTokens(match[1]!) };
    },
  },
  renderer: {
    code({ text, lang }) {
      return `<pre class="hx-code"><code class="hljs">${highlight(text, lang ?? null)}</code></pre>`;
    },
  },
});

export function escapeHtml(text: string): string {
  return text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
}

function highlight(text: string, language: string | null): string {
  if (!language || !hljs.getLanguage(language)) return escapeHtml(text);
  try {
    return hljs.highlight(text, { language, ignoreIllegals: true }).value;
  } catch {
    return escapeHtml(text);
  }
}

export function renderMarkdown(text: string): string {
  return marked.parse(text, { async: false }) as string;
}

const EXTENSION_LANGUAGES: Record<string, string> = {
  ts: "typescript",
  tsx: "typescript",
  mts: "typescript",
  cts: "typescript",
  js: "javascript",
  jsx: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  rs: "rust",
  py: "python",
  rb: "ruby",
  go: "go",
  java: "java",
  kt: "kotlin",
  swift: "swift",
  c: "c",
  h: "c",
  cc: "cpp",
  cpp: "cpp",
  hpp: "cpp",
  cs: "csharp",
  sh: "bash",
  bash: "bash",
  zsh: "bash",
  json: "json",
  toml: "ini",
  ini: "ini",
  yaml: "yaml",
  yml: "yaml",
  xml: "xml",
  html: "xml",
  css: "css",
  scss: "scss",
  sql: "sql",
  md: "markdown",
  diff: "diff",
  php: "php",
  lua: "lua",
  makefile: "makefile",
  dockerfile: "dockerfile",
};

export function languageFor(path: string): string | null {
  const name = lastPart(path).toLowerCase();
  if (name === "makefile") return "makefile";
  if (name === "dockerfile") return "dockerfile";
  const extension = name.includes(".") ? name.split(".").pop()! : "";
  return Object.hasOwn(EXTENSION_LANGUAGES, extension) ? EXTENSION_LANGUAGES[extension]! : null;
}

export function isMarkdownPath(path: string): boolean {
  return /\.(md|markdown|mdx)$/i.test(path);
}

export function highlightLines(text: string, path: string): string[] {
  const html = highlight(text, languageFor(path));
  const lines: string[] = [];
  const open: string[] = [];
  let current = "";
  const tag = /<span class="([^"]*)">|<\/span>|\n/g;
  let last = 0;
  let match: RegExpExecArray | null;
  while ((match = tag.exec(html))) {
    current += html.slice(last, match.index);
    last = match.index + match[0].length;
    if (match[0] === "\n") {
      current += "</span>".repeat(open.length);
      lines.push(current);
      current = open.map((cls) => `<span class="${cls}">`).join("");
    } else if (match[0] === "</span>") {
      open.pop();
      current += match[0];
    } else {
      open.push(match[1]!);
      current += match[0];
    }
  }
  current += html.slice(last);
  lines.push(current + "</span>".repeat(open.length));
  return lines;
}

export function splitPatch(diff: string): { head: string; hunks: string[] }[] {
  const files: { head: string; hunks: string[] }[] = [];
  for (const line of diff.split(/(?<=\n)/)) {
    if (line.startsWith("diff --git ")) files.push({ head: line, hunks: [] });
    else if (files.length > 0) {
      const file = files.at(-1)!;
      if (line.startsWith("@@")) file.hunks.push(line);
      else if (file.hunks.length > 0) file.hunks.push(file.hunks.pop()! + line);
      else file.head += line;
    }
  }
  return files;
}

export interface DiffLine {
  kind: "file" | "hunk" | "add" | "del" | "ctx" | "meta";
  text: string;
  oldLine: number | null;
  newLine: number | null;
  file: string | null;
}

export function parseDiff(diff: string): DiffLine[] {
  const out: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let file: string | null = null;
  let inHunk = false;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("diff --")) inHunk = false;
    if (raw.startsWith("diff --git ")) {
      const match = / b\/(.*)$/.exec(raw);
      file = match ? match[1]! : raw.slice(11);
      out.push({ kind: "file", text: file, oldLine: null, newLine: null, file });
    } else if (raw.startsWith("@@")) {
      const match = /@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
      inHunk = true;
      oldLine = match ? Number(match[1]) : 0;
      newLine = match ? Number(match[2]) : 0;
      out.push({ kind: "hunk", text: raw, oldLine: null, newLine: null, file });
    } else if (!inHunk) {
      if (raw.startsWith("Binary files")) out.push({ kind: "meta", text: raw, oldLine: null, newLine: null, file });
    } else if (raw.startsWith("+")) {
      out.push({ kind: "add", text: raw.slice(1), oldLine: null, newLine: newLine++, file });
    } else if (raw.startsWith("-")) {
      out.push({ kind: "del", text: raw.slice(1), oldLine: oldLine++, newLine: null, file });
    } else if (raw.startsWith(" ")) {
      out.push({ kind: "ctx", text: raw.slice(1), oldLine: oldLine++, newLine: newLine++, file });
    } else if (raw.startsWith("\\")) {
      out.push({ kind: "meta", text: raw, oldLine: null, newLine: null, file });
    }
  }
  return out;
}

export function renderDiffInto(container: HTMLElement, lines: DiffLine[], onLine?: (line: DiffLine, row: HTMLElement) => void): void {
  container.replaceChildren();
  const table = document.createElement("div");
  table.className = "hx-diff";
  for (const line of lines) {
    const row = document.createElement("div");
    row.className = `hx-diff-row hx-diff-${line.kind}`;
    if (line.kind === "file" || line.kind === "hunk" || line.kind === "meta") {
      row.textContent = line.text;
    } else {
      const oldNo = document.createElement("span");
      oldNo.className = "hx-ln";
      oldNo.textContent = line.oldLine === null ? "" : String(line.oldLine);
      const newNo = document.createElement("span");
      newNo.className = "hx-ln";
      newNo.textContent = line.newLine === null ? "" : String(line.newLine);
      const sign = document.createElement("span");
      sign.className = "hx-sign";
      sign.textContent = line.kind === "add" ? "+" : line.kind === "del" ? "-" : " ";
      const text = document.createElement("span");
      text.className = "hx-text";
      text.innerHTML = line.file ? highlightLines(line.text, line.file)[0]! : escapeHtml(line.text);
      row.append(oldNo, newNo, sign, text);
    }
    onLine?.(line, row);
    table.appendChild(row);
  }
  container.appendChild(table);
}

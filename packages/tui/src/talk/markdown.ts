import { marked, type Token, type Tokens } from "marked";
import { lineWidth, tidy, wrap, type Line, type Span } from "../lines.js";
import { addAttrs, BOLD, ITALIC, STRIKE, UNDERLINE } from "../style.js";
import type { Theme } from "../theme.js";
import { cut, textWidth } from "../width.js";

const ENTITIES: Record<string, string> = { "&amp;": "&", "&lt;": "<", "&gt;": ">", "&quot;": '"', "&#39;": "'", "&nbsp;": " " };

function plain(text: string): string {
  return text.replace(/&(?:amp|lt|gt|quot|#39|nbsp);/g, (entity) => ENTITIES[entity]!);
}

function inline(tokens: Token[] | undefined, look: number, theme: Theme): Line {
  return (tokens ?? []).flatMap((token): Span[] => {
    switch (token.type) {
      case "strong":
        return inline(token.tokens, addAttrs(look, BOLD), theme);
      case "em":
        return inline(token.tokens, addAttrs(look, ITALIC), theme);
      case "del":
        return inline(token.tokens, addAttrs(look, STRIKE), theme);
      case "codespan":
        return [{ text: plain(token.text), style: theme.on("peach") }];
      case "br":
        return [{ text: "\n", style: look }];
      case "link": {
        const said = inline(token.tokens, addAttrs(theme.on("blue"), UNDERLINE), theme);
        const shown = said.map(({ text }) => text).join("");
        return shown === token.href || token.href.startsWith("mailto:") ? said : [...said, { text: ` (${token.href})`, style: theme.faint }];
      }
      case "image":
        return [{ text: `▣ ${token.text || String(token.href).split("/").pop()}`, style: theme.faint }];
      case "checkbox":
        return [];
      case "html":
        if (/^<br\s*\/?>$/i.test(token.text.trim())) return [{ text: "\n", style: look }];
        return [{ text: token.text, style: theme.faint }];
      default:
        return token.type === "text" && "tokens" in token && token.tokens ? inline(token.tokens, look, theme) : [{ text: plain(String((token as Tokens.Text).text ?? token.raw)), style: look }];
    }
  });
}

function rowsOf(spans: Line): Line[] {
  const rows: Line[] = [[]];
  for (const { text, style: look } of spans) {
    text.split("\n").forEach((piece, index) => {
      if (index > 0) rows.push([]);
      if (piece) rows.at(-1)!.push({ text: tidy(piece), style: look });
    });
  }
  return rows;
}

function paragraphs(spans: Line, width: number, indent = 0): Line[] {
  return rowsOf(spans).flatMap((row) => wrap(row, width, indent));
}

function table(token: Tokens.Table, width: number, theme: Theme): Line[] {
  const cells = [token.header, ...token.rows].map((row, y) => row.map((cell) => inline(cell.tokens, y === 0 ? theme.strong : theme.text, theme)));
  const count = token.header.length;
  const wanted = Array.from({ length: count }, (_, x) => Math.max(1, ...cells.flatMap((row) => rowsOf(row[x] ?? []).map(lineWidth))));
  const room = width - (count - 1) * 3;
  if (room < count * 6 && wanted.reduce((sum, each) => sum + each, 0) > room) {
    return cells.slice(1).flatMap((row, y) => [
      ...(y > 0 ? [[{ text: "─".repeat(Math.min(width, 12)), style: theme.dim }]] : []),
      ...row.flatMap((cell, x) => paragraphs([...cells[0]![x]!.map(({ text }) => ({ text, style: theme.faint })), { text: "  ", style: 0 }, ...cell], width, 2)),
    ]);
  }
  const widths = [...wanted];
  while (widths.reduce((sum, each) => sum + each, 0) > room) {
    const widest = widths.indexOf(Math.max(...widths));
    if (widths[widest]! <= 3) break;
    widths[widest]! -= 1;
  }
  const out: Line[] = [];
  cells.forEach((row, y) => {
    const wrapped = widths.map((each, x) => paragraphs(row[x] ?? [], each));
    for (let at = 0; at < Math.max(...wrapped.map((each) => each.length)); at += 1) {
      const line: Line = [];
      wrapped.forEach((lines, x) => {
        const piece = lines[at] ?? [];
        line.push(...piece);
        if (x < count - 1) line.push({ text: " ".repeat(Math.max(0, widths[x]! - lineWidth(piece))), style: 0 }, { text: " │ ", style: theme.dim });
      });
      out.push(line);
    }
    if (y === 0) out.push([{ text: widths.map((each) => "─".repeat(each)).join("─┼─"), style: theme.dim }]);
  });
  return out;
}

const KEYWORDS = /\b(?:async|await|break|case|catch|class|const|continue|def|default|do|done|echo|elif|else|esac|export|extends|fi|finally|fn|for|from|func|function|if|impl|import|in|interface|let|match|mut|new|null|None|not|or|and|pub|raise|return|select|SELECT|FROM|WHERE|self|static|struct|switch|then|this|throw|true|True|false|False|try|type|undefined|use|var|void|while|with|yield)\b/;
const CODE = new RegExp(String.raw`("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\x60(?:\\.|[^\x60\\])*\x60)|(\/\/.*$|(?:^|\s)#\s.*$|\/\*.*?\*\/)|(\b\d+(?:\.\d+)?\b)|(${KEYWORDS.source})`, "g");

function paintCode(text: string, language: string, theme: Theme): Line {
  if (/^diff|^patch/.test(language)) return [{ text, style: text.startsWith("+") ? theme.on("green") : text.startsWith("-") ? theme.on("red") : text.startsWith("@@") ? theme.on("teal") : theme.text }];
  if (!language || /^(?:text|txt|plain|console|log)/.test(language)) return [{ text, style: theme.text }];
  const line: Line = [];
  let from = 0;
  for (const match of text.matchAll(CODE)) {
    if (match.index > from) line.push({ text: text.slice(from, match.index), style: theme.text });
    line.push({ text: match[0], style: match[1] ? theme.on("green") : match[2] ? theme.faint : match[3] ? theme.on("peach") : theme.on("mauve") });
    from = match.index + match[0].length;
  }
  if (from < text.length) line.push({ text: text.slice(from), style: theme.text });
  return line;
}

export function codeLines(text: string, language: string, width: number, theme: Theme): Line[] {
  const bar: Span = { text: "▏", style: theme.dim };
  return text.replace(/\n$/, "").split("\n").flatMap((each) => wrap(paintCode(tidy(each), language, theme), width - 1, 0).map((row) => [bar, ...row]));
}

function list(token: Tokens.List, width: number, theme: Theme): Line[] {
  return token.items.flatMap((item, index) => {
    const mark = item.task ? (item.checked ? "☑ " : "☐ ") : token.ordered ? `${Number(token.start || 1) + index}. ` : "• ";
    const inner = blocks(item.tokens, width - textWidth(mark), theme, true);
    return (inner.length > 0 ? inner : [[]]).map((line, y) => [{ text: y === 0 ? mark : " ".repeat(textWidth(mark)), style: theme.faint }, ...line]);
  });
}

function blocks(tokens: Token[], width: number, theme: Theme, tight = false): Line[] {
  const out: Line[] = [];
  let first = true;
  const add = (lines: Line[], gap = !tight) => {
    if (lines.length === 0) return;
    if (gap && !first) out.push([]);
    out.push(...lines);
    first = false;
  };
  for (const token of tokens) {
    switch (token.type) {
      case "space":
      case "def":
      case "checkbox":
        break;
      case "heading": {
        const look = token.depth <= 2 ? theme.on("accent", undefined, BOLD) : theme.strong;
        add(paragraphs(inline(token.tokens, look, theme), width), true);
        break;
      }
      case "paragraph":
        add(paragraphs(inline(token.tokens, theme.text, theme), width));
        break;
      case "text":
        add(paragraphs(inline("tokens" in token && token.tokens ? token.tokens : [token], theme.text, theme), width));
        break;
      case "code":
        add(codeLines(token.text, token.lang ?? "", width, theme));
        break;
      case "list":
        add(list(token as Tokens.List, width, theme));
        break;
      case "blockquote":
        add(blocks(token.tokens ?? [], width - 2, theme).map((line) => [{ text: "┃ ", style: theme.dim }, ...line]));
        break;
      case "table":
        add(table(token as Tokens.Table, width, theme));
        break;
      case "hr":
        add([[{ text: "─".repeat(Math.min(width, 24)), style: theme.dim }]]);
        break;
      default:
        add(paragraphs([{ text: plain(String((token as { text?: string }).text ?? token.raw)), style: theme.text }], width));
    }
  }
  return out;
}

export function markdownLines(text: string, width: number, theme: Theme): Line[] {
  return blocks(marked.lexer(text), width, theme);
}

export function oneLine(text: string, width = 160): string {
  return cut(tidy(text.replace(/\s+/g, " ")).trim(), width);
}

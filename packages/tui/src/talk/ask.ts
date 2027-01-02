import { tr } from "@handler/shared/i18n";
import type { AgentUiRequest } from "@handler/shared";
import { alwaysAllow, reasonText } from "@handler/shared/talk/consent";
import { relativePath, toolDisplayName } from "@handler/shared/talk/names";
import { changedFiles, requestShape } from "@handler/shared/talk/request";
import type { Grid, Rect } from "../grid.js";
import { inside } from "../grid.js";
import type { KeyPress } from "../input.js";
import { drawLine, wrap, wrapText, type Line } from "../lines.js";
import type { Theme } from "../theme.js";
import { cut, textWidth } from "../width.js";
import { Editor } from "./editor.js";
import { changeLines } from "./items.js";
import { codeLines, markdownLines } from "./markdown.js";
import { isWebAddress } from "../urls.js";

type Json = Record<string, any>;

const DENIED =
  "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";

export interface Choice {
  label: string;
  detail?: string;
  checked?: boolean;
  run?(): void;
  type?: { start: string; wants?(text: string): string | null; done(text: string): void };
}

export interface AskSpec {
  title: string;
  body(width: number, theme: Theme): Line[];
  question?: string;
  choices: Choice[];
  start?: number;
  careful?: boolean;
  cancel?(): void;
}

const QUESTION_ROWS = 3;
const READ_ROWS = 4;
const TYPED_ROWS = 4;

interface ChoiceLines {
  index: number;
  lines: Line[];
  hidden: Line[];
}

function clipped(line: Line, width: number): Line {
  const text = line.map((span) => span.text).join("");
  return [{ text: cut(`${text.trimEnd()}${" ".repeat(width)}`, width).replace(/\s*…$/, "…"), style: line.at(-1)?.style ?? 0 }];
}

export class Ask {
  private spec: AskSpec;
  private index = 0;
  private scroll = 0;
  private typing: { editor: Editor; wants?(text: string): string | null; done(text: string): void } | null = null;
  private places: { rect: Rect; index: number }[] = [];
  private bodyRows = 0;
  private bodyTotal = 0;
  private warning: string | null = null;

  constructor(spec: AskSpec) {
    this.spec = spec;
    this.index = spec.start ?? 0;
  }

  show(spec: AskSpec, index = spec.start ?? 0): void {
    this.spec = spec;
    this.index = Math.min(index, spec.choices.length - 1);
    this.typing = null;
    this.scroll = 0;
  }

  get isTyping(): boolean {
    return this.typing !== null;
  }

  private choiceLines(width: number, theme: Theme, tight: 0 | 1 | 2): ChoiceLines[] {
    return this.spec.choices.map((choice, index) => {
      const chosen = index === this.index;
      const look = chosen ? theme.on("accent") : theme.text;
      const box = choice.checked === undefined ? "" : choice.checked ? "☑ " : "☐ ";
      const head = `${chosen ? "▸" : " "}${index + 1} ${box}`;
      if (chosen && this.typing) {
        const { rows, row } = this.typing.editor.rows(width - 3);
        const first = Math.max(0, Math.min(rows.length - TYPED_ROWS, row - TYPED_ROWS + 1));
        return { index, lines: rows.slice(first, first + TYPED_ROWS).map((each, at): Line => [{ text: at === 0 ? `▸${index + 1} ` : "   ", style: look }, { text: each.text, style: theme.text }]), hidden: [] };
      }
      const label = wrap([{ text: head, style: look }, { text: choice.label, style: look }], width, 3);
      const detail = choice.detail ? wrapText(choice.detail, width - 3, theme.faint).map((line): Line => [{ text: "   ", style: 0 }, ...line]) : [];
      if (tight === 0) return { index, lines: [...label, ...detail], hidden: [] };
      const labels = label.length > 2 ? [label[0]!, clipped(label[1]!, width)] : label;
      const details = tight === 2 || detail.length === 0 ? [] : [detail.length > 1 ? clipped(detail[0]!, width) : detail[0]!];
      const whole = labels.length === label.length && details.length === detail.length;
      return { index, lines: [...labels, ...details], hidden: whole ? [] : [...wrap([{ text: `${index + 1} ${choice.label}`, style: theme.strong }], width, 2), ...wrapText(choice.detail ?? "", width - 2, theme.soft).map((line): Line => [{ text: "  ", style: 0 }, ...line])] };
    });
  }

  private plan(width: number, theme: Theme, height: number): { title: Line[]; flow: Line[]; question: Line[]; choices: ChoiceLines[] } {
    const title = wrap([{ text: this.spec.title, style: theme.strong }], width).slice(0, 2);
    const asked = [...(this.spec.question ? wrapText(this.spec.question, width, theme.strong) : []), ...(this.warning ? wrapText(this.warning, width, theme.on("red")) : [])];
    const body = this.spec.body(width, theme);
    const long = asked.length > QUESTION_ROWS;
    const question = long ? [] : asked;
    const read = long ? [...asked, ...body] : body;
    const room = height - 1 - title.length - question.length;
    for (const tight of [0, 1, 2] as const) {
      const choices = this.choiceLines(width, theme, tight);
      const hidden = choices.flatMap((each) => each.hidden);
      const flow = [...read, ...hidden];
      const rows = choices.reduce((sum, { lines }) => sum + lines.length, 0);
      if (rows + Math.min(flow.length, READ_ROWS) <= room) return { title, flow, question, choices };
      if (tight < 2) continue;
      const most = Math.max(1, room - Math.min(flow.length, READ_ROWS));
      let first = 0;
      let last = choices.length - 1;
      const taken = () => choices.slice(first, last + 1).reduce((sum, { lines }) => sum + lines.length, 0) + (first > 0 || last < choices.length - 1 ? 1 : 0);
      while (first < last && taken() > most) {
        if (this.index - first > last - this.index) first += 1;
        else last -= 1;
      }
      return { title, flow, question, choices: choices.slice(first, last + 1) };
    }
    return { title, flow: read, question, choices: [] };
  }

  height(width: number, theme: Theme, most: number): number {
    const { title, flow, question, choices } = this.plan(width - 2, theme, most);
    return Math.min(most, 1 + title.length + flow.length + question.length + choices.reduce((sum, { lines }) => sum + lines.length, 0) + (choices.length < this.spec.choices.length ? 1 : 0));
  }

  draw(grid: Grid, area: Rect, theme: Theme, focused: boolean): void {
    const width = area.width - 2;
    const { title, flow, question, choices } = this.plan(width, theme, area.height);
    grid.fill(area, 0);
    grid.put(area.x, area.y, "━".repeat(area.width), theme.on("peach"));
    const bottom = area.y + area.height;
    const more = this.spec.choices.length - choices.length;
    const rows = choices.reduce((sum, { lines }) => sum + lines.length, 0) + (more > 0 ? 1 : 0);
    let y = area.y + 1;
    for (const line of title) drawLine(grid, area.x + 1, y++, line, width);
    this.bodyRows = Math.max(0, Math.min(flow.length, bottom - y - rows - question.length));
    this.bodyTotal = flow.length;
    this.scroll = Math.max(0, Math.min(this.scroll, flow.length - this.bodyRows));
    flow.slice(this.scroll, this.scroll + this.bodyRows).forEach((line, index) => drawLine(grid, area.x + 1, y + index, line, width));
    if (flow.length > this.bodyRows && this.bodyRows > 0) {
      const left = flow.length - this.scroll - this.bodyRows;
      const text = left > 0 ? ` ▼ ${left} ` : ` ▲ ${this.scroll} `;
      grid.put(area.x + area.width - textWidth(text) - 1, area.y, text, theme.filled);
    }
    y += this.bodyRows;
    for (const line of question) drawLine(grid, area.x + 1, y++, line, width);
    this.places = [];
    for (const { lines, index } of choices) {
      this.places.push({ rect: { x: area.x, y, width: area.width, height: lines.length }, index });
      if (focused && this.typing && index === this.index) {
        const { rows: typed, row, col } = this.typing.editor.rows(width - 3);
        const first = Math.max(0, Math.min(typed.length - TYPED_ROWS, row - TYPED_ROWS + 1));
        grid.cursor = { x: Math.min(area.x + area.width - 1, area.x + 4 + col), y: y + row - first, shape: 6 };
      }
      for (const line of lines) if (y < bottom) drawLine(grid, area.x + 1, y++, line, width);
    }
    if (more > 0 && y < bottom) grid.put(area.x + 1, y, `  ↑↓ ${tr("tui.more_choices", { count: more })}`, theme.faint, width);
  }

  private choose(index: number): void {
    const choice = this.spec.choices[index];
    if (!choice) return;
    this.index = index;
    if (choice.type) {
      const editor = new Editor();
      editor.set(choice.type.start);
      this.typing = { ...choice.type, editor };
      this.warning = null;
    } else choice.run?.();
  }

  scrollBody(lines: number): void {
    this.scroll = Math.max(0, Math.min(this.bodyTotal - this.bodyRows, this.scroll + lines));
  }

  click(x: number, y: number): boolean {
    const hit = this.places.find(({ rect }) => inside(rect, x, y));
    if (hit && !(this.typing && hit.index === this.index)) {
      this.typing = null;
      this.choose(hit.index);
    }
    return !!hit;
  }

  paste(text: string): void {
    this.typing?.editor.insert(text);
  }

  key(press: KeyPress): void {
    const { key, mods, text } = press;
    if (this.typing) {
      const { editor, wants, done } = this.typing;
      this.warning = null;
      if (key === "esc" || (key === "backspace" && editor.text === "")) this.typing = null;
      else if (key === "enter" && !mods.shift && !mods.alt) {
        const text = editor.text.trim();
        this.warning = text ? (wants?.(text) ?? null) : null;
        if (text && this.warning === null) done(text);
      } else if (key === "enter") editor.insert("\n");
      else editor.key(press);
      return;
    }
    const count = this.spec.choices.length;
    if (key === "esc") this.spec.cancel?.();
    else if (key === "down" || key === "tab" || (mods.ctrl && key === "n")) this.index = (this.index + (key === "tab" && mods.shift ? count - 1 : 1)) % count;
    else if (key === "up" || (mods.ctrl && key === "p")) this.index = (this.index + count - 1) % count;
    else if (key === "pagedown") this.scrollBody(Math.max(1, this.bodyRows - 1));
    else if (key === "pageup") this.scrollBody(-Math.max(1, this.bodyRows - 1));
    else if (key === "enter" || (text === " " && this.spec.choices[this.index]?.checked !== undefined)) this.choose(this.index);
    else if (/^[1-9]$/.test(text) && Number(text) <= count) {
      if (this.spec.careful) this.index = Number(text) - 1;
      else this.choose(Number(text) - 1);
    }
  }
}

export interface AskHooks {
  agent?: string;
  cwd: string | null;
  respond(result: unknown): void;
  startPlan(plan: string): void;
  link: Links;
}

export interface Links {
  opens: boolean;
  open(url: string): void;
}

export function linkLabel({ opens }: Links): string {
  return tr(opens ? "chat.open_in_browser" : "chat.copy_url");
}

function values(table: Json, width: number, theme: Theme): Line[] {
  return Object.entries(table).flatMap(([key, value]) => {
    if (value === null || typeof value !== "object" && typeof value !== "string") return wrap([{ text: `${key}  `, style: theme.faint }, { text: String(value), style: theme.text }], width);
    return [...wrapText(key, width, theme.faint), ...codeLines(typeof value === "string" ? value : JSON.stringify(value, null, 2), "", width, theme)];
  });
}

function callBody(request: AgentUiRequest, cwd: string | null): AskSpec["body"] {
  const { tool_name: name, input } = request;
  const shape = requestShape(request);
  const path = String(input.file_path ?? input.notebook_path ?? input.path ?? "");
  const reason = request.decision_reason ? reasonText(request.decision_reason) : null;
  const repeated = [input.description, path, relativePath(path, cwd)];
  return (width, theme) => {
    const out: Line[] = reason ? wrapText(reason, width, theme.on("yellow")) : [];
    const { kind, changes, look, rest } = shape;
    if (kind === "command") {
      if (input.description) out.push(...wrapText(String(input.description), width, theme.soft));
      out.push(...codeLines(String(input.command), "sh", width, theme));
      if (input.cwd) out.push(...wrapText(tr("chat.folder_it_runs_in", { folder: relativePath(String(input.cwd), null) }), width, theme.faint));
    }
    out.push(...changeLines(changes, cwd, width, theme));
    if (kind === "look") out.push(...wrapText(`${toolDisplayName(name)}  ${look.map(({ value, path }) => (path ? relativePath(value, cwd) : value)).join(" · ")}`, width, theme.text));
    out.push(...values(rest, width, theme));
    if (request.description && !repeated.includes(request.description)) out.push(...wrapText(request.description, width, theme.soft));
    if (request.blocked_path && request.blocked_path !== path) out.push(...wrapText(tr("chat.path_that_needs_approval", { path: relativePath(request.blocked_path, cwd) }), width, theme.on("yellow")));
    return out;
  };
}

function questionFor(request: AgentUiRequest, { cwd, agent = "Claude" }: Pick<AskHooks, "cwd" | "agent">): string {
  const file = changedFiles(requestShape(request).changes, cwd) || relativePath(String(request.input.file_path ?? ""), cwd);
  switch (request.tool_name) {
    case "Edit":
    case "MultiEdit":
      return tr("chat.make_this_edit_to", { file });
    case "Write":
      return tr("chat.create", { file });
    case "Read":
      return tr("chat.let_claude_read", { agent, file });
    case "WebFetch":
      return tr("chat.let_claude_read_this_url", { agent });
    default:
      return tr("chat.run_this");
  }
}

function permissionAsk(request: AgentUiRequest, hooks: AskHooks): Ask {
  const allow = (updatedPermissions?: unknown[]) => hooks.respond({ behavior: "allow", updatedInput: request.input, ...(updatedPermissions ? { updatedPermissions } : {}) });
  const deny = (text = "") => hooks.respond({ behavior: "deny", message: text ? `The user doesn't want to proceed with this tool use. The user said: ${text}` : DENIED, interrupt: !text });
  const always = request.no_always ? null : alwaysAllow(request.suggestions as Json[], hooks.cwd);
  const choices: Choice[] = [
    { label: tr("chat.allow"), run: () => allow() },
    ...(always ? [{ label: always.label, run: () => allow(always.updates) }] : []),
    { label: tr("tui.deny"), run: () => deny() },
    { label: tr("tui.deny_and_tell"), type: { start: "", done: (text: string) => deny(text) } },
  ];
  return new Ask({ title: request.title ?? request.display_name ?? toolDisplayName(request.tool_name), body: callBody(request, hooks.cwd), question: questionFor(request, hooks), choices, start: request.default_to_no ? choices.length - 2 : 0, careful: request.default_to_no, cancel: () => deny() });
}

function choiceAsk(request: AgentUiRequest, hooks: AskHooks): Ask {
  const options = request.choices ?? [];
  const answer = ({ id, kind }: (typeof options)[number], message = "") => hooks.respond({ behavior: kind === "deny" || kind === "stop" ? "deny" : "allow", choice: id, ...(message ? { message } : {}) });
  const refusal = options.find(({ kind }) => kind === "deny");
  return new Ask({
    title: request.title ?? toolDisplayName(request.tool_name),
    body: Object.keys(request.input).length > 0 || request.description ? callBody(request, hooks.cwd) : () => [],
    ...(Object.keys(request.input).length > 0 ? { question: questionFor(request, hooks) } : {}),
    choices: [...options.map((option) => ({ label: option.name, run: () => answer(option) })), ...(refusal ? [{ label: tr("tui.deny_and_tell"), type: { start: "", done: (text: string) => answer(refusal, text) } }] : [])],
    cancel: () => (refusal ? answer(refusal) : hooks.respond({ behavior: "deny" })),
  });
}

function questionAsk(request: AgentUiRequest, hooks: AskHooks): Ask {
  const questions = (Array.isArray(request.input.questions) ? request.input.questions : []) as { question: string; header: string; multiSelect: boolean; options: { label: string; description: string; preview?: string }[] }[];
  const picked = questions.map(() => new Set<string>());
  const typed = questions.map(() => "");
  const answer = (at: number) => [...picked[at]!, typed[at]!].filter(Boolean).join(", ");
  const cancel = () => hooks.respond({ behavior: "deny", message: "User declined to answer questions", interrupt: true });
  const submit = () => hooks.respond({ behavior: "allow", updatedInput: { ...request.input, answers: Object.fromEntries(questions.flatMap((each, at) => (answer(at) ? [[each.question, answer(at)]] : []))) } });
  const review = (): AskSpec => ({
    title: tr("chat.review_answers"),
    body: (width, theme) => questions.flatMap((each, at) => [...wrapText(each.question, width, theme.soft), ...wrapText(`  ${answer(at) || tr("chat.no_answer")}`, width, theme.accent, 2)]),
    choices: [{ label: tr("chat.send_answers"), run: submit }, { label: tr("tui.answer_again"), run: () => ask.show(step(0)) }, { label: tr("chat.cancel"), run: cancel }],
    cancel,
  });
  const forward = (at: number) => (questions.length === 1 ? submit() : ask.show(at + 1 < questions.length ? step(at + 1) : review()));
  const step = (at: number): AskSpec => {
    const each = questions[at]!;
    const choices: Choice[] = each.options.map((option, index) => ({
      label: option.label,
      detail: option.description,
      ...(each.multiSelect ? { checked: picked[at]!.has(option.label) } : {}),
      run: () => {
        if (!each.multiSelect) {
          picked[at] = new Set([option.label]);
          typed[at] = "";
          return forward(at);
        }
        if (!picked[at]!.delete(option.label)) picked[at]!.add(option.label);
        ask.show(step(at), index);
      },
    }));
    choices.push({
      label: typed[at] || tr("chat.type_your_own"),
      type: {
        start: typed[at]!,
        done: (text) => {
          typed[at] = text;
          if (!each.multiSelect) picked[at]!.clear();
          forward(at);
        },
      },
    });
    if (each.multiSelect) choices.push({ label: questions.length > 1 ? tr("chat.next") : tr("chat.submit"), run: () => forward(at) });
    return {
      title: `${questions.length > 1 ? `${at + 1}/${questions.length} ` : ""}${each.header}`,
      body: (width, theme) => each.options.flatMap((option) => (option.preview ? [[{ text: option.label, style: theme.faint }], ...markdownLines(option.preview, width, theme)] : [])),
      question: each.question,
      choices,
      cancel,
    };
  };
  const ask = new Ask(questions.length > 0 ? step(0) : { title: request.tool_name, body: () => [], choices: [{ label: tr("chat.cancel"), run: cancel }], cancel });
  return ask;
}

function planAsk(request: AgentUiRequest, hooks: AskHooks): Ask {
  const plan = String(request.input.plan ?? "");
  if (request.choices) {
    const refuses = (kind: string) => kind === "deny" || kind === "stop";
    const answer = (id: string, no: boolean, message = "") => hooks.respond({ behavior: no ? "deny" : "allow", choice: id, ...(message ? { message } : {}) });
    const refusal = request.choices.find(({ kind }) => refuses(kind));
    return new Ask({
      title: tr("chat.start_with_this_plan"),
      body: (width, theme) => markdownLines(plan, width, theme),
      choices: request.choices.map(({ id, name, kind }) => (refuses(kind) ? { label: name, type: { start: "", done: (text: string) => answer(id, true, text) } } : { label: name, run: () => answer(id, false) })),
      cancel: () => (refusal ? answer(refusal.id, true) : hooks.respond({ behavior: "deny" })),
    });
  }
  const start = (mode: string) => hooks.respond({ behavior: "allow", updatedInput: request.input, updatedPermissions: [{ type: "setMode", mode, destination: "session" }] });
  const keep = (text = "") => hooks.respond({ behavior: "deny", message: text ? `The user doesn't want to proceed with this tool use. The user said: ${text}` : "The user wants to keep planning. Wait for the user's feedback.", interrupt: !text });
  return new Ask({
    title: tr("chat.start_with_this_plan"),
    body: (width, theme) => markdownLines(plan, width, theme),
    choices: [
      {
        label: tr("chat.start_clear_the_conversation_and_accept"),
        run: () => {
          hooks.respond({ behavior: "deny", message: "The user approved the plan and chose to clear the context and start fresh with it.", interrupt: true });
          hooks.startPlan(plan);
        },
      },
      { label: tr("chat.start_accept_edits"), run: () => start("acceptEdits") },
      { label: tr("chat.start_ask_before_each_edit"), run: () => start("default") },
      { label: tr("chat.keep_refining_the_plan"), type: { start: "", done: keep } },
    ],
    cancel: () => keep(),
  });
}

function elicitationAsk(request: AgentUiRequest, hooks: AskHooks): Ask {
  const payload = (request.payload ?? {}) as Json;
  const title = String(payload.title ?? payload.displayName ?? payload.serverName ?? request.title ?? tr("chat.mcp_server"));
  const cancel = () => hooks.respond({ action: "cancel" });
  const decline: Choice = { label: tr("chat.decline"), run: () => hooks.respond({ action: "decline" }) };
  const message = (width: number, theme: Theme) => (payload.message ? wrapText(String(payload.message), width, theme.text) : []);
  if (payload.mode === "url") {
    const url = String(payload.url ?? "");
    const visit = isWebAddress(url) ? [{ label: linkLabel(hooks.link), run: () => hooks.link.open(url) }] : [];
    return new Ask({ title, body: (width, theme) => [...message(width, theme), ...wrapText(url, width, theme.on("blue"))], choices: [...visit, { label: tr("chat.done"), run: () => hooks.respond({ action: "accept" }) }, decline], cancel });
  }
  const fields = Object.entries((payload.requestedSchema?.properties ?? {}) as Record<string, Json>);
  const required = new Set<string>(Array.isArray(payload.requestedSchema?.required) ? payload.requestedSchema.required : []);
  const given: Record<string, unknown> = Object.fromEntries(fields.flatMap(([name, field]) => (field.default === undefined ? [] : [[name, field.default]])));
  const step = (at: number): AskSpec => {
    if (at >= fields.length) {
      return { title, body: (width, theme) => [...message(width, theme), ...values(given, width, theme)], choices: [{ label: tr("chat.submit"), run: () => hooks.respond({ action: "accept", content: given }) }, decline], cancel };
    }
    const [name, field] = fields[at]!;
    const put = (value: unknown) => {
      given[name] = value;
      ask.show(step(at + 1));
    };
    const options: unknown[] | null = Array.isArray(field.enum) ? field.enum : Array.isArray(field.oneOf) ? field.oneOf.map((each: Json) => each.const) : field.type === "boolean" ? [true, false] : null;
    const number = field.type === "number" || field.type === "integer";
    return {
      title,
      body: (width, theme) => [...message(width, theme), ...(field.description ? wrapText(String(field.description), width, theme.faint) : [])],
      question: `${field.title ?? name}${required.has(name) ? " *" : ""}`,
      choices: [
        ...(options ? options.map((option) => ({ label: String(option), run: () => put(option) })) : [{ label: tr("chat.type_your_own"), type: { start: String(given[name] ?? ""), wants: (text: string) => (number && !(field.type === "integer" ? Number.isInteger(Number(text)) : Number.isFinite(Number(text))) ? tr("tui.needs_number") : null), done: (text: string) => put(number ? Number(text) : text) } }]),
        ...(required.has(name) ? [] : [{ label: tr("chat.next"), run: () => ask.show(step(at + 1)) }]),
        decline,
      ],
      cancel,
    };
  };
  const ask = new Ask(step(0));
  return ask;
}

function dialogAsk(request: AgentUiRequest, hooks: AskHooks): Ask {
  const payload = (request.payload ?? {}) as Json;
  const cancel = () => hooks.respond({ behavior: "cancelled" });
  if (request.tool_name === "refusal_fallback_prompt") {
    const fallback = String(payload.fallbackModel ?? tr("chat.fallback_model"));
    const line = `${String(payload.originalModel ?? "")} → ${fallback}${payload.apiRefusalCategory ? ` (${String(payload.apiRefusalCategory)})` : ""}`;
    return new Ask({
      title: request.title ?? request.display_name ?? line,
      body: (width, theme) => wrapText(line, width, theme.soft),
      choices: [{ label: tr("chat.switch_to", { fallback }), run: () => hooks.respond({ behavior: "completed", result: "retry_fallback" }) }, { label: tr("chat.stop"), run: cancel }],
      cancel,
    });
  }
  const options: unknown[] = Array.isArray(payload.options) ? payload.options : Array.isArray(payload.choices) ? payload.choices : [];
  const choices: Choice[] = options.map((option) => {
    const { label: given, title, value, id } = (typeof option === "object" && option !== null ? option : { label: String(option) }) as Json;
    const label = String(given ?? title ?? value ?? "");
    return { label, run: () => hooks.respond({ behavior: "completed", result: value ?? id ?? label }) };
  });
  return new Ask({
    title: String(payload.title ?? request.title ?? request.tool_name),
    body: (width, theme) => ["message", "description", "body", "text"].flatMap((key) => (typeof payload[key] === "string" ? wrapText(payload[key] as string, width, theme.text) : [])),
    choices: [...(choices.length > 0 ? choices : [{ label: tr("chat.continue"), run: () => hooks.respond({ behavior: "completed", result: true }) }]), { label: tr("chat.cancel"), run: cancel }],
    cancel,
  });
}

export function askFor(request: AgentUiRequest, hooks: AskHooks): Ask {
  if (request.kind === "elicitation") return elicitationAsk(request, hooks);
  if (request.kind === "dialog") return dialogAsk(request, hooks);
  if (request.tool_name === "AskUserQuestion") return questionAsk(request, hooks);
  if (request.tool_name === "ExitPlanMode") return planAsk(request, hooks);
  return request.choices ? choiceAsk(request, hooks) : permissionAsk(request, hooks);
}

export function trustAsk(cwd: string, answer: (accept: boolean) => void): Ask {
  return new Ask({
    title: tr("chat.do_you_trust_this_folder"),
    body: (width, theme) => [...wrapText(relativePath(cwd, null), width, theme.accent), ...wrapText(tr("chat.claude_code_can_read_edit_and"), width, theme.soft)],
    choices: [{ label: tr("chat.trust_and_start"), run: () => answer(true) }, { label: tr("chat.exit"), run: () => answer(false) }],
    cancel: () => answer(false),
  });
}

export function sdkAsk(why: string, hooks: { install(): Promise<unknown>; terms(): void; changed(): void }): Ask {
  const step = (busy: boolean, problem: string | null): AskSpec => ({
    title: "Agent SDK",
    body: (width, theme) => [...wrapText(why, width, theme.text), ...(problem ? wrapText(problem, width, theme.on("red")) : []), ...(busy ? wrapText(tr("chat.sdk_getting"), width, theme.on("yellow")) : [])],
    choices: [...(busy ? [] : [{ label: tr(problem ? "chat.sdk_again" : "chat.sdk_get"), run: get }]), { label: tr("chat.sdk_terms"), run: hooks.terms }],
  });
  const show = (busy: boolean, problem: string | null) => {
    ask.show(step(busy, problem));
    hooks.changed();
  };
  const get = () => {
    show(true, null);
    hooks.install().then(
      () => show(false, null),
      (error: Error) => show(false, error.message),
    );
  };
  const ask = new Ask(step(false, null));
  return ask;
}

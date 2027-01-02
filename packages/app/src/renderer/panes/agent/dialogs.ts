import type { AgentFeature } from "@handler/shared/agent-features";
import { keySigns } from "@handler/shared/os-text";
import { tr } from "@handler/shared/i18n";
import { innerTarget } from "../../approval-box.js";
import { shortenHome } from "../../kit/call.js";
import type { AgentUiRemote, AgentUiRequest } from "@handler/shared";
import { changedFiles, requestShape } from "@handler/shared/talk/request";
import { alwaysAllow, reasonText } from "./consent.js";
import { icon, spinner } from "./icons.js";
import { qrImage } from "./qr.js";
import { safeMarkdown } from "./sanitize.js";
import { el, relativePath, renderDiff, toolDisplayName } from "./view.js";

type Json = Record<string, any>;

export type PermissionResultLike =
  | { behavior: "allow"; updatedInput?: Json; updatedPermissions?: unknown[] }
  | { behavior: "deny"; message: string; interrupt?: boolean };

export interface Dialog {
  readonly element: HTMLElement;
  readonly closesOutside?: boolean;
  handleKey(event: KeyboardEvent): boolean;
  focus(): void;
}

interface Choice {
  label: string;
  hint?: string;
  run(): void;
}

function choiceList(choices: Choice[], initial: number, numbered: boolean): { element: HTMLElement; handleKey(event: KeyboardEvent): boolean; select(i: number): void; current(): number } {
  const list = el("div", "ag-choices");
  let index = initial;
  const rows = choices.map((choice, i) => {
    const row = el("button", "ag-choice");
    row.type = "button";
    row.append(el("kbd", "ag-key", String(i + 1)), el("span", "ag-choice-label", choice.label));
    if (choice.hint) row.append(el("span", "ag-choice-hint", choice.hint));
    row.addEventListener("mousemove", () => select(i));
    row.addEventListener("click", () => choice.run());
    list.appendChild(row);
    return row;
  });
  const select = (i: number) => {
    index = (i + choices.length) % choices.length;
    rows.forEach((row, j) => row.classList.toggle("selected", j === index));
  };
  select(initial);
  return {
    element: list,
    select,
    current: () => index,
    handleKey(event) {
      if (event.key === "ArrowDown" || (event.ctrlKey && event.key.toLowerCase() === "n")) {
        select(index + 1);
        return true;
      }
      if (event.key === "ArrowUp" || (event.ctrlKey && event.key.toLowerCase() === "p")) {
        select(index - 1);
        return true;
      }
      if (event.key === "Enter") {
        choices[index]?.run();
        return true;
      }
      if (numbered && /^[1-9]$/.test(event.key) && !event.metaKey && !event.ctrlKey) {
        const n = Number(event.key) - 1;
        if (n < choices.length) {
          select(n);
          choices[n]!.run();
        }
        return true;
      }
      return false;
    },
  };
}

function questionFor(request: AgentUiRequest, cwd: string | null, agent = "Claude"): string {
  const input = request.input;
  const file = changedFiles(requestShape(request).changes, cwd) || relativePath(String(input.file_path ?? ""), cwd);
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

function fields(values: Json): HTMLElement[] {
  return Object.entries(values).flatMap(([key, value]) => {
    if (value === null || (typeof value !== "object" && typeof value !== "string")) return [el("div", "ag-tool-desc", `${key}: ${value}`)];
    return [el("div", "ag-tool-desc", key), el("pre", "ag-pre ag-dialog-command", typeof value === "string" ? value : JSON.stringify(value, null, 2))];
  });
}

function permissionPreview(request: AgentUiRequest, cwd: string | null): HTMLElement {
  const box = el("div", "ag-dialog-preview");
  const { tool_name: name } = request;
  const input = request.input as Json;
  const { kind, changes, look, rest } = requestShape(request);
  if (kind === "command") {
    box.appendChild(el("pre", "ag-pre ag-dialog-command", String(input.command)));
    if (input.description) box.appendChild(el("div", "ag-tool-desc", String(input.description)));
    if (input.cwd) box.appendChild(el("div", "ag-tool-desc", tr("chat.folder_it_runs_in", { folder: shortenHome(String(input.cwd)) })));
  }
  const asked = changes.length === 1 && ["Edit", "MultiEdit", "Write"].includes(name);
  for (const { path, hunks } of changes) {
    if (kind === "changes" && !asked) box.appendChild(el("div", "ag-dialog-call", relativePath(path, cwd)));
    box.appendChild(renderDiff(hunks.map((hunk) => ({ oldStart: 1, newStart: 1, ...hunk })), kind === "changes" || name !== "Write"));
  }
  if (kind === "look") box.appendChild(el("div", "ag-dialog-call", `${toolDisplayName(name)}(${look.map(({ value, path }) => (path ? relativePath(value, cwd) : value)).join(" · ")})`));
  box.append(...fields(rest));
  return box;
}

export function permissionDialog(request: AgentUiRequest, cwd: string | null, respond: (result: PermissionResultLike) => void, followup: (text: string) => void = () => {}): Dialog {
  const element = el("div", "ag-dialog ag-permission");
  const content = el("div", "ag-dialog-content");
  element.appendChild(content);
  const title = request.title ?? `${request.display_name ?? toolDisplayName(request.tool_name)}`;
  content.appendChild(el("div", "ag-dialog-title", title));
  const reason = request.decision_reason ? reasonText(request.decision_reason) : null;
  if (reason) content.appendChild(el("div", "ag-dialog-reason", reason));
  content.appendChild(permissionPreview(request, cwd));
  const path = String(request.input.file_path ?? request.input.notebook_path ?? request.input.path ?? "");
  const repeated = [request.input.description, path, shortenHome(path), relativePath(path, cwd)];
  if (request.description && !repeated.includes(request.description)) content.appendChild(el("div", "ag-dialog-desc", request.description));
  if (request.blocked_path && request.blocked_path !== path) content.appendChild(el("div", "ag-dialog-desc", tr("chat.path_that_needs_approval", { path: relativePath(request.blocked_path, cwd) })));
  content.appendChild(el("div", "ag-dialog-question", questionFor(request, cwd)));
  const allow = () => respond({ behavior: "allow", updatedInput: request.input });
  const choices: Choice[] = [{ label: tr("chat.allow"), run: allow }];
  const always = request.no_always ? null : alwaysAllow(request.suggestions as Json[], cwd);
  const allowAlways = () => respond({ behavior: "allow", updatedInput: request.input, updatedPermissions: always?.updates ?? [] });
  if (always) choices.push({ label: always.label, hint: always.acceptsEdits ? "(shift+tab)" : undefined, run: allowAlways });
  const denyMessage = "The user doesn't want to proceed with this tool use. The tool use was rejected (eg. if it was a file edit, the new_string was NOT written to the file). STOP what you are doing and wait for the user to tell you how to proceed.";
  const deny = () => respond({ behavior: "deny", message: denyMessage, interrupt: true });
  choices.push({ label: tr("chat.deny_and_tell_claude_what_to", { agent: "Claude" }), hint: "(Esc)", run: deny });
  const list = choiceList(choices, request.default_to_no ? choices.length - 1 : 0, !request.default_to_no);
  element.appendChild(list.element);
  const note = el("input", "ag-other-input ag-note");
  note.hidden = true;
  element.appendChild(note);
  element.appendChild(el("div", "ag-hint", tr("chat.press_tab_to_add_a_note")));
  const sendWithNote = () => {
    const text = note.value.trim();
    const index = list.current();
    const isNo = index === choices.length - 1;
    if (isNo) respond({ behavior: "deny", message: text ? `The user doesn't want to proceed with this tool use. The user said: ${text}` : denyMessage, interrupt: !text });
    else {
      (index === 0 ? allow : allowAlways)();
      if (text) followup(text);
    }
  };
  note.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      sendWithNote();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      event.stopPropagation();
      note.hidden = true;
      element.focus();
    }
  });
  element.tabIndex = -1;
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        deny();
        return true;
      }
      if (event.key === "Tab" && event.shiftKey && always?.acceptsEdits) {
        allowAlways();
        return true;
      }
      if (event.key === "Tab" && !event.shiftKey) {
        const isNo = list.current() === choices.length - 1;
        note.placeholder = isNo ? tr("chat.tell_claude_what_to_do_instead", { agent: "Claude" }) : tr("chat.anything_to_add_sent_after_this");
        note.hidden = false;
        note.focus();
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export function planChoiceDialog(request: AgentUiRequest, respond: (result: Record<string, unknown>) => void, onKeepPlanning: () => void, agent: string): Dialog {
  const options = request.choices ?? [];
  const element = el("div", "ag-dialog ag-plan");
  element.tabIndex = -1;
  const plan = el("div", "ag-plan-body ag-md");
  plan.appendChild(safeMarkdown(String(request.input.plan ?? "")));
  element.append(el("div", "ag-dialog-title", tr("chat.start_with_this_plan")), el("div", "ag-dialog-desc", tr("chat.claudes_plan", { agent })), plan, el("div", "ag-dialog-question", tr("chat.how_do_you_want_to_proceed")));
  const refusal = options.findIndex(({ kind }) => kind === "deny" || kind === "stop");
  const answer = (index: number) => {
    respond({ behavior: index === refusal ? "deny" : "allow", choice: options[index]!.id });
    if (index === refusal) onKeepPlanning();
  };
  const list = choiceList(options.map(({ name }, index) => ({ label: name, hint: index === refusal ? "(Esc)" : undefined, run: () => answer(index) })), 0, true);
  element.appendChild(list.element);
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key !== "Escape" || refusal < 0) return list.handleKey(event);
      answer(refusal);
      return true;
    },
  };
}

export function choiceDialog(request: AgentUiRequest, cwd: string | null, respond: (result: Record<string, unknown>) => void, followup: (text: string) => void, agent: string): Dialog {
  const options = request.choices ?? [];
  const element = el("div", "ag-dialog ag-permission");
  element.tabIndex = -1;
  const content = el("div", "ag-dialog-content");
  element.appendChild(content);
  content.appendChild(el("div", "ag-dialog-title", request.title ?? toolDisplayName(request.tool_name)));
  const shows = Object.keys(request.input).length > 0;
  if (shows) content.appendChild(permissionPreview(request, cwd));
  if (request.description) content.appendChild(el("div", "ag-dialog-desc", request.description));
  if (shows) content.appendChild(el("div", "ag-dialog-question", questionFor(request, cwd, agent)));
  const refuses = (index: number) => ["deny", "stop"].includes(options[index]!.kind);
  const answer = (index: number, text = "") => {
    respond({ behavior: refuses(index) ? "deny" : "allow", choice: options[index]!.id, ...(text && refuses(index) ? { message: text } : {}) });
    if (text && !refuses(index)) followup(text);
  };
  const refusal = options.findIndex(({ kind }) => kind === "deny");
  const list = choiceList(options.map(({ name }, index) => ({ label: name, hint: index === refusal ? "(Esc)" : undefined, run: () => answer(index) })), 0, true);
  element.appendChild(list.element);
  const note = el("input", "ag-other-input ag-note");
  note.hidden = true;
  note.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (event.key !== "Enter" && event.key !== "Escape" && event.key !== "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Enter") return answer(list.current(), note.value.trim());
    note.hidden = true;
    element.focus();
  });
  if (refusal >= 0) element.append(note, el("div", "ag-hint", tr("chat.press_tab_to_add_a_note")));
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Tab" && !event.shiftKey && refusal >= 0) {
        note.placeholder = refuses(list.current()) ? tr("chat.tell_claude_what_to_do_instead", { agent }) : tr("chat.anything_to_add_sent_after_this");
        note.hidden = false;
        note.focus();
        return true;
      }
      if (event.key !== "Escape") return list.handleKey(event);
      if (refusal >= 0) answer(refusal);
      else respond({ behavior: "deny" });
      return true;
    },
  };
}

interface QuestionOption {
  label: string;
  description: string;
  preview?: string;
}

interface Question {
  question: string;
  header: string;
  options: QuestionOption[];
  multiSelect: boolean;
}

export function questionDialog(request: AgentUiRequest, respond: (result: PermissionResultLike) => void): Dialog {
  const questions: Question[] = Array.isArray(request.input.questions) ? request.input.questions : [];
  const element = el("div", "ag-dialog ag-question");
  element.tabIndex = -1;
  const tabs = el("div", "ag-question-tabs");
  const body = el("div", "ag-question-body");
  element.append(tabs, body);
  const answers = new Map<number, Set<string>>();
  const other = new Map<number, string>();
  const multi = questions.length > 1;
  let current = 0;
  let cursor = 0;
  let otherInput: HTMLInputElement | null = null;

  const answerText = (i: number): string | null => {
    const set = answers.get(i);
    const labels = set ? [...set] : [];
    const typed = other.get(i)?.trim();
    if (typed) labels.push(typed);
    return labels.length ? labels.join(", ") : null;
  };

  const submit = () => {
    const result: Record<string, string> = {};
    questions.forEach((q, i) => {
      const text = answerText(i);
      if (text !== null) result[q.question] = text;
    });
    respond({ behavior: "allow", updatedInput: { ...request.input, answers: result } });
  };

  const advance = () => {
    if (!multi) {
      submit();
      return;
    }
    current += 1;
    cursor = 0;
    render();
  };

  const optionCount = () => (current < questions.length ? questions[current]!.options.length + 1 : 2);

  const toggle = (i: number) => {
    const q = questions[current]!;
    if (i === q.options.length) {
      otherInput?.focus();
      return;
    }
    const label = q.options[i]!.label;
    const set = answers.get(current) ?? new Set<string>();
    if (q.multiSelect) {
      if (set.has(label)) set.delete(label);
      else set.add(label);
      answers.set(current, set);
      render();
    } else {
      answers.set(current, new Set([label]));
      other.delete(current);
      advance();
    }
  };

  function render(): void {
    tabs.replaceChildren();
    if (multi) {
      questions.forEach((q, i) => {
        const tab = el("button", `ag-question-tab${i === current ? " selected" : ""}${answerText(i) ? " answered" : ""}`);
        if (answerText(i)) tab.appendChild(icon("check"));
        tab.appendChild(document.createTextNode(q.header));
        tab.type = "button";
        tab.addEventListener("click", () => {
          current = i;
          cursor = 0;
          render();
        });
        tabs.appendChild(tab);
      });
      const submitTab = el("button", `ag-question-tab${current === questions.length ? " selected" : ""}`, tr("chat.submit"));
      submitTab.type = "button";
      submitTab.addEventListener("click", () => {
        current = questions.length;
        cursor = 0;
        render();
      });
      tabs.appendChild(submitTab);
    }
    body.replaceChildren();
    otherInput = null;
    if (current >= questions.length) {
      body.appendChild(el("div", "ag-dialog-question", tr("chat.review_answers")));
      questions.forEach((q, i) => {
        const row = el("div", "ag-question-review");
        row.append(el("span", "ag-question-review-q", q.question), el("span", "ag-question-review-a", answerText(i) ?? tr("chat.no_answer")));
        body.appendChild(row);
      });
      const list = choiceList(
        [
          { label: tr("chat.send_answers"), run: submit },
          { label: tr("chat.cancel"), run: cancel },
        ],
        cursor,
        true,
      );
      body.appendChild(list.element);
      activeList = list;
      return;
    }
    const q = questions[current]!;
    if (!multi) body.appendChild(el("div", "ag-question-header", q.header));
    body.appendChild(el("div", "ag-dialog-question", q.question));
    const set = answers.get(current) ?? new Set<string>();
    const rows: HTMLElement[] = [];
    q.options.forEach((option, i) => {
      const row = el("button", "ag-choice");
      row.type = "button";
      const mark = el("span", `ag-mark ${q.multiSelect ? "checkbox" : "radio"}${set.has(option.label) ? " checked" : ""}`);
      if (set.has(option.label)) mark.appendChild(icon("check"));
      row.append(el("kbd", "ag-key", String(i + 1)), mark, el("span", "ag-choice-label", option.label));
      if (option.description) row.appendChild(el("span", "ag-choice-desc", option.description));
      row.addEventListener("click", () => {
        cursor = i;
        toggle(i);
      });
      rows.push(row);
      body.appendChild(row);
      if (option.preview && i === cursor) {
        const preview = el("div", "ag-question-preview");
        preview.appendChild(safeMarkdown(option.preview));
        body.appendChild(preview);
      }
    });
    const otherRow = el("div", "ag-choice ag-choice-other");
    const input = el("input", "ag-other-input");
    input.placeholder = tr("chat.type_your_own");
    input.value = other.get(current) ?? "";
    input.addEventListener("input", () => other.set(current, input.value));
    input.addEventListener("keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") {
        event.preventDefault();
        event.stopPropagation();
        if (input.value.trim()) {
          if (!q.multiSelect) answers.delete(current);
          advance();
        }
      } else if (event.key === "Escape" || event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        cursor = q.options.length - 1;
        input.blur();
        element.focus();
        render();
      }
    });
    otherRow.append(el("kbd", "ag-key", String(q.options.length + 1)), input);
    rows.push(otherRow);
    body.appendChild(otherRow);
    if (q.multiSelect && multi) {
      const next = el("button", "ag-question-next", tr("chat.next"));
      next.type = "button";
      next.addEventListener("click", advance);
      body.appendChild(next);
    } else if (q.multiSelect) {
      const done = el("button", "ag-question-next", tr("chat.submit"));
      done.type = "button";
      done.addEventListener("click", submit);
      body.appendChild(done);
    }
    otherInput = input;
    rows.forEach((row, i) => row.classList.toggle("selected", i === cursor));
    activeList = null;
  }

  let activeList: ReturnType<typeof choiceList> | null = null;

  function cancel(): void {
    respond({ behavior: "deny", message: "User declined to answer questions", interrupt: true });
  }

  render();
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.target instanceof HTMLInputElement) return false;
      if (event.key === "Escape") {
        cancel();
        return true;
      }
      if (multi && (event.key === "ArrowRight" || event.key === "ArrowLeft")) {
        current = Math.max(0, Math.min(questions.length, current + (event.key === "ArrowRight" ? 1 : -1)));
        cursor = 0;
        render();
        return true;
      }
      if (activeList) return activeList.handleKey(event);
      const count = optionCount();
      if (event.key === "ArrowDown" || (event.ctrlKey && event.key.toLowerCase() === "n")) {
        cursor = (cursor + 1) % count;
        render();
        if (cursor === count - 1) otherInput?.focus();
        return true;
      }
      if (event.key === "ArrowUp" || (event.ctrlKey && event.key.toLowerCase() === "p")) {
        cursor = (cursor - 1 + count) % count;
        render();
        if (cursor === count - 1) otherInput?.focus();
        return true;
      }
      if (event.key === "Enter" || event.key === " ") {
        toggle(cursor);
        return true;
      }
      if (/^[1-9]$/.test(event.key) && !event.metaKey && !event.ctrlKey) {
        const n = Number(event.key) - 1;
        if (n < count) {
          cursor = n;
          toggle(n);
        }
        return true;
      }
      return false;
    },
  };
}

export function planDialog(request: AgentUiRequest, respond: (result: PermissionResultLike) => void, onKeepPlanning: () => void, onClearAndStart?: (plan: string) => void): Dialog {
  const element = el("div", "ag-dialog ag-plan");
  element.tabIndex = -1;
  element.appendChild(el("div", "ag-dialog-title", tr("chat.start_with_this_plan")));
  element.appendChild(el("div", "ag-dialog-desc", tr("chat.claudes_plan", { agent: "Claude" })));
  let planText = String(request.input.plan ?? "");
  const plan = el("div", "ag-plan-body ag-md");
  plan.appendChild(safeMarkdown(planText));
  const editor = el("textarea", "ag-plan-body ag-plan-editor");
  editor.hidden = true;
  element.append(plan, editor);
  element.appendChild(el("div", "ag-dialog-question", tr("chat.how_do_you_want_to_proceed")));
  const input = () => ({ ...request.input, plan: editor.hidden ? planText : editor.value });
  const setMode = (mode: string) => ({ behavior: "allow" as const, updatedInput: input(), updatedPermissions: [{ type: "setMode", mode, destination: "session" }] });
  const keep = () => {
    respond({ behavior: "deny", message: "The user wants to keep planning. Wait for the user's feedback.", interrupt: true });
    onKeepPlanning();
  };
  const list = choiceList(
    [
      ...(onClearAndStart
        ? [{ label: tr("chat.start_clear_the_conversation_and_accept"), run: () => {
            const plan = editor.hidden ? planText : editor.value;
            respond({ behavior: "deny", message: "The user approved the plan and chose to clear the context and start fresh with it.", interrupt: true });
            onClearAndStart(plan);
          } }]
        : []),
      { label: tr("chat.start_accept_edits"), hint: `(${keySigns("⇧Tab")})`, run: () => respond(setMode("acceptEdits")) },
      { label: tr("chat.start_ask_before_each_edit"), run: () => respond(setMode("default")) },
      { label: tr("chat.keep_refining_the_plan"), hint: "(Esc)", run: keep },
    ],
    0,
    true,
  );
  element.appendChild(list.element);
  element.appendChild(el("div", "ag-hint", tr("chat.g_to_edit_the_plan")));
  const toggleEdit = () => {
    if (editor.hidden) {
      editor.value = planText;
      editor.hidden = false;
      plan.hidden = true;
      editor.focus();
    } else {
      planText = editor.value;
      plan.replaceChildren(safeMarkdown(planText));
      editor.hidden = true;
      plan.hidden = false;
      element.focus();
    }
  };
  editor.addEventListener("keydown", (event) => {
    if ((event.ctrlKey && event.key.toLowerCase() === "g") || event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      toggleEdit();
    }
  });
  return {
    element,
    focus: () => (editor.hidden ? element : editor).focus(),
    handleKey(event) {
      if (innerTarget(event.target) === editor) return false;
      if (event.ctrlKey && event.key.toLowerCase() === "g") {
        toggleEdit();
        return true;
      }
      if (event.key === "Escape") {
        keep();
        return true;
      }
      if (event.key === "Tab" && event.shiftKey) {
        respond(setMode("acceptEdits"));
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export function rewindActionDialog(text: string, canRestoreCode: boolean, choose: (mode: string) => void, back: () => void): Dialog {
  const element = el("div", "ag-dialog ag-rewind");
  element.tabIndex = -1;
  element.appendChild(el("div", "ag-dialog-title", tr("chat.rewind")));
  element.appendChild(el("div", "ag-dialog-call", text.replace(/\s+/g, " ").slice(0, 200)));
  const choices: Choice[] = [];
  if (canRestoreCode) choices.push({ label: tr("chat.restore_code_and_conversation"), run: () => choose("both") });
  choices.push({ label: tr("chat.restore_conversation_only"), run: () => choose("conversation") });
  if (canRestoreCode) choices.push({ label: tr("chat.restore_code_only"), run: () => choose("code") });
  choices.push({ label: tr("chat.cancel"), run: back });
  const list = choiceList(choices, 0, true);
  element.appendChild(list.element);
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        back();
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export function rewindDialog(messages: { uuid: string; text: string }[], choose: (uuid: string, text: string) => void, close: () => void): Dialog {
  const element = el("div", "ag-dialog ag-rewind");
  element.tabIndex = -1;
  element.appendChild(el("div", "ag-dialog-title", tr("chat.rewind")));
  element.appendChild(el("div", "ag-dialog-desc", tr("chat.goes_back_to_just_before_the")));
  const recent = messages.slice(-12);
  const list = choiceList(
    recent.map((m) => ({ label: m.text.replace(/\s+/g, " ").slice(0, 140) || tr("chat.empty_message"), run: () => choose(m.uuid, m.text) })),
    Math.max(0, recent.length - 1),
    false,
  );
  element.appendChild(list.element);
  element.appendChild(el("div", "ag-hint", tr("chat.enter_to_rewind_esc_to_cancel")));
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        close();
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export function trustDialog(cwd: string, answer: (accept: boolean) => void): Dialog {
  const element = el("div", "ag-dialog ag-trust");
  element.tabIndex = -1;
  element.appendChild(el("div", "ag-dialog-title", tr("chat.do_you_trust_this_folder")));
  element.appendChild(el("pre", "ag-pre", cwd));
  element.appendChild(el("div", "ag-dialog-desc", tr("chat.claude_code_can_read_edit_and")));
  const list = choiceList(
    [
      { label: tr("chat.trust_and_start"), run: () => answer(true) },
      { label: tr("chat.exit"), run: () => answer(false) },
    ],
    0,
    true,
  );
  element.appendChild(list.element);
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        answer(false);
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export interface ListRow {
  label: string;
  detail?: string;
  meta?: string;
  value: string;
}

export function listDialog(
  title: string,
  rows: ListRow[],
  options: { current?: string | null; filter?: boolean; hint?: string; onChoose(value: string, event: KeyboardEvent | MouseEvent | null): void; onClose(): void; onKey?(event: KeyboardEvent, value: string | null): boolean },
): Dialog {
  const element = el("div", "ag-dialog ag-picker");
  element.tabIndex = -1;
  element.appendChild(el("div", "ag-dialog-title", title));
  const search = el("input", "ag-other-input");
  search.placeholder = tr("chat.find");
  if (options.filter) element.appendChild(search);
  const list = el("div", "ag-choices");
  element.appendChild(list);
  element.appendChild(el("div", "ag-hint", options.hint ?? tr("chat.to_select_enter_to_confirm_esc")));
  let shown = rows;
  let index = Math.max(0, rows.findIndex((r) => r.value === options.current));
  const render = () => {
    list.replaceChildren();
    shown.slice(0, 200).forEach((row, i) => {
      const item = el("button", `ag-choice${i === index ? " selected" : ""}`);
      item.type = "button";
      if (!options.filter && i < 9) item.appendChild(el("kbd", "ag-key", String(i + 1)));
      item.appendChild(el("span", "ag-choice-label", row.label));
      if (row.meta) item.appendChild(el("span", "ag-choice-hint", row.meta));
      if (row.value === options.current) item.appendChild(icon("check", "ag-current"));
      if (row.detail) item.appendChild(el("span", "ag-choice-desc", row.detail));
      item.addEventListener("mousemove", () => {
        if (index === i) return;
        index = i;
        for (const [at, row] of [...list.children].entries()) row.classList.toggle("selected", at === i);
      });
      item.addEventListener("click", (event) => options.onChoose(row.value, event));
      list.appendChild(item);
    });
    if (!shown.length) list.appendChild(el("div", "ag-hint", tr("chat.no_results")));
    list.querySelector(".selected")?.scrollIntoView({ block: "nearest" });
  };
  search.addEventListener("input", () => {
    const q = search.value.toLowerCase();
    shown = rows.filter((r) => `${r.label} ${r.detail ?? ""} ${r.meta ?? ""}`.toLowerCase().includes(q));
    index = 0;
    render();
  });
  const handleKey = (event: KeyboardEvent): boolean => {
    if (options.onKey?.(event, shown[index]?.value ?? null)) return true;
    if (event.key === "Escape") options.onClose();
    else if (event.key === "ArrowDown" || (event.ctrlKey && event.key.toLowerCase() === "n")) {
      index = Math.min(shown.length - 1, index + 1);
      render();
    } else if (event.key === "ArrowUp" || (event.ctrlKey && event.key.toLowerCase() === "p")) {
      index = Math.max(0, index - 1);
      render();
    } else if (event.key === "Enter") {
      if (shown[index]) options.onChoose(shown[index]!.value, event);
    } else if (!options.filter && /^[1-9]$/.test(event.key) && Number(event.key) <= shown.length) options.onChoose(shown[Number(event.key) - 1]!.value, event);
    else return false;
    return true;
  };
  search.addEventListener("keydown", (event) => {
    if (event.isComposing || event.keyCode === 229) return;
    if (["Escape", "ArrowDown", "ArrowUp", "Enter", "Tab"].includes(event.key) || (event.ctrlKey && ["n", "p", "r"].includes(event.key.toLowerCase()))) {
      if (handleKey(event)) {
        event.preventDefault();
        event.stopPropagation();
      }
    }
  });
  render();
  return {
    element,
    focus: () => (options.filter ? search.focus() : element.focus()),
    handleKey,
  };
}

export function infoDialog(title: string, body: HTMLElement, onClose: () => void): Dialog {
  const element = el("div", "ag-dialog");
  element.tabIndex = -1;
  const close = el("button", "ag-dialog-close", "×");
  close.type = "button";
  close.title = tr("chat.close_esc");
  close.setAttribute("aria-label", tr("chat.close"));
  close.addEventListener("click", onClose);
  element.append(close, el("div", "ag-dialog-title", title), body, el("div", "ag-hint", tr("chat.esc_to_close")));
  return {
    element,
    closesOutside: true,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape" || event.key === "Enter") {
        onClose();
        return true;
      }
      return false;
    },
  };
}

const REMOTE_TITLE: Record<AgentUiRemote["status"], string> = {
  off: tr("chat.turning_on_remote_control"),
  connecting: tr("chat.turning_on_remote_control"),
  on: tr("chat.remote_control_is_on"),
  lost: tr("chat.remote_connection_lost"),
  failed: tr("chat.remote_control_is_off"),
};

export function remoteDialog(remote: AgentUiRemote, actions: { copy(url: string): void; set(on: boolean): void; setAll(on: boolean): void; close(): void }): Dialog {
  const element = el("div", "ag-dialog ag-remote");
  element.tabIndex = -1;
  const title = el("div", "ag-dialog-title", REMOTE_TITLE[remote.status]);
  if (remote.status === "off" || remote.status === "connecting") title.prepend(spinner());
  element.appendChild(title);
  if (remote.reason) element.appendChild(el("div", "ag-dialog-reason", remote.reason));
  const url = remote.status === "on" ? remote.url : null;
  if (url) {
    const row = el("div", "ag-remote-row");
    const qr = qrImage(url);
    if (qr) row.appendChild(qr);
    const text = el("div", "ag-remote-text");
    text.append(
      el("div", undefined, tr("chat.scan_the_qr_code_with_your")),
      el("div", "ag-remote-url", url),
      el("div", "ag-session-meta", tr("chat.other_devices_see_this_as_while", { name: remote.name ?? "" })),
    );
    row.appendChild(text);
    element.appendChild(row);
  }
  const code = remote.status === "on" ? remote.code : null;
  if (code) element.append(el("div", "ag-dialog-desc", tr("chat.enter_this_code_on_the_other_device")), el("div", "ag-remote-url", code));
  const choices: Choice[] = [];
  if (code) choices.push({ label: tr("chat.copy_the_code"), run: () => actions.copy(code) });
  if (url) choices.push({ label: tr("chat.copy_url"), run: () => actions.copy(url) });
  if (remote.status === "lost" || remote.status === "failed") choices.push({ label: remote.status === "lost" ? tr("chat.reconnect") : tr("chat.turn_on_again"), run: () => actions.set(true) });
  choices.push({ label: remote.status === "failed" ? tr("chat.dont_turn_on") : tr("chat.turn_off"), run: () => actions.set(false) });
  if (url) choices.push({ label: tr("chat.turn_on_for_all_open_claude"), run: () => actions.setAll(true) }, { label: tr("chat.turn_off_for_all_open_claude"), run: () => actions.setAll(false) });
  const list = choiceList(choices, 0, true);
  element.append(list.element, el("div", "ag-hint", tr("chat.esc_to_close")));
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        actions.close();
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export function helpBody(agent: string, can: (feature: AgentFeature) => boolean, chooses: { mode: boolean; model: boolean }): HTMLElement {
  const grid = el("div", "ag-help-grid");
  const rows: [string, string][] = [
    ["Enter", can("steer") ? tr("chat.send_if_claude_is_answering_it", { agent }) : tr("chat.send_after_the_answer", { agent })],
    ["⌘Enter", tr("chat.stop_and_send_now")],
    ["⇧⌘Enter", tr("chat.add_to_to_dos")],
    ["⇧Enter · ⌥Enter · \\ Enter · ⌃J", tr("chat.new_line")],
    ["/", tr("chat.commands")],
    ["@", tr("chat.add_a_file")],
    ["!", tr("chat.bash_command")],
    ["Esc", tr("chat.stop_before_an_answer_appears_your")],
    ["Esc Esc", tr(can("rewind") ? "chat.rewind_empty_input_box_clear_input" : "chat.clear_input")],
    ...(chooses.mode ? [["⇧Tab", tr("chat.change_permission_mode")] as [string, string]] : []),
    ...(chooses.model ? [["⌥P", tr("chat.change_model")] as [string, string]] : []),
    ...(can("thinking") ? [["⌥T", tr("chat.turn_thinking_on_or_off")] as [string, string]] : []),
    ["⌃O", tr("chat.expand_tool_output")],
    ["⌃T", tr("chat.show_or_hide_to_dos")],
    ["⌃R", tr("chat.search_sent_messages")],
    ["⌃S", tr("chat.stash_or_restore_your_draft")],
    ["↑ ↓", tr("chat.recall_a_sent_message_edit_a")],
    ...(can("settings") ? ([["Tab", tr("chat.use_the_suggested_message")], ["⌃X ⌃K", tr("chat.stop_all_background_agents")]] as [string, string][]) : []),
    ["⌃C", tr("chat.stop_clear_input_press_twice_to")],
    ["⌃D", tr("chat.quit_empty_input_box")],
    ["⌥⌘↑ · ⌥⌘↓", tr("chat.go_to_the_previous_or_next")],
    ["⌘F", tr("chat.find_in_conversation")],
    ["⌘V", tr(can("images") ? "chat.paste_text_or_an_image" : "chat.paste_text")],
    ["← →", tr("chat.previous_or_next_image_in_the")],
  ];
  for (const [keys, text] of rows) grid.append(el("kbd", "ag-key", keySigns(keys)), el("span", undefined, text));
  return grid;
}

export function elicitationDialog(request: AgentUiRequest, respond: (result: unknown) => void, openExternal: (url: string) => void): Dialog {
  const payload = (request.payload ?? {}) as Json;
  const element = el("div", "ag-dialog ag-permission");
  element.tabIndex = -1;
  const content = el("div", "ag-dialog-content");
  element.appendChild(content);
  content.appendChild(el("div", "ag-dialog-title", String(payload.title ?? payload.displayName ?? payload.serverName ?? request.title ?? tr("chat.mcp_server"))));
  if (payload.message) content.appendChild(el("div", "ag-dialog-desc", String(payload.message)));
  const values: Record<string, unknown> = {};
  const inputs: HTMLElement[] = [];
  if (payload.mode === "url" && payload.url) {
    const open = el("button", "ag-question-next", tr("chat.open_in_browser"));
    open.type = "button";
    open.addEventListener("click", () => openExternal(String(payload.url)));
    content.append(el("pre", "ag-pre ag-dialog-command", String(payload.url)), open);
  } else {
    const schema = (payload.requestedSchema ?? {}) as Json;
    const properties = (schema.properties ?? {}) as Record<string, Json>;
    const required = new Set<string>(Array.isArray(schema.required) ? schema.required : []);
    for (const [name, prop] of Object.entries(properties)) {
      const row = el("div", "ag-form-row");
      row.appendChild(el("label", undefined, `${prop.title ?? name}${required.has(name) ? " *" : ""}`));
      if (prop.description) row.appendChild(el("div", "ag-hint", String(prop.description)));
      let control: HTMLInputElement | HTMLSelectElement;
      const options = Array.isArray(prop.enum) ? prop.enum : Array.isArray(prop.oneOf) ? prop.oneOf.map((o: Json) => o.const) : null;
      if (options) {
        control = el("select", "ag-other-input");
        for (const option of options) {
          const item = el("option", undefined, String(option));
          item.value = String(option);
          control.appendChild(item);
        }
        values[name] = options[0];
        control.addEventListener("change", () => (values[name] = (control as HTMLSelectElement).value));
      } else if (prop.type === "boolean") {
        control = el("input");
        control.type = "checkbox";
        values[name] = !!prop.default;
        control.checked = !!prop.default;
        control.addEventListener("change", () => (values[name] = (control as HTMLInputElement).checked));
      } else {
        control = el("input", "ag-other-input");
        control.type = prop.type === "number" || prop.type === "integer" ? "number" : prop.format === "email" ? "email" : "text";
        if (prop.default !== undefined) {
          control.value = String(prop.default);
          values[name] = prop.default;
        }
        control.addEventListener("input", () => {
          const v = (control as HTMLInputElement).value;
          values[name] = prop.type === "number" || prop.type === "integer" ? Number(v) : v;
        });
      }
      inputs.push(control);
      row.appendChild(control);
      content.appendChild(row);
    }
  }
  const accept = () => respond({ action: "accept", content: payload.mode === "url" ? undefined : values });
  const decline = () => respond({ action: "decline" });
  const cancel = () => respond({ action: "cancel" });
  const list = choiceList(
    [
      { label: payload.mode === "url" ? tr("chat.done") : tr("chat.submit"), run: accept },
      { label: tr("chat.decline"), run: decline },
      { label: tr("chat.cancel"), hint: "(Esc)", run: cancel },
    ],
    0,
    true,
  );
  element.appendChild(list.element);
  return {
    element,
    focus: () => (inputs[0] ?? element).focus(),
    handleKey(event) {
      const typing = innerTarget(event.target);
      if (typing instanceof HTMLInputElement || typing instanceof HTMLSelectElement) {
        if (event.key === "Enter") {
          accept();
          return true;
        }
        if (event.key === "Escape") {
          cancel();
          return true;
        }
        return false;
      }
      if (event.key === "Escape") {
        cancel();
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export function refusalDialog(request: AgentUiRequest, respond: (result: unknown) => void): Dialog {
  const payload = (request.payload ?? {}) as Json;
  const fallback = String(payload.fallbackModel ?? tr("chat.fallback_model"));
  const element = el("div", "ag-dialog ag-permission");
  element.tabIndex = -1;
  const content = el("div", "ag-dialog-content");
  element.appendChild(content);
  const line = `${String(payload.originalModel ?? "")} → ${fallback}${payload.apiRefusalCategory ? ` (${String(payload.apiRefusalCategory)})` : ""}`;
  content.appendChild(el("div", "ag-dialog-title", String(request.title ?? request.display_name ?? line)));
  if (request.title ?? request.display_name) content.appendChild(el("div", "ag-dialog-desc", line));
  const stop = () => respond({ behavior: "cancelled" });
  const list = choiceList(
    [
      { label: tr("chat.switch_to", { fallback }), run: () => respond({ behavior: "completed", result: "retry_fallback" }) },
      { label: tr("chat.stop"), hint: "(Esc)", run: stop },
    ],
    0,
    true,
  );
  element.appendChild(list.element);
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        stop();
        return true;
      }
      return list.handleKey(event);
    },
  };
}

export function userDialog(request: AgentUiRequest, respond: (result: unknown) => void): Dialog {
  const payload = (request.payload ?? {}) as Json;
  const element = el("div", "ag-dialog ag-permission");
  element.tabIndex = -1;
  const content = el("div", "ag-dialog-content");
  element.appendChild(content);
  content.appendChild(el("div", "ag-dialog-title", String(payload.title ?? request.title ?? request.tool_name)));
  for (const key of ["message", "description", "body", "text"]) if (typeof payload[key] === "string") content.appendChild(el("div", "ag-dialog-desc", payload[key]));
  const rawOptions: Json[] = Array.isArray(payload.options) ? payload.options : Array.isArray(payload.choices) ? payload.choices : [];
  const choices: Choice[] = rawOptions.length
    ? rawOptions.map((option) => {
        const label = typeof option === "string" ? option : String(option.label ?? option.title ?? option.value ?? "");
        const value = typeof option === "string" ? option : (option.value ?? option.id ?? label);
        return { label, run: () => respond({ behavior: "completed", result: value }) };
      })
    : [{ label: tr("chat.continue"), run: () => respond({ behavior: "completed", result: true }) }];
  choices.push({ label: tr("chat.cancel"), hint: "(Esc)", run: () => respond({ behavior: "cancelled" }) });
  const list = choiceList(choices, 0, true);
  element.appendChild(list.element);
  return {
    element,
    focus: () => element.focus(),
    handleKey(event) {
      if (event.key === "Escape") {
        respond({ behavior: "cancelled" });
        return true;
      }
      return list.handleKey(event);
    },
  };
}

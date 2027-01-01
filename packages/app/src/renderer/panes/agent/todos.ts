import { tr } from "@handler/shared/i18n";
import { AGENT_UI_METHODS } from "./constants.js";
import { on, patch } from "../../patch.js";
import { icon } from "./icons.js";
import { el } from "./view.js";

export interface TodoItem {
  id: string;
  text: string;
  status: "proposed" | "todo" | "sent" | "done";
  source: "user" | "agent";
  created_at: string;
  sent_at?: string | null;
  done_at?: string | null;
}

export interface TodoList {
  items: TodoItem[];
  auto: boolean;
}

export type TodoOp =
  | { add: string }
  | { remove: string }
  | { edit: { id: string; text: string } }
  | { approve: string }
  | { move: { id: string; to: number } }
  | { done: string }
  | { send_next: true }
  | { send_now: string }
  | { auto: boolean };

interface TodoHost {
  call(method: string, params?: Record<string, unknown>): Promise<unknown>;
  showError(error: unknown): void;
}

const STATUS_LABEL: Record<TodoItem["status"], string> = { proposed: tr("chat.suggested"), todo: tr("chat.to_do"), sent: tr("chat.sent"), done: tr("chat.done") };

export class TodoPanel {
  readonly element = el("div", "ag-todos");
  private list: TodoList = { items: [], auto: false };
  private open = false;
  private folded = false;
  private showDone = false;
  private editing = false;

  constructor(
    private host: TodoHost,
    private inSide = false,
  ) {
    this.element.hidden = true;
  }

  async load(): Promise<void> {
    const result = (await this.host.call(AGENT_UI_METHODS.todos).catch(() => null)) as { list?: TodoList } | null;
    if (result?.list) this.setList(result.list);
  }

  setList(list: TodoList): void {
    this.list = list;
    this.render();
  }

  toggle(): void {
    this.open = !this.open || this.folded;
    this.folded = false;
    this.render();
  }

  add(text: string): void {
    if (!text.trim()) return;
    this.open = true;
    this.folded = false;
    this.op({ add: text.trim() });
  }

  private op(op: TodoOp): void {
    void this.host
      .call(AGENT_UI_METHODS.todo, { op, typed: true })
      .then((result) => {
        const list = (result as { list?: TodoList } | null)?.list;
        if (list) this.setList(list);
      })
      .catch((error) => this.host.showError(error));
  }

  private render(): void {
    if (this.editing) return;
    const live = this.list.items.filter((t) => t.status !== "done");
    const done = this.list.items.filter((t) => t.status === "done");
    this.element.hidden = !this.inSide && !this.open && live.length === 0;
    if (this.element.hidden) {
      this.element.replaceChildren();
      return;
    }

    const head = el("div", "ag-todos-head");
    const fold = el("button", "ag-todos-title") as HTMLButtonElement;
    fold.type = "button";
    fold.append(icon("chevron", this.folded ? "" : "ag-open"), document.createTextNode(`${this.inSide ? tr("chat.my_to_dos") : tr("chat.to_dos")} · ${live.filter((t) => t.status === "todo").length}`));
    const proposed = live.filter((t) => t.status === "proposed").length;
    if (proposed) fold.appendChild(el("span", "ag-todos-badge", tr("chat.suggested_2", { proposed })));
    on(fold, "click", () => {
      this.folded = !this.folded;
      this.render();
    });
    const next = this.button(tr("chat.send_next"), tr("chat.send_the_next_to_do"), () => this.op({ send_next: true }));
    next.disabled = !live.some((t) => t.status === "todo");
    const auto = el("label", "ag-todos-auto");
    const box = el("input") as HTMLInputElement;
    box.type = "checkbox";
    box.checked = this.list.auto;
    on(box, "change", (event) => this.op({ auto: (event.currentTarget as HTMLInputElement).checked }));
    auto.title = tr("chat.sends_the_next_to_do_when");
    auto.append(box, document.createTextNode(tr("chat.auto")));
    const close = this.button("×", tr("chat.hide"), () => {
      this.open = false;
      this.folded = true;
      this.render();
    });
    close.classList.add("ag-todos-close");
    head.append(fold, next, auto, ...(this.inSide ? [] : [close]));
    if (this.folded) {
      patch(this.element, [head]);
      return;
    }

    const rows = el("div", "ag-todos-list");
    for (const item of [...live, ...(this.showDone ? done : [])]) rows.appendChild(this.row(item, live));
    if (done.length) {
      const more = el("button", "ag-todos-more", this.showDone ? tr("chat.hide_completed") : tr("chat.show_completed", { count: done.length })) as HTMLButtonElement;
      more.type = "button";
      on(more, "click", () => {
        this.showDone = !this.showDone;
        this.render();
      });
      rows.appendChild(more);
    }
    const input = el("input", "ag-todos-input") as HTMLInputElement;
    input.placeholder = tr("chat.type_a_to_do_and_press");
    on(input, "keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      const field = event.currentTarget as HTMLInputElement;
      if (event.key === "Enter" && field.value.trim()) {
        event.preventDefault();
        this.op({ add: field.value.trim() });
        field.value = "";
      }
      if (event.key === "Escape") field.blur();
    });
    patch(this.element, [head, rows, input]);
  }

  private row(item: TodoItem, live: TodoItem[]): HTMLElement {
    const row = el("div", `ag-todo ag-todo-${item.status}`);
    row.dataset.id = item.id;
    row.append(el("span", `ag-todo-status ag-todo-status-${item.status}`, STATUS_LABEL[item.status]));
    const text = el("span", "ag-todo-text", item.text);
    text.title = item.source === "agent" ? tr("chat.suggested_by_claude") : tr("chat.added_by_you");
    if (item.status === "todo" || item.status === "proposed") {
      on(text, "dblclick", (event) => this.edit((event.currentTarget as HTMLElement).parentElement!, item));
    }
    row.appendChild(text);
    const actions = el("span", "ag-todo-actions");
    if (item.status === "proposed") actions.appendChild(this.button(tr("chat.accept"), tr("chat.move_to_to_dos"), () => this.op({ approve: item.id })));
    if (item.status === "todo") {
      const index = live.indexOf(item);
      if (index > 0) actions.appendChild(this.button("↑", tr("chat.move_up"), () => this.op({ move: { id: item.id, to: index - 1 } })));
      actions.appendChild(this.iconButton("bolt", tr("chat.stop_and_send_now"), () => this.op({ send_now: item.id })));
    }
    if (item.status !== "done") actions.appendChild(this.iconButton("check", tr("chat.mark_as_done"), () => this.op({ done: item.id })));
    actions.appendChild(this.iconButton("x", tr("chat.delete"), () => this.op({ remove: item.id })));
    row.appendChild(actions);
    return row;
  }

  private edit(row: HTMLElement, item: TodoItem): void {
    const input = el("input", "ag-todos-input") as HTMLInputElement;
    input.value = item.text;
    const finish = (save: boolean) => {
      if (!this.editing) return;
      this.editing = false;
      const next = input.value.trim();
      this.render();
      if (save && next && next !== item.text) this.op({ edit: { id: item.id, text: next } });
    };
    on(input, "keydown", (event) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Enter") finish(true);
      if (event.key === "Escape") finish(false);
    });
    on(input, "blur", () => finish(true));
    row.querySelector(".ag-todo-text")?.replaceWith(input);
    this.editing = true;
    input.focus();
    input.select();
  }

  private button(label: string, title: string, run: () => void): HTMLButtonElement {
    const button = el("button", "ag-todos-button", label) as HTMLButtonElement;
    button.type = "button";
    button.title = title;
    on(button, "click", run);
    return button;
  }

  private iconButton(name: string, title: string, run: () => void): HTMLButtonElement {
    const button = el("button", "ag-todos-icon") as HTMLButtonElement;
    button.type = "button";
    button.title = title;
    button.appendChild(icon(name));
    on(button, "click", run);
    return button;
  }
}

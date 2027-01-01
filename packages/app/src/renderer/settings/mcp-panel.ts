import { tr } from "@handler/shared/i18n";
import { McpDesk, mcpScope, mcpStatus, mcpToolMarks, type McpHooks, type McpServer } from "@handler/shared/mcp";
import { h } from "../layers.js";
import "./mcp-panel.css";
import "./settings.css";
import { badge, button, card, empty, note, pathLine, toggle } from "./ui.js";

export interface McpPanelHooks extends McpHooks {
  copy(text: string): void;
  more?(server: McpServer): (Node | null)[];
}

export class McpPanel {
  readonly desk: McpDesk;
  private readonly fields = new Map<string, HTMLInputElement>();
  private focused: { key: string; from: number | null; to: number | null } | null = null;

  constructor(
    private readonly hooks: McpPanelHooks,
    public expanded: string | null = null,
  ) {
    this.desk = new McpDesk(hooks);
  }

  open(name: string | null): void {
    this.expanded = name;
    this.hooks.changed();
  }

  keepFocus(root: HTMLElement): void {
    const active = document.activeElement;
    const key = active instanceof HTMLElement && root.contains(active) ? active.dataset.mcp : undefined;
    this.focused = key ? { key, from: active instanceof HTMLInputElement ? active.selectionStart : null, to: active instanceof HTMLInputElement ? active.selectionEnd : null } : null;
  }

  restoreFocus(root: HTMLElement): void {
    if (!this.focused) return;
    const { key, from, to } = this.focused;
    const target = [...root.querySelectorAll<HTMLElement>("[data-mcp]")].find((each) => each.dataset.mcp === key);
    target?.focus({ preventScroll: true });
    if (target instanceof HTMLInputElement && from !== null) target.setSelectionRange(from, to);
  }

  nodes(): Node[] {
    const { list, problem, loading } = this.desk;
    return [
      ...(problem ? [note(problem, "bad")] : []),
      ...(list && list.servers.length > 0 ? [card(...list.servers.map((server) => this.row(server)))] : []),
      ...(list && list.servers.length === 0 && !loading ? [empty(tr("mcp.no_servers"))] : []),
      ...(!list && loading ? [note(tr("mcp.loading"))] : []),
      ...(list?.problems ?? []).map((text) => note(text, "warn")),
    ];
  }

  private act(server: McpServer, id: string, label: string, run: () => void, options: { primary?: boolean; danger?: boolean } = {}): HTMLButtonElement {
    const element = button(label, run, { ...options, disabled: this.desk.isBusy(server.name) });
    element.dataset.mcp = `${server.name}\0${id}`;
    return element;
  }

  private row(server: McpServer): HTMLElement {
    const { desk } = this;
    const { name, status } = server;
    const { text, tone } = mcpStatus(server);
    const open = this.expanded === name || server.signing;
    const reason = open ? null : (server.sign_in_error ?? server.error);
    const off = status === "disabled" || !server.usable;
    const main = h(
      "button",
      { type: "button", class: "st-row-main", "aria-expanded": String(open), onclick: () => this.open(this.expanded === name ? null : name) },
      h("span", { class: "st-row-title" }, h("span", { class: "mcp-name" }, name), badge(text, tone), status === "connected" ? h("span", { class: "st-time" }, tr("mcp.tool_count", { count: server.tools.length })) : null),
      h("span", { class: `st-row-sub mono${reason ? " mcp-error" : ""}` }, reason ?? server.target),
    );
    main.dataset.mcp = `${name}\0row`;
    const use = toggle(!off, tr("mcp.use", { name }), (on) => void desk.toggle(name, on), desk.isBusy(name) || !server.usable);
    use.dataset.mcp = `${name}\0use`;
    return h(
      "div",
      { class: "st-item" },
      h(
        "div",
        { class: `st-row${off ? " off" : ""}` },
        main,
        badge(mcpScope(server.scope), server.scope === "plugin" ? "accent" : "plain"),
        h("span", { class: "st-row-actions always" }, status === "needs-auth" && server.sign_in && !server.signing ? this.act(server, "sign-in", tr("mcp.sign_in"), () => this.signIn(name), { primary: true }) : null, use),
      ),
      open ? h("div", { class: "st-item-body mcp-body" }, ...this.body(server)) : null,
    );
  }

  private signIn(name: string): void {
    this.fields.delete(name);
    this.expanded = name;
    void this.desk.signIn(name);
  }

  private body(server: McpServer): (Node | null)[] {
    const { desk } = this;
    const { name, status } = server;
    const live = server.usable && status !== "disabled";
    return [
      server.signing ? this.signing(server) : null,
      server.sign_in_error ? note(server.sign_in_error, "bad") : null,
      server.error ? note(server.error, "bad") : null,
      live && !server.signing
        ? h(
            "div",
            { class: "st-inline mcp-actions" },
            this.act(server, "reconnect", tr("mcp.reconnect"), () => void desk.reconnect(name)),
            server.sign_in && status !== "needs-auth" && !(server.sign_in === "claudeai" && status === "connected") ? this.act(server, "sign-in-again", tr("mcp.sign_in_again"), () => this.signIn(name)) : null,
            server.sign_in && status === "connected" ? this.act(server, "sign-out", tr("mcp.sign_out"), () => void desk.signOut(name), { danger: true }) : null,
          )
        : null,
      status === "connected" ? this.tools(server) : null,
      server.path ? pathLine(server.path, tr("mcp.defined_in")) : null,
      ...(this.hooks.more?.(server) ?? []),
    ];
  }

  private tools(server: McpServer): HTMLElement {
    if (server.tools.length === 0) return note(tr("mcp.no_tools"));
    return h("ul", { class: "mcp-tools", "aria-label": tr("mcp.tools") }, ...server.tools.map((tool) => h("li", {}, h("span", { class: "mcp-tool" }, tool.name), ...mcpToolMarks(tool).map((mark) => badge(mark)), h("code", {}, tool.full_name))));
  }

  private signing(server: McpServer): HTMLElement {
    const { desk } = this;
    const { name } = server;
    const signIn = desk.signIns.get(name);
    const url = signIn?.url ?? null;
    let field = this.fields.get(name);
    if (!field) {
      field = h("input", { class: "st-input mono st-grow", type: "password", spellcheck: "false", autocomplete: "off", "aria-label": tr("mcp.paste_address"), placeholder: "http://localhost:…/callback?…" });
      field.dataset.mcp = `${name}\0address`;
      this.fields.set(name, field);
    }
    const paste = field;
    const send = async () => {
      if (paste.value.trim() && (await desk.finish(name, paste.value))) paste.value = "";
    };
    paste.onkeydown = (event) => {
      if ((event.key !== "Enter" && event.key !== "Escape") || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.key === "Enter") void send();
      else paste.closest<HTMLElement>("[tabindex]")?.focus();
    };
    return h(
      "div",
      { class: "mcp-signing" },
      note(tr("mcp.finish_in_browser")),
      h(
        "div",
        { class: "st-inline mcp-actions" },
        url ? this.act(server, "open", tr("mcp.open_sign_in_again"), () => void desk.openPage(name, url)) : null,
        url ? this.act(server, "copy", tr("mcp.copy_sign_in_address"), () => this.hooks.copy(url)) : null,
        this.act(server, "cancel", tr("mcp.cancel_sign_in"), () => void desk.cancel(name)),
      ),
      server.sign_in === "oauth" ? note(tr("mcp.paste_help")) : null,
      server.sign_in === "oauth" ? h("div", { class: "st-inline" }, paste, this.act(server, "send", tr("mcp.send_address"), () => void send())) : null,
    );
  }

  close(): void {
    this.desk.close();
  }
}

import { tr } from "@handler/shared/i18n";
import { bridge, type BrowserVisit } from "./bridge.js";
import "./browser.css";
import { ICONS, iconElement } from "./icons.js";
import { h } from "./layers.js";

type Webview = HTMLElement & { copy(): void; selectAll(): void; canGoBack(): boolean; goBack(): void; reload(): void };

interface BrowserHooks {
  announce(title: string, body: string): void;
  restoreFocus(): void;
}

let shown: { id: number; webview: Webview } | null = null;

export function focusedBrowser(): Webview | null {
  return shown && document.activeElement === shown.webview ? shown.webview : null;
}

function addressOf(raw: string): string {
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? `${url.origin}${url.pathname}` : url.protocol;
  } catch {
    return raw;
  }
}

function iconButton(icon: string, title: string, onClick: () => void): HTMLButtonElement {
  const button = h("button", { class: "icon-button", title, "aria-label": title, onClick });
  button.append(iconElement(icon));
  return button;
}

function draw(panel: HTMLElement, visit: BrowserVisit): void {
  const webview = document.createElement("webview") as Webview;
  webview.setAttribute("partition", visit.partition);
  webview.setAttribute("allowpopups", "");
  webview.setAttribute("src", visit.url);
  const address = h("div", { class: "browser-address" }, addressOf(visit.url));
  const notice = h("div", { class: "browser-notice" }, tr("browserview.opening"));
  const back = iconButton(ICONS.chevronLeft, tr("browserview.back"), () => webview.goBack());
  back.disabled = true;
  const moved = (event: Event) => {
    const { url, isMainFrame } = event as Event & { url: string; isMainFrame?: boolean };
    if (isMainFrame === false) return;
    address.textContent = addressOf(url);
    back.disabled = !webview.canGoBack();
  };
  webview.addEventListener("did-navigate", moved);
  webview.addEventListener("did-navigate-in-page", moved);
  webview.addEventListener("did-start-loading", () => panel.classList.add("loading"));
  webview.addEventListener("did-stop-loading", () => panel.classList.remove("loading"));
  webview.addEventListener("dom-ready", () => notice.classList.add("off"));
  const failed = (text: string) => {
    notice.textContent = text;
    notice.classList.remove("off");
  };
  webview.addEventListener("did-fail-load", (event) => {
    const { errorCode, isMainFrame } = event as Event & { errorCode: number; isMainFrame: boolean };
    if (isMainFrame && errorCode !== -3) failed(tr("browserview.couldnt_open_the_page_refresh_it"));
  });
  webview.addEventListener("render-process-gone", () => failed(tr("browserview.the_page_stopped_responding_refresh_it")));
  webview.addEventListener("focus", (event) => {
    const from = event.relatedTarget as HTMLElement | null;
    if (from && !panel.contains(from) && !panel.matches(":hover")) from.focus();
  });
  panel.replaceChildren(
    h(
      "header",
      { class: "browser-head" },
      h("div", { class: "browser-title" }, h("strong", {}, visit.reason), h("span", {}, visit.tool)),
      h("button", { class: "browser-chrome", title: tr("browserview.if_it_doesnt_work_here_continue"), onClick: () => bridge.endBrowser(visit.id, "chrome") }, tr("browserview.open_in_chrome")),
      iconButton(ICONS.close, tr("browserview.close"), () => bridge.endBrowser(visit.id, "user")),
    ),
    h(
      "div",
      { class: "browser-bar" },
      back,
      iconButton(ICONS.reload, tr("browserview.refresh"), () => {
        notice.classList.add("off");
        webview.reload();
      }),
      address,
    ),
    h("div", { class: "browser-page" }, webview, notice),
  );
  shown = { id: visit.id, webview };
}

export function initBrowserView(panel: HTMLElement, hooks: BrowserHooks): void {
  const resized = () => requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
  bridge.onBrowserOpen((visit) => {
    draw(panel, visit);
    resized();
    hooks.announce(visit.reason, tr("browserview.opened_a_browser", { tool: visit.tool }));
  });
  bridge.onBrowserClose((id) => {
    if (shown?.id !== id) return;
    const held = panel.contains(document.activeElement);
    shown = null;
    panel.replaceChildren();
    panel.classList.remove("loading");
    resized();
    if (held) hooks.restoreFocus();
  });
}

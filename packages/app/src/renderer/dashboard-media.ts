import { fileUrl } from "@handler/shared/talk/home";
import { locale, tr } from "@handler/shared/i18n";
import { bridge } from "./bridge.js";
import { ago } from "./dashboard-model.js";
import { h } from "./layers.js";
import { on, patch } from "./patch.js";
import { store } from "./store.js";

interface MediaItem {
  path: string;
  name: string;
  kind: "image" | "video";
  size: number;
  at: number;
  folder: string;
  session_id: string | null;
  session: string | null;
  pane_id: string | null;
  tab_id: string | null;
  branch: string | null;
  ticket: string | null;
  caption: string | null;
}

type Kind = "all" | MediaItem["kind"];

const PAGE = 60;
const KINDS: [Kind, string][] = [["all", tr("dashboard.all")], ["image", tr("dashboard.images")], ["video", tr("dashboard.videos")]];

function sizeText(bytes: number): string {
  if (bytes >= 1e9) return `${(bytes / 1e9).toFixed(1)}GB`;
  if (bytes >= 1e6) return `${(bytes / 1e6).toFixed(1)}MB`;
  return `${Math.max(1, Math.round(bytes / 1e3))}KB`;
}

function tabLabel(item: MediaItem): string | null {
  const pane = item.pane_id ? store.snapshot?.panes.find((candidate) => candidate.pane_id === item.pane_id) : undefined;
  return store.snapshot?.tabs.find((tab) => tab.tab_id === (pane?.tab_id ?? item.tab_id))?.label ?? null;
}

export function createMediaPage(open: (path: string, body: HTMLElement) => void, goTo: (paneId: string) => void) {
  const element = h("div", { class: "dash-page" });
  const search = h("input", { class: "dash-search", type: "search", placeholder: tr("dashboard.search_by_name_ticket_session_or"), spellcheck: "false" });
  const count = h("span", { class: "dash-note" });
  const grid = h("div", { class: "dash-media" });
  const more = h("button", { class: "dash-button dash-media-more hidden" }, tr("dashboard.show_more"));
  let kind: Kind = "all";
  let items: MediaItem[] = [];
  let shown = PAGE;
  const kindButtons = KINDS.map(([value, label]) => {
    const button = h("button", { class: `dash-segment${value === kind ? " active" : ""}` }, label);
    button.addEventListener("click", () => {
      kind = value;
      kindButtons.forEach((other) => other.classList.toggle("active", other === button));
      restart();
    });
    return button;
  });
  element.append(h("div", { class: "dash-toolbar" }, search, h("div", { class: "dash-segments" }, ...kindButtons), count), grid, more);
  search.addEventListener("input", () => restart());
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.isComposing) return;
    event.stopPropagation();
    if (search.value) {
      search.value = "";
      restart();
    } else search.blur();
  });
  more.addEventListener("click", () => {
    shown += PAGE;
    draw();
  });

  function restart(): void {
    shown = PAGE;
    draw();
  }

  function matches(): MediaItem[] {
    const words = search.value.toLowerCase().split(/\s+/).filter(Boolean);
    return items.filter((item) => {
      if (kind !== "all" && item.kind !== kind) return false;
      const text = [item.name, item.folder, item.ticket, item.session, item.branch, item.caption, tabLabel(item)].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }

  function preview(item: MediaItem): void {
    const media = item.kind === "image" ? h("img", { src: fileUrl(item.path), alt: item.name }) : h("video", { src: fileUrl(item.path), controls: true });
    const facts: [string, string | null][] = [
      [tr("dashboard.description"), item.caption],
      [tr("dashboard.session"), item.session],
      [tr("dashboard.tab"), tabLabel(item)],
      [tr("dashboard.ticket"), item.ticket],
      [tr("dashboard.branch"), item.branch],
      [tr("dashboard.created"), new Date(item.at).toLocaleString(locale())],
      [tr("dashboard.size"), sizeText(item.size)],
      [tr("dashboard.path"), item.path],
    ];
    const paneId = item.pane_id ?? store.snapshot?.layouts.find((layout) => layout.tab_id === item.tab_id)?.focused_pane_id ?? null;
    const go = paneId ? h("button", { class: "dash-button" }, tr("dashboard.go_to_pane_2")) : null;
    go?.addEventListener("click", () => goTo(paneId!));
    const table = h("table", { class: "dash-table dash-facts" }, ...facts.filter(([, value]) => value).map(([name, value]) => h("tr", {}, h("th", {}, name), h("td", {}, value))));
    open(item.path, h("div", { class: "dash-media-view" }, media, table, go));
  }

  function card(item: MediaItem): HTMLElement {
    const thumb = item.kind === "image" ? h("img", { src: fileUrl(item.path), loading: "lazy", decoding: "async", alt: "" }) : h("video", { src: `${fileUrl(item.path)}#t=0.5`, preload: "metadata", muted: true });
    const button = h(
      "button",
      { class: "dash-media-card", dataset: { key: item.path }, title: item.path },
      h("span", { class: `dash-media-thumb ${item.kind}`, dataset: item.kind === "video" ? { video: tr("dashboard.video") } : {} }, thumb),
      h("span", { class: "dash-media-name" }, item.name),
      h("span", { class: "dash-media-meta" }, [item.ticket, item.session ?? tabLabel(item) ?? item.folder, ago(item.at, Date.now())].filter(Boolean).join(" · ")),
    );
    on(button, "click", () => preview(item));
    return button;
  }

  function draw(): void {
    const found = matches();
    count.textContent = tr("dashboard.item", { count: found.length, size: sizeText(found.reduce((sum, item) => sum + item.size, 0)) });
    patch(grid, found.length > 0 ? found.slice(0, shown).map(card) : [h("p", { class: "dash-empty" }, items.length > 0 ? tr("dashboard.no_results") : tr("dashboard.no_images_or_videos_collected_yet"))]);
    more.classList.toggle("hidden", found.length <= shown);
  }

  async function load(): Promise<void> {
    if (items.length === 0) grid.replaceChildren(h("p", { class: "dash-empty" }, tr("dashboard.loading")));
    try {
      items = ((await bridge.request("ext.media.list")) as unknown as { items: MediaItem[] }).items;
      draw();
    } catch (error) {
      grid.replaceChildren(h("p", { class: "dash-empty" }, tr("dashboard.couldnt_read", { detail: error instanceof Error ? error.message : String(error) })));
    }
  }

  return { element, load };
}

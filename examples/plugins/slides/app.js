import { safeMarkdown } from "handler-plugin://local/app.js";

const MAX_BYTES = 2_000_000;
const NEXT = new Set(["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"]);
const BACK = new Set(["ArrowLeft", "ArrowUp", "PageUp", "Backspace"]);

export function activate(api) {
  const { h, patch, errorText } = api.ui;

  function createDeck({ params, saved, changed }) {
    const element = h("div", { class: "slides", tabindex: "-1" });
    let path = saved?.path ?? params?.path ?? null;
    let page = saved?.page ?? 0;
    let slides = [];
    let problem = "";
    let overview = false;

    const split = (text) => text.replaceAll("\r\n", "\n").split(/\n-{3,}\n/).map((slide) => slide.trim()).filter(Boolean);

    async function load() {
      problem = "";
      try {
        if (path === "sample") slides = split(api.t("sample"));
        else if (path) slides = split((await api.request("ext.fs.read", { path, max_bytes: MAX_BYTES })).text ?? "");
      } catch (error) {
        slides = [];
        problem = errorText(error);
      }
      go(page);
    }

    function go(to) {
      page = Math.max(0, Math.min(slides.length - 1, to));
      changed();
      draw();
    }

    async function choose() {
      const [file] = await api.host.bridge.pickFiles();
      if (file) open(file);
    }

    function open(file) {
      path = file;
      page = 0;
      void load();
      element.focus();
    }

    function slide(at, props = {}) {
      return h("article", { class: "slides-page", ...props }, h("div", { class: "slides-text markdown" }, safeMarkdown(slides[at])));
    }

    function draw() {
      if (slides.length === 0) {
        patch(element, [
          h("div", { class: "slides-start" },
            h("h2", {}, api.t("title")),
            h("p", {}, problem || api.t("how")),
            h("button", { class: "plugin-button", type: "button", onclick: choose }, api.t("choose")),
            h("button", { class: "plugin-button", type: "button", onclick: () => open("sample") }, api.t("see_sample"))),
        ]);
        return;
      }
      if (overview) {
        const pick = (at) => () => {
          overview = false;
          go(at);
        };
        element.replaceChildren(h("div", { class: "slides-grid" }, ...slides.map((_, at) => slide(at, { class: `slides-page${at === page ? " now" : ""}`, onclick: pick(at) }))));
        return;
      }
      element.replaceChildren(
        h("div", { class: "slides-stage", onclick: () => go(page + 1) }, slide(page)),
        h("footer", { class: "slides-foot" },
          h("span", {}, api.t("keys")),
          h("span", {}, `${page + 1} / ${slides.length}`),
          h("i", { class: "slides-progress", style: `width: ${((page + 1) / slides.length) * 100}%` })),
      );
    }

    function handleKey(event) {
      if (slides.length === 0 || event.metaKey || event.ctrlKey || event.altKey) return false;
      if (NEXT.has(event.key)) go(page + 1);
      else if (BACK.has(event.key)) go(page - 1);
      else if (event.key === "Home") go(0);
      else if (event.key === "End") go(slides.length - 1);
      else if (event.key === "r") void load();
      else if (event.key === "o") {
        overview = !overview;
        draw();
      } else return false;
      return true;
    }

    const title = () => (path && path !== "sample" ? path.split(/[\\/]/).at(-1) : api.t("title"));
    draw();
    void load();
    return {
      element,
      focus: () => element.focus(),
      handleKey,
      tab: () => ({ title: title(), badge: slides.length > 0 ? { text: `${page + 1}/${slides.length}`, tone: "plain" } : null, kept: { path, page } }),
      dispose: () => element.remove(),
    };
  }

  api.registerView("deck", createDeck, { tab: { title: api.t("title"), icon: "file", key: "S", detail: api.t("detail") } });
}

import { contrast, paletteOf, parseHex, toHex } from "./color.js";

const GRADES = [[7, "AAA"], [4.5, "AA"], [3, "large"]];
const gradeOf = (ratio) => GRADES.find(([least]) => ratio >= least)?.[1] ?? "low";

export function activate(api) {
  const { h, patch } = api.ui;
  let base = api.storage.get("base") ?? "#3b82f6";
  let redraw = () => undefined;

  function use(color) {
    base = color;
    api.storage.set("base", color);
    redraw();
  }

  function copy(text) {
    api.host.bridge.writeClipboard(text);
    api.ui.toast(api.t("copied"), text.length > 40 ? null : text);
  }

  const random = () => use(toHex({ light: 0.62, chroma: 0.2, hue: Math.random() * 2 * Math.PI }));
  const cssOf = (palette) => `:root {\n${palette.map(({ step, hex }) => `  --color-${step}: ${hex};`).join("\n")}\n}\n`;

  api.registerScreen({
    id: "lab",
    title: api.t("title"),
    icon: '<svg viewBox="0 0 16 16" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.3"><circle cx="6" cy="6.2" r="3.7"/><circle cx="10" cy="6.2" r="3.7"/><circle cx="8" cy="9.8" r="3.7"/></svg>',
    menuBar: true,
    create() {
      const field = h("input", { class: "lab-field", type: "text", spellcheck: "false", "aria-label": api.t("color"), value: base });
      const swatch = h("i", { class: "lab-base" });
      const body = h("div", { class: "lab-body" });
      field.addEventListener("input", () => {
        const color = parseHex(field.value);
        field.classList.toggle("wrong", !color);
        if (color) use(color);
      });

      function card({ step, hex }) {
        const light = contrast(hex, "#ffffff");
        const dark = contrast(hex, "#000000");
        const grade = (ratio, color) => h("span", { style: `color: ${color}` }, `${ratio.toFixed(1)} ${api.t(`grade.${gradeOf(ratio)}`)}`);
        return h(
          "button",
          { class: "lab-step", type: "button", title: api.t("copy_one"), style: `background: ${hex}; color: ${light > dark ? "#ffffff" : "#000000"}`, onclick: () => copy(hex) },
          h("b", {}, String(step)),
          h("code", {}, hex),
          grade(light, "#ffffff"),
          grade(dark, "#000000"),
        );
      }

      function preview(palette, [page, surface, line, text, strong]) {
        const color = (step) => palette.find((entry) => entry.step === step).hex;
        return h(
          "div",
          { class: "lab-preview", style: `background: ${color(page)}; color: ${color(text)}` },
          h("div", { class: "lab-card", style: `background: ${color(surface)}; border-color: ${color(line)}` },
            h("h3", {}, api.t("sample_title")),
            h("p", {}, api.t("sample_text")),
            h("span", { class: "lab-button", style: `background: ${color(strong)}; color: ${contrast(color(strong), "#ffffff") > 4.5 ? "#ffffff" : "#000000"}` }, api.t("sample_button"))),
        );
      }

      function draw() {
        const palette = paletteOf(base);
        if (document.activeElement !== field) field.value = base;
        swatch.style.background = base;
        patch(body, [
          h("div", { class: "lab-steps" }, ...palette.map(card)),
          h("p", { class: "lab-note" }, api.t("note")),
          h("div", { class: "lab-previews" }, preview(palette, [100, 200, 300, 900, 600]), preview(palette, [1000, 900, 800, 200, 500])),
        ]);
      }

      redraw = draw;
      draw();
      const element = h(
        "div",
        { class: "plugin-page" },
        h("header", { class: "plugin-page-head" },
          h("h1", {}, api.t("title")),
          swatch,
          field,
          h("button", { class: "plugin-button", type: "button", onclick: random }, api.t("random")),
          h("button", { class: "plugin-button", type: "button", onclick: () => copy(cssOf(paletteOf(base))) }, api.t("copy_css"))),
        h("div", { class: "plugin-page-body" }, body),
      );
      return {
        element,
        opened: (params) => void (params?.color && use(params.color)),
        handleKey(event) {
          if (event.key !== "r" || event.metaKey || event.ctrlKey || event.target === field) return false;
          random();
          return true;
        },
        dispose: () => (redraw = () => undefined),
      };
    },
  });

  api.registerAction("open", () => api.ui.toggleScreen("lab"), { screen: true });
  api.registerTextMenu({
    id: "color",
    items(text) {
      const color = /^#/.test(text.trim()) ? parseHex(text) : null;
      return color ? [{ label: api.t("open_color", { color }), action: () => api.ui.openScreen("lab", { color }) }] : [];
    },
  });
}

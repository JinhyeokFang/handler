import { COLOR_VARS, type ThemeLayer, type ThemeLook, type ThemePart, type ThemeSprite, type ThemeTerminal } from "@handler/shared/theme-file";
import { HOST_TERMINAL } from "../theme.js";
import { hexOf, over, ratio, readableColor, type Resolve, type Rgb } from "./contrast.js";
import { HEADINGS, NOTE_BOXES, PARTS, PLACES, TITLES } from "./places.js";

const TEXT_SPARE = '-apple-system, BlinkMacSystemFont, "Apple SD Gothic Neo", "Segoe UI", "Malgun Gothic", "Noto Sans KR", "Noto Sans CJK KR", sans-serif';
const MONO_SPARE = 'ui-monospace, "SF Mono", Menlo, "Apple SD Gothic Neo", "Cascadia Mono", Consolas, "DejaVu Sans Mono", "Malgun Gothic", "Noto Sans Mono CJK KR", monospace';
const PX_PER_STEP_SECOND = 8;

export const DARK: Record<string, string> = {
  background: "#1a1918", pane: "#1a1918", panel: "#252321", control: "rgba(255, 244, 224, 0.08)", sidebar: "#141312",
  text: "rgba(255, 251, 243, 0.92)", text_soft: "rgba(255, 249, 238, 0.58)", text_faint: "rgba(255, 249, 238, 0.4)",
  line: "rgba(255, 246, 230, 0.1)", line_soft: "rgba(255, 246, 230, 0.06)", accent: "#ffc23d", on_accent: "#1c1c1e",
  selection: "rgba(255, 244, 224, 0.12)", hover: "rgba(255, 246, 230, 0.05)", row: "rgba(255, 244, 224, 0.08)", row_selected: "#ffc23d",
  red: "#ff6a5c", orange: "#ff9547", yellow: "#ffc23d", green: "#5fce8a", teal: "#5cc8d6", blue: "#7fb2ff", purple: "#a371f7",
  warning: "rgba(255, 249, 238, 0.58)", on_strong: "#ffffff", found: "#6b5417", found_now: "#c98500", on_found: "#000000", knob: "#ffffff", mode_resize: "#ff9547",
};

export const LIGHT: Record<string, string> = {
  ...DARK,
  background: "#faf8f3", pane: "#fffdf8", panel: "#ffffff", control: "rgba(60, 45, 20, 0.07)", sidebar: "#f1ede4",
  text: "#2b2721", text_soft: "#665f54", text_faint: "#8a8274",
  line: "rgba(60, 45, 20, 0.16)", line_soft: "rgba(60, 45, 20, 0.1)", accent: "#8a5a00", on_accent: "#ffffff",
  selection: "rgba(60, 45, 20, 0.11)", hover: "rgba(60, 45, 20, 0.05)", row: "rgba(60, 45, 20, 0.09)", row_selected: "#8a5a00",
  red: "#b3261e", orange: "#a14a00", yellow: "#856000", green: "#1b6e3c", teal: "#0f6b78", blue: "#1f5fb0", purple: "#6f42c1",
  warning: "#8a4b00", found: "#ffe08a", found_now: "#ffb52e", on_found: "#1f1a10", mode_resize: "#a14a00",
};

const LIGHT_TERMINAL = ["#2b2721", "#b3261e", "#2f6b2f", "#856000", "#1f5fb0", "#8b3fa0", "#0f6b78", "#6f6759", "#7d7566", "#c4362c", "#3b7d3b", "#956b00", "#2f6fc4", "#9a4fb0", "#1b7a88", "#4a443a"];
const LIGHT_SYNTAX: Record<string, string> = { text: "#2b2721", keyword: "#a3262a", title: "#6f42c1", value: "#1f5fb0", string: "#0a5a50", builtin: "#9a4a00", comment: "#6b6355", tag: "#1b6e3c", section: "#1f5fb0", bullet: "#856000", added: "#1b6e3c", added_back: "#dff3e2", removed: "#a3262a", removed_back: "#fbe3e0" };

const SYNTAX: Record<string, string> = {
  text: ".hljs, .hljs-subst, .hljs-emphasis, .hljs-strong",
  keyword: ".hljs-doctag, .hljs-keyword, .hljs-meta .hljs-keyword, .hljs-template-tag, .hljs-template-variable, .hljs-type, .hljs-variable.language_",
  title: ".hljs-title, .hljs-title.class_, .hljs-title.class_.inherited__, .hljs-title.function_",
  value: ".hljs-attr, .hljs-attribute, .hljs-literal, .hljs-meta, .hljs-number, .hljs-operator, .hljs-variable, .hljs-selector-attr, .hljs-selector-class, .hljs-selector-id",
  string: ".hljs-regexp, .hljs-string, .hljs-meta .hljs-string",
  builtin: ".hljs-built_in, .hljs-symbol",
  comment: ".hljs-comment, .hljs-code, .hljs-formula",
  tag: ".hljs-name, .hljs-quote, .hljs-selector-tag, .hljs-selector-pseudo",
  section: ".hljs-section",
  bullet: ".hljs-bullet",
  added: ".hljs-addition",
  removed: ".hljs-deletion",
};

const STATUS_ICONS: Record<string, string> = { working: "working", done: "done", waiting: "blocked", limit: "limit", idle: "idle", unknown: "unknown" };

export function colorsOf(look: ThemeLook): Record<string, string> {
  const base = look.base === "light" ? LIGHT : DARK;
  const given = look.colors;
  const made: Record<string, string> = {};
  const mix = (color: string, part: number) => `color-mix(in srgb, ${color} ${part}%, transparent)`;
  if (given.text) Object.assign(made, { text_soft: mix(given.text, 72), text_faint: mix(given.text, 54), line: mix(given.text, 16), line_soft: mix(given.text, 9), control: mix(given.text, 9), selection: mix(given.text, 14), hover: mix(given.text, 6), row: mix(given.text, 11) });
  if (given.background) Object.assign(made, { pane: given.background, sidebar: given.background, panel: `color-mix(in srgb, ${given.background} 90%, ${given.text ?? base.text})` });
  if (given.accent) Object.assign(made, { row_selected: given.accent });
  return { ...base, ...made, ...given };
}

export const URL_OF = (url: string) => `url("${url.replace(/["\\\n]/g, "")}")`;

function important(rows: Record<string, string | null | undefined>): string {
  return Object.entries(rows).flatMap(([name, value]) => (value === null || value === undefined ? [] : [`${name}:${value}!important`])).join(";");
}

function rule(selector: string, rows: Record<string, string | null | undefined>): string {
  const body = important(rows);
  return body ? `${selector}{${body}}\n` : "";
}

const inside = (selector: string) => `html:root :is(${selector})`;

export function wordVars(text: string, soft: string, faint: string): Record<string, string> {
  return { "--hd-text": text, "--hd-text-secondary": soft, "--hd-text-tertiary": faint, "--ag-fg": text, "--ag-muted": soft, "--ag-faint": faint, color: text };
}

function draw(image: string | undefined, part: ThemePart, fill: boolean, behind = false): Record<string, string | undefined> {
  if (!image) return {};
  const slice = part.slice ?? "8";
  return {
    "border-image-source": URL_OF(image),
    "border-image-slice": `${slice}${fill && !/\bfill\b/.test(slice) ? " fill" : ""}`,
    "border-image-width": part.width ?? slice.replace(/\bfill\b/, "").trim().split(/\s+/).map((each) => (each.endsWith("%") ? each : `${each}px`)).join(" "),
    "border-image-outset": part.outset ?? "0",
    "border-image-repeat": part.repeat ?? "stretch",
    "border-color": "transparent",
    ...(behind ? {} : { "background-image": "none", ...(fill ? { "background-color": "transparent" } : {}) }),
    "box-shadow": "none",
    "backdrop-filter": "none",
  };
}

const HUES = ["red", "orange", "green", "teal", "blue", "accent"] as const;
const HUE_LEFT = 0.35;
const HOVER_OVER = 16;

interface Paint {
  words(text: string | undefined, soft: string | undefined, fill: string | undefined, parts?: [number, number]): Record<string, string>;
  hues(text: string, fill: string | undefined): Record<string, string>;
}

function paintOf(colors: Record<string, string>, resolve: Resolve): Paint {
  const base = resolve(colors.background!) ?? BLACK;
  const backOf = (fill: string | undefined): Rgb | null => {
    const read = fill === undefined ? null : resolve(fill);
    return read && read[3] > 0.5 ? over(read, base) : null;
  };
  return {
    words(text, soft, fill, [much, less] = [0.74, 0.58]) {
      if (!text) return {};
      const own = resolve(text);
      const back = backOf(fill);
      const faded = (part: number) => soft ?? (own && back ? readableColor([own[0], own[1], own[2], own[3] * part], back) : `color-mix(in srgb, ${text} ${part * 100}%, transparent)`);
      return wordVars(text, faded(much), faded(less));
    },
    hues(text, fill) {
      const [own, plain] = [resolve(text), resolve(colors.text!)];
      if (!own || !plain) return {};
      const back = backOf(fill);
      const turned = ratio(own, BLACK) > 7 !== ratio(plain, BLACK) > 7;
      const hover = turned ? `color-mix(in srgb, ${text} ${HOVER_OVER}%, transparent)` : colors.hover!;
      const shown = (name: string) => {
        const hue = resolve(colors[name]!);
        if (!turned || !hue) return colors[name]!;
        const mixed = over([hue[0], hue[1], hue[2], HUE_LEFT], own);
        return back ? readableColor(mixed, back) : hexOf(mixed);
      };
      return Object.fromEntries([["--hd-hover", hover], ["--ag-hover", hover], ...HUES.flatMap((name) => [[`--hd-${name}`, shown(name)], [`--ag-${name}`, shown(name)]])]);
    },
  };
}

const ARROW = (color: string) => `url("data:image/svg+xml,${encodeURIComponent(`<svg xmlns='http://www.w3.org/2000/svg' width='10' height='6' fill='none' stroke='${color}' stroke-width='1.5' stroke-linecap='round' stroke-linejoin='round'><path d='M1 1l4 4 4-4'/></svg>`)}")`;
const MIDDLE = "10000% 10000%";
const SELECTS = "html:root select.st-select.st-select.st-select";

function selectRows(part: ThemePart, image: string | undefined, color: string): Record<string, string> {
  const arrow = { "background-image": ARROW(color), "background-position": "right 12px center", "background-size": "10px 6px", "background-repeat": "no-repeat" };
  if (!image) return arrow;
  return {
    "background-image": `${arrow["background-image"]},${URL_OF(image)}`,
    "background-position": `${arrow["background-position"]},center`,
    "background-size": `${arrow["background-size"]},${MIDDLE}`,
    "background-repeat": "no-repeat",
    "border-image-slice": (part.slice ?? "8").replace(/\bfill\b/, "").trim(),
  };
}

function partRules(name: string, part: ThemePart, pixelated: boolean, behind: boolean, paint: Paint, arrow: string): string {
  const place = PARTS[name];
  if (!place) return "";
  const fill = name !== "terminal";
  const hued = ["button_main", "button_danger", "send", "badge", "key"].includes(name) ? () => ({}) : paint.hues;
  const back = (color: string | undefined) => (color ? { background: color } : {});
  return [
    rule(inside(place.at), {
      ...back(part.fill),
      ...draw(part.image, part, fill, behind),
      ...(part.image && part.fill ? { "background-color": "transparent" } : {}),
      ...paint.words(part.text, part.text_soft, part.fill),
      ...(part.text ? hued(part.text, part.fill) : {}),
      ...(part.border ? { "border-width": part.border, "border-style": "solid" } : {}),
      ...(part.line && !part.image ? { "border-color": part.line } : {}),
      "border-radius": part.round,
      ...(part.shadow ? { "box-shadow": part.shadow } : {}),
      height: part.height,
      padding: part.padding,
      margin: part.margin,
      "font-family": part.font,
      "font-size": part.size,
      "font-weight": part.weight,
      ...(pixelated && (part.image || part.on || part.hover) ? { "image-rendering": "pixelated" } : {}),
    }),
    rule(`${inside(place.hover ?? place.at)}:hover:not(:disabled)`, { ...back(part.hover_fill ?? (part.fill && !part.image ? `color-mix(in srgb, ${part.text ?? "var(--hd-text)"} 10%, ${part.fill})` : undefined)), ...draw(part.hover, part, fill) }),
    name === "input" && (part.fill || part.image || part.hover || part.hover_fill)
      ? rule(SELECTS, selectRows(part, part.image, part.text ?? arrow)) + rule(`${SELECTS}:hover:not(:disabled)`, selectRows(part, part.hover ?? part.image, part.text ?? arrow))
      : "",
    name === "terminal" && part.border ? rule(inside(place.at), { "box-sizing": "content-box" }) : "",
    name === "chat_note" ? rule(inside(NOTE_BOXES), { "align-self": "flex-start", width: "fit-content" }) + rule(inside(".ag-day"), { "margin-inline": "auto" }) + rule(inside(".ag-activity"), { margin: "0 auto 8px max(20px, calc(50% - 488px))" }) : "",
    place.on ? rule(`${inside(place.on)}`, { ...back(part.on_fill), ...draw(part.on, part, fill), ...(part.on_text ? { ...paint.words(part.on_text, undefined, part.on_fill, [0.82, 0.82]), ...hued(part.on_text, part.on_fill) } : {}), ...(part.on_text && name === "row" ? { "--hd-accent": part.on_text } : {}) }) + rule(`${inside(place.on)}:hover`, { ...back(part.on_fill), ...draw(part.on, part, fill) }) : "",
  ].join("");
}

function spriteRows(sprite: ThemeSprite): Record<string, string> {
  const size = `${sprite.frames * 100}% 100%`;
  const moving = sprite.frames > 1 ? `theme-frames ${sprite.seconds}s steps(${sprite.frames}, jump-none) infinite` : "none";
  const picture = URL_OF(sprite.image);
  return {
    ...(sprite.tint ? { background: "currentColor", "mask-image": picture, "mask-size": size, "mask-repeat": "no-repeat", "mask-position": "0 0" } : { background: `${picture} 0 0 / ${size} no-repeat` }),
    animation: moving,
    ...(sprite.size ? { width: sprite.size, height: sprite.size } : {}),
  };
}

function spriteText(sprite: ThemeSprite, pixelated: boolean): string {
  return important({ ...spriteRows(sprite), ...(pixelated ? { "image-rendering": "pixelated" } : {}) });
}

export function spriteStyle(sprite: ThemeSprite, pixelated: boolean): string {
  return spriteText(sprite, pixelated).replaceAll("!important", "");
}

function iconRules(names: string[], sprite: ThemeSprite, pixelated: boolean): string {
  const at = names.map((name) => `html:root svg[data-icon="${CSS.escape(name)}"]`);
  return `${at.join(",")}{${spriteText(sprite, pixelated)}}\n${at.map((each) => `${each} > *`).join(",")}{display:none!important}\n`;
}

function layerPicture(layer: ThemeLayer): { image: string; position: string; size: string; repeat: string } {
  return {
    image: layer.image ? URL_OF(layer.image) : `linear-gradient(${layer.color},${layer.color})`,
    position: layer.position ?? "0 0",
    size: layer.size ?? "auto",
    repeat: layer.repeat ?? (layer.size === "cover" || layer.size === "contain" ? "no-repeat" : "repeat"),
  };
}

function layerBackground(layer: ThemeLayer): string {
  const { image, position, size, repeat } = layerPicture(layer);
  return `${image} ${position} / ${size} ${repeat}`;
}

const EDGES: Record<string, string> = { left: "0%", top: "0%", center: "50%", right: "100%", bottom: "100%", 0: "0px" };

function twoPlaces(position: string | null): string[] {
  const words = (position ?? "0 0").split(/\s+/);
  if (words.length === 1) words.push("center");
  if (/^(top|bottom)$/.test(words[0]!) || /^(left|right)$/.test(words[1]!)) words.reverse();
  return words.map((word) => EDGES[word] ?? word);
}

const MOVES: Record<string, [number, number]> = { left: [-1, 0], right: [1, 0], up: [0, -1], down: [0, 1] };

export function moveOf(layer: ThemeLayer): { x: number; y: number; seconds: number; steps: number } | null {
  if (!layer.move) return null;
  const [x, y] = MOVES[layer.move]!;
  const tile = layer.tile ?? 256;
  const seconds = layer.seconds ?? 30;
  return { x: x * tile, y: y * tile, seconds, steps: Math.round(layer.steps ?? seconds * PX_PER_STEP_SECOND) };
}

function placeRules(name: string, layers: ThemeLayer[], pixelated: boolean): string {
  const at = PLACES[name];
  if (!at || layers.length === 0) return "";
  const moving = layers.map(moveOf).find(Boolean);
  const order = [...layers].reverse();
  const pictures = order.map(layerPicture);
  const rows: Record<string, string> = {
    "background-image": pictures.map(({ image }) => image).join(","),
    "background-position": pictures.map(({ position }) => position).join(","),
    "background-size": pictures.map(({ size }) => size).join(","),
    "background-repeat": pictures.map(({ repeat }) => repeat).join(","),
  };
  if (pixelated) rows["image-rendering"] = "pixelated";
  let frames = "";
  if (moving) {
    frames = `@keyframes theme-place-${name}{to{background-position:${order.map((layer) => {
      const move = moveOf(layer);
      const [x = "0px", y = "0px"] = twoPlaces(layer.position);
      return move ? `${move.x === 0 ? x : `calc(${x} + ${move.x}px)`} ${move.y === 0 ? y : `calc(${y} + ${move.y}px)`}` : `${x} ${y}`;
    }).join(",")}}}\n`;
    rows.animation = `theme-place-${name} ${moving.seconds}s steps(${moving.steps}) infinite`;
  }
  return `${frames}${rule(inside(at), rows)}`;
}

export function sceneStyle(layer: ThemeLayer, pixelated: boolean): { style: string; frames: string; name: string } {
  const move = moveOf(layer);
  const name = move ? `theme-scene-${Math.round(move.x)}-${Math.round(move.y)}` : "";
  const box = move ? `left:${Math.min(0, -move.x)}px;top:${Math.min(0, -move.y)}px;width:calc(100% + ${Math.abs(move.x)}px);height:calc(100% + ${Math.abs(move.y)}px);animation:${name} ${move.seconds}s steps(${move.steps}) infinite;` : "left:0;top:0;width:100%;height:100%;";
  return { name, style: `position:absolute;${box}background:${layerBackground(layer)};opacity:${layer.opacity ?? 1};${pixelated ? "image-rendering:pixelated;" : ""}`, frames: move ? `@keyframes ${name}{to{transform:translate3d(${move.x}px,${move.y}px,0)}}\n` : "" };
}

const BEHIND = "#app, #main, #tabs, #pane-wrap, #panes, #panes .pane, .pane-title, .pane-agent, .ag-footer, #dash-view, #set-view";

const APPEAR: Record<string, string> = {
  fade: "@keyframes theme-appear{from{opacity:0}}\n",
  pop: "@keyframes theme-appear{0%{opacity:0;scale:.9}60%{opacity:1;scale:1.03}100%{scale:1}}\n",
  slide: "@keyframes theme-appear{from{opacity:0;translate:0 12px}}\n",
};

const BLACK: Rgb = [0, 0, 0, 1];
const WHITE: Rgb = [255, 255, 255, 1];

export function compileLook(look: ThemeLook, resolve: Resolve): string {
  const colors = colorsOf(look);
  const pixelated = look.pixelated === true;
  const paint = paintOf(colors, resolve);
  const vars: Record<string, string> = {};
  for (const [name, variable] of Object.entries(COLOR_VARS)) if (name in look.colors || colors[name] !== DARK[name]) vars[variable] = colors[name]!;
  if (look.base === "light" || look.colors.background || look.colors.pane) vars["--hd-log-text"] = colors.text!;
  if (look.base === "light") Object.assign(vars, { "--hd-shadow": "0 12px 40px rgba(60, 45, 20, 0.2), 0 0 0 0.5px rgba(60, 45, 20, 0.2)", "--hd-scroll-thumb-terminal": "rgba(60, 45, 20, 0.28)", "--hd-dim-color": "250, 248, 243" });
  const { fonts, shape, motion } = look;
  if (fonts.text) for (const name of ["--hd-font", "--hd-font-system", "--hd-font-system-wide"]) vars[name] = `${fonts.text}, ${TEXT_SPARE}`;
  if (fonts.mono) for (const name of ["--hd-font-mono", "--hd-font-mono-chat"]) vars[name] = `${fonts.mono}, ${MONO_SPARE}`;
  if (fonts.size) vars["--hd-text-scale"] = String(fonts.size);
  if (shape.round !== undefined) Object.assign(vars, { "--hd-round": String(shape.round), ...(shape.round === 0 ? { "--hd-round-circle": "0" } : {}) });
  if (shape.space !== undefined) vars["--hd-space-scale"] = String(shape.space);
  if (shape.height !== undefined) vars["--hd-height-scale"] = String(shape.height);
  if (shape.line !== undefined) Object.assign(vars, { "--hd-line-hair": `${shape.line}px`, "--hd-line-thin": `${shape.line}px`, "--hd-line-medium": `${Math.max(1, shape.line)}px`, "--hd-line-thick": `${Math.max(2, shape.line)}px` });
  if (shape.shadow === "none") for (const name of ["--hd-shadow", "--hd-shadow-low", "--hd-shadow-raised", "--hd-shadow-knob"]) vars[name] = "0 0 0 0 transparent";
  else if (shape.shadow) vars["--hd-shadow"] = shape.shadow;
  if (motion.speed !== undefined) Object.assign(vars, { "--hd-motion": motion.speed === 0 ? "0" : String(1 / motion.speed), "--hd-time-spin": motion.speed === 0 ? "0s" : `${1.2 / motion.speed}s` });
  if (motion.spin_steps) vars["--hd-spin-steps"] = `steps(${motion.spin_steps})`;
  if (look.title_bar.height) vars["--titlebar-h"] = `${look.title_bar.height}px`;
  const ansi = look.terminal.colors ?? (look.base === "light" ? LIGHT_TERMINAL : undefined);
  ansi?.forEach((color, at) => (vars[`--hd-ansi-${at}`] = color));
  for (const [name, cursor] of Object.entries(look.cursors)) vars[`--hd-cursor-${name}`] = `${URL_OF(cursor.image)} ${cursor.x} ${cursor.y}, ${name}`;
  if (look.scrollbar.thumb) Object.assign(vars, { "--hd-scroll-thumb": look.scrollbar.thumb, "--hd-scroll-thumb-terminal": look.scrollbar.thumb });
  if (look.scrollbar.track) vars["--hd-scroll-track"] = look.scrollbar.track;
  Object.assign(vars, look.tokens);

  const faces = fonts.faces.map((face) => `@font-face{font-family:"${face.family.replace(/["']/g, "")}";src:${URL_OF(face.url)};font-weight:${face.weight};font-style:${face.style};font-display:block}\n`).join("");
  const syntax = { ...(look.base === "light" ? LIGHT_SYNTAX : {}), ...look.syntax };
  const out = [
    faces,
    "@keyframes theme-frames{from{background-position-x:0%;mask-position:0% 0}to{background-position-x:100%;mask-position:100% 0}}\n",
    rule("html:root", { ...vars, "color-scheme": look.base === "light" ? "light" : undefined }),
    look.backgrounds.window ? `${rule(`html:root :where(${BEHIND})`, { background: "transparent" })}${rule("html:root #main:has(> .screen:not(.hidden)) > :is(#tabs, #pane-wrap)", { opacity: "0" })}` : "",
    fonts.heading ? rule(inside(HEADINGS), { "font-family": `${fonts.heading}, ${TEXT_SPARE}` }) + rule(`html:root :where(${HEADINGS}) :where(button, input, select)`, { "font-family": "var(--hd-font)" }) : "",
    look.colors.heading ? rule(inside(TITLES), { color: look.colors.heading }) : "",
    shape.flat && !shape.round ? "html:root *,html:root *::before,html:root *::after{border-radius:0!important}\n" : "",
    ...Object.entries(syntax).map(([name, color]) => (SYNTAX[name] ? rule(`html:root :is(${SYNTAX[name]})`, { color, ...(syntax[`${name}_back`] ? { "background-color": syntax[`${name}_back`] } : {}) }) : "")),
    Object.keys(syntax).length > 0 ? rule("html:root .hljs", { background: "transparent" }) : "",
    ...Object.entries(look.backgrounds).map(([name, layers]) => (name === "window" ? "" : placeRules(name, layers, pixelated))),
    ...Object.keys(PARTS).filter((name) => look.parts[name]).map((name) => partRules(name, look.parts[name]!, pixelated, name in look.backgrounds, paint, hexOf(over(resolve(colors.text!) ?? BLACK, resolve(colors.background!) ?? BLACK)))),
    rule(inside(".pane-terminal, .pane-terminal .xterm-viewport"), { "background-color": terminalOf(look, resolve).background }),
    ...Object.entries(look.icons).map(([name, sprite]) => iconRules([name], sprite, pixelated)),
    ...Object.entries(look.status).map(([name, sprite]) => {
      const icon = `status-${STATUS_ICONS[name]}`;
      const still = name === "working" ? `html:root .spin:has(> svg[data-icon="${icon}"]){animation:none!important}\nhtml:root .ag-spin{border:0!important;border-radius:0!important;${spriteText({ ...sprite, size: sprite.size ?? "16px" }, pixelated)}}\n` : "";
      return iconRules([icon], sprite, pixelated) + still;
    }),
    Object.keys(look.cursors).length > 0
      ? ":where(html:root) body,:where(html:root button){cursor:var(--hd-cursor-default)}\n:where(html:root) :where(a,[role=button],summary){cursor:var(--hd-cursor-pointer)}\n:where(html:root) :where(input:not([type=checkbox],[type=radio],[type=range],[type=color]),textarea,.ag-transcript){cursor:var(--hd-cursor-text)}\nhtml:root .xterm{cursor:var(--hd-cursor-text)!important}\n"
      : "",
    scrollbarRules(look),
    motion.appear && motion.speed !== 0 && APPEAR[motion.appear] ? `${APPEAR[motion.appear]}${inside(".dialog, .overlay-panel, .launcher, .search-panel, .toast, .ag-dialog, .ag-completion, .ag-footer-more")}{animation:theme-appear ${motion.speed ? 0.22 / motion.speed : 0.22}s ease-out}\n` : "",
    motion.press ? `${inside(`${PARTS.button!.at}, ${PARTS.button_main!.at}, .icon-button, .ag-send`)}:active:not(:disabled){translate:0 ${motion.press}}\n` : "",
    pixelated ? "html:root body{-webkit-font-smoothing:none!important}\nhtml:root :is(img:not(.theme-picture), video, canvas){image-rendering:auto}\n" : "",
    "html:root body.unseen :is(*, #a#a#a),html:root body.unseen :is(*, #a#a#a)::before,html:root body.unseen :is(*, #a#a#a)::after{animation:none!important}\n",
    "@media (prefers-reduced-motion: reduce){.theme-scene *,.theme-stage *{animation:none!important}}\n",
  ];
  return out.join("");
}

function scrollbarRules(look: ThemeLook): string {
  const bar = look.scrollbar;
  if (Object.keys(bar).length === 0) return "";
  const slice = bar.slice ?? "4";
  const picture = (image: string | undefined) => (image ? { "border-image": `${URL_OF(image)} ${slice} fill / ${slice}px / 0 stretch`, background: "transparent" } : {});
  return [
    rule("html:root ::-webkit-scrollbar", { width: bar.width, height: bar.width }),
    rule("html:root ::-webkit-scrollbar-thumb", { background: bar.thumb, "border-radius": bar.round, ...picture(bar.thumb_image) }),
    rule("html:root ::-webkit-scrollbar-thumb:hover", { background: bar.thumb_hover }),
    rule("html:root ::-webkit-scrollbar-track, html:root ::-webkit-scrollbar-corner", { background: bar.track, ...picture(bar.track_image) }),
    rule("html:root .xterm-viewport::-webkit-scrollbar-track, html:root .xterm-viewport::-webkit-scrollbar-thumb", { background: "transparent", "border-image": "none" }),
  ].join("");
}

export function terminalOf(look: ThemeLook, resolve: Resolve): ThemeTerminal & { background: string; text: string; colors: string[] } {
  const colors = colorsOf(look);
  const given = look.terminal;
  const base = resolve(HOST_TERMINAL.background)!;
  const pane = look.base === "light" ? resolve(colors.pane!) : null;
  const background = given.background ?? (pane ? hexOf(over(pane, WHITE)) : HOST_TERMINAL.background);
  const back = over(resolve(background) ?? base, base);
  const light = ratio(BLACK, back) > ratio(WHITE, back);
  return {
    ...given,
    background,
    text: given.text ?? (light ? LIGHT.text! : HOST_TERMINAL.foreground),
    colors: given.colors ?? (light ? LIGHT_TERMINAL : HOST_TERMINAL.ansi),
    selection: given.selection ?? (light ? "#3c2d1433" : undefined),
  };
}

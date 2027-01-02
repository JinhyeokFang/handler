import { tr, type MessageKey } from "@handler/shared/i18n";
import { emptyLook, lookOf, mergeLooks, themesFor, type ThemeEntry, type ThemeLook } from "@handler/shared/theme-file";
import { bridge } from "../bridge.js";
import { LANGUAGE, setThemeWords } from "../language.js";
import { setTerminalLook } from "../panes/terminal.js";
import { safeVar } from "../safe-vars.js";
import { store } from "../store.js";
import { approvalRules } from "./approval.js";
import { fillApproval } from "./approval-sheet.js";
import { checkedLook } from "./checked.js";
import { colorsOf, compileLook, sceneStyle, terminalOf } from "./compile.js";
import { hardToRead, hexOf, readColor, type HardToRead, type Rgb } from "./contrast.js";
import { keepLook, SAFE_MODE, savedLook, savedWords } from "./saved.js";
import { drawActors, setStage } from "./stage.js";
import "./themes.css";

interface Hooks {
  fontChanged(): void;
  render(): void;
}

const MINUTE_MS = 60_000;
const FONT_WAIT_MS = 3_000;
let startWords = JSON.stringify(savedWords());
const listeners = new Set<() => void>();
const fontListeners = new Set<() => void>();
let style: HTMLStyleElement | null = null;

let hooks: Hooks = { fontChanged: () => undefined, render: () => undefined };
let themes: ThemeEntry[] = [];
let ready = false;
let off = SAFE_MODE;
let shown = "";
let version = 0;
let current: ThemeLook | null = null;
let words = JSON.stringify(savedWords());
let preview: { ids: string[] | null; over: ThemeLook | null } | null = null;
let scene: HTMLElement | null = null;
let links: HTMLLinkElement[] = [];
let turn = 0;

let probe: CanvasRenderingContext2D | null = null;

export function resolveColor(color: string): Rgb | null {
  const known = readColor(color);
  if (known) return known;
  if (!CSS.supports("color", color)) return null;
  const box = document.createElement("span");
  box.style.display = "none";
  box.style.color = color;
  document.documentElement.append(box);
  const computed = getComputedStyle(box).color;
  box.remove();
  const read = readColor(computed);
  if (read) return read;
  probe ??= document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
  probe.canvas.width = probe.canvas.height = 1;
  probe.clearRect(0, 0, 1, 1);
  probe.fillStyle = computed;
  probe.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = probe.getImageData(0, 0, 1, 1).data;
  return [r!, g!, b!, a! / 255];
}

function foundColors(look: ThemeLook): [string, string] | null {
  const colors = colorsOf(look);
  const [all, now] = [resolveColor(colors.found!), resolveColor(colors.found_now!)];
  return all && now ? [hexOf(all), hexOf(now)] : null;
}

function put(given: ThemeLook | null): void {
  const look = given && checkedLook(given).look;
  current = look;
  fillApproval(look ? approvalRules(look, resolveColor, safeVar) : []);
  const mine = ++turn;
  if (!look) {
    style?.remove();
    for (const link of links.splice(0)) link.remove();
    scene?.remove();
    scene = null;
    setStage({}, false);
    setTerminalLook(null, null, null);
    hooks.fontChanged();
    bridge.titleSymbols("");
    for (const listener of [...fontListeners]) listener();
    return;
  }
  const pixelated = look.pixelated === true;
  const layers = (look.backgrounds.window ?? []).map((layer) => sceneStyle(layer, pixelated));
  const frames = [...new Map(layers.map(({ name, frames: text }) => [name, text])).values()].join("");
  const text = `${compileLook(look, resolveColor)}${frames}`;
  if (!style) {
    style = document.createElement("style");
    style.id = "theme-look";
  }
  if (style.textContent !== text) style.textContent = text;
  const before = links;
  links = look.css.map((url) => {
    const old = before.find((link) => link.href === url);
    if (old) return old;
    const link = document.createElement("link");
    link.rel = "stylesheet";
    link.href = url;
    return link;
  });
  for (const link of before) if (!links.includes(link)) link.remove();
  document.head.append(style, ...links);
  const drawn = layers.map((layer) => layer.style).join("|");
  if (scene?.dataset.drawn !== drawn) {
    scene?.remove();
    scene = null;
    if (layers.length > 0) {
      scene = document.createElement("div");
      scene.className = "theme-scene";
      scene.dataset.drawn = drawn;
      for (const layer of layers) {
        const box = document.createElement("div");
        box.style.cssText = layer.style;
        scene.append(box);
      }
      document.body.prepend(scene);
    }
  }
  setStage(look.stage, pixelated);
  const terminal = terminalOf(look, resolveColor);
  setTerminalLook(terminal, terminal.colors, foundColors(look));
  hooks.fontChanged();
  const symbols = resolveColor(look.title_bar.symbols ?? colorsOf(look).text!);
  bridge.titleSymbols(symbols ? hexOf(symbols) : "");
  void document.fonts.ready.then(() => {
    if (mine === turn) for (const listener of [...fontListeners]) listener();
  });
  if (!look.terminal.font) return;
  const loaded = Promise.all(look.terminal.font.split(",").map((family) => document.fonts.load(`15px ${family.trim()}`).catch(() => [])));
  void Promise.race([loaded, new Promise((resolve) => setTimeout(resolve, FONT_WAIT_MS))]).then(() => {
    if (mine !== turn) return;
    setTerminalLook(terminal, terminal.colors, foundColors(look), true);
    hooks.fontChanged();
  });
}

function wordsOf(look: ThemeLook | null): Record<string, string> {
  return look?.texts[LANGUAGE] ?? {};
}

function teamTheme(): string[] | undefined {
  return store.workspace(store.view?.workspaceId)?.settings?.theme;
}

export function chosenThemes(): string[] {
  return themesFor(store.config.theme, teamTheme(), new Date());
}

function wanted(ids: string[]): ThemeLook | null {
  if (off) return null;
  return preview?.over ? lookWith(ids, preview.over) : lookOf(ids, themes);
}

export function lookWith(ids: string[], over: ThemeLook | null): ThemeLook {
  const look = lookOf(ids, themes) ?? emptyLook();
  return over ? mergeLooks(look, over) : look;
}

function arrange(): void {
  if (!ready && !off) return;
  const ids = off ? [] : (preview?.ids ?? chosenThemes());
  const now = `${version} ${ids.join(" ")}`;
  if (now === shown) return;
  shown = now;
  const look = wanted(ids);
  if (!look && !current) return;
  put(look);
  const said = wordsOf(look);
  const saidText = JSON.stringify(said);
  const lasting = wordsOf(off ? null : lookOf(themesFor(store.config.theme, undefined, new Date()), themes));
  if (!preview) keepLook(look || Object.keys(lasting).length > 0 ? { ids, look: look ?? emptyLook(), words: lasting } : null);
  if (saidText !== words) {
    words = saidText;
    setThemeWords(said);
    for (const title of document.querySelectorAll<HTMLElement>("[data-word]")) title.textContent = tr(title.dataset.word as MessageKey);
    hooks.render();
  }
  if (!preview && !off && JSON.stringify(lasting) !== startWords) {
    startWords = JSON.stringify(lasting);
    bridge.redrawWindow();
  }
  for (const listener of [...listeners]) listener();
}

export function themeConfigChanged(): void {
  if (store.configPayload) arrange();
}

export function teamThemeChanged(): void {
  arrange();
  drawActors();
}

export function themeList(): ThemeEntry[] {
  return themes;
}

export function onThemeFonts(listener: () => void): () => void {
  fontListeners.add(listener);
  return () => void fontListeners.delete(listener);
}

export function onThemesChanged(listener: () => void): () => void {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function previewTheme(ids: string[] | null, over: ThemeLook | null): void {
  if (!preview && !ids && !over) return;
  preview = ids || over ? { ids, over } : null;
  version += 1;
  arrange();
}

export function shownLook(): ThemeLook | null {
  return current;
}

export function readingProblems(look: ThemeLook): HardToRead[] {
  return hardToRead(look, colorsOf(look), terminalOf(look, resolveColor), resolveColor);
}

export function turnOffThemes(): void {
  off = true;
  version += 1;
  preview = null;
  arrange();
}

export function turnOnThemes(): void {
  off = SAFE_MODE;
  version += 1;
  arrange();
}

export function themesAreOff(): boolean {
  return off;
}

export function playThemeSound(kind: "send" | "done" | "request"): boolean {
  const url = current?.sounds[kind];
  if (!url) return false;
  const sound = new Audio(url);
  sound.volume = current?.volume ?? 0.6;
  void sound.play().catch((error: unknown) => console.error(`theme sound ${kind}`, error));
  return true;
}

export async function reread(): Promise<void> {
  themes = await bridge.themes();
  ready = true;
  version += 1;
  if (store.snapshot) arrange();
  for (const listener of [...listeners]) listener();
}

export async function initThemes(given: Hooks): Promise<void> {
  hooks = given;
  bridge.onThemes(() => void reread());
  setInterval(() => arrange(), MINUTE_MS);
  await reread();
}

const saved = savedLook();
if (saved) put(saved.look);

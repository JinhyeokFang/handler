import { osName } from "@handler/shared/os-name";
import { quotePath } from "./quote-path.js";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { WebglAddon } from "@xterm/addon-webgl";
import { WebLinksAddon } from "@xterm/addon-web-links";
import { Unicode11Addon } from "@xterm/addon-unicode11";
import "@xterm/xterm/css/xterm.css";
import "./terminal.css";
import type { OptionAsAlt } from "@handler/shared";
import type { HandlerBridge } from "../bridge.js";
import type { PaneRenderer } from "./registry.js";
import type { ThemeTerminal } from "@handler/shared/theme-file";
import { HOST_TERMINAL, setTerminalColors, terminalTheme } from "../theme.js";
import { loadBuffer, type Font } from "font-ligatures";
import { scrollbackLines } from "@handler/shared/scrollback";
import { createTerminalCommands, type TerminalCommands } from "./terminal-commands.js";
import { TerminalImages } from "./terminal-graphics.js";
import { createTerminalFind, type TerminalFind } from "./terminal-find.js";
import { restoreScroll, restoreSelection, takePlace, type SavedPlace, type SavedSelection } from "./terminal-place.js";
import { createSelectionMenu } from "./agent/selection-menu.js";
import { fileLinkProvider, parseFileUrl, URL_LINK, type FileTarget } from "./terminal-links.js";

const RESET = "\x1bc";
const BACKLOG_CHARS = 8_000_000;
const CAUGHT_UP_CHARS = 1_000_000;
const SCROLL_NOTICE_MS = 40;

export interface CursorReveal {
  reveal: boolean;
  style: "block" | "underline" | "bar";
  blink: boolean;
}

export interface TerminalHooks {
  cursorReveal(paneId: string): CursorReveal | null;
  copyOnSelect(): boolean;
  scrollLines(): number;
  onCopied(text: string): void;
  onProgramCopy(text: string): void;
  onLinkClick(paneId: string, uri: string): void;
  onFileClick(paneId: string, target: FileTarget): void;
  onFilesDropped(paneId: string): void;
  onDropFailed(): void;
  onDropRefused(): void;
  replyTarget(paneId: string): string | null;
  onReply(paneId: string, text: string): void;
  paneCwd(paneId: string): string | null;
  optionAsAlt(): OptionAsAlt;
  passthroughRightClick(event: MouseEvent): boolean;
  drawnCursor(): boolean;
}

let hooks: TerminalHooks = {
  cursorReveal: () => null,
  copyOnSelect: () => true,
  scrollLines: () => 3,
  onCopied: () => {},
  onProgramCopy: () => {},
  onLinkClick: () => {},
  onFileClick: () => {},
  onFilesDropped: () => {},
  onDropFailed: () => {},
  onDropRefused: () => undefined,
  replyTarget: () => null,
  onReply: () => {},
  paneCwd: () => null,
  optionAsAlt: () => "off",
  passthroughRightClick: () => false,
  drawnCursor: () => false,
};

export function setTerminalHooks(value: TerminalHooks): void {
  hooks = value;
}

export const terminals = new Map<string, Terminal>();
const finds = new Map<string, TerminalFind>();
const commands = new Map<string, TerminalCommands>();

export function jumpToCommand(paneId: string, direction: -1 | 1): boolean {
  return commands.get(paneId)?.jump(direction) ?? false;
}

export function commandOutput(paneId: string): string | null {
  return commands.get(paneId)?.output() || null;
}

export function openTerminalFind(paneId: string): boolean {
  const find = finds.get(paneId);
  find?.open();
  return find !== undefined;
}

export function selectAllTerminal(paneId: string): boolean {
  const term = terminals.get(paneId);
  if (!term) return false;
  const buffer = term.buffer.active;
  const filled = (row: number) => (buffer.getLine(row)?.translateToString(true) ?? "") !== "";
  let first = 0;
  let last = buffer.length - 1;
  while (last > first && !filled(last)) last--;
  while (first < last && !filled(first)) first++;
  term.select(0, first, (last - first + 1) * term.cols);
  return true;
}

const optionSides = new Set<"left" | "right">();
const trackOption = (event: KeyboardEvent) => {
  if (!event.altKey) optionSides.clear();
  if (event.key !== "Alt") return;
  const side = event.location === KeyboardEvent.DOM_KEY_LOCATION_RIGHT ? "right" : "left";
  if (event.type === "keydown") optionSides.add(side);
  else optionSides.delete(side);
};
window.addEventListener("keydown", trackOption, true);
window.addEventListener("keyup", trackOption, true);
window.addEventListener("blur", () => optionSides.clear());

function optionIsAlt(): boolean {
  const setting = hooks.optionAsAlt();
  return setting === "on" || (setting !== "off" && optionSides.has(setting));
}

function decodeClipboard(payload: string): string | null {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(payload), (ch) => ch.charCodeAt(0)));
  } catch {
    return null;
  }
}

let suppressInputUntil = 0;

export function suppressTerminalInput(ms: number): void {
  suppressInputUntil = Date.now() + ms;
}

let measured: { width: number; height: number } | null = null;
export interface TerminalFont {
  family: string;
  size: number;
  weight: string;
  weightBold: string;
  lineHeight: number;
  letterSpacing: number;
  ligatures: boolean;
}

let font: TerminalFont = { family: HOST_TERMINAL.fontFamily, size: HOST_TERMINAL.fontSize, weight: "normal", weightBold: "bold", lineHeight: 1, letterSpacing: 0, ligatures: true };

interface LinkMemory {
  _activeLine: number;
  _lastBufferCell?: unknown;
  _currentLink?: unknown;
}

function forgetCheckedLine(term: Terminal): void {
  const links = (term as unknown as { _core: { linkifier?: LinkMemory } })._core.linkifier;
  if (!links || links._currentLink) return;
  links._activeLine = -1;
  links._lastBufferCell = undefined;
}

let scrollbackLimitBytes = 10_000_000;

export function setTerminalScrollback(limitBytes: number): void {
  if (limitBytes === scrollbackLimitBytes) return;
  scrollbackLimitBytes = limitBytes;
  for (const term of terminals.values()) term.options.scrollback = scrollbackLines(scrollbackLimitBytes, term.cols);
}

let redraws = false;

export function setTerminalRedraws(value: boolean): void {
  redraws = value;
}

let fontBridge: HandlerBridge | null = null;
let ligatureFont: { family: string; font: Font | null } | null = null;
const joiners = new Map<Terminal, number>();
const openedTerms = new Set<Terminal>();

function loadLigatureFont(): void {
  if (!fontBridge || ligatureFont?.family === font.family) return;
  const family = font.family;
  ligatureFont = { family, font: null };
  void fontBridge.fontData(family).then((data) => {
    if (!data || ligatureFont?.family !== family) return;
    try {
      ligatureFont.font = loadBuffer(data, { cacheSize: 100000 });
    } catch {
      return;
    }
    for (const term of joiners.keys()) term.refresh(0, term.rows - 1);
  });
}

function syncLigatures(term: Terminal): void {
  if (!openedTerms.has(term)) return;
  const id = joiners.get(term);
  if (!font.ligatures) {
    if (id !== undefined) {
      term.deregisterCharacterJoiner(id);
      joiners.delete(term);
      term.refresh(0, term.rows - 1);
    }
    return;
  }
  loadLigatureFont();
  if (id !== undefined) return;
  joiners.set(
    term,
    term.registerCharacterJoiner((text) => (ligatureFont?.family === font.family && ligatureFont.font ? ligatureFont.font.findLigatureRanges(text).map((range): [number, number] => [range[0], range[1]]) : [])),
  );
}

function applyFont(term: Terminal): void {
  term.options.fontFamily = font.family;
  term.options.fontSize = font.size;
  term.options.fontWeight = font.weight as Terminal["options"]["fontWeight"];
  term.options.fontWeightBold = font.weightBold as Terminal["options"]["fontWeightBold"];
  term.options.lineHeight = font.lineHeight;
  term.options.letterSpacing = font.letterSpacing;
}

function cursorState(term: Terminal): { isCursorInitialized: boolean } {
  return (term as unknown as { _core: { coreService: { isCursorInitialized: boolean } } })._core.coreService;
}

type FontSettings = { font_family: string; font_size: number; font_weight: string; font_weight_bold: string; line_height: number; letter_spacing: number; font_ligatures: boolean };

let fontSettings: FontSettings | null = null;
let fontLook: Pick<ThemeTerminal, "font" | "size" | "line_height"> = {};

export function setTerminalFont(ui: FontSettings): boolean {
  fontSettings = ui;
  return arrangeFont(false);
}

function arrangeFont(again: boolean): boolean {
  const ui = fontSettings;
  if (!ui) return false;
  const spare = fontLook.font ? `${fontLook.font}, ${HOST_TERMINAL.fontFamily}` : HOST_TERMINAL.fontFamily;
  const next: TerminalFont = {
    family: ui.font_family ? `'${ui.font_family.replace(/'/g, "")}', ${spare}` : spare,
    size: ui.font_size === HOST_TERMINAL.fontSize ? (fontLook.size ?? ui.font_size) : ui.font_size,
    weight: ui.font_weight,
    weightBold: ui.font_weight_bold,
    lineHeight: ui.line_height === 1 ? (fontLook.line_height ?? 1) : ui.line_height,
    letterSpacing: ui.letter_spacing,
    ligatures: ui.font_ligatures,
  };
  if (!again && JSON.stringify(next) === JSON.stringify(font)) return false;
  font = next;
  measured = null;
  for (const term of terminals.values()) {
    if (again) term.options.fontFamily = HOST_TERMINAL.fontFamily;
    applyFont(term);
    syncLigatures(term);
  }
  return true;
}

export function setTerminalLook(look: ThemeTerminal | null, ansi: string[] | null, found: [string, string] | null, again = false): void {
  setTerminalColors(look, ansi, found);
  fontLook = { font: look?.font, size: look?.size, line_height: look?.line_height };
  for (const term of terminals.values()) term.options.theme = terminalTheme();
  arrangeFont(again);
}

export function measureCell(): { width: number; height: number } {
  if (measured) return measured;
  const probe = document.createElement("span");
  probe.style.cssText = `position:absolute;visibility:hidden;white-space:pre;font-family:${font.family};font-size:${font.size}px;font-weight:${font.weight};line-height:normal`;
  probe.textContent = "W".repeat(50);
  document.body.appendChild(probe);
  const rect = probe.getBoundingClientRect();
  probe.remove();
  measured = { width: rect.width / 50 + font.letterSpacing, height: Math.ceil(rect.height * font.lineHeight) };
  return measured;
}

export function createTerminalRenderer(paneId: string, bridge: HandlerBridge): PaneRenderer {
  fontBridge = bridge;
  const element = document.createElement("div");
  element.className = "pane-terminal";
  const openLink = (event: MouseEvent, uri: string) => {
    if (!(event.ctrlKey || event.metaKey)) return;
    const file = parseFileUrl(uri);
    if (file) hooks.onFileClick(paneId, file);
    else hooks.onLinkClick(paneId, uri);
  };
  const term = new Terminal({
    fontFamily: font.family,
    fontSize: font.size,
    fontWeight: font.weight as Terminal["options"]["fontWeight"],
    fontWeightBold: font.weightBold as Terminal["options"]["fontWeightBold"],
    lineHeight: font.lineHeight,
    letterSpacing: font.letterSpacing,
    scrollback: scrollbackLines(scrollbackLimitBytes, 80),
    cursorBlink: false,
    cursorStyle: "block",
    allowProposedApi: true,
    macOptionIsMeta: false,
    macOptionClickForcesSelection: true,
    rightClickSelectsWord: false,
    linkHandler: { activate: openLink, allowNonHttpProtocols: true },
    theme: terminalTheme(),
  });
  terminals.set(paneId, term);
  term.onResize(({ cols }) => {
    term.options.scrollback = scrollbackLines(scrollbackLimitBytes, cols);
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  const unicode = new Unicode11Addon();
  term.loadAddon(unicode);
  term.unicode.activeVersion = "11";
  term.loadAddon(new WebLinksAddon(openLink, { urlRegex: URL_LINK }));
  term.registerLinkProvider(
    fileLinkProvider(
      term,
      (paths) => bridge.resolvePaths(paths, hooks.paneCwd(paneId)),
      (event, target) => {
        if (event.ctrlKey || event.metaKey) hooks.onFileClick(paneId, target);
      },
    ),
  );
  term.onWriteParsed(() => forgetCheckedLine(term));
  const find = createTerminalFind(term, element);
  finds.set(paneId, find);
  const shellCommands = createTerminalCommands(term, element);
  commands.set(paneId, shellCommands);
  let opened = false;
  let sentCols = 0;
  let sentRows = 0;
  let sentSize = "";
  let wanted = { cols: term.cols, rows: term.rows };
  let limit: { cols: number; rows: number } | null = null;
  let lastScroll = 0;
  let mouseSelecting = false;
  let kept: SavedPlace | null = null;
  let drawing = 0;
  let laterSelection: SavedSelection | null = null;
  let laterFind: SavedPlace | null = null;
  let backlog = 0;
  let skipping: "waiting" | "asked" | null = null;
  let scrollTimer: ReturnType<typeof setTimeout> | undefined;
  let drawn: () => void = () => {};
  const firstScreen = new Promise<void>((resolve) => {
    drawn = resolve;
  });
  const returnTo = (place: SavedPlace | null) => {
    restoreScroll(term, place);
    laterSelection = opened ? null : (place?.selection ?? null);
    if (opened) restoreSelection(term, place?.selection);
    shellCommands.scrolled();
  };
  const returnFind = (place: SavedPlace | null) => {
    laterFind = opened || !place?.find ? null : place;
    if (!opened) return;
    find.restore(place?.find ?? null);
    if (!place?.find) return;
    restoreScroll(term, place);
    shellCommands.scrolled();
  };
  const images = new TerminalImages(term);
  const write = (data: string, done?: () => void) => {
    backlog += data.length;
    images.write(data, () => {
      backlog -= data.length;
      done?.();
      if (skipping === "waiting" && backlog <= CAUGHT_UP_CHARS) {
        skipping = "asked";
        bridge.request("pane.redraw", { pane_id: paneId }).catch(() => undefined);
      }
    });
  };

  const sendSize = ({ cols, rows }: { cols: number; rows: number }) => {
    const cell = images.measured();
    const pixels = cell ? { cell_width: cell.width * devicePixelRatio, cell_height: cell.height * devicePixelRatio } : {};
    const size = [cols, rows, ...Object.values(pixels)].join(" ");
    if (size === sentSize) return;
    sentSize = size;
    sentCols = cols;
    sentRows = rows;
    bridge.notify("pane.set_size", { pane_id: paneId, cols, rows, ...pixels });
  };

  let over = false;
  const fitNow = () => {
    if (!opened || over) return;
    if (element.clientWidth === 0 || element.clientHeight === 0) return sendSize({ cols: 0, rows: 0 });
    const dims = fit.proposeDimensions();
    if (dims && Number.isFinite(dims.cols) && Number.isFinite(dims.rows)) wanted = { cols: Math.max(2, dims.cols), rows: Math.max(1, dims.rows) };
    const cols = Math.min(wanted.cols, limit?.cols ?? Infinity);
    const rows = Math.min(wanted.rows, limit?.rows ?? Infinity);
    if (cols !== term.cols || rows !== term.rows) term.resize(cols, rows);
    sendSize(wanted);
  };

  let frame = 0;
  const observer = new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(fitNow);
  });
  observer.observe(element);

  term.parser.registerCsiHandler({ final: "n" }, () => true);
  term.parser.registerCsiHandler({ prefix: "?", final: "n" }, () => true);
  term.parser.registerCsiHandler({ final: "c" }, () => true);
  term.parser.registerCsiHandler({ prefix: ">", final: "c" }, () => true);
  term.parser.registerCsiHandler({ prefix: "=", final: "c" }, () => true);
  term.parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true);
  term.parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => true);
  term.parser.registerCsiHandler({ final: "t" }, (params) => params[0] === 14 || params[0] === 16 || params[0] === 18 || params[0] === 19);
  for (const ident of [4, 10, 11, 12, 104]) term.parser.registerOscHandler(ident, (data) => data.includes("?"));
  term.parser.registerOscHandler(52, (data) => {
    const payload = data.slice(data.indexOf(";") + 1);
    const text = payload === "?" ? null : decodeClipboard(payload);
    if (text) hooks.onProgramCopy(text);
    return true;
  });
  let programHidden = false;
  let revealed = false;
  let localWrites = 0;
  const writeLocal = (data: string) => {
    localWrites++;
    term.write(data, () => {
      localWrites--;
    });
  };
  let programShape: { style: "block" | "underline" | "bar"; blink: boolean } = { style: "block", blink: false };
  const applyCursorMode = () => {
    if (revealed) return;
    const shape = hooks.drawnCursor() ? { style: "block" as const, blink: false } : programShape;
    term.options.cursorStyle = shape.style;
    term.options.cursorBlink = shape.blink;
  };
  term.parser.registerEscHandler({ final: "c" }, () => {
    programHidden = false;
    programShape = { style: "block", blink: false };
    applyCursorMode();
    return false;
  });
  term.parser.registerCsiHandler({ intermediates: " ", final: "q" }, (params) => {
    const ps = Number(params[0] ?? 0);
    programShape = { style: ps === 3 || ps === 4 ? "underline" : ps === 5 || ps === 6 ? "bar" : "block", blink: ps === 0 || ps === 1 || ps === 3 || ps === 5 };
    applyCursorMode();
    return true;
  });
  const applyReveal = () => {
    const state = hooks.cursorReveal(paneId);
    const want = state?.reveal ?? false;
    if (want && state) {
      term.options.cursorStyle = state.style;
      term.options.cursorBlink = state.blink;
      if (programHidden) writeLocal("\x1b[?25h");
    } else if (revealed && programHidden) {
      writeLocal("\x1b[?25l");
    }
    revealed = want;
    applyCursorMode();
  };
  term.parser.registerCsiHandler({ prefix: "?", final: "l" }, (params) => {
    if (localWrites > 0 || !params.includes(25)) return false;
    programHidden = true;
    return revealed && params.length === 1;
  });
  term.parser.registerCsiHandler({ prefix: "?", final: "h" }, (params) => {
    if (localWrites === 0 && params.includes(25)) programHidden = false;
    return false;
  });
  term.onData((data) => {
    if (Date.now() < suppressInputUntil) return;
    bridge.notify("pane.write", { pane_id: paneId, data });
  });
  term.onBinary((data) => {
    if (Date.now() < suppressInputUntil) return;
    bridge.notify("pane.write", { pane_id: paneId, data, encoding: "binary" });
  });
  const tellScroll = () => {
    scrollTimer = undefined;
    shellCommands.scrolled();
    const offset = term.buffer.active.baseY - term.buffer.active.viewportY;
    if (offset === lastScroll) return;
    lastScroll = offset;
    bridge.notify("pane.set_scroll", { pane_id: paneId, offset_from_bottom: offset });
  };
  term.onScroll(() => {
    if (scrollTimer || term.buffer.active.baseY - term.buffer.active.viewportY === lastScroll) return;
    scrollTimer = setTimeout(tellScroll, SCROLL_NOTICE_MS);
  });
  term.attachCustomKeyEventHandler((event) => {
    term.options.macOptionIsMeta = optionIsAlt();
    return !event.metaKey;
  });
  const pasteText = (text: string) => term.paste(term.modes.bracketedPasteMode ? text.replaceAll("\x1b", "\u241b") : text);
  element.addEventListener(
    "paste",
    (event) => {
      if (!event.clipboardData || !(event.target as HTMLElement).closest(".xterm")) return;
      event.preventDefault();
      event.stopPropagation();
      const text = event.clipboardData.getData("text/plain");
      const files = [...event.clipboardData.files];
      if (files.length > 0 && (!text || files.some((file) => bridge.pathForFile(file)))) dropFiles(files).catch(() => hooks.onDropFailed());
      else if (text) pasteText(text);
    },
    true,
  );
  const menu = createSelectionMenu(
    element,
    () => (term.hasSelection() ? term.getSelection() : null),
    () => true,
    (text) => {
      bridge.writeClipboard(text);
      hooks.onCopied(text);
    },
    (text) => hooks.onReply(paneId, text),
  );
  term.onSelectionChange(() => {
    if (!term.hasSelection()) menu.dismiss();
  });
  const dropFiles = async (files: File[]) => {
    const paths = await bridge.stageDrop(
      await Promise.all(
        files.map(async (file) => {
          const path = bridge.pathForFile(file);
          return { path, name: file.name, data: path ? null : new Uint8Array(await file.arrayBuffer()) };
        }),
      ),
    );
    hooks.onFilesDropped(paneId);
    const quotes = paths.map((path) => quotePath(path, osName));
    if (quotes.includes(null)) return hooks.onDropRefused();
    pasteText(`${quotes.join(" ")} `);
    term.focus();
  };
  element.addEventListener("dragover", (event) => {
    if (!event.dataTransfer?.types.includes("Files")) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    element.classList.add("dragging");
  });
  element.addEventListener("dragleave", (event) => {
    if (!element.contains(event.relatedTarget as Node | null)) element.classList.remove("dragging");
  });
  element.addEventListener("drop", (event) => {
    element.classList.remove("dragging");
    const files = [...(event.dataTransfer?.files ?? [])];
    if (files.length === 0) return;
    event.preventDefault();
    dropFiles(files).catch(() => hooks.onDropFailed());
  });
  element.addEventListener(
    "wheel",
    (event) => {
      if (term.modes.mouseTrackingMode !== "none" || term.buffer.active.type === "alternate") return;
      event.preventDefault();
      event.stopPropagation();
      menu.dismiss();
      if (event.deltaY === 0) return;
      term.scrollLines(Math.sign(event.deltaY) * hooks.scrollLines());
      shellCommands.scrolled();
    },
    { capture: true, passive: false },
  );
  element.addEventListener("mousedown", (event) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest(".terminal-find, .terminal-bottom")) return;
    mouseSelecting = true;
    window.addEventListener("mouseup", selected, { once: true });
  });
  const selected = ({ clientX, clientY }: MouseEvent) => {
    if (!mouseSelecting) return;
    mouseSelecting = false;
    const text = term.getSelection();
    if (!text) return;
    const replies = hooks.replyTarget(paneId) !== null;
    if (replies) menu.show(clientX, clientY);
    if (!hooks.copyOnSelect()) return;
    bridge.writeClipboard(text);
    if (!replies) hooks.onCopied(text);
  };
  element.addEventListener(
    "contextmenu",
    (event) => {
      if (hooks.passthroughRightClick(event)) event.stopPropagation();
    },
    true,
  );

  return {
    element,
    screen(data, cols, rows) {
      skipping = null;
      if (drawing === 0) kept = takePlace(term);
      images.clear();
      drawing += 1;
      if (cols !== term.cols || rows !== term.rows) {
        term.reset();
        term.resize(cols, rows);
      }
      write(`${RESET}${data}`, () => {
        fitNow();
        drawing -= 1;
        if (drawing === 0 && kept) returnTo(kept);
        drawn();
      });
    },
    reconnect() {
      const size = { cols: sentCols, rows: sentRows };
      sentCols = 0;
      sentRows = 0;
      sentSize = "";
      limit = null;
      sendSize(size);
    },
    limit(size) {
      limit = size;
      if (element.clientWidth > 0) fitNow();
    },
    saveView() {
      const place = takePlace(term);
      const open = opened ? find.save() : (laterFind?.find ?? null);
      const cursor = cursorState(term).isCursorInitialized;
      return open || cursor ? { offset: 0, ...place, find: open, cursor } : place;
    },
    restoreView(saved) {
      const place = saved as SavedPlace | null;
      if (place?.cursor) cursorState(term).isCursorInitialized = true;
      void firstScreen.then(() =>
        term.write("", () => {
          returnTo(place);
          returnFind(place);
        }),
      );
    },
    settled() {
      return firstScreen.then(() => new Promise<void>((resolve) => term.write("", resolve)));
    },
    output(data) {
      if (skipping) return;
      if (redraws && backlog > BACKLOG_CHARS) skipping = "waiting";
      else write(data);
    },
    layout() {
      if (over) return;
      if (!opened && element.isConnected) {
        term.open(element);
        openedTerms.add(term);
        syncLigatures(term);
        try {
          const webgl = new WebglAddon();
          webgl.onContextLoss(() => webgl.dispose());
          term.loadAddon(webgl);
        } catch {
          void 0;
        }
        opened = true;
        if (laterSelection) restoreSelection(term, laterSelection);
        laterSelection = null;
        if (laterFind) returnFind(laterFind);
      }
      fitNow();
    },
    focus() {
      term.focus();
      applyReveal();
    },
    update() {
      applyReveal();
    },
    paste: pasteText,
    pasteFiles(files) {
      dropFiles(files).catch(() => hooks.onDropFailed());
    },
    copySelection() {
      return term.hasSelection() ? term.getSelection() : null;
    },
    dispose() {
      over = true;
      observer.disconnect();
      cancelAnimationFrame(frame);
      clearTimeout(scrollTimer);
      menu.dispose();
      terminals.delete(paneId);
      finds.delete(paneId);
      commands.delete(paneId);
      joiners.delete(term);
      openedTerms.delete(term);
      images.dispose();
      term.dispose();
      element.remove();
    },
  };
}

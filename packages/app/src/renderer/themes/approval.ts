import type { ThemeLook, ThemePart } from "@handler/shared/theme-file";
import { colorsOf, URL_OF, wordVars } from "./compile.js";
import { over, ratio, readableColor, readColor, type Resolve, type Rgb } from "./contrast.js";

export interface ApprovalRule {
  at: string;
  rows: Record<string, string>;
}

export const APPROVAL_ROOT = ".ag-safe";

const DIALOG = ".ag-dialog";
const BLOCKS = ".ag-pre, pre, .ag-diff, .ag-plan-body, textarea";
const SOFT = ".ag-dialog-desc, .ag-dialog-reason, .ag-hint, .ag-choice-hint, .ag-diff-gap, .ag-diff-no";
const LINES = ".ag-dialog-title, .ag-dialog-question, .ag-dialog-reason, .ag-dialog-desc, .ag-choice-label, .ag-choice-hint, .ag-hint, .ag-form-row, .ag-form-row label";
const HUES = ["accent", "red", "orange", "yellow", "green", "teal", "blue", "purple"] as const;
const WHITE: Rgb = [255, 255, 255, 1];
const BLACK: Rgb = [0, 0, 0, 1];
const WIDEST_FRAME = 24;
const WIDEST_BLOCK_FRAME = 8;
const LEAST_SCALE = 0.9;
const MOST_SCALE = 1.5;
const ENOUGH = 4.5;

function narrowed(part: ThemePart, most: number): string {
  const slice = sliceOf(part).split(/\s+/).map((each) => `${each}px`).join(" ");
  return (part.width ?? slice).split(/\s+/).map((each) => (/^[\d.]+px$/.test(each) ? `${Math.min(parseFloat(each), most)}px` : `${most}px`)).join(" ");
}

function sliceOf(part: ThemePart): string {
  const numbers = (part.slice ?? "8").split(/\s+/).filter((each) => /^[\d.]+$/.test(each));
  return numbers.length > 0 ? numbers.slice(0, 4).join(" ") : "8";
}

function frame(part: ThemePart, most: number): Record<string, string> {
  return part.image ? { "border-image-source": URL_OF(part.image), "border-image-slice": sliceOf(part), "border-image-width": narrowed(part, most), "border-image-outset": "0", "border-image-repeat": part.repeat ?? "stretch" } : {};
}

function readableOnAll(front: Rgb, backs: Rgb[]): string {
  const worst = (color: string) => Math.min(...backs.map((back) => ratio(readColor(color)!, back)));
  const tried = [ENOUGH, 5.5, 7, 9, 12].map((wanted) => readableColor(front, backs[0]!, wanted));
  return tried.find((color) => worst(color) >= ENOUGH) ?? (worst("#ffffff") >= worst("#000000") ? "#ffffff" : "#000000");
}

export function approvalRules(look: ThemeLook, resolve: Resolve, nameOf: (variable: string) => string = (variable) => variable): ApprovalRule[] {
  const colors = colorsOf(look);
  const part = look.parts.approval ?? {};
  const code = look.parts.code ?? {};
  const base = over(resolve(colors.background!) ?? [26, 25, 24, 1], look.base === "light" ? WHITE : BLACK);
  const solid = (color: string | undefined, spare: Rgb): Rgb => {
    const read = color === undefined ? null : resolve(color);
    return read ? over(read, base) : spare;
  };
  const readable = (color: string | undefined, under: Rgb) => readableColor(solid(color, ratio(WHITE, under) > ENOUGH ? WHITE : BLACK), under);
  const css = ([r, g, b]: Rgb) => `rgb(${Math.round(r)} ${Math.round(g)} ${Math.round(b)})`;
  const back = solid(part.fill ?? colors.panel, base);
  const text = readable(part.text ?? colors.text, back);
  const soft = readable(part.text_soft ?? colors.text_soft, back);
  const picked = solid(part.on_fill ?? colors.accent, [255, 194, 61, 1]);
  const chosen = ratio(picked, back) >= 1.5 ? picked : readColor(text)!;
  const chosenText = readable(part.on_text ?? colors.on_accent, chosen);
  const wantsDark = code.text !== undefined && ratio(solid(code.text, WHITE), BLACK) > 10;
  const block = solid(code.fill ?? (code.image && wantsDark ? look.terminal.background : undefined), back);
  const added = over([46, 158, 79, 0.2], block);
  const removed = over([210, 60, 50, 0.2], block);
  const blockText = readableOnAll(solid(code.text, solid(text, WHITE)), [block, added, removed]);
  const hues = Object.fromEntries(HUES.flatMap((name) => [[`--hd-${name}`, readable(colors[name], back)], [`--ag-${name}`, readable(colors[name], back)]]));
  const scale = Math.min(Math.max(look.fonts.size ?? 1, LEAST_SCALE), MOST_SCALE);
  const square = look.shape.round === 0 || (look.shape.flat === true && !look.shape.round);
  const inside = (selector: string) => `${APPROVAL_ROOT} :is(${selector})`;
  const rules: ApprovalRule[] = [
    {
      at: APPROVAL_ROOT,
      rows: {
        ...hues,
        ...wordVars(text, soft, soft),
        "--hd-accent-text": readable(colors.on_accent, solid(hues["--hd-accent"], chosen)),
        "--hd-bg": css(back),
        "--hd-bg-elevated": css(back),
        "--ag-card": css(back),
        "--ag-bg": css(back),
        "--hd-separator": `color-mix(in srgb, ${text} 24%, transparent)`,
        "--ag-sep": `color-mix(in srgb, ${text} 24%, transparent)`,
        "--hd-text-scale": String(scale),
        "color-scheme": ratio(WHITE, back) > ratio(BLACK, back) ? "dark" : "light",
        ...(look.shape.round === undefined ? {} : { "--hd-round": String(look.shape.round) }),
        ...(look.pixelated ? { "image-rendering": "pixelated" } : {}),
      },
    },
    { at: inside(DIALOG), rows: { color: text, "background-color": css(back), "background-image": "none", ...(square ? { "border-radius": "0" } : {}), ...frame(part, WIDEST_FRAME), ...(part.image ? { "border-color": "transparent", "box-shadow": "none", padding: `${WIDEST_FRAME}px` } : {}) } },
    { at: inside(SOFT), rows: { color: soft } },
    { at: inside(LINES), rows: { "font-size": "max(13px, 1em)", "line-height": "1.45" } },
    { at: inside(BLOCKS), rows: { ...wordVars(blockText, blockText, blockText), "background-color": css(block), border: `1px solid color-mix(in srgb, ${blockText} 30%, transparent)`, "font-size": "max(13px, var(--hd-text-13))", "line-height": "1.5", ...frame(code, WIDEST_BLOCK_FRAME), ...(code.image ? { padding: `${WIDEST_BLOCK_FRAME + 2}px ${WIDEST_BLOCK_FRAME + 4}px` } : {}) } },
    { at: `${inside(BLOCKS)} :not(svg, svg *)`, rows: { color: "inherit" } },
    { at: inside(".ag-diff-row.add"), rows: { "background-color": css(added) } },
    { at: inside(".ag-diff-row.del"), rows: { "background-color": css(removed) } },
    { at: inside("input, select"), rows: { color: text, "background-color": css(back), border: `1px solid ${soft}` } },
    { at: inside(".ag-choice"), rows: { color: text, "background-color": css(back), "min-height": "28px", ...(square ? { "border-radius": "0" } : {}) } },
    { at: inside(".ag-choice-hint"), rows: { color: soft } },
    { at: inside(".ag-choice.selected, .ag-question-next"), rows: { color: chosenText, "background-color": css(chosen) } },
    { at: `${inside(".ag-choice.selected")} :not(svg, svg *)`, rows: { color: chosenText } },
    { at: inside(".ag-key"), rows: { border: "1px solid currentcolor" } },
  ];
  return rules.map(({ at, rows }) => ({ at, rows: Object.fromEntries(Object.entries(rows).map(([name, value]) => [name.startsWith("--") ? nameOf(name) : name, value.replace(/var\((--[\w-]+)\)/g, (_, variable: string) => `var(${nameOf(variable)})`)])) }));
}

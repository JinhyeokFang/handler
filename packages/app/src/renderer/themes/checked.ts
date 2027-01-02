import { ICON_NAMES, isSoundValue, type ThemeLook, type ThemePart, type ThemeSprite } from "@handler/shared/theme-file";

export type Supports = (property: string, value: string) => boolean;

const PART_PROPERTIES: Partial<Record<keyof ThemePart, string>> = {
  slice: "border-image-slice", width: "border-image-width", outset: "border-image-outset", repeat: "border-image-repeat",
  fill: "background", hover_fill: "background", on_fill: "background",
  text: "color", text_soft: "color", on_text: "color", line: "color",
  border: "border-width", round: "border-radius", shadow: "box-shadow", height: "height", padding: "padding", margin: "margin",
  font: "font-family", size: "font-size", weight: "font-weight",
};
const SCROLLBAR_PROPERTIES: Record<string, string> = { width: "width", thumb: "background", thumb_hover: "background", track: "background", round: "border-radius", slice: "border-image-slice" };
const FACE_WEIGHT = /^(normal|bold|\d{1,4}( \d{1,4})?)$/;

export function checkedLook(look: ThemeLook, supports: Supports = (property, value) => CSS.supports(property, value)): { look: ThemeLook; wrong: string[] } {
  const wrong: string[] = [];
  const right = (path: string, property: string, value: string | null | undefined): boolean => {
    if (value === null || value === undefined || (isSoundValue(value) && supports(property, value))) return true;
    wrong.push(path);
    return false;
  };
  const kept = <T extends object>(section: string, given: T, propertyOf: (key: string) => string | undefined): T =>
    Object.fromEntries(Object.entries(given).filter(([key, value]) => {
      const property = propertyOf(key);
      return property === undefined || typeof value !== "string" || right(`${section}.${key}`, property, value);
    })) as T;
  const sprite = (path: string, given: ThemeSprite): ThemeSprite => (right(`${path}.size`, "width", given.size) ? given : { ...given, size: null });
  const sprites = (section: string, given: Record<string, ThemeSprite>) => Object.fromEntries(Object.entries(given).map(([name, each]) => [name, sprite(`${section}.${name}`, each)]));
  const color = () => "color";
  const terminalColors = look.terminal.colors;
  return {
    wrong,
    look: {
      ...look,
      colors: kept("colors", look.colors, color),
      syntax: kept("syntax", look.syntax, color),
      tokens: kept("tokens", look.tokens, (key) => key),
      fonts: { ...kept("fonts", look.fonts, () => "font-family"), faces: look.fonts.faces.filter(({ family, weight }) => FACE_WEIGHT.test(weight) && isSoundValue(family) ? true : void wrong.push("fonts.files")) },
      shape: kept("shape", look.shape, () => "box-shadow"),
      terminal: {
        ...kept("terminal", look.terminal, (key) => (key === "font" ? "font-family" : "color")),
        ...(terminalColors ? { colors: terminalColors.every((each) => right("terminal.colors", "color", each)) ? terminalColors : undefined } : {}),
      },
      backgrounds: Object.fromEntries(Object.entries(look.backgrounds).map(([name, layers]) => [
        name,
        layers.flatMap((layer) => {
          const at = `backgrounds.${name}`;
          const next = {
            ...layer,
            color: right(`${at}.color`, "color", layer.color) ? layer.color : null,
            size: right(`${at}.size`, "background-size", layer.size) ? layer.size : null,
            repeat: right(`${at}.repeat`, "background-repeat", layer.repeat) ? layer.repeat : null,
            position: right(`${at}.position`, "background-position", layer.position) ? layer.position : null,
          };
          return next.image || next.color ? [next] : [];
        }),
      ])),
      parts: Object.fromEntries(Object.entries(look.parts).map(([name, part]) => [name, kept(`parts.${name}`, part, (key) => PART_PROPERTIES[key as keyof ThemePart])])),
      icons: sprites("icons", Object.fromEntries(Object.entries(look.icons).filter(([name]) => (ICON_NAMES as readonly string[]).includes(name) || void wrong.push(`icons.${name}`)))),
      status: sprites("status", look.status),
      scrollbar: kept("scrollbar", look.scrollbar, (key) => SCROLLBAR_PROPERTIES[key]),
      title_bar: kept("title_bar", look.title_bar, color),
      motion: look.motion.press !== undefined && !right("motion.press", "translate", `0 ${look.motion.press}`) ? { ...look.motion, press: undefined } : look.motion,
      stage: {
        ...kept("stage", look.stage, (key) => (key === "color" ? "color" : key === "tile" ? "background-size" : undefined)),
        ...(look.stage.actors ? { actors: sprites("stage.actors", look.stage.actors) } : {}),
      },
    },
  };
}

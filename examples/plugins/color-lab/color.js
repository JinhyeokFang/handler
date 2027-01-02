const clamp = (value) => Math.min(1, Math.max(0, value));
const toLinear = (value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
const toGamma = (value) => (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

export function parseHex(text) {
  const found = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text.trim())?.[1];
  if (!found) return null;
  return `#${found.length === 3 ? [...found].map((digit) => digit + digit).join("") : found}`.toLowerCase();
}

const linearOf = (hex) => [1, 3, 5].map((at) => toLinear(parseInt(hex.slice(at, at + 2), 16) / 255));

export function toOklch(hex) {
  const [r, g, b] = linearOf(hex);
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  const light = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const blue = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;
  return { light, chroma: Math.hypot(a, blue), hue: Math.atan2(blue, a) };
}

function rgbOf({ light, chroma, hue }) {
  const a = chroma * Math.cos(hue);
  const b = chroma * Math.sin(hue);
  const l = (light + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (light - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (light - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s, -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s, -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s];
}

export function toHex(color) {
  let { chroma } = color;
  while (chroma > 0.001 && rgbOf({ ...color, chroma }).some((value) => value < -0.001 || value > 1.001)) chroma *= 0.97;
  return `#${rgbOf({ ...color, chroma }).map((value) => Math.round(toGamma(clamp(value)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

export function paletteOf(hex) {
  const { chroma, hue } = toOklch(hex);
  const steps = [0.97, 0.93, 0.87, 0.79, 0.7, 0.61, 0.52, 0.43, 0.34, 0.25];
  return steps.map((light, at) => ({ step: (at + 1) * 100, hex: toHex({ light, hue, chroma: chroma * Math.sin(Math.PI * (0.15 + 0.08 * at)) ** 0.6 }) }));
}

export function contrast(one, two) {
  const [low, high] = [one, two]
    .map((hex) => {
      const [r, g, b] = linearOf(hex);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    })
    .sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

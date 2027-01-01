import { BLOCKS } from "./world.js";

const PIXELS = 16;
export const LAYERS = ["grass_top", "grass_side", "dirt", "stone", "log_top", "log_side", "leaves", "planks", "brick", "frame"];

const COLORS = {
  grass_top: [96, 160, 72],
  grass_side: [122, 88, 58],
  dirt: [122, 88, 58],
  stone: [128, 130, 136],
  log_top: [170, 134, 84],
  log_side: [98, 74, 48],
  leaves: [62, 120, 58],
  planks: [184, 142, 88],
  brick: [158, 76, 62],
  frame: [38, 40, 48],
};

function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}

function shade(name, x, y) {
  if (name === "grass_side") return y < 3 + ((x * 7) % 3) ? "grass" : 0;
  if (name === "log_top") return Math.floor(Math.hypot(x - 7.5, y - 7.5)) % 3 === 0 ? -26 : 0;
  if (name === "log_side") return x % 4 === 0 ? -26 : x % 4 === 2 ? 10 : 0;
  if (name === "planks") return y % 4 === 3 || (x === (y < 8 ? 5 : 11) && y % 8 < 4) ? -48 : 0;
  if (name === "brick") return y % 4 === 3 || (x + (Math.floor(y / 4) % 2) * 4) % 8 === 7 ? 62 : 0;
  if (name === "frame") return x === 0 || y === 0 ? 20 : x === 15 || y === 15 ? -14 : 0;
  return 0;
}

export function drawTile(name) {
  const data = new Uint8ClampedArray(PIXELS * PIXELS * 4);
  const next = random(LAYERS.indexOf(name) * 977 + 31);
  const rough = { leaves: 46, stone: 22, frame: 5, planks: 14 }[name] ?? 26;
  for (let y = 0; y < PIXELS; y += 1) {
    for (let x = 0; x < PIXELS; x += 1) {
      const tone = shade(name, x, y);
      const color = tone === "grass" ? COLORS.grass_top : COLORS[name];
      const change = (tone === "grass" ? 0 : tone) + (next() - 0.5) * rough;
      data.set([...color.map((part) => part + change), 255], (y * PIXELS + x) * 4);
    }
  }
  return new ImageData(data, PIXELS, PIXELS);
}

export function layerOf(id, face) {
  const name = BLOCKS[id];
  if (name === "grass") return LAYERS.indexOf(face === "up" ? "grass_top" : face === "down" ? "dirt" : "grass_side");
  if (name === "log") return LAYERS.indexOf(face === "up" || face === "down" ? "log_top" : "log_side");
  return LAYERS.indexOf(name);
}

export function iconOf(name) {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = PIXELS;
  canvas.getContext("2d").putImageData(drawTile(name === "log" ? "log_side" : name), 0, 0);
  return canvas;
}

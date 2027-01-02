import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Canvas } from "./canvas.mjs";
import { makeFont } from "./font.mjs";
import { frames } from "./frames.mjs";
import { ICONS, INK, STATUS } from "./icons.mjs";
import { sounds } from "./sound.mjs";
import { world } from "./world.mjs";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const put = (folder, name, bytes) => {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, name), bytes);
};

for (const [name, canvas] of Object.entries({ ...frames(), ...world() })) put("images", `${name}.png`, canvas.png());
for (const [name, rows] of Object.entries(ICONS)) put("icons", `${name}.png`, new Canvas(12, 12).paint(0, 0, rows, INK).png());
for (const [name, shots] of Object.entries(STATUS)) {
  const strip = new Canvas(12 * shots.length, 12);
  shots.forEach((rows, at) => strip.paint(at * 12, 0, rows, INK));
  put("icons", `status-${name}.png`, strip.png());
}
for (const [name, bytes] of Object.entries(sounds())) put("sounds", `${name}.wav`, bytes);
put("fonts", "quest-dots.woff", makeFont("Quest Dots"));

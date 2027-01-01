import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { root } from "../node-bundle.mjs";

const SIZES = [16, 24, 32, 48, 64, 128, 256];
const assets = join(root, "packages", "app", "assets");
const made = mkdtempSync(join(tmpdir(), "handler-ico-"));
const pictures = SIZES.map((size) => {
  const file = join(made, `${size}.png`);
  execFileSync("/usr/bin/sips", ["-z", String(size), String(size), join(assets, "icon.png"), "--out", file], { stdio: "ignore" });
  return { size, bytes: readFileSync(file) };
});
const header = Buffer.alloc(6 + 16 * pictures.length);
header.writeUInt16LE(1, 2);
header.writeUInt16LE(pictures.length, 4);
let at = header.length;
pictures.forEach(({ size, bytes }, index) => {
  const entry = 6 + 16 * index;
  header.writeUInt8(size % 256, entry);
  header.writeUInt8(size % 256, entry + 1);
  header.writeUInt16LE(1, entry + 4);
  header.writeUInt16LE(32, entry + 6);
  header.writeUInt32LE(bytes.length, entry + 8);
  header.writeUInt32LE(at, entry + 12);
  at += bytes.length;
});
writeFileSync(join(assets, "icon.ico"), Buffer.concat([header, ...pictures.map(({ bytes }) => bytes)]));

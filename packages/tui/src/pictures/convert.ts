import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { os, type Os } from "@handler/shared";
import { pictureSize } from "@handler/shared/talk/picture-size";

export type Format = "png" | "jpeg" | "gif" | "webp";

const WAIT_MS = 15_000;
const MOST_PIXELS = 100_000_000;
const DEMUXER: Record<Format, string> = { png: "png_pipe", jpeg: "jpeg_pipe", gif: "gif", webp: "webp_pipe" };
const run = promisify(execFile);

export function formatOf(bytes: Buffer): Format | null {
  const head = bytes.toString("latin1", 0, 12);
  if (head.startsWith("\x89PNG\r\n\x1a\n")) return "png";
  if (head.startsWith("\xff\xd8\xff")) return "jpeg";
  if (/^GIF8[79]a/.test(head)) return "gif";
  return head.startsWith("RIFF") && head.endsWith("WEBP") ? "webp" : null;
}

export function converters(name: Os["name"], format: Format, from: string, to: string): [string, string[]][] {
  if (name === "macos") return [["/usr/bin/sips", ["-s", "format", "png", from, "--out", to]]];
  if (name === "windows") return [];
  const magick = [`${format}:${from}[0]`, `png:${to}`];
  return [
    ["magick", magick],
    ["convert", magick],
    ["ffmpeg", ["-v", "error", "-nostdin", "-y", "-protocol_whitelist", "file", "-f", DEMUXER[format], "-i", `file:${from}`, "-frames:v", "1", "-c:v", "png", "-f", "image2", "-update", "1", `file:${to}`]],
  ];
}

export async function toPng(data: string): Promise<string | null> {
  const bytes = Buffer.from(data, "base64");
  const format = formatOf(bytes);
  const size = format && pictureSize(data);
  if (!format || !size || size.width * size.height > MOST_PIXELS) return null;
  const dir = await mkdtemp(join(tmpdir(), "handler-picture-"));
  try {
    const [from, to] = [join(dir, `from.${format}`), join(dir, "to.png")];
    await writeFile(from, bytes, { mode: 0o600 });
    for (const [program, args] of converters(os.name, format, from, to)) {
      const file = os.findProgram(program);
      if (!file) continue;
      const made = await run(file, args, { timeout: WAIT_MS, cwd: dir }).then(() => readFile(to)).catch(() => null);
      if (made && formatOf(made) === "png") return made.toString("base64");
    }
    return null;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

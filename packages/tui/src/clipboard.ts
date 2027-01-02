import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { isAbsolute } from "node:path";
import { fileURLToPath } from "node:url";
import { os } from "@handler/shared";

export const MOST_IMAGE_BYTES = 16 * 1024 * 1024;
const WAIT_MS = 10_000;
const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", bmp: "image/bmp" };

export interface PastedImage {
  extension: string;
  media_type: string;
  data: string;
}

function output(file: string, args: string[]): Promise<Buffer | null> {
  return new Promise((resolve) => {
    execFile(file, args, { encoding: "buffer", timeout: WAIT_MS, maxBuffer: MOST_IMAGE_BYTES * 2 + 1024, windowsHide: true }, (error, stdout) => resolve(error ? null : stdout));
  });
}

function asImage(bytes: Buffer | null, extension = "png"): PastedImage | null {
  return bytes && bytes.length > 0 && bytes.length <= MOST_IMAGE_BYTES ? { extension, media_type: TYPES[extension]!, data: bytes.toString("base64") } : null;
}

async function onMac(): Promise<Buffer | null> {
  const said = await output("/usr/bin/osascript", ["-e", "get the clipboard as «class PNGf»"]);
  const hex = /«data PNGf([0-9A-F]+)»/.exec(said?.toString("latin1").replace(/\u00c2(?=[\u00ab\u00bb])/g, "") ?? "")?.[1];
  return hex ? Buffer.from(hex, "hex") : null;
}

async function onLinux(env: NodeJS.ProcessEnv): Promise<Buffer | null> {
  const wayland = env.WAYLAND_DISPLAY ? os.findProgram("wl-paste", env) : null;
  const bytes = wayland ? await output(wayland, ["--no-newline", "--type", "image/png"]) : null;
  const xclip = !bytes && env.DISPLAY ? os.findProgram("xclip", env) : null;
  return xclip ? output(xclip, ["-selection", "clipboard", "-t", "image/png", "-o"]) : bytes;
}

async function onWindows(): Promise<Buffer | null> {
  const shell = os.findProgram("powershell.exe");
  const script = "Add-Type -AssemblyName System.Windows.Forms,System.Drawing; $i=[Windows.Forms.Clipboard]::GetImage(); if($i){$m=New-Object IO.MemoryStream; $i.Save($m,[Drawing.Imaging.ImageFormat]::Png); [Convert]::ToBase64String($m.ToArray())}";
  const said = shell ? await output(shell, ["-NoProfile", "-STA", "-Command", script]) : null;
  return said ? Buffer.from(said.toString("latin1").trim(), "base64") : null;
}

export async function clipboardImage(env: NodeJS.ProcessEnv = process.env): Promise<PastedImage | null> {
  return asImage(await (os.name === "macos" ? onMac() : os.name === "windows" ? onWindows() : onLinux(env)));
}

export function droppedPath(text: string, bitmaps = false): string | null {
  const line = text.replace(/[\r\n]+$/, "");
  if (!line || /[\r\n]/.test(line)) return null;
  const quoted = /^(['"])(.*)\1$/s.exec(line)?.[2];
  const url = /^file:\/\//i.test(line) && URL.canParse(line) ? fileURLToPath(line) : null;
  const path = url ?? quoted ?? (os.name === "windows" ? line : line.replace(/\\(.)/gs, "$1"));
  const extension = extensionOf(path);
  return isAbsolute(path) && extension && (bitmaps || extension !== "bmp") ? path : null;
}

function extensionOf(path: string): string | null {
  const extension = /\.([a-z]+)$/i.exec(path)?.[1]?.toLowerCase() ?? "";
  return TYPES[extension] ? extension : null;
}

export async function droppedImage(path: string): Promise<PastedImage | null> {
  const info = await stat(path).catch(() => null);
  if (!info?.isFile() || info.size > MOST_IMAGE_BYTES) return null;
  return asImage(await readFile(path).catch(() => null), extensionOf(path)!);
}

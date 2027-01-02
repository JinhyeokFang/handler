import { execFile } from "node:child_process";
import { mkdtemp, writeFile } from "node:fs/promises";
import { basename, extname, join } from "node:path";
import { promisify } from "node:util";
import { os } from "../index.js";
import { quoted, type RanFar } from "./link.js";
import { namePath, ownAll, ownPath, type Place } from "./names.js";

export interface ActivePlace {
  workspace_id: string | null;
  tab_id: string | null;
  pane_id: string | null;
  pane_cwd: string | null;
}

const MOST_SHOWN = 20 * 1024 * 1024;
export const MOST_SENT = 100 * 1024 * 1024;
const TOO_LARGE = 4;
const SEND_MS = 10 * 60_000;
const OPENED = new Set("pdf doc docx ppt pptx xls xlsx csv tsv txt md markdown hwp hwpx epub key pages numbers png jpg jpeg gif webp heic tif tiff bmp mov mp4 m4v webm mp3 m4a wav aac caf log json yaml yml".split(" "));
const run = promisify(execFile);

export interface FarShell {
  readonly info: Place;
  run(command: string, options?: { input?: string | Buffer; timeout?: number; most?: number }): Promise<RanFar>;
}

export type Found = { path: string; folder: boolean } | null;

export async function findApart(paths: string[], places: (FarShell | null)[], cwd: string | null, cwdPlace: FarShell | null, findHere: (paths: string[], cwd: string | null) => Promise<Found[]>): Promise<Found[]> {
  const found = new Map<string, Found>();
  await Promise.all(
    [...new Set(places)].map(async (place) => {
      const own = paths.filter((_, index) => places[index] === place);
      const from = cwdPlace === place ? cwd : null;
      const answers = await (place ? findFar(place, own, from) : findHere(own, from));
      own.forEach((path, index) => found.set(path, answers[index]!));
    }),
  );
  return paths.map((path) => found.get(path) ?? null);
}

export async function findFar(far: FarShell, paths: string[], cwd: string | null): Promise<Found[]> {
  if (paths.length === 0) return [];
  const from = cwd === null ? "" : ownPath(far.info, cwd);
  const lines = [
    `cwd=${quoted(from)}`,
    `top=""; [ -n "$cwd" ] && top="$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null)"`,
    `look() { if [ -d "$1" ]; then printf 'd%s\\n' "$1"; elif [ -e "$1" ]; then printf 'f%s\\n' "$1"; else return 1; fi; }`,
    `find_one() { case "$1" in "~") look "$HOME" ;; "~/"*) look "$HOME/\${1#??}" ;; /*) look "$1" ;; *) { [ -n "$cwd" ] && look "$cwd/$1"; } || { [ -n "$top" ] && look "$top/$1"; } ;; esac || echo -; }`,
    ...paths.map((path) => `find_one ${quoted(ownPath(far.info, path).replace(/[\r\n]/g, ""))}`),
  ];
  const { code, out } = await far.run(lines.join("\n"));
  const found = out.split("\n");
  if (code === 255) return paths.map(() => null);
  return paths.map((_, index) => {
    const line = found[index] ?? "-";
    return line === "-" || line === "" ? null : { path: namePath(far.info, line.slice(1)), folder: line.startsWith("d") };
  });
}

export async function readFar(far: FarShell, path: string, most = MOST_SHOWN): Promise<Buffer | "large" | null> {
  const file = quoted(ownPath(far.info, path));
  const { code, out } = await far.run(`[ -f ${file} ] || exit 3; [ "$(wc -c < ${file})" -le ${most} ] || exit ${TOO_LARGE}; base64 < ${file}`, { timeout: SEND_MS, most: most * 1.5 + 1024 });
  if (code === TOO_LARGE) return "large";
  return code === 0 ? Buffer.from(out, "base64") : null;
}

export async function copyFar(far: FarShell, path: string, temp: string): Promise<{ path: string } | { refused: "kind" | "missing" | "large" }> {
  if (!OPENED.has(extname(path).slice(1).toLowerCase())) return { refused: "kind" };
  const bytes = await readFar(far, path, MOST_SENT);
  if (!bytes) return { refused: "missing" };
  if (bytes === "large") return { refused: "large" };
  const copy = join(await mkdtemp(join(temp, "handler-far-")), basename(path));
  await writeFile(copy, bytes, { mode: 0o600 });
  if (os.name === "windows") await writeFile(`${copy}:Zone.Identifier`, "[ZoneTransfer]\r\nZoneId=3\r\n");
  if (os.name === "macos") await run("/usr/bin/xattr", ["-w", "com.apple.quarantine", `0083;${Math.floor(Date.now() / 1000).toString(16)};Handler;`, copy]);
  return { path: copy };
}

export async function sendFar(far: FarShell, name: string, bytes: Buffer): Promise<string> {
  if (bytes.length > MOST_SENT) throw new Error(`${name}: ${Math.round(bytes.length / 1024 / 1024)} MB`);
  const plain = basename(name).replace(/[\x00-\x1f\x7f]/g, "") || "file";
  const { code, out, said } = await far.run(`umask 077; dir="$(mktemp -d "\${TMPDIR:-/tmp}/handler-XXXXXX")" && cat > "$dir/"${quoted(plain)} && printf '%s' "$dir/"${quoted(plain)}`, { input: bytes, timeout: SEND_MS });
  if (code !== 0) throw new Error(said || name);
  return namePath(far.info, out.trim());
}

export async function runFar(far: FarShell, command: string, active: ActivePlace, options: { input?: string; timeout?: number } = {}): Promise<RanFar> {
  const own = ownAll(far.info, { ...active });
  const env = { HANDLER_ACTIVE_WORKSPACE_ID: own.workspace_id, HANDLER_ACTIVE_TAB_ID: own.tab_id, HANDLER_ACTIVE_PANE_ID: own.pane_id, HANDLER_ACTIVE_PANE_CWD: own.pane_cwd };
  const lines = [...Object.entries(env).flatMap(([name, value]) => (value ? [`export ${name}=${quoted(value)}`] : [])), ...(own.pane_cwd ? [`cd ${quoted(own.pane_cwd)} 2>/dev/null`] : []), ownAll(far.info, command)];
  return far.run(lines.join("\n"), options);
}

export async function gitFar(far: FarShell, cwd: string): Promise<string | null> {
  const { code, out } = await far.run(`GIT_OPTIONAL_LOCKS=0 git -C ${quoted(ownPath(far.info, cwd))} status --porcelain=v2 --branch --untracked-files=no --ignore-submodules -- ':(top,literal).git'`);
  return code === 0 ? out : null;
}

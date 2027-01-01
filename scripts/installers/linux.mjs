import { execFileSync } from "node:child_process";
import { chmodSync, cpSync, mkdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { root } from "../node-bundle.mjs";
import { emptyFolder, fetchChecked, version } from "./stage.mjs";

const RUNTIME = {
  tag: "20251108",
  x64: { name: "runtime-x86_64", sha256: "2fca8b443c92510f1483a883f60061ad09b46b978b2631c807cd873a47ec260d" },
  arm64: { name: "runtime-aarch64", sha256: "00cbdfcf917cc6c0ff6d3347d59e0ca1f7f45a6df1a428a0d6d8a78664d87444" },
};
const DEPENDS = ["libasound2t64 | libasound2", "libatk-bridge2.0-0t64 | libatk-bridge2.0-0", "libatspi2.0-0t64 | libatspi2.0-0", "libc6 (>= 2.28)", "libcups2t64 | libcups2", "libdrm2", "libgbm1", "libgtk-3-0t64 | libgtk-3-0", "libnotify4", "libnss3", "libsecret-1-0", "libxkbcommon0", "libxtst6", "xdg-utils"];

const START = `#!/bin/sh
here=$(dirname "$(readlink -f "$0")")
[ -n "\${GTK_THEME:-}" ] || export GTK_THEME=Adwaita:dark HANDLER_DARK_MENUS=1
if [ -u "$here/chrome-sandbox" ] || unshare -Ur true 2>/dev/null; then
  exec "$here/handler-app" "$@"
fi
exec "$here/handler-app" --no-sandbox "$@"
`;

const COMMAND = `#!/bin/sh
bin_dir=$(dirname "$(readlink -f "$0")")
shown="$bin_dir"
case "$bin_dir" in
  */versions/*/resources/bin) shown="\${bin_dir%/versions/*}/current/resources/bin" ;;
esac
export HANDLER_BIN_PATH="$shown/handler"
[ "\${0##*/}" = herdr ] && export HANDLER_AS=herdr || unset HANDLER_AS
ELECTRON_RUN_AS_NODE=1 exec "$bin_dir/../../handler-app" "$bin_dir/../app/dist/cli.js" "$@"
`;

const DEB_RUNNING = `#!/bin/sh
running() {
  for dir in /proc/[0-9]*; do
    case "$(readlink "$dir/exe" 2>/dev/null)" in
      /opt/Handler/handler-app*) echo "\${dir#/proc/}" ;;
    esac
  done
}
setting() {
  tr '\\0' '\\n' <"/proc/$1/environ" 2>/dev/null | sed -n "s/^$2=//p" | head -n 1
}
for_each_daemon() {
  for pid in $(running); do
    tr '\\0' '\\n' <"/proc/$pid/cmdline" 2>/dev/null | grep -q '/dist/daemon\\.js$' || continue
    uid=$(stat -c %u "/proc/$pid") || continue
    gid=$(getent passwd "$uid" | cut -d: -f4)
    [ -n "$gid" ] || continue
    config=$(setting "$pid" HANDLER_CONFIG_DIR)
    session=$(setting "$pid" HANDLER_SESSION)
    timeout 90 setpriv --reuid "$uid" --regid "$gid" --init-groups --reset-env env \${config:+HANDLER_CONFIG_DIR="$config"} \${session:+HANDLER_SESSION="$session"} /opt/Handler/resources/bin/handler "$@" </dev/null >/dev/null 2>&1 || true
  done
}
`;

const DEB_AFTER_INSTALL = `${DEB_RUNNING}if [ "$1" = configure ] && [ -n "$2" ]; then for_each_daemon update --handoff; fi
exit 0
`;

const DEB_BEFORE_REMOVE = `${DEB_RUNNING}if [ "$1" = remove ]; then
  for_each_daemon server stop
  left=$(running)
  [ -z "$left" ] || kill $left 2>/dev/null || true
fi
exit 0
`;

const APP_RUN = `#!/bin/sh
here=$(dirname "$(readlink -f "$0")")
setup() {
  ELECTRON_RUN_AS_NODE=1 exec "$here/app/handler-app" "$here/app/resources/app/dist/setup.js" "$@"
}
case "\${1:-}" in
  --install) setup install ;;
  --remove) setup remove ;;
  *) setup install --keep-newer --start -- "$@" ;;
esac
`;

const desktop = (exec) => `[Desktop Entry]
Type=Application
Name=Handler
Comment=Run Claude Code and other coding agents side by side
Comment[ko]=Claude Code 와 여러 코딩 에이전트를 나란히 쓰기
Exec=${exec}
Icon=handler
Terminal=false
Categories=Development;
StartupWMClass=Handler
`;

export function addLinuxFiles(app) {
  writeFileSync(join(app, "handler-start"), START, { mode: 0o755 });
  writeFileSync(join(app, "resources", "handler.desktop"), desktop("handler-start"));
  return { handler: COMMAND };
}

export function buildDeb(app, file, arch, fast) {
  const tree = emptyFolder(join(dirname(file), ".deb"));
  const put = (path, text, mode = 0o644) => {
    mkdirSync(dirname(join(tree, path)), { recursive: true });
    writeFileSync(join(tree, path), text, { mode });
  };
  mkdirSync(join(tree, "opt"), { recursive: true });
  cpSync(app, join(tree, "opt", "Handler"), { recursive: true, verbatimSymlinks: true });
  chmodSync(join(tree, "opt", "Handler", "chrome-sandbox"), 0o4755);
  put("usr/share/applications/handler.desktop", desktop("/opt/Handler/handler-start"));
  mkdirSync(join(tree, "usr", "bin"), { recursive: true });
  symlinkSync("/opt/Handler/resources/bin/handler", join(tree, "usr", "bin", "handler"));
  const icons = join(tree, "usr", "share", "icons", "hicolor", "512x512", "apps");
  mkdirSync(icons, { recursive: true });
  cpSync(join(root, "packages", "app", "assets", "icon.png"), join(icons, "handler.png"));
  put("usr/share/doc/handler/copyright", readFileSync(join(root, "NOTICE"), "utf8"));
  const size = Math.ceil(Number(execFileSync("du", ["-sk", join(tree, "opt")], { encoding: "utf8" }).split("\t")[0]));
  put(
    "DEBIAN/control",
    `Package: handler\nVersion: ${version.replace("-", "~")}\nArchitecture: ${arch === "x64" ? "amd64" : "arm64"}\nMaintainer: Handler contributors <contributors@handler.invalid>\nInstalled-Size: ${size}\nDepends: ${DEPENDS.join(", ")}\nRecommends: fonts-noto-cjk, git\nSection: devel\nPriority: optional\nDescription: Run Claude Code and other coding agents side by side\n Handler keeps terminals and agent conversations running and shows them in one window.\n`,
  );
  put("DEBIAN/postinst", DEB_AFTER_INSTALL, 0o755);
  put("DEBIAN/prerm", DEB_BEFORE_REMOVE, 0o755);
  execFileSync("dpkg-deb", ["--root-owner-group", "-Zxz", ...(fast ? ["-z0"] : []), "--build", tree, file], { stdio: "inherit" });
  rmSync(tree, { recursive: true, force: true });
  return file;
}

function runtime(arch) {
  const { name, sha256 } = RUNTIME[arch];
  return fetchChecked(`https://github.com/AppImage/type2-runtime/releases/download/${RUNTIME.tag}/${name}`, sha256);
}

export async function buildAppImage(app, file, arch, fast) {
  const tree = emptyFolder(join(dirname(file), ".appdir"));
  cpSync(app, join(tree, "app"), { recursive: true, verbatimSymlinks: true });
  writeFileSync(join(tree, "AppRun"), APP_RUN, { mode: 0o755 });
  writeFileSync(join(tree, "handler.desktop"), desktop("AppRun"));
  cpSync(join(root, "packages", "app", "assets", "icon.png"), join(tree, "handler.png"));
  symlinkSync("handler.png", join(tree, ".DirIcon"));
  const packed = `${file}.squashfs`;
  execFileSync("mksquashfs", [tree, packed, "-root-owned", "-noappend", "-comp", "zstd", "-Xcompression-level", fast ? "1" : "19", "-quiet", "-no-progress"], { stdio: "inherit" });
  writeFileSync(file, await runtime(arch), { mode: 0o755 });
  execFileSync("sh", ["-c", 'cat "$1" >>"$2"', "sh", packed, file]);
  rmSync(packed);
  rmSync(tree, { recursive: true, force: true });
  if (statSync(file).size < 1024 * 1024) throw new Error(`${file} is empty`);
  return file;
}

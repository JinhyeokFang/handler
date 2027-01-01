import { execFileSync } from "node:child_process";
import { existsSync, renameSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { root } from "../node-bundle.mjs";
import { emptyFolder, version } from "./stage.mjs";

const { values: given } = parseArgs({ options: { out: { type: "string", default: join(root, "dist-release") }, arch: { type: "string", multiple: true, default: ["arm64", "x64"] } } });
if (existsSync(join(root, ".env")) || process.env.HANDLER_EXTRA_PLUGINS || process.env.HANDLER_BUNDLE_CLAUDE_SDK) throw new Error("This folder or shell adds plugins or the Agent SDK. Build release files from a clean checkout without .env, and unset HANDLER_EXTRA_PLUGINS and HANDLER_BUNDLE_CLAUDE_SDK");

const out = emptyFolder(given.out);
for (const arch of given.arch) {
  const made = join(out, `.mac-${arch}`);
  execFileSync(process.execPath, [join(root, "scripts", "package-mac.mjs"), "--arch", arch, "--out", made], { cwd: root, stdio: "inherit" });
  const app = join(made, "Handler.app");
  const name = `Handler-${version}-mac-${arch}`;
  execFileSync("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", app, join(out, `${name}.zip`)], { stdio: "inherit" });
  const disk = emptyFolder(join(made, "disk"));
  renameSync(app, join(disk, "Handler.app"));
  symlinkSync("/Applications", join(disk, "Applications"));
  execFileSync("/usr/bin/hdiutil", ["create", "-volname", "Handler", "-srcfolder", disk, "-fs", "HFS+", "-format", "ULFO", "-ov", join(out, `${name}.dmg`)], { stdio: "inherit" });
  rmSync(made, { recursive: true, force: true });
}

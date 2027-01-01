import { packager } from "@electron/packager";
import { chmodSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { addCommands, addExtraPlugins, addLicenses, emptyFolder, packagerOptions, stageApp, SYSTEMS, version } from "./installers/stage.mjs";
import { turnOffNodeDebugging } from "./installers/fuses.mjs";
import { addLinuxFiles, buildAppImage, buildDeb } from "./installers/linux.mjs";
import { addLaunchers, buildInstaller, buildZip, WINDOWS_COMMANDS } from "./installers/windows.mjs";
import { root } from "./node-bundle.mjs";

const { values: given } = parseArgs({
  options: { platform: { type: "string", default: process.platform }, arch: { type: "string", default: process.arch }, out: { type: "string", default: join(root, "dist") }, unpacked: { type: "boolean", default: false }, fast: { type: "boolean", default: false } },
});
const { platform, arch } = given;
if (!["linux", "win32"].includes(platform) || !["x64", "arm64"].includes(arch)) throw new Error(`--platform linux or win32, --arch x64 or arm64: ${platform} ${arch}`);

const out = emptyFolder(given.out);
const stage = join(out, ".stage");
await stageApp(stage, platform, arch);
const [made] = await packager({
  ...packagerOptions(stage, out, platform, arch),
  ...(platform === "win32"
    ? { executableName: "Handler", icon: join(root, "packages", "app", "assets", "icon.ico"), win32metadata: { CompanyName: "Handler contributors", FileDescription: "Handler", ProductName: "Handler", InternalName: "Handler", OriginalFilename: "Handler.exe" } }
    : { executableName: "handler-app" }),
});
rmSync(stage, { recursive: true, force: true });
const app = join(out, "app");
renameSync(made, app);
chmodSync(app, 0o755);
turnOffNodeDebugging(join(app, platform === "win32" ? "Handler.exe" : "handler-app"));
const resources = join(app, "resources");
addCommands(resources, platform === "win32" ? { handler: WINDOWS_COMMANDS, links: false } : { handler: addLinuxFiles(app) });
if (platform === "win32") addLaunchers(resources);
addLicenses(resources);
addExtraPlugins(resources);

const name = `Handler-${version}-${SYSTEMS[platform]}-${arch}`;
if (!given.unpacked) {
  const files = platform === "win32" ? [buildZip(app, join(out, `${name}.zip`)), await buildInstaller(app, join(out, `${name}.exe`), given.fast)] : [buildDeb(app, join(out, `${name}.deb`), arch, given.fast), await buildAppImage(app, join(out, `${name}.AppImage`), arch, given.fast)];
  for (const file of files) console.log(`packaged ${file}`);
}

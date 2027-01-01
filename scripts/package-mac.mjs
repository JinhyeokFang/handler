import { packager } from "@electron/packager";
import { readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { addCommands, addExtraPlugins, addLicenses, APP_NAME, emptyFolder, packagerOptions, stageApp } from "./installers/stage.mjs";
import { root } from "./node-bundle.mjs";
import { signApp } from "./signing.mjs";

const { values: given } = parseArgs({ options: { arch: { type: "string", default: process.arch }, out: { type: "string", default: join(root, "dist") } } });
const distDir = emptyFolder(given.out);
const stage = join(distDir, ".stage");

await stageApp(stage, "darwin", given.arch);

const [outPath] = await packager({
  ...packagerOptions(stage, distDir, "darwin", given.arch),
  executableName: APP_NAME,
  appBundleId: "local.handler.app",
  appCategoryType: "public.app-category.developer-tools",
  extendInfo: {
    NSLocalNetworkUsageDescription: "Programs running in Handler's terminals can connect to devices and servers on your local network.",
    NSMicrophoneUsageDescription: "Plugins that record sound use the microphone only after you start a recording.",
  },
  icon: join(root, "packages", "app", "assets", "icon.icns"),
});

const appPath = join(distDir, `${APP_NAME}.app`);
renameSync(join(outPath, `${APP_NAME}.app`), appPath);
const electronLicenses = ["LICENSE", "LICENSES.chromium.html"].map((name) => [name, readFileSync(join(outPath, name))]);
rmSync(outPath, { recursive: true, force: true });
rmSync(stage, { recursive: true, force: true });

const cliWrapper = `#!/bin/sh
self="$0"
while [ -L "$self" ]; do
  link=$(readlink "$self")
  case "$link" in
    /*) self="$link" ;;
    *) self="$(dirname "$self")/$link" ;;
  esac
done
bin_dir=$(cd "$(dirname "$self")" && pwd)
contents=$(cd "$bin_dir/../.." && pwd)
export HANDLER_BIN_PATH="$bin_dir/handler"
[ "\${0##*/}" = herdr ] && export HANDLER_AS=herdr || unset HANDLER_AS
ELECTRON_RUN_AS_NODE=1 exec "$contents/Frameworks/${APP_NAME} Helper.app/Contents/MacOS/${APP_NAME} Helper" "$contents/Resources/app/dist/cli.js" "$@"
`;
const resources = join(appPath, "Contents", "Resources");
addCommands(resources, { handler: { handler: cliWrapper } });
addLicenses(resources);
for (const [name, text] of electronLicenses) writeFileSync(join(resources, name === "LICENSE" ? "LICENSE.electron" : name), text);
addExtraPlugins(resources);
signApp(appPath);
console.log(`packaged ${appPath}`);

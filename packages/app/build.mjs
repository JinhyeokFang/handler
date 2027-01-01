import { build } from "esbuild";
import { copyFile, cp, glob, mkdir, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { approvalCss } from "./approval-css-plugin.mjs";
import { locales, localesDir } from "./locales-plugin.mjs";

const outdir = fileURLToPath(new URL("./dist/", import.meta.url));
await mkdir(outdir, { recursive: true });
await Promise.all([
  build({
    entryPoints: ["src/main/main.ts"],
    outfile: `${outdir}main.js`,
    bundle: true,
    platform: "node",
    format: "esm",
    target: "node22",
    external: ["electron"],
    sourcemap: true,
  }),
  build({
    entryPoints: { window: "src/preload/window.ts" },
    outdir,
    outExtension: { ".js": ".cjs" },
    bundle: true,
    platform: "node",
    format: "cjs",
    target: "node22",
    external: ["electron"],
    sourcemap: true,
  }),
  build({
    entryPoints: ["src/renderer/app.ts"],
    outfile: `${outdir}renderer.js`,
    bundle: true,
    platform: "browser",
    format: "iife",
    external: ["font-finder", "util"],
    target: "chrome130",
    sourcemap: true,
    loader: { ".css": "css" },
    plugins: [locales, approvalCss],
  }),
]);
const { metafile } = await build({ entryPoints: ["src/renderer/plugin-parts.ts"], bundle: true, platform: "browser", format: "esm", external: ["font-finder", "util"], loader: { ".css": "empty" }, plugins: [locales, approvalCss], write: false, metafile: true, outdir });
const parts = Object.values(metafile.outputs).find(({ entryPoint }) => entryPoint)?.exports ?? [];
await writeFile(`${outdir}plugin-app.js`, `export const { ${parts.join(", ")} } = globalThis.handlerApp;\n`);
const tests = await Array.fromAsync(glob("src/**/*.test.ts"));
await rm(`${outdir}test`, { recursive: true, force: true });
await build({ entryPoints: tests, outdir: `${outdir}test`, outbase: "src", bundle: true, platform: "node", format: "esm", target: "node24", inject: ["src/test-language.ts"], plugins: [locales, approvalCss], banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' } });
await copyFile("src/renderer/index.html", `${outdir}index.html`);
await rm(`${outdir}locales`, { recursive: true, force: true });
await cp(localesDir, `${outdir}locales`, { recursive: true });

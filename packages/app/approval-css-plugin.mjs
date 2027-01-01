import { build as bundle } from "esbuild";
import { fileURLToPath } from "node:url";

const entry = fileURLToPath(new URL("./src/renderer/approval.css", import.meta.url));

export const approvalCss = {
  name: "approval-css",
  setup(build) {
    build.onResolve({ filter: /^handler:approval-css$/ }, () => ({ path: "approval-css", namespace: "approval-css" }));
    build.onLoad({ filter: /.*/, namespace: "approval-css" }, async () => {
      const { outputFiles } = await bundle({ entryPoints: [entry], bundle: true, minify: true, write: false, target: "chrome130" });
      return { loader: "text", contents: outputFiles[0].text };
    });
  },
};

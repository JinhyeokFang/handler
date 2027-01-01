import { glob } from "node:fs/promises";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";

export const localesDir = fileURLToPath(new URL("../shared/src/locales/", import.meta.url));

export const locales = {
  name: "locales",
  setup(build) {
    build.onResolve({ filter: /^handler:locales$/ }, () => ({ path: "locales", namespace: "locales" }));
    build.onLoad({ filter: /.*/, namespace: "locales" }, async () => {
      const names = (await Array.fromAsync(glob(`${localesDir}*.json`))).map((file) => basename(file, ".json")).sort();
      const imports = names.map((name, index) => `import messages${index} from "./${name}.json";`);
      return { resolveDir: localesDir, contents: `${imports.join("\n")}\nexport default { ${names.map((name, index) => `${JSON.stringify(name)}: messages${index}`).join(", ")} };` };
    });
  },
};

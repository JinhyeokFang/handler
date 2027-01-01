import { existsSync } from "node:fs";
import { resolve } from "node:path";

const USAGE = "usage: handler slides <file.md>";

export async function run(args, cli) {
  if (args.length !== 1 || args[0] === "--help") {
    cli.err(USAGE);
    return args[0] === "--help" ? 0 : 2;
  }
  const path = resolve(args[0]);
  if (!existsSync(path)) {
    cli.err(`${path} doesn't exist`);
    return 1;
  }
  await cli.request("plugin.pane.open", { plugin_id: "example.slides", entrypoint: "deck", placement: "tab", params: { path }, focus: true });
  return 0;
}

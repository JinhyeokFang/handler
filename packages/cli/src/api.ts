import { writeFileSync } from "node:fs";
import { err, out, outRaw, printMethodResponse, readAsset } from "./common.js";

export async function runApiCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case undefined:
      printApiHelp();
      return 2;
    case "schema":
      return apiSchema(rest);
    case "snapshot":
      if (rest.length > 0) {
        err("usage: handler api snapshot");
        return 2;
      }
      return printMethodResponse("cli:api:snapshot", "session.snapshot");
    case "help":
    case "--help":
    case "-h":
      printApiHelp();
      return 0;
    default:
      printApiHelp();
      return 2;
  }
}

function apiSchema(args: string[]): number {
  const schema = readAsset("api-schema.json");
  if (args.length === 0) {
    const value = JSON.parse(schema) as { protocol: number; schema_version: number; schemas: Record<string, unknown> };
    outRaw(
      `Handler API schema\nprotocol: ${value.protocol}\nschema_version: ${value.schema_version}\nschemas: ${Object.keys(value.schemas).sort().join(", ")}\n\nUse \`handler api schema --json\` to print the full schema.\nUse \`handler api schema --output PATH\` to write it to a file.\n`,
    );
    return 0;
  }
  if (args.length === 1 && args[0] === "--json") {
    outRaw(schema);
    return 0;
  }
  if (args.length === 2 && args[0] === "--output") {
    writeFileSync(args[1]!, schema);
    out(`wrote API schema to ${args[1]}`);
    return 0;
  }
  if (args.length === 1 && args[0] === "--output") {
    err("missing value for --output");
    return 2;
  }
  if (args.length === 1 && ["help", "--help", "-h"].includes(args[0]!)) {
    err("usage: handler api schema [--json | --output PATH]");
    return 0;
  }
  if (args.length === 1 && args[0]!.startsWith("-")) {
    err(`unknown option: ${args[0]}`);
    return 2;
  }
  err("usage: handler api schema [--json | --output PATH]");
  return 2;
}

function printApiHelp(): void {
  err("handler api commands:");
  err("  handler api snapshot");
  err("  handler api schema [--json | --output PATH]");
}

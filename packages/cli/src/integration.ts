import { err, out } from "./common.js";

const TARGETS = "pi|omp|claude|codex|copilot|devin|droid|kimi|opencode|kilo|hermes|qodercli|qwen|letta|cursor|mastracode|grok";
const SUPPORTED = ["pi", "omp", "claude", "codex", "copilot", "devin", "droid", "kimi", "opencode", "kilo", "hermes", "qodercli", "qwen", "letta", "cursor", "mastracode", "antigravity-cli", "grok"];

interface Status {
  target: string;
  label: string;
  state: "not_installed" | "current" | "outdated";
  installedVersion: number | null;
  expectedVersion: number;
  path: string;
  experimental: boolean;
}

interface IntegrationModule {
  integrationStatuses(): Status[];
  integrationInstall(target: string): { messages: string[] };
  integrationUninstall(target: string): { messages: string[] };
}

async function integration(): Promise<IntegrationModule> {
  return (await import("@handler/daemon/agent/integration")) as unknown as IntegrationModule;
}

function describe(status: Status): string {
  const version = status.installedVersion === null ? "legacy" : `v${status.installedVersion}`;
  if (status.state === "not_installed") return "not installed";
  if (status.state === "current") return `current (${version})`;
  if (status.installedVersion !== null && status.installedVersion >= status.expectedVersion) return `needs repair (${version})`;
  return `outdated (${version} < v${status.expectedVersion})`;
}

function parseTarget(args: string[], action: string): string | null {
  if (args.length !== 1) {
    err(`usage: handler integration ${action} <${TARGETS}>`);
    return null;
  }
  const target = args[0]!;
  if (!SUPPORTED.includes(target) && target !== "antigravity_cli") {
    err(`unknown integration target: ${target}`);
    err(`currently supported: ${SUPPORTED.join(", ")}`);
    return null;
  }
  return target === "antigravity-cli" ? "antigravity_cli" : target;
}

export async function runIntegrationCommand(args: string[]): Promise<number> {
  const rest = args.slice(1);
  switch (args[0]) {
    case "status": {
      if (rest.length === 1 && rest[0] === "--outdated-only") {
        const commands = (await integration()).integrationStatuses().filter((s) => s.state === "outdated" && !s.experimental).map((s) => `handler integration install ${s.label}`);
        if (commands.length > 0) err(`installed Handler integrations need updating; run ${commands.length > 1 ? `${commands.slice(0, -1).join(", ")} and ${commands.at(-1)}` : commands[0]}.`);
        return 0;
      }
      if (rest.length > 0) {
        err("usage: handler integration status [--outdated-only]");
        return 2;
      }
      for (const status of (await integration()).integrationStatuses()) out(`${status.label}${status.experimental ? " (experimental)" : ""}: ${describe(status)} (${status.path})`);
      return 0;
    }
    case "install":
    case "uninstall": {
      const target = parseTarget(rest, args[0]);
      if (target === null) return 2;
      try {
        const module = await integration();
        const result = args[0] === "install" ? module.integrationInstall(target) : module.integrationUninstall(target);
        for (const message of result.messages) out(message);
        return 0;
      } catch (e) {
        err((e as Error).message);
        return 1;
      }
    }
    case "help":
    case "--help":
    case "-h":
      printIntegrationHelp();
      return 0;
    default:
      printIntegrationHelp();
      return 2;
  }
}

function printIntegrationHelp(): void {
  err("handler integration commands:");
  for (const action of ["install", "uninstall"]) for (const target of SUPPORTED) err(`  handler integration ${action} ${target}`);
  err("  handler integration status [--outdated-only]");
}

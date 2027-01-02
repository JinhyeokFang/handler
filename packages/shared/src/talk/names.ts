import { tr } from "../i18n.js";
import { shortenHome, withinFolder } from "./home.js";

export function relativePath(path: string, cwd: string | null): string {
  if (!path) return "";
  return (cwd ? withinFolder(path, cwd) : null) ?? shortenHome(path);
}

export function toolDisplayName(name: string): string {
  if (name.startsWith("mcp__")) {
    const parts = name.split("__");
    return `${parts[1] ?? ""} - ${parts.slice(2).join("__")} (MCP)`;
  }
  if (name === "Task") return "Agent";
  if (name === "Plan") return tr("chat.plan_step");
  return name;
}

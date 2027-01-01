import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { configDir } from "./paths.js";

export const MACHINE_CATALOG_VERSION = 1;

export interface SavedMachine {
  id: string;
  label: string;
  target: string;
  session: string;
  enabled: boolean;
}

export interface MachineCatalog {
  version: number;
  ssh: SavedMachine[];
  selected_profile: string | null;
}

export interface MachineState extends SavedMachine {
  place: string;
  program: "handler" | "herdr" | null;
  status: "checking" | "reachable" | "reconnecting" | "auth required" | "error";
  error: string | null;
}

export function machineCatalogPath(): string {
  return join(configDir(), "endpoints.json");
}

export function readMachineCatalog(): MachineCatalog {
  const path = machineCatalogPath();
  if (!existsSync(path)) return { version: MACHINE_CATALOG_VERSION, ssh: [], selected_profile: null };
  const parsed = JSON.parse(readFileSync(path, "utf8")) as Partial<MachineCatalog>;
  if (parsed.version !== MACHINE_CATALOG_VERSION) throw new Error(`unsupported endpoint catalog version ${String(parsed.version)}; expected ${MACHINE_CATALOG_VERSION}`);
  return { version: MACHINE_CATALOG_VERSION, ssh: parsed.ssh ?? [], selected_profile: parsed.selected_profile ?? null };
}

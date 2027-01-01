import { bridge } from "../bridge.js";

export interface Integration {
  target: string;
  label?: string;
  state: "current" | "outdated" | "available" | "missing";
}

export async function loadIntegrations(): Promise<Integration[]> {
  const { integrations = [] } = (await bridge.request("integration.list")) as unknown as { integrations?: { target: string; label?: string; state: string; available?: boolean }[] };
  return integrations.map(({ target, label, state, available }) => ({ target, label, state: state === "current" || state === "outdated" ? state : available ? "available" : "missing" }));
}

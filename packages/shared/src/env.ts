const PREFIX = "HANDLER_";
export const HERDR_ENV_PREFIX = "HERDR_";

const HERDR_ENV_NAMES = [
  "ENV",
  "SOCKET_PATH",
  "BIN_PATH",
  "WORKSPACE_ID",
  "TAB_ID",
  "PANE_ID",
  "ACTIVE_WORKSPACE_ID",
  "ACTIVE_TAB_ID",
  "ACTIVE_PANE_ID",
  "ACTIVE_PANE_CWD",
  "PLUGIN_ID",
  "PLUGIN_ROOT",
  "PLUGIN_CONFIG_DIR",
  "PLUGIN_STATE_DIR",
  "PLUGIN_CONTEXT_JSON",
  "PLUGIN_ACTION_ID",
  "PLUGIN_EVENT",
  "PLUGIN_EVENT_JSON",
  "PLUGIN_ENTRYPOINT_ID",
  "PLUGIN_CLICKED_URL",
  "PLUGIN_LINK_HANDLER_ID",
];

export type Environment = Record<string, string | undefined>;

export function readEnv(name: string, env: Environment = process.env): string | undefined {
  return env[PREFIX + name];
}

export function setEnv(env: Environment, name: string, value: string): void {
  env[PREFIX + name] = value;
}

export function dropEnv(env: Environment, name: string): void {
  delete env[PREFIX + name];
}

export function mirrorHerdrEnv(env: Environment): void {
  for (const name of HERDR_ENV_NAMES) {
    const value = env[PREFIX + name];
    if (value !== undefined) env[HERDR_ENV_PREFIX + name] = value;
  }
}

export function envName(key: string): string | null {
  return key.startsWith(PREFIX) ? key.slice(PREFIX.length) : null;
}

export const TEAM_COLORS = {
  red: "#ff6961",
  orange: "#ffb340",
  yellow: "#ffd426",
  green: "#4cd964",
  teal: "#5de6ff",
  blue: "#5ea9ff",
  purple: "#c58fff",
  pink: "#ff7eb6",
} as const;

export interface TeamSettings {
  color?: string;
  icon?: string;
  cwd?: string;
  model?: string;
  effort?: "low" | "medium" | "high" | "xhigh" | "max";
  permission_mode?: "default" | "acceptEdits" | "bypassPermissions" | "plan" | "dontAsk" | "auto";
  instructions?: string;
  muted?: boolean;
  theme?: string[];
}

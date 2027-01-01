import type { Daemon } from "../daemon.js";
import { registerCleanupMethods } from "./cleanup.js";
import { registerClosedTabMethods } from "./closed.js";
import { registerCopyMethods } from "./copy.js";
import { installAgentTracker } from "../agent/methods.js";
import { registerExtMethods } from "../ext/register.js";
import { registerImportMethods } from "../import/methods.js";
import { registerPluginMethods } from "../plugins/index.js";
import { registerEventMethods } from "./events.js";
import { registerLayoutMethods } from "./layouts.js";
import { registerPaneMethods } from "./panes.js";
import { registerServerMethods } from "./server.js";
import { registerSideMethods } from "./side.js";
import { registerTabMethods } from "./tabs.js";
import { registerWorkspaceMethods } from "./workspaces.js";
import { registerWorktreeMethods } from "./worktrees.js";

export function registerAllMethods(daemon: Daemon): void {
  registerServerMethods(daemon);
  registerWorkspaceMethods(daemon);
  registerWorktreeMethods(daemon);
  registerTabMethods(daemon);
  registerPaneMethods(daemon);
  registerSideMethods(daemon);
  registerLayoutMethods(daemon);
  registerEventMethods(daemon);
  registerCopyMethods(daemon);
  registerCleanupMethods(daemon);
  registerClosedTabMethods(daemon);
  registerExtMethods(daemon);
  registerPluginMethods(daemon);
  registerImportMethods(daemon);
  installAgentTracker(daemon);
}

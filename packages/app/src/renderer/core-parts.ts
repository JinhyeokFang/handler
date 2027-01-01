import type { PluginActivate } from "@handler/shared/plugin-api";
import { activate as search } from "./search-part.js";
import { activate as side } from "./side/index.js";

export const CORE_PARTS: Record<string, PluginActivate> = { "handler.side": side, "handler.search": search };

import { tr } from "@handler/shared/i18n";
import type { LinkInfo } from "@handler/shared/agent-link";

export type * from "@handler/shared/agent-link";

export function emptyInfo(): LinkInfo {
  return { sessionId: null, title: null, model: null, effort: null, mode: null, turnMode: null, models: [], efforts: [], modes: [], commands: [], planMode: null, images: false, resumes: false };
}

export class LoginNeeded extends Error {
  constructor(name: string, command: string | null) {
    super(command ? tr("agent.not_signed_in_run", { agent: name, command }) : tr("agent.not_signed_in", { agent: name }));
  }
}

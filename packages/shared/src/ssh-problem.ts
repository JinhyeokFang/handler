import { tr } from "./i18n.js";
import type { RelayFailure } from "./ssh-relay.js";

const KNOWN = [
  [/ENOENT|ssh\S* was not found/, "app.ssh_missing"],
  [/host identification has changed/i, "app.ssh_key_changed"],
  [/host key verification failed|no \S+ host key is known/i, "app.ssh_key_unknown"],
  [/bad owner or permissions|unprotected private key file|permissions for .+ are too open/i, "app.ssh_file_permissions"],
  [/permission denied|too many authentication failures|no supported authentication/i, "app.ssh_refused"],
  [/could not resolve hostname/i, "app.ssh_no_address"],
  [/connection refused|timed out|unreachable|no route to host|kex_exchange_identification/i, "app.ssh_unreachable"],
] as const;

export function spokenBySsh(text: string): string {
  return text
    .split("\n")
    .filter((line) => !line.startsWith("** "))
    .join("\n")
    .trim();
}

const lastLine = (said: string) => spokenBySsh(said).split("\n").at(-1)!.trim();

export function sshProblem(said: string): string {
  const key = KNOWN.find(([pattern]) => pattern.test(said))?.[1];
  const reason = spokenBySsh(said).split("\n").findLast((line) => KNOWN.some(([pattern]) => pattern.test(line)));
  const last = reason?.trim() ?? lastLine(said);
  return key ? `${tr(key)} (${last})` : last;
}

export function relayProblem({ failed, said }: RelayFailure): string {
  if (failed === "perl") return tr("app.ssh_needs_perl");
  return sshProblem(said) || tr("app.far_no_answer");
}

export function cutProblem(said: string): string {
  const last = lastLine(said);
  return last ? `${tr("app.ssh_cut")} (${last})` : tr("app.ssh_cut");
}

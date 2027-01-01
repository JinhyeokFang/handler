import { execFile } from "node:child_process";
import { homedir, userInfo } from "node:os";
import { defaultConfig, hasTool, useLanguage, type HandlerConfig } from "@handler/shared";

let now: HandlerConfig = defaultConfig();
let person = userInfo().username;
const listeners = new Set<(config: HandlerConfig) => void>();

export function options(): HandlerConfig {
  return now;
}

export function setOptions(config: HandlerConfig): void {
  now = config;
  useLanguage(config.ui.language);
  void userName().then((name) => (person = name));
  for (const listener of listeners) listener(config);
}

export function onOptions(listener: (config: HandlerConfig) => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function userName(folder = homedir()): Promise<string> {
  if (now.user.name.trim()) return Promise.resolve(now.user.name.trim());
  if (!hasTool("git")) return Promise.resolve(userInfo().username);
  return new Promise((done) => execFile("git", ["-C", folder, "config", "user.name"], (_error, stdout) => done(stdout.trim() || userInfo().username)));
}

export function knownName(): string {
  return person;
}

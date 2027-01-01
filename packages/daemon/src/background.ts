import { existsSync } from "node:fs";

const SLOWERS = [
  ["/usr/sbin/taskpolicy", "-b"],
  ["/usr/bin/nice", "-n", "19"],
];

export function inBackground(command: string[]): string[] {
  const slower = SLOWERS.find(([file]) => existsSync(file!)) ?? [];
  return [...slower, ...command];
}

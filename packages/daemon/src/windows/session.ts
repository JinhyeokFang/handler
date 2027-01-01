import { native } from "./native.js";

export function withoutDesktop(): boolean {
  const session = [0];
  return native().sessionOf(process.pid, session) !== 0 && session[0] === 0;
}

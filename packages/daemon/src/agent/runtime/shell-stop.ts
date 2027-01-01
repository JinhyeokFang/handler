import type { ChildProcess } from "node:child_process";
import { os } from "@handler/shared";

const STOP_WAIT_MS = 3000;

export function stopper(child: ChildProcess, waitMs = STOP_WAIT_MS): () => void {
  let force: NodeJS.Timeout | null = null;
  const signal = (name: "SIGTERM" | "SIGKILL") => {
    if (child.pid && !os.stopTree(child.pid, name)) child.kill(name);
  };
  const kill = () => {
    signal("SIGKILL");
    child.stdout?.destroy();
    child.stderr?.destroy();
  };
  child.once("close", () => force && clearTimeout(force));
  return () => {
    if (force) return kill();
    signal("SIGTERM");
    force = setTimeout(kill, waitMs);
  };
}

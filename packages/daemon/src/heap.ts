import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";

const CHECK_MS = 60_000;
const SPARE_BYTES = 64 * 1024 * 1024;

export class HeapTrimmer {
  private readonly collect: () => void;
  private kept = 0;

  constructor(private readonly busy: () => boolean) {
    setFlagsFromString("--expose-gc");
    this.collect = runInNewContext("gc") as () => void;
    setFlagsFromString("--no-expose-gc");
  }

  start(): void {
    setInterval(() => this.check(), CHECK_MS).unref();
  }

  check(): boolean {
    if (this.used() - this.kept < SPARE_BYTES || this.busy()) return false;
    this.collect();
    this.kept = this.used();
    return true;
  }

  private used(): number {
    const { heapTotal, arrayBuffers } = process.memoryUsage();
    return heapTotal + arrayBuffers;
  }
}

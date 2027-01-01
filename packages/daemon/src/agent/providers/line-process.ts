import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { StringDecoder } from "node:string_decoder";
import { os } from "@handler/shared";
import { stopper } from "../runtime/shell-stop.js";

const ERROR_TAIL = 2000;
const LEAVE_MS = 2_000;

export interface LineEvents {
  line(record: Record<string, unknown>): void;
  broken(error: Error): void;
  exit(reason: string | null): void;
}

export class LineProcess {
  private readonly child: ChildProcessWithoutNullStreams;
  private readonly decoder = new StringDecoder("utf8");
  private readonly stop: () => void;
  private rest = "";
  private errors = "";
  private closed = false;
  private ended = false;

  constructor(command: string, args: string[], options: { cwd: string; env: Record<string, string> }, private readonly events: LineEvents) {
    const program = os.program(command, args, options.env);
    this.child = spawn(program.file, program.args, { ...options, ...program.options, stdio: ["pipe", "pipe", "pipe"], detached: true });
    this.stop = stopper(this.child);
    this.child.stdout.on("data", (data: Buffer) => this.read(this.decoder.write(data)));
    this.child.stderr.on("data", (data: Buffer) => {
      this.errors = (this.errors + data.toString("utf8")).slice(-ERROR_TAIL);
    });
    this.child.stdin.on("error", () => undefined);
    this.child.on("error", (err) => this.finish(err.message));
    this.child.on("close", (code, signal) => this.finish(this.errors.trim().split("\n").slice(-5).join("\n") || (signal ? `signal ${signal}` : `exit code ${code}`)));
  }

  get pid(): number | null {
    return this.child.pid ?? null;
  }

  write(record: unknown): void {
    if (this.closed || this.ended) return;
    this.child.stdin.write(`${JSON.stringify(record)}\n`);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.child.stdin.end();
    if (this.ended) return;
    if (os.name !== "windows") return this.stop();
    setTimeout(() => this.ended || this.stop(), LEAVE_MS).unref();
  }

  private read(text: string): void {
    this.rest += text;
    for (let at = this.rest.indexOf("\n"); at >= 0; at = this.rest.indexOf("\n")) {
      const line = this.rest.slice(0, at).trim();
      this.rest = this.rest.slice(at + 1);
      if (!line) continue;
      let record: unknown;
      try {
        record = JSON.parse(line);
      } catch {
        this.errors = `${this.errors}\n${line}`.slice(-ERROR_TAIL);
        continue;
      }
      if (this.closed || !record || typeof record !== "object") continue;
      try {
        this.events.line(record as Record<string, unknown>);
      } catch (err) {
        this.events.broken(err as Error);
      }
    }
  }

  private finish(reason: string): void {
    if (this.ended) return;
    this.ended = true;
    this.events.exit(this.closed ? null : reason);
  }
}

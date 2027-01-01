import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { StringDecoder } from "node:string_decoder";
import { appendFileSync } from "node:fs";

export type Json = Record<string, any>;

export function put(record: Json): void {
  if (process.env.FAKE_AGENT_LOG) appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify({ from: "agent", record })}\n`);
  process.stdout.write(`${JSON.stringify(record)}\n`);
}

export function listen(take: (record: Json) => void): void {
  const decoder = new StringDecoder("utf8");
  let rest = "";
  process.stdin.on("data", (data: Buffer) => {
    rest += decoder.write(data);
    for (let at = rest.indexOf("\n"); at >= 0; at = rest.indexOf("\n")) {
      const record = JSON.parse(rest.slice(0, at)) as Json;
      rest = rest.slice(at + 1);
      if (process.env.FAKE_AGENT_LOG) appendFileSync(process.env.FAKE_AGENT_LOG, `${JSON.stringify({ from: "client", record })}\n`);
      take(record);
    }
  });
  process.stdin.on("end", () => process.exit(0));
}

export class Asker {
  private readonly waiting = new Map<number, (result: Json) => void>();
  private nextId = 1000;

  constructor(private readonly marked: boolean) {}

  ask(method: string, params: Json): { id: number; answer: Promise<Json> } {
    const id = (this.nextId += 1);
    const answer = new Promise<Json>((resolve) => this.waiting.set(id, resolve));
    put({ ...(this.marked ? { jsonrpc: "2.0" } : {}), id, method, params });
    return { id, answer };
  }

  take(record: Json): boolean {
    if (record.method !== undefined) return false;
    this.waiting.get(record.id)?.(record.result ?? {});
    this.waiting.delete(record.id);
    return true;
  }
}

export class Store<T> {
  private readonly path: string;

  constructor(name: string) {
    this.path = join(process.env.FAKE_AGENT_HOME ?? homedir(), ".fake-agents", `${name}.json`);
  }

  all(): Record<string, T> {
    return existsSync(this.path) ? (JSON.parse(readFileSync(this.path, "utf8")) as Record<string, T>) : {};
  }

  save(id: string, value: T): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify({ ...this.all(), [id]: value }));
  }
}

export const pause = (ms = 15): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

export function pieces(text: string): string[] {
  return text.match(/[\s\S]{1,6}/g) ?? [];
}

import { LineProcess } from "./line-process.js";

export type RpcId = string | number;
type Params = Record<string, any>;

export const METHOD_NOT_FOUND = -32601;
export const INTERNAL_ERROR = -32603;

export class RpcError extends Error {
  constructor(
    message: string,
    readonly code: number,
    readonly data: unknown = null,
  ) {
    super(message);
  }
}

export interface RpcHandlers {
  notified(method: string, params: Params): void;
  asked(method: string, params: Params, id: RpcId): Promise<unknown>;
  broken(error: Error): void;
  exited(reason: string | null): void;
}

export interface RpcCommand {
  command: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  marked: boolean;
}

export class RpcProcess {
  private readonly process: LineProcess;
  private readonly waiting = new Map<RpcId, { resolve: (value: any) => void; reject: (err: Error) => void }>();
  private nextId = 0;

  constructor(
    private readonly options: RpcCommand,
    private readonly handlers: RpcHandlers,
  ) {
    this.process = new LineProcess(options.command, options.args, { cwd: options.cwd, env: options.env }, { line: (record) => this.receive(record), broken: (error) => this.handlers.broken(error), exit: (reason) => this.end(reason) });
  }

  get pid(): number | null {
    return this.process.pid;
  }

  request<T = Params>(method: string, params: unknown): Promise<T> {
    const id = (this.nextId += 1);
    return new Promise<T>((resolve, reject) => {
      this.waiting.set(id, { resolve, reject });
      this.write({ id, method, params });
    });
  }

  notify(method: string, params?: unknown): void {
    this.write(params === undefined ? { method } : { method, params });
  }

  close(): void {
    this.process.close();
    this.drop(new RpcError("closed", INTERNAL_ERROR));
  }

  private write(record: Params): void {
    this.process.write(this.options.marked ? { jsonrpc: "2.0", ...record } : record);
  }

  private receive(record: Params): void {
    const { id, method } = record;
    if (typeof method === "string") {
      const params = (record.params ?? {}) as Params;
      if (id === undefined || id === null) this.handlers.notified(method, params);
      else void this.answer(id, method, params);
      return;
    }
    const waiter = this.waiting.get(id);
    if (!waiter) return;
    this.waiting.delete(id);
    if (record.error) waiter.reject(new RpcError(String(record.error.message ?? "error"), Number(record.error.code ?? INTERNAL_ERROR), record.error.data ?? null));
    else waiter.resolve(record.result ?? {});
  }

  private async answer(id: RpcId, method: string, params: Params): Promise<void> {
    try {
      this.write({ id, result: await this.handlers.asked(method, params, id) });
    } catch (err) {
      this.write({ id, error: { code: err instanceof RpcError ? err.code : INTERNAL_ERROR, message: (err as Error).message } });
    }
  }

  private end(reason: string | null): void {
    this.drop(new RpcError(reason ?? "closed", INTERNAL_ERROR));
    this.handlers.exited(reason);
  }

  private drop(err: Error): void {
    const waiting = [...this.waiting.values()];
    this.waiting.clear();
    for (const { reject } of waiting) reject(err);
  }
}

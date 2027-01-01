import { ApiError } from "@handler/shared";

const CODES: Record<string, number> = { parse_error: -32700, invalid_request: -32600, unknown_method: -32601, invalid_params: -32602, internal: -32603 };

export class RpcError extends Error {
  constructor(
    readonly kind: string,
    message: string,
    readonly hint = "",
  ) {
    super(message);
  }

  toJSON(): object {
    return { code: CODES[this.kind] ?? -32000, message: this.message, data: { kind: this.kind, hint: this.hint } };
  }
}

export function rpcError(error: unknown): RpcError {
  if (error instanceof RpcError) return error;
  const { message } = error as Error;
  if (!(error instanceof ApiError)) return new RpcError("internal", message);
  if (error.code.endsWith("not_found")) return new RpcError("not_found", message);
  if (error.code.startsWith("invalid")) return new RpcError("invalid_params", message);
  return new RpcError("unavailable", message);
}

type Params = Record<string, unknown>;

const wrong = (name: string, wanted: string): RpcError => new RpcError("invalid_params", `\`${name}\` must be ${wanted}`);

export function text(params: Params, name: string): string {
  const value = params[name];
  if (typeof value !== "string") throw wrong(name, "a string");
  return value;
}

export function maybeText(params: Params, name: string): string | null {
  return params[name] === undefined || params[name] === null ? null : text(params, name);
}

export function flag(params: Params, name: string): boolean {
  const value = params[name] ?? false;
  if (typeof value !== "boolean") throw wrong(name, "a boolean");
  return value;
}

export function whole(params: Params, name: string, fallback?: number): number {
  const value = params[name] ?? fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) throw wrong(name, "a whole number");
  return value;
}

export function texts(params: Params, name: string): string[] {
  const value = params[name] ?? [];
  if (!Array.isArray(value) || !value.every((each) => typeof each === "string")) throw wrong(name, "a list of strings");
  return value;
}

export function textMap(params: Params, name: string): Record<string, string> {
  const value = params[name] ?? {};
  if (typeof value !== "object" || Array.isArray(value) || !Object.values(value as object).every((each) => typeof each === "string")) throw wrong(name, "a map of strings");
  return value as Record<string, string>;
}

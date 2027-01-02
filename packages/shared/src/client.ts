import { connect } from "node:net";
import type { Duplex } from "node:stream";
import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { StringDecoder } from "node:string_decoder";
import { apiSocketPath, clientSocketPath, socketToReach } from "./paths.js";
import type { EventEnvelope, Request, Response, ResponseResult } from "./protocol.js";
import { isErrorResponse } from "./protocol.js";
import { recordError } from "./records.js";

export class ApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export class LineReader {
  private parts: string[] = [];
  private readonly decoder = new StringDecoder("utf8");

  constructor(private readonly onLine: (line: string) => void) {}

  push(chunk: Buffer | string): void {
    const text = typeof chunk === "string" ? chunk : this.decoder.write(chunk);
    let start = 0;
    for (let newline = text.indexOf("\n"); newline >= 0; newline = text.indexOf("\n", start)) {
      this.parts.push(text.slice(start, newline));
      const line = this.parts.join("").trim();
      this.parts = [];
      start = newline + 1;
      if (line.length > 0) this.onLine(line);
    }
    if (start < text.length) this.parts.push(text.slice(start));
  }
}

export type Dial = (path: string) => Duplex;

const dialHere: Dial = (path) => connect(socketToReach(path));

export function readLines(socket: Duplex, source: string, onLine: (line: string) => void): void {
  const reader = new LineReader(onLine);
  socket.on("data", (chunk) => {
    try {
      reader.push(chunk);
    } catch (err) {
      recordError(source, err);
      socket.destroy();
    }
  });
}

export function requestResponse(
  method: string,
  params: Record<string, unknown> = {},
  id: string = randomUUID(),
  socketPath = apiSocketPath(),
  dial = dialHere,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    const socket = dial(socketPath);
    let settled = false;
    socket.on("connect", () => {
      const request: Request = { id, method, params };
      socket.write(`${JSON.stringify(request)}\n`);
    });
    readLines(socket, `answer:${method}`, (line) => {
      if (settled) return;
      const response = JSON.parse(line) as Response;
      settled = true;
      socket.end();
      resolve(response);
    });
    socket.on("error", (err) => {
      if (!settled) {
        settled = true;
        reject(err);
      }
    });
    socket.on("close", () => {
      if (!settled) {
        settled = true;
        reject(new Error("socket closed before response"));
      }
    });
  });
}

export async function requestOnce(
  method: string,
  params: Record<string, unknown> = {},
  socketPath = apiSocketPath(),
  dial = dialHere,
): Promise<ResponseResult> {
  const response = await requestResponse(method, params, randomUUID(), socketPath, dial);
  if (isErrorResponse(response)) throw new ApiError(response.error.code, response.error.message);
  return response.result;
}

export interface ClientConnectionEvents {
  event: [EventEnvelope];
  close: [];
}

export class ClientConnection extends EventEmitter<ClientConnectionEvents> {
  private readonly pending = new Map<string, { resolve: (r: ResponseResult) => void; reject: (e: Error) => void }>();
  private counter = 0;

  private constructor(private readonly socket: Duplex) {
    super();
    readLines(socket, "daemon connection", (line) => this.handleLine(line));
    socket.on("close", () => {
      for (const { reject } of this.pending.values()) reject(new Error("connection closed"));
      this.pending.clear();
      this.emit("close");
    });
    socket.on("error", () => undefined);
  }

  static open(socketPath = clientSocketPath(), dial = dialHere): Promise<ClientConnection> {
    return new Promise((resolve, reject) => {
      const socket = dial(socketPath);
      socket.once("connect", () => {
        socket.off("error", reject);
        resolve(new ClientConnection(socket));
      });
      socket.once("error", reject);
    });
  }

  request(method: string, params: Record<string, unknown> = {}): Promise<ResponseResult> {
    const id = `c${++this.counter}`;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.socket.write(`${JSON.stringify({ id, method, params } satisfies Request)}\n`);
    });
  }

  notify(method: string, params: Record<string, unknown>): void {
    const id = `n${++this.counter}`;
    this.socket.write(`${JSON.stringify({ id, method, params } satisfies Request)}\n`);
  }

  close(): void {
    this.socket.end();
  }

  private handleLine(line: string): void {
    const message = JSON.parse(line) as Response | EventEnvelope;
    if ("event" in message) {
      this.emit("event", message);
      return;
    }
    const waiter = this.pending.get(message.id);
    if (!waiter) return;
    this.pending.delete(message.id);
    if (isErrorResponse(message)) waiter.reject(new ApiError(message.error.code, message.error.message));
    else waiter.resolve(message.result);
  }
}

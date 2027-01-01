import { tr } from "./i18n.js";
import { connect, type Socket } from "node:net";
import { readLines } from "./client.js";

export interface BrowserOpen {
  tool: string;
  reason: string;
  url: string;
  guard?: boolean;
  domains?: string[];
  storage?: { origin: string; keys?: string[] }[];
  fresh?: { cookies?: string[]; storage?: boolean };
}

export interface BrowserRequest {
  method: string;
  url: string;
  headers: Record<string, string>;
  body: string;
  document: boolean;
  top: boolean;
}

export interface BrowserLogin {
  cookies: { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: "Strict" | "Lax" | "None" }[];
  origins: { origin: string; localStorage: { name: string; value: string }[] }[];
}

export type BrowserEndReason = "user" | "chrome" | "google" | "gone";

export class BrowserEnded extends Error {
  constructor(readonly reason: BrowserEndReason) {
    super(tr("browser.the_handler_browser_was_closed", { reason }));
  }
}

type Message = { type: string } & Record<string, unknown>;
type Waiter = { resolve: (value: unknown) => void; reject: (error: Error) => void };

export class HandlerBrowser {
  private readonly waiters = new Map<number, Waiter>();
  private ended: BrowserEnded | null = null;
  private asked = 0;

  constructor(
    private readonly socket: Socket,
    private readonly allow: (request: BrowserRequest) => boolean,
  ) {}

  look(selector?: string): Promise<{ url: string; visible: boolean }> {
    return this.ask({ type: "look", selector }) as Promise<{ url: string; visible: boolean }>;
  }

  take(): Promise<BrowserLogin> {
    return this.ask({ type: "take" }) as Promise<BrowserLogin>;
  }

  async go(url: string): Promise<void> {
    await this.ask({ type: "go", url });
  }

  close(): void {
    this.end("gone");
    this.socket.end();
  }

  receive(message: Message): void {
    if (message.type === "closed") this.end(message.reason as BrowserEndReason);
    else if (message.type === "request") this.answer(message);
    else if (message.type === "reply") {
      const waiter = this.waiters.get(message.id as number);
      this.waiters.delete(message.id as number);
      if (typeof message.error === "string") waiter?.reject(new Error(message.error));
      else waiter?.resolve(message.result);
    }
  }

  end(reason: BrowserEndReason): void {
    this.ended ??= new BrowserEnded(reason);
    for (const { reject } of this.waiters.values()) reject(this.ended);
    this.waiters.clear();
  }

  private answer(message: Message): void {
    let allow = false;
    try {
      allow = this.allow(message.request as BrowserRequest);
    } catch {
      allow = false;
    }
    this.send({ type: "answer", id: message.id, allow });
  }

  private ask(message: Message): Promise<unknown> {
    if (this.ended) return Promise.reject(this.ended);
    const id = ++this.asked;
    return new Promise((resolve, reject) => {
      this.waiters.set(id, { resolve, reject });
      this.send({ ...message, id });
    });
  }

  private send(message: Message): void {
    if (!this.socket.destroyed) this.socket.write(`${JSON.stringify(message)}\n`);
  }
}

export function openHandlerBrowser(path: string, open: BrowserOpen, allow: (request: BrowserRequest) => boolean = () => false, waitMs = 300_000): Promise<HandlerBrowser | null> {
  return new Promise((resolve, reject) => {
    const socket = connect(path);
    const browser = new HandlerBrowser(socket, allow);
    let settled = false;
    const settle = (finish: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      finish();
    };
    const timer = setTimeout(
      () =>
        settle(() => {
          socket.destroy();
          reject(new Error(tr("browser.another_tool_was_using_the_handler")));
        }),
      waitMs,
    );
    socket.on("connect", () => socket.write(`${JSON.stringify({ ...open, type: "open" })}\n`));
    readLines(socket, "browser connection", (line) => {
      const message = JSON.parse(line) as Message;
      if (message.type === "opened") settle(() => resolve(browser));
      else if (message.type === "error") {
        socket.end();
        settle(() => (message.code === "invalid" ? reject(new Error(String(message.message))) : resolve(null)));
      } else {
        browser.receive(message);
        if (message.type === "closed") settle(() => reject(new BrowserEnded(message.reason as BrowserEndReason)));
      }
    });
    socket.on("error", () => settle(() => resolve(null)));
    socket.on("close", () => {
      browser.end("gone");
      settle(() => resolve(null));
    });
  });
}

import { lstatSync, readlinkSync, realpathSync, renameSync, statSync, symlinkSync, unlinkSync } from "node:fs";
import { connect } from "node:net";
import { basename, dirname, isAbsolute } from "node:path";

const CHECK_INTERVAL_MS = 1_000;
const UNAVAILABLE_RETRY_MS = 5_000;

export function agentPathFor(apiSocketPath: string): string {
  return `${apiSocketPath}.agent`;
}

function fingerprint(path: string): string | null {
  try {
    const stat = statSync(path);
    if (!stat.isSocket() || stat.uid !== process.geteuid?.()) return null;
    return `${stat.dev}:${stat.ino}:${stat.mode}:${stat.ctimeMs}`;
  } catch {
    return null;
  }
}

function liveSocket(path: string): Promise<boolean> {
  if (fingerprint(path) === null) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = connect(path);
    const timer = setTimeout(() => {
      socket.destroy();
      resolve(false);
    }, 200);
    socket.once("connect", () => {
      clearTimeout(timer);
      socket.destroy();
      resolve(true);
    });
    socket.once("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
  });
}

function isSymlink(path: string): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

function linkTarget(path: string | null): string | null {
  try {
    return path ? readlinkSync(path) : null;
  } catch {
    return null;
  }
}

function samePlace(a: string, b: string): boolean {
  try {
    return basename(a) === basename(b) && realpathSync(dirname(a)) === realpathSync(dirname(b));
  } catch {
    return a === b;
  }
}

export class SshAgentRegistry {
  private readonly fallback: string | null;
  private readonly agents: { id: number; path: string }[] = [];
  private nextId = 0;
  private identity: string | null = null;
  private observed = "";
  private selected = false;
  private lastProbe = 0;
  private publishing: Promise<void> = Promise.resolve();
  private timer: NodeJS.Timeout | null = null;

  constructor(
    readonly path: string,
    inherited: string | null,
  ) {
    const inheritedPath = inherited && inherited.length > 0 ? inherited : null;
    const own = (target: string) => samePlace(target, path);
    const usable = (target: string | null) => (target && isAbsolute(target) && !own(target) && fingerprint(target) !== null ? target : null);
    this.fallback = usable(linkTarget(path)) ?? usable(inheritedPath);
  }

  get managed(): boolean {
    return this.fallback !== null || isSymlink(this.path);
  }

  async start(): Promise<void> {
    if (this.fallback !== null || isSymlink(this.path)) await this.publish();
    this.timer = setInterval(() => void this.refresh(), CHECK_INTERVAL_MS);
    this.timer.unref();
  }

  async register(path: string): Promise<() => Promise<void>> {
    if (!isAbsolute(path) || path === this.path || fingerprint(path) === null) {
      const error = new Error("SSH agent must be an absolute, user-owned socket") as Error & { code: string };
      error.code = "invalid_ssh_agent";
      throw error;
    }
    const id = this.nextId++;
    this.agents.push({ id, path });
    try {
      await this.publish();
    } catch (error) {
      this.agents.splice(this.agents.findIndex((a) => a.id === id), 1);
      throw error;
    }
    return async () => {
      const index = this.agents.findIndex((a) => a.id === id);
      if (index >= 0) this.agents.splice(index, 1);
      await this.publish().catch(() => undefined);
    };
  }

  private observe(): string {
    return [this.fallback, ...this.agents.map((a) => a.path)].map((p) => (p ? fingerprint(p) : null)).join("|");
  }

  private ensureOwned(): void {
    if (this.identity === null) return;
    const stat = lstatSync(this.path);
    if (`${stat.dev}:${stat.ino}` !== this.identity) throw new Error("SSH agent address belongs to a replacement server");
  }

  publish(): Promise<void> {
    this.publishing = this.publishing.then(async () => {
      this.ensureOwned();
      const observed = this.observe();
      this.lastProbe = Date.now();
      const unavailable = this.path.replace(/\.agent$/, ".unavailable");
      let target = unavailable;
      if (this.fallback && (await liveSocket(this.fallback))) target = this.fallback;
      else {
        for (const agent of this.agents) {
          if (await liveSocket(agent.path)) {
            target = agent.path;
            break;
          }
        }
      }
      let current: string | null = null;
      try {
        current = readlinkSync(this.path);
      } catch {
        current = null;
      }
      if (this.identity === null || current !== target) {
        const temporary = `${this.path}.${process.pid}.new`;
        symlinkSync(target, temporary);
        try {
          renameSync(temporary, this.path);
        } catch (error) {
          try {
            unlinkSync(temporary);
          } catch {
            void 0;
          }
          throw error;
        }
        const stat = lstatSync(this.path);
        this.identity = `${stat.dev}:${stat.ino}`;
      }
      this.observed = observed;
      this.selected = target !== unavailable;
    });
    return this.publishing;
  }

  private async refresh(): Promise<void> {
    if (this.identity === null) return;
    const observed = this.observe();
    const retry = !this.selected && observed.split("|").some((f) => f !== "") && Date.now() - this.lastProbe >= UNAVAILABLE_RETRY_MS;
    if (retry || observed !== this.observed) await this.publish().catch(() => undefined);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    try {
      const stat = lstatSync(this.path);
      if (`${stat.dev}:${stat.ino}` === this.identity) unlinkSync(this.path);
    } catch {
      void 0;
    }
  }
}

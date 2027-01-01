import type { Dispose } from "./plugin-api.js";

interface Service {
  owner: string;
  version: string;
  value: unknown;
}

type Listener = { service: string; version: string; told: unknown; run(value: unknown): void };

function numbers(version: string): number[] {
  const parts = version.split(".").map(Number);
  if (!/^\d+(\.\d+){0,2}$/.test(version)) throw new Error(`version must look like 1.2.0: ${version}`);
  return [parts[0]!, parts[1] ?? 0, parts[2] ?? 0];
}

export function versionFits(given: string, wanted: string): boolean {
  const [major, minor, patch] = numbers(given) as [number, number, number];
  const [wantedMajor, wantedMinor, wantedPatch] = numbers(wanted) as [number, number, number];
  return major === wantedMajor && (minor > wantedMinor || (minor === wantedMinor && patch >= wantedPatch));
}

function newest(a: Service, b: Service): number {
  const [left, right] = [numbers(a.version), numbers(b.version)];
  return right[0]! - left[0]! || right[1]! - left[1]! || right[2]! - left[2]! || a.owner.localeCompare(b.owner);
}

export class PluginServices {
  private readonly services = new Map<string, Service[]>();
  private readonly listeners = new Set<Listener>();

  constructor(private readonly failed: (owner: string, error: unknown) => void) {}

  provide(owner: string, name: string, version: string, value: unknown): Dispose {
    numbers(version);
    const service = { owner, version, value };
    this.services.set(name, [...(this.services.get(name) ?? []), service].sort(newest));
    this.tell(name);
    return () => {
      const left = (this.services.get(name) ?? []).filter((other) => other !== service);
      if (left.length > 0) this.services.set(name, left);
      else this.services.delete(name);
      this.tell(name);
    };
  }

  use(name: string, version?: string): unknown {
    return this.services.get(name)?.find((service) => version === undefined || versionFits(service.version, version))?.value ?? null;
  }

  on(owner: string, service: string, version: string, run: (value: unknown) => void): Dispose {
    const listener: Listener = {
      service,
      version,
      told: null,
      run: (value) => {
        try {
          run(value);
        } catch (error) {
          this.failed(owner, error);
        }
      },
    };
    this.listeners.add(listener);
    this.tellOne(listener);
    return () => this.listeners.delete(listener);
  }

  private tell(name: string): void {
    for (const listener of [...this.listeners]) if (listener.service === name) this.tellOne(listener);
  }

  private tellOne(listener: Listener): void {
    const now = this.use(listener.service, listener.version);
    if (now === listener.told) return;
    listener.told = now;
    listener.run(now);
  }
}

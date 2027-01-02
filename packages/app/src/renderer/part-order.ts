import type { PluginPartPlace } from "@handler/shared/plugin-api";

export interface Placed {
  owner: string;
  place: PluginPartPlace;
  order: number;
}

export function byOrder(a: Placed, b: Placed): number {
  return a.order - b.order || a.owner.localeCompare(b.owner);
}

export interface PartPlan<T extends Placed> {
  base: T | null;
  wraps: T[];
  before: T[];
  after: T[];
  start: T[];
  end: T[];
}

export function planParts<T extends Placed>(all: T[]): PartPlan<T> {
  const sorted = [...all].sort(byOrder);
  const of = (place: PluginPartPlace) => sorted.filter((one) => one.place === place);
  return { base: of("replace").at(-1) ?? null, wraps: of("wrap"), before: of("before"), after: of("after"), start: of("start"), end: of("end") };
}

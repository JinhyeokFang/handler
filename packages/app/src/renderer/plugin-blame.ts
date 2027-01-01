import { pluginIn, placeOf } from "./plugin-place.js";

interface Blame {
  owner: string;
  place: string | null;
}

const known = new WeakMap<object, Blame>();

export async function blaming<T>(owner: string, work: () => Promise<T>): Promise<T> {
  const asked = new Error();
  try {
    return await work();
  } catch (error) {
    if (typeof error === "object" && error !== null && !known.has(error)) known.set(error, { owner, place: placeOf(asked) });
    throw error;
  }
}

export function blamed(error: unknown): Blame | null {
  if (typeof error !== "object" || error === null) return null;
  const found = known.get(error);
  if (found) return found;
  const owner = error instanceof Error ? pluginIn(error.stack ?? "") : null;
  return owner === null ? null : { owner, place: placeOf(error) };
}

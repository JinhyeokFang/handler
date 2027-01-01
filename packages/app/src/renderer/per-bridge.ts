import type { HandlerBridge } from "./bridge.js";

export class PerBridge<T> {
  private known = new WeakMap<HandlerBridge, T>();

  constructor(private readonly make: (bridge: HandlerBridge) => T) {}

  of(bridge: HandlerBridge): T {
    const known = this.known.get(bridge);
    if (known !== undefined) return known;
    const made = this.make(bridge);
    this.known.set(bridge, made);
    return made;
  }

  forget(bridge?: HandlerBridge): void {
    if (bridge) this.known.delete(bridge);
    else this.known = new WeakMap();
  }
}

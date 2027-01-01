import { InterceptChains, type Link } from "@handler/shared/intercept-chain";
import type { Dispose, PluginInterceptor, PluginInterceptPoint, PluginIntercepts } from "@handler/shared/plugin-api";

const POINTS: ReadonlySet<string> = new Set<PluginInterceptPoint>(["key", "action", "message.send", "message.show", "pane.open", "notification", "menu", "request"]);
let failed: (owner: string, point: string, error: unknown) => void = (owner, point, error) => console.error(`plugin ${owner}: ${point}`, error);
const chains = new InterceptChains((owner, point, error) => failed(owner, `intercept ${point}`, error));
const changed = new Set<(point: PluginInterceptPoint) => void>();

export function onInterceptFailed(run: typeof failed): void {
  failed = run;
}

export function onInterceptsChanged(run: (point: PluginInterceptPoint) => void): Dispose {
  changed.add(run);
  return () => changed.delete(run);
}

export function addIntercept<P extends PluginInterceptPoint>(owner: string, point: P, handler: PluginInterceptor<P>, order?: number): Dispose {
  if (!POINTS.has(point)) throw new Error(`cannot intercept ${point}: use one of ${[...POINTS].join(", ")}`);
  const off = chains.add(owner, point, handler as unknown as Link["run"], order);
  for (const run of changed) run(point);
  return () => {
    off();
    for (const run of changed) run(point);
  };
}

export function intercepting(point: PluginInterceptPoint): boolean {
  return chains.has(point);
}

export function intercepted<P extends PluginInterceptPoint>(point: P, value: PluginIntercepts[P]["value"], last: (value: PluginIntercepts[P]["value"]) => PluginIntercepts[P]["answer"]): PluginIntercepts[P]["answer"] {
  return chains.run(point, value, last);
}

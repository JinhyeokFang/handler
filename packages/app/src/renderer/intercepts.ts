import { InterceptChains, type Link } from "@handler/shared/intercept-chain";
import { tr } from "@handler/shared/i18n";
import type { Dispose, PluginInterceptor, PluginInterceptPoint, PluginIntercepts } from "@handler/shared/plugin-api";
import { placeOf } from "./plugin-place.js";

const POINTS: ReadonlySet<string> = new Set<PluginInterceptPoint>(["key", "action", "message.send", "message.show", "pane.open", "notification", "menu", "request"]);
let failed: (owner: string, point: string, error: unknown, at?: string | null) => void = (owner, point, error) => console.error(`plugin ${owner}: ${point}`, error);
const chains = new InterceptChains((owner, point, error, place) => failed(owner, `intercept ${point}`, error, placeOf(error) ?? place));
const changed = new Set<(point: PluginInterceptPoint) => void>();

const ANSWERS: Partial<Record<PluginInterceptPoint, (answer: unknown) => boolean>> = {
  key: () => true,
  "message.show": (answer) => answer === undefined || typeof answer === "string",
  menu: (answer) => answer === undefined || (Array.isArray(answer) && answer.every((item) => typeof item === "object" && item !== null)),
};

function wrongFor(point: PluginInterceptPoint): ((answer: unknown) => string | null) | undefined {
  const fits = ANSWERS[point];
  if (!fits) return undefined;
  return (answer) => (answer instanceof Promise ? tr("plugins.intercept_cant_wait", { point }) : fits(answer) ? null : tr("plugins.intercept_gave_something_else", { point }));
}

export function onInterceptFailed(run: typeof failed): void {
  failed = run;
}

export function onInterceptsChanged(run: (point: PluginInterceptPoint) => void): Dispose {
  changed.add(run);
  return () => changed.delete(run);
}

export function addIntercept<P extends PluginInterceptPoint>(owner: string, point: P, handler: PluginInterceptor<P>, order?: number): Dispose {
  if (!POINTS.has(point)) throw new Error(`cannot intercept ${point}: use one of ${[...POINTS].join(", ")}`);
  const off = chains.add(owner, point, handler as unknown as Link["run"], order, placeOf(new Error()));
  for (const run of changed) run(point);
  return () => {
    off();
    for (const run of changed) run(point);
  };
}

export function intercepting(point: PluginInterceptPoint): boolean {
  return chains.has(point);
}

export function intercepted<P extends PluginInterceptPoint>(point: P, value: PluginIntercepts[P]["value"], last: (value: PluginIntercepts[P]["value"]) => PluginIntercepts[P]["answer"], from?: string): PluginIntercepts[P]["answer"] {
  return chains.run(point, value, last, { from, wrong: wrongFor(point) });
}

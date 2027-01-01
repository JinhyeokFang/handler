import { bridge } from "./bridge.js";

let screenOn = true;
const listeners = new Set<() => void>();

export function isSeen(): boolean {
  return screenOn && document.visibilityState === "visible";
}

export function onSeen(run: () => void): void {
  listeners.add(run);
}

function changed(): void {
  document.body.classList.toggle("unseen", !isSeen());
  for (const run of listeners) run();
}

function keepTime(event: AnimationEvent): void {
  if (event.animationName !== "spin" && event.animationName !== "ag-caret") return;
  for (const animation of (event.target as Element).getAnimations({ subtree: true })) {
    if ((animation as CSSAnimation).animationName === event.animationName) animation.startTime = 0;
  }
}

export function initSeen(): void {
  document.addEventListener("visibilitychange", changed);
  document.addEventListener("animationstart", keepTime);
  bridge.onSeen((on) => {
    if (on === screenOn) return;
    screenOn = on;
    changed();
  });
}

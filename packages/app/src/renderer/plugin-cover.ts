export type Hider = { plugin: string } | "theme" | null;

let run: (hider: Hider) => void = () => undefined;

export function setPluginCovers(value: typeof run): void {
  run = value;
}

export function onPluginCovers(hider: Hider): void {
  run(hider);
}

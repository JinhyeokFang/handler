import { tr } from "@handler/shared/i18n";
import type { PaneInfo } from "@handler/shared";
import type { ThemeStage } from "@handler/shared/theme-file";
import { bridge } from "../bridge.js";
import { h } from "../layers.js";
import { store } from "../store.js";
import { spriteStyle } from "./compile.js";

const MOST = 14;
const FIRST: Record<string, number> = { blocked: 0, working: 1 };
const STATES: Record<string, string> = { working: "working", blocked: "waiting", done: "done", idle: "idle" };

interface Actor {
  element: HTMLElement;
  picture: HTMLElement;
  state: string;
}

let strip: HTMLElement | null = null;
let given: ThemeStage = {};
let pixelated = false;
const actors = new Map<string, Actor>();

function place(seed: string): number {
  let value = 7;
  for (const each of seed) value = (value * 31 + each.charCodeAt(0)) % 9973;
  return value / 9973;
}

function stateOf(pane: PaneInfo): string {
  if (pane.agent_limit && pane.agent_status !== "working") return given.actors?.limit ? "limit" : "waiting";
  return STATES[pane.agent_status] ?? "idle";
}

function nameOf(pane: PaneInfo): string {
  const team = store.workspace(pane.workspace_id)?.label ?? "";
  const tab = store.tab(pane.tab_id)?.label ?? "";
  return [team, tab].filter(Boolean).join(" · ");
}

function made(pane: PaneInfo): Actor {
  const picture = h("i", { class: "theme-actor-picture" });
  const button = h("button", { type: "button", class: "theme-actor-button", tabindex: "-1", onclick: () => bridge.showPane(pane.pane_id) }, picture);
  const element = h("div", { class: "theme-actor" }, button);
  const where = place(pane.pane_id);
  element.style.left = `${(where * 70).toFixed(2)}%`;
  element.style.animationDuration = `${((given.walk_seconds ?? 16) * (0.8 + where * 0.5)).toFixed(1)}s`;
  element.style.animationDelay = `${(-where * 20).toFixed(1)}s`;
  button.style.animationDuration = element.style.animationDuration;
  button.style.animationDelay = element.style.animationDelay;
  strip!.append(element);
  return { element, picture, state: "" };
}

export function drawActors(): void {
  if (!strip || !given.actors) return;
  const panes = (store.snapshot?.panes ?? []).filter((pane) => pane.kind === "agent" || pane.agent).sort((a, b) => (FIRST[a.agent_status] ?? 2) - (FIRST[b.agent_status] ?? 2)).slice(0, MOST);
  const wanted = new Set(panes.map((pane) => pane.pane_id));
  for (const [id, actor] of actors) {
    if (wanted.has(id)) continue;
    actor.element.remove();
    actors.delete(id);
  }
  for (const pane of panes) {
    const actor = actors.get(pane.pane_id) ?? made(pane);
    actors.set(pane.pane_id, actor);
    const button = actor.element.firstElementChild as HTMLElement;
    const name = nameOf(pane);
    if (button.title !== name) {
      button.title = name;
      button.setAttribute("aria-label", tr("themes.go_to", { name }));
    }
    const state = stateOf(pane);
    if (state === actor.state) continue;
    actor.state = state;
    actor.element.dataset.state = state;
    const sprite = given.actors[state] ?? given.actors.idle ?? Object.values(given.actors)[0];
    actor.picture.style.cssText = sprite ? spriteStyle(sprite, pixelated) : "";
  }
}

let drawn = "{}false";

export function setStage(stage: ThemeStage, dots: boolean): void {
  const wanted = `${JSON.stringify(stage)}${dots}`;
  if (wanted === drawn) return;
  drawn = wanted;
  strip?.remove();
  strip = null;
  actors.clear();
  given = stage;
  pixelated = dots;
  document.body.classList.toggle("has-theme-stage", !!stage.height);
  if (!stage.height) return;
  strip = h("div", { class: "theme-stage" });
  strip.style.height = `${stage.height}px`;
  strip.style.setProperty("--theme-ground", `${stage.ground ?? 0}px`);
  if (stage.color) strip.style.backgroundColor = stage.color;
  if (stage.image) {
    strip.style.backgroundImage = `url("${stage.image}")`;
    strip.style.backgroundSize = stage.tile ?? "auto 100%";
  }
  if (dots) strip.style.imageRendering = "pixelated";
  document.getElementById("app")!.after(strip);
  drawActors();
}

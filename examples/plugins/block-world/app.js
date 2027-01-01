import { iconOf } from "./art.js";
import { lookingAt } from "./math.js";
import { aim, createPlayer } from "./player.js";
import { createRenderer } from "./renderer.js";
import { createSound } from "./sound.js";
import { AIR, blockId, createWorld, HOTBAR, SCREEN } from "./world.js";

const SAVE_MS = 1_000;
const TURN = 0.0023;
const ARROW_TURN = 1.8;
const SCREEN_REACH = 9;
const COLS = 80;
const ROWS = 30;

export function activate(api) {
  const { h } = api.ui;
  const typing = new Set();
  const stored = () => JSON.parse(api.storage.get("world") ?? "null");
  let world = null;
  let open = 0;
  let saving = 0;

  function save(player) {
    window.clearTimeout(saving);
    saving = 0;
    const before = stored();
    if (world.unsaved() || !before || player) api.storage.set("world", JSON.stringify({ ...world.save(before), player: player ?? before?.player }));
  }

  api.intercept("key", ({ event }, next) => {
    const active = [...typing].find((leave) => leave.on());
    if (!active || event.key !== "Escape") return next();
    active();
    return true;
  });

  function create({ host, saved, paneId }) {
    const kept = stored();
    if (open === 0) world = createWorld(kept);
    open += 1;
    const player = createPlayer(world, saved ?? kept?.player);
    const sound = createSound();
    const held = new Set();
    const view = h("canvas", { class: "view" });
    const hint = h("div", { class: "hint" });
    const icons = HOTBAR.map(iconOf);
    const element = h("div", { class: "block-world", tabindex: "0" }, view, h("div", { class: "aim" }), hint, h("div", { class: "hotbar" }, ...icons));
    const renderer = createRenderer(view, world);
    let picked = 0;
    let mirror = null;
    let mirrored = null;
    let fresh = false;
    let frame = 0;
    let before = 0;
    let atScreen = false;
    let writing = false;
    let frames = [];

    const box = { left: SCREEN.x + 0.5, right: SCREEN.x + SCREEN.width - 0.5, bottom: world.base + 0.5, top: world.base + 6.5, z: SCREEN.z + 1.01 };
    const terminals = () => {
      const { panes } = host.snapshot();
      const home = panes.find((pane) => pane.pane_id === paneId)?.workspace_id;
      return panes.filter(({ kind, agent, workspace_id: workspace }) => kind === "terminal" && !agent && workspace === home);
    };
    const locked = () => document.pointerLockElement === element;

    const offWorld = world.onChange((x, z) => renderer?.changed(x, z));

    function connect() {
      const pane = terminals()[0];
      if (mirror || !pane) return;
      mirrored = pane.pane_id;
      mirror = host.mirrorTerminal(mirrored, { scale: 1.5 });
      mirror.resize(COLS, ROWS);
      mirror.onPaint(() => (fresh = true));
      fresh = true;
    }

    function disconnect() {
      mirror?.dispose();
      mirror = null;
      renderer?.clearScreen();
    }

    async function openTerminal() {
      const workspace = host.snapshot().focused_workspace_id;
      await api.request("tab.create", { workspace_id: workspace, focus: false, label: api.t("title") });
    }

    function pick(index) {
      picked = index;
      icons.forEach((icon, at) => icon.classList.toggle("on", at === picked));
    }

    function stopTyping() {
      if (!writing) return;
      writing = false;
      element.classList.remove("typing");
      mirror?.blur();
      element.focus();
    }
    stopTyping.on = () => writing;
    typing.add(stopTyping);

    function startTyping() {
      if (!mirror) return void openTerminal().catch((error) => api.ui.toast(api.t("no_terminal"), api.ui.errorText(error)));
      writing = true;
      held.clear();
      element.classList.add("typing");
      if (locked()) document.exitPointerLock();
      mirror.focus();
    }

    function turn(aside, down, amount) {
      player.look.yaw -= aside * amount;
      player.look.pitch = Math.max(-1.55, Math.min(1.55, player.look.pitch - down * amount));
    }

    function change(breaking) {
      const found = aim(world, player.eyes(), lookingAt(player.look.yaw, player.look.pitch));
      if (!found) return;
      const [x, y, z] = breaking ? found.cell : found.before;
      if (breaking ? world.fixed(x, y, z) : world.get(x, y, z) !== AIR || player.covers(x, y, z)) return;
      world.set(x, y, z, breaking ? AIR : blockId(HOTBAR[picked]));
      if (breaking) sound.dig();
      else sound.place();
      saving ||= window.setTimeout(() => save(), SAVE_MS);
    }

    function looksAtScreen(eye, toward) {
      const away = (box.z - eye[2]) / toward[2];
      if (!(away > 0 && away < SCREEN_REACH)) return false;
      const [x, y] = [eye[0] + toward[0] * away, eye[1] + toward[1] * away];
      return x > box.left && x < box.right && y > box.bottom && y < box.top;
    }

    function hintText() {
      if (!renderer) return api.t("no_webgl");
      if (writing) return api.t("typing");
      if (atScreen) return api.t(mirror ? "type" : "no_terminal");
      return locked() ? "" : `${api.t("start")} — ${api.t("keys")}`;
    }

    function draw(now) {
      frame = requestAnimationFrame(draw);
      const seconds = Math.min(0.1, (now - before) / 1000);
      before = now;
      frames = [...frames.filter((at) => now - at < 1000), now];
      element.dataset.fps = String(frames.length);
      element.dataset.place = player.place.map((value) => value.toFixed(2)).join(" ");
      element.dataset.look = `${player.look.yaw.toFixed(2)} ${player.look.pitch.toFixed(2)}`;
      if (!writing) {
        turn(Number(held.has("ArrowRight")) - Number(held.has("ArrowLeft")), Number(held.has("ArrowDown")) - Number(held.has("ArrowUp")), seconds * ARROW_TURN);
        player.step(seconds, held);
      }
      const eye = player.eyes();
      const toward = lookingAt(player.look.yaw, player.look.pitch);
      atScreen = looksAtScreen(eye, toward);
      if (mirror && fresh) {
        fresh = false;
        renderer.setScreen(box, mirror.canvas);
      }
      const target = aim(world, eye, toward);
      renderer.draw(eye, player.look, target && !world.fixed(...target.cell) ? target.cell : null);
      const text = hintText();
      if (hint.textContent !== text) hint.textContent = text;
    }

    element.addEventListener("keydown", (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey || !element.isSameNode(document.activeElement)) return;
      if (event.code === "KeyE" && atScreen && !event.repeat) startTyping();
      else if (/^Digit[1-6]$/.test(event.code)) pick(Number(event.code.at(-1)) - 1);
      else if (event.code === "KeyF" || event.code === "KeyG") change(event.code === "KeyF");
      else if (/^(Key[WASD]|Space|Arrow.+)$/.test(event.code)) held.add(event.code);
      else return;
      event.preventDefault();
    });
    element.addEventListener("keyup", (event) => held.delete(event.code));
    element.addEventListener("blur", () => held.clear());
    element.addEventListener("mousedown", (event) => {
      if (!renderer) return;
      if (writing) stopTyping();
      if (locked()) return change(event.button === 0);
      element.focus();
      element.requestPointerLock()?.catch(() => undefined);
    });
    element.addEventListener("contextmenu", (event) => event.preventDefault());
    element.addEventListener("mousemove", (event) => {
      if (!locked()) return;
      turn(event.movementX, event.movementY, TURN);
    });
    element.addEventListener("wheel", ({ deltaY }) => locked() && pick((picked + Math.sign(deltaY) + HOTBAR.length) % HOTBAR.length), { passive: true });

    const off = host.onSnapshot(() => {
      if (mirror && !terminals().some((pane) => pane.pane_id === mirrored)) {
        stopTyping();
        disconnect();
      }
      if (frame) connect();
    });
    pick(0);
    hint.textContent = hintText();

    return {
      element,
      focus: () => (writing && mirror ? mirror.focus() : element.focus()),
      holdsFocus: () => writing,
      shown(visible) {
        cancelAnimationFrame(frame);
        frame = 0;
        if (!visible) {
          stopTyping();
          disconnect();
          held.clear();
          return;
        }
        if (!renderer) return;
        connect();
        before = performance.now();
        frame = requestAnimationFrame(draw);
      },
      save: () => player.save(),
      dispose() {
        cancelAnimationFrame(frame);
        off();
        offWorld();
        typing.delete(stopTyping);
        if (locked()) document.exitPointerLock();
        disconnect();
        save(player.save());
        open -= 1;
        sound.dispose();
        renderer?.dispose();
      },
    };
  }

  api.registerView("world", create, { tab: { title: api.t("title"), icon: "bolt" } });
  api.registerAction("play", () => api.ui.openTab("world"));
}

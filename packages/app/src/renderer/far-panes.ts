import { tr } from "@handler/shared/i18n";
import { bridge, type ActiveContext, type HandlerBridge } from "./bridge.js";
import { farBridge, farPath } from "./far-bridge.js";
import { promptDialog, showToast } from "./layers.js";
import { isHere, machineOf, placeOf } from "./origin.js";
import { store } from "./store.js";

export { isFar, isHere, machineOf } from "./origin.js";

const bridges = new Map<string, HandlerBridge>();

const KNOWN_MS = 5_000;
const LOOK_MS = 50;
const REACHES = ["request", "runStatus", "gitInfo", "resolvePaths", "findFiles", "openPath", "readFileData", "readSheet", "savePaste", "sendFiles", "pickFiles", "stageDrop", "pickFolder"] as const;
const TELLS = ["notify", "runShell", "openExternal"] as const;

function heldBridge(id: string | null | undefined): HandlerBridge {
  let known: Promise<HandlerBridge> | null = null;
  const wait = async () => {
    const until = Date.now() + KNOWN_MS;
    while (!isHere(id)) {
      if (Date.now() > until) {
        known = null;
        throw new Error(tr("window.unknown_pane"));
      }
      await new Promise((resolve) => setTimeout(resolve, LOOK_MS));
    }
    return bridge;
  };
  const call = (name: keyof HandlerBridge, given: unknown[]) => (known ??= wait()).then((own) => (own[name] as (...rest: unknown[]) => unknown)(...given));
  let lost = false;
  const drop = (name: string, method: unknown) => {
    if (name !== "notify" || method !== "pane.write" || lost) return;
    lost = true;
    queueMicrotask(() => (lost = false));
    showToast({ title: tr("window.typed_text_not_sent"), body: tr("window.unknown_pane"), position: store.config.ui.toast.handler.position });
  };
  return {
    ...bridge,
    ...Object.fromEntries(REACHES.map((name) => [name, (...given: unknown[]) => call(name, given)])),
    ...Object.fromEntries(TELLS.map((name) => [name, (...given: unknown[]) => void call(name, given).catch(() => drop(name, given[0]))])),
  };
}

export function bridgeOf(id: string | null | undefined): HandlerBridge {
  if (isHere(id)) return bridge;
  const key = id ?? "";
  const known = bridges.get(key);
  if (known) return known;
  const place = placeOf(id);
  const made = place ? farBridgeOf(key, place) : heldBridge(id);
  bridges.set(key, made);
  return made;
}

function farBridgeOf(id: string, place: string): HandlerBridge {
  let last = { name: place, home: null as string | null };
  const machine = () => (last = machineOf(id) ?? last);
  const far = farBridge(bridge, { id, name: () => machine().name, home: () => machine().home, cwd: () => store.paneCwd(id) });
  far.pickFolder = (from) => pickFolderAt(farPath(machine().name, from ?? "/"));
  return far;
}

export function hereOnly(active: ActiveContext): ActiveContext {
  return isHere(active.pane_id) ? active : { workspace_id: null, tab_id: null, pane_id: null, pane_cwd: null };
}

export function pathOf(paneId: string, path: string): string {
  const place = placeOf(paneId);
  return place ? farPath(machineOf(paneId)?.name ?? place, path, store.paneCwd(paneId), machineOf(paneId)?.home) : path;
}

export function pickFolderAt(from: string | null): Promise<string | null> {
  const name = /^\/([^/]+):\//.exec(from ?? "")?.[1];
  if (!name) return bridge.pickFolder(from);
  const start = `/${name}:`;
  return new Promise((resolve) => {
    promptDialog(tr("window.folder_on", { label: name }), from!.slice(start.length), (typed) => {
      const given = typed.trim();
      const path = given.startsWith("/") ? farPath(name, given) : given;
      void bridge.findFiles([path], from).then(([found]) => {
        if (!found?.folder) showToast({ title: tr("window.no_folder_there", { path: typed.trim() }), position: store.config.ui.toast.handler.position });
        resolve(found?.folder ? found.path : null);
      });
    });
  });
}

import type { Dispose, PluginMenuBarItem } from "@handler/shared/plugin-api";

const given = new Map<string, PluginMenuBarItem[]>();
let listening = false;

function tell(): void {
  if (!listening) {
    listening = true;
    window.handler.onMenuBarItem((id) => {
      const at = id.lastIndexOf(" ");
      given.get(id.slice(0, at))?.[Number(id.slice(at + 1))]?.run();
    });
  }
  window.handler.setMenuBar([...given].flatMap(([owner, items]) => items.map(({ label, key }, at) => ({ id: `${owner} ${at}`, label, key: key ?? null }))));
}

export function setMenuBar(owner: string, items: PluginMenuBarItem[]): Dispose {
  given.set(owner, items);
  tell();
  return () => {
    if (given.get(owner) !== items) return;
    given.delete(owner);
    tell();
  };
}

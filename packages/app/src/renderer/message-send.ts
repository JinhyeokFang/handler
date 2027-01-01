import { tr } from "@handler/shared/i18n";
import type { PluginIntercepts } from "@handler/shared/plugin-api";
import { intercepted } from "./intercepts.js";

type Message = PluginIntercepts["message.send"]["value"];

export async function passMessage({ paneId, text, images = [], priority = null }: Pick<Message, "paneId" | "text"> & Partial<Message>, send: (message: Message) => Promise<unknown>): Promise<void> {
  await intercepted("message.send", { paneId, text, images, priority }, async (message) => void (await send(message)));
}

export async function passedText(paneId: string | null, text: string): Promise<string> {
  const passed: string[] = [];
  await passMessage({ paneId, text }, async (message) => passed.push(message.text));
  if (passed.length === 0) throw new Error(tr("plugins.a_plugin_stopped_this", { method: "message.send" }));
  return passed.at(-1)!;
}

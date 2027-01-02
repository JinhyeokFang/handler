import catalogs from "handler:locales";
import { setCatalog, type Messages } from "@handler/shared/i18n";
import { messagesFor } from "@handler/shared/os-text";
import { savedWords } from "./themes/saved.js";

const query = new URLSearchParams(location.search);
const wanted = query.get("language") ?? navigator.language.split("-")[0]!;
const language = wanted in catalogs ? wanted : "en";
const plain = { ...catalogs.en, ...catalogs[language], ...window.handler.texts() };
document.documentElement.lang = language;

export function setThemeWords(words: Messages): void {
  const known = Object.fromEntries(Object.entries(words).filter(([key]) => key in plain));
  setCatalog({ language, locale: query.get("locale") ?? navigator.language, messages: messagesFor({ ...plain, ...known }) });
}

setThemeWords(savedWords());

export const LANGUAGE = language;
export const LANGUAGES = Object.keys(catalogs).map((tag) => ({ tag, name: new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag }));

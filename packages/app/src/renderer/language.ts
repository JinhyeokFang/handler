import catalogs from "handler:locales";
import { setCatalog } from "@handler/shared/i18n";
import { messagesFor } from "@handler/shared/os-text";

const query = new URLSearchParams(location.search);
const wanted = query.get("language") ?? navigator.language.split("-")[0]!;
const language = wanted in catalogs ? wanted : "en";
document.documentElement.lang = language;

setCatalog({ language, locale: query.get("locale") ?? navigator.language, messages: messagesFor({ ...catalogs.en, ...catalogs[language], ...window.handler.texts() }) });

export const LANGUAGES = Object.keys(catalogs).map((tag) => ({ tag, name: new Intl.DisplayNames([tag], { type: "language" }).of(tag) ?? tag }));

const URL = /https?:\/\/[^\s"'`<>|\\^{}\uac00-\ud7a3]+/gi;

function trimmed(url: string): string {
  let end = url.replace(/[.,:;!?*]+$/, "");
  for (const [open, close] of ["()", "[]"]) while (end.endsWith(close!) && end.split(open!).length < end.split(close!).length) end = end.slice(0, -1).replace(/[.,:;!?*]+$/, "");
  return end;
}

export function isWebAddress(address: string): boolean {
  return /^https?:\/\/[^\s\u0000-\u0020\u007f-\u009f]+$/i.test(address);
}

export function urlsIn(text: string): { url: string; from: number }[] {
  return [...text.matchAll(URL)].map((match) => ({ url: trimmed(match[0]), from: match.index }));
}

export function urlAround(text: string, at: number): string | null {
  return urlsIn(text).find(({ url, from }) => at >= from && at < from + url.length)?.url ?? null;
}

import { nameOf } from "@handler/shared/talk/home";
import { ticketLink, ticketNamed, type LinkSettings } from "@handler/shared/links";
import type { HandlerBridge } from "../../bridge.js";
import { fileCandidates, URL_LINK } from "../terminal-links.js";

const LIMIT = 30;
const PULL = /^https:\/\/github\.com\/[^/]+\/([^/]+)\/pull\/(\d+)/;
const NAMED = /\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g;
const FENCED = /```[\s\S]*?(?:```|$)/g;

export interface Output {
  kind: "pr" | "url" | "file";
  label: string;
  target: string;
}

interface Spot {
  start: number;
  options: Output[];
}

type Mentions = Output[][];

function ticketOf(url: string, links: LinkSettings): string | null {
  const id = ticketNamed(links, url);
  const link = id && ticketLink(links, id);
  return link && url.startsWith(link) && !/^[\w-]/.test(url.slice(link.length)) ? id : null;
}

function named(url: string, name: string | null, links: LinkSettings): Output {
  const pull = PULL.exec(url);
  if (pull) return { kind: "pr", label: `${pull[1]} PR #${pull[2]}`, target: pull[0] };
  const label = ticketOf(url, links) ?? (name && !/^https?:/.test(name) ? name.replace(/[`*_]/g, "") : url.replace(/^https?:\/\/(www\.)?/, "").replace(/[?#].*$/, "").replace(/\/$/, ""));
  return { kind: "url", label, target: url };
}

function urlsIn(text: string, links: LinkSettings): Spot[] {
  const prose = text.replace(FENCED, (block) => " ".repeat(block.length));
  const spots: Spot[] = [];
  const plain = prose.replace(NAMED, (whole, name: string, url: string, start: number) => {
    spots.push({ start, options: [named(url, name, links)] });
    return " ".repeat(whole.length);
  });
  for (const match of plain.matchAll(new RegExp(URL_LINK, "g"))) {
    const url = match[0].split(/[가-힣]/)[0]!;
    if (/^https?:\/\/[^/]/i.test(url)) spots.push({ start: match.index, options: [named(url, null, links)] });
  }
  return spots;
}

function filesIn(text: string, wanted: (path: string) => boolean): Spot[] {
  return fileCandidates(text).flatMap((group) => {
    const options = group.filter(({ path }) => wanted(path)).map(({ path }): Output => ({ kind: "file", label: nameOf(path), target: path }));
    return options.length > 0 ? [{ start: group[0]!.start, options }] : [];
  });
}

export function mentionsIn(text: string, wanted: (path: string) => boolean, links: LinkSettings): Mentions {
  return [...urlsIn(text, links), ...filesIn(text, wanted)].sort((a, b) => a.start - b.start).map(({ options }) => options);
}

export class MentionReader {
  private read = new Map<string, Mentions>();
  private links: LinkSettings | null = null;

  constructor(private readonly wanted: (path: string) => boolean) {}

  newest(answers: string[], links: LinkSettings): Mentions {
    const before = links === this.links ? this.read : new Map<string, Mentions>();
    this.read = new Map();
    this.links = links;
    const newest: Mentions = [];
    for (let i = answers.length - 1; i >= 0 && newest.length < LIMIT * 4; i -= 1) {
      const text = answers[i]!;
      const mentions = before.get(text) ?? mentionsIn(text, this.wanted, links);
      this.read.set(text, mentions);
      newest.push(...mentions.toReversed());
    }
    return newest;
  }
}

export async function collectOutputs(newest: Mentions, findFiles: HandlerBridge["findFiles"], cwd: string | null): Promise<Output[]> {
  const paths = [...new Set(newest.flat().filter(({ kind }) => kind === "file").map(({ target }) => target))];
  const found = await findFiles(paths, cwd);
  const files = new Map(paths.map((path, index) => [path, found[index] ?? null]));
  const out = new Map<string, Output>();
  for (const options of newest) {
    for (const option of options) {
      const file = option.kind === "file" ? files.get(option.target) : null;
      if (option.kind === "file" && (!file || file.folder)) continue;
      const target = file?.path ?? option.target;
      if (!out.has(target)) out.set(target, { ...option, target });
      break;
    }
  }
  return [...out.values()].slice(0, LIMIT);
}

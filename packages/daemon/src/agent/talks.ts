import type { Talk, TalkAsk, TalkOpener, TalkOpening, TalkRules, TalkRulesMaker, TalkGuest, TalkNote, TalkNoteMaker, TalkPrompt, Talks, TalkTool, TalkVisit } from "@handler/shared";

const TOOL_NOTE_MS = 1_000;

interface Owner {
  name: string;
  ended: boolean;
}

interface Joined {
  owner: Owner;
  guest: TalkGuest;
  visit: TalkVisit;
}

const ports = new Set<TalkPort>();
const guests: { owner: Owner; guest: TalkGuest }[] = [];
const makers: { owner: Owner; make: TalkRulesMaker }[] = [];
const openers = new Map<string, { owner: Owner; opener: TalkOpener }>();
let opening: { name: string; checked: unknown }[] = [];
let findLead: (workspaceId: string) => string | null = () => null;

export function setLeadFinder(find: typeof findLead): void {
  findLead = find;
}

function safely<T>(name: string, run: () => T, otherwise: T): T {
  try {
    return run();
  } catch (err) {
    console.error(`talk ${name}: ${(err as Error).message}`);
    return otherwise;
  }
}

export function rulesFor(paneId: string, workspaceId: string): TalkRules {
  const made = makers.map(({ owner, make }) =>
    safely<TalkRules | null>(owner.name, () => make({ paneId, workspaceId, opening: opening.find(({ name }) => openers.get(name)?.owner === owner)?.checked ?? null }), null),
  ).filter((rules) => rules !== null);
  const join = (texts: (string | null)[]) => texts.filter(Boolean).join("\n\n") || null;
  return { prompt: join(made.map(({ prompt }) => prompt)), rules: join(made.map(({ rules }) => rules)), covered: made.every(({ covered }) => covered) };
}

export function openerNames(params: Record<string, unknown>): string[] {
  return [...openers.keys()].filter((name) => params[name] !== undefined && params[name] !== null);
}

export function openWith<T extends { id: string }>(params: Record<string, unknown>, from: TalkOpening, open: () => T): T {
  const given = openerNames(params).map((name) => ({ name, checked: openers.get(name)!.opener.check(params[name], from) }));
  opening = given;
  let opened: T;
  try {
    opened = open();
  } finally {
    opening = [];
  }
  for (const { name, checked } of given) openers.get(name)?.opener.opened(opened.id, checked);
  return opened;
}

function inTime(name: string, asked: Promise<string | null>): Promise<string | null> {
  return new Promise((done) => {
    const timer = setTimeout(() => {
      console.error(`talk ${name}: no note within ${TOOL_NOTE_MS}ms`);
      done(null);
    }, TOOL_NOTE_MS);
    asked.then(done, (err: Error) => {
      console.error(`talk ${name}: ${err.message}`);
      done(null);
    }).finally(() => clearTimeout(timer));
  });
}

function viewOf(talk: Talk, owner: Owner): Talk {
  return {
    get paneId() {
      return talk.paneId;
    },
    get workspaceId() {
      return talk.workspaceId;
    },
    get agent() {
      return talk.agent;
    },
    get sessionId() {
      return talk.sessionId;
    },
    get forkedFrom() {
      return talk.forkedFrom;
    },
    can: (skill) => talk.can(skill),
    recent: () => talk.recent(),
    facts: () => talk.facts(),
    messages: () => talk.messages(),
    saidByUser: (message) => talk.saidByUser(message),
    say: (text, typed) => talk.say(text, typed),
    give: (make) => talk.give(ownMaker(owner, make)),
  };
}

function ownMaker(owner: Owner, make: TalkNoteMaker): TalkNoteMaker {
  return () => {
    if (owner.ended) return null;
    const note = safely(owner.name, make, null);
    if (!note) return null;
    return { ...note, handed: (messageId) => safely(owner.name, () => note.handed?.(messageId), undefined) } satisfies TalkNote;
  };
}

export class TalkPort {
  private joined: Joined[] = [];
  private ids: { at: Set<string> | null } | null = null;

  constructor(readonly talk: Talk) {
    ports.add(this);
    for (const { owner, guest } of guests) this.welcome(owner, guest);
  }

  welcome(owner: Owner, guest: TalkGuest): void {
    const visit = safely<TalkVisit | null>(owner.name, () => guest.join(viewOf(this.talk, owner)), null);
    if (!visit) return;
    this.joined.push({ owner, guest, visit });
    const { ids } = this;
    if (ids) safely(owner.name, () => visit.opened?.(ids.at), undefined);
  }

  leave(owner: Owner, guest: TalkGuest): void {
    const at = this.joined.findIndex((each) => each.owner === owner && each.guest === guest);
    const [gone] = at < 0 ? [] : this.joined.splice(at, 1);
    if (gone) safely(owner.name, () => gone.visit.closed?.(), undefined);
  }

  opened(messageIds: Set<string> | null): void {
    this.ids = { at: messageIds };
    this.tell((visit) => visit.opened?.(messageIds));
  }

  summarized(boundary: string): void {
    this.tell((visit) => visit.summarized?.(boundary));
  }

  cleared(): void {
    this.tell((visit) => visit.cleared?.());
  }

  moved(): void {
    this.tell((visit) => visit.moved?.());
  }

  lost(messageId: string): void {
    this.tell((visit) => visit.lost?.(messageId));
  }

  close(): void {
    ports.delete(this);
    this.tell((visit) => visit.closed?.());
    this.joined = [];
  }

  beforePrompt(): TalkNoteMaker[] {
    return this.joined.flatMap(({ owner, visit }) => safely(owner.name, () => visit.beforePrompt?.() ?? [], []).map((make) => ownMaker(owner, make)));
  }

  promptNote(prompt: TalkPrompt): string | null {
    return this.joined.flatMap(({ owner, visit }) => safely(owner.name, () => visit.promptNote?.(prompt), null) ?? []).join("\n\n") || null;
  }

  async refuseTool(tool: TalkAsk): Promise<string | null> {
    const reasons = await Promise.all(this.joined.map(({ owner, visit }) => (visit.refuseTool ? inTime(owner.name, (async () => visit.refuseTool!(tool))()) : null)));
    return reasons.filter(Boolean).join("\n\n") || null;
  }

  async toolNote(tool: TalkTool): Promise<string | null> {
    const notes = await Promise.all(this.joined.map(({ owner, visit }) => (visit.toolNote ? inTime(owner.name, (async () => visit.toolNote!(tool))()) : null)));
    return notes.filter(Boolean).join("\n\n") || null;
  }

  private tell(run: (visit: TalkVisit) => void): void {
    for (const { owner, visit } of [...this.joined]) safely(owner.name, () => run(visit), undefined);
  }
}

export function talksFor(name: string): Talks & { end(): void } {
  const owner: Owner = { name, ended: false };
  const views = new WeakMap<TalkPort, Talk>();
  const view = (port: TalkPort | undefined): Talk | null => {
    if (!port) return null;
    const known = views.get(port) ?? viewOf(port.talk, owner);
    views.set(port, known);
    return known;
  };
  const portOf = (paneId: string) => [...ports].find((port) => port.talk.paneId === paneId);
  const drop = (guest: TalkGuest) => {
    const at = guests.findIndex((each) => each.owner === owner && each.guest === guest);
    if (at < 0) return;
    guests.splice(at, 1);
    for (const port of ports) port.leave(owner, guest);
  };
  return {
    attach(guest) {
      guests.push({ owner, guest });
      for (const port of ports) port.welcome(owner, guest);
      return () => drop(guest);
    },
    get: (paneId) => view(portOf(paneId)),
    leadOf(workspaceId) {
      const paneId = findLead(workspaceId);
      return paneId === null ? null : view(portOf(paneId));
    },
    rules(make) {
      const entry = { owner, make };
      makers.push(entry);
      return () => void (makers.includes(entry) && makers.splice(makers.indexOf(entry), 1));
    },
    opener(name, opener) {
      if (openers.has(name)) throw new Error(`opener ${name} is already registered`);
      openers.set(name, { owner, opener });
      return () => void openers.delete(name);
    },
    end() {
      owner.ended = true;
      for (const { guest } of guests.filter((each) => each.owner === owner)) drop(guest);
    },
  };
}

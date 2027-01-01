type Run = (event: Event) => void;

const handlers = new WeakMap<Element, Map<string, Run>>();

function dispatch(event: Event): void {
  handlers.get(event.currentTarget as Element)?.get(event.type)?.(event);
}

export function on<K extends keyof HTMLElementEventMap>(element: Element, type: K, run: (event: HTMLElementEventMap[K]) => void): void {
  const own = handlers.get(element) ?? new Map<string, Run>();
  handlers.set(element, own);
  if (!own.has(type)) element.addEventListener(type, dispatch);
  own.set(type, run as Run);
}

function adoptHandlers(old: Element, fresh: Element): void {
  const next = handlers.get(fresh);
  for (const type of handlers.get(old)?.keys() ?? []) {
    if (next?.has(type)) continue;
    old.removeEventListener(type, dispatch);
    handlers.get(old)!.delete(type);
  }
  for (const [type, run] of next ?? []) on(old, type as keyof HTMLElementEventMap, run);
}

function slot(node: Node): string {
  if (!(node instanceof Element)) return node.nodeName;
  const { key, paneId, tabId, workspaceId, toolUseId, id } = (node as HTMLElement).dataset;
  const name = key ?? paneId ?? tabId ?? workspaceId ?? toolUseId ?? id;
  return name === undefined ? `${node.nodeName} ${node.classList[0] ?? ""}` : `${node.nodeName} #${name}`;
}

function adoptAttributes(old: Element, fresh: Element): void {
  const kept = (name: string) => name === "open" && old instanceof HTMLDetailsElement;
  for (const { name } of [...old.attributes]) if (!fresh.hasAttribute(name) && !kept(name)) old.removeAttribute(name);
  for (const { name, value } of fresh.attributes) if (!kept(name) && old.getAttribute(name) !== value) old.setAttribute(name, value);
  if (old instanceof HTMLInputElement && old.type === "checkbox") old.checked = (fresh as HTMLInputElement).checked;
}

export function morph<T extends Node>(old: T, fresh: T): T {
  if (old === fresh) return old;
  if (slot(old) !== slot(fresh)) {
    (old as unknown as ChildNode).replaceWith(fresh);
    return fresh;
  }
  if (old instanceof CharacterData) {
    const { data } = fresh as unknown as CharacterData;
    if (old.data !== data) old.data = data;
    return old;
  }
  if (!(old instanceof Element) || !(fresh instanceof Element)) return old;
  const own = old.getAttribute("data-own");
  if (own !== null && own === fresh.getAttribute("data-own")) return old;
  adoptAttributes(old, fresh);
  adoptHandlers(old, fresh);
  const chosen = fresh instanceof HTMLSelectElement ? fresh.value : null;
  patch(old, [...fresh.childNodes]);
  if (chosen !== null && old instanceof HTMLSelectElement && old.value !== chosen) old.value = chosen;
  return old;
}

function place(target: Element, node: Node, before: Node | null): void {
  const mover = target as Element & { moveBefore?(node: Node, child: Node | null): void };
  if (node.parentNode === target && target.isConnected && mover.moveBefore) mover.moveBefore(node, before);
  else target.insertBefore(node, before);
}

export function patch(target: Element, nodes: (Node | null)[]): void {
  const free = new Map<string, Node[]>();
  for (const child of target.childNodes) {
    const name = slot(child);
    const list = free.get(name);
    if (list) list.push(child);
    else free.set(name, [child]);
  }
  const placed = nodes
    .filter((node): node is Node => node !== null)
    .map((node) => {
      const old = free.get(slot(node))?.shift();
      return old ? morph(old, node) : node;
    });
  const keep = new Set(placed);
  for (const child of [...target.childNodes]) if (!keep.has(child)) child.remove();
  let cursor = target.firstChild;
  for (const node of placed) {
    if (node === cursor) cursor = cursor.nextSibling;
    else place(target, node, cursor);
  }
}

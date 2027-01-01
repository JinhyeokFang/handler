import { renderMarkdown } from "../../kit/render.js";

const ALLOWED_TAGS = new Set([
  "a", "p", "br", "hr", "strong", "em", "b", "i", "u", "s", "del", "ins", "code", "pre", "span", "div", "blockquote",
  "ul", "ol", "li", "h1", "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td", "sup", "sub", "kbd", "details", "summary", "input",
]);

const ALLOWED_ATTRS: Record<string, Set<string>> = {
  a: new Set(["href", "title"]),
  span: new Set(["class"]),
  code: new Set(["class"]),
  pre: new Set(["class"]),
  th: new Set(["align"]),
  td: new Set(["align"]),
  ol: new Set(["start"]),
  input: new Set(["type", "checked", "disabled"]),
};

function linkOf(href: string, links: Record<string, string>): string | undefined {
  if (href.startsWith("#")) return href;
  try {
    return links[href] ?? links[decodeURI(href)];
  } catch {
    return undefined;
  }
}

function decoded(href: string): string {
  try {
    return decodeURI(href);
  } catch {
    return href;
  }
}

function clean(node: Node, links: Record<string, string> | null): void {
  for (const child of [...node.childNodes]) {
    if (child.nodeType === Node.TEXT_NODE) continue;
    if (child.nodeType !== Node.ELEMENT_NODE) {
      child.remove();
      continue;
    }
    const element = child as Element;
    const tag = element.tagName.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) {
      const picture = tag === "img" && links ? decoded(element.getAttribute("src") ?? "") : "";
      if (picture && !/^(?:[a-z][a-z+.-]*:|\/\/)/i.test(picture)) {
        const spot = document.createElement("span");
        spot.dataset.picture = picture;
        spot.dataset.caption = element.getAttribute("alt") ?? "";
        element.replaceWith(spot);
      } else if (tag === "script" || tag === "style" || tag === "iframe" || tag === "object" || tag === "embed") element.remove();
      else {
        clean(element, links);
        element.replaceWith(...element.childNodes);
      }
      continue;
    }
    const allowed = ALLOWED_ATTRS[tag] ?? new Set<string>();
    for (const attr of [...element.attributes]) {
      if (!allowed.has(attr.name)) element.removeAttribute(attr.name);
    }
    if (tag === "a") {
      const href = element.getAttribute("href") ?? "";
      if (!/^(https?:|mailto:)/i.test(href)) {
        element.removeAttribute("href");
        const target = links && linkOf(href, links);
        if (target) (element as HTMLElement).dataset.doc = target;
        else if (!links && href && !href.startsWith("#")) (element as HTMLElement).dataset.target = decoded(href);
      }
    }
    if (tag === "input" && element.getAttribute("type") !== "checkbox") {
      element.remove();
      continue;
    }
    clean(element, links);
  }
}

export function safeMarkdown(text: string, links: Record<string, string> | null = null): DocumentFragment {
  const template = document.createElement("template");
  template.innerHTML = renderMarkdown(text);
  clean(template.content, links);
  return template.content;
}

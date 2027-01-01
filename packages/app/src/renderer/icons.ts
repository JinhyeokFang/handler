import { STATUS_LABEL, type ShownStatus } from "./dashboard-model.js";

const svg = (body: string, size = 16, viewBox = "0 0 16 16") =>
  `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${viewBox}" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

function named(name: string, picture: string): string {
  return picture.replace("<svg ", `<svg data-icon="${name}" `);
}

const PICTURES = {
  dashboard: svg('<rect x="2" y="2" width="5" height="6.5" rx="1.25"/><rect x="9" y="2" width="5" height="3.5" rx="1.25"/><rect x="2" y="10.5" width="5" height="3.5" rx="1.25"/><rect x="9" y="7.5" width="5" height="6.5" rx="1.25"/>'),
  settings: svg('<circle cx="8" cy="8" r="4.35"/><circle cx="8" cy="8" r="1.6"/><path d="M8 1.6v2.05M8 12.35v2.05M1.6 8h2.05M12.35 8h2.05M3.47 3.47l1.45 1.45M11.08 11.08l1.45 1.45M12.53 3.47l-1.45 1.45M4.92 11.08l-1.45 1.45"/>'),
  close: svg('<path d="m4 4 8 8M12 4l-8 8"/>', 14),
  plus: svg('<path d="M8 3v10M3 8h10"/>'),
  pin: svg('<path d="M6 2.5h4l-.6 4.2 2.1 2.1H4.5l2.1-2.1zM8 8.8V14"/>', 12),
  more: svg('<circle cx="3.5" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="8" r="1" fill="currentColor" stroke="none"/>'),
  sidebar: svg('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M6 2.75v10.5"/>'),
  side: svg('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M9.5 2.75v10.5"/>'),
  branch: svg('<circle cx="4.5" cy="3.5" r="1.5"/><circle cx="4.5" cy="12.5" r="1.5"/><circle cx="11.5" cy="5.5" r="1.5"/><path d="M4.5 5v6M11.5 7c0 2.5-3 2.5-6 4"/>', 12),
  zoom: svg('<path d="M9.5 2.5h4v4M6.5 13.5h-4v-4M13.5 2.5 9 7M2.5 13.5 7 9"/>', 12),
  copy: svg('<rect x="5.25" y="5.25" width="8.5" height="8.5" rx="1.75"/><path d="M10.75 5.25V4a1.75 1.75 0 0 0-1.75-1.75H4A1.75 1.75 0 0 0 2.25 4v5A1.75 1.75 0 0 0 4 10.75h1.25"/>', 14),
  splitRight: svg('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M8 2.75v10.5M11.1 6.25v3.5M9.35 8h3.5"/>', 22),
  splitDown: svg('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="M1.75 8h12.5M8 8.9v3.5M6.25 10.65h3.5"/>', 22),
  newTab: svg('<path d="M1.75 6h12.5M1.75 12V4.75a2 2 0 0 1 2-2h3.5L8.5 6h3.75a2 2 0 0 1 2 2v3.25a2 2 0 0 1-2 2h-8.5a2 2 0 0 1-2-2M8 7.9v3.5M6.25 9.65h3.5"/>', 22),
  chevronDown: svg('<path d="m4 6 4 4 4-4"/>', 10),
  chevronRight: svg('<path d="m6 4 4 4-4 4"/>', 10),
  chevronLeft: svg('<path d="m10 4-4 4 4 4"/>', 12),
  reload: svg('<path d="M13 8a5 5 0 1 1-1.6-3.7M13 2.5v3h-3"/>', 14),
  search: svg('<circle cx="7" cy="7" r="4.5"/><path d="m10.5 10.5 3 3"/>', 14),
  globe: svg('<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2 1.8 2.8 3.8 2.8 6S10 12.2 8 14C6 12.2 5.2 10.2 5.2 8S6 3.8 8 2Z"/>', 14),
  trash: svg('<path d="M2.75 4.25h10.5M6.25 4.25v-1.5h3.5v1.5M4.25 4.25l.6 9h6.3l.6-9M6.75 7v3.75M9.25 7v3.75"/>', 14),
  file: svg('<path d="M4 1.75h5l3 3v9.5H4Z"/><path d="M9 1.75v3h3"/>', 14),
  sliders: svg('<path d="M2 5h6M12 5h2M2 11h2M8 11h6"/><circle cx="10" cy="5" r="1.75"/><circle cx="6" cy="11" r="1.75"/>', 14),
  bolt: svg('<path d="M9 1.75 3.5 9h4L7 14.25 12.5 7h-4Z"/>', 14),
  terminal: svg('<rect x="1.75" y="2.75" width="12.5" height="10.5" rx="2"/><path d="m4.5 6 2 2-2 2M8.5 10.5h3"/>', 14),
  sparkle: svg('<path d="M8 1.5 9.3 6.7 14.5 8 9.3 9.3 8 14.5 6.7 9.3 1.5 8 6.7 6.7Z"/>', 14),
  folder: svg('<path d="M1.75 4.25a1.5 1.5 0 0 1 1.5-1.5h3l1.5 1.5h5a1.5 1.5 0 0 1 1.5 1.5v6a1.5 1.5 0 0 1-1.5 1.5h-9.5a1.5 1.5 0 0 1-1.5-1.5Z"/>', 14),
};

export const ICONS = Object.fromEntries(Object.entries(PICTURES).map(([name, picture]) => [name, named(name, picture)])) as typeof PICTURES;

export const ICON_NAMES = Object.keys(PICTURES);

export function statusIconSvg(status: ShownStatus, style: "dots" | "symbols"): string {
  return named(`status-${status}`, statusPicture(status, style));
}

function statusPicture(status: ShownStatus, style: "dots" | "symbols"): string {
  if (style === "dots") {
    if (status === "idle") return svg('<circle cx="8" cy="8" r="3.5"/>', 12);
    if (status === "limit") return svg('<path d="M5.5 4v8M10.5 4v8" stroke-width="2.5"/>', 12);
    if (status === "unknown") return svg('<circle cx="8" cy="8" r="1.75" fill="currentColor" stroke="none"/>', 12);
    return svg('<circle cx="8" cy="8" r="4" fill="currentColor" stroke="none"/>', 12);
  }
  switch (status) {
    case "blocked":
      return svg('<circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none"/><path d="M8 4.75v3.75" stroke="var(--hd-bg-elevated)" stroke-width="1.75"/><circle cx="8" cy="11.1" r="1" fill="var(--hd-bg-elevated)" stroke="none"/>', 14);
    case "limit":
      return svg('<circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none"/><path d="M6.25 5.5v5M9.75 5.5v5" stroke="var(--hd-bg-elevated)" stroke-width="1.75"/>', 14);
    case "working":
      return `<span class="spin">${svg('<circle cx="8" cy="8" r="5.5" opacity="0.25"/><path d="M8 2.5a5.5 5.5 0 0 1 5.5 5.5"/>', 14)}</span>`;
    case "done":
      return svg('<circle cx="8" cy="8" r="6.5" fill="currentColor" stroke="none"/><path d="m5.25 8.25 1.9 1.9 3.6-3.9" stroke="var(--hd-bg-elevated)" stroke-width="1.75"/>', 14);
    case "idle":
      return svg('<circle cx="8" cy="8" r="5.75"/>', 14);
    default:
      return svg('<circle cx="8" cy="8" r="2" fill="currentColor" stroke="none"/>', 14);
  }
}

export function iconElement(html: string, className = "icon"): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = className;
  span.innerHTML = html;
  return span;
}

export function statusElement(status: ShownStatus, style: "dots" | "symbols"): HTMLSpanElement {
  const el = iconElement(statusIconSvg(status, style), `status-icon status-${status}`);
  el.title = STATUS_LABEL[status];
  return el;
}

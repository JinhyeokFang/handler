const PATHS: Record<string, string> = {
  check: "M4 10.5l4 4 8-9",
  x: "M5 5l10 10M15 5L5 15",
  chevron: "M7 5l5 5-5 5",
  terminal: "M4 6l4 4-4 4M10 15h6",
  file: "M6 3h6l4 4v10H6zM12 3v4h4",
  pencil: "M4 16l1-4 8-8 3 3-8 8zM12 5l3 3",
  search: "M9 15a6 6 0 1 1 0-12 6 6 0 0 1 0 12zM13.5 13.5L17 17",
  globe: "M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM3 10h14M10 3c2 2 3 4.5 3 7s-1 5-3 7c-2-2-3-4.5-3-7s1-5 3-7z",
  agent: "M10 3l1.8 4.2L16 9l-4.2 1.8L10 15l-1.8-4.2L4 9l4.2-1.8z",
  list: "M7 6h9M7 10h9M7 14h9M4 6h.01M4 10h.01M4 14h.01",
  tool: "M12 4a3 3 0 0 0 3.5 4.5L9 15a1.5 1.5 0 1 1-2-2l6.5-6.5A3 3 0 0 0 12 4z",
  send: "M10 16V4M5 9l5-5 5 5",
  up: "M10 16V4M5 9l5-5 5 5",
  down: "M10 4v12M5 11l5 5 5-5",
  stop: "M6 6h8v8H6z",
  bolt: "M11 2L4 11h5l-1 7 7-9h-5z",
  clip: "M13 6l-6 6a2 2 0 0 0 3 3l6.5-6.5a3.5 3.5 0 0 0-5-5L5 10a5 5 0 0 0 7 7l5-5",
  table: "M3 4h14v12H3zM3 8h14M3 12h14M8 4v12",
  image: "M4 5h12v10H4zM4 13l4-4 3 3 2-2 3 3",
  brain: "M10 4v12M7 5a3 3 0 0 0-3 3c0 1 .5 2 1 2.5-.5.5-1 1.5-1 2.5a3 3 0 0 0 3 3M13 5a3 3 0 0 1 3 3c0 1-.5 2-1 2.5.5.5 1 1.5 1 2.5a3 3 0 0 1-3 3",
  warning: "M10 3l8 14H2zM10 8v4M10 14.5v.01",
  info: "M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM10 9v4M10 6.5v.01",
  shield: "M10 3l6 2v5c0 4-3 6-6 7-3-1-6-3-6-7V5z",
  question: "M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM8 8a2 2 0 1 1 3 1.7c-.6.4-1 .8-1 1.5M10 14v.01",
  plan: "M5 4h10v12H5zM8 8h4M8 11h4",
  compress: "M4 8h12M4 12h12M10 2v4M8 4l2 2 2-2M10 18v-4M8 16l2-2 2 2",
  reply: "M8 5L3 10l5 5M3 10h9a5 5 0 0 1 5 5v1",
  copy: "M7 7h9v9H7zM13 7V4H4v9h3",
  branch: "M6 4v12M6 12h4a4 4 0 0 0 4-4V4M4 6l2-2 2 2M12 6l2-2 2 2",
  remote: "M7 2.5h6a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1H7a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zM9 15h2",
  clock: "M10 17a7 7 0 1 1 0-14 7 7 0 0 1 0 14zM10 6v4l3 2",
};

export function icon(name: keyof typeof PATHS | string, className = ""): SVGSVGElement {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", "0 0 20 20");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("data-icon", name);
  svg.classList.add("ag-icon");
  if (className) for (const name of className.split(" ")) if (name) svg.classList.add(name);
  const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
  path.setAttribute("d", PATHS[name] ?? PATHS.tool!);
  path.setAttribute("fill", "none");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "1.6");
  path.setAttribute("stroke-linecap", "round");
  path.setAttribute("stroke-linejoin", "round");
  svg.appendChild(path);
  return svg;
}

export function spinner(): HTMLSpanElement {
  const span = document.createElement("span");
  span.className = "ag-spin";
  return span;
}

export function toolIcon(name: string): string {
  switch (name) {
    case "Bash":
    case "BashOutput":
    case "KillShell":
      return "terminal";
    case "Read":
    case "NotebookRead":
      return "file";
    case "Edit":
    case "MultiEdit":
    case "Write":
    case "NotebookEdit":
      return "pencil";
    case "Grep":
    case "Glob":
      return "search";
    case "WebFetch":
    case "WebSearch":
      return "globe";
    case "Task":
    case "Agent":
      return "agent";
    case "TodoWrite":
      return "list";
    case "AskUserQuestion":
      return "question";
    case "Plan":
    case "ExitPlanMode":
      return "plan";
    default:
      return "tool";
  }
}

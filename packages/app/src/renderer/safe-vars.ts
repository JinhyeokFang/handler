const own = `s${[...crypto.getRandomValues(new Uint8Array(6))].map((each) => each.toString(36)).join("")}`;

export function safeVar(name: string): string {
  return name.replace(/^--(?=(hd|ag)-)/, `--${own}-`);
}

export function safeText(css: string): string {
  return css.replace(/--(?=(hd|ag)-)/g, `--${own}-`);
}

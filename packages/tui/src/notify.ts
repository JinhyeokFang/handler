type Terminal = "message" | "titled";

const MESSAGE_PROGRAMS = new Set(["ghostty", "iTerm.app", "WezTerm"]);

export function notifies(env: NodeJS.ProcessEnv): Terminal | null {
  if (MESSAGE_PROGRAMS.has(env.TERM_PROGRAM ?? "")) return "message";
  if (env.KITTY_WINDOW_ID !== undefined) return "titled";
  const term = env.TERM ?? "";
  if (term === "xterm-kitty") return "titled";
  return term === "xterm-ghostty" || term.includes("wezterm") ? "message" : null;
}

const clean = (text: string) => text.replace(/[\n\r\t]/g, " ").replace(/\p{Cc}/gu, "");

export function notification(title: string, body: string, env: NodeJS.ProcessEnv): string {
  const terminal = notifies(env);
  if (!terminal) return "";
  const said =
    terminal === "message"
      ? `\x1b]9;${clean(body ? `${title}: ${body}` : title)}\x1b\\`
      : body
        ? `\x1b]99;i=1:d=0;${clean(title)}\x1b\\\x1b]99;i=1:p=body;${clean(body)}\x1b\\`
        : `\x1b]99;;${clean(title)}\x1b\\`;
  return env.TMUX === undefined ? said : `\x1bPtmux;${said.replaceAll("\x1b", "\x1b\x1b")}\x1b\\`;
}

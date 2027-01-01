const CHARACTER_KEYS = ["LC_ALL", "LC_CTYPE", "LANG"];

export function readUtf8(env: NodeJS.ProcessEnv): void {
  if (CHARACTER_KEYS.every((key) => !env[key])) env.LC_CTYPE = "C.UTF-8";
}

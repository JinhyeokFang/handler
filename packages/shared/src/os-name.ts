export type OsName = "macos" | "linux" | "windows";

export function osNameOf(platform: string): OsName {
  if (/^win/i.test(platform)) return "windows";
  return /^(darwin|mac)/i.test(platform) ? "macos" : "linux";
}

const { process: node, navigator: page } = globalThis as { process?: { platform?: string }; navigator?: { platform?: string } };

export const osName: OsName = osNameOf(node?.platform ?? page?.platform ?? "");

import type { SidebarToken, SidebarTokenRule } from "./config.js";

function tokenParts(token: SidebarToken): { name: string; fg?: string; bold?: boolean; dim?: boolean; rules?: SidebarTokenRule[] } {
  return typeof token === "string" ? { name: token } : { name: token.token, fg: token.fg, bold: token.bold, dim: token.dim, rules: token.rules };
}

export interface ResolvedToken {
  kind: string;
  text: string;
  fg?: string;
  bold?: boolean;
  dim?: boolean;
}

function ruleMatches(rule: SidebarTokenRule, value: string): boolean {
  const numeric = rule.gt ?? rule.lt;
  if (numeric !== undefined) {
    const number = value.trim() === value && value !== "" ? Number(value) : Number.NaN;
    return Number.isFinite(number) && (rule.gt !== undefined ? number > numeric : number < numeric);
  }
  const plain = (text: string) => (rule.ignore_case ? text.replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : text);
  const text = plain(value);
  if (rule.equals !== undefined) return text === plain(rule.equals);
  if (rule.starts_with !== undefined) return text.startsWith(plain(rule.starts_with));
  return text.includes(plain(rule.contains ?? ""));
}

export function resolveRows(rows: SidebarToken[][], value: (name: string) => string | null): ResolvedToken[][] {
  const out: ResolvedToken[][] = [];
  for (const row of rows) {
    const resolved: ResolvedToken[] = [];
    for (const token of row) {
      const parts = tokenParts(token);
      const text = parts.name === "state_icon" ? "" : value(parts.name);
      if (parts.name !== "state_icon" && (text === null || text === undefined)) continue;
      let style = { fg: parts.fg, bold: parts.bold, dim: parts.dim };
      const rule = parts.rules?.find((each) => ruleMatches(each, text ?? ""));
      if (rule?.hide) continue;
      if (rule) style = { fg: rule.fg ?? style.fg, bold: rule.bold ?? style.bold, dim: rule.dim ?? style.dim };
      resolved.push({ kind: parts.name.startsWith("$") ? "custom" : parts.name, text: text ?? "", ...style });
    }
    if (resolved.length > 0) out.push(resolved);
  }
  return out;
}

import type { ApprovalRule } from "./approval.js";

let sheet: CSSStyleSheet | null = null;

export function approvalSheet(): CSSStyleSheet {
  return (sheet ??= new CSSStyleSheet());
}

export function fillApproval(rules: ApprovalRule[]): void {
  const approvalLook = approvalSheet();
  while (approvalLook.cssRules.length > 0) approvalLook.deleteRule(0);
  for (const { at, rows } of rules) {
    const rule = approvalLook.cssRules[approvalLook.insertRule(`${at} {}`, approvalLook.cssRules.length)] as CSSStyleRule;
    for (const [name, value] of Object.entries(rows)) rule.style.setProperty(name, value, "important");
  }
}

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { HERDR_RIGHT_CLICK } from "@handler/shared";
import { ApiFailure } from "./state.js";

interface Rule {
  $ref?: string;
  type?: string | string[];
  enum?: string[];
  items?: Rule;
  anyOf?: Rule[];
  oneOf?: Rule[];
  properties?: Record<string, Rule>;
  required?: string[];
}

interface RequestSchema {
  oneOf: { properties: { method: { const: string }; params: { $ref: string } } }[];
  $defs: Record<string, Rule>;
}

const EXPECTED: Record<string, string> = { string: "a string", boolean: "a boolean", integer: "an integer", number: "a number", array: "a sequence", object: "a map" };
const ALSO_TAKEN = new Set<string>([HERDR_RIGHT_CLICK]);

let known: { rules: Map<string, Rule>; defs: Record<string, Rule> } | null = null;

function schemaPath(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  return [join(here, "..", "assets", "api-schema.json"), join(here, "..", "..", "cli", "assets", "api-schema.json")].find(existsSync);
}

function load(): { rules: Map<string, Rule>; defs: Record<string, Rule> } {
  const path = schemaPath();
  if (!path) return { rules: new Map(), defs: {} };
  const request = (JSON.parse(readFileSync(path, "utf8")) as { schemas: { request: RequestSchema } }).schemas.request;
  const defs = request.$defs;
  return { rules: new Map(request.oneOf.map((entry) => [entry.properties.method.const, defs[nameOf(entry.properties.params.$ref)]!])), defs };
}

function nameOf(ref: string): string {
  return ref.slice(ref.lastIndexOf("/") + 1);
}

function kindOf(value: unknown): string {
  if (Array.isArray(value)) return "array";
  if (value !== null && typeof value === "object") return "object";
  if (typeof value === "number") return Number.isInteger(value) ? "integer" : "number";
  return value === null ? "null" : typeof value;
}

function described(value: unknown): string {
  const kind = kindOf(value);
  if (kind === "array") return "sequence";
  if (kind === "object") return "map";
  if (kind === "string") return `string ${JSON.stringify(value)}`;
  if (kind === "integer") return `integer \`${String(value)}\``;
  if (kind === "number") return `floating point \`${String(value)}\``;
  return kind === "boolean" ? `boolean \`${String(value)}\`` : "null";
}

function fail(message: string): never {
  throw new ApiFailure("invalid_request", `invalid request: ${message}`);
}

function accepts(value: unknown, rule: Rule, defs: Record<string, Rule>): boolean {
  try {
    checkValue(value, rule, defs);
    return true;
  } catch {
    return false;
  }
}

function checkValue(value: unknown, rule: Rule, defs: Record<string, Rule>): void {
  if (rule.$ref) return checkValue(value, defs[nameOf(rule.$ref)]!, defs);
  if (rule.anyOf) {
    if (value === null) return;
    const choices = rule.anyOf.filter((each) => each.type !== "null");
    if (choices.length === 1) return checkValue(value, choices[0]!, defs);
    if (choices.length > 1 && !choices.some((each) => accepts(value, each, defs))) fail("data did not match any variant of untagged enum");
    return;
  }
  if (Array.isArray(value) && rule.items) {
    for (const item of value) checkValue(item, rule.items, defs);
    return;
  }
  if (rule.enum) {
    if (typeof value === "string" && !rule.enum.includes(value) && !ALSO_TAKEN.has(value)) fail(`unknown variant \`${value}\`, expected one of ${rule.enum.map((each) => `\`${each}\``).join(", ")}`);
    if (typeof value !== "string") fail(`invalid type: ${described(value)}, expected string or map`);
    return;
  }
  if (!rule.type) return;
  const wanted = Array.isArray(rule.type) ? rule.type : [rule.type];
  const kind = kindOf(value);
  if (wanted.includes(kind) || (kind === "integer" && wanted.includes("number"))) {
    if (kind === "object" && rule.properties) checkFields(value as Record<string, unknown>, rule, defs);
    return;
  }
  fail(`invalid type: ${described(value)}, expected ${EXPECTED[wanted.find((each) => each !== "null") ?? ""] ?? "another type"}`);
}

function checkFields(value: Record<string, unknown>, rule: Rule, defs: Record<string, Rule>): void {
  for (const [name, item] of Object.entries(value)) {
    const own = rule.properties?.[name];
    if (own && item !== undefined) checkValue(item, own, defs);
  }
  for (const name of rule.required ?? []) if (value[name] === undefined) fail(`missing field \`${name}\``);
}

export function checkRequest(method: string, params: Record<string, unknown>): void {
  if (method.startsWith("pane.link.") && typeof params.url === "string") return;
  known ??= load();
  const rule = known.rules.get(method);
  if (rule) checkFields(params, rule, known.defs);
}

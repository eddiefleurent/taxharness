import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

export interface SchemaFieldEntry {
  name: string;
  paths: string[];
}

export interface SchemaReachabilityResult {
  totalFieldPaths: number;
  uniqueFieldNames: number;
  unread: SchemaFieldEntry[];
}

export const SCHEMA_REACHABILITY_ALLOWLIST: ReadonlySet<string> = new Set();

const SKIP_DIRS = new Set(["node_modules", "dist", "private", ".venv", ".git", ".cache", "reports", "__pycache__"]);
const SCHEMA_FILE_RE = /^src\/tax\/core\/schemas(?:-[^/]+)?\.ts$/;
const SRC_FILE_RE = /\.tsx?$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function getProp(record: Record<string, unknown>, key: string): unknown {
  return key in record ? record[key] : undefined;
}

function readDef(node: Record<string, unknown>): Record<string, unknown> | undefined {
  const zodMeta = getProp(node, "_zod");
  if (isRecord(zodMeta)) {
    const def = getProp(zodMeta, "def");
    if (isRecord(def)) return def;
  }
  const legacyDef = getProp(node, "_def");
  return isRecord(legacyDef) ? legacyDef : undefined;
}

function walkSchema(schema: unknown, path: string, fields: Map<string, Set<string>>, ancestors: Set<object>): void {
  if (!isRecord(schema) || ancestors.has(schema)) return;
  const def = readDef(schema);
  if (!def) return;
  ancestors.add(schema);
  try {
    const type = getProp(def, "type") ?? getProp(def, "typeName");
    const shape = getProp(schema, "shape");
    if ((type === "object" || type === "ZodObject") && isRecord(shape)) {
      for (const [key, value] of Object.entries(shape)) {
        const nextPath = path ? `${path}.${key}` : key;
        const paths = fields.get(key) ?? new Set<string>();
        paths.add(nextPath);
        fields.set(key, paths);
        walkSchema(value, nextPath, fields, ancestors);
      }
      return;
    }
    const innerType = getProp(def, "innerType");
    if (innerType !== undefined) {
      walkSchema(innerType, path, fields, ancestors);
      return;
    }
    const element = getProp(def, "element");
    if (element !== undefined) {
      walkSchema(element, `${path}[]`, fields, ancestors);
      return;
    }
    const options = getProp(def, "options");
    if (Array.isArray(options)) {
      for (const option of options) walkSchema(option, path, fields, ancestors);
      return;
    }
    const left = getProp(def, "left");
    const right = getProp(def, "right");
    if (left !== undefined && right !== undefined) {
      walkSchema(left, path, fields, ancestors);
      walkSchema(right, path, fields, ancestors);
      return;
    }
    const valueType = getProp(def, "valueType");
    if (valueType !== undefined) {
      walkSchema(valueType, `${path}[*]`, fields, ancestors);
      return;
    }
    const items = getProp(def, "items");
    if (Array.isArray(items)) {
      for (const item of items) walkSchema(item, `${path}[]`, fields, ancestors);
      return;
    }
    const inputSchema = getProp(def, "in");
    if (inputSchema !== undefined) walkSchema(inputSchema, path, fields, ancestors);
  } finally {
    ancestors.delete(schema);
  }
}

export function collectSchemaFields(schema: unknown): SchemaFieldEntry[] {
  const fields = new Map<string, Set<string>>();
  walkSchema(schema, "", fields, new Set<object>());
  return [...fields.entries()]
    .map(([name, paths]) => ({ name, paths: [...paths].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)) }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

function stripStringLiterals(text: string): string {
  const out: string[] = [];
  const braceStack: number[] = [];
  let depth = 0;
  let i = 0;
  const n = text.length;
  const skipTemplateText = (): void => {
    while (i < n) {
      const ch = text[i];
      if (ch === "\\") {
        i += 2;
      } else if (ch === "`") {
        i += 1;
        return;
      } else if (ch === "$" && text[i + 1] === "{") {
        i += 2;
        braceStack.push(depth);
        depth += 1;
        return;
      } else {
        i += 1;
      }
    }
  };
  while (i < n) {
    const ch = text.charAt(i);
    if (ch === "'" || ch === '"') {
      i += 1;
      while (i < n && text[i] !== ch && text[i] !== "\n") i += text[i] === "\\" ? 2 : 1;
      i += 1;
      out.push(" ");
    } else if (ch === "`") {
      i += 1;
      skipTemplateText();
      out.push(" ");
    } else if (ch === "/" && text[i + 1] === "/") {
      while (i < n && text[i] !== "\n") i += 1;
    } else if (ch === "/" && text[i + 1] === "*") {
      const end = text.indexOf("*/", i + 2);
      i = end < 0 ? n : end + 2;
    } else {
      if (ch === "{") depth += 1;
      if (ch === "}") {
        depth -= 1;
        if (braceStack.length > 0 && braceStack[braceStack.length - 1] === depth) {
          braceStack.pop();
          i += 1;
          skipTemplateText();
          out.push(" ");
          continue;
        }
      }
      out.push(ch);
      i += 1;
    }
  }
  return out.join("");
}

function collectNonSchemaSourceCorpus(root: string): string {
  const chunks: string[] = [];
  const walk = (dir: string): void => {
    if (!existsSync(dir)) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (entry.isFile() && SRC_FILE_RE.test(entry.name) && !entry.name.endsWith(".d.ts")) {
        const rel = relative(root, full).split(sep).join("/");
        if (!SCHEMA_FILE_RE.test(rel)) chunks.push(stripStringLiterals(readFileSync(full, "utf8")));
      }
    }
  };
  walk(join(root, "src"));
  return chunks.join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const WORD_NAME_RE = /^\w+$/;

export function findUnreadSchemaFields(
  root: string,
  schema: unknown = TaxReturnInputSchema,
  allowlist: ReadonlySet<string> = SCHEMA_REACHABILITY_ALLOWLIST,
): SchemaReachabilityResult {
  const entries = collectSchemaFields(schema);
  const corpus = collectNonSchemaSourceCorpus(root);
  const tokens = new Set<string>();
  const tokenRe = /\w+/g;
  for (let match = tokenRe.exec(corpus); match !== null; match = tokenRe.exec(corpus)) {
    tokens.add(match[0]);
  }
  const unread: SchemaFieldEntry[] = [];
  let totalFieldPaths = 0;
  for (const entry of entries) {
    totalFieldPaths += entry.paths.length;
    if (allowlist.has(entry.name)) continue;
    const isRead = WORD_NAME_RE.test(entry.name) ? tokens.has(entry.name) : new RegExp(`\\b${escapeRegExp(entry.name)}\\b`).test(corpus);
    if (!isRead) {
      unread.push(entry);
    }
  }
  return { totalFieldPaths, uniqueFieldNames: entries.length, unread };
}

function main(): number {
  const result = findUnreadSchemaFields(process.cwd());
  for (const entry of result.unread) {
    console.error(`lint:schema-reachability unread schema field "${entry.name}" (${entry.paths.join(", ")})`);
  }
  if (result.unread.length > 0) return 1;
  console.log(`lint:schema-reachability ok: ${result.totalFieldPaths} field paths (${result.uniqueFieldNames} unique names), 0 unread`);
  return 0;
}

if (import.meta.main) process.exit(main());

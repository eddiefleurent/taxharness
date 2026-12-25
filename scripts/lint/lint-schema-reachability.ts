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

interface ZodDefLike {
  type?: string;
  typeName?: string;
  innerType?: unknown;
  element?: unknown;
  options?: unknown[];
  left?: unknown;
  right?: unknown;
  valueType?: unknown;
  items?: unknown[];
  in?: unknown;
  out?: unknown;
}

interface ZodSchemaLike {
  _zod?: { def?: ZodDefLike };
  _def?: ZodDefLike;
  shape?: Record<string, unknown>;
}

function walkSchema(schema: unknown, path: string, fields: Map<string, Set<string>>, ancestors: Set<object>): void {
  if (!schema || typeof schema !== "object" || ancestors.has(schema)) return;
  const node = schema as ZodSchemaLike;
  const def = node._zod?.def ?? node._def;
  if (!def) return;
  ancestors.add(schema);
  try {
    const type = def.type ?? def.typeName;
    if ((type === "object" || type === "ZodObject") && node.shape) {
      for (const [key, value] of Object.entries(node.shape)) {
        const nextPath = path ? `${path}.${key}` : key;
        const paths = fields.get(key) ?? new Set<string>();
        paths.add(nextPath);
        fields.set(key, paths);
        walkSchema(value, nextPath, fields, ancestors);
      }
    } else if (def.innerType) {
      walkSchema(def.innerType, path, fields, ancestors);
    } else if (def.element) {
      walkSchema(def.element, `${path}[]`, fields, ancestors);
    } else if (def.options) {
      for (const option of def.options) walkSchema(option, path, fields, ancestors);
    } else if (def.left && def.right) {
      walkSchema(def.left, path, fields, ancestors);
      walkSchema(def.right, path, fields, ancestors);
    } else if (def.valueType) {
      walkSchema(def.valueType, `${path}[*]`, fields, ancestors);
    } else if (def.items) {
      for (const item of def.items) walkSchema(item, `${path}[]`, fields, ancestors);
    } else if (def.in) {
      walkSchema(def.in, path, fields, ancestors);
    }
  } finally {
    ancestors.delete(schema);
  }
}

export function collectSchemaFields(schema: unknown): SchemaFieldEntry[] {
  const fields = new Map<string, Set<string>>();
  walkSchema(schema, "", fields, new Set<object>());
  return [...fields.entries()]
    .map(([name, paths]) => ({ name, paths: [...paths].sort() }))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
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
        if (!SCHEMA_FILE_RE.test(rel)) chunks.push(readFileSync(full, "utf8"));
      }
    }
  };
  walk(join(root, "src"));
  return chunks.join("\n");
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function findUnreadSchemaFields(
  root: string,
  schema: unknown = TaxReturnInputSchema,
  allowlist: ReadonlySet<string> = SCHEMA_REACHABILITY_ALLOWLIST,
): SchemaReachabilityResult {
  const entries = collectSchemaFields(schema);
  const corpus = collectNonSchemaSourceCorpus(root);
  const unread: SchemaFieldEntry[] = [];
  let totalFieldPaths = 0;
  for (const entry of entries) {
    totalFieldPaths += entry.paths.length;
    if (allowlist.has(entry.name)) continue;
    if (!new RegExp(`\\b${escapeRegExp(entry.name)}\\b`).test(corpus)) {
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

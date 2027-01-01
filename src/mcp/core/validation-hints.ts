import { isRecord } from "../../tax/core/guards.js";
import { taxInputJsonSchema } from "./input-diagnostics.js";
import { parseSchemaPath, resolveObjectKeysForPath } from "./schema-path.js";

export interface ValidationIssue {
  path: string;
  message: string;
}

const MAX_DIAGNOSTIC_FIELDS = 10;

function leadingValidPath(rawPath: string): string | null {
  const parts = rawPath.split(".");
  let prefix: string | null = null;
  for (let count = 1; count <= parts.length; count += 1) {
    const candidate = parts.slice(0, count).join(".");
    if (parseSchemaPath(candidate) === null) break;
    prefix = candidate;
  }
  return prefix;
}

export function validationHintFields(issues: readonly ValidationIssue[]): { validKeys?: Record<string, string[]>; hint?: string } {
  const schema = taxInputJsonSchema();
  const rootProps = isRecord(schema.properties) ? schema.properties : {};
  const failingFields: string[] = [];
  const seenFields = new Set<string>();
  const validKeys: Record<string, string[]> = {};

  for (const issue of issues) {
    const path = leadingValidPath(issue.path);
    if (path === null) continue;
    const steps = parseSchemaPath(path);
    const first = steps?.[0];
    if (first?.kind !== "property" || !Object.hasOwn(rootProps, first.name)) continue;
    const topField = first.name;
    if (!seenFields.has(topField) && failingFields.length < MAX_DIAGNOSTIC_FIELDS) {
      seenFields.add(topField);
      failingFields.push(topField);
    }
    const resolved = resolveObjectKeysForPath(rootProps, path);
    if (resolved && !Object.hasOwn(validKeys, resolved.label) && Object.keys(validKeys).length < MAX_DIAGNOSTIC_FIELDS) {
      validKeys[resolved.label] = resolved.keys;
    }
  }

  return {
    ...(Object.keys(validKeys).length > 0 ? { validKeys } : {}),
    ...(failingFields.length > 0
      ? { hint: `Inspect exact field shapes with taxharness_template({ fields: ${JSON.stringify(failingFields)} }).` }
      : {}),
  };
}

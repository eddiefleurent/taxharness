import { labelsFrom, parseTaxInput, stripRootSchema } from "../pipeline/input/parse-input.js";
import { type ComplexityLimits, exceedsComplexityLimits, sanitizeIssues } from "../pipeline/input/sanitize.js";
import type { TaxReturnInput } from "../tax/core/schemas.js";
import { isRecord } from "./fs-safe.js";
import { LOCAL_COMPLEXITY_LIMITS } from "./local-limits.js";
import { WORKSPACE_COLLECTIONS } from "./patch.js";

export interface ValidationIssue {
  path: string;
  message: string;
}

type HubInputValidationResult = { ok: true; data: TaxReturnInput } | { ok: false; issues: ValidationIssue[] };

export class HubInputInvalidError extends Error {
  readonly issues: ValidationIssue[];

  constructor(issues: ValidationIssue[]) {
    super("Invalid TaxReturnInput");
    this.issues = issues;
  }
}

function readCollectionAt(raw: unknown, path: readonly string[]): unknown[] {
  let node: unknown = raw;
  for (const key of path) {
    if (!isRecord(node)) return [];
    node = node[key];
  }
  return Array.isArray(node) ? node : [];
}

export function findDuplicateCollectionIdIssues(raw: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const path of Object.values(WORKSPACE_COLLECTIONS)) {
    const items = readCollectionAt(raw, path);
    if (items.length < 2) continue;
    const seen = new Set<string>();
    const collectionPath = path.join(".");
    for (const [index, item] of items.entries()) {
      if (!isRecord(item) || typeof item.id !== "string" || item.id.length === 0) continue;
      if (seen.has(item.id)) {
        issues.push({
          path: `${collectionPath}.${index}.id`,
          message: `Duplicate id "${item.id}" in ${collectionPath} at index ${index}; every record id in a collection must be unique.`,
        });
      } else {
        seen.add(item.id);
      }
    }
  }
  return issues;
}

export function validateHubReturnInput(
  raw: unknown,
  expectedTaxYear: number,
  limits: ComplexityLimits = LOCAL_COMPLEXITY_LIMITS,
): HubInputValidationResult {
  if (exceedsComplexityLimits(raw, limits)) {
    return { ok: false, issues: [{ path: "root", message: "Input exceeds maximum allowed length or complexity limits." }] };
  }
  const normalizedRaw = isRecord(raw) ? stripRootSchema(raw) : raw;
  const labels = labelsFrom(normalizedRaw);
  const parsed = parseTaxInput(normalizedRaw, limits);
  const duplicateIds = findDuplicateCollectionIdIssues(normalizedRaw);
  const taxYearIssues: ValidationIssue[] =
    parsed.ok && parsed.data.taxYear !== expectedTaxYear
      ? [{ path: "taxYear", message: `Input taxYear (${parsed.data.taxYear}) must match return taxYear (${expectedTaxYear}).` }]
      : [];
  if (!parsed.ok || duplicateIds.length > 0 || taxYearIssues.length > 0) {
    return { ok: false, issues: sanitizeIssues([...(parsed.ok ? [] : parsed.issues), ...duplicateIds, ...taxYearIssues], labels) };
  }
  return { ok: true, data: parsed.data };
}

export function assertValidHubReturnInput(raw: unknown, expectedTaxYear: number, limits: ComplexityLimits = LOCAL_COMPLEXITY_LIMITS): void {
  const checked = validateHubReturnInput(raw, expectedTaxYear, limits);
  if (!checked.ok) throw new HubInputInvalidError(checked.issues);
}

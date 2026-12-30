import { TAX_YEARS, type TaxReturnInput, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { normalizeMarketplaceDraft } from "../../tax/index.js";
import { type ComplexityLimits, collectCallerLabels, hasOversizedArray } from "./sanitize.js";
import { findUnknownKeys, unknownKeyIssues } from "./unknown-keys.js";

type ParsedTaxInput = { ok: true; data: TaxReturnInput } | { ok: false; issues: Array<{ path: string; message: string }> };

const TAX_YEAR_MESSAGE = `Unsupported taxYear. Supported tax years: ${TAX_YEARS[0]}–${TAX_YEARS[TAX_YEARS.length - 1]} (${TAX_YEARS.join(", ")}).`;

export function stripRootSchema(raw: Record<string, unknown>): Record<string, unknown> {
  if (!Object.hasOwn(raw, "$schema")) return raw;
  const { $schema: _schema, ...rest } = raw;
  return rest;
}

export function parseTaxInput(raw: unknown, limits?: ComplexityLimits): ParsedTaxInput {
  if (hasOversizedArray(raw, limits?.maxArrayLength ?? 2_500, limits?.maxNodes ?? 20_000)) {
    return { ok: false, issues: [{ path: "root", message: "Array input exceeds maximum allowed length." }] };
  }
  const unknownKeys = findUnknownKeys(raw);
  if (unknownKeys.length > 0) {
    return { ok: false, issues: unknownKeyIssues(unknownKeys, "reject") };
  }
  try {
    const parsed = TaxReturnInputSchema.safeParse(normalizeMarketplaceDraft(raw));
    if (!parsed.success) {
      return {
        ok: false,
        issues: parsed.error.issues
          .slice(0, 50)
          .map((issue) => ({
            path: issue.path.map(String).join(".") || "root",
            message:
              issue.code === "unrecognized_keys"
                ? "Unrecognized field(s) in input."
                : issue.path.length === 1 && issue.path[0] === "taxYear"
                  ? TAX_YEAR_MESSAGE
                  : issue.message,
          })),
      };
    }
    return { ok: true, data: parsed.data };
  } catch {
    return { ok: false, issues: [{ path: "root", message: "Invalid TaxReturnInput." }] };
  }
}

export function labelsFrom(raw: unknown): string[] {
  const labels = new Set<string>();
  collectCallerLabels(raw, labels);
  return [...labels].sort((a, b) => b.length - a.length);
}

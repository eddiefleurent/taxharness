import type { z } from "zod";
import { isRecord } from "../../tax/core/guards.js";

const SIGNED_CENTS_KEYS = new Set<string>([
  "proceedsCents",
  "costBasisCents",
  "adjustmentCents",
  "gainLossCents",
  "box2EarningsCents",
  "box5NetBenefitsCents",
  "ordinaryBusinessCents",
  "netRentalRealEstateCents",
  "otherNetRentalCents",
  "netShortTermCapitalGainCents",
  "netLongTermCapitalGainCents",
  "netSection1231GainCents",
  "otherIncomeLossCents",
  "selfEmploymentEarningsCents",
  "amtAdjustmentCents",
  "qbiIncomeCents",
  "qbiPtpIncomeCents",
]);

export function hasUnexpectedNegativeCents(value: unknown, key?: string): boolean {
  if (typeof value === "number") {
    return (key?.endsWith("Cents") === true && value < 0 && !SIGNED_CENTS_KEYS.has(key)) || (key?.endsWith("Micros") === true && value < 0);
  }
  if (Array.isArray(value)) return value.some((item) => hasUnexpectedNegativeCents(item, key));
  if (isRecord(value)) return Object.entries(value).some(([entryKey, entryValue]) => hasUnexpectedNegativeCents(entryValue, entryKey));
  return false;
}

const SAFE_FIELD_SEGMENT = /^[A-Za-z][A-Za-z0-9_]{0,59}$/;
const MAX_ISSUES = 10;
const MAX_FIELDS = 20;

export interface SchemaValidationIssue {
  field: string;
  message: string;
}

function safePath(segments: readonly PropertyKey[]): string {
  if (segments.length === 0) return "$";
  return segments
    .map((part) => (typeof part === "number" ? String(part) : SAFE_FIELD_SEGMENT.test(String(part)) ? String(part) : "[invalid_key]"))
    .join(".");
}

type ValidationPath = "engine" | "native";

const ENGINE_VALIDATION_HINTS: ReadonlyMap<string, string> = new Map([
  [
    "form3921s",
    "Expected engine form3921s fields: corporation (string), exercisePricePerShareMicros (Box 3 integer micro-dollars, $1 = 1000000, not cents), fmvPerShareAtExerciseMicros (Box 4 integer micro-dollars), sharesTransferred (Box 5 numeric share count, e.g. 100), optional id/dateGranted/dateExercised (bargainElementCents is computed automatically for Form 6251 ISO AMT).",
  ],
]);

const NATIVE_VALIDATION_HINTS: ReadonlyMap<string, string> = new Map([
  [
    "form3921s",
    'Expected native dollar-string form3921s fields: payerOrEmployerName (string, not corporation), exercisePricePerShare (Box 3 dollar string, e.g. "10.00"), fmvPerShareAtExercise (Box 4 dollar string, e.g. "50.00"), sharesTransferred (Box 5 share-count string, e.g. "100"), optional dateGranted/dateExercised (or use numeric engine fields: corporation, exercisePricePerShareMicros, fmvPerShareAtExerciseMicros, numeric sharesTransferred). Computes Form 6251 ISO AMT bargain element.',
  ],
]);

export function extractValidationDetails(
  zodIssues: readonly z.core.$ZodIssue[],
  recordKey?: string,
  path: ValidationPath = "engine",
): { fields: string[]; issues: SchemaValidationIssue[]; message: string } {
  const fields: string[] = [];
  const seenFields = new Set<string>();
  const issues: SchemaValidationIssue[] = [];
  const pushField = (segments: readonly PropertyKey[]) => {
    if (segments.length === 0) return;
    if (!segments.every((part) => typeof part === "number" || SAFE_FIELD_SEGMENT.test(String(part)))) return;
    const joined = segments.join(".");
    if (!seenFields.has(joined) && fields.length < MAX_FIELDS) {
      seenFields.add(joined);
      fields.push(joined);
    }
  };
  for (const issue of zodIssues) {
    if (issue.code === "unrecognized_keys") {
      for (const key of issue.keys) {
        const pathSegments = [...issue.path, key];
        pushField(pathSegments);
        if (issues.length < MAX_ISSUES) {
          const safeKey = SAFE_FIELD_SEGMENT.test(key) ? key : "[invalid_key]";
          issues.push({ field: safePath(pathSegments), message: `Unrecognized field "${safeKey}".` });
        }
      }
      continue;
    }
    pushField(issue.path);
    if (issues.length < MAX_ISSUES) {
      const msg = issue.message.length > 200 ? `${issue.message.slice(0, 197)}...` : issue.message;
      issues.push({ field: safePath(issue.path), message: msg });
    }
  }
  const summary = issues
    .slice(0, 5)
    .map((item) => (item.field === "$" ? item.message : `${item.field}: ${item.message}`))
    .join("; ");
  const hints = path === "native" ? NATIVE_VALIDATION_HINTS : ENGINE_VALIDATION_HINTS;
  const hint = recordKey !== undefined ? hints.get(recordKey) : undefined;
  const base = summary
    ? `Record failed schema validation and was not imported (${summary}).`
    : "Record failed schema validation and was not imported.";
  const message = hint ? `${base} ${hint}` : base;
  return { fields, issues, message };
}

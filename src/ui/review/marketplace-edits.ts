import { deriveForm8962Coverage } from "../../pipeline/return-merge.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { listOrUndefined, newRecordId, removeAt, replaceAt, withField } from "./editor-patch.js";

type Draft = TaxReturnInputDraft;
type Form8962Draft = NonNullable<Draft["form8962"]>;
export type Form1095ADraft = NonNullable<Draft["form1095As"]>[number];
export type Form1095ACoverageRow = NonNullable<Form1095ADraft["annual"]>;

interface Form1095AMonthlySummary {
  monthCount: number;
  enrollmentPremiumsCents: number;
  slcspCents: number;
  aptcCents: number;
}

interface Form1095ALifecycleStatus {
  corrected: boolean;
  voided: boolean;
}

const ZERO_COVERAGE_ROW: Form1095ACoverageRow = { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 };

function isNonZeroRow(row: Form1095ACoverageRow | undefined): boolean {
  return Boolean(row && (row.enrollmentPremiumsCents > 0 || row.slcspCents > 0 || row.aptcCents > 0));
}

function isZeroPolicy(policy: Form1095ADraft): boolean {
  const hasNonZeroMonth = policy.months?.some((month) => isNonZeroRow(month)) ?? false;
  return !hasNonZeroMonth && !isNonZeroRow(policy.annual);
}

function hasManualForm8962Elections(form8962: Form8962Draft): boolean {
  return (
    form8962.sharedPolicyAllocation === true ||
    (Array.isArray(form8962.sharedPolicyAllocations) && form8962.sharedPolicyAllocations.length > 0) ||
    form8962.alternativeMarriageCalculation === true ||
    form8962.alternativeMarriageYear !== undefined ||
    form8962.mfsDomesticAbuseOrAbandonmentException === true ||
    (typeof form8962.dependentModifiedAgiCents === "number" && form8962.dependentModifiedAgiCents > 0)
  );
}

function defaultForm8962Meta(input: Draft): Form8962Draft {
  return {
    familySize: input.filingStatus === "mfj" || input.filingStatus === "hoh" ? 2 : 1,
    region: input.state === "AK" ? "alaska" : input.state === "HI" ? "hawaii" : "contiguous",
  };
}

export function hasMixedCoverage(policies: readonly Form1095ADraft[]): boolean {
  return (
    policies.some((policy) => policy.months?.some(isNonZeroRow)) &&
    policies.some((policy) => !policy.months?.length && isNonZeroRow(policy.annual))
  );
}

function monthlyShare(cents: number, index: number): number {
  return sumSafeCents([Math.floor(cents / 12), index < cents % 12 ? 1 : 0]);
}

function coverageSources(policies: readonly Form1095ADraft[]) {
  if (!hasMixedCoverage(policies)) return policies;
  const monthly = policies.filter((policy) => policy.months?.length);
  const expanded = policies.flatMap(({ annual, months }) => {
    if (months?.length || !annual) return [];
    return [
      {
        months: Array.from({ length: 12 }, (_, index) => ({
          month: index + 1,
          enrollmentPremiumsCents: monthlyShare(annual.enrollmentPremiumsCents, index),
          slcspCents: monthlyShare(annual.slcspCents, index),
          aptcCents: monthlyShare(annual.aptcCents, index),
        })),
      },
    ];
  });
  return [...monthly, ...expanded];
}

function syncForm8962FromPolicies(input: Draft, policies: readonly Form1095ADraft[]): Draft {
  const withPolicies = withField(input, "form1095As", listOrUndefined(policies));
  const coverage = deriveForm8962Coverage(coverageSources(policies), () => undefined);
  const existing = input.form8962;
  if (coverage) {
    const { months: _months, annual: _annual, ...preserved } = existing ?? defaultForm8962Meta(input);
    return { ...withPolicies, form8962: { ...preserved, ...coverage } };
  }
  if (!existing) return withPolicies;
  if (hasManualForm8962Elections(existing)) {
    const { months: _months, annual: _annual, ...preserved } = existing;
    return { ...withPolicies, form8962: preserved };
  }
  return withField(withPolicies, "form8962", undefined);
}

export function addForm1095APolicy(input: Draft): Draft {
  const policies = input.form1095As ?? [];
  const manual = policies.length === 0 ? input.form8962 : undefined;
  const id = newRecordId("1095a", policies.length);
  const nextPolicy: Form1095ADraft = manual?.months?.length
    ? { id, months: manual.months.map((row, index) => ({ ...row, month: index + 1 })) }
    : { id, months: [], annual: { ...(manual?.annual ?? ZERO_COVERAGE_ROW) } };
  return syncForm8962FromPolicies(input, [...policies, nextPolicy]);
}

export function removeForm1095APolicy(input: Draft, index: number): Draft {
  const policies = input.form1095As ?? [];
  if (index < 0 || index >= policies.length) return input;
  return syncForm8962FromPolicies(input, removeAt(policies, index));
}

export function setForm1095AMeta(
  input: Draft,
  index: number,
  field: "marketplaceIdentifier" | "policyNumber",
  value: string | undefined,
): Draft {
  const policies = input.form1095As ?? [];
  const policy = policies[index];
  if (!policy) return input;
  const trimmed = value?.trim();
  const normalized = trimmed && trimmed.length > 0 ? trimmed : undefined;
  return syncForm8962FromPolicies(input, replaceAt(policies, index, withField(policy, field, normalized)));
}

export function setForm1095AAnnual(input: Draft, index: number, field: keyof Form1095ACoverageRow, cents: number): Draft {
  const policies = input.form1095As ?? [];
  const policy = policies[index];
  if (!policy || (policy.months?.length ?? 0) > 0) return input;
  const annual: Form1095ACoverageRow = { ...(policy.annual ?? ZERO_COVERAGE_ROW), [field]: cents };
  return syncForm8962FromPolicies(input, replaceAt(policies, index, { ...policy, annual }));
}

export function summarizeForm1095AMonths(policy: Form1095ADraft): Form1095AMonthlySummary | null {
  const months = policy.months ?? [];
  if (months.length === 0) return null;
  return {
    monthCount: months.length,
    enrollmentPremiumsCents: sumSafeCents(months.map((row) => row.enrollmentPremiumsCents)),
    slcspCents: sumSafeCents(months.map((row) => row.slcspCents)),
    aptcCents: sumSafeCents(months.map((row) => row.aptcCents)),
  };
}

export function form1095ALifecycleStatus(policy: Form1095ADraft): Form1095ALifecycleStatus {
  const corrected = policy.corrected === true;
  const explicitVoided = Reflect.get(policy, "voided") === true;
  return { corrected, voided: explicitVoided || (corrected && isZeroPolicy(policy)) };
}

export function form1095APolicyTitle(policy: Form1095ADraft, index: number): string {
  const parts = [policy.marketplaceIdentifier?.trim(), policy.policyNumber?.trim()].filter((part): part is string => Boolean(part));
  return parts.length > 0 ? `Form 1095-A ${index + 1}: ${parts.join(" · ")}` : `Form 1095-A ${index + 1}`;
}

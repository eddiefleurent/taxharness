import type { EngineWarning } from "./core/engine-warning.js";
import { Form8962InputSchema, type Form8962Month } from "./core/form-8962.js";
import { isRecord } from "./core/guards.js";
import { sumSafeCents } from "./core/money.js";
import { taxParamsFor } from "./core/params.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "./core/schemas.js";

type Form1095ACoverageSource = { months?: ReadonlyArray<{ month: number } & Form8962Month>; annual?: Form8962Month };
export type Form8962Coverage = { months: Form8962Month[] } | { annual: Form8962Month };

function isNonZeroRow(row: Form8962Month | undefined): boolean {
  return Boolean(row && (row.enrollmentPremiumsCents > 0 || row.slcspCents > 0 || row.aptcCents > 0));
}

export function deriveForm8962Coverage(
  forms: readonly Form1095ACoverageSource[],
  warn: (message: string) => void,
  options?: { crossBatch?: boolean },
): Form8962Coverage | undefined {
  if (forms.length === 0) return undefined;
  const monthly = forms.filter((form) => (form.months?.length ?? 0) > 0);
  const annualOnly = forms.filter((form) => (form.months?.length ?? 0) === 0 && form.annual);
  for (const form of monthly) {
    const annual = form.annual;
    if (!annual) continue;
    const rows = form.months ?? [];
    const sums = {
      enrollmentPremiumsCents: sumSafeCents(rows.map((m) => m.enrollmentPremiumsCents)),
      slcspCents: sumSafeCents(rows.map((m) => m.slcspCents)),
      aptcCents: sumSafeCents(rows.map((m) => m.aptcCents)),
    };
    if (
      sums.enrollmentPremiumsCents !== annual.enrollmentPremiumsCents ||
      sums.slcspCents !== annual.slcspCents ||
      sums.aptcCents !== annual.aptcCents
    ) {
      warn(
        "A Form 1095-A monthly rows do not add up to its printed Annual Totals row. The monthly rows were used; verify each month against the form before filing.",
      );
    }
  }
  if (monthly.length > 0 && (annualOnly.length === 0 || monthly.some((form) => form.months?.some(isNonZeroRow)))) {
    const months = new Map<number, Form8962Month[]>();
    for (const form of monthly) {
      for (const { month, ...amounts } of form.months ?? []) months.set(month, [...(months.get(month) ?? []), amounts]);
    }
    if (annualOnly.length > 0) {
      warn(
        "Some Form 1095-A records printed only annual totals and were not added because other records have monthly rows. Enter those amounts by month.",
      );
    }
    const overlappingMonths: number[] = [];
    const calendarMonths: Form8962Month[] = [];
    for (let month = 1; month <= 12; month += 1) {
      const rows = months.get(month) ?? [];
      if (rows.filter(isNonZeroRow).length > 1) overlappingMonths.push(month);
      calendarMonths.push({
        enrollmentPremiumsCents: sumSafeCents(rows.map((r) => r.enrollmentPremiumsCents)),
        slcspCents: rows.find((r) => r.slcspCents > 0)?.slcspCents ?? 0,
        aptcCents: sumSafeCents(rows.map((r) => r.aptcCents)),
      });
    }
    if (overlappingMonths.length > 0) {
      warn(
        options?.crossBatch
          ? `Form 1095-A policies overlap in month(s) ${overlappingMonths.join(", ")}. Added columns A and C and used one column B benchmark. Verify the SLCSP, especially for different states or marriage, and check for corrected or shared policies before filing.`
          : "Multiple Form 1095-A policies overlapped in at least one month. One Column B (SLCSP) amount was used per month. Verify the benchmark for different states or marriage per IRS Form 8962 instructions before filing.",
      );
    }
    return { months: calendarMonths };
  }
  const annuals = annualOnly.flatMap((form) => (form.annual ? [form.annual] : []));
  if (annuals.length === 0) return undefined;
  if (annuals.filter(isNonZeroRow).length > 1) {
    warn("Used one annual Column B (SLCSP) amount. Verify coverage months and the applicable benchmark before filing.");
  }
  return {
    annual: {
      enrollmentPremiumsCents: sumSafeCents(annuals.map((a) => a.enrollmentPremiumsCents)),
      slcspCents: annuals.find((a) => a.slcspCents > 0)?.slcspCents ?? 0,
      aptcCents: sumSafeCents(annuals.map((a) => a.aptcCents)),
    },
  };
}

export function normalizeMarketplaceDraft(input: unknown): unknown {
  if (!isRecord(input) || !Array.isArray(input.form1095As) || !input.form1095As.length) return input;
  const form = input.form8962;
  if (!isRecord(form) || Array.isArray(form)) return input;
  if (Object.keys(form).length === 0) return { ...input, form8962: undefined };
  if (Array.isArray(form.months) && !form.months.length) {
    const { months: _months, ...rest } = form;
    return { ...input, form8962: Object.keys(rest).length ? rest : undefined };
  }
  return input;
}

export function parseReturnDraft(input: TaxReturnInputDraft): TaxReturnInput {
  return TaxReturnInputSchema.parse(normalizeMarketplaceDraft(input));
}

const rowAmounts = (row: Form8962Month) => [row.enrollmentPremiumsCents, row.slcspCents, row.aptcCents];

function copiesCoverage(form: TaxReturnInput["form8962"], coverage: Form8962Coverage | undefined): boolean {
  if (!coverage) return false;
  const stored = form?.months?.length ? { months: form.months } : { annual: form?.annual };
  const amounts = ({ months, annual }: { months?: Form8962Month[] | undefined; annual?: Form8962Month | undefined }) =>
    JSON.stringify([months?.map(rowAmounts), annual && rowAmounts(annual)]);
  return amounts(stored) === amounts(coverage);
}

export function effectiveForm8962(input: TaxReturnInputDraft | undefined): TaxReturnInputDraft["form8962"] {
  if (!input?.form1095As?.length) return input?.form8962;
  const parsed = TaxReturnInputSchema.safeParse(normalizeMarketplaceDraft(input));
  return parsed.success ? foldForm1095As(parsed.data, []) : input.form8962;
}

export function foldForm1095As(input: TaxReturnInput, warnings: EngineWarning[]): TaxReturnInput["form8962"] {
  const existing = input.form8962;
  const policies = input.form1095As;
  const supplied = Boolean(existing?.months?.length || existing?.annual);
  if (!policies?.length || (supplied && policies.every((policy) => policy.months.length))) return existing;
  const pending: EngineWarning[] = [];
  const review = (message: string): EngineWarning => ({ code: "FORM_1095_A_COVERAGE_REVIEW", message });
  const warn = (message: string) => pending.push(review(message));
  const coverage = deriveForm8962Coverage(policies, warn);
  if (supplied && !copiesCoverage(existing, coverage)) return existing;
  if (policies.some((policy) => !policy.months.length && !policy.annual)) {
    warn("Form 1095-A is missing coverage amounts. Enter monthly premiums, SLCSP and APTC before filing.");
  }
  if (coverage && "annual" in coverage) {
    warn("Only annual Form 1095-A totals were available. Verify eligibility for annual reconciliation or enter monthly Form 8962 amounts.");
  }
  warnings.push(...pending);
  if (supplied || !coverage) return existing;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const adults = params.includesSpouseWages && !input.spouseClaimable ? 2 : 1;
  const familySize =
    adults + (input.federalDependentCredits?.dependents?.length ?? { single: 0, mfj: 0, mfs: 0, hoh: 1 }[input.filingStatus]);
  if (!existing && familySize > 20) {
    warnings.push(review("The inferred Form 8962 family size exceeds the supported maximum of 20. Verify the calculation before filing."));
  }
  return Form8962InputSchema.parse({
    familySize: Math.min(20, familySize),
    region: input.state === "AK" ? "alaska" : input.state === "HI" ? "hawaii" : "contiguous",
    ...existing,
    ...coverage,
  });
}

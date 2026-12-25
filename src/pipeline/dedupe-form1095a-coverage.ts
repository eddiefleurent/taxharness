import type { Form8962Month } from "../tax/core/form-8962.js";
import { sumSafeCents } from "../tax/core/money.js";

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

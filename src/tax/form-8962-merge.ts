import type { Form8962Month } from "./core/form-8962.js";
import { sumSafeCents } from "./core/money.js";
import type { TaxReturnInputDraft } from "./core/schemas.js";

export type Form8962DraftInput = NonNullable<TaxReturnInputDraft["form8962"]>;

const ZERO_MONTH: Form8962Month = { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 };

function isZeroMonth(month: Form8962Month | undefined): boolean {
  return !month || (month.enrollmentPremiumsCents === 0 && month.slcspCents === 0 && month.aptcCents === 0);
}

function sameMonth(a: Form8962Month | undefined, b: Form8962Month | undefined): boolean {
  return (
    (a?.enrollmentPremiumsCents ?? 0) === (b?.enrollmentPremiumsCents ?? 0) &&
    (a?.slcspCents ?? 0) === (b?.slcspCents ?? 0) &&
    (a?.aptcCents ?? 0) === (b?.aptcCents ?? 0)
  );
}

export function mergeForm8962(
  base: Form8962DraftInput | undefined,
  incoming: Form8962DraftInput | undefined,
  onConflict?: (message: string) => void,
  distinctFiles = false,
): Form8962DraftInput | undefined {
  if (!incoming) return base;
  if (!base) return incoming;

  if (
    [base, incoming].some(
      (form) =>
        form.sharedPolicyAllocation ||
        form.sharedPolicyAllocations?.length ||
        form.alternativeMarriageCalculation ||
        form.alternativeMarriageYear,
    )
  ) {
    onConflict?.(
      "Additional Form 1095-A amounts were not applied. Review shared policy allocations and marriage-year calculations on Form 8962 before filing.",
    );
    return base;
  }
  if (base.months && incoming.months) {
    const length = Math.min(12, Math.max(base.months.length, incoming.months.length));
    const months: Form8962Month[] = [];
    let filled = false;
    const conflictingMonths: number[] = [];
    for (let i = 0; i < length; i += 1) {
      const existing = base.months[i] ?? ZERO_MONTH;
      const next = incoming.months[i] ?? ZERO_MONTH;
      if (isZeroMonth(next) || sameMonth(existing, next)) {
        months.push(existing);
      } else if (isZeroMonth(existing)) {
        months.push(next);
        filled = true;
      } else {
        conflictingMonths.push(i + 1);
        months.push({
          enrollmentPremiumsCents: sumSafeCents([existing.enrollmentPremiumsCents, next.enrollmentPremiumsCents]),
          aptcCents: sumSafeCents([existing.aptcCents, next.aptcCents]),
          slcspCents: existing.slcspCents || next.slcspCents,
        });
        filled = true;
      }
    }
    if (conflictingMonths.length > 0) {
      if (!distinctFiles) {
        onConflict?.(
          "Overlapping Form 1095-A policies could be repeated submissions. Submit all policies together against a clean Form 8962.",
        );
        return base;
      }
      onConflict?.(
        `Form 1095-A policies overlap in month(s) ${conflictingMonths.join(", ")}. Added columns A and C and used one column B benchmark. Verify the SLCSP, especially for different states or marriage, and check for corrected or shared policies before filing.`,
      );
    }
    return filled ? { ...base, months } : base;
  }

  if (base.months && incoming.annual) {
    if (!isZeroMonth(incoming.annual)) {
      onConflict?.(
        "New Form 1095-A reports annual totals while the return already has monthly Form 8962 entries. Kept existing monthly entries; review Form 8962 before filing.",
      );
    }
    return base;
  }

  if (base.annual && incoming.months) {
    if (incoming.months.some((month) => !isZeroMonth(month))) {
      onConflict?.(
        "New Form 1095-A reports monthly entries while the return already has annual Form 8962 totals. Kept existing annual totals; review Form 8962 before filing.",
      );
    }
    return base;
  }

  if (base.annual && incoming.annual) {
    if (isZeroMonth(incoming.annual) || sameMonth(base.annual, incoming.annual)) return base;
    if (isZeroMonth(base.annual)) return { ...base, annual: incoming.annual };
    onConflict?.(
      "New Form 1095-A reports different annual totals than the return's existing Form 8962. Kept existing Form 8962 values; review Form 8962 before filing.",
    );
    return base;
  }

  if (!base.months && incoming.months) return { ...base, months: incoming.months };
  if (!base.annual && incoming.annual) return { ...base, annual: incoming.annual };
  return base;
}

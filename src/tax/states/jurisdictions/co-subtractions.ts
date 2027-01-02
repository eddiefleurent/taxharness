import { d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";
import { cappedCharitableDeductionCents } from "../itemized-deductions.js";
import type { StateFederalContext } from "../types.js";

const CO_CHARITABLE_THRESHOLD_CENTS = d(500);

function coSpouseSsExclusionCents(taxableCents: number, is65Plus: boolean, is55Plus: boolean, unlimited55To64: boolean): number {
  if (taxableCents <= 0) return 0;
  if (is65Plus) return taxableCents;
  if (is55Plus) return unlimited55To64 ? taxableCents : Math.min(taxableCents, d(20_000));
  return 0;
}

function coSocialSecuritySubtractionCents(
  input: TaxReturnInput,
  ssTaxableCents: number,
  federalAgiCents: number,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
): readonly [number, number] {
  if (ssTaxableCents <= 0) return [0, 0] as const;
  const isJoint = isJointSpouseReturn(input);
  const agiLimitCents = isJoint ? d(95_000) : d(75_000);
  const unlimited55To64 = input.taxYear >= 2025 && federalAgiCents <= agiLimitCents;
  const ssa1099s = includedSsa1099s(input.ssa1099s, isJoint);
  const primaryGross = Math.max(
    0,
    sumSafeCents(ssa1099s.filter((s) => (s.recipient ?? "primary") === "primary").map((s) => s.box5NetBenefitsCents)),
  );
  const spouseGross = Math.max(0, sumSafeCents(ssa1099s.filter((s) => s.recipient === "spouse").map((s) => s.box5NetBenefitsCents)));
  const totalGross = isJoint ? sumSafeCents([primaryGross, spouseGross]) : primaryGross;
  const primaryTaxable = totalGross > 0 ? applyRationalRate(ssTaxableCents, BigInt(primaryGross), BigInt(totalGross)) : ssTaxableCents;
  const spouseTaxable = totalGross > 0 ? sumSafeCents([ssTaxableCents, -primaryTaxable]) : 0;
  const primaryExempt = coSpouseSsExclusionCents(
    primaryTaxable,
    isPrimaryAtLeastAge(input, 65),
    isPrimaryAtLeastAge(input, 55),
    unlimited55To64,
  );
  const spouseExempt = isJoint
    ? coSpouseSsExclusionCents(spouseTaxable, isSpouseAtLeastAge(input, 65), isSpouseAtLeastAge(input, 55), unlimited55To64)
    : 0;
  const cappedPrimary = Math.min(primaryTaxable, primaryExempt);
  const cappedSpouse = Math.min(spouseTaxable, spouseExempt);
  return [cappedPrimary, cappedSpouse] as const;
}

function coPensionSubtractionForOwner(
  qualifyingIncomeCents: number,
  ssSubtractionCents: number,
  is65Plus: boolean,
  is55Plus: boolean,
): number {
  if (qualifyingIncomeCents <= 0) return 0;
  const capCents = is65Plus ? d(24_000) : is55Plus ? d(20_000) : 0;
  if (capCents <= 0) return 0;
  return Math.min(qualifyingIncomeCents, Math.max(0, sumSafeCents([capCents, -ssSubtractionCents])));
}

export function coRetirementSubtractions(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const [primarySsSubtractionCents, spouseSsSubtractionCents] = coSocialSecuritySubtractionCents(
    input,
    federal.socialSecurityTaxableCents ?? 0,
    federal.agiCents,
    math.applyRationalRate,
  );
  const ssSubtractionCents = math.line(sumSafeCents([primarySsSubtractionCents, spouseSsSubtractionCents]));
  const primaryPensionIncomeCents = sumSafeCents([
    federal.primaryTaxableNonIraPensionCents ?? 0,
    federal.primaryTaxableIraDistributionCents ?? 0,
  ]);
  const spousePensionIncomeCents = sumSafeCents([
    federal.spouseTaxableNonIraPensionCents ?? 0,
    federal.spouseTaxableIraDistributionCents ?? 0,
  ]);
  const pensionSubtractionCents = math.line(
    sumSafeCents([
      coPensionSubtractionForOwner(
        primaryPensionIncomeCents,
        primarySsSubtractionCents,
        isPrimaryAtLeastAge(input, 65),
        isPrimaryAtLeastAge(input, 55),
      ),
      isJointSpouseReturn(input)
        ? coPensionSubtractionForOwner(
            spousePensionIncomeCents,
            spouseSsSubtractionCents,
            isSpouseAtLeastAge(input, 65),
            isSpouseAtLeastAge(input, 55),
          )
        : 0,
    ]),
  );
  return { ssSubtractionCents, pensionSubtractionCents };
}

export function coCharitableSubtractionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  if (federal.usedItemizedDeduction === true) return 0;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const scheduleCashCents = math.line(input.scheduleA?.charitableCashCents ?? 0);
  const nonItemizerCashCents = math.line(input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0);
  const floorCents = math.applyRate(Math.max(0, federal.agiCents), params.federal.charitableAgiFloorRate ?? 0);
  const { charitableDeductibleCents } = cappedCharitableDeductionCents(
    input.scheduleA,
    federal.agiCents,
    floorCents,
    params,
    math,
    Math.max(0, sumSafeCents([nonItemizerCashCents, -scheduleCashCents])),
  );
  return Math.max(
    0,
    sumSafeCents([
      math.line(charitableDeductibleCents),
      -CO_CHARITABLE_THRESHOLD_CENTS,
      -(federal.nonItemizerCharitableDeductionCents ?? 0),
    ]),
  );
}

import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { filerCount, isJointSpouseReturn, stateFicaDeductionCents } from "../brackets.js";

export const PART_B_RATE = 50_000;
export const SURTAX_RATE = 40_000;
const MA_FICA_CAP_CENTS = d(2_000);
export const MA_DEPENDENT_EXEMPTION_CENTS = d(1_000);
export const MA_SENIOR_EXEMPTION_CENTS = d(700);
export const MA_BLIND_EXEMPTION_CENTS = d(2_200);

export const MA_CFTC_PER_QUALIFYING_PERSON_CENTS: Record<TaxYear, number> = {
  2022: 0,
  2023: d(310),
  2024: d(440),
  2025: d(440),
  2026: d(440),
};
export const MA_CFTC_ELIGIBLE: Partial<Record<FilingStatus, boolean>> = { single: true, mfj: true, hoh: true };
export const MA_EITC_RATE_MILLIONTHS: Record<TaxYear, number> = {
  2022: 300_000,
  2023: 400_000,
  2024: 400_000,
  2025: 400_000,
  2026: 400_000,
};
export const MA_EITC_ELIGIBLE: Partial<Record<FilingStatus, boolean>> = { single: true, mfj: true, hoh: true };

export const SHORT_TERM_RATE: Record<TaxYear, number> = { 2022: 120_000, 2023: 85_000, 2024: 85_000, 2025: 85_000, 2026: 85_000 };

export const MA_RENTAL_CAP_CENTS: Record<TaxYear, Record<FilingStatus, number>> = {
  2022: { single: d(3_000), hoh: d(3_000), mfj: d(3_000), mfs: d(1_500) },
  2023: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
  2024: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
  2025: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
  2026: { single: d(4_000), hoh: d(4_000), mfj: d(4_000), mfs: d(2_000) },
};

export const MA_FED_CAPLOSS_LIMIT: Record<FilingStatus, number> = { single: d(3_000), hoh: d(3_000), mfj: d(3_000), mfs: d(1_500) };

export const MA_CAPLOSS_INT_DIV_LIMIT: Record<FilingStatus, number> = { single: d(2_000), hoh: d(2_000), mfj: d(2_000), mfs: d(1_000) };

export function maCftcQualifying(input: TaxReturnInput): { qualifyingPersons: number; unknownDependentEligibility: boolean } {
  const deps = input.federalDependentCredits?.dependents ?? [];
  let directCount = 0;
  let unknownDependentEligibility = false;
  for (const dep of deps) {
    const qualifiesByAge = dep.age !== undefined && (dep.age < 13 || dep.age >= 65);
    if (qualifiesByAge || dep.isDisabled === true) {
      directCount += 1;
    } else if (dep.age === undefined) {
      unknownDependentEligibility = true;
    }
  }
  const disabledSpouse = filerCount(input) === 2 && input.spouseIncapableOfSelfCare === true ? 1 : 0;
  const totalDirect = directCount + disabledSpouse;
  if (unknownDependentEligibility && input.dependentCareQualifyingPersons !== undefined) {
    return { qualifyingPersons: Math.max(totalDirect, input.dependentCareQualifyingPersons), unknownDependentEligibility: false };
  }
  if (deps.length === 0 && input.spouseIncapableOfSelfCare === undefined && input.dependentCareQualifyingPersons !== undefined) {
    return { qualifyingPersons: Math.max(totalDirect, input.dependentCareQualifyingPersons), unknownDependentEligibility: false };
  }
  return { qualifyingPersons: totalDirect, unknownDependentEligibility };
}

export function maFicaDeductionCents(
  input: TaxReturnInput,
  federal: { primaryDeductibleHalfSeTaxCents?: number; spouseDeductibleHalfSeTaxCents?: number; deductibleHalfSeTaxCents?: number },
  math: Parameters<typeof stateFicaDeductionCents>[1],
): number {
  const joint = isJointSpouseReturn(input);
  const primaryW2s = joint ? input.w2s.filter((w2) => w2.owner !== "spouse") : input.w2s;
  const spouseW2s = joint ? input.w2s.filter((w2) => w2.owner === "spouse") : [];
  const primaryW2FicaCents = stateFicaDeductionCents({ ...input, w2s: primaryW2s }, math);
  const spouseW2FicaCents = joint ? stateFicaDeductionCents({ ...input, w2s: spouseW2s }, math) : 0;
  const primaryHalfSeCents = federal.primaryDeductibleHalfSeTaxCents ?? federal.deductibleHalfSeTaxCents ?? 0;
  const spouseHalfSeCents = joint ? (federal.spouseDeductibleHalfSeTaxCents ?? 0) : 0;
  const primarySeTaxCents = sumSafeCents([primaryHalfSeCents, primaryHalfSeCents]);
  const spouseSeTaxCents = sumSafeCents([spouseHalfSeCents, spouseHalfSeCents]);
  return sumSafeCents([
    Math.min(MA_FICA_CAP_CENTS, sumSafeCents([primaryW2FicaCents, primarySeTaxCents])),
    joint ? Math.min(MA_FICA_CAP_CENTS, sumSafeCents([spouseW2FicaCents, spouseSeTaxCents])) : 0,
  ]);
}

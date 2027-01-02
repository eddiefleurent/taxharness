import { d, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import type { Rational } from "../../core/money.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, RoundingMode, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { roundStateRatio, ZERO } from "../apportionment-ratio.js";
import {
  applyMillionths,
  buildCalculatedStateResult,
  computeFlatTaxCents,
  dependentCount,
  federalObligationCents,
  isJointSpouseReturn,
  isQss,
  resolveStateScheduleAComponents,
  seniorCount,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { maSeniorCircuitBreakerWarnings } from "../credit-advisory-warnings.js";
import { cappedCharitableDeductionCents } from "../itemized-deductions.js";
import { daysInTaxYear, resolvePartYearResidentDays } from "../move-dates.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { isWageOnlyIncome } from "../ostc-eligibility.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";
import { maHalfSeTaxAddbackCents, maRetirementContributionAddbackCents } from "./ma-disallowed-deductions.js";
import {
  MA_BLIND_EXEMPTION_CENTS,
  MA_CAPLOSS_INT_DIV_LIMIT,
  MA_CFTC_ELIGIBLE,
  MA_CFTC_PER_QUALIFYING_PERSON_CENTS,
  MA_DEPENDENT_EXEMPTION_CENTS,
  MA_EITC_ELIGIBLE,
  MA_EITC_RATE_MILLIONTHS,
  MA_FED_CAPLOSS_LIMIT,
  MA_RENTAL_CAP_CENTS,
  MA_SENIOR_EXEMPTION_CENTS,
  maCftcQualifying,
  maFicaDeductionCents,
  PART_B_RATE,
  SHORT_TERM_RATE,
  SURTAX_RATE,
} from "./ma-params.js";

function maSourcedW2s(input: TaxReturnInput, math: Parameters<typeof maFicaDeductionCents>[2]): TaxReturnInput["w2s"] {
  const isMa = (state: string) => state.trim().toUpperCase() === "MA";
  return input.w2s.flatMap((w2) => {
    if (!w2.additionalStates?.length) return isMa(w2.state) ? [w2] : [];
    if (w2.box1WagesCents === 0) return [];
    const maWages = Math.min(
      w2.box1WagesCents,
      sumSafeCents([
        isMa(w2.state) ? w2.box16StateWagesCents : 0,
        ...w2.additionalStates.filter(({ state }) => isMa(state)).map(({ incomeCents }) => incomeCents ?? 0),
      ]),
    );
    if (maWages === 0) return [];
    if (maWages === w2.box1WagesCents) return [w2];
    const allocate = (cents: number) => math.applyRationalRate(cents, BigInt(maWages), BigInt(w2.box1WagesCents));
    return [
      {
        ...w2,
        box1WagesCents: maWages,
        box3SsWagesCents: allocate(w2.box3SsWagesCents),
        box5MedicareWagesCents: w2.box5MedicareWagesCents === undefined ? maWages : allocate(w2.box5MedicareWagesCents),
        socialSecurityTaxWithheldCents: allocate(w2.socialSecurityTaxWithheldCents),
        box6MedicareWithheldCents: allocate(w2.box6MedicareWithheldCents),
      },
    ];
  });
}

const LIMITED_INCOME_RATE = 100_000;

const SURTAX_THRESHOLD: Partial<Record<TaxYear, number>> = {
  2023: d(1_000_000),
  2024: d(1_053_750),
  2025: d(1_083_150),
  2026: d(1_107_750),
};

const EXEMPTION_CENTS: Record<FilingStatus, number> = { single: d(4_400), mfs: d(4_400), hoh: d(6_800), mfj: d(8_800) };

const NO_TAX_STATUS_CENTS: Partial<Record<FilingStatus, number>> = { single: d(8_000), hoh: d(14_400), mfj: d(16_400) };

const LIMITED_INCOME_CEILING_CENTS: Partial<Record<FilingStatus, number>> = { single: d(14_000), hoh: d(25_200), mfj: d(28_700) };

function applyMaLimitedIncomeCredit(
  filingStatus: FilingStatus,
  maAgiCents: number,
  taxBeforeCreditCents: number,
  roundingMode: RoundingMode,
  dependents: number,
): { limitedIncomeCreditCents: number; totalTaxCents: number } {
  const baseNtsThreshold = NO_TAX_STATUS_CENTS[filingStatus];
  const baseLicCeiling = LIMITED_INCOME_CEILING_CENTS[filingStatus];
  if (baseNtsThreshold === undefined || baseLicCeiling === undefined) {
    return { limitedIncomeCreditCents: 0, totalTaxCents: taxBeforeCreditCents };
  }
  const dependentAddOn = filingStatus === "hoh" || filingStatus === "mfj" ? Math.max(0, dependents) : 0;
  const ntsThreshold = sumSafeCents([baseNtsThreshold, dependentAddOn * d(1_000)]);
  const licCeiling = sumSafeCents([baseLicCeiling, dependentAddOn * d(1_750)]);
  if (maAgiCents <= ntsThreshold) {
    return { limitedIncomeCreditCents: taxBeforeCreditCents, totalTaxCents: 0 };
  }
  if (maAgiCents <= licCeiling) {
    const capTaxCents = computeFlatTaxCents(sumSafeCents([maAgiCents, -ntsThreshold]), LIMITED_INCOME_RATE, roundingMode);
    if (capTaxCents < taxBeforeCreditCents) {
      return { limitedIncomeCreditCents: sumSafeCents([taxBeforeCreditCents, -capTaxCents]), totalTaxCents: capTaxCents };
    }
  }
  return { limitedIncomeCreditCents: 0, totalTaxCents: taxBeforeCreditCents };
}

export function maFloorlessCharitableDeductionCents(
  input: TaxReturnInput,
  agiCents: number,
  enteredCharitableCashCents: number | undefined,
  math: LineMath,
): number {
  if (!input.scheduleA) return 0;
  return cappedCharitableDeductionCents(
    { ...input.scheduleA, charitableCashCents: enteredCharitableCashCents ?? input.scheduleA.charitableCashCents },
    agiCents,
    0,
    taxParamsFor(input.taxYear, input.filingStatus, isQss(input)),
    math,
  ).charitableDeductibleCents;
}

export const MA_STATE_MODULE: StateModule<"MA"> = {
  code: "MA",
  calculate: (input, federal, math) => {
    const status = isQss(input) ? "single" : input.filingStatus;
    const subtraction = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const fedCapLossDeductionCents =
      federal.combinedCapitalGainLossCents < 0 ? Math.min(MA_FED_CAPLOSS_LIMIT[status], -federal.combinedCapitalGainLossCents) : 0;
    const muni = stateMuniInterestSummary(input, "MA", math);
    const refund = everyStateRefundSubtraction(federal, math);
    const nonTreasuryIntDivCents = Math.max(
      0,
      sumSafeCents([federal.taxableInterestCents, federal.ordinaryDividendsCents, muni.outOfStateMuniInterestCents, -subtraction]),
    );
    const maCapLossOffsetCents =
      federal.combinedCapitalGainLossCents < 0
        ? Math.min(MA_CAPLOSS_INT_DIV_LIMIT[status], -federal.combinedCapitalGainLossCents, nonTreasuryIntDivCents)
        : 0;
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const halfSeTaxAddbackCents = maHalfSeTaxAddbackCents(input, federal);
    const retirementAddbackCents = maRetirementContributionAddbackCents(federal);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "MA", math);
    const maAgiCents = taxableAfter(
      sumSafeCents([
        federal.agiCents,
        fedCapLossDeductionCents,
        halfSeTaxAddbackCents,
        retirementAddbackCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
      ]),
      sumSafeCents([subtraction, refund.cents, ssSubtractionCents, maCapLossOffsetCents]),
    );
    const scheduleAComponents = resolveStateScheduleAComponents(input, federal.agiCents, math, federal);
    const scheduleACharityCents =
      input.taxYear >= 2026 && input.scheduleA
        ? maFloorlessCharitableDeductionCents(input, federal.agiCents, federal.scheduleA?.enteredCharitableCashCents, math)
        : Math.max(0, federal.charitableDeductionCents ?? scheduleAComponents?.charitableDeductibleCents ?? 0);
    const nonItemizerCharityCents = input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0;
    const charitableDeductionCents = input.taxYear >= 2023 ? (input.scheduleA ? scheduleACharityCents : nonItemizerCharityCents) : 0;
    const blindCount = Number(input.primaryBlind === true) + Number(isJointSpouseReturn(input) && input.spouseBlind === true);
    const exemptionCents = sumSafeCents([
      EXEMPTION_CENTS[status],
      dependentCount(input) * MA_DEPENDENT_EXEMPTION_CENTS,
      seniorCount(input) * MA_SENIOR_EXEMPTION_CENTS,
      blindCount * MA_BLIND_EXEMPTION_CENTS,
    ]);
    const ficaDeductionCents = maFicaDeductionCents(input, federal, math);
    const shortTermGainCents = Math.min(Math.max(0, federal.netShortTermGainLossCents), Math.max(0, federal.combinedCapitalGainLossCents));
    const rentPaidCents = math.line(input.maRentPaidCents ?? 0);
    const rentalDeductionCents = Math.min(MA_RENTAL_CAP_CENTS[input.taxYear][status], math.applyRationalRate(rentPaidCents, 1n, 2n));
    const appliedRentalDeductionCents = Math.min(
      rentalDeductionCents,
      taxableAfter(maAgiCents, sumSafeCents([shortTermGainCents, ficaDeductionCents, exemptionCents])),
    );
    const afterExemption = taxableAfter(maAgiCents, sumSafeCents([exemptionCents, ficaDeductionCents, appliedRentalDeductionCents]));
    const surtaxThreshold = SURTAX_THRESHOLD[input.taxYear];
    const cftcEligible = Boolean(MA_CFTC_ELIGIBLE[status]) && input.taxYear >= 2023;
    const cftc = maCftcQualifying(input);
    const cftcCents = cftcEligible ? cftc.qualifyingPersons * MA_CFTC_PER_QUALIFYING_PERSON_CENTS[input.taxYear] : 0;
    const cftcWarnings =
      cftcEligible && cftc.unknownDependentEligibility
        ? [
            {
              code: "MA_CFTC_DEPENDENT_AGE_UNKNOWN" as const,
              message:
                "Massachusetts Child and Family Tax Credit applies to dependents under age 13, age 65+, or incapable of self-care. Enter dependent age/disability or dependentCareQualifyingPersons to claim the credit.",
            },
          ]
        : [];
    const maEitcCents = MA_EITC_ELIGIBLE[status]
      ? applyMillionths(federal.earnedIncomeCreditCents ?? 0, MA_EITC_RATE_MILLIONTHS[input.taxYear], math)
      : 0;
    const computeTaxComponents = (
      taxableCents: number,
      partACapCents: number,
      requestedCharityCents: number,
      investmentCents: number,
      eitcScale?: Rational,
      cftcScale?: Rational,
    ) => {
      const partACents = Math.min(partACapCents, taxableCents);
      const charityCents = Math.min(requestedCharityCents, taxableAfter(taxableCents, investmentCents));
      const partBCents = taxableAfter(sumSafeCents([taxableCents, -partACents]), charityCents);
      const partBTaxCents = computeFlatTaxCents(partBCents, PART_B_RATE, input.roundingMode);
      const partATaxCents = computeFlatTaxCents(partACents, SHORT_TERM_RATE[input.taxYear], input.roundingMode);
      const surtaxBaseCents = surtaxThreshold === undefined ? 0 : taxableAfter(taxableAfter(taxableCents, charityCents), surtaxThreshold);
      const surtaxCents = surtaxThreshold === undefined ? 0 : computeFlatTaxCents(surtaxBaseCents, SURTAX_RATE, input.roundingMode);
      const taxBeforeCreditCents = sumSafeCents([partBTaxCents, partATaxCents, surtaxCents]);
      const { limitedIncomeCreditCents, totalTaxCents } = applyMaLimitedIncomeCredit(
        status,
        maAgiCents,
        taxBeforeCreditCents,
        input.roundingMode,
        dependentCount(input),
      );
      const scaledCftcCents = cftcScale ? math.applyRationalRate(cftcCents, cftcScale.num, cftcScale.den) : cftcCents;
      const scaledEitcCents = eitcScale ? math.applyRationalRate(maEitcCents, eitcScale.num, eitcScale.den) : maEitcCents;
      const refundableCreditsCents = sumSafeCents([scaledCftcCents, scaledEitcCents]);
      return {
        partBTaxCents,
        partATaxCents,
        surtaxCents,
        limitedIncomeCreditCents,
        totalTaxCents,
        refundableCreditsCents,
        scaledCftcCents,
        scaledEitcCents,
        charityCents,
      };
    };
    const investmentCents = sumSafeCents([
      nonTreasuryIntDivCents,
      -maCapLossOffsetCents,
      Math.max(0, federal.combinedCapitalGainLossCents),
    ]);
    const full = computeTaxComponents(afterExemption, shortTermGainCents, charitableDeductionCents, investmentCents);
    const residentWarnings = [...cftcWarnings, ...muni.muniInterestWarnings, ...maSeniorCircuitBreakerWarnings(input, federal, maAgiCents)];
    const residentBase = buildCalculatedStateResult(input, math, {
      code: "MA",
      formName: "Form 1",
      taxableIncomeCents: afterExemption,
      totalTaxCents: full.totalTaxCents,
      refundableCreditsCents: full.refundableCreditsCents,
      ...(residentWarnings.length > 0 && { warnings: residentWarnings }),
      lines: stateLines([
        ...refund.rows,
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Massachusetts PTET federal deduction add-back", ptetAddbackCents] as const] : []),
        ...(retirementAddbackCents > 0
          ? [["RET-ADD", "Massachusetts disallowed IRA and self-employed retirement deductions", retirementAddbackCents] as const]
          : []),
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Massachusetts taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(rentalDeductionCents > 0
          ? ([
              ["14a", "Qualified Massachusetts rent paid", rentPaidCents],
              ["14", "Massachusetts rental deduction", rentalDeductionCents],
            ] as const)
          : []),
        ["1", "Income after exemption, FICA, and U.S. obligation subtraction", afterExemption],
        ["2", "Part B income tax (5%)", full.partBTaxCents],
        ["3", "Part A short-term capital gains tax", full.partATaxCents],
        ["4", "4% surtax", full.surtaxCents],
        ["4b", "Limited income credit", full.limitedIncomeCreditCents],
        ["4c", "Child and family tax credit", full.scaledCftcCents],
        ["4d", "Massachusetts earned income credit", full.scaledEitcCents],
        ["5", "Massachusetts income tax", full.totalTaxCents],
        ["43", "Massachusetts earned income credit", full.scaledEitcCents],
        ["46", "Child and family tax credit", full.scaledCftcCents],
      ]),
    });
    if (charitableDeductionCents > 0) residentBase.state.maCharitableDeductionAllowedCents = full.charityCents;
    const { absorbedRefundableCreditsCents: _maAbsorbed, ...maBaseState } = residentBase.state;
    const { absorbedRefundableCreditsCents: _maOutAbsorbed, ...maBaseOut } = residentBase;
    const resident = {
      ...maBaseOut,
      state: {
        ...maBaseState,
        totalTaxCents: math.line(full.totalTaxCents),
        ...(full.refundableCreditsCents > 0 ? { refundableCreditsCents: math.line(full.refundableCreditsCents) } : {}),
      },
    };
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => maAgiCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const allDays = daysInTaxYear(input.taxYear);
          const resolvedResidentDays = resolvePartYearResidentDays(entry, input.taxYear);
          const exemptionRatio =
            entry.residency === "part_year" && resolvedResidentDays !== undefined
              ? roundStateRatio({ num: BigInt(Math.min(allDays, resolvedResidentDays)), den: BigInt(allDays) }, 10_000n)
              : ratio;
          const sourcedMaAgiCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.min(maAgiCents, Math.max(0, math.line(entry.stateSourceIncomeCents)))
              : prorate(maAgiCents);
          const proratedExemptionCents = math.applyRationalRate(exemptionCents, exemptionRatio.num, exemptionRatio.den);
          const sourcedW2s = maSourcedW2s(input, math);
          const sourcedFicaCents =
            isWageOnlyIncome(input, federal) && sumSafeCents(sourcedW2s.map((w2) => w2.box1WagesCents)) === sourcedMaAgiCents
              ? maFicaDeductionCents({ ...input, w2s: sourcedW2s }, {}, math)
              : prorate(ficaDeductionCents);
          const proratedShortTermCents = prorate(shortTermGainCents);
          const nrpyRentalDeductionCents = entry.residency === "nonresident" ? 0 : rentalDeductionCents;
          const appliedNrpyRentalDeductionCents = Math.min(
            nrpyRentalDeductionCents,
            taxableAfter(sourcedMaAgiCents, sumSafeCents([proratedShortTermCents, sourcedFicaCents, proratedExemptionCents])),
          );
          const sourcedTaxableCents = taxableAfter(
            sourcedMaAgiCents,
            sumSafeCents([proratedExemptionCents, sourcedFicaCents, appliedNrpyRentalDeductionCents]),
          );
          const cftcScale = entry.residency === "nonresident" ? ZERO : exemptionRatio;
          const eitcScale = entry.residency === "nonresident" ? ZERO : exemptionRatio;
          const sourced = computeTaxComponents(
            sourcedTaxableCents,
            proratedShortTermCents,
            prorate(charitableDeductionCents),
            prorate(investmentCents),
            eitcScale,
            cftcScale,
          );
          const ratioLabel = (Number(ratio.num) / 10_000).toFixed(4);
          const apportionmentWarnings = [
            ...(entry.residency === "part_year" && resolvedResidentDays === undefined
              ? [
                  {
                    code: "MA_RESIDENCY_DAYS_REQUIRED" as const,
                    message:
                      "Enter Massachusetts residency days or dates to calculate the Form 1-NR/PY part-year personal exemption, EITC, and Child and Family Tax Credit.",
                  },
                ]
              : []),
            ...(shortTermGainCents > 0 && ratio.num > 0n && ratio.num < ratio.den
              ? [
                  {
                    code: "MA_PART_A_GAIN_PRORATED_ESTIMATE" as const,
                    message:
                      "Massachusetts Part A short-term capital gains were prorated by overall income ratio; verify MA-sourced gains on Form 1-NR/PY.",
                  },
                ]
              : []),
          ];
          return {
            formName: "Form 1-NR/PY",
            taxableIncomeCents: sourcedTaxableCents,
            totalTaxCents: sourced.totalTaxCents,
            ...(sourced.refundableCreditsCents > 0 ? { refundableCreditsCents: sourced.refundableCreditsCents } : {}),
            paymentLines: { withholding: "42", estimated: "44", refund: "58", owed: "59" },
            lines: stateLines([
              ["14f", "Total income from all sources (MA AGI)", maAgiCents],
              ["14d", `Massachusetts source income (ratio ${ratioLabel})`, sourcedMaAgiCents],
              ...(nrpyRentalDeductionCents > 0
                ? ([
                    ["18a", "Qualified Massachusetts rent paid", rentPaidCents],
                    ["18", "Massachusetts rental deduction", nrpyRentalDeductionCents],
                  ] as const)
                : []),
              ["22", "Prorated personal exemption", proratedExemptionCents],
              ["25", "Massachusetts taxable income", sourcedTaxableCents],
              ["26", "Part B income tax (5%)", sourced.partBTaxCents],
              ["27", "Part A short-term capital gains tax", sourced.partATaxCents],
              ["32b", "4% surtax on taxable income over threshold", sourced.surtaxCents],
              ["33", "Limited income credit (Schedule NTS-L-NR/PY)", sourced.limitedIncomeCreditCents],
              ["34", "Massachusetts income tax", sourced.totalTaxCents],
              ["47", "Massachusetts earned income credit", sourced.scaledEitcCents],
              ["50", "Child and family tax credit", sourced.scaledCftcCents],
            ]),
            ...(apportionmentWarnings.length > 0 && { warnings: apportionmentWarnings }),
          };
        },
      },
    };
  },
};

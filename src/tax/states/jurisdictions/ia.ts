import type { EngineWarning } from "../../core/engine-warning.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import {
  applyMillionths,
  buildCalculatedStateResult,
  computeFlatTaxCents,
  computeProgressiveTaxCents,
  dependentCount,
  federalObligationCents,
  isJointSpouseReturn,
  isQss,
  seniorCount,
  splitRefundableCredits,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { GENERIC_PAYMENT_LINES, outOfStateLossWarning, partYearCreditWarning } from "../part-year-methods.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";
import { calculateIaLocalSurtax } from "./ia-local-surtax.js";

const IA_FLAT = 38_000;
const IA_FILER_EXEMPTION_CREDIT_CENTS: Record<FilingStatus, number> = { single: d(40), mfs: d(40), hoh: d(80), mfj: d(80) };
const IA_DEPENDENT_EXEMPTION_CREDIT_CENTS = d(40);
const IA_SENIOR_EXEMPTION_CREDIT_CENTS = d(20);
const IA_EITC_RATE_MILLIONTHS = 150_000;

interface IaCdccTier {
  belowCents: number;
  rateMillionths: number;
}

const IA_CDCC_TIERS: readonly IaCdccTier[] = [
  { belowCents: d(10_000), rateMillionths: 750_000 },
  { belowCents: d(20_000), rateMillionths: 650_000 },
  { belowCents: d(25_000), rateMillionths: 550_000 },
  { belowCents: d(35_000), rateMillionths: 500_000 },
  { belowCents: d(40_000), rateMillionths: 400_000 },
  { belowCents: d(90_000), rateMillionths: 300_000 },
];

function iaCdccRateMillionths(iowaIncomeCents: number): number {
  for (const tier of IA_CDCC_TIERS) {
    if (iowaIncomeCents < tier.belowCents) return tier.rateMillionths;
  }
  return 0;
}

const IA_ALT_TAX_GROUP: Record<FilingStatus, "single" | "family" | "mfs"> = { single: "single", mfj: "family", hoh: "family", mfs: "mfs" };
const IA_LOW_INCOME_THRESHOLD_UNDER_65_CENTS: Record<"single" | "family", number> = { single: d(9_000), family: d(13_500) };
const IA_LOW_INCOME_THRESHOLD_65_PLUS_CENTS: Record<"single" | "family", number> = { single: d(24_000), family: d(32_000) };
const IA_ALT_TAX_RATE_MILLIONTHS: Record<TaxYear, number> = { 2022: 85_300, 2023: 60_000, 2024: 57_000, 2025: 43_000, 2026: 43_000 };
const IA_MFS_ALT_TAX_WARNING: EngineWarning = {
  code: "IA_MFS_ALTERNATE_TAX_COMBINED_INCOME",
  message:
    "Iowa low-income exemption and Form 41-145 alternate tax for Married Filing Separately require both spouses' combined net income, which is not collected; regular tax applied.",
};

const IA_2022_BOUNDS = [1_743, 3_486, 6_972, 15_687, 26_145, 34_860, 52_290, 78_435];
const IA_SCHEDULES: Record<TaxYear, { jointBounds: readonly number[]; otherBounds: readonly number[]; rates: readonly number[] } | null> = {
  2022: {
    jointBounds: IA_2022_BOUNDS,
    otherBounds: IA_2022_BOUNDS,
    rates: [3_300, 6_700, 22_500, 41_400, 56_300, 59_600, 62_500, 74_400, 85_300],
  },
  2023: { jointBounds: [12_000, 60_000, 150_000], otherBounds: [6_000, 30_000, 75_000], rates: [44_000, 48_200, 57_000, 60_000] },
  2024: { jointBounds: [12_420, 62_100], otherBounds: [6_210, 31_050], rates: [44_000, 48_200, 57_000] },
  2025: null,
  2026: null,
};

export const IA_STATE_MODULE: StateModule<"IA"> = {
  code: "IA",
  adjustAfterOtherStateCredit({ input, residency, state, statutory, otherStateTaxCreditCents, ostcEligibleTaxCents, math }) {
    if (otherStateTaxCreditCents <= 0 || (residency !== "full_year" && residency !== "part_year")) return { deltaCents: 0 };
    const isPartYear = residency === "part_year";
    const targetLines = isPartYear ? statutory?.lines : state.lines;
    const surtaxLine = targetLines?.find((row) => row.line === "19");
    if (!targetLines || !surtaxLine || surtaxLine.amountCents <= 0) return { deltaCents: 0 };
    const postOstcBaseCents = Math.max(0, sumSafeCents([ostcEligibleTaxCents, -otherStateTaxCreditCents]));
    const recomputed = calculateIaLocalSurtax(input, postOstcBaseCents, math);
    if (!recomputed.configured) return { deltaCents: 0 };
    const deltaCents = Math.max(0, sumSafeCents([surtaxLine.amountCents, -recomputed.localTaxCents]));
    if (deltaCents === 0) return { deltaCents: 0 };
    const updatedSurtaxCents = Math.max(0, sumSafeCents([surtaxLine.amountCents, -deltaCents]));
    const updatedLines = targetLines.map((row) => {
      if (row.line === "19") return { ...row, amountCents: updatedSurtaxCents };
      if (!isPartYear && row.line === "5") return { ...row, amountCents: Math.max(0, sumSafeCents([row.amountCents, -deltaCents])) };
      return row;
    });
    return isPartYear
      ? { statutoryLines: updatedLines, deltaCents, localTaxCents: updatedSurtaxCents }
      : { lines: updatedLines, deltaCents, localTaxCents: updatedSurtaxCents };
  },
  calculate: (input, federal, math) => {
    const useFederalTaxable = input.taxYear >= 2023;
    const isSeparate = input.filingStatus === "single" || input.filingStatus === "mfs";
    const deductionCents = useFederalTaxable ? 0 : d(isSeparate ? 2_210 : 5_450);
    const treasuryCents = federalObligationCents(input, federal.usTreasuryDividendCents, math);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const federalTaxDeductionCents = useFederalTaxable
      ? 0
      : Math.max(
          0,
          sumSafeCents([
            federal.federalIncomeTaxAfterCreditsCents,
            federal.federalNetInvestmentIncomeTaxCents,
            -(federal.earnedIncomeCreditCents ?? 0),
            -(federal.additionalChildTaxCreditCents ?? 0),
            -(federal.educationRefundableCreditCents ?? 0),
            -(federal.adoptionRefundableCreditCents ?? 0),
            -(federal.netPremiumTaxCreditCents ?? 0),
          ]),
        );
    const jointSpouse = isJointSpouseReturn(input);
    const retirementForOwner = (owner: "primary" | "spouse"): number =>
      Math.max(
        0,
        sumSafeCents([
          math.line(owner === "primary" ? (federal.primaryTaxableNonIraPensionCents ?? 0) : (federal.spouseTaxableNonIraPensionCents ?? 0)),
          math.line(
            owner === "primary" ? (federal.primaryTaxableIraDistributionCents ?? 0) : (federal.spouseTaxableIraDistributionCents ?? 0),
          ),
        ]),
      );
    const disabledForOwner = (owner: "primary" | "spouse"): boolean =>
      input.form1099Rs.some(
        (form) =>
          (form.owner ?? "primary") === owner &&
          (form.disabilityBeforeMinimumRetirementAge === true || form.box7DistributionCode.startsWith("3")),
      );
    const eligibleRetirementCents = sumSafeCents([
      isPrimaryAtLeastAge(input, 55) || disabledForOwner("primary") ? retirementForOwner("primary") : 0,
      jointSpouse && (isSpouseAtLeastAge(input, 55) || disabledForOwner("spouse")) ? retirementForOwner("spouse") : 0,
    ]);
    const retirementSubtractionCents =
      input.taxYear >= 2023 ? eligibleRetirementCents : Math.min(eligibleRetirementCents, jointSpouse ? d(12_000) : d(6_000));
    const incomeSubtractionsCents = math.line(sumSafeCents([treasuryCents, ssSubtractionCents, retirementSubtractionCents]));
    const subtraction = math.line(
      sumSafeCents([treasuryCents, ssSubtractionCents, deductionCents, federalTaxDeductionCents, retirementSubtractionCents]),
    );
    const ptetAddbackCents = ptetAddbackForStateCents(input, "IA", math);
    const muni = stateMuniInterestSummary(input, "IA", math);
    const baseCents = useFederalTaxable ? federal.taxableIncomeCents : federal.agiCents;
    const taxableIncomeCents = taxableAfter(sumSafeCents([baseCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]), subtraction);
    const cdccIncomeCents = useFederalTaxable
      ? taxableIncomeCents
      : taxableAfter(sumSafeCents([baseCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]), incomeSubtractionsCents);
    const schedule = IA_SCHEDULES[input.taxYear];
    const regularTaxCents = schedule
      ? computeProgressiveTaxCents(
          taxableIncomeCents,
          input.filingStatus === "mfj" ? schedule.jointBounds : schedule.otherBounds,
          schedule.rates,
          input.roundingMode,
        )
      : computeFlatTaxCents(taxableIncomeCents, IA_FLAT, input.roundingMode);
    const netIncomeBeforeDeductionCents = Math.max(0, sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents, -treasuryCents]));
    const seniors = seniorCount(input);
    let taxBeforeCreditsCents = regularTaxCents;
    let mfsAltTaxWarning: EngineWarning | undefined;
    const altTaxGroup = IA_ALT_TAX_GROUP[input.filingStatus];
    if (altTaxGroup === "mfs") {
      if (regularTaxCents > 0) mfsAltTaxWarning = IA_MFS_ALT_TAX_WARNING;
    } else {
      const thresholdCents =
        seniors > 0 ? IA_LOW_INCOME_THRESHOLD_65_PLUS_CENTS[altTaxGroup] : IA_LOW_INCOME_THRESHOLD_UNDER_65_CENTS[altTaxGroup];
      const excessCents = Math.max(0, sumSafeCents([netIncomeBeforeDeductionCents, -thresholdCents]));
      if (excessCents === 0) {
        taxBeforeCreditsCents = 0;
      } else if (altTaxGroup === "single") {
        taxBeforeCreditsCents = Math.min(regularTaxCents, excessCents);
      } else {
        const alternateTaxCents = applyMillionths(excessCents, IA_ALT_TAX_RATE_MILLIONTHS[input.taxYear], math);
        taxBeforeCreditsCents = Math.min(regularTaxCents, alternateTaxCents);
      }
    }
    const blindCount = (input.primaryBlind === true ? 1 : 0) + (jointSpouse && input.spouseBlind === true ? 1 : 0);
    const personalExemptionCreditCents = sumSafeCents([
      isQss(input) ? d(40) : IA_FILER_EXEMPTION_CREDIT_CENTS[input.filingStatus],
      dependentCount(input) * IA_DEPENDENT_EXEMPTION_CREDIT_CENTS,
      seniors * IA_SENIOR_EXEMPTION_CREDIT_CENTS,
      blindCount * IA_SENIOR_EXEMPTION_CREDIT_CENTS,
    ]);
    const taxAfterExemptionCreditCents = Math.max(0, sumSafeCents([taxBeforeCreditsCents, -personalExemptionCreditCents]));
    const iaEitcCents = applyMillionths(federal.earnedIncomeCreditCents ?? 0, IA_EITC_RATE_MILLIONTHS, math);
    const iaCdccCents = applyMillionths(
      federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0,
      iaCdccRateMillionths(cdccIncomeCents),
      math,
    );
    const localSurtax = calculateIaLocalSurtax(input, taxAfterExemptionCreditCents, math);
    const { totalTaxCents, refundableCreditsCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      sumSafeCents([taxAfterExemptionCreditCents, localSurtax.localTaxCents]),
      sumSafeCents([iaEitcCents, iaCdccCents]),
    );
    const warnings: EngineWarning[] = [
      ...(mfsAltTaxWarning ? [mfsAltTaxWarning] : []),
      ...localSurtax.warnings,
      ...muni.muniInterestWarnings,
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "IA",
      formName: "IA 1040",
      taxableIncomeCents,
      totalTaxCents,
      ...(localSurtax.configured ? { localTaxCents: localSurtax.localTaxCents } : {}),
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: stateLines([
        ["1", useFederalTaxable ? "Federal taxable income" : "Federal AGI", baseCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Municipal bond interest addition (IA 1040 Schedule 1)", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Iowa PTET federal deduction add-back", ptetAddbackCents] as const] : []),
        ["2", "Iowa subtractions", subtraction],
        ...(retirementSubtractionCents > 0 ? [["2r", "Retirement income exclusion", retirementSubtractionCents] as const] : []),
        ["3", "Iowa taxable income", taxableIncomeCents],
        ["4", schedule ? "Iowa income tax before credits" : "Iowa income tax before credits (3.80%)", taxBeforeCreditsCents],
        ["4a", "Iowa personal exemption credit", Math.min(taxBeforeCreditsCents, personalExemptionCreditCents)],
        ["4b", "Iowa earned income credit", iaEitcCents],
        ["4c", "Iowa child and dependent care credit", iaCdccCents],
        ...(localSurtax.configured ? [["19", localSurtax.label, localSurtax.localTaxCents] as const] : []),
        ["5", "Iowa income tax", totalTaxCents],
      ]),
    });
    const fullRefundablePoolCents = sumSafeCents([iaEitcCents, iaCdccCents]);
    const worldwideIncomeCents = sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]);
    return {
      ...resident,
      ostcEligibleTaxCents: math.line(taxAfterExemptionCreditCents),
      apportionment: {
        worldwideIncomeCents: () => worldwideIncomeCents,
        calculate(entry, ratio) {
          const prorate = (cents: number) => math.applyRationalRate(cents, ratio.num, ratio.den);
          const source = entry.apportionmentRatio === undefined ? entry.stateSourceIncomeCents : undefined;
          const outOfStateLoss = source !== undefined && source > 0 && source > worldwideIncomeCents;
          const apportionedStateTaxCents = prorate(taxAfterExemptionCreditCents);
          const pyLocalSurtax = entry.residency === "part_year" ? calculateIaLocalSurtax(input, apportionedStateTaxCents, math) : undefined;
          const localTaxCents = pyLocalSurtax?.localTaxCents ?? 0;
          const proratedRefundablePoolCents = prorate(fullRefundablePoolCents);
          const settled = splitRefundableCredits(sumSafeCents([apportionedStateTaxCents, localTaxCents]), proratedRefundablePoolCents);
          const proratedEitcCents = prorate(iaEitcCents);
          const proratedCdccCents = Math.max(0, sumSafeCents([proratedRefundablePoolCents, -proratedEitcCents]));
          const ratioText = (Number(ratio.num) / Number(ratio.den)).toFixed(4);
          return {
            formName: "IA 1040 (IA 126)",
            taxableIncomeCents: prorate(taxableIncomeCents),
            totalTaxCents: settled.totalTaxCents,
            localTaxCents,
            ostcEligibleTaxCents: apportionedStateTaxCents,
            refundableCreditsCents: settled.refundableCreditsCents,
            ...(settled.absorbedRefundableCreditsCents > 0
              ? { absorbedRefundableCreditsCents: settled.absorbedRefundableCreditsCents }
              : {}),
            paymentLines: GENERIC_PAYMENT_LINES,
            warnings: [
              ...(pyLocalSurtax?.warnings ?? []),
              ...(settled.refundableCreditsCents > 0 ? [partYearCreditWarning("IA")] : []),
              ...(outOfStateLoss ? [outOfStateLossWarning("IA")] : []),
            ],
            lines: stateLines([
              ["Base", "IA taxable income as if a full-year resident", taxableIncomeCents],
              ["Full", "IA tax as if a full-year resident", taxAfterExemptionCreditCents],
              [
                "Ratio",
                `${entry.residency === "part_year" ? "Part-year" : "Nonresident"} income ratio ${ratioText}`,
                Math.max(0, entry.stateSourceIncomeCents ?? prorate(worldwideIncomeCents)),
              ],
              ["Tax", `Apportioned IA income tax (tax × ${ratioText})`, apportionedStateTaxCents],
              ...(proratedEitcCents > 0 ? [["4b", "Iowa earned income credit", proratedEitcCents] as const] : []),
              ...(proratedCdccCents > 0 ? [["4c", "Iowa child and dependent care credit", proratedCdccCents] as const] : []),
              ...(pyLocalSurtax?.configured ? [["19", pyLocalSurtax.label, localTaxCents] as const] : []),
            ]),
          };
        },
      },
    };
  },
};

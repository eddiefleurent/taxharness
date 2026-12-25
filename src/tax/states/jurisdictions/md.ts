import type { EngineWarning } from "../../core/engine-warning.js";
import { d, form1099MiscOtherIncomeCents, miscOwner } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import { clampUnit, roundStateRatio } from "../apportionment-ratio.js";
import {
  applyMillionths,
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  exemptionCount,
  federalObligationCents,
  federalSaltCapCents,
  filerCount,
  isJointSpouseReturn,
  isMfsMandatoryItemized,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  taxableAfter,
  w2LocalWithholdingForState,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";
import {
  computeMdLocalCredits,
  formatMdForm502OtherStateCreditLines,
  mdChildTaxCreditFacts,
  mdDependentCareSubtractionCents,
  mdLocalCreditLines,
  mdTableMidpointCents,
} from "./md-local-credits.js";
import { MD_LOCAL_INCOME_TAX_WARNING, mdLocalTaxCents } from "./md-local-rates.js";
import { buildMdForm505Apportionment, mdAdditionLines } from "./md-nonresident-tax.js";
import { mdPensionExclusionCents } from "./md-pension.js";
import { mdResidentSurtaxCents, mdSourcedSurtax } from "./md-surtax.js";

const MD_SINGLE_BRACKETS = [1_000, 2_000, 3_000, 100_000, 125_000, 150_000, 250_000, 500_000, 1_000_000];
const MD_JOINT_BRACKETS = [1_000, 2_000, 3_000, 150_000, 175_000, 225_000, 300_000, 600_000, 1_200_000];
const MD_RATES = [20_000, 30_000, 40_000, 47_500, 50_000, 52_500, 55_000, 57_500, 62_500, 65_000];
const MD_DEDUCTIONS: Record<TaxYear, readonly [number, number, number, number]> = {
  2022: [1_600, 2_400, 3_200, 4_850],
  2023: [1_700, 2_550, 3_450, 5_150],
  2024: [1_800, 2_700, 3_650, 5_450],
  2025: [3_350, 3_350, 6_700, 6_700],
  2026: [3_400, 3_400, 6_850, 6_850],
};
const MD_LARGE_SCHEDULE: Record<FilingStatus, boolean> = { single: false, mfs: false, hoh: true, mfj: true };
const MD_SENIOR_CREDIT_LIMIT: Record<FilingStatus, number> = { single: d(100_000), mfs: d(100_000), hoh: d(100_000), mfj: d(150_000) };
const MD_ITEMIZED_PHASE_START: Record<FilingStatus, number> = { single: d(200_000), hoh: d(200_000), mfj: d(200_000), mfs: d(100_000) };
const MD_CDCC_PHASE_START: Record<FilingStatus, number> = { single: d(30_000), mfs: d(30_000), hoh: d(30_000), mfj: d(50_000) };
const MD_CDCC_AGI_CAP: Record<TaxYear, Record<"single" | "mfj", number>> = {
  2022: { single: d(92_000), mfj: d(143_000) },
  2023: { single: d(100_400), mfj: d(156_100) },
  2024: { single: d(105_000), mfj: d(163_200) },
  2025: { single: d(112_100), mfj: d(174_300) },
  2026: { single: d(112_100), mfj: d(174_300) },
};
const MD_CDCC_REFUND_CAP: Record<TaxYear, Record<"single" | "mfj", number>> = {
  2022: { single: d(50_000), mfj: d(75_000) },
  2023: { single: d(54_600), mfj: d(81_900) },
  2024: { single: d(59_400), mfj: d(89_100) },
  2025: { single: d(60_900), mfj: d(91_400) },
  2026: { single: d(62_400), mfj: d(93_650) },
};
function exemptionPerFilerCents(agiCents: number, largeSchedule: boolean): number {
  const fullExemptionLimit = largeSchedule ? 150_000 : 100_000;
  if (agiCents <= d(fullExemptionLimit)) return d(3_200);
  if (agiCents <= d(fullExemptionLimit + 25_000)) return d(1_600);
  if (agiCents <= d(fullExemptionLimit + 50_000)) return d(800);
  return 0;
}
export const MD_STATE_MODULE: StateModule<"MD"> = {
  code: "MD",
  formatOtherStateCreditPresentation: formatMdForm502OtherStateCreditLines,
  calculate(input, federal, math) {
    const warnIf = (cond: boolean, warning: EngineWarning) => (cond ? [warning] : []);
    const exemptions = exemptionCount(input);
    const seniors = seniorCount(input);
    const recentRates = input.taxYear >= 2025;
    const largeSchedule = MD_LARGE_SCHEDULE[input.filingStatus];
    const treasuryCents = federalObligationCents(input, federal.usTreasuryDividendCents, math);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "MD", math);
    const muni = stateMuniInterestSummary(input, "MD", math);
    const agiBeforeExemptionAdjustmentCents = sumSafeCents([
      federal.agiCents,
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
      -treasuryCents,
    ]);
    const blindFilers = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
    const seniorDependentCount = (input.federalDependentCredits?.dependents ?? []).filter((dep) => {
      const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
      return age !== undefined && age >= 65;
    }).length;
    const mdExemptionCentsFor = (agiCents: number) => {
      const perFilerCents = exemptionPerFilerCents(agiCents, largeSchedule);
      return sumSafeCents([perFilerCents * (exemptions + seniorDependentCount), d(1_000) * (seniors + blindFilers)]);
    };
    const exemptionCents = mdExemptionCentsFor(federal.agiCents);
    const agiWithoutTreasuryCents = sumSafeCents([federal.agiCents, -treasuryCents]);
    const exemptionAdjustmentCents = sumSafeCents([mdExemptionCentsFor(agiWithoutTreasuryCents), -exemptionCents]);
    const wages = ["primary", "spouse"].map((owner) =>
      sumSafeCents(input.w2s.filter((w2) => w2.owner === owner).map((w2) => math.line(w2.box1WagesCents))),
    );
    const seByOwner = (["primary", "spouse"] as const).map((owner) => {
      const pick = (primary?: number, spouse?: number) => (owner === "primary" ? primary : spouse) ?? 0;
      return sumSafeCents([
        pick(federal.primarySeProfitCents, federal.spouseSeProfitCents),
        -pick(federal.primaryDeductibleHalfSeTaxCents, federal.spouseDeductibleHalfSeTaxCents),
        -pick(federal.primarySeRetirementDeductionCents, federal.spouseSeRetirementDeductionCents),
        -pick(federal.primarySeHealthInsuranceDeductionCents, federal.spouseSeHealthInsuranceDeductionCents),
      ]);
    });
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const pensionExclusionCents = mdPensionExclusionCents(input, federal);
    const depCareSubCents = mdDependentCareSubtractionCents(input, federal);
    const mdAgiBeforeTwoIncomeCents = Math.max(
      0,
      sumSafeCents([
        agiBeforeExemptionAdjustmentCents,
        -ssSubtractionCents,
        -pensionExclusionCents,
        -depCareSubCents,
        -exemptionAdjustmentCents,
      ]),
    );
    const spouseMiscCents = sumSafeCents([
      federal.spouseNetMiscRentsCents ?? 0,
      ...input.form1099Miscs
        .filter((f) => miscOwner(f, input) === "spouse")
        .flatMap((f) => [f.subjectToSeTax ? 0 : f.box2RoyaltiesCents, form1099MiscOtherIncomeCents(f)]),
    ]);
    const spousePensionCents = sumSafeCents([federal.spouseTaxableIraDistributionCents ?? 0, federal.spouseTaxableNonIraPensionCents ?? 0]);
    const earnedFor = (owner: "primary" | "spouse", idx: 0 | 1): number =>
      sumSafeCents([
        wages[idx] ?? 0,
        seByOwner[idx] ?? 0,
        idx === 1 ? spouseMiscCents : 0,
        idx === 1 ? spousePensionCents : 0,
        idx === 1 ? (federal.spouseNonTreasuryInvestmentCents ?? 0) : 0,
        -(owner === "primary" ? (federal.primaryIraDeductionCents ?? 0) : (federal.spouseIraDeductionCents ?? 0)),
        -(owner === "primary" ? (federal.primaryEducatorDeductionCents ?? 0) : (federal.spouseEducatorDeductionCents ?? 0)),
        +(owner === "primary" ? (federal.primaryHsaTaxableIncomeCents ?? 0) : (federal.spouseHsaTaxableIncomeCents ?? 0)),
        -(owner === "primary" ? (federal.primaryHsaDeductionCents ?? 0) : (federal.spouseHsaDeductionCents ?? 0)),
      ]);
    const primaryEarned = earnedFor("primary", 0);
    const spouseEarned = earnedFor("spouse", 1);
    const unattributedUnearned = sumSafeCents([mdAgiBeforeTwoIncomeCents, -primaryEarned, -spouseEarned]);
    const primaryMdIncome = Math.max(0, sumSafeCents([primaryEarned, unattributedUnearned]));
    const spouseMdIncome = Math.max(0, spouseEarned);
    const twoIncomeCents = filerCount(input) === 2 ? Math.min(d(1_200), primaryMdIncome, spouseMdIncome) : 0;
    const agiCents = Math.max(0, sumSafeCents([mdAgiBeforeTwoIncomeCents, -twoIncomeCents]));
    const [sMin, sMax, jMin, jMax] = MD_DEDUCTIONS[input.taxYear];
    const [minimum, maximum] = largeSchedule ? [jMin, jMax] : [sMin, sMax];
    const standardDeductionCents =
      minimum === maximum ? d(minimum) : Math.max(d(minimum), Math.min(d(maximum), applyMillionths(agiCents, 150_000, math)));
    const usingItemized = isMfsMandatoryItemized(input) || (federal.usedItemizedDeduction === true && Boolean(input.scheduleA));
    const rawItemizedCents = usingItemized
      ? stateItemizedDeductionCents(input, federal.agiCents, {
          federal,
          math,
          realEstateTaxCapCents: federalSaltCapCents(input, federal.agiCents, math),
        })
      : 0;
    const itemPhase = MD_ITEMIZED_PHASE_START[input.filingStatus];
    const itemReduction =
      recentRates && federal.agiCents > itemPhase ? math.applyRationalRate(sumSafeCents([federal.agiCents, -itemPhase]), 75n, 1_000n) : 0;
    const deductionCents = usingItemized ? Math.max(0, sumSafeCents([rawItemizedCents, -itemReduction])) : standardDeductionCents;
    const taxableIncomeCents = Math.max(0, sumSafeCents([agiCents, -deductionCents, -exemptionCents]));
    const brackets = largeSchedule ? MD_JOINT_BRACKETS : MD_SINGLE_BRACKETS;
    const stateBracketTable = bracketTable(recentRates ? brackets : brackets.slice(0, 7), recentRates ? MD_RATES : MD_RATES.slice(0, 8));
    const mdBracketTax = (taxable: number) =>
      computeBracketTaxCents(mdTableMidpointCents(taxable), stateBracketTable, taxable < d(100_000) ? "wholeDollar" : input.roundingMode);
    const bracketTaxCents = mdBracketTax(taxableIncomeCents);
    const surtaxCents = mdResidentSurtaxCents(input, federal, math);
    const taxBeforeCreditsCents = sumSafeCents([bracketTaxCents, surtaxCents]);
    const seniorCreditCapCents =
      seniors > 0 && federal.agiCents <= MD_SENIOR_CREDIT_LIMIT[input.filingStatus] ? (seniors >= 2 ? d(1_750) : d(1_000)) : 0;
    const cdccGroup = isJointSpouseReturn(input) ? "mfj" : "single";
    const cdccCapCents = MD_CDCC_AGI_CAP[input.taxYear][cdccGroup];
    const cdccFedCents = federal.childAndDependentCareCreditCents ?? 0;
    const cdccPhaseStartCents = MD_CDCC_PHASE_START[cdccGroup];
    const step = BigInt(d(cdccGroup === "mfj" ? 3_000 : 2_000));
    const cdccExcessCents = sumSafeCents([federal.agiCents, -cdccPhaseStartCents, -100]);
    const cdccSteps = federal.agiCents >= sumSafeCents([cdccPhaseStartCents, 100]) ? Number(BigInt(cdccExcessCents) / step) + 1 : 0;
    const cdccRateTenThousandths = federal.agiCents <= cdccCapCents ? Math.max(0, 3_200 - cdccSteps * 32) : 0;
    const cdccRawCents = math.applyRationalRate(cdccFedCents, BigInt(cdccRateTenThousandths), 10_000n);
    const cdccRefundable = federal.agiCents <= MD_CDCC_REFUND_CAP[input.taxYear][cdccGroup];
    const fedEicCents = federal.earnedIncomeCreditCents ?? 0;
    const unmarriedChildless = (input.earnedIncomeCredit?.qualifyingChildrenCount ?? 0) === 0 && filerCount(input) !== 2;
    const mdEic = (taxBeforeEicCents: number, proratedFedEicCents: number) => {
      const childlessRawCents = input.taxYear === 2022 ? Math.min(d(530), proratedFedEicCents) : proratedFedEicCents;
      const nonrefRawCents = unmarriedChildless ? childlessRawCents : math.applyRationalRate(proratedFedEicCents, 50n, 100n);
      const refundableCents = Math.max(
        0,
        sumSafeCents([unmarriedChildless ? nonrefRawCents : math.applyRationalRate(proratedFedEicCents, 45n, 100n), -taxBeforeEicCents]),
      );
      return {
        nonrefAppliedCents: Math.min(nonrefRawCents, taxBeforeEicCents),
        line22Cents: taxBeforeEicCents > 0 ? nonrefRawCents : 0,
        refundableCents,
      };
    };
    const residentEic = mdEic(taxBeforeCreditsCents, fedEicCents);
    const afterEicCents = Math.max(0, sumSafeCents([taxBeforeCreditsCents, -residentEic.nonrefAppliedCents]));
    const afterSeniorCents = Math.max(0, sumSafeCents([afterEicCents, -Math.min(afterEicCents, seniorCreditCapCents)]));
    const taxAfterEicCents = Math.max(
      0,
      sumSafeCents([afterSeniorCents, -(cdccRefundable ? 0 : Math.min(afterSeniorCents, cdccRawCents))]),
    );
    const { cents: mdCtcCents, disabilityClaim: mdCtcDisabilityClaim } = mdChildTaxCreditFacts(input, federal.agiCents);
    const mdLocalWhCents = w2LocalWithholdingForState(input, "MD", math);
    const totalEarnedIncomeCents = Math.max(0, sumSafeCents([primaryEarned, spouseEarned]));
    const posLine = (line: string, label: string, amountCents: number) => (amountCents > 0 ? [{ line, label, amountCents }] : []);
    const additionLines = mdAdditionLines(muni.outOfStateMuniInterestCents, ptetAddbackCents);
    const localCreditsFor = (
      localTaxInfo: { localTaxCents: number } | undefined,
      taxableCents: number,
      federalEicCents: number,
      povertyProrationFactor?: { num: bigint; den: bigint },
    ) =>
      localTaxInfo
        ? computeMdLocalCredits({
            input,
            federalAgiCents: federal.agiCents,
            earnedIncomeCents: totalEarnedIncomeCents,
            federalEicCents,
            taxableIncomeCents: taxableCents,
            grossLocalTaxCents: localTaxInfo.localTaxCents,
            largeSchedule,
            math,
            povertyProrationFactor,
          })
        : undefined;
    const localTax = mdLocalTaxCents(input, taxableIncomeCents, largeSchedule, math);
    const localCredits = localCreditsFor(localTax, taxableIncomeCents, fedEicCents);
    const netLocalTaxCents = localCredits?.netLocalTaxCents;
    const { totalTaxCents, refundableCreditsCents, absorbedRefundableCreditsCents } = splitRefundableCredits(
      sumSafeCents([taxAfterEicCents, netLocalTaxCents ?? 0]),
      sumSafeCents([residentEic.refundableCents, cdccRefundable ? cdccRawCents : 0, mdCtcCents]),
    );
    const resident = buildCalculatedStateResult(input, math, {
      code: "MD",
      formName: "Form 502",
      taxableIncomeCents,
      totalTaxCents,
      ...(netLocalTaxCents !== undefined ? { localTaxCents: netLocalTaxCents } : {}),
      ...(localTax && mdLocalWhCents > 0 ? { localWithholdingCents: mdLocalWhCents } : {}),
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      withholdingLine: "41",
      refundLine: "50",
      amountOwedLine: "47",
      warnings: [
        ...muni.muniInterestWarnings,
        ...warnIf(filerCount(input) === 2 && federal.agiCents !== sumSafeCents(wages), {
          code: "MD_SPOUSE_INCOME_ALLOCATION_REVIEW",
          message: "Review the two-income subtraction using spouse MD income; this estimate uses W-2 wages.",
        }),
        ...(localTax ? [] : [MD_LOCAL_INCOME_TAX_WARNING]),
        ...warnIf(surtaxCents > 0, {
          code: "MD_CAPITAL_GAINS_SURTAX_REVIEW",
          message: "Review Form 502CG for gains from assets eligible for a surtax exception.",
        }),
        ...warnIf(mdCtcDisabilityClaim && mdCtcCents > 0, {
          code: "MD_CTC_DISABILITY_ASSESSMENT_REVIEW",
          message: "Attach the disability assessment/certification to Form 502CR for this disability-based Maryland CTC claim.",
        }),
        ...provisional2026WarningsIf(
          input.taxYear,
          cdccFedCents > 0 && federal.agiCents >= sumSafeCents([cdccCapCents, -d(10_000)]),
          "MD_CDCC_AGI_CAP_2026_ESTIMATE",
        ),
      ],
      lines: [
        { line: "1", label: "Federal adjusted gross income", amountCents: federal.agiCents },
        ...additionLines,
        { line: "502SU ab", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
        { line: "502SU hh", label: "Treasury interest exemption adjustment", amountCents: exemptionAdjustmentCents },
        { line: "10a", label: "Pension exclusion (Worksheet 13A)", amountCents: pensionExclusionCents },
        { line: "14", label: "Two-income married couple subtraction", amountCents: twoIncomeCents },
        { line: "16", label: "Maryland adjusted gross income", amountCents: agiCents },
        { line: "17", label: usingItemized ? "Maryland itemized deduction" : "Maryland standard deduction", amountCents: deductionCents },
        { line: "19", label: "Personal exemptions", amountCents: exemptionCents },
        { line: "20", label: "Maryland taxable income", amountCents: taxableIncomeCents },
        { line: "21", label: "Maryland state bracket tax", amountCents: bracketTaxCents },
        ...(recentRates ? [{ line: "21b", label: "Additional tax on net capital gains", amountCents: surtaxCents }] : []),
        ...posLine("22", "Maryland earned income credit (nonrefundable)", residentEic.line22Cents),
        { line: "27", label: "Maryland total state tax", amountCents: localTax ? taxAfterEicCents : totalTaxCents },
        ...(localTax && localCredits ? mdLocalCreditLines(localTax, localCredits) : []),
        ...posLine("44", "Maryland earned income credit (refundable)", residentEic.refundableCents),
        ...posLine("45", "Maryland child tax credit (refundable, Form 502CR)", mdCtcCents),
      ],
    });
    return {
      ...resident,
      ostcEligibleTaxCents: math.line(sumSafeCents([taxAfterEicCents, netLocalTaxCents ?? 0])),
      ostcIncomeBaseCents: math.line(agiCents),
      apportionment: {
        worldwideIncomeCents: () => agiCents,
        ratioScale: 1_000_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const mdAgiCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.min(agiCents, Math.max(0, math.line(entry.stateSourceIncomeCents)))
              : prorate(agiCents);
          const mdDeductionCents = prorate(deductionCents);
          const mdExemptionCents = prorate(exemptionCents);
          const mdTaxableCents = Math.min(taxableIncomeCents, taxableAfter(mdAgiCents, sumSafeCents([mdDeductionCents, mdExemptionCents])));
          const nrFactor =
            taxableIncomeCents > 0
              ? roundStateRatio(clampUnit({ num: BigInt(mdTaxableCents), den: BigInt(taxableIncomeCents) }), 1_000_000n)
              : { num: 0n, den: 1_000_000n };
          const apportionedBracketCents = math.applyRationalRate(bracketTaxCents, nrFactor.num, nrFactor.den);
          const { surtaxCents: sourcedSurtaxCents, warnings: apportionmentWarnings } = mdSourcedSurtax(input, federal, entry, ratio, math);
          if (entry.residency === "part_year") {
            const worksheet26AFactor =
              entry.apportionmentRatio !== undefined && entry.stateSourceIncomeCents === undefined
                ? ratio
                : federal.agiCents > 0
                  ? roundStateRatio(clampUnit({ num: BigInt(mdAgiCents), den: BigInt(federal.agiCents) }), 1_000_000n)
                  : ratio;
            const applyMdFactor = (amount: number) => math.applyRationalRate(amount, worksheet26AFactor.num, worksheet26AFactor.den);
            const mdDeduction26ACents = applyMdFactor(deductionCents);
            const mdExemption26ACents = applyMdFactor(exemptionCents);
            const mdTaxable26ACents = Math.min(
              taxableIncomeCents,
              taxableAfter(mdAgiCents, sumSafeCents([mdDeduction26ACents, mdExemption26ACents])),
            );
            const directBracketCents = mdBracketTax(mdTaxable26ACents);
            const grossBeforeCreditsCents = sumSafeCents([directBracketCents, sourcedSurtaxCents]);
            const proratedFedEicCents = applyMdFactor(fedEicCents);
            const partYearEic = mdEic(grossBeforeCreditsCents, proratedFedEicCents);
            const afterPyEicCents = Math.max(0, sumSafeCents([grossBeforeCreditsCents, -partYearEic.nonrefAppliedCents]));
            const afterPySeniorCents = Math.max(0, sumSafeCents([afterPyEicCents, -Math.min(afterPyEicCents, seniorCreditCapCents)]));
            const grossPartYearStateCents = Math.max(
              0,
              sumSafeCents([afterPySeniorCents, -(cdccRefundable ? 0 : Math.min(afterPySeniorCents, cdccRawCents))]),
            );
            const partYearLocal = mdLocalTaxCents(input, mdTaxable26ACents, largeSchedule, math);
            const partYearLocalCredits = localCreditsFor(partYearLocal, mdTaxable26ACents, proratedFedEicCents, worksheet26AFactor);
            const partYearNetLocalCents = partYearLocalCredits?.netLocalTaxCents;
            const grossPartYearCents = sumSafeCents([grossPartYearStateCents, partYearNetLocalCents ?? 0]);
            const refundablePartYearCents = sumSafeCents([partYearEic.refundableCents, cdccRefundable ? cdccRawCents : 0, mdCtcCents]);
            return {
              formName: "Form 502",
              taxableIncomeCents: mdTaxable26ACents,
              totalTaxCents: grossPartYearCents,
              ostcEligibleTaxCents: grossPartYearCents,
              ostcIncomeBaseCents: mdAgiCents,
              ...(partYearNetLocalCents !== undefined && { localTaxCents: partYearNetLocalCents }),
              ...(partYearLocal && mdLocalWhCents > 0 && { localWithholdingCents: mdLocalWhCents }),
              ...(refundablePartYearCents > 0 && { refundableCreditsCents: refundablePartYearCents }),
              paymentLines: { withholding: "41", estimated: "43", refund: "50", owed: "47" },
              lines: [
                ...additionLines,
                { line: "16", label: "Maryland adjusted gross income", amountCents: mdAgiCents },
                {
                  line: "17",
                  label: usingItemized ? "Prorated Maryland itemized deduction" : "Prorated Maryland standard deduction",
                  amountCents: mdDeduction26ACents,
                },
                { line: "19", label: "Prorated personal exemptions", amountCents: mdExemption26ACents },
                { line: "20", label: "Maryland taxable income", amountCents: mdTaxable26ACents },
                { line: "21", label: "Maryland state bracket tax", amountCents: directBracketCents },
                ...(recentRates ? [{ line: "21b", label: "Additional tax on net capital gains", amountCents: sourcedSurtaxCents }] : []),
                ...posLine("22", "Maryland earned income credit (prorated)", partYearEic.line22Cents),
                { line: "27", label: "Maryland total state tax", amountCents: grossPartYearStateCents },
                ...(partYearLocal && partYearLocalCredits ? mdLocalCreditLines(partYearLocal, partYearLocalCredits) : []),
                ...posLine("44", "Maryland earned income credit (refundable, prorated)", partYearEic.refundableCents),
                ...posLine("45", "Maryland child tax credit (refundable, Form 502CR)", mdCtcCents),
              ],
              ...(apportionmentWarnings.length > 0 && { warnings: apportionmentWarnings }),
            };
          }
          return buildMdForm505Apportionment({
            agiCents,
            mdAgiCents,
            mdDeductionCents,
            mdExemptionCents,
            mdTaxableCents,
            bracketTaxCents,
            apportionedBracketCents,
            sourcedSurtaxCents,
            localWithholdingCents: mdLocalWhCents,
            nrFactor,
            usingItemized,
            recentRates,
            apportionmentWarnings,
            additionLines,
            math,
          });
        },
      },
    };
  },
};

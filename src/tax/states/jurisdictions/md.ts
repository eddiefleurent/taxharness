import type { EngineWarning } from "../../core/engine-warning.js";
import { d, form1099MiscOtherIncomeCents, miscOwner } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, StateResidency, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { clampUnit, roundStateRatio } from "../apportionment-ratio.js";
import {
  applyMillionths,
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  federalObligationCents,
  federalSaltCapCents,
  filerCount,
  isJointSpouseReturn,
  isMfsMandatoryItemized,
  optionalScheduleA,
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
import { mdCareCredit } from "./md-care-credit.js";
import { mdEicBaseCents } from "./md-eic-base.js";
import { MD_LARGE_SCHEDULE, mdExemptionBreakdown } from "./md-exemptions.js";
import {
  computeMdLocalCredits,
  formatMdForm502OtherStateCreditLines,
  MD_NONRESIDENT_TABLE_CEILING_CENTS,
  MD_RESIDENT_TABLE_CEILING_CENTS,
  mdChildTaxCreditFacts,
  mdDependentCareSubtractionCents,
  mdLocalCreditLines,
  mdPovertyLevel,
  mdTableMidpointCents,
} from "./md-local-credits.js";
import { MD_LOCAL_INCOME_TAX_WARNING, mdLocalTaxCents } from "./md-local-rates.js";
import { buildMdForm505Apportionment, mdAdditionLines } from "./md-nonresident-tax.js";
import { mdPensionExclusionCents } from "./md-pension.js";
import { mdResidentSurtaxCents, mdRevisedResidentSurtaxCents, mdSourcedSurtax } from "./md-surtax.js";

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
const MD_SENIOR_CREDIT_LIMIT: Record<FilingStatus, number> = { single: d(100_000), mfs: d(100_000), hoh: d(150_000), mfj: d(150_000) };
const MD_ITEMIZED_PHASE_START: Record<FilingStatus, number> = { single: d(200_000), hoh: d(200_000), mfj: d(200_000), mfs: d(100_000) };
function mdSeniorCreditCents(input: TaxReturnInput, seniors: number, federalAgiCents: number): number {
  if (seniors <= 0 || federalAgiCents > MD_SENIOR_CREDIT_LIMIT[input.filingStatus]) return 0;
  const onlyOneSpouse = isJointSpouseReturn(input) && seniors === 1;
  return d(MD_LARGE_SCHEDULE[input.filingStatus] && !onlyOneSpouse ? 1_750 : 1_000);
}
export const MD_STATE_MODULE: StateModule<"MD"> = {
  code: "MD",
  formatOtherStateCreditPresentation: formatMdForm502OtherStateCreditLines,
  calculate(input, federal, math) {
    const warnIf = (cond: boolean, warning: EngineWarning) => (cond ? [warning] : []);
    const seniors = seniorCount(input);
    const recentRates = input.taxYear >= 2025;
    const largeSchedule = MD_LARGE_SCHEDULE[input.filingStatus];
    const treasuryCents = federalObligationCents(input, federal.usTreasuryDividendCents, math);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "MD", math);
    const muni = stateMuniInterestSummary(input, "MD", math);
    const additionsCents = sumSafeCents([ptetAddbackCents, muni.outOfStateMuniInterestCents]);
    const stateRefundCents = federal.taxableStateTaxRefundCents ?? 0;
    const agiBeforeExemptionAdjustmentCents = sumSafeCents([federal.agiCents, additionsCents, -stateRefundCents, -treasuryCents]);
    const mdExemptionCentsFor = (agiCents: number) => mdExemptionBreakdown(input, agiCents).totalCents;
    const exemptionCents = mdExemptionCentsFor(federal.agiCents);
    const agiWithoutTreasuryCents = sumSafeCents([federal.agiCents, -treasuryCents]);
    const exemptionAdjustmentCents = sumSafeCents([mdExemptionCentsFor(agiWithoutTreasuryCents), -exemptionCents]);
    const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
    const pensionExclusionCents = mdPensionExclusionCents(input, federal);
    const depCareSubCents = mdDependentCareSubtractionCents(input, federal);
    const agiBeforePensionExclusionCents = sumSafeCents([
      agiBeforeExemptionAdjustmentCents,
      -ssSubtractionCents,
      -depCareSubCents,
      -exemptionAdjustmentCents,
    ]);
    const spouseMiscCents = sumSafeCents([
      federal.spouseNetMiscRentsCents ?? 0,
      ...input.form1099Miscs
        .filter((f) => miscOwner(f, input) === "spouse")
        .flatMap((f) => [f.subjectToSeTax ? 0 : f.box2RoyaltiesCents, form1099MiscOtherIncomeCents(f)]),
    ]);
    const spousePensionCents = sumSafeCents([federal.spouseTaxableIraDistributionCents ?? 0, federal.spouseTaxableNonIraPensionCents ?? 0]);
    const wagesOf = (owner: "primary" | "spouse") =>
      sumSafeCents(input.w2s.filter((w2) => w2.owner === owner).map((w2) => math.line(w2.box1WagesCents)));
    const spouseEarned = sumSafeCents([
      wagesOf("spouse"),
      federal.spouseSeProfitCents ?? 0,
      -(federal.spouseDeductibleHalfSeTaxCents ?? 0),
      -(federal.spouseSeRetirementDeductionCents ?? 0),
      -(federal.spouseSeHealthInsuranceDeductionCents ?? 0),
      spouseMiscCents,
      spousePensionCents,
      federal.spouseNonTreasuryInvestmentCents ?? 0,
      -(federal.spouseIraDeductionCents ?? 0),
      -(federal.spouseEducatorDeductionCents ?? 0),
      federal.spouseHsaTaxableIncomeCents ?? 0,
      -(federal.spouseHsaDeductionCents ?? 0),
    ]);
    const mdAgiAfter = (exclusionCents: number) => {
      const beforeTwoIncomeCents = Math.max(0, sumSafeCents([agiBeforePensionExclusionCents, -exclusionCents]));
      const primaryMdIncome = Math.max(0, sumSafeCents([beforeTwoIncomeCents, -spouseEarned]));
      const twoIncomeCents = filerCount(input) === 2 ? Math.min(d(1_200), primaryMdIncome, Math.max(0, spouseEarned)) : 0;
      return { twoIncomeCents, agiCents: Math.max(0, sumSafeCents([beforeTwoIncomeCents, -twoIncomeCents])) };
    };
    const { twoIncomeCents, agiCents } = mdAgiAfter(pensionExclusionCents);
    const [sMin, sMax, jMin, jMax] = MD_DEDUCTIONS[input.taxYear];
    const [minimum, maximum] = largeSchedule ? [jMin, jMax] : [sMin, sMax];
    const standardDeductionFor = (incomeCents: number) =>
      minimum === maximum ? d(minimum) : Math.max(d(minimum), Math.min(d(maximum), applyMillionths(incomeCents, 150_000, math)));
    const standardDeductionCents = standardDeductionFor(agiCents);
    const mustItemize = isMfsMandatoryItemized(input);
    const mayItemize = mustItemize || (federal.usedItemizedDeduction === true && Boolean(optionalScheduleA(input, federal)));
    const rawItemizedCents = mayItemize
      ? stateItemizedDeductionCents(input, federal.agiCents, {
          federal,
          math,
          realEstateTaxCapCents: federalSaltCapCents(input, federal.agiCents, math),
          includeCasualtyAndTheftLosses: true,
        })
      : 0;
    const itemPhase = MD_ITEMIZED_PHASE_START[input.filingStatus];
    const itemReduction =
      recentRates && federal.agiCents > itemPhase ? math.applyRationalRate(sumSafeCents([federal.agiCents, -itemPhase]), 75n, 1_000n) : 0;
    const itemizedCents = Math.max(0, sumSafeCents([rawItemizedCents, -itemReduction]));
    const usingItemized = mustItemize || (mayItemize && itemizedCents >= standardDeductionCents);
    const deductionCents = usingItemized ? itemizedCents : standardDeductionCents;
    const taxableIncomeCents = Math.max(0, sumSafeCents([agiCents, -deductionCents, -exemptionCents]));
    const brackets = largeSchedule ? MD_JOINT_BRACKETS : MD_SINGLE_BRACKETS;
    const stateBracketTable = bracketTable(recentRates ? brackets : brackets.slice(0, 7), recentRates ? MD_RATES : MD_RATES.slice(0, 8));
    const mdBracketTax = (taxable: number, tableCeilingCents = MD_RESIDENT_TABLE_CEILING_CENTS) =>
      computeBracketTaxCents(
        mdTableMidpointCents(taxable, tableCeilingCents),
        stateBracketTable,
        taxable < tableCeilingCents ? "wholeDollar" : input.roundingMode,
      );
    const bracketTaxCents = mdBracketTax(taxableIncomeCents);
    const surtaxCents = mdResidentSurtaxCents(input, federal, math);
    const taxBeforeCreditsCents = sumSafeCents([bracketTaxCents, surtaxCents]);
    const seniorCreditCents = mdSeniorCreditCents(input, seniors, federal.agiCents);
    const { cents: cdccCents, refundable: cdccRefundable, nearMaximumAgi: cdccNearCap } = mdCareCredit(input, federal, math);
    const poverty = mdPovertyLevel(input, federal, additionsCents);
    const povertyCreditCents = math.applyRationalRate(poverty.earnedIncomeCents, 5n, 100n);
    const residentPovertyCents = poverty.residentQualifies ? povertyCreditCents : 0;
    const afterStateCredits = (bracketCents: number, grossCents: number, eicCents: number, statePovertyCents: number) => {
      const worksheetTaxCents = input.taxYear === 2026 ? bracketCents : 0;
      const careRefundCents = cdccRefundable ? Math.max(0, sumSafeCents([cdccCents, -worksheetTaxCents])) : 0;
      const careAgainstTaxCents = sumSafeCents([cdccCents, -careRefundCents]);
      return {
        stateTaxCents: Math.max(0, sumSafeCents([grossCents, -eicCents, -statePovertyCents, -seniorCreditCents, -careAgainstTaxCents])),
        careRefundCents,
      };
    };
    const fedEicCents = mdEicBaseCents(input, federal, math);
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
    const { stateTaxCents: taxAfterEicCents, careRefundCents } = afterStateCredits(
      bracketTaxCents,
      taxBeforeCreditsCents,
      residentEic.nonrefAppliedCents,
      residentPovertyCents,
    );
    const { cents: mdCtcCents, disabilityClaim: mdCtcDisabilityClaim } = mdChildTaxCreditFacts(input, federal);
    const mdLocalWhCents = w2LocalWithholdingForState(input, "MD", math);
    const posLine = (line: string, label: string, amountCents: number) => (amountCents > 0 ? [{ line, label, amountCents }] : []);
    const additionLines = mdAdditionLines(muni.outOfStateMuniInterestCents, ptetAddbackCents);
    const detailLines = [
      ...posLine("1b", "Earned income", federal.eicEarnedIncomeCents ?? 0),
      ...posLine("17 gross", "Maryland itemized deductions before phaseout", usingItemized ? rawItemizedCents : 0),
      ...posLine("17c", "Maryland itemized deduction phaseout", usingItemized ? Math.min(itemReduction, rawItemizedCents) : 0),
    ];
    const localCreditsFor = (
      localTaxInfo: { localTaxCents: number } | undefined,
      taxableCents: number,
      federalEicCents: number,
      povertyProrationFactor?: { num: bigint; den: bigint },
    ) =>
      localTaxInfo
        ? computeMdLocalCredits({
            input,
            poverty,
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
      sumSafeCents([residentEic.refundableCents, careRefundCents, mdCtcCents]),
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
        ...warnIf(filerCount(input) === 2 && federal.agiCents !== sumSafeCents([wagesOf("primary"), wagesOf("spouse")]), {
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
        ...provisional2026WarningsIf(input.taxYear, cdccNearCap, "MD_CDCC_AGI_CAP_2026_ESTIMATE"),
      ],
      lines: [
        { line: "1", label: "Federal adjusted gross income", amountCents: federal.agiCents },
        ...additionLines,
        ...detailLines,
        ...posLine("8", "Taxable refunds of state or local income taxes", stateRefundCents),
        { line: "502SU ab", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
        { line: "502SU hh", label: "Treasury interest exemption adjustment", amountCents: exemptionAdjustmentCents },
        ...posLine("9", "Child and dependent care expenses", depCareSubCents),
        { line: "10a", label: "Pension exclusion (Worksheet 13A)", amountCents: pensionExclusionCents },
        ...posLine("11", "Taxable Social Security and railroad retirement benefits", ssSubtractionCents),
        { line: "14", label: "Two-income married couple subtraction", amountCents: twoIncomeCents },
        { line: "16", label: "Maryland adjusted gross income", amountCents: agiCents },
        { line: "17", label: usingItemized ? "Maryland itemized deduction" : "Maryland standard deduction", amountCents: deductionCents },
        { line: "19", label: "Personal exemptions", amountCents: exemptionCents },
        { line: "20", label: "Maryland taxable income", amountCents: taxableIncomeCents },
        { line: "21", label: "Maryland state bracket tax", amountCents: bracketTaxCents },
        ...(recentRates ? [{ line: "21b", label: "Additional tax on net capital gains", amountCents: surtaxCents }] : []),
        ...posLine("22", "Maryland earned income credit (nonrefundable)", residentEic.line22Cents),
        ...posLine("23", "Maryland poverty level credit", residentPovertyCents),
        { line: "27", label: "Maryland total state tax", amountCents: localTax ? taxAfterEicCents : totalTaxCents },
        ...(localTax && localCredits ? mdLocalCreditLines(localTax, localCredits) : []),
        ...posLine("44", "Maryland earned income credit (refundable)", residentEic.refundableCents),
        ...posLine("45", "Maryland child tax credit (refundable, Form 502CR)", mdCtcCents),
      ],
    });
    const worldwideAgiCents = (entry: StateResidency) => (entry.residency === "nonresident" ? mdAgiAfter(0).agiCents : agiCents);
    return {
      ...resident,
      ostcEligibleTaxCents: math.line(sumSafeCents([taxAfterEicCents, netLocalTaxCents ?? 0])),
      ostcIncomeBaseCents: math.line(agiCents),
      otherStateIncomeTaxCents: (incomeCents, otherState) => {
        const revisedCents = taxableAfter(taxableIncomeCents, incomeCents);
        const revisedLocalTax = mdLocalTaxCents(input, revisedCents, largeSchedule, math);
        const revisedSurtaxCents = mdRevisedResidentSurtaxCents(input, federal, incomeCents, otherState, math);
        return sumSafeCents([
          math.line(bracketTaxCents),
          -math.line(mdBracketTax(revisedCents)),
          math.line(surtaxCents),
          -math.line(revisedSurtaxCents),
          math.line(localTax?.localTaxCents ?? 0),
          -math.line(revisedLocalTax?.localTaxCents ?? 0),
        ]);
      },
      apportionment: {
        worldwideIncomeCents: worldwideAgiCents,
        ratioScale: 1_000_000n,
        calculate(entry, ratio) {
          const entryAgiCents = worldwideAgiCents(entry);
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const mdAgiCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.min(entryAgiCents, Math.max(0, math.line(entry.stateSourceIncomeCents)))
              : prorate(entryAgiCents);
          const agiShare = (cents: number) => roundStateRatio(clampUnit({ num: BigInt(cents), den: BigInt(federal.agiCents) }), 1_000_000n);
          const incomeFactor =
            (entry.apportionmentRatio !== undefined && entry.stateSourceIncomeCents === undefined) || federal.agiCents <= 0
              ? ratio
              : agiShare(mdAgiCents);
          const applyMdFactor = (amount: number) => math.applyRationalRate(amount, incomeFactor.num, incomeFactor.den);
          const { surtaxCents: sourcedSurtaxCents, warnings: apportionmentWarnings } = mdSourcedSurtax(input, federal, entry, ratio, math);
          if (entry.residency === "part_year") {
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
            const partYearPovertyCents = applyMdFactor(residentPovertyCents);
            const partYearCredits = afterStateCredits(
              directBracketCents,
              grossBeforeCreditsCents,
              partYearEic.nonrefAppliedCents,
              partYearPovertyCents,
            );
            const partYearLocal = mdLocalTaxCents(input, mdTaxable26ACents, largeSchedule, math);
            const partYearLocalCredits = localCreditsFor(partYearLocal, mdTaxable26ACents, proratedFedEicCents, incomeFactor);
            const partYearNetLocalCents = partYearLocalCredits?.netLocalTaxCents;
            const grossPartYearCents = sumSafeCents([partYearCredits.stateTaxCents, partYearNetLocalCents ?? 0]);
            const refundablePartYearCents = sumSafeCents([partYearEic.refundableCents, partYearCredits.careRefundCents, mdCtcCents]);
            const dedLabel = `Prorated Maryland ${usingItemized ? "itemized" : "standard"} deduction`;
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
                ...detailLines,
                { line: "16", label: "Maryland adjusted gross income", amountCents: mdAgiCents },
                { line: "17", label: dedLabel, amountCents: mdDeduction26ACents },
                { line: "19", label: "Prorated personal exemptions", amountCents: mdExemption26ACents },
                { line: "20", label: "Maryland taxable income", amountCents: mdTaxable26ACents },
                { line: "21", label: "Maryland state bracket tax", amountCents: directBracketCents },
                ...(recentRates ? [{ line: "21b", label: "Additional tax on net capital gains", amountCents: sourcedSurtaxCents }] : []),
                ...posLine("22", "Maryland earned income credit (prorated)", partYearEic.line22Cents),
                ...posLine("23", "Maryland poverty level credit (prorated)", partYearPovertyCents),
                { line: "27", label: "Maryland total state tax", amountCents: partYearCredits.stateTaxCents },
                ...(partYearLocal && partYearLocalCredits ? mdLocalCreditLines(partYearLocal, partYearLocalCredits) : []),
                ...posLine("44", "Maryland earned income credit (refundable, prorated)", partYearEic.refundableCents),
                ...posLine("45", "Maryland child tax credit (refundable, Form 502CR)", mdCtcCents),
              ],
              ...(apportionmentWarnings.length > 0 && { warnings: apportionmentWarnings }),
            };
          }
          return buildMdForm505Apportionment({
            federalAgiCents: federal.agiCents,
            agiCents: entryAgiCents,
            mdAgiCents,
            incomeFactor,
            deductionCents: usingItemized ? deductionCents : standardDeductionFor(entryAgiCents),
            sourceDeductionCents: usingItemized ? deductionCents : standardDeductionFor(mdAgiCents),
            exemptionCents,
            povertyCreditCents: poverty.nonresidentQualifies ? povertyCreditCents : 0,
            bracketTaxOn: (taxable) => mdBracketTax(taxable, MD_NONRESIDENT_TABLE_CEILING_CENTS),
            sourcedSurtaxCents,
            localWithholdingCents: mdLocalWhCents,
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

import type { EngineWarning } from "../../core/engine-warning.js";
import { computePrintedTariffTaxCents, d, includedSsa1099s, taxParamsFor } from "../../core/index.js";
import { mulRateHalfUp, roundRationalHalfUpToCents, roundRationalToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  bracketTable,
  buildCalculatedStateResult,
  computeBracketTaxCents,
  dependentCount,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  MILLIONTHS,
  resolveStateDeduction,
  seniorCount,
  stateLines,
  type TaxScheduleBand,
  taxableAfter,
  taxSchedule,
} from "../brackets.js";
import {
  isMnDependentFiler,
  MN_AGE65_ADDITIONAL_DEDUCTION_CENTS,
  MN_BRACKET_EDGES,
  MN_DEPENDENT_EXEMPTION_CENTS,
  MN_DEPENDENT_EXEMPTION_PHASEOUT_CENTS,
  MN_MARRIED_STATUS,
  MN_MFS_LIMIT,
  MN_RATES,
  MN_SS_ALT_CAP_CENTS,
  MN_SS_ALT_PROVISIONAL_THRESHOLD_CENTS,
  MN_SS_SIMPLIFIED_THRESHOLD_CENTS,
  MN_TAX_TABLE_CEILING_CENTS,
  minnesotaStandardDeductionReductionCents,
  mnBaseStandardDeductionCents,
  mnM1maLine5Cents,
  mnMarriageCreditCents,
  mnRentersAdditionsCents,
  mnSpouseEarnedCents,
} from "../mn-tables.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { preObbbaDependentCareAdditionCents } from "../pre-obbba-dependent-care.js";
import { evaluateMnAmt } from "./mn-amt.js";
import { mnChildAndWorkingFamilyCredit, mnDependentCareCreditCents, mnRentersCreditCents } from "./mn-credits.js";
import { minnesotaItemizedDeductionCents, minnesotaNonItemizerCharitableSubtractionCents } from "./mn-itemized.js";
import { mnScheduleM1Nr } from "./mn-nonresident.js";

export { minnesotaStandardDeductionReductionCents } from "../mn-tables.js";

import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";

const FORM_NAME = "Minnesota Form M1";

const NET_INVESTMENT_INCOME_RATE_MILLIONTHS = 10_000;
const NET_INVESTMENT_INCOME_THRESHOLD_CENTS = d(1_000_000);
const RATE_DENOMINATOR = BigInt(MILLIONTHS);

const MN_SCHEDULE_BASES_CENTS: Partial<Record<TaxYear, Record<FilingStatus, readonly number[]>>> = {
  2025: {
    single: [0, 174_250, 680_306, 1_399_680],
    mfj: [0, 254_767, 1_217_375, 2_326_031],
    mfs: [0, 127_384, 608_688, 1_163_016],
    hoh: [0, 214_535, 1_037_539, 1_845_461],
  },
  2026: {
    single: [0, 178_209, 695_825, 1_431_527],
    mfj: [0, 260_545, 1_245_049, 2_378_982],
    mfs: [0, 130_273, 622_525, 1_189_491],
    hoh: [0, 219_404, 1_061_176, 1_887_467],
  },
};

function computeMnScheduleTaxCents(taxableIncomeCents: number, bands: readonly TaxScheduleBand[], wholeDollar: boolean): number {
  const incomeCents = Math.max(0, sumSafeCents([taxableIncomeCents]));
  if (incomeCents === 0) return 0;
  let lowerCents = 0;
  for (const band of bands) {
    if (incomeCents <= band.upToCents) {
      const exactTaxMillionths =
        BigInt(band.baseTaxCents) * RATE_DENOMINATOR + BigInt(incomeCents - lowerCents) * BigInt(band.rateMillionths);
      return wholeDollar
        ? roundRationalToWholeDollarsCents(exactTaxMillionths, RATE_DENOMINATOR)
        : roundRationalHalfUpToCents(exactTaxMillionths, RATE_DENOMINATOR);
    }
    lowerCents = band.upToCents;
  }
  throw new RangeError("Missing top tax band");
}

function mnDependentExemptionCents(
  input: TaxReturnInput,
  agiCents: number,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const deps = isMnDependentFiler(input) ? 0 : dependentCount(input);
  if (deps <= 0) return 0;
  const baseCents = MN_DEPENDENT_EXEMPTION_CENTS[input.taxYear] * deps;
  const mfs = MN_MFS_LIMIT[input.filingStatus];
  const startCents = MN_DEPENDENT_EXEMPTION_PHASEOUT_CENTS[input.taxYear][input.filingStatus];
  if (agiCents <= startCents) return baseCents;
  const stepCents = mfs ? d(1_250) : d(2_500);
  const steps = Math.min(50, Math.ceil((agiCents - startCents) / stepCents));
  return applyRate(baseCents, BigInt(100 - steps * 2), 100n);
}

function mnSocialSecuritySubtractionCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  applyRate: (cents: number, num: bigint, den: bigint) => number,
): number {
  const ssTaxableCents = federal.socialSecurityTaxableCents ?? 0;
  if (ssTaxableCents <= 0) return 0;
  const ssGrossCents =
    federal.socialSecurityGrossCents ??
    sumSafeCents(
      includedSsa1099s(
        input.ssa1099s,
        taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages,
      ).map((s) => s.box5NetBenefitsCents),
    );
  const taxExemptInterestCents = sumSafeCents([
    ...input.form1099Ints.map((f) => f.box8TaxExemptInterestCents),
    ...input.form1099Divs.map((f) => f.exemptInterestDividendsCents),
  ]);
  const provisionalIncomeCents = sumSafeCents([
    federal.agiCents,
    -ssTaxableCents,
    taxExemptInterestCents,
    federal.studentLoanInterestDeductionCents ?? 0,
    Math.floor(ssGrossCents / 2),
  ]);
  const altCapCents = MN_SS_ALT_CAP_CENTS[input.taxYear][input.filingStatus];
  const altThresholdCents = MN_SS_ALT_PROVISIONAL_THRESHOLD_CENTS[input.taxYear][input.filingStatus];
  const altExcessCents = Math.max(0, sumSafeCents([provisionalIncomeCents, -altThresholdCents]));
  const altReductionCents = applyRate(altExcessCents, 20n, 100n);
  const altSubtractionCents = Math.min(ssTaxableCents, Math.max(0, sumSafeCents([altCapCents, -altReductionCents])));
  const simplifiedThresholds = MN_SS_SIMPLIFIED_THRESHOLD_CENTS[input.taxYear];
  if (!simplifiedThresholds) return altSubtractionCents;
  const simplifiedThresholdCents = simplifiedThresholds[input.filingStatus];
  if (federal.agiCents <= simplifiedThresholdCents) return ssTaxableCents;
  const stepCents = MN_MFS_LIMIT[input.filingStatus] ? d(2_000) : d(4_000);
  const steps = Math.min(10, Math.ceil((federal.agiCents - simplifiedThresholdCents) / stepCents));
  const simplifiedSubtractionCents = applyRate(ssTaxableCents, BigInt(100 - steps * 10), 100n);
  return Math.max(simplifiedSubtractionCents, altSubtractionCents);
}

function netInvestmentIncomeSummary(
  taxYear: TaxYear,
  federal: StateFederalContext,
  treasuryCents: number,
): { totalNiiCents: number; excessNiiCents: number } {
  if (taxYear < 2024) return { totalNiiCents: 0, excessNiiCents: 0 };
  const baseNiiCents =
    federal.federalNetInvestmentIncomeCents ??
    sumSafeCents([federal.taxableInterestCents, federal.ordinaryDividendsCents, Math.max(0, federal.combinedCapitalGainLossCents)]);
  const totalNiiCents = Math.max(0, sumSafeCents([baseNiiCents, -treasuryCents]));
  const excessNiiCents = Math.max(0, sumSafeCents([totalNiiCents, -NET_INVESTMENT_INCOME_THRESHOLD_CENTS]));
  return { totalNiiCents, excessNiiCents };
}

export const MN_STATE_MODULE: StateModule<"MN"> = {
  code: "MN",
  calculate: (input, federal, math) => {
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const ssSubtractionCents = math.line(mnSocialSecuritySubtractionCents(input, federal, math.applyRationalRate));
    const stateRefundCents = math.line(federal.taxableStateTaxRefundCents ?? 0);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "MN", math);
    const dependentCareAddbackCents = preObbbaDependentCareAdditionCents(input, federal, math);
    const muni = stateMuniInterestSummary(input, "MN", math);
    const blindCount = Number(!!input.primaryBlind) + Number(isJointSpouseReturn(input) && !!input.spouseBlind);
    const age65AdditionalCents =
      (seniorCount(input) + blindCount) *
      MN_AGE65_ADDITIONAL_DEDUCTION_CENTS[input.taxYear][MN_MARRIED_STATUS[input.filingStatus] ? "married" : "single"];
    const primaryEarned = mnSpouseEarnedCents(input, "primary");
    const spouseEarned = mnSpouseEarnedCents(input, "spouse");
    const totalEarned = Math.max(0, federal.eicEarnedIncomeCents ?? sumSafeCents([primaryEarned, spouseEarned]));
    const baseDeductionCents = mnBaseStandardDeductionCents(input, totalEarned, age65AdditionalCents);
    const deductionReductionCents = math.line(
      minnesotaStandardDeductionReductionCents(input.taxYear, input.filingStatus, federal.agiCents, baseDeductionCents),
    );
    const standardAmtCents = sumSafeCents([baseDeductionCents, -deductionReductionCents]);
    const itemizedAmt = minnesotaItemizedDeductionCents(input, federal, math);
    const potentialCharitableSubtractionCents = minnesotaNonItemizerCharitableSubtractionCents(input, federal, math);
    const resolvedDeduction = resolveStateDeduction(
      input,
      sumSafeCents([standardAmtCents, potentialCharitableSubtractionCents]),
      itemizedAmt.deductionCents,
    );
    const standardDeductionCents = resolvedDeduction.usedItemized ? itemizedAmt.deductionCents : standardAmtCents;
    const charitableSubtractionCents = resolvedDeduction.usedItemized ? 0 : potentialCharitableSubtractionCents;
    const fedModifiedAgiCents = Math.max(
      0,
      sumSafeCents([
        federal.agiCents,
        ptetAddbackCents,
        dependentCareAddbackCents,
        muni.outOfStateMuniInterestCents,
        -treasuryCents,
        -ssSubtractionCents,
        -charitableSubtractionCents,
        -stateRefundCents,
      ]),
    );
    const depExemptionCents = mnDependentExemptionCents(input, federal.agiCents, math.applyRationalRate);
    const taxableIncomeCents = taxableAfter(fedModifiedAgiCents, sumSafeCents([standardDeductionCents, depExemptionCents]));
    const brackets = bracketTable(MN_BRACKET_EDGES[input.taxYear][input.filingStatus], MN_RATES);
    const tableCeilingCents = MN_TAX_TABLE_CEILING_CENTS[input.taxYear];
    const publishedScheduleBases = MN_SCHEDULE_BASES_CENTS[input.taxYear]?.[input.filingStatus];
    const incomeTaxCents = math.line(
      publishedScheduleBases !== undefined && taxableIncomeCents >= tableCeilingCents
        ? computeMnScheduleTaxCents(
            taxableIncomeCents,
            taxSchedule(MN_BRACKET_EDGES[input.taxYear][input.filingStatus], MN_RATES, publishedScheduleBases),
            math.wholeDollar,
          )
        : computePrintedTariffTaxCents({
            taxableIncomeCents,
            brackets,
            bandWidthCents: d(100),
            tableCeilingCents,
            zeroBelowCents: d(20),
            aboveCeilingRounding: math.wholeDollar ? "wholeDollar" : "perBracket",
            evaluateBracketTax: computeBracketTaxCents,
          }),
    );
    const { totalNiiCents, excessNiiCents } = netInvestmentIncomeSummary(input.taxYear, federal, treasuryCents);
    const surtaxCents = math.line(mulRateHalfUp(excessNiiCents, NET_INVESTMENT_INCOME_RATE_MILLIONTHS, MILLIONTHS));
    const mnAmtItemizedCents = resolvedDeduction.usedItemized ? itemizedAmt.amtDeductionCents : 0;
    const mnAmt = evaluateMnAmt(input, federal, fedModifiedAgiCents, mnAmtItemizedCents, incomeTaxCents, math);
    const grossTaxCents = sumSafeCents([incomeTaxCents, mnAmt.amtCents, surtaxCents]);
    const primaryLine5Cents = mnM1maLine5Cents(input, federal, "primary");
    const spouseLine5Cents = mnM1maLine5Cents(input, federal, "spouse");
    const lowerSpouseLine5Cents = Math.min(primaryLine5Cents, spouseLine5Cents);
    const marriageCreditCents = mnMarriageCreditCents(input, taxableIncomeCents, incomeTaxCents, lowerSpouseLine5Cents);
    const taxAfterMarriageCents = Math.max(0, sumSafeCents([grossTaxCents, -marriageCreditCents]));
    const {
      creditCents: cwfcCents,
      hasUnaccountedNonUnder17Dependent,
      olderChildReview,
      olderCount,
    } = mnChildAndWorkingFamilyCredit(input, federal, totalEarned, math.applyRationalRate);
    const mnCdccCents = mnDependentCareCreditCents(input, federal, math);
    const rentersAdditionsCents = mnRentersAdditionsCents(input, federal, math.line);
    const rentersCreditCents = mnRentersCreditCents(input, federal.agiCents, math, rentersAdditionsCents);
    const refundableCreditsTotal = sumSafeCents([cwfcCents, mnCdccCents, rentersCreditCents]);
    const taxCents = Math.max(0, sumSafeCents([taxAfterMarriageCents, -refundableCreditsTotal]));
    const refundableCreditsCents = Math.max(0, sumSafeCents([refundableCreditsTotal, -taxAfterMarriageCents]));
    const olderChildMessage =
      olderCount > 0
        ? "Minnesota Credit for Qualifying Older Children (Schedule M1CWFC line 5) requires a qualifying older child age 18+ who is permanently and totally disabled, under 19, or a full-time student under 24; unverified age 19-23 dependents were excluded from the older-child credit, while clearly eligible older children are counted. Verify Schedule M1DQC rows 9-12 and studentUnder24/disabled facts."
        : "Minnesota Credit for Qualifying Older Children (Schedule M1CWFC line 5) requires a qualifying older child age 18+ who is permanently and totally disabled, under 19, or a full-time student under 24; student/disability status for a dependent age 19-23 is unverified in this input, so no older-child amount is counted. Verify Schedule M1DQC rows 9-12 and studentUnder24/disabled facts.";
    const warnings: EngineWarning[] = [
      ...(olderChildReview
        ? [{ code: "MN_OLDER_CHILD_WFC_REVIEW" as const, message: olderChildMessage }]
        : hasUnaccountedNonUnder17Dependent
          ? [
              {
                code: "MN_OLDER_CHILD_WFC_REVIEW" as const,
                message:
                  "A dependent age 18 or older is present; verify Schedule M1DQC qualifying-older-child status (disabled, under 19, or full-time student under 24) before claiming the Minnesota Credit for Qualifying Older Children on Schedule M1CWFC.",
              },
            ]
          : []),
      ...mnAmt.warnings,
      ...muni.muniInterestWarnings,
    ];
    const additionLines = [
      ...(muni.outOfStateMuniInterestCents > 0
        ? [["M1M-1", "Out-of-state municipal bond interest (Schedule M1M Line 1)", muni.outOfStateMuniInterestCents] as const]
        : []),
      ...(dependentCareAddbackCents > 0
        ? [["M1M-129", "Dependent care benefits above Minnesota exclusion limit (Schedule M1M)", dependentCareAddbackCents] as const]
        : []),
      ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Minnesota PTET add-back", ptetAddbackCents] as const] : []),
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "MN",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      ostcEligibleTaxCents: taxAfterMarriageCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents: Math.min(taxAfterMarriageCents, refundableCreditsTotal),
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...additionLines,
        ["3", "US Treasury interest/dividends subtraction", treasuryCents],
        ...(ssSubtractionCents > 0 ? [["3a", "Minnesota Social Security subtraction", ssSubtractionCents] as const] : []),
        ...(charitableSubtractionCents > 0
          ? [["3b", "Minnesota charitable contribution subtraction (Schedule M1M)", charitableSubtractionCents] as const]
          : []),
        ...(stateRefundCents > 0 ? [["3c", "State income tax refund (Form M1 line 6)", stateRefundCents] as const] : []),
        [
          "4",
          resolvedDeduction.usedItemized ? "Minnesota itemized deductions (Schedule M1SA)" : "Minnesota standard deduction",
          standardDeductionCents,
        ],
        ["9", "Minnesota taxable income", taxableIncomeCents],
        ["10", "Minnesota income tax", incomeTaxCents],
        ["M1MA", "Minnesota marriage credit", marriageCreditCents],
        ...(mnAmt.amtCents > 0 ? [["M1MT", "Minnesota alternative minimum tax (Schedule M1MT)", mnAmt.amtCents] as const] : []),
        ...(surtaxCents > 0 ? [["8", "Minnesota net investment income tax (1%)", surtaxCents] as const] : []),
        ...(rentersCreditCents > 0 ? [["M1RENT", "Minnesota renter's credit (Schedule M1RENT)", rentersCreditCents] as const] : []),
        ...(refundableCreditsTotal > 0 ? [["22", "Minnesota refundable credits (Schedule M1REF)", refundableCreditsTotal] as const] : []),
      ]),
      stateNamedPaymentLines: { withholding: "20", refund: "24", owed: "26" },
    });
    const apportionment = mnScheduleM1Nr(
      input,
      {
        federalAgiCents: federal.agiCents,
        columnAIncomeCents: Math.max(
          0,
          sumSafeCents([
            federal.agiCents,
            ptetAddbackCents,
            dependentCareAddbackCents,
            muni.outOfStateMuniInterestCents,
            -treasuryCents,
            input.taxYear < 2024 ? -ssSubtractionCents : 0,
          ]),
        ),
        studentLoanInterestCents: math.line(federal.studentLoanInterestDeductionCents ?? 0),
        taxableIncomeCents,
        incomeTaxCents,
        amtCents: mnAmt.amtCents,
        surtaxCents,
        totalNiiCents,
        excessNiiCents,
        marriageCreditCents,
        workingFamilyCreditCents: cwfcCents,
        dependentCareCreditCents: mnCdccCents,
        rentersAdditionsCents,
        additionLines,
        formM1: {
          deductionCents: standardDeductionCents,
          stateRefundCents,
          subtractionsCents: sumSafeCents([treasuryCents, ssSubtractionCents, charitableSubtractionCents]),
        },
      },
      math,
    );
    return { ...resident, apportionment };
  },
};

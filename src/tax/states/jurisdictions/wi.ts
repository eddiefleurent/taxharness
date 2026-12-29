import type { EngineWarning } from "../../core/engine-warning.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  communityPropertyMfsStateLines,
  exemptionCount,
  federalTreasuryIncomeCents,
  filerCount,
  isQss,
  positiveNetLongTermGainCents,
  qualifyingChildUnder17Count,
  seniorCount,
  taxableAfter,
} from "../brackets.js";
import { excludedDependentCareBenefitsCents } from "../dependent-care-benefits.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { wiDependentCareAdditionCents, wiDependentCareExclusionLimitCents } from "./wi-conformity.js";
import { wiSourcedEarnedCents, wiSpouseEarnedCents } from "./wi-earned-income.js";
import {
  type WiRetirementOption,
  wiBoatOrRvChangesItemizedCredit,
  wiItemizedDeductionCreditCents,
  wiRetirementSubtractionOptions,
} from "./wi-itemized.js";
import { wiForm1Npr } from "./wi-retirement.js";
import {
  WI_MARRIED_HOH_SCHOOL_CREDIT_CAP_CENTS,
  WI_SCHOOL_CREDIT_CAP_CENTS,
  wiFormTaxCents,
  wiRenterSchoolPropertyTaxCreditCents,
  wiStandardDeductionTableCents,
} from "./wi-tables.js";

const FORM_NAME = "Wisconsin Form 1";

const PERSONAL_EXEMPTION_CENTS = d(700);
const SENIOR_EXEMPTION_CENTS = d(250);
const CAPITAL_LOSS_LIMIT_2022_CENTS = d(500);
const DEPENDENT_FILER_DEDUCTION: Record<TaxYear, readonly [earnedAddonDollars: number, minimumDollars: number]> = {
  2022: [400, 1_150],
  2023: [400, 1_250],
  2024: [450, 1_300],
  2025: [450, 1_350],
  2026: [450, 1_350],
};
const WI_PROP_TAX_CAP_CENTS = d(2_500);
const WI_SEPARATE_SPOUSE_PROP_TAX_CAP_CENTS = d(1_250);
const WI_PAYMENT_LINES = new Set(["28", "est", "30", "37"]);

function claimableFilers(input: TaxReturnInput): { primary: boolean; spouse: boolean } {
  return { primary: input.primaryClaimable === true, spouse: filerCount(input) === 2 && input.spouseClaimable === true };
}

function wiExemptionCents(input: TaxReturnInput): number {
  const claimable = claimableFilers(input);
  const claimableCount = Number(claimable.primary) + Number(claimable.spouse);
  const claimableSeniors =
    Number(claimable.primary && isPrimaryAtLeastAge(input, 65)) + Number(claimable.spouse && isSpouseAtLeastAge(input, 65));
  return sumSafeCents([
    PERSONAL_EXEMPTION_CENTS * (exemptionCount(input) - claimableCount),
    SENIOR_EXEMPTION_CENTS * (seniorCount(input) - claimableSeniors),
  ]);
}

function dependentFilerDeductionLimitCents(input: TaxReturnInput, federal: StateFederalContext): number {
  const claimable = claimableFilers(input);
  if (!claimable.primary && !claimable.spouse) return Number.POSITIVE_INFINITY;
  const [earnedAddon, minimum] = DEPENDENT_FILER_DEDUCTION[input.taxYear];
  const earnedCents =
    federal.eicEarnedIncomeCents ??
    sumSafeCents([wiSpouseEarnedCents(input, "primary", federal), wiSpouseEarnedCents(input, "spouse", federal)]);
  return Math.max(d(minimum), sumSafeCents([Math.max(0, earnedCents), d(earnedAddon)]));
}

function marriedCoupleCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  earnedOf: (owner: "primary" | "spouse") => number,
  prorate: (cents: number) => number,
  math: LineMath,
): number {
  if (filerCount(input) !== 2) return 0;
  const qualifiedCents = (owner: "primary" | "spouse") => {
    const deductionsCents =
      owner === "primary"
        ? sumSafeCents([federal.primaryIraDeductionCents ?? 0, federal.primarySeRetirementDeductionCents ?? 0])
        : sumSafeCents([federal.spouseIraDeductionCents ?? 0, federal.spouseSeRetirementDeductionCents ?? 0]);
    return Math.max(0, sumSafeCents([earnedOf(owner), -prorate(deductionsCents)]));
  };
  const lowerCents = Math.min(qualifiedCents("primary"), qualifiedCents("spouse"));
  return lowerCents > 0 ? math.applyRationalRate(Math.min(lowerCents, d(16_000)), 3n, 100n) : 0;
}

function wiCdccCreditCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const fedCdcc = federal.childAndDependentCareCreditCents ?? 0;
  if (input.taxYear < 2024) {
    const tentativeCents = federal.childAndDependentCareTentativeCreditCents ?? fedCdcc;
    return tentativeCents > 0 ? math.applyRationalRate(tentativeCents, 50n, 100n) : 0;
  }
  if (input.filingStatus === "mfs" && !input.dependentCareMfsException) return 0;
  const persons = input.dependentCareQualifyingPersons ?? qualifyingChildUnder17Count(input);
  if (persons <= 0 || input.dependentCareExpensesCents <= 0) {
    return fedCdcc;
  }
  const primaryEarned = wiSpouseEarnedCents(input, "primary", federal);
  const earnedCap =
    federal.form2441EarnedIncomeLimitCents ??
    (filerCount(input) === 2 ? Math.min(primaryEarned, wiSpouseEarnedCents(input, "spouse", federal)) : primaryEarned);
  const excludedCents = Math.min(
    excludedDependentCareBenefitsCents(input, federal, input.dependentCareExpensesCents, earnedCap, math),
    wiDependentCareExclusionLimitCents(input),
  );
  const netExpensesCents = Math.max(0, sumSafeCents([input.dependentCareExpensesCents, -excludedCents]));
  if (netExpensesCents <= 0) return 0;
  const wiCap = persons >= 2 ? d(20_000) : d(10_000);
  const allowableExpenses = Math.min(netExpensesCents, wiCap, earnedCap);
  if (allowableExpenses <= 0) return 0;
  const agiExcess = Math.max(0, sumSafeCents([federal.agiCents, -d(15_000)]));
  const reductionPct = Math.min(15, Math.ceil(agiExcess / d(2_000)));
  const ratePct = BigInt(input.taxYear >= 2026 ? (federal.form2441CreditRatePercent ?? 35 - reductionPct) : 35 - reductionPct);
  return math.applyRationalRate(allowableExpenses, ratePct, 100n);
}

function wiTaxBase(
  input: TaxReturnInput,
  wiIncomeCents: number,
  exemptionCents: number,
  math: LineMath,
  deductionLimitCents: number,
  line31IncomeCents = wiIncomeCents,
) {
  const wiStatus = isQss(input) ? "hoh" : input.filingStatus;
  const deductionCents = wiStandardDeductionTableCents(line31IncomeCents, wiStatus, input.taxYear);
  const standardDeductionCents = math.line(Math.min(deductionCents, deductionLimitCents));
  const taxableIncomeCents = taxableAfter(wiIncomeCents, sumSafeCents([standardDeductionCents, exemptionCents]));
  return { standardDeductionCents, taxableIncomeCents, grossTaxCents: wiFormTaxCents(taxableIncomeCents, wiStatus, input.taxYear) };
}

export const WI_STATE_MODULE: StateModule<"WI"> = {
  code: "WI",
  formatFullYearOtherStateCreditLines({ baseLines, creditCents, creditStatesLabel, apportionedTaxBeforeCreditsCents }) {
    const netCents = Math.max(0, sumSafeCents([apportionedTaxBeforeCreditsCents, -creditCents]));
    return [
      ...baseLines.filter((line) => !WI_PAYMENT_LINES.has(line.line)),
      { line: "Credit", label: `Other-state tax credit (${creditStatesLabel})`, amountCents: creditCents },
      { line: "Net Tax", label: "Net WI income tax after credits", amountCents: netCents },
    ];
  },
  calculate: (input, federalReturn, math) => {
    const scheduleICents = wiDependentCareAdditionCents(input, federalReturn, math);
    const federal = { ...federalReturn, agiCents: sumSafeCents([federalReturn.agiCents, scheduleICents]) };
    const treasuryCents = federalTreasuryIncomeCents(federal, math);
    const ltcgExclusionCents = math.applyRationalRate(positiveNetLongTermGainCents(federal), 30n, 100n);
    const ssSubtractionCents = math.line(federal.socialSecurityTaxableCents ?? 0);
    const ptetExclusionCents = ptetExclusionForStateCents(input, "WI", math);
    const muni = stateMuniInterestSummary(input, "WI", math);
    const separateSpouse = input.filingStatus === "mfs" || (input.filingStatus === "hoh" && input.wiMarriedHeadOfHousehold === true);
    const propertyTaxCapCents = separateSpouse ? WI_SEPARATE_SPOUSE_PROP_TAX_CAP_CENTS : WI_PROP_TAX_CAP_CENTS;
    const exemptionCents = wiExemptionCents(input);
    const deductionLimitCents = dependentFilerDeductionLimitCents(input, federal);
    const stateRefundCents = math.line(federal.taxableStateTaxRefundCents ?? 0);
    const deductedLossCents = Math.max(0, -(federal.allowableCapitalGainLossCents ?? 0));
    const capitalLossAdditionCents =
      input.taxYear === 2022 ? math.line(Math.max(0, sumSafeCents([deductedLossCents, -CAPITAL_LOSS_LIMIT_2022_CENTS]))) : 0;
    const coupleCreditCents = marriedCoupleCreditCents(
      input,
      federal,
      (owner) => wiSpouseEarnedCents(input, owner, federal),
      (cents) => cents,
      math,
    );
    const wiCdccCents = wiCdccCreditCents(input, federal, math);
    const wiResidency = input.partYearStates?.find((entry) => entry.state === "WI")?.residency ?? "full_year";
    const schoolCreditCapCents =
      input.filingStatus === "hoh" && input.wiMarriedHeadOfHousehold === true
        ? WI_MARRIED_HOH_SCHOOL_CREDIT_CAP_CENTS
        : WI_SCHOOL_CREDIT_CAP_CENTS[isQss(input) ? "hoh" : input.filingStatus];
    const realEstateCents = Math.max(0, input.scheduleA?.realEstateTaxesCents ?? 0);
    const rentPaidCents = math.line(Math.max(0, input.wiRentPaidCents ?? 0));
    const renterCreditBaseCents =
      wiResidency !== "nonresident" && rentPaidCents > 0
        ? wiRenterSchoolPropertyTaxCreditCents(rentPaidCents, input.wiRentHeatIncluded === true, schoolCreditCapCents)
        : 0;
    const homeownerRawBaseCents =
      wiResidency !== "nonresident" && realEstateCents > 0
        ? math.applyRationalRate(Math.min(realEstateCents, propertyTaxCapCents), 12n, 100n)
        : 0;
    const homeownerCreditBaseCents = Math.min(
      homeownerRawBaseCents,
      Math.max(0, sumSafeCents([schoolCreditCapCents, -renterCreditBaseCents])),
    );
    const schoolPropBaseCents = sumSafeCents([renterCreditBaseCents, homeownerCreditBaseCents]);
    const eitcChildren = input.earnedIncomeCredit?.qualifyingChildrenCount ?? qualifyingChildUnder17Count(input);
    const wiEitcPct = eitcChildren >= 3 ? 34n : eitcChildren === 2 ? 11n : eitcChildren === 1 ? 4n : 0n;
    const wiEitcCents = wiEitcPct > 0n ? math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, wiEitcPct, 100n) : 0;
    const evaluateOption = (option: WiRetirementOption) => {
      const incomeCents = taxableAfter(
        sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents, capitalLossAdditionCents]),
        sumSafeCents([treasuryCents, ltcgExclusionCents, ssSubtractionCents, ptetExclusionCents, stateRefundCents, option.amountCents]),
      );
      const base = wiTaxBase(input, incomeCents, exemptionCents, math, deductionLimitCents);
      const creditsAllowed = !option.creditsRestricted;
      const renterCreditCents = creditsAllowed ? renterCreditBaseCents : 0;
      const homeownerCreditCents = creditsAllowed ? homeownerCreditBaseCents : 0;
      const schoolPropTaxCreditCents = creditsAllowed ? schoolPropBaseCents : 0;
      const itemizedCreditCents = creditsAllowed ? wiItemizedDeductionCreditCents(input, federal, math, base.standardDeductionCents) : 0;
      const creditTotalCents = creditsAllowed
        ? sumSafeCents([coupleCreditCents, wiCdccCents, schoolPropTaxCreditCents, itemizedCreditCents])
        : 0;
      const nonrefundableCents = Math.min(base.grossTaxCents, creditTotalCents);
      const taxBeforeRefundableCents = sumSafeCents([base.grossTaxCents, -nonrefundableCents]);
      const eitcCents = creditsAllowed ? wiEitcCents : 0;
      return {
        option,
        incomeCents,
        standardDeductionCents: base.standardDeductionCents,
        taxableIncomeCents: base.taxableIncomeCents,
        grossTaxCents: base.grossTaxCents,
        renterCreditCents,
        homeownerCreditCents,
        schoolPropTaxCreditCents,
        itemizedCreditCents,
        nonrefundableCents,
        eitcCents,
        ostcEligibleTaxCents: taxBeforeRefundableCents,
        taxCents: Math.max(0, sumSafeCents([taxBeforeRefundableCents, -eitcCents])),
        refundableCreditsCents: Math.max(0, sumSafeCents([eitcCents, -taxBeforeRefundableCents])),
      };
    };
    const retirementOptions = wiRetirementSubtractionOptions(input, federal, math).map((option) => {
      const both67 = input.taxYear >= 2025 && filerCount(input) === 2 && isPrimaryAtLeastAge(input, 67) && isSpouseAtLeastAge(input, 67);
      if (!option.creditsRestricted || !both67) return option;
      const own = (ira?: number, pen?: number) => Math.max(0, sumSafeCents([math.line(ira ?? 0), math.line(pen ?? 0)]));
      const combined = sumSafeCents([
        own(federal.primaryTaxableIraDistributionCents, federal.primaryTaxableNonIraPensionCents),
        own(federal.spouseTaxableIraDistributionCents, federal.spouseTaxableNonIraPensionCents),
      ]);
      return { ...option, amountCents: Math.min(combined, d(48_000)), maxCents: d(48_000), qualifiedCents: combined };
    });
    const scenarios = retirementOptions.map(evaluateOption);
    scenarios.sort(
      (a, b) =>
        sumSafeCents([a.taxCents, -a.refundableCreditsCents]) - sumSafeCents([b.taxCents, -b.refundableCreditsCents]) ||
        Number(a.option.creditsRestricted) - Number(b.option.creditsRestricted) ||
        b.option.amountCents - a.option.amountCents,
    );
    const chosen = scenarios[0];
    if (chosen === undefined) throw new Error("No Wisconsin retirement subtraction scenario");
    const {
      incomeCents: agiCents,
      standardDeductionCents,
      taxableIncomeCents,
      renterCreditCents,
      homeownerCreditCents,
      itemizedCreditCents,
      eitcCents: chosenEitcCents,
      taxCents,
      refundableCreditsCents,
    } = chosen;
    const retirementCents = chosen.option.amountCents;
    const creditsRestricted = chosen.option.creditsRestricted;
    const warnings: EngineWarning[] = [...muni.muniInterestWarnings];
    if (!creditsRestricted && wiBoatOrRvChangesItemizedCredit(input, federal, math, standardDeductionCents)) {
      warnings.push({
        code: "WI_SECOND_HOME_BOAT_RV_REVIEW",
        message:
          "Wisconsin Form 1 Schedule 1 excludes mortgage interest paid for a boat or an out-of-state second home; secondHomeBoatOrRv interest was excluded from the itemized deduction credit pending confirmation.",
      });
    }
    if (creditsRestricted && input.partYearStates?.some((entry) => entry.state !== "WI")) {
      warnings.push({
        code: "WI_RETIREMENT_EXCLUSION_OTHER_STATE_CREDIT",
        message:
          "The $24,000 Wisconsin retirement income subtraction bars every credit on Form 1 lines 13 through 20, including the credit for net tax paid to another state; compare the return without that subtraction before filing.",
      });
    }
    if (homeownerCreditCents > 0) {
      warnings.push({
        code: "WI_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
        message: `WI school property tax credit used Schedule A real-estate taxes; only eligible WI principal residence taxes qualify.${
          input.filingStatus === "hoh" && input.wiMarriedHeadOfHousehold === undefined
            ? " A married filer using head of household is limited to $150: set wiMarriedHeadOfHousehold."
            : ""
        }`,
      });
    }
    const resident = buildCalculatedStateResult(input, math, {
      code: "WI",
      formName: FORM_NAME,
      federal,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      ostcEligibleTaxCents: chosen.ostcEligibleTaxCents,
      refundableCreditsCents,
      absorbedRefundableCreditsCents: Math.min(chosen.ostcEligibleTaxCents, chosenEitcCents),
      ...(warnings.length > 0 && { warnings }),
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federalReturn.agiCents },
        ...(scheduleICents > 0
          ? [{ line: "SCH-I", label: "Dependent care benefits above the Wisconsin limit (Schedule I)", amountCents: scheduleICents }]
          : []),
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "State and municipal bond interest addition (Schedule AD)",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        ...(capitalLossAdditionCents > 0
          ? [{ line: "WD-ADD", label: "Capital loss above the $500 Wisconsin limit (Schedule WD)", amountCents: capitalLossAdditionCents }]
          : []),
        ...(ptetExclusionCents > 0
          ? [{ line: "PTET-EXCL", label: "Wisconsin PTET pass-through income exclusion", amountCents: ptetExclusionCents }]
          : []),
        { line: "4", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        { line: "4b", label: "Wisconsin net long-term capital gain exclusion (30%)", amountCents: ltcgExclusionCents },
        ...(ssSubtractionCents > 0 ? [{ line: "4c", label: "Social Security benefits subtraction", amountCents: ssSubtractionCents }] : []),
        ...(stateRefundCents > 0
          ? [{ line: "4e", label: "State and local income tax refund subtraction (Schedule SB line 1)", amountCents: stateRefundCents }]
          : []),
        ...(retirementCents > 0
          ? [
              {
                line: "4d",
                label: creditsRestricted
                  ? "Retirement income subtraction, age 67+ (credits restricted)"
                  : "$5,000 retirement income subtraction, age 65+ (income restricted)",
                amountCents: retirementCents,
              },
            ]
          : []),
        { line: "8", label: "Wisconsin sliding-scale standard deduction", amountCents: standardDeductionCents },
        { line: "10c", label: "Wisconsin personal and senior exemptions", amountCents: exemptionCents },
        { line: "11", label: "Wisconsin taxable income", amountCents: taxableIncomeCents },
        { line: "12", label: "Wisconsin tax from the Tax Table or worksheet", amountCents: chosen.grossTaxCents },
        ...(itemizedCreditCents > 0 ? [{ line: "13", label: "Itemized deduction credit", amountCents: itemizedCreditCents }] : []),
        ...(!creditsRestricted && wiCdccCents > 0
          ? [{ line: "14", label: "Child and dependent care expenses credit", amountCents: wiCdccCents }]
          : []),
        ...(renterCreditCents > 0 ? [{ line: "16a", label: "Renter's school property tax credit", amountCents: renterCreditCents }] : []),
        ...(homeownerCreditCents > 0
          ? [{ line: "16b", label: "Homeowner's school property tax credit", amountCents: homeownerCreditCents }]
          : []),
        ...(!creditsRestricted && coupleCreditCents > 0
          ? [{ line: "18", label: "Married couple credit (Schedule 2)", amountCents: coupleCreditCents }]
          : []),
        { line: "22", label: "Wisconsin net tax", amountCents: chosen.ostcEligibleTaxCents },
        { line: "27", label: "Wisconsin total tax", amountCents: chosen.ostcEligibleTaxCents },
        ...communityPropertyMfsStateLines(input, "WI", federal, math),
      ],
      stateNamedPaymentLines: { withholding: "28", refund: "41", owed: "45" },
    });
    const roundedEitcCents = math.line(chosenEitcCents);
    const totalPayments37Cents = sumSafeCents([resident.state.withholdingCents, resident.state.estimatedPaymentsCents, roundedEitcCents]);
    const finalBalanceLine = resident.state.lines.at(-1);
    const linesBeforeBalance = finalBalanceLine ? resident.state.lines.slice(0, -1) : resident.state.lines;
    resident.state = {
      ...resident.state,
      lines: [
        ...linesBeforeBalance,
        ...(roundedEitcCents > 0 ? [{ line: "30", label: "Wisconsin earned income credit", amountCents: roundedEitcCents }] : []),
        { line: "37", label: "Wisconsin total payments", amountCents: totalPayments37Cents },
        ...(finalBalanceLine ? [finalBalanceLine] : []),
      ],
    };
    const apportionment = wiForm1Npr(
      {
        federalIncomeCents: Math.max(0, sumSafeCents([federal.agiCents, -ptetExclusionCents])),
        hasSubtractions:
          sumSafeCents([treasuryCents, ltcgExclusionCents, ssSubtractionCents, ptetExclusionCents, stateRefundCents, retirementCents]) > 0,
        retirementOption: chosen.option,
        schoolPropertyTaxCreditCents: schoolPropBaseCents,
        itemizedCreditOn: (nprStandardDeductionCents) => wiItemizedDeductionCreditCents(input, federal, math, nprStandardDeductionCents),
        marriedCoupleCreditOn: (prorate) =>
          marriedCoupleCreditCents(input, federal, (owner) => wiSourcedEarnedCents(input, owner, prorate, federal), prorate, math),
        cdccCents: creditsRestricted ? 0 : wiCdccCents,
        eitcCents: chosenEitcCents,
        taxBaseOn: (wiIncomeCents) => {
          const npr = wiTaxBase(input, wiIncomeCents, exemptionCents, math, deductionLimitCents, federal.agiCents);
          return {
            standardDeductionCents: npr.standardDeductionCents,
            taxableIncomeCents: npr.taxableIncomeCents,
            grossTaxCents: math.line(npr.grossTaxCents),
          };
        },
      },
      math,
    );
    return { ...resident, stateIncomeCents: math.line(agiCents), ...(creditsRestricted && { barsOtherStateCredit: true }), apportionment };
  },
};

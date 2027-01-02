import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxYear } from "../../core/schemas.js";
import { buildCalculatedStateResult, federalStandardDeductionCents, filerCount, isQss, stateLines } from "../brackets.js";
import { moPropertyTaxCreditWarnings } from "../credit-advisory-warnings.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { moBracketTaxCents, moItemizedDeductionCents, moModifiedAgiComponents, moSpouseIncomeCents } from "./mo-components.js";
import { withMoPartYearApportionment } from "./mo-wftc-apportionment.js";

const FORM_NAME = "Missouri MO-1040";

const LOCAL_EARNINGS_WARNING = {
  code: "MO_LOCAL_EARNINGS_TAX" as const,
  message: "Kansas City and St. Louis levy a local earnings tax. Review the local return.",
};

const COMBINED_SPOUSE_ESTIMATE_WARNING = {
  code: "MO_COMBINED_SPOUSE_ESTIMATE" as const,
  message:
    "Missouri combined-separate spouse split estimates shares using attributable earned and retirement income; review per-spouse unearned income allocation.",
};

const MO_PRIVATE_PENSION_SOURCE_WARNING = {
  code: "MO_PENSION_SOURCE_CHECK" as const,
  message:
    "Missouri private pension exemption was claimed on taxable pension/IRA income; public pensions are exempt under Form MO-A Part 3 Section A up to the maximum Social Security benefit instead. Verify the pension source before filing.",
};

const HOH_QSS_ADDITIONAL_EXEMPTION_CENTS = d(1_400);

const WFTC_RATE_PERCENT: Record<TaxYear, bigint> = { 2022: 0n, 2023: 10n, 2024: 20n, 2025: 20n, 2026: 20n };

const WFTC_ELIGIBLE_STATUS: Record<FilingStatus, boolean> = { single: true, mfj: true, hoh: true, mfs: false };

const WFTC_INVESTMENT_LIMIT_CENTS: Record<TaxYear, number> = { 2022: 0, 2023: d(4_050), 2024: d(4_300), 2025: d(4_400), 2026: d(4_500) };

type MoFederalTaxLineInputs = Pick<
  StateFederalContext,
  | "federalIncomeTaxAfterCreditsCents"
  | "earnedIncomeCreditCents"
  | "educationRefundableCreditCents"
  | "adoptionRefundableCreditCents"
  | "netPremiumTaxCreditCents"
  | "schedule2Line5TaxCents"
  | "schedule2Line8TaxCents"
  | "earlyDistributionPenaltyCents"
  | "foreignTaxCreditCents"
>;

interface MoFederalTaxLines {
  line9Cents: number;
  line10Cents: number;
  line11Cents: number;
}

export function moFederalTaxDeductionLines(federal: MoFederalTaxLineInputs, taxYear: TaxYear): MoFederalTaxLines {
  const rawLine9Cents = sumSafeCents([
    federal.federalIncomeTaxAfterCreditsCents,
    -(federal.earnedIncomeCreditCents ?? 0),
    -(federal.educationRefundableCreditCents ?? 0),
    -(taxYear >= 2026 ? (federal.adoptionRefundableCreditCents ?? 0) : 0),
    -(federal.netPremiumTaxCreditCents ?? 0),
  ]);
  const line9Cents = taxYear <= 2023 ? Math.max(0, rawLine9Cents) : rawLine9Cents;
  const eligibleRetirementTaxCents =
    taxYear >= 2026
      ? (federal.schedule2Line5TaxCents ?? federal.earlyDistributionPenaltyCents ?? 0)
      : (federal.schedule2Line8TaxCents ?? 0);
  const line10Cents = sumSafeCents([eligibleRetirementTaxCents, federal.foreignTaxCreditCents ?? 0]);
  const line11Cents = Math.max(0, sumSafeCents([line9Cents, line10Cents]));
  return { line9Cents, line10Cents, line11Cents };
}

export function moFederalTaxDeductionBaseCents(federal: MoFederalTaxLineInputs, taxYear: TaxYear): number {
  return moFederalTaxDeductionLines(federal, taxYear).line11Cents;
}

const MO_RESIDENT_MODULE: StateModule<"MO"> = {
  code: "MO",
  calculate: (input, federal, math) => {
    const {
      treasuryCents,
      refund,
      ptetAddbackCents,
      muni,
      capGainDeductionCents,
      moAgiBeforeSsCents,
      ssWarning,
      privatePensionCents,
      moAgiCents,
    } = moModifiedAgiComponents(input, federal, math);
    const hohQssAdditionalExemptionCents = input.filingStatus === "hoh" || isQss(input) ? HOH_QSS_ADDITIONAL_EXEMPTION_CENTS : 0;
    const standardAmtCents = sumSafeCents([federalStandardDeductionCents(input, federal), hohQssAdditionalExemptionCents]);
    const moItemizedCents = sumSafeCents([moItemizedDeductionCents(input, federal, math), hohQssAdditionalExemptionCents]);
    const forcedItemized = input.filingStatus === "mfs" && input.spouseItemizes === true && Boolean(federal.usedItemizedDeduction);
    const useItemized = forcedItemized || moItemizedCents > standardAmtCents;
    const standardDeductionCents = useItemized ? moItemizedCents : standardAmtCents;
    const rate =
      moAgiBeforeSsCents <= d(25_000)
        ? 350_000
        : moAgiBeforeSsCents <= d(50_000)
          ? 250_000
          : moAgiBeforeSsCents <= d(100_000)
            ? 150_000
            : moAgiBeforeSsCents <= d(125_000)
              ? 50_000
              : 0;
    const federalDeductionCents = Math.min(
      d(5_000) * filerCount(input),
      math.applyRationalRate(moFederalTaxDeductionBaseCents(federal, input.taxYear), BigInt(rate), 1_000_000n),
    );
    const taxableIncomeCents = Math.max(0, sumSafeCents([moAgiCents, -standardDeductionCents, -federalDeductionCents]));
    let taxBeforeCreditsCents: number;
    let splitApproximated = false;
    if (filerCount(input) === 2) {
      const primaryIncome = moSpouseIncomeCents(input, federal, math, "primary");
      const spouseIncome = moSpouseIncomeCents(input, federal, math, "spouse");
      if (primaryIncome > 0 && spouseIncome > 0) {
        const totalAttributed = sumSafeCents([primaryIncome, spouseIncome]);
        splitApproximated = true;
        const primaryTaxable = math.applyRationalRate(taxableIncomeCents, BigInt(primaryIncome), BigInt(totalAttributed));
        const spouseTaxable = sumSafeCents([taxableIncomeCents, -primaryTaxable]);
        taxBeforeCreditsCents = sumSafeCents([
          moBracketTaxCents(primaryTaxable, input.taxYear),
          moBracketTaxCents(spouseTaxable, input.taxYear),
        ]);
      } else {
        taxBeforeCreditsCents = moBracketTaxCents(taxableIncomeCents, input.taxYear);
      }
    } else {
      taxBeforeCreditsCents = moBracketTaxCents(taxableIncomeCents, input.taxYear);
    }
    const moResidency = input.partYearStates?.find((entry) => entry.state === "MO")?.residency ?? "full_year";
    const wftcEligible =
      moResidency !== "nonresident" &&
      WFTC_ELIGIBLE_STATUS[input.filingStatus] &&
      (federal.investmentIncomeCents ?? 0) <= WFTC_INVESTMENT_LIMIT_CENTS[input.taxYear];
    const wftcCents = wftcEligible
      ? Math.min(
          taxBeforeCreditsCents,
          math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, WFTC_RATE_PERCENT[input.taxYear], 100n),
        )
      : 0;
    const taxCents = sumSafeCents([taxBeforeCreditsCents, -wftcCents]);
    const hasWages = input.w2s.some((w2) => w2.box1WagesCents > 0);
    const warnings: EngineWarning[] = [
      ...(hasWages ? [LOCAL_EARNINGS_WARNING] : []),
      ...(splitApproximated ? [COMBINED_SPOUSE_ESTIMATE_WARNING] : []),
      ...(ssWarning ? [ssWarning] : []),
      ...(privatePensionCents > 0 ? [MO_PRIVATE_PENSION_SOURCE_WARNING] : []),
      ...moPropertyTaxCreditWarnings(input, federal),
      ...muni.muniInterestWarnings,
    ];
    const resident = buildCalculatedStateResult(input, math, {
      code: "MO",
      formName: FORM_NAME,
      taxableIncomeCents,
      totalTaxCents: taxCents,
      postApportionmentCreditCents: math.line(wftcCents),
      lines: [
        { line: "1", label: "Federal AGI", amountCents: federal.agiCents },
        ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Missouri PTET add-back", amountCents: ptetAddbackCents }] : []),
        ...(muni.outOfStateMuniInterestCents > 0
          ? [
              {
                line: "MUNI-ADD",
                label: "Missouri taxable out-of-state municipal bond interest",
                amountCents: muni.outOfStateMuniInterestCents,
              },
            ]
          : []),
        { line: "2", label: "US Treasury interest/dividends subtraction", amountCents: treasuryCents },
        ...stateLines(refund.rows),
        { line: "2b", label: "Missouri net capital gain deduction (HB 594)", amountCents: capGainDeductionCents },
        {
          line: "3",
          label: useItemized ? "Missouri itemized deductions (Form MO-A Part 2)" : "Missouri standard deduction",
          amountCents: standardDeductionCents,
        },
        ...(privatePensionCents > 0
          ? [{ line: "8", label: "Missouri private pension exemption (Form MO-A Part 3)", amountCents: privatePensionCents }]
          : []),
        { line: "13", label: "Federal income tax deduction", amountCents: federalDeductionCents },
        { line: "6", label: "Missouri taxable income", amountCents: taxableIncomeCents },
        { line: "7", label: "Missouri income tax before credits", amountCents: taxBeforeCreditsCents },
        { line: "8", label: "Missouri Working Family Tax Credit", amountCents: wftcCents },
        { line: "9", label: "Missouri income tax", amountCents: taxCents },
      ],
      stateNamedPaymentLines: { withholding: "15", refund: "21", owed: "20" },
      warnings,
    });
    return { ...resident, ostcIncomeBaseCents: math.line(moAgiBeforeSsCents) };
  },
};

export const MO_STATE_MODULE = withMoPartYearApportionment(
  MO_RESIDENT_MODULE,
  (input, federal, math) => moModifiedAgiComponents(input, federal, math).moAgiBeforeSsCents,
);

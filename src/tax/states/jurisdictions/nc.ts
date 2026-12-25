import type { EngineWarning } from "../../core/engine-warning.js";
import type { NcD400Result } from "../../core/index.js";
import { d, FILING_STATUS_LABELS, mapTaxYears } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  form1099StateWithholdingCents,
  isMfsMandatoryItemized,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  stateItemizedDeductionCents,
} from "../brackets.js";
import { stateEstimatedPaymentsForState } from "../estimated-payments.js";
import { muniInterestWarnings, stateMuniInterestSummary } from "../muni-interest.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import { stateName } from "../registry.js";
import { w2StateAmounts } from "../state-withholding.js";
import type { StateFederalContext, StateModule, StateReturnResult } from "../types.js";
import { crossStateW2Warnings } from "../warnings.js";

export interface NcChildDeductionBracket {
  upToAgiCents: number | null;
  perChildCents: number;
}

export interface NcYearParams {
  flatRate: number;
  standardDeductionCents: Record<FilingStatus, number>;
  childDeductionBrackets: Record<FilingStatus, readonly NcChildDeductionBracket[]>;
}

const NC_STANDARD_DEDUCTION_CENTS: Record<FilingStatus, number> = { single: d(12_750), mfj: d(25_500), hoh: d(19_125), mfs: d(12_750) };

const NC_MORTGAGE_PROPERTY_CAP_CENTS: Record<FilingStatus, number> = { single: d(20_000), mfj: d(20_000), hoh: d(20_000), mfs: d(10_000) };

const NC_CHILD_DEDUCTION_BRACKETS: Record<FilingStatus, readonly NcChildDeductionBracket[]> = {
  mfj: [
    { upToAgiCents: d(40_000), perChildCents: d(3_000) },
    { upToAgiCents: d(60_000), perChildCents: d(2_500) },
    { upToAgiCents: d(80_000), perChildCents: d(2_000) },
    { upToAgiCents: d(100_000), perChildCents: d(1_500) },
    { upToAgiCents: d(120_000), perChildCents: d(1_000) },
    { upToAgiCents: d(140_000), perChildCents: d(500) },
    { upToAgiCents: null, perChildCents: 0 },
  ],
  hoh: [
    { upToAgiCents: d(30_000), perChildCents: d(3_000) },
    { upToAgiCents: d(45_000), perChildCents: d(2_500) },
    { upToAgiCents: d(60_000), perChildCents: d(2_000) },
    { upToAgiCents: d(75_000), perChildCents: d(1_500) },
    { upToAgiCents: d(90_000), perChildCents: d(1_000) },
    { upToAgiCents: d(105_000), perChildCents: d(500) },
    { upToAgiCents: null, perChildCents: 0 },
  ],
  single: [
    { upToAgiCents: d(20_000), perChildCents: d(3_000) },
    { upToAgiCents: d(30_000), perChildCents: d(2_500) },
    { upToAgiCents: d(40_000), perChildCents: d(2_000) },
    { upToAgiCents: d(50_000), perChildCents: d(1_500) },
    { upToAgiCents: d(60_000), perChildCents: d(1_000) },
    { upToAgiCents: d(70_000), perChildCents: d(500) },
    { upToAgiCents: null, perChildCents: 0 },
  ],
  mfs: [
    { upToAgiCents: d(20_000), perChildCents: d(3_000) },
    { upToAgiCents: d(30_000), perChildCents: d(2_500) },
    { upToAgiCents: d(40_000), perChildCents: d(2_000) },
    { upToAgiCents: d(50_000), perChildCents: d(1_500) },
    { upToAgiCents: d(60_000), perChildCents: d(1_000) },
    { upToAgiCents: d(70_000), perChildCents: d(500) },
    { upToAgiCents: null, perChildCents: 0 },
  ],
};

const NC_FLAT_RATES: Record<TaxYear, number> = { 2022: 0.0499, 2023: 0.0475, 2024: 0.045, 2025: 0.0425, 2026: 0.0399 };

export const NC_PARAMS: Record<TaxYear, NcYearParams> = mapTaxYears((y) => ({
  flatRate: NC_FLAT_RATES[y],
  standardDeductionCents: { ...NC_STANDARD_DEDUCTION_CENTS },
  childDeductionBrackets: NC_CHILD_DEDUCTION_BRACKETS,
}));

export function ncChildDeductionPerChildCents(taxYear: TaxYear, filingStatus: FilingStatus, agiCents: number): number {
  for (const bracket of NC_PARAMS[taxYear].childDeductionBrackets[filingStatus]) {
    if (bracket.upToAgiCents === null || agiCents <= bracket.upToAgiCents) {
      return bracket.perChildCents;
    }
  }
  return 0;
}

export function ncQualifyingChildCountFor(input: TaxReturnInput): number {
  if (input.ncQualifyingChildCount !== undefined) return input.ncQualifyingChildCount;
  const dependents = input.federalDependentCredits?.dependents ?? [];
  return dependents.filter((dependent) => {
    const birthYear = dependent.eicDetails?.birthYear;
    const age = dependent.age ?? (birthYear === undefined ? undefined : input.taxYear - birthYear);
    const under17 =
      age !== undefined ? age >= 0 && age < 17 && dependent.qualifyingChildUnder17 !== false : dependent.qualifyingChildUnder17 === true;
    return under17 && dependent.meetsCitizenshipRequirement !== false && dependent.tin !== "none";
  }).length;
}

export function ncWithheldCents(input: TaxReturnInput, { line }: LineMath): number {
  const ncWithheldFor = (owner: "primary" | "spouse"): number =>
    line(sumSafeCents(w2StateAmounts(input, "NC", owner).concat(form1099StateWithholdingCents(input, "NC", owner))));
  return sumSafeCents([ncWithheldFor("primary"), ncWithheldFor("spouse")]);
}

export function calculateNcD400(input: TaxReturnInput, n: StateFederalContext, math: LineMath): NcD400Result {
  const { line, applyRate } = math;
  const params = NC_PARAMS[input.taxYear];
  const muni = stateMuniInterestSummary(input, "NC", math);
  const ncAdditionsCents = line(sumSafeCents([input.ncScheduleSAdditionsCents, muni.outOfStateMuniInterestCents]));
  const usTreasuryDeductionCents = line(sumSafeCents([n.usTreasuryInterestCents, n.usTreasuryDividendCents]));
  const ssDeductionCents = line(n.socialSecurityTaxableCents ?? 0);
  const ptetExclusionCents = ptetExclusionForStateCents(input, "NC", math);
  const ncItemizedCents = input.scheduleA
    ? line(
        stateItemizedDeductionCents(input, n.agiCents, {
          federal: n,
          math,
          includePersonalPropertyTaxes: false,
          mortgageAndPropertyCapCents: NC_MORTGAGE_PROPERTY_CAP_CENTS[input.filingStatus],
          includeInvestmentInterest: false,
          includeOtherTaxes: false,
          includeGamblingLosses: false,
          includeOtherItemized: false,
        }),
      )
    : 0;
  const { standardDeductionCents: ncStandardDeductionCents, deductionCents: ncDeductionCents } = resolveStateDeduction(
    input,
    params.standardDeductionCents[input.filingStatus],
    ncItemizedCents,
  );
  const childDeductionCount = ncQualifyingChildCountFor(input);
  const childDeductionPerChildCents =
    childDeductionCount > 0 ? ncChildDeductionPerChildCents(input.taxYear, input.filingStatus, n.agiCents) : 0;
  const ncChildDeductionCents = line(childDeductionPerChildCents * childDeductionCount);
  const ncTotalDeductionsCents = sumSafeCents([
    usTreasuryDeductionCents,
    ssDeductionCents,
    ptetExclusionCents,
    ncChildDeductionCents,
    ncDeductionCents,
  ]);
  const ncTaxableIncomeCents = Math.max(
    0,
    sumSafeCents([
      n.agiCents,
      ncAdditionsCents,
      -usTreasuryDeductionCents,
      -ssDeductionCents,
      -ptetExclusionCents,
      -ncChildDeductionCents,
      -ncDeductionCents,
    ]),
  );
  const ncTaxCents = applyRate(ncTaxableIncomeCents, params.flatRate);
  const ncUseTaxCents = line(input.ncUseTaxCents);
  const withheldCents = ncWithheldCents(input, math);
  const ncEstimatedPaymentsCents = stateEstimatedPaymentsForState(input, "NC", math);
  const ncTotalPaymentsCents = sumSafeCents([withheldCents, ncEstimatedPaymentsCents]);
  const preElectionBalanceCents = sumSafeCents([ncTotalPaymentsCents, -ncTaxCents, -ncUseTaxCents]);
  const overpaymentCents = Math.max(0, preElectionBalanceCents);
  const ncApplyToEstimatedTaxCents = Math.min(overpaymentCents, line(input.ncApplyToEstimatedTaxCents));
  const remainingOverpaymentCents = sumSafeCents([overpaymentCents, -ncApplyToEstimatedTaxCents]);
  const ncVoluntaryContributionsCents = Math.min(remainingOverpaymentCents, line(input.ncVoluntaryContributionsCents));
  const refundOrOwedCents =
    preElectionBalanceCents >= 0
      ? sumSafeCents([overpaymentCents, -ncApplyToEstimatedTaxCents, -ncVoluntaryContributionsCents])
      : preElectionBalanceCents;
  return {
    federalAgiCents: n.agiCents,
    ncAdditionsCents,
    usTreasuryDeductionCents,
    ncChildDeductionPerChildCents: childDeductionPerChildCents,
    ncChildDeductionCents,
    ncStandardDeductionCents,
    ncTotalDeductionsCents,
    ncTaxableIncomeCents,
    ncTaxRate: params.flatRate,
    ncTaxCents,
    ncUseTaxCents,
    ncWithheldCents: withheldCents,
    ncEstimatedPaymentsCents,
    ncTotalPaymentsCents,
    ncApplyToEstimatedTaxCents,
    ncVoluntaryContributionsCents,
    refundOrOwedCents,
  };
}

export const NC_FORM_NAME = "NC D-400";

export function ncStateResult(input: TaxReturnInput, nc: NcD400Result, ssDeductionCents = 0, ptetExclusionCents = 0): StateReturnResult {
  const statusLabel = FILING_STATUS_LABELS[input.filingStatus];
  const preElectionBalanceCents = sumSafeCents([nc.ncTotalPaymentsCents, -nc.ncTaxCents, -nc.ncUseTaxCents]);
  const refund = preElectionBalanceCents >= 0;
  const totalAllocationsCents = sumSafeCents([nc.ncApplyToEstimatedTaxCents, nc.ncVoluntaryContributionsCents]);
  const hasOverpaymentAllocations = refund && totalAllocationsCents > 0;
  const paymentsAdjustmentCents = sumSafeCents([-nc.ncUseTaxCents, -nc.ncApplyToEstimatedTaxCents, -nc.ncVoluntaryContributionsCents]);
  const ncDeductionCents = sumSafeCents([
    nc.ncTotalDeductionsCents,
    -nc.usTreasuryDeductionCents,
    -ssDeductionCents,
    -ptetExclusionCents,
    -nc.ncChildDeductionCents,
  ]);
  const usedItemized = isMfsMandatoryItemized(input) || ncDeductionCents > nc.ncStandardDeductionCents;
  const ncMortgageCents = resolveStateScheduleAComponents(input, nc.federalAgiCents)?.mortgageInterestCents ?? 0;
  const mfsMortgageAndPropertyCents = sumSafeCents([Math.max(0, ncMortgageCents), Math.max(0, input.scheduleA?.realEstateTaxesCents ?? 0)]);
  const warnings: EngineWarning[] = [
    ...crossStateW2Warnings(input),
    ...muniInterestWarnings(input, "NC"),
    ...(input.filingStatus === "mfs" && mfsMortgageAndPropertyCents > NC_MORTGAGE_PROPERTY_CAP_CENTS.mfs
      ? [
          {
            code: "NC_MFS_MORTGAGE_PROPERTY_CAP_REVIEW" as const,
            message:
              "North Carolina limits the combined mortgage interest and real estate property tax deduction to $20,000 for spouses filing separately (modeled as $10,000 per spouse); verify the combined allocation with your spouse on Form D-400 Schedule A.",
          },
        ]
      : []),
  ];
  return {
    code: "NC",
    name: stateName("NC"),
    status: "calculated",
    formName: NC_FORM_NAME,
    taxableIncomeCents: nc.ncTaxableIncomeCents,
    totalTaxCents: nc.ncTaxCents,
    withholdingCents: nc.ncWithheldCents,
    estimatedPaymentsCents: nc.ncEstimatedPaymentsCents,
    ...(paymentsAdjustmentCents !== 0 ? { paymentsAdjustmentCents } : {}),
    refundCents: refund ? nc.refundOrOwedCents : 0,
    amountOwedCents: refund ? 0 : -preElectionBalanceCents,
    lines: [
      { line: "6", label: "Federal AGI", amountCents: nc.federalAgiCents },
      ...(nc.ncAdditionsCents > 0
        ? [
            { line: "7", label: "Additions to federal AGI (Schedule S Part A)", amountCents: nc.ncAdditionsCents },
            { line: "8", label: "Add lines 6 and 7", amountCents: sumSafeCents([nc.federalAgiCents, nc.ncAdditionsCents]) },
          ]
        : []),
      { line: "9", label: "US Treasury interest/dividends deduction", amountCents: nc.usTreasuryDeductionCents },
      ...(ssDeductionCents > 0
        ? [{ line: "9s", label: "NC Social Security deduction (Sch S Line 19)", amountCents: ssDeductionCents }]
        : []),
      ...(ptetExclusionCents > 0
        ? [{ line: "PTET-EXCL", label: "North Carolina PTET pass-through income exclusion (Sch S)", amountCents: ptetExclusionCents }]
        : []),
      { line: "10b", label: "NC child deduction", amountCents: nc.ncChildDeductionCents },
      {
        line: "11",
        label: usedItemized ? "NC itemized deductions" : `NC standard deduction (${statusLabel})`,
        amountCents: ncDeductionCents,
      },
      { line: "12a", label: "Add lines 9, 10b, and 11", amountCents: nc.ncTotalDeductionsCents },
      { line: "14", label: "NC taxable income", amountCents: nc.ncTaxableIncomeCents },
      { line: "15", label: `NC income tax (${(nc.ncTaxRate * 100).toFixed(2)}%)`, amountCents: nc.ncTaxCents },
      ...(nc.ncUseTaxCents > 0 ? [{ line: "18", label: "NC consumer use tax", amountCents: nc.ncUseTaxCents }] : []),
      { line: "20", label: "NC withholding & estimated payments", amountCents: nc.ncTotalPaymentsCents },
      {
        line: refund ? "28" : "27",
        label: refund ? "NC overpayment before optional fund contributions" : "NC amount owed",
        amountCents: Math.abs(preElectionBalanceCents),
      },
      ...(hasOverpaymentAllocations
        ? [
            { line: "29", label: "Amount of line 28 applied to estimated tax", amountCents: nc.ncApplyToEstimatedTaxCents },
            { line: "30", label: "NC Nongame and Endangered Wildlife Fund contribution", amountCents: nc.ncVoluntaryContributionsCents },
            { line: "31", label: "NC Education Endowment Fund contribution", amountCents: 0 },
            { line: "32", label: "NC Breast and Cervical Cancer Control Program contribution", amountCents: 0 },
            { line: "33", label: "Add lines 29 through 32", amountCents: totalAllocationsCents },
            { line: "34", label: "NC refund", amountCents: nc.refundOrOwedCents },
          ]
        : []),
    ],
    warnings,
  };
}

export const NC_STATE_MODULE: StateModule<"NC"> = {
  code: "NC",
  calculate: (input, federal, math) => {
    const nc = calculateNcD400(input, federal, math);
    const ssDeductionCents = math.line(federal.socialSecurityTaxableCents ?? 0);
    const ptetExclusionCents = ptetExclusionForStateCents(input, "NC", math);
    const state = ncStateResult(input, nc, ssDeductionCents, ptetExclusionCents);
    const worldwideIncomeCents = sumSafeCents([
      federal.agiCents,
      nc.ncAdditionsCents,
      -nc.usTreasuryDeductionCents,
      -ssDeductionCents,
      -ptetExclusionCents,
    ]);
    const statusLabel = FILING_STATUS_LABELS[input.filingStatus];
    const ncDeductionCents = sumSafeCents([
      nc.ncTotalDeductionsCents,
      -nc.usTreasuryDeductionCents,
      -ssDeductionCents,
      -ptetExclusionCents,
      -nc.ncChildDeductionCents,
    ]);
    const usedItemized = isMfsMandatoryItemized(input) || ncDeductionCents > nc.ncStandardDeductionCents;
    return {
      state,
      nc,
      ostcIncomeBaseCents: Math.max(0, worldwideIncomeCents),
      apportionment: {
        worldwideIncomeCents: () => worldwideIncomeCents,
        ratioScale: 10_000n,
        allowsAboveOne: true,
        calculate(entry, ratio) {
          const taxableIncomeCents = math.applyRationalRate(nc.ncTaxableIncomeCents, ratio.num, ratio.den);
          const totalTaxCents = math.applyRate(taxableIncomeCents, nc.ncTaxRate);
          const ratioLabel = (Number(ratio.num) / Number(ratio.den)).toFixed(4);
          const residencyLabel = entry.residency === "part_year" ? "Part-Year" : "Nonresident";
          return {
            formName: `${NC_FORM_NAME} (${residencyLabel} / Schedule PN)`,
            taxableIncomeCents,
            totalTaxCents,
            paymentLines: { withholding: "20", estimated: "20", refund: "28", owed: "27" },
            lines: [
              { line: "6", label: "Federal AGI", amountCents: nc.federalAgiCents },
              ...(nc.ncAdditionsCents > 0
                ? [{ line: "7", label: "Additions to federal AGI (Schedule S Part A)", amountCents: nc.ncAdditionsCents }]
                : []),
              { line: "9", label: "US Treasury interest/dividends deduction", amountCents: nc.usTreasuryDeductionCents },
              ...(ssDeductionCents > 0
                ? [{ line: "9s", label: "NC Social Security deduction (Sch S Line 19)", amountCents: ssDeductionCents }]
                : []),
              { line: "10b", label: "NC child deduction", amountCents: nc.ncChildDeductionCents },
              {
                line: "11",
                label: usedItemized ? "NC itemized deductions" : `NC standard deduction (${statusLabel})`,
                amountCents: ncDeductionCents,
              },
              { line: "12a", label: "Add lines 9, 10b, and 11", amountCents: nc.ncTotalDeductionsCents },
              { line: "12b", label: "Full-year NC taxable income before Schedule PN", amountCents: nc.ncTaxableIncomeCents },
              { line: "14", label: `Prorated NC taxable income (Schedule PN ${ratioLabel})`, amountCents: taxableIncomeCents },
              {
                line: "15",
                label: `Prorated NC income tax (${(nc.ncTaxRate * 100).toFixed(2)}% × ${ratioLabel})`,
                amountCents: totalTaxCents,
              },
            ],
          };
        },
      },
    };
  },
};

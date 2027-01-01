import type { EngineWarning } from "../../core/engine-warning.js";
import { d, FILING_STATUS_LABELS } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { roundRationalToWholeDollarsCents, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  federalTreasuryIncomeCents,
  isJointSpouseReturn,
  MILLIONTHS,
  type ProgressiveBracket,
  seniorCount,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { orRetirementIncomeCreditWarnings } from "../credit-advisory-warnings.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ownStateRefundCents, stateRefundSubtraction } from "../own-state-refund.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule, StateModuleOutput } from "../types.js";
import { orRegularExemptions } from "./or-exemptions.js";
import { orFederalTaxSubtractionBaseCents, orFederalTaxSubtractionCents } from "./or-federal-subtraction.js";
import {
  calculateOrLocalTax,
  orApportionedLocalState,
  orLocalLineTuples,
  orLocalNotIncludedWarnings,
  orLocalSeparateWarnings,
} from "./or-local.js";
import {
  OR_EXEMPTION_LIMIT_CENTS,
  OR_KIDS_CREDIT_PARAMS,
  OR_MFS_DISALLOWED,
  OR_PARAMS,
  OR_SENIOR_STD_DED_CENTS,
  orDependentAge,
  orItemizedDeductionCents,
  orKidsCreditCents,
} from "./or-params.js";
import { orWfhdcCreditCents, orWfhdcWarnings } from "./or-wfhdc.js";

export { calculateOrLocalTax, type OrLocalTaxResult, orLocalThresholdsCents } from "./or-local.js";
export { OR_PARAMS, orFederalTaxSubtractionCents, orKidsCreditCents };

export const OR_FORM_NAME = "Form OR-40";

function orTableMidpointCents(taxableIncomeCents: number): number {
  if (taxableIncomeCents < d(20)) return 0;
  if (taxableIncomeCents < d(50)) return d(35);
  if (taxableIncomeCents < d(100)) return d(75);
  if (taxableIncomeCents >= d(50_000)) return sumSafeCents([taxableIncomeCents]);
  const bandStartCents = Math.floor(taxableIncomeCents / d(100)) * d(100);
  return sumSafeCents([bandStartCents, d(50)]);
}

export function orTaxCents(taxableIncomeCents: number, brackets: readonly ProgressiveBracket[]): number {
  const incomeCents = orTableMidpointCents(Math.max(0, taxableIncomeCents));
  if (incomeCents <= 0) return 0;
  let lowerCents = 0;
  let taxCents = 0;
  for (const { upToCents, rateMillionths } of brackets) {
    const upperCents = Math.min(incomeCents, upToCents);
    const sliceCents = upperCents - lowerCents;
    if (sliceCents > 0) {
      taxCents = sumSafeCents([
        taxCents,
        roundRationalToWholeDollarsCents(BigInt(sliceCents) * BigInt(rateMillionths), BigInt(MILLIONTHS)),
      ]);
    }
    if (upperCents === incomeCents) break;
    lowerCents = upperCents;
  }
  return taxCents;
}

function computeOrModule(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): StateModuleOutput {
  const { line } = math;
  const params = OR_PARAMS[input.taxYear];
  const treasuryCents = federalTreasuryIncomeCents(federal, math);
  const ssSubtractionCents = federal.socialSecurityTaxableCents ?? 0;
  const obbbSubtractionCents =
    input.taxYear >= 2025
      ? line(
          sumSafeCents([
            federal.tipDeductionCents ?? 0,
            federal.overtimeDeductionCents ?? 0,
            input.taxYear === 2025 ? (federal.autoLoanInterestDeductionCents ?? 0) : 0,
          ]),
        )
      : 0;
  const ptetAddbackCents = ptetAddbackForStateCents(input, "OR", math);
  const qsbsAddbackCents = input.taxYear >= 2026 ? line(federal.qsbsExcludedGainCents ?? 0) : 0;
  const muni = stateMuniInterestSummary(input, "OR", math);
  const refund = stateRefundSubtraction(ownStateRefundCents(input, federal, "OR", math));
  const orAdditionsCents = sumSafeCents([ptetAddbackCents, qsbsAddbackCents, muni.outOfStateMuniInterestCents]);
  const orSubtractionsCents = sumSafeCents([treasuryCents, refund.cents, ssSubtractionCents, obbbSubtractionCents]);
  const orNonSsSubtractionsCents = Math.max(0, sumSafeCents([orSubtractionsCents, -ssSubtractionCents]));
  const orTotalIncomeCents = taxableAfter(sumSafeCents([federal.agiCents, orAdditionsCents]), orSubtractionsCents);
  const maximumFederalTaxSubtractionCents = orFederalTaxSubtractionCents(federal.agiCents, input.taxYear, input.filingStatus);
  const federalTaxSubtractionCents = Math.min(line(orFederalTaxSubtractionBaseCents(federal)), maximumFederalTaxSubtractionCents);
  const blindCount = (input.primaryBlind === true ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind === true ? 1 : 0);
  const seniorStdDedCents = (seniorCount(input) + blindCount) * OR_SENIOR_STD_DED_CENTS[input.filingStatus];
  const spouseItemizesStdDedZero = input.filingStatus === "mfs" && input.spouseItemizes === true;
  const standardDeductionTotalCents = spouseItemizesStdDedZero
    ? 0
    : sumSafeCents([params.standardDeductionCents[input.filingStatus], seniorStdDedCents]);
  const itemizedDeductionCents = orItemizedDeductionCents(input, federal, math);
  const usingItemized = itemizedDeductionCents > standardDeductionTotalCents;
  const standardDeductionCents = usingItemized ? itemizedDeductionCents : standardDeductionTotalCents;
  const taxableIncomeCents = Math.max(
    0,
    sumSafeCents([federal.agiCents, orAdditionsCents, -orSubtractionsCents, -federalTaxSubtractionCents, -standardDeductionCents]),
  );
  const orIncomeAfterSubtractionsCents = sumSafeCents([
    federal.agiCents,
    orAdditionsCents,
    -orSubtractionsCents,
    -federalTaxSubtractionCents,
  ]);
  const kidsQualifyingIncomeCents = sumSafeCents([orIncomeAfterSubtractionsCents, obbbSubtractionCents]);
  const brackets = params.brackets[input.filingStatus];
  const taxCents = line(orTaxCents(taxableIncomeCents, brackets));
  const exemptions = orRegularExemptions(input).total;
  const exemptionCreditLimitCents = OR_EXEMPTION_LIMIT_CENTS[input.filingStatus];
  const exemptionCreditCents = federal.agiCents > exemptionCreditLimitCents ? 0 : exemptions * params.exemptionCreditCents;
  const taxAfterExemptionCents = Math.max(0, sumSafeCents([taxCents, -exemptionCreditCents]));
  const deps = input.federalDependentCredits?.dependents ?? [];
  const hasYoungDependent = deps.some((dep) => {
    const age = orDependentAge(dep, input.taxYear);
    return age !== undefined && age >= 0 && age < 3;
  });
  const childrenUnder6Count = deps.filter((dep) => {
    const age = orDependentAge(dep, input.taxYear);
    return age !== undefined && age >= 0 && age < 6;
  }).length;
  const eitcPercent = input.taxYear >= 2026 ? (hasYoungDependent ? 17n : 14n) : hasYoungDependent ? 12n : 9n;
  const orEitcCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, eitcPercent, 100n);
  const kidsCreditCents = orKidsCreditCents(kidsQualifyingIncomeCents, input.taxYear, input.filingStatus, childrenUnder6Count, math);
  const wfhdcCreditCents = orWfhdcCreditCents(input, federal, math.applyRationalRate);
  const taxAfterCreditsCents = Math.max(0, sumSafeCents([taxAfterExemptionCents, -orEitcCents, -kidsCreditCents, -wfhdcCreditCents]));
  const kickerCents =
    input.taxYear === 2025 ? roundRationalToWholeDollarsCents(BigInt(input.or2024TaxLiabilityCents ?? 0) * 9863n, 100000n) : 0;
  const orLocal = calculateOrLocalTax(input, taxableIncomeCents, math);
  const warnings: EngineWarning[] = [
    ...orLocalNotIncludedWarnings(input, orLocal, taxableIncomeCents),
    ...muni.muniInterestWarnings,
    ...orLocalSeparateWarnings(orLocal),
    ...orLocal.warnings,
    ...orWfhdcWarnings(input, federal, wfhdcCreditCents),
    ...orRetirementIncomeCreditWarnings(input, federal, taxAfterExemptionCents),
    ...provisional2026WarningsIf(input.taxYear, true, "OR_TAX_TABLES_2026_ESTIMATE"),
    ...provisional2026WarningsIf(
      input.taxYear,
      !OR_MFS_DISALLOWED[input.filingStatus] &&
        childrenUnder6Count > 0 &&
        kidsQualifyingIncomeCents <= sumSafeCents([OR_KIDS_CREDIT_PARAMS[2026].phaseoutEndCents, d(2_000)]),
      "OR_KIDS_CREDIT_2026_ESTIMATE",
    ),
  ];
  const orLine8AdditionsCents = sumSafeCents([muni.outOfStateMuniInterestCents, qsbsAddbackCents]);
  const orLine8Label =
    muni.outOfStateMuniInterestCents > 0 && qsbsAddbackCents > 0
      ? "Oregon additions (out-of-state municipal bond interest and IRC 1202 QSBS excluded gain)"
      : muni.outOfStateMuniInterestCents > 0
        ? "Out-of-state municipal bond interest addition"
        : "IRC 1202 QSBS excluded gain addition";
  const resident = buildCalculatedStateResult(input, math, {
    code: "OR",
    formName: OR_FORM_NAME,
    taxableIncomeCents,
    totalTaxCents: taxAfterExemptionCents,
    ...(orLocal.specified ? { localTaxCents: orLocal.totalCents } : {}),
    refundableCreditsCents: sumSafeCents([orEitcCents, kidsCreditCents, wfhdcCreditCents, kickerCents]),
    lines: [
      { line: "7", label: "Federal AGI", amountCents: federal.agiCents },
      ...(orLine8AdditionsCents > 0 ? [{ line: "8", label: orLine8Label, amountCents: orLine8AdditionsCents }] : []),
      ...(ptetAddbackCents > 0 ? [{ line: "PTET-ADD", label: "Oregon PTET add-back", amountCents: ptetAddbackCents }] : []),
      { line: "10", label: "Federal tax liability subtraction", amountCents: federalTaxSubtractionCents },
      ...stateLines(refund.rows),
      { line: "13 (315)", label: "U.S. Treasury interest subtraction", amountCents: treasuryCents },
      ...(obbbSubtractionCents > 0
        ? [
            {
              line: "13",
              label: "Schedule OR-ASC OBBB subtractions (tips, overtime, vehicle loan interest)",
              amountCents: obbbSubtractionCents,
            },
          ]
        : []),
      ...(usingItemized
        ? [{ line: "16", label: "Oregon itemized deductions (Schedule OR-A)", amountCents: standardDeductionCents }]
        : [
            {
              line: "17",
              label: `Oregon standard deduction (${FILING_STATUS_LABELS[input.filingStatus]})`,
              amountCents: standardDeductionCents,
            },
          ]),
      { line: "19", label: "Oregon taxable income", amountCents: taxableIncomeCents },
      { line: "20", label: "Oregon income tax", amountCents: taxCents },
      { line: "25", label: "Oregon exemption credit", amountCents: exemptionCreditCents },
      ...(kickerCents > 0 ? [{ line: "32", label: "Oregon surplus credit (kicker)", amountCents: kickerCents }] : []),
      ...(orEitcCents > 0 ? [{ line: "34", label: `Oregon earned income credit (${eitcPercent}%)`, amountCents: orEitcCents }] : []),
      ...(kidsCreditCents > 0 ? [{ line: "35", label: "Oregon Kids Credit", amountCents: kidsCreditCents }] : []),
      ...(wfhdcCreditCents > 0
        ? [{ line: "36", label: "Oregon working family household and dependent care credit", amountCents: wfhdcCreditCents }]
        : []),
      { line: "29", label: "Oregon tax after standard credits", amountCents: taxAfterCreditsCents },
      ...orLocalLineTuples(input, orLocal, false).map(([line, label, amountCents]) => ({ line, label, amountCents })),
    ],
    stateNamedPaymentLines: { withholding: "Payments", refund: "Refund", owed: "Balance due" },
    warnings,
  });
  const federalTaxSubtractionRow: [string, string, number] = ["FED-SUB", "Federal tax liability subtraction", federalTaxSubtractionCents];
  return {
    ...resident,
    apportionment: {
      worldwideIncomeCents: () => orTotalIncomeCents,
      ratioScale: 1_000n,
      calculate(entry, ratio) {
        const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
        const pctLabel = (Number(ratio.num) / 10).toFixed(1);
        const proratedExemptionCreditCents = prorate(exemptionCreditCents);
        const proratedEitcCents = prorate(orEitcCents);
        const proratedKidsCreditCents = prorate(kidsCreditCents);
        const proratedWfhdcCreditCents = prorate(wfhdcCreditCents);
        const refundableCreditsCents = sumSafeCents([proratedEitcCents, proratedKidsCreditCents, proratedWfhdcCreditCents, kickerCents]);
        const refundableLines: Array<[string, string, number]> = [];
        if (kickerCents > 0)
          refundableLines.push([entry.residency === "part_year" ? "56" : "57", "Oregon surplus credit (kicker)", kickerCents]);
        if (proratedEitcCents > 0) refundableLines.push(["EITC", "Prorated Oregon earned income credit", proratedEitcCents]);
        if (proratedKidsCreditCents > 0) refundableLines.push(["KIDS", "Prorated Oregon Kids Credit", proratedKidsCreditCents]);
        if (proratedWfhdcCreditCents > 0) {
          refundableLines.push(["WFHDC", "Prorated Oregon working family household credit", proratedWfhdcCreditCents]);
        }
        if (entry.residency === "part_year") {
          const orTaxableCents = prorate(taxableIncomeCents);
          const apportionedTaxCents = prorate(taxCents);
          const netTaxCents = Math.max(0, sumSafeCents([apportionedTaxCents, -proratedExemptionCreditCents]));
          const local = orApportionedLocalState(input, orTaxableCents, netTaxCents, math);
          return {
            formName: "Form OR-40-P",
            taxableIncomeCents: orTaxableCents,
            totalTaxCents: netTaxCents,
            refundableCreditsCents,
            ...local.fields,
            paymentLines: { withholding: "58", estimated: "59", refund: "71", owed: "70" },
            lines: stateLines([
              ["30F", "Federal column additions", orAdditionsCents],
              ["33F", "Federal column subtractions", orNonSsSubtractionsCents],
              ["34F", "Federal column income after subtractions", orTotalIncomeCents],
              federalTaxSubtractionRow,
              ["43", "Total taxable income", taxableIncomeCents],
              ["44", "Tax on total taxable income", taxCents],
              ["45", `Oregon income tax (${pctLabel}%)`, apportionedTaxCents],
              ["51", "Prorated Oregon exemption credit", proratedExemptionCreditCents],
              ["55", "Oregon tax after exemption credit", netTaxCents],
              ...local.lines,
              ...refundableLines,
            ]),
          };
        }
        const orSourceIncomeCents =
          entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
            ? Math.max(0, math.line(entry.stateSourceIncomeCents))
            : prorate(orTotalIncomeCents);
        const totalDeductionsCents = sumSafeCents([federalTaxSubtractionCents, standardDeductionCents]);
        const proratedDeductionsCents = prorate(totalDeductionsCents);
        const orTaxableCents = taxableAfter(orSourceIncomeCents, proratedDeductionsCents);
        const orBracketTaxCents = line(orTaxCents(orTaxableCents, brackets));
        const netTaxCents = Math.max(0, sumSafeCents([orBracketTaxCents, -proratedExemptionCreditCents]));
        const local = orApportionedLocalState(input, orTaxableCents, netTaxCents, math);
        return {
          formName: "Form OR-40-N",
          taxableIncomeCents: orTaxableCents,
          totalTaxCents: netTaxCents,
          refundableCreditsCents,
          ...local.fields,
          paymentLines: { withholding: "59", estimated: "60", refund: "72", owed: "71" },
          lines: stateLines([
            ["30F", "Federal column additions", orAdditionsCents],
            ["33F", "Federal column subtractions", orNonSsSubtractionsCents],
            ["34F", "Federal column income after subtractions", orTotalIncomeCents],
            ["34S", "Oregon column income after subtractions", orSourceIncomeCents],
            federalTaxSubtractionRow,
            ["42", `Prorated deductions and federal tax subtraction (${pctLabel}%)`, proratedDeductionsCents],
            ["45", "Oregon taxable income", orTaxableCents],
            ["46", "Oregon income tax", orBracketTaxCents],
            ["52", "Prorated Oregon exemption credit", proratedExemptionCreditCents],
            ["56", "Oregon tax after exemption credit", netTaxCents],
            ...local.lines,
            ...refundableLines,
          ]),
        };
      },
    },
  };
}

export const OR_STATE_MODULE: StateModule<"OR"> = {
  code: "OR",
  calculate: (input, federal, math) => computeOrModule(input, federal, math),
};

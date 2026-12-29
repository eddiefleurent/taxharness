import type { EngineWarning } from "../../core/engine-warning.js";
import { d, form1099MiscOtherIncomeCents, isPrimaryAtLeastAge, isSpouseAtLeastAge, miscOwner } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  exemptionCount,
  federalObligationCents,
  filerCount,
  isQss,
  seniorCount,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { otherStatesRefundCents, stateRefundSubtraction } from "../own-state-refund.js";
import { ptetExclusionForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import {
  ga529DeductionCents,
  gaAdditionalStandardDeductionCents,
  gaDeductionCents,
  gaExemptionCents,
  gaItemizedDeductionDetail,
  gaLine20Credit,
  gaLowIncomeCreditPerExemptionCents,
  gaTipsOvertimeExclusionCents,
  gaYoungChildCreditCents,
} from "./ga-deductions.js";
import { gaItemizerCreditEligibility } from "./ga-itemizer-credit.js";
import { gaItemizes } from "./ga-itemizing.js";
import { computeGaTaxCents, gaTaxOnOtherStateIncomeCents } from "./ga-tax.js";

const GA_OSTC_REBUILT_LINES = new Set(["22", "23", "24", "26", "28", "29", "30", "45", "46", "est"]);

function gaSpouseIncomeCents(
  input: TaxReturnInput,
  owner: "primary" | "spouse",
  seProfitCents: number,
  taxableIraCents: number,
  netRentsCents: number,
  nonIraPensionCents: number,
): { earnedCents: number; retirementAndMiscCents: number } {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const misc = input.form1099Miscs
    .filter((m) => miscOwner(m, input) === owner)
    .map((m) => sumSafeCents([m.subjectToSeTax ? 0 : m.box2RoyaltiesCents, form1099MiscOtherIncomeCents(m)]));
  return {
    earnedCents: Math.max(0, sumSafeCents([...w2, seProfitCents])),
    retirementAndMiscCents: sumSafeCents([taxableIraCents, netRentsCents, nonIraPensionCents, ...misc]),
  };
}

function gaPersonRetirementCapCents(age: number | undefined, atLeast65: boolean): number {
  if (atLeast65) return d(65_000);
  if (age !== undefined && age >= 62) return d(35_000);
  return 0;
}

function gaInvestmentByOwnerCents(input: TaxReturnInput): {
  primaryCents: number;
  spouseCents: number;
  jointCents: number;
  unattributedCents: number;
} {
  let primaryCents = 0;
  let spouseCents = 0;
  let jointCents = 0;
  let unattributedCents = 0;
  const add = (owner: "primary" | "spouse" | "joint" | undefined, cents: number) => {
    if (owner === "primary") primaryCents = sumSafeCents([primaryCents, cents]);
    else if (owner === "spouse") spouseCents = sumSafeCents([spouseCents, cents]);
    else if (owner === "joint") jointCents = sumSafeCents([jointCents, cents]);
    else unattributedCents = sumSafeCents([unattributedCents, cents]);
  };
  for (const form of input.form1099Ints) add(form.owner, Math.max(0, form.box1InterestCents));
  for (const form of input.form1099Divs)
    add(form.owner, Math.max(0, sumSafeCents([form.box1aOrdinaryDividendsCents, -form.usTreasuryDividendCents])));
  return { primaryCents, spouseCents, jointCents, unattributedCents };
}

function gaRetirementExclusion(
  input: TaxReturnInput,
  federal: StateFederalContext,
  gaAgiCents: number,
  treasuryCents: number,
  math: LineMath,
): { exclusionCents: number; warnings: EngineWarning[] } {
  const isJoint = filerCount(input) === 2;
  const primaryCap = gaPersonRetirementCapCents(input.primaryAge, isPrimaryAtLeastAge(input, 65));
  const spouseCap = isJoint ? gaPersonRetirementCapCents(input.spouseAge, isSpouseAtLeastAge(input, 65)) : 0;
  const qualifyingCount = (primaryCap > 0 ? 1 : 0) + (spouseCap > 0 ? 1 : 0);
  if (qualifyingCount === 0) return { exclusionCents: 0, warnings: [] };
  const primaryIraCents = federal.primaryTaxableIraDistributionCents ?? 0;
  const spouseIraCents = federal.spouseTaxableIraDistributionCents ?? 0;
  const primaryRentsCents = federal.primaryNetMiscRentsCents ?? 0;
  const spouseRentsCents = federal.spouseNetMiscRentsCents ?? 0;
  const earnedLimit = d(input.taxYear >= 2024 ? 5_000 : 4_000);
  const otherUnearnedCents = sumSafeCents([
    federal.allowableCapitalGainLossCents ?? 0,
    sumSafeCents([federal.scheduleEOrdinaryIncomeCents ?? 0, -primaryRentsCents, -spouseRentsCents, -(federal.miscRoyaltiesCents ?? 0)]),
  ]);
  const primaryNonIraPensionCents = federal.primaryTaxableNonIraPensionCents ?? 0;
  const spouseNonIraPensionCents = federal.spouseTaxableNonIraPensionCents ?? 0;
  const primarySeProfitCents = federal.primarySeProfitCents ?? 0;
  const spouseSeProfitCents = federal.spouseSeProfitCents ?? 0;
  const jointUnearnedCents = sumSafeCents([
    federal.taxableInterestCents,
    federal.ordinaryDividendsCents,
    -treasuryCents,
    otherUnearnedCents,
  ]);
  const attributedInvestment = gaInvestmentByOwnerCents(input);
  const attributedInvestmentCents = sumSafeCents([
    attributedInvestment.primaryCents,
    attributedInvestment.spouseCents,
    attributedInvestment.jointCents,
  ]);
  const unattributedUnearnedCents = sumSafeCents([jointUnearnedCents, -attributedInvestmentCents]);
  const jointPrimaryShareCents = math.applyRationalRate(attributedInvestment.jointCents, 1n, 2n);
  const jointSpouseShareCents = sumSafeCents([attributedInvestment.jointCents, -jointPrimaryShareCents]);
  if (!isJoint) {
    const primaryIncome = gaSpouseIncomeCents(
      input,
      "primary",
      primarySeProfitCents,
      primaryIraCents,
      primaryRentsCents,
      primaryNonIraPensionCents,
    );
    const unearnedCents = Math.max(0, sumSafeCents([primaryIncome.retirementAndMiscCents, jointUnearnedCents]));
    const eligibleEarnedCents = Math.min(earnedLimit, primaryIncome.earnedCents);
    return { exclusionCents: Math.min(gaAgiCents, primaryCap, sumSafeCents([unearnedCents, eligibleEarnedCents])), warnings: [] };
  }
  if (primaryCap > 0 && spouseCap > 0) {
    const primaryIncome = gaSpouseIncomeCents(
      input,
      "primary",
      primarySeProfitCents,
      primaryIraCents,
      primaryRentsCents,
      primaryNonIraPensionCents,
    );
    const spouseIncome = gaSpouseIncomeCents(
      input,
      "spouse",
      spouseSeProfitCents,
      spouseIraCents,
      spouseRentsCents,
      spouseNonIraPensionCents,
    );
    const primaryUnattributedShareCents = math.applyRationalRate(unattributedUnearnedCents, 1n, 2n);
    const primaryJoint = sumSafeCents([attributedInvestment.primaryCents, jointPrimaryShareCents, primaryUnattributedShareCents]);
    const spouseJoint = sumSafeCents([
      attributedInvestment.spouseCents,
      jointSpouseShareCents,
      sumSafeCents([unattributedUnearnedCents, -primaryUnattributedShareCents]),
    ]);
    const primaryUnearned = Math.max(0, sumSafeCents([primaryIncome.retirementAndMiscCents, primaryJoint]));
    const spouseUnearned = Math.max(0, sumSafeCents([spouseIncome.retirementAndMiscCents, spouseJoint]));
    const primaryExcl = Math.min(primaryCap, sumSafeCents([primaryUnearned, Math.min(earnedLimit, primaryIncome.earnedCents)]));
    const spouseExcl = Math.min(spouseCap, sumSafeCents([spouseUnearned, Math.min(earnedLimit, spouseIncome.earnedCents)]));
    return { exclusionCents: Math.min(gaAgiCents, sumSafeCents([primaryExcl, spouseExcl])), warnings: [] };
  }
  const seniorOwner = primaryCap > 0 ? "primary" : "spouse";
  const qualifyingCapCents = primaryCap > 0 ? primaryCap : spouseCap;
  const seniorSe = seniorOwner === "primary" ? primarySeProfitCents : spouseSeProfitCents;
  const seniorIra = seniorOwner === "primary" ? primaryIraCents : spouseIraCents;
  const seniorRents = seniorOwner === "primary" ? primaryRentsCents : spouseRentsCents;
  const seniorNonIraPension = seniorOwner === "primary" ? primaryNonIraPensionCents : spouseNonIraPensionCents;
  const seniorIncome = gaSpouseIncomeCents(input, seniorOwner, seniorSe, seniorIra, seniorRents, seniorNonIraPension);
  const eligibleEarnedCents = Math.min(earnedLimit, seniorIncome.earnedCents);
  const seniorInvestmentCents =
    seniorOwner === "primary"
      ? sumSafeCents([attributedInvestment.primaryCents, jointPrimaryShareCents])
      : sumSafeCents([attributedInvestment.spouseCents, jointSpouseShareCents]);
  const exclusionCents = Math.min(
    gaAgiCents,
    qualifyingCapCents,
    sumSafeCents([Math.max(0, sumSafeCents([seniorIncome.retirementAndMiscCents, seniorInvestmentCents])), eligibleEarnedCents]),
  );
  const warnings: EngineWarning[] =
    sumSafeCents([attributedInvestment.unattributedCents, otherUnearnedCents]) > 0 && unattributedUnearnedCents > 0
      ? [
          {
            code: "GA_MIXED_AGE_RETIREMENT_EXCLUSION_REVIEW",
            message:
              "Only one spouse qualifies by age (62-64 or 65+); Georgia's retirement exclusion is limited to the qualifying spouse's own allocated wages and retirement income. Verify any unallocated joint investment or retirement income before filing.",
          },
        ]
      : [];
  return { exclusionCents, warnings };
}

export const GA_STATE_MODULE: StateModule<"GA"> = {
  code: "GA",
  formatFullYearOtherStateCreditLines(p) {
    const grossTaxCents = p.baseLines.find((row) => row.line === "16")?.amountCents ?? p.apportionedTaxBeforeCreditsCents;
    const netCents = Math.max(0, sumSafeCents([p.apportionedTaxBeforeCreditsCents, -p.creditCents]));
    const totalCreditsUsedCents = Math.max(0, sumSafeCents([grossTaxCents, -netCents]));
    const paymentRows = p.baseLines.filter((row) => row.line === "24" || row.line === "26" || row.line === "est");
    const totalPrepaymentsCents = sumSafeCents([p.totalPaymentsCents, p.state.paymentsAdjustmentCents ?? 0]);
    const balanceCents = sumSafeCents([totalPrepaymentsCents, -netCents]);
    const owed = balanceCents < 0;
    const absBalance = Math.abs(balanceCents);
    return [
      ...p.baseLines.filter((row) => !GA_OSTC_REBUILT_LINES.has(row.line)),
      { line: "18", label: `Other state(s) tax credit (${p.creditStatesLabel})`, amountCents: p.creditCents },
      { line: "22", label: "Total credits used", amountCents: totalCreditsUsedCents },
      { line: "23", label: "Georgia balance after credits", amountCents: netCents },
      ...paymentRows,
      { line: "28", label: "Total prepayment credits", amountCents: totalPrepaymentsCents },
      { line: owed ? "29" : "30", label: owed ? "Georgia balance due" : "Georgia overpayment", amountCents: absBalance },
      { line: owed ? "45" : "46", label: owed ? "Georgia amount owed" : "Georgia refund", amountCents: absBalance },
    ];
  },
  calculate: (input, federal, math) => {
    const treasuryCents = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const ssCents = federal.socialSecurityTaxableCents ?? 0;
    const ptetExclusionCents = ptetExclusionForStateCents(input, "GA", math);
    const muni = stateMuniInterestSummary(input, "GA", math);
    const refund = stateRefundSubtraction(otherStatesRefundCents(input, federal, "GA", math));
    const ga529Cents = ga529DeductionCents(input, math);
    const gaAgiCents = taxableAfter(
      sumSafeCents([federal.agiCents, muni.outOfStateMuniInterestCents]),
      sumSafeCents([treasuryCents, refund.cents, ssCents, ptetExclusionCents, ga529Cents]),
    );
    const usingItemized = gaItemizes(input, federal.usedItemizedDeduction === true, federal.scheduleA);
    const itemizedDetail = usingItemized ? gaItemizedDeductionDetail(input, federal, math) : undefined;
    const deductionCents = itemizedDetail
      ? itemizedDetail.gaItemizedCents
      : sumSafeCents([
          gaDeductionCents(input.taxYear, isQss(input) ? "hoh" : input.filingStatus),
          gaAdditionalStandardDeductionCents(input),
        ]);
    const exemptionCents = gaExemptionCents(input);
    const { exclusionCents: retirementExclusionCents, warnings } = gaRetirementExclusion(input, federal, gaAgiCents, treasuryCents, math);
    warnings.push(...muni.muniInterestWarnings);
    const tipsOvertimeExclusionCents = gaTipsOvertimeExclusionCents(input);
    const sch1AdditionsCents = math.line(muni.outOfStateMuniInterestCents);
    const sch1SubtractionsCents = math.line(
      sumSafeCents([
        retirementExclusionCents,
        ssCents,
        ga529Cents,
        treasuryCents,
        refund.cents,
        ptetExclusionCents,
        tipsOvertimeExclusionCents,
      ]),
    );
    const sch1NetAdjustmentCents = sumSafeCents([sch1AdditionsCents, -sch1SubtractionsCents]);
    const gaLine10Cents = sumSafeCents([math.line(federal.agiCents), sch1NetAdjustmentCents]);
    const line13Cents = taxableAfter(gaLine10Cents, math.line(deductionCents));
    const taxableIncomeCents = taxableAfter(line13Cents, math.line(exemptionCents));
    const totalDedExempCents = sumSafeCents([deductionCents, exemptionCents, retirementExclusionCents, tipsOvertimeExclusionCents]);
    const { totalTaxCents: grossTaxCents, rateLabel } = computeGaTaxCents(
      taxableIncomeCents,
      input.taxYear,
      input.filingStatus,
      input.roundingMode,
    );
    const cdccPct = input.taxYear >= 2025 ? 50n : 30n;
    const gaCdccCents = math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, cdccPct, 100n);
    const youngChildCreditCents = gaYoungChildCreditCents(input);
    const indCrCreditsCents = sumSafeCents([gaCdccCents, youngChildCreditCents]);
    const line20Label = gaLine20Credit(gaCdccCents, youngChildCreditCents).lineLabel;
    const gaEntry = input.partYearStates?.find((entry) => entry.state === "GA");
    const gaResidency = gaEntry?.residency ?? "full_year";
    const isFullYear = gaResidency === "full_year";
    const litcExemptions = sumSafeCents([exemptionCount(input), seniorCount(input)]);
    const lowIncomeCreditCents = isFullYear ? gaLowIncomeCreditPerExemptionCents(federal.agiCents) * litcExemptions : 0;
    if (input.filingStatus === "mfs" && lowIncomeCreditCents > 0) {
      warnings.push({
        code: "GA_MFS_LOW_INCOME_CREDIT_COMBINED_AGI",
        message:
          "Georgia's low-income credit (O.C.G.A. § 48-7A-3) for Married Filing Separately is limited to the credit that would have been allowed on a joint return, using both spouses' combined federal AGI and joint-return exemptions; verify eligibility before claiming.",
      });
    }
    const itemizerCredit =
      usingItemized && input.taxYear >= 2024 ? gaItemizerCreditEligibility(gaEntry, input.taxYear) : { eligible: false, warnings: [] };
    warnings.push(...itemizerCredit.warnings);
    const itemizerCreditCents = itemizerCredit.eligible ? d(300) * filerCount(input) : 0;
    const proratableCreditsCents = sumSafeCents([indCrCreditsCents, lowIncomeCreditCents]);
    const totalNonrefCreditsCents = sumSafeCents([proratableCreditsCents, itemizerCreditCents]);
    const totalCreditsUsedCents = Math.min(grossTaxCents, totalNonrefCreditsCents);
    const totalTaxCents = Math.max(0, sumSafeCents([grossTaxCents, -totalNonrefCreditsCents]));
    const resident = buildCalculatedStateResult(input, math, {
      code: "GA",
      formName: "Form 500",
      taxableIncomeCents,
      totalTaxCents,
      withholdingLine: "24",
      refundLine: "46",
      amountOwedLine: "45",
      ...(warnings.length > 0 ? { warnings } : {}),
      lines: stateLines([
        ["8", "Federal adjusted gross income", federal.agiCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Georgia taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
          : []),
        ...(ptetExclusionCents > 0 ? [["PTET-EXCL", "Georgia PTET pass-through income exclusion", ptetExclusionCents] as const] : []),
        ...refund.rows,
        ...(ga529Cents > 0 ? [["S1 9", "Path2College 529 plan deduction", ga529Cents] as const] : []),
        ["9", "Adjustments from Form 500 Schedule 1", sch1NetAdjustmentCents],
        ["10", "Georgia adjusted gross income", gaLine10Cents],
        ...(itemizedDetail
          ? ([
              ["12a", "Federal Schedule A deductions", itemizedDetail.federalItemizedCents],
              ["12b", "Georgia Schedule A adjustments", itemizedDetail.adjustmentCents],
              ["12c", "Georgia total itemized deductions", itemizedDetail.gaItemizedCents],
            ] as const)
          : ([["11", "Georgia standard deduction", deductionCents]] as const)),
        ["13", "Income after deduction", line13Cents],
        ["14", "Georgia dependent exemptions", exemptionCents],
        ["15c", "Georgia taxable income", taxableIncomeCents],
        ["16", rateLabel, grossTaxCents],
        ...(lowIncomeCreditCents > 0 ? [["17", "Georgia low-income credit", lowIncomeCreditCents] as const] : []),
        ...(itemizerCreditCents > 0 ? [["19", "Georgia eligible itemizer tax credit", itemizerCreditCents] as const] : []),
        ...(indCrCreditsCents > 0 ? [["20", line20Label, indCrCreditsCents] as const] : []),
        ["22", "Total credits used", totalCreditsUsedCents],
        ["23", "Georgia balance after credits", totalTaxCents],
      ]),
    });
    const totalPrepayments28Cents = sumSafeCents([
      resident.state.withholdingCents,
      resident.state.estimatedPaymentsCents,
      resident.state.refundableCreditsCents ?? 0,
    ]);
    const finalBalanceLine = resident.state.lines.at(-1);
    const linesBeforeBalance = finalBalanceLine ? resident.state.lines.slice(0, -1) : resident.state.lines;
    const settlementLine =
      resident.state.amountOwedCents > 0
        ? { line: "29", label: "Georgia balance due", amountCents: resident.state.amountOwedCents }
        : { line: "30", label: "Georgia overpayment", amountCents: resident.state.refundCents };
    resident.state = {
      ...resident.state,
      lines: [
        ...linesBeforeBalance,
        { line: "28", label: "Total prepayment credits", amountCents: totalPrepayments28Cents },
        settlementLine,
        ...(finalBalanceLine ? [finalBalanceLine] : []),
      ],
    };
    const positiveGaLine10Cents = Math.max(0, gaLine10Cents);
    const deductionsAndExemptionsCents = sumSafeCents([deductionCents, exemptionCents]);
    return {
      ...resident,
      otherStateIncomeTaxCents: (incomeCents) =>
        gaTaxOnOtherStateIncomeCents(incomeCents, positiveGaLine10Cents, deductionsAndExemptionsCents, input, math),
      apportionment: {
        worldwideIncomeCents: () => gaAgiCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const gaSourceAgiCents =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.min(gaAgiCents, Math.max(0, math.line(entry.stateSourceIncomeCents)))
              : prorate(gaAgiCents);
          const proratedDedExempCents = prorate(totalDedExempCents);
          const gaTaxableCents = Math.min(taxableIncomeCents, taxableAfter(gaSourceAgiCents, proratedDedExempCents));
          const { totalTaxCents: grossGaTaxCents } = computeGaTaxCents(
            gaTaxableCents,
            input.taxYear,
            input.filingStatus,
            input.roundingMode,
          );
          const partYearItemizerCreditCents = entry.residency === "nonresident" ? 0 : itemizerCreditCents;
          const proratedIndCrCents = prorate(indCrCreditsCents);
          const proratedCreditsCents = sumSafeCents([prorate(proratableCreditsCents), partYearItemizerCreditCents]);
          const gaCreditsUsedCents = Math.min(grossGaTaxCents, proratedCreditsCents);
          const gaTaxCents = Math.max(0, sumSafeCents([grossGaTaxCents, -proratedCreditsCents]));
          return {
            formName: "Form 500 (Schedule 3)",
            taxableIncomeCents: gaTaxableCents,
            totalTaxCents: gaTaxCents,
            paymentLines: { withholding: "24", estimated: "26", refund: "46", owed: "45" },
            lines: stateLines([
              ...(ga529Cents > 0 ? [["Sch 3 S1 9", "Path2College 529 plan deduction", ga529Cents] as const] : []),
              ["Sch 3 8A", "Total adjusted gross income", gaAgiCents],
              ["Sch 3 8C", "Georgia adjusted gross income", gaSourceAgiCents],
              ["Sch 3 10", "Total Georgia standard deduction and exemptions", totalDedExempCents],
              ["Sch 3 12", `Prorated deductions and exemptions (ratio ${(Number(ratio.num) / 10_000).toFixed(4)})`, proratedDedExempCents],
              ["Sch 3 13", "Georgia taxable income", gaTaxableCents],
              ["16", rateLabel, grossGaTaxCents],
              ...(partYearItemizerCreditCents > 0
                ? [["19", "Georgia eligible itemizer tax credit", partYearItemizerCreditCents] as const]
                : []),
              ...(proratedIndCrCents > 0 ? [["20", line20Label, proratedIndCrCents] as const] : []),
              ...(gaCreditsUsedCents > 0 ? [["22", "Total credits used", gaCreditsUsedCents] as const] : []),
              ["23", "Georgia balance after credits", gaTaxCents],
            ]),
          };
        },
      },
    };
  },
};

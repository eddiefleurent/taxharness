import type { EngineWarning } from "../../core/engine-warning.js";
import { d, form8949AdjustmentCents, form8949GainLossCents } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { mulRateHalfUp, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { specialTaxStateOutput } from "../tier-zero.js";
import type { StateFederalContext, StateModule, StateReturnLine } from "../types.js";
import { crossStateW2Warnings } from "../warnings.js";

export const WA_CAPITAL_GAINS_DEDUCTION_CENTS: Record<TaxYear, number> = {
  2022: d(250_000),
  2023: d(262_000),
  2024: d(270_000),
  2025: d(278_000),
  2026: d(290_000),
};

export const WA_CAPITAL_GAINS_MFS_DEFAULT_DEDUCTION_CENTS: Record<TaxYear, number> = {
  2022: d(125_000),
  2023: d(131_000),
  2024: d(135_000),
  2025: d(139_000),
  2026: d(145_000),
};

export const WA_CAPITAL_GAINS_SURTAX_THRESHOLD_CENTS = d(1_000_000);

function waCapitalGainsDeductionCents(input: TaxReturnInput, math?: LineMath): number {
  const fullCapCents = WA_CAPITAL_GAINS_DEDUCTION_CENTS[input.taxYear];
  if (input.filingStatus !== "mfs") return fullCapCents;
  if (input.waMfsStandardDeductionCents === undefined) {
    return WA_CAPITAL_GAINS_MFS_DEFAULT_DEDUCTION_CENTS[input.taxYear];
  }
  const allocatedCents = math ? math.line(input.waMfsStandardDeductionCents) : input.waMfsStandardDeductionCents;
  return Math.min(fullCapCents, Math.max(0, allocatedCents));
}

export function waCurrentYearNetLongTermGainCents(input: TaxReturnInput): number {
  return sumSafeCents([
    ...input.capitalLots
      .filter((lot) => lot.term === "long")
      .map((lot) => form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot))),
    input.form4797Section1231GainCents,
    input.k1LongTermCapitalGainCents,
    ...input.form1099Divs.map((form) => form.box2aCapitalGainDistCents),
  ]);
}

interface WaCapitalGainsResult {
  grossLongTermCents: number;
  post2021LossCarryforwardCents: number;
  exemptCents: number;
  exemptLossOffsetCents: number;
  netNonExemptCents: number;
  deductionCents: number;
  otherDeductionsCents: number;
  taxableAfterDeductionCents: number;
  baseTaxCents: number;
  surtaxCents: number;
  taxCents: number;
  confirmed: boolean;
  overThreshold: boolean;
}

function computeWaCapitalGains(
  input: TaxReturnInput,
  federal: StateFederalContext,
  math?: LineMath,
  grossLongTermOverrideCents?: number,
): WaCapitalGainsResult {
  const line = (cents: number): number => (math ? math.line(cents) : cents);
  const deductionCents = waCapitalGainsDeductionCents(input, math);
  const federalLossCents = line(input.priorLongTermLossCarryforwardCents);
  const post2021LossCarryforwardCents =
    input.taxYear === 2022 ? 0 : Math.min(federalLossCents, line(input.waPost2021LossCarryforwardCents ?? 0));
  const grossLongTermCents =
    grossLongTermOverrideCents !== undefined
      ? Math.max(0, sumSafeCents([Math.max(0, line(grossLongTermOverrideCents)), -post2021LossCarryforwardCents]))
      : input.waPost2021LossCarryforwardCents === undefined
        ? Math.max(federal.netLongTermGainLossCents, waCurrentYearNetLongTermGainCents(input))
        : sumSafeCents([federal.netLongTermGainLossCents, federalLossCents, -post2021LossCarryforwardCents]);
  const exemptCents = Math.max(0, line(input.waExemptCapitalGainsCents ?? 0));
  const exemptLossOffsetCents = Math.max(0, line(input.waExemptLossOffsetCents ?? 0));
  const netNonExemptCents = Math.max(0, sumSafeCents([grossLongTermCents, -exemptCents, exemptLossOffsetCents]));
  const otherDeductionsCents = Math.max(0, line(input.waOtherDeductionsCents ?? 0));
  const taxableAfterDeductionCents = Math.max(0, sumSafeCents([netNonExemptCents, -deductionCents, -otherDeductionsCents]));
  const applyRate = (cents: number, num: number, den: number): number => {
    if (math) return math.applyRationalRate(cents, BigInt(num), BigInt(den));
    return mulRateHalfUp(cents, num, den);
  };
  const baseTaxCents = applyRate(taxableAfterDeductionCents, 7, 100);
  const surtaxBaseCents =
    input.taxYear >= 2025 ? Math.max(0, sumSafeCents([taxableAfterDeductionCents, -WA_CAPITAL_GAINS_SURTAX_THRESHOLD_CENTS])) : 0;
  const surtaxCents = applyRate(surtaxBaseCents, 29, 1_000);
  return {
    grossLongTermCents,
    post2021LossCarryforwardCents,
    exemptCents,
    exemptLossOffsetCents,
    netNonExemptCents,
    deductionCents,
    otherDeductionsCents,
    taxableAfterDeductionCents,
    baseTaxCents,
    surtaxCents,
    taxCents: sumSafeCents([baseTaxCents, surtaxCents]),
    confirmed: input.waCapitalGainsConfirmed === true,
    overThreshold: sumSafeCents([grossLongTermCents, exemptLossOffsetCents]) > deductionCents,
  };
}

export function calculateWaCapitalGains(input: TaxReturnInput, federal: StateFederalContext, math?: LineMath): WaCapitalGainsResult {
  return computeWaCapitalGains(input, federal, math);
}

function waCapitalGainsWarningsFor(input: TaxReturnInput, wa: WaCapitalGainsResult): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (wa.overThreshold && !wa.confirmed) {
    warnings.push({
      code: "WA_CAPITAL_GAINS_EXCISE_TAX",
      message: `Washington's capital gains excise tax may apply for ${input.taxYear}. Federal Schedule D or current-year net long-term gains exceed the Washington deduction. Review which loss carryforwards Washington allows, set waExemptCapitalGainsCents for exempt gains (real estate, retirement accounts), and set waCapitalGainsConfirmed: true to include the computed excise tax.`,
    });
  }
  if (
    input.filingStatus === "mfs" &&
    input.waMfsStandardDeductionCents === undefined &&
    sumSafeCents([wa.grossLongTermCents, wa.exemptLossOffsetCents]) > 0
  ) {
    warnings.push({
      code: "WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED",
      message: `Under RCW 82.87.060(1), married individuals filing separately share one combined Washington capital gains standard deduction for ${input.taxYear}. This return defaults to 50% of the annual deduction; set waMfsStandardDeductionCents to specify your allocated share.`,
    });
  }
  return warnings;
}

export function washingtonCapitalGainsWarnings(input: TaxReturnInput, federal: StateFederalContext, math?: LineMath): EngineWarning[] {
  if (input.state !== "WA") return [];
  return waCapitalGainsWarningsFor(input, calculateWaCapitalGains(input, federal, math));
}

function waCapitalGainsLines(wa: WaCapitalGainsResult, line: (cents: number) => number): StateReturnLine[] {
  return [
    { line: "wa-gross", label: "Washington long-term capital gains (gross)", amountCents: line(wa.grossLongTermCents) },
    ...(wa.post2021LossCarryforwardCents > 0
      ? [
          {
            line: "wa-carryforward",
            label: "Post-2021 long-term capital loss carryforward",
            amountCents: line(wa.post2021LossCarryforwardCents),
          },
        ]
      : []),
    { line: "wa-exempt", label: "Exempt capital gains", amountCents: line(wa.exemptCents) },
    ...(wa.exemptLossOffsetCents > 0
      ? [{ line: "wa-exempt-loss", label: "Exempt capital loss add-back", amountCents: line(wa.exemptLossOffsetCents) }]
      : []),
    { line: "wa-deduction", label: "Washington standard deduction", amountCents: line(wa.deductionCents) },
    ...(wa.otherDeductionsCents > 0
      ? [
          {
            line: "wa-other-deductions",
            label: "Washington statutory capital gains deductions",
            amountCents: line(wa.otherDeductionsCents),
          },
        ]
      : []),
    { line: "wa-taxable", label: "Washington taxable capital gains", amountCents: line(wa.taxableAfterDeductionCents) },
    { line: "wa-base", label: "Washington capital gains excise tax (7%)", amountCents: line(wa.baseTaxCents) },
    ...(wa.surtaxCents > 0
      ? [{ line: "wa-surtax", label: "Washington capital gains surtax (2.9% over $1,000,000)", amountCents: line(wa.surtaxCents) }]
      : []),
    { line: "wa-total", label: "Washington capital gains excise tax", amountCents: line(wa.taxCents) },
  ];
}

export const WA_STATE_MODULE: StateModule<"WA"> = {
  code: "WA",
  formatFullYearOtherStateCreditLines({ state, creditCents, creditStatesLabel, apportionedTaxBeforeCreditsCents }) {
    const netCents = Math.max(0, sumSafeCents([apportionedTaxBeforeCreditsCents, -creditCents]));
    return [
      ...state.lines,
      { line: "Credit", label: `Other-state tax credit (${creditStatesLabel})`, amountCents: creditCents },
      { line: "Net Tax", label: "Net WA capital gains excise tax after credits", amountCents: netCents },
    ];
  },
  calculate(input, federal, math) {
    const line = math.line;
    const scoped = input.state === "WA" ? input : { ...input, state: "WA" as const };
    const wa = calculateWaCapitalGains(input, federal, math);
    const warnings: EngineWarning[] = [...crossStateW2Warnings(scoped), ...waCapitalGainsWarningsFor(scoped, wa)];
    const estimatedPaymentsCents = line(input.stateEstimatedPaymentsCents?.WA ?? 0);
    const formName = wa.confirmed ? "Washington Capital Gains Excise Tax Return" : null;
    const lines = wa.confirmed ? waCapitalGainsLines(wa, line) : [];
    const resident = specialTaxStateOutput({
      code: "WA",
      formName,
      taxableIncomeCents: wa.confirmed ? wa.taxableAfterDeductionCents : 0,
      computedTaxCents: wa.confirmed ? wa.taxCents : 0,
      estimatedPaymentsCents,
      lines,
      warnings,
      line,
    });
    return {
      ...resident,
      ostcEligibleTaxCents: wa.confirmed ? line(wa.taxCents) : 0,
      ostcIncomeBaseCents: wa.confirmed ? line(wa.netNonExemptCents) : 0,
      apportionment: {
        worldwideIncomeCents: (entry) =>
          entry.stateSourceIncomeCents !== undefined ? federal.agiCents : Math.max(0, wa.grossLongTermCents),
        sourcedIncomeCents: (entry) => entry.stateSourceIncomeCents ?? entry.stateSourceLongTermCapitalGainCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const hasExplicitLtcg = entry.stateSourceLongTermCapitalGainCents !== undefined;
          const worldwidePreCarryforwardLtcgCents = Math.max(0, sumSafeCents([wa.grossLongTermCents, wa.post2021LossCarryforwardCents]));
          const allocatedLtcgCents = hasExplicitLtcg
            ? entry.stateSourceLongTermCapitalGainCents
            : math.applyRationalRate(worldwidePreCarryforwardLtcgCents, ratio.num, ratio.den);
          const partWa = computeWaCapitalGains(input, federal, math, allocatedLtcgCents);
          const warningWa =
            hasExplicitLtcg || entry.apportionmentRatio !== undefined
              ? partWa
              : computeWaCapitalGains(
                  input,
                  federal,
                  math,
                  Math.min(worldwidePreCarryforwardLtcgCents, Math.max(0, line(entry.stateSourceIncomeCents ?? 0))),
                );
          const partWarnings = waCapitalGainsWarningsFor(scoped, warningWa);
          const partWarningCodes = new Set(partWarnings.map((w) => w.code));
          const residentWarningCodes = new Set(waCapitalGainsWarningsFor(scoped, wa).map((w) => w.code));
          const excludeResidentWarningCodes = (["WA_CAPITAL_GAINS_EXCISE_TAX", "WA_CAPITAL_GAINS_MFS_DEDUCTION_SHARED"] as const).filter(
            (code) => residentWarningCodes.has(code) && !partWarningCodes.has(code),
          );
          const addedWarnings = partWarnings.filter((w) => !residentWarningCodes.has(w.code));
          const isNonresident = entry.residency === "nonresident";
          return {
            formName: "Washington Capital Gains Excise Tax Return",
            taxableIncomeCents: partWa.confirmed ? line(partWa.taxableAfterDeductionCents) : 0,
            totalTaxCents: partWa.confirmed ? line(partWa.taxCents) : 0,
            ostcEligibleTaxCents: !isNonresident && partWa.confirmed ? line(partWa.taxCents) : 0,
            ostcIncomeBaseCents: !isNonresident && partWa.confirmed ? line(partWa.netNonExemptCents) : 0,
            lines: partWa.confirmed ? waCapitalGainsLines(partWa, line) : [],
            paymentLines: { withholding: "wa-withholding", estimated: "wa-estimated", refund: "wa-refund", owed: "wa-owed" },
            ...(addedWarnings.length > 0 ? { warnings: addedWarnings } : {}),
            ...(excludeResidentWarningCodes.length > 0 ? { excludeResidentWarningCodes } : {}),
          };
        },
      },
    };
  },
};

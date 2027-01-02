import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { form1040LineLabels, individualBreakAmounts, k1PtpIncomeCents, makeLineMath } from "../../tax/index.js";
import { allocateWholeDollarsCents, buildTwoColumnContinuation } from "../field-format.js";
import { k1DeductibleHalfSeTaxCentsForReturn } from "./f1040sse-fields.js";
import { scheduleCExportSources } from "./schedule-c-sources.js";
import { positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;

export const FORM_8995_FIELDS = {
  line2TotalQbi: p1("Line2_ReadOrder[0].f1_18[0]"),
  line3PriorLossCarryforward: p1("f1_19[0]"),
  line4NetQbi: p1("f1_20[0]"),
  line5QbiComponent: p1("f1_21[0]"),
  line6ReitDividends: p1("Line6_ReadOrder[0].f1_22[0]"),
  line7PriorReitLoss: p1("f1_23[0]"),
  line8TotalReit: p1("f1_24[0]"),
  line9ReitComponent: p1("f1_25[0]"),
  line10CombinedBeforeLimit: p1("f1_26[0]"),
  line11TaxableIncomeBeforeQbi: p1("f1_27[0]"),
  line12NetCapitalGain: p1("f1_28[0]"),
  line13TaxableIncomeAfterCapGain: p1("f1_29[0]"),
  line14IncomeLimit: p1("f1_30[0]"),
  line15QbiDeduction: p1("f1_31[0]"),
  line16QbiLossCarryforwardOut: p1("f1_32[0]"),
  line17ReitLossCarryforwardOut: p1("f1_33[0]"),
} as const;

const ROW_SUFFIXES = [
  ["Row1i", "03", "04", "05"],
  ["Row1ii", "06", "07", "08"],
  ["Row1iii", "09", "10", "11"],
  ["Row1iv", "12", "13", "14"],
  ["Row1v", "15", "16", "17"],
] as const;

export const FORM_8995_MAX_TRADE_ROWS = ROW_SUFFIXES.length;

export function form8995TradeRowFields(index: number) {
  const suffixes = ROW_SUFFIXES[index];
  if (!suffixes) throw new RangeError(`No Form 8995 row at index ${index}`);
  const [rowName, nameNum, tinNum, qbiNum] = suffixes;
  return {
    name: p1(`Table[0].${rowName}[0].f1_${nameNum}[0]`),
    tin: p1(`Table[0].${rowName}[0].f1_${tinNum}[0]`),
    qbi: p1(`Table[0].${rowName}[0].f1_${qbiNum}[0]`),
  };
}

export function form8995Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { federal } = result;
  return (federal.qbiDeductionCents > 0 || federal.qbiLossCarryforwardOutCents > 0) && !federal.qbiAboveThreshold;
}

export function scheduleCTradeName(input: TaxReturnInput, result: TaxCalculationResult): string {
  const { businesses, necMisc } = scheduleCExportSources(input, result);
  const hasOtherSource =
    necMisc.primaryHasScalarActivity ||
    necMisc.spouseHasScalarActivity ||
    (result.federal.oilGasBreaks?.properties ?? []).some((prop) => prop.source === "standalone" && prop.nonpassiveWorkingInterest);
  const sole = businesses.length === 1 && !hasOtherSource ? businesses[0] : undefined;
  return sole?.biz.businessName?.trim() || "Schedule C business";
}

export interface Form8995FieldLayout {
  readonly line2TotalQbi: string;
  readonly line3PriorLossCarryforward: string;
  readonly line4NetQbi: string;
  readonly line5QbiComponent: string;
  readonly line6ReitDividends: string;
  readonly line7PriorReitLoss: string;
  readonly line8TotalReit: string;
  readonly line9ReitComponent: string;
  readonly line10CombinedBeforeLimit: string;
  readonly line11TaxableIncomeBeforeQbi: string;
  readonly line12NetCapitalGain: string;
  readonly line13TaxableIncomeAfterCapGain: string;
  readonly line14IncomeLimit: string;
  readonly line15QbiDeduction: string;
  readonly line16QbiLossCarryforwardOut: string;
  readonly line17ReitLossCarryforwardOut: string;
  readonly minimumDeduction?: string;
  readonly totalDeduction?: string;
}

type Form8995TradeRowFn = (index: number) => { readonly name: string; readonly tin: string; readonly qbi: string };

export function mapForm8995WithFields(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  F: Form8995FieldLayout,
  tradeRowFields: Form8995TradeRowFn,
): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  if (!form8995Triggered(input, result)) return out.done();

  const params = returnParams(input);
  const { line, applyRationalRate } = makeLineMath(mode);
  const breaks = individualBreakAmounts(federal.individualBreaks);
  const taxableIncomeBeforeQbi = positive(sumSafeCents([federal.agiCents, -federal.deductionCents, -federal.obbbDeductionsCents]));
  if (federal.qbiAboveThreshold || taxableIncomeBeforeQbi > params.federal.qbiThresholdCents) {
    return out.done();
  }

  const farmProfitCents = federal.scheduleF?.line34NetFarmProfitCents ?? 0;
  const fallbackName =
    federal.scheduleCNetProfitCents === 0 && farmProfitCents !== 0
      ? "Schedule F business"
      : farmProfitCents !== 0
        ? `${scheduleCTradeName(input, result)} and Schedule F`
        : scheduleCTradeName(input, result);
  const businessHalfSeTaxCents = sumSafeCents([federal.deductibleHalfSeTaxCents, -k1DeductibleHalfSeTaxCentsForReturn(input, result)]);
  const trades: Array<{ name: string; qbiCents: number }> =
    federal.qbiTrades && federal.qbiTrades.length > 0
      ? federal.qbiTrades.map((trade, index) => ({ name: trade.name ?? `Trade or business ${index + 1}`, qbiCents: trade.scaledQbiCents }))
      : [
          {
            name: fallbackName,
            qbiCents: sumSafeCents([
              federal.scheduleCNetProfitCents,
              farmProfitCents,
              -businessHalfSeTaxCents,
              -breaks.seRetirementDeductionCents,
              -breaks.seHealthInsuranceDeductionCents,
            ]),
          },
        ].filter((entry) => entry.qbiCents !== 0);

  const line2TotalQbi = sumSafeCents(trades.map((trade) => trade.qbiCents));
  const overflow = trades.length > FORM_8995_MAX_TRADE_ROWS;
  const directTrades = overflow ? trades.slice(0, FORM_8995_MAX_TRADE_ROWS - 1) : trades;
  const overflowTrades = overflow ? trades.slice(FORM_8995_MAX_TRADE_ROWS - 1) : [];

  const visibleRaw = [
    ...directTrades.map((trade) => trade.qbiCents),
    ...(overflow ? [sumSafeCents(overflowTrades.map((trade) => trade.qbiCents))] : []),
  ];
  const visibleQbi = mode === "wholeDollar" ? allocateWholeDollarsCents(visibleRaw, line2TotalQbi) : visibleRaw;

  directTrades.forEach((trade, index) => {
    const row = tradeRowFields(index);
    out.note(row.name, trade.name);
    out.amount(row.qbi, visibleQbi[index] ?? trade.qbiCents);
  });

  if (overflow) {
    const summaryIndex = FORM_8995_MAX_TRADE_ROWS - 1;
    const summaryRow = tradeRowFields(summaryIndex);
    const overflowRaw = overflowTrades.map((trade) => trade.qbiCents);
    const overflowTotal = visibleQbi[summaryIndex] ?? sumSafeCents(overflowRaw);
    const overflowAlloc = mode === "wholeDollar" ? allocateWholeDollarsCents(overflowRaw, overflowTotal) : overflowRaw;

    out.note(summaryRow.name, `Additional trades or businesses (${overflowTrades.length}) (see attached statement)`);
    out.amount(summaryRow.qbi, overflowTotal);

    out.addContinuation(
      buildTwoColumnContinuation({
        formTitle: "Form 8995",
        taxYear: federal.taxYear,
        partLabel: "Line 1 - Trade, Business, or Aggregation",
        subtitle: "Overflow qualified trades or businesses summarized on Line 1(v)",
        roundingMode: mode,
        labelHeader: "Trade, business, or aggregation name",
        amountHeader: "QBI or (loss)",
        items: overflowTrades.map((trade, idx) => ({ label: trade.name, amountCents: overflowAlloc[idx] ?? trade.qbiCents })),
        totalLabel: "Total (Form 8995, Line 1(v))",
        totalCents: overflowTotal,
        parentField: summaryRow.qbi,
      }),
    );
  }
  const line3PriorLoss = positive(sumSafeCents([line(input.priorQbiLossCarryforwardCents), -federal.qbiSstbLossCarryforwardOutCents]));
  const line4NetQbi = positive(sumSafeCents([line2TotalQbi, -line3PriorLoss]));
  const line5Component =
    federal.qbiTrades && federal.qbiTrades.length > 0
      ? sumSafeCents(federal.qbiTrades.map((trade) => trade.componentCents))
      : applyRationalRate(line4NetQbi, 1n, 5n);

  const includedDivs = params.includesSpouseWages ? input.form1099Divs : input.form1099Divs.filter((d) => d.owner !== "spouse");
  const includedK1s = params.includesSpouseWages ? (input.k1s ?? []) : (input.k1s ?? []).filter((k1) => k1.owner !== "spouse");
  const section199aDividends = positive(
    sumSafeCents([line(sumSafeCents(includedDivs.map((d) => d.section199aDividendsCents))), k1PtpIncomeCents(includedK1s)]),
  );
  const line9ReitComponent = applyRationalRate(section199aDividends, 1n, 5n);
  const line10Combined = sumSafeCents([line5Component, line9ReitComponent]);

  const prefCapGain =
    federal.scheduleD.netLongTermGainLossCents > 0 && federal.scheduleD.combinedCapitalGainLossCents > 0
      ? Math.min(federal.scheduleD.netLongTermGainLossCents, federal.scheduleD.combinedCapitalGainLossCents)
      : 0;
  const electedPreferential = federal.deductionUsed === "itemized" ? (federal.form4952?.electedQualifiedDividendsAndLtcgCents ?? 0) : 0;
  const line12NetCapGain = sumSafeCents([prefCapGain, federal.qualifiedDividendsCents, -electedPreferential]);
  const line13NetTaxable = positive(sumSafeCents([taxableIncomeBeforeQbi, -line12NetCapGain]));
  const line14IncomeLimit = applyRationalRate(line13NetTaxable, 1n, 5n);

  out.amount(F.line2TotalQbi, line2TotalQbi);
  out.nonZero(F.line3PriorLossCarryforward, line3PriorLoss);
  out.amount(F.line4NetQbi, line4NetQbi);
  out.amount(F.line5QbiComponent, line5Component);
  out.nonZero(F.line6ReitDividends, section199aDividends);
  out.nonZero(F.line8TotalReit, section199aDividends);
  out.nonZero(F.line9ReitComponent, line9ReitComponent);
  out.amount(F.line10CombinedBeforeLimit, line10Combined);
  out.amount(F.line11TaxableIncomeBeforeQbi, taxableIncomeBeforeQbi);
  out.nonZero(F.line12NetCapitalGain, line12NetCapGain);
  out.amount(F.line13TaxableIncomeAfterCapGain, line13NetTaxable);
  out.amount(F.line14IncomeLimit, line14IncomeLimit);
  const minimumQbi = params.federal.minimumQbi;
  const regularCappedDeduction = Math.min(line10Combined, line14IncomeLimit);
  if (F.minimumDeduction && F.totalDeduction) {
    const activeNetQbiCents =
      federal.qbiTrades && federal.qbiTrades.length > 0
        ? sumSafeCents(federal.qbiTrades.map((trade) => (trade.materialParticipation ? trade.netQbiCents : 0)))
        : input.qbiMaterialParticipation
          ? line4NetQbi
          : 0;
    const minimumDeductionCents = minimumQbi && activeNetQbiCents >= minimumQbi.activeQbiThresholdCents ? minimumQbi.deductionCents : 0;
    out.amount(F.line15QbiDeduction, regularCappedDeduction);
    out.nonZero(F.minimumDeduction, minimumDeductionCents);
    out.amount(F.totalDeduction, federal.qbiDeductionCents);
  } else {
    out.amount(F.line15QbiDeduction, federal.qbiDeductionCents);
    if (
      minimumQbi !== undefined &&
      federal.qbiDeductionCents > regularCappedDeduction &&
      federal.qbiDeductionCents >= minimumQbi.deductionCents
    )
      out.step({
        code: "FORM_8995_QBI_MINIMUM_2026",
        message: `Form 8995: the 2026 IRC section 199A(i) $400 minimum qualified business income deduction exceeds the regular lesser of lines 10 and 14, but the pinned 2025 Form 8995 lacks the 2026 line 16 minimum box; line 15 carries the section 199A(i) minimum to Form 1040, line ${form1040LineLabels(federal.taxYear).qbi}.`,
      });
  }
  out.nonZero(F.line16QbiLossCarryforwardOut, federal.qbiLossCarryforwardOutCents);
  return out.done();
}

export function mapForm8995Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapForm8995WithFields(input, result, FORM_8995_FIELDS, form8995TradeRowFields);
}

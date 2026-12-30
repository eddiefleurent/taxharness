import { type Rational, sumSafeCents } from "../../tax/core/money.js";
import type { QbiAggregationInput, QbiTradeInput, TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  extractQbiWagesAndUbia,
  individualBreakAmounts,
  k1PtpIncomeCents,
  makeLineMath,
  type ReturnTaxParams,
  resolveTradeW2AndUbia,
} from "../../tax/index.js";
import { scheduleCTradeName } from "./f8995-fields.js";
import { type Form8995AColumnData, fillForm8995ACopyColumns } from "./f8995a-columns.js";
import { divergence, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_8995A_MAX_TRADES = 3;

export const FORM_8995A_FIELDS = {
  line16TotalQbiComponent: p1("Table_PartII[0].Row16[0].f1_51[0]"),
  line20TaxableIncomeBeforeQbi: p2("Table_PartIII[0].Row20[0].Ln20[0].f2_10[0]"),
  line21Threshold: p2("Table_PartIII[0].Row21[0].Ln21[0].f2_14[0]"),
  line22ExcessOverThreshold: p2("Table_PartIII[0].Row22[0].Ln22[0].f2_18[0]"),
  line23PhaseInRange: p2("Table_PartIII[0].Row23[0].Ln23[0].f2_22[0]"),
  line24PhaseInPercentage: p2("Table_PartIII[0].Row24[0].Ln24[0].f2_26[0]"),
  line27TotalQbiComponent: p2("f2_36[0]"),
  line28ReitDividends: p2("f2_37[0]"),
  line29PriorReitLoss: p2("f2_38[0]"),
  line30TotalReit: p2("f2_39[0]"),
  line31ReitComponent: p2("f2_40[0]"),
  line32CombinedBeforeLimit: p2("f2_41[0]"),
  line33TaxableIncomeBeforeQbi: p2("f2_42[0]"),
  line34NetCapitalGain: p2("f2_43[0]"),
  line35TaxableIncomeAfterCapGain: p2("f2_44[0]"),
  line36IncomeLimit: p2("f2_45[0]"),
  line37QbiBeforeDpad: p2("f2_46[0]"),
  line38Dpad: p2("f2_47[0]"),
  line39TotalQbiDeduction: p2("f2_48[0]"),
  line40ReitLossCarryforwardOut: p2("f2_49[0]"),
} as const;

const PART_I_ROWS = [
  {
    name: p1("Table_PartI[0].RowA[0].f1_03[0]"),
    sstb: p1("Table_PartI[0].RowA[0].c1_1[0]"),
    aggregation: p1("Table_PartI[0].RowA[0].c1_2[0]"),
    tin: p1("Table_PartI[0].RowA[0].f1_04[0]"),
    patron: p1("Table_PartI[0].RowA[0].c1_3[0]"),
  },
  {
    name: p1("Table_PartI[0].RowB[0].f1_05[0]"),
    sstb: p1("Table_PartI[0].RowB[0].c1_4[0]"),
    aggregation: p1("Table_PartI[0].RowB[0].c1_5[0]"),
    tin: p1("Table_PartI[0].RowB[0].f1_06[0]"),
    patron: p1("Table_PartI[0].RowB[0].c1_6[0]"),
  },
  {
    name: p1("Table_PartI[0].RowC[0].f1_07[0]"),
    sstb: p1("Table_PartI[0].RowC[0].c1_7[0]"),
    aggregation: p1("Table_PartI[0].RowC[0].c1_8[0]"),
    tin: p1("Table_PartI[0].RowC[0].f1_08[0]"),
    patron: p1("Table_PartI[0].RowC[0].c1_9[0]"),
  },
] as const;

const pad2 = (n: number) => String(n).padStart(2, "0");
const partTwoCol = (colIndex: 0 | 1 | 2) => {
  const f = (row: number, start: number) => p1(`Table_PartII[0].Row${row}[0].f1_${pad2(start + colIndex)}[0]`);
  return {
    line2Qbi: f(2, 9),
    line3Tentative: f(3, 12),
    line4W2Wages: f(4, 15),
    line5FiftyPctWages: f(5, 18),
    line6TwentyFivePctWages: f(6, 21),
    line7Ubia: f(7, 24),
    line8TwoPointFivePctUbia: f(8, 27),
    line9WagePlusUbia: f(9, 30),
    line10GreaterLimit: f(10, 33),
    line11LimitedComponent: f(11, 36),
    line12PhasedIn: f(12, 39),
    line13BeforePatron: f(13, 42),
    line14PatronReduction: f(14, 45),
    line15QbiComponent: f(15, 48),
  };
};

const partThreeCol = (colIndex: 0 | 1 | 2) => {
  const f = (row: number, start: number) => p2(`Table_PartIII[0].Row${row}[0].f2_${pad2(start + colIndex)}[0]`);
  return {
    line17FromLine3: f(17, 1),
    line18FromLine10: f(18, 4),
    line19Difference: f(19, 7),
    line25Reduction: f(25, 30),
    line26AfterPhaseIn: f(26, 33),
  };
};

const PART_II_COLS = [partTwoCol(0), partTwoCol(1), partTwoCol(2)] as const;
const PART_III_COLS = [partThreeCol(0), partThreeCol(1), partThreeCol(2)] as const;

function rowAt<T>(items: readonly T[], index: number): T {
  const item = items[index];
  if (!item) throw new RangeError(`No row at index ${index}`);
  return item;
}

export const form8995aPartOneRowFields = (index: number) => rowAt(PART_I_ROWS, index);
export const form8995aPartTwoColFields = (index: number) => rowAt(PART_II_COLS, index);
export const form8995aPartThreeColFields = (index: number) => rowAt(PART_III_COLS, index);

export function form8995aTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { federal } = result;
  return (federal.qbiDeductionCents > 0 || federal.qbiLossCarryforwardOutCents > 0) && Boolean(federal.qbiAboveThreshold);
}

function sstbPercent(isSstb: boolean, excessCents: number, phaseInRangeCents: number): Rational {
  if (!isSstb || excessCents <= 0) return { num: 1n, den: 1n };
  if (excessCents >= phaseInRangeCents) return { num: 0n, den: 1n };
  return { num: BigInt(phaseInRangeCents) - BigInt(excessCents), den: BigInt(phaseInRangeCents) };
}

function validAggregationGroups(
  trades: readonly QbiTradeInput[],
  aggregations: readonly QbiAggregationInput[] | undefined,
): Map<number, string> {
  const indexById = new Map<string, number>();
  trades.forEach((trade, index) => {
    if (trade.id !== undefined) indexById.set(trade.id, index);
  });
  const assigned = new Map<number, string>();
  (aggregations ?? []).forEach((aggregation, aggregationIndex) => {
    const missing = aggregation.tradeIds.filter((id) => !indexById.has(id));
    const members = [
      ...new Set(aggregation.tradeIds.map((id) => indexById.get(id)).filter((index): index is number => index !== undefined)),
    ];
    if (missing.length > 0 || members.length < 2) return;
    if (members.some((index) => trades[index]?.isSstb)) return;
    if (members.some((index) => assigned.has(index))) return;
    const label = aggregation.name ?? aggregation.id ?? `Aggregation ${aggregationIndex + 1}`;
    for (const index of members) assigned.set(index, `${aggregationIndex}:${label}`);
  });
  return assigned;
}

function buildColumns(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  params: ReturnTaxParams,
  excessCents: number,
  phaseInRangeCents: number,
): Form8995AColumnData[] {
  const { federal } = result;
  const math = makeLineMath(federal.roundingMode);
  const { line, applyRationalRate } = math;

  if (input.qbiTrades && input.qbiTrades.length > 0 && federal.qbiTrades && federal.qbiTrades.length === input.qbiTrades.length) {
    const aggByIndex = validAggregationGroups(input.qbiTrades, input.qbiAggregations);
    const aggMap = new Map<string, Form8995AColumnData>();
    const columns: Form8995AColumnData[] = [];

    input.qbiTrades.forEach((trade, index) => {
      const tradeResult = federal.qbiTrades?.[index];
      if (!tradeResult) throw new RangeError(`Missing Form 8995-A trade result at index ${index}`);
      const pct = sstbPercent(trade.isSstb, excessCents, phaseInRangeCents);
      const { w2WagesCents, ubiaCents } = resolveTradeW2AndUbia(trade, input, params, math);
      const scaledWages = applyRationalRate(w2WagesCents, pct.num, pct.den);
      const scaledUbia = applyRationalRate(ubiaCents, pct.num, pct.den);
      const aggKey = aggByIndex.get(index);
      if (aggKey !== undefined) {
        const existing = aggMap.get(aggKey);
        if (existing) {
          existing.netQbiCents = sumSafeCents([existing.netQbiCents, tradeResult.netQbiCents]);
          existing.w2WagesCents = sumSafeCents([existing.w2WagesCents, scaledWages]);
          existing.ubiaCents = sumSafeCents([existing.ubiaCents, scaledUbia]);
        } else {
          const label = aggKey.slice(aggKey.indexOf(":") + 1);
          const col: Form8995AColumnData = {
            name: label,
            isSstb: false,
            isAggregation: true,
            netQbiCents: tradeResult.netQbiCents,
            w2WagesCents: scaledWages,
            ubiaCents: scaledUbia,
          };
          aggMap.set(aggKey, col);
          columns.push(col);
        }
      } else {
        columns.push({
          name: trade.name ?? `Trade or business ${index + 1}`,
          isSstb: trade.isSstb,
          isAggregation: false,
          netQbiCents: tradeResult.netQbiCents,
          w2WagesCents: scaledWages,
          ubiaCents: scaledUbia,
        });
      }
    });
    return columns;
  }

  const breaks = individualBreakAmounts(federal.individualBreaks);
  const currentBusinessQbi = sumSafeCents([
    federal.scheduleCNetProfitCents,
    -federal.deductibleHalfSeTaxCents,
    -breaks.seRetirementDeductionCents,
    -breaks.seHealthInsuranceDeductionCents,
  ]);
  const priorTotal = Math.max(0, line(input.priorQbiLossCarryforwardCents));
  const priorSstb = Math.min(priorTotal, Math.max(0, line(input.priorQbiSstbLossCarryforwardCents)));
  const applicablePriorLoss = sumSafeCents([priorTotal, -(input.qbiIsSstb ? 0 : priorSstb)]);
  const pct = sstbPercent(input.qbiIsSstb, excessCents, phaseInRangeCents);
  const applicableQbi = applyRationalRate(currentBusinessQbi, pct.num, pct.den);
  const netBusinessQbi = sumSafeCents([applicableQbi, -applicablePriorLoss]);
  const extracted = extractQbiWagesAndUbia(input, params, math);
  const scaledWages = applyRationalRate(input.qbiW2WagesCents > 0 ? line(input.qbiW2WagesCents) : extracted.w2WagesCents, pct.num, pct.den);
  const scaledUbia = applyRationalRate(input.qbiUbiaCents > 0 ? line(input.qbiUbiaCents) : extracted.ubiaCents, pct.num, pct.den);
  if (currentBusinessQbi === 0 && applicablePriorLoss === 0 && scaledWages === 0 && scaledUbia === 0) return [];
  return [
    {
      name: scheduleCTradeName(input, result),
      isSstb: input.qbiIsSstb,
      isAggregation: false,
      netQbiCents: netBusinessQbi,
      w2WagesCents: scaledWages,
      ubiaCents: scaledUbia,
    },
  ];
}

export function mapForm8995AFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  if (!form8995aTriggered(input, result)) return out.done();

  const F = FORM_8995A_FIELDS;
  const params = returnParams(input);
  const { line, applyRationalRate } = makeLineMath(mode);
  const taxableIncomeBeforeQbi = positive(sumSafeCents([federal.agiCents, -federal.deductionCents, -federal.obbbDeductionsCents]));
  const thresholdCents = params.federal.qbiThresholdCents;
  const phaseInRangeCents = params.federal.qbiPhaseInRangeCents;
  const excessCents = sumSafeCents([taxableIncomeBeforeQbi, -thresholdCents]);

  const columns = buildColumns(input, result, params, excessCents, phaseInRangeCents);
  const trades = input.qbiTrades ?? [];
  const aggregations = input.qbiAggregations ?? [];
  const requiredSchedules: string[] = [];
  if (excessCents > 0 && (columns.some((col) => col.isSstb) || trades.some((trade) => trade.isSstb)))
    requiredSchedules.push("Schedule A (Form 8995-A)");
  if (columns.some((col) => col.isAggregation) || aggregations.length > 0) requiredSchedules.push("Schedule B (Form 8995-A)");
  if (
    trades.some((trade) => trade.qbiCents < 0) ||
    (federal.qbiTrades ?? []).some((trade) => trade.scaledQbiCents < 0) ||
    input.priorQbiLossCarryforwardCents > 0 ||
    federal.qbiLossCarryforwardOutCents > 0 ||
    federal.qbiSstbLossCarryforwardOutCents > 0
  )
    requiredSchedules.push("Schedule C (Form 8995-A)");
  if (requiredSchedules.length > 0) {
    out.diverge(
      divergence(
        "FORM_8995A_SCHEDULES_REQUIRED",
        "Form 8995-A",
        `it requires ${requiredSchedules.join(", ")}, which are not yet attached as filled PDFs.`,
      ),
    );
    return out.done();
  }

  const inPhaseIn = excessCents > 0 && excessCents < phaseInRangeCents;
  const copyCount = Math.max(1, Math.ceil(columns.length / FORM_8995A_MAX_TRADES));
  let line16TotalCents = 0;

  for (let copyIndex = 0; copyIndex < copyCount; copyIndex++) {
    const slice = columns.slice(copyIndex * FORM_8995A_MAX_TRADES, (copyIndex + 1) * FORM_8995A_MAX_TRADES);
    const writer = copyIndex === 0 ? out : supportingFieldWriter(mode);
    const copyTotalCents = fillForm8995ACopyColumns({
      out: writer,
      columns: slice,
      partOneRow: form8995aPartOneRowFields,
      partTwoCol: form8995aPartTwoColFields,
      partThreeCol: form8995aPartThreeColFields,
      phaseInFields: F,
      applyRationalRate,
      inPhaseIn,
      taxableIncomeBeforeQbi,
      thresholdCents,
      excessCents,
      phaseInRangeCents,
    });
    line16TotalCents = sumSafeCents([line16TotalCents, copyTotalCents]);
    if (copyIndex > 0) {
      out.addCopy({ suffix: `p${copyIndex + 1}`, label: `Form 8995-A (Copy ${copyIndex + 1})`, values: writer.done() });
    }
  }

  out.amount(F.line16TotalQbiComponent, line16TotalCents);
  out.amount(F.line27TotalQbiComponent, line16TotalCents);

  const includedDivs = params.includesSpouseWages ? input.form1099Divs : input.form1099Divs.filter((d) => d.owner !== "spouse");
  const includedK1s = params.includesSpouseWages ? (input.k1s ?? []) : (input.k1s ?? []).filter((k1) => k1.owner !== "spouse");
  const section199aDividends = positive(
    sumSafeCents([line(sumSafeCents(includedDivs.map((d) => d.section199aDividendsCents))), k1PtpIncomeCents(includedK1s)]),
  );
  const line31ReitComponent = applyRationalRate(section199aDividends, 1n, 5n);
  const line32Combined = sumSafeCents([line16TotalCents, line31ReitComponent]);

  const prefCapGain =
    federal.scheduleD.netLongTermGainLossCents > 0 && federal.scheduleD.combinedCapitalGainLossCents > 0
      ? Math.min(federal.scheduleD.netLongTermGainLossCents, federal.scheduleD.combinedCapitalGainLossCents)
      : 0;
  const line34NetCapGain = sumSafeCents([prefCapGain, federal.qualifiedDividendsCents]);
  const line35NetTaxable = positive(sumSafeCents([taxableIncomeBeforeQbi, -line34NetCapGain]));
  const line36IncomeLimit = applyRationalRate(line35NetTaxable, 1n, 5n);
  const line37QbiBeforeDpad = Math.min(line32Combined, line36IncomeLimit);

  const minimumQbi = params.federal.minimumQbi;
  const qbiMinimumBinds =
    minimumQbi !== undefined && federal.qbiDeductionCents > line37QbiBeforeDpad && federal.qbiDeductionCents >= minimumQbi.deductionCents;
  if (line37QbiBeforeDpad !== federal.qbiDeductionCents && !qbiMinimumBinds) {
    out.diverge(
      divergence(
        "FORM_8995A_MISMATCH",
        "Form 8995-A",
        "line 39 does not equal the qualified business income deduction on Form 1040, line 13a.",
      ),
    );
    return out.done();
  }
  if (qbiMinimumBinds)
    out.step({
      code: "FORM_8995A_QBI_MINIMUM_2026",
      message:
        "Form 8995-A: the 2026 IRC section 199A(i) $400 minimum qualified business income deduction exceeds line 37, but the pinned 2025 Form 8995-A lacks the draft 2026 line 40/41 minimum box; line 39 carries the section 199A(i) minimum to Form 1040, line 13a.",
    });

  out.nonZero(F.line28ReitDividends, section199aDividends);
  out.nonZero(F.line30TotalReit, section199aDividends);
  out.nonZero(F.line31ReitComponent, line31ReitComponent);
  out.amount(F.line32CombinedBeforeLimit, line32Combined);
  out.amount(F.line33TaxableIncomeBeforeQbi, taxableIncomeBeforeQbi);
  out.nonZero(F.line34NetCapitalGain, line34NetCapGain);
  out.amount(F.line35TaxableIncomeAfterCapGain, line35NetTaxable);
  out.amount(F.line36IncomeLimit, line36IncomeLimit);
  out.amount(F.line37QbiBeforeDpad, line37QbiBeforeDpad);
  out.amount(F.line39TotalQbiDeduction, federal.qbiDeductionCents);
  return out.done();
}

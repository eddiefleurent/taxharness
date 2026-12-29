import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { CapitalLot, RoundingMode, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  type AllocatedForm8949Lot,
  allocateForm8949Lots,
  type ColumnCents,
  exactLotColumns,
  FORM_8949_LONG_BOXES,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8949_SHORT_BOXES,
  type Form8949LongBox,
  type Form8949ShortBox,
  form8949Box,
  form8949Lots,
  type HomeSaleExclusionResult,
  lotsInBoxes,
  type ReportingBox,
  roundColumnTotals,
  sumColumns,
} from "../../tax/index.js";
import type { Federal1040Result, ScheduleDSummary } from "../../tax/results.js";
import { lineRound } from "../field-format.js";
import { parseExportInput } from "../parse-export-input.js";

export {
  type AllocatedForm8949Lot,
  allocateForm8949Lots,
  type ColumnCents,
  exactLotColumns,
  roundColumnTotals,
  sumColumns,
} from "../../tax/index.js";
export { form8949Box };

export interface ScheduleDPrintLine {
  totals: ColumnCents;
  count: number;
}

interface ScheduleDPrint {
  line1b: ScheduleDPrintLine;
  line2: ScheduleDPrintLine;
  line3: ScheduleDPrintLine;
  line8b: ScheduleDPrintLine;
  line9: ScheduleDPrintLine;
  line10: ScheduleDPrintLine;
  line4Cents: number;
  line5Cents: number;
  line6Cents: number;
  line7Cents: number;
  line11Cents: number;
  line12Cents: number;
  line13Cents: number;
  line14Cents: number;
  line15Cents: number;
  line16Cents: number;
  allowableCents: number;
}

function lineFor(
  lots: readonly CapitalLot[],
  boxes: readonly ReportingBox[],
  mode: RoundingMode,
  supporting: readonly ColumnCents[] = [],
): ScheduleDPrintLine {
  const matched = lotsInBoxes(lots, boxes);
  const rows = [...matched.map(exactLotColumns), ...supporting];
  return { totals: roundColumnTotals(sumColumns(rows), mode), count: rows.length };
}

function homeSaleRow(homeSale: HomeSaleExclusionResult | undefined, taxableCents: number): ColumnCents[] {
  if (!homeSale || taxableCents <= 0) return [];
  return [
    {
      proceedsCents: homeSale.amountRealizedCents,
      basisCents: homeSale.adjustedBasisCents,
      adjustmentCents: sumSafeCents([taxableCents, -homeSale.realizedGainOrLossCents]),
      gainLossCents: taxableCents,
    },
  ];
}

function passThroughBasisLots(input: Pick<TaxReturnInput, "taxYear">, sd: ScheduleDSummary): CapitalLot[] {
  const stCents = sd.passThroughBasisShortTermGainCents ?? 0;
  const ltCents = sd.passThroughBasisLongTermGainCents ?? 0;
  const dateSold = `${input.taxYear}-12-31`;
  const make = (term: "short" | "long", cents: number): CapitalLot => ({
    id: `pass-through-basis-${term}`,
    source: "1099-b",
    broker: "Pass-through basis",
    description: "Pass-through excess distribution / loan repayment gain",
    term,
    covered: false,
    reportedOn1099B: false,
    dateAcquired: "Various",
    dateSold,
    proceedsCents: cents,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
  });
  return [...(stCents > 0 ? [make("short", stCents)] : []), ...(ltCents > 0 ? [make("long", ltCents)] : [])];
}

function includedCapitalInput(input: TaxReturnInput): TaxReturnInput {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  return includesSpouse ? input : { ...input, capitalLots: input.capitalLots.filter((lot) => lot.owner !== "spouse") };
}

export function scheduleDForm8949Lots(input: TaxReturnInput, federal: Federal1040Result): CapitalLot[] {
  return [...form8949Lots(includedCapitalInput(input), federal.roundingMode), ...passThroughBasisLots(input, federal.scheduleD)];
}

export function scheduleDForm8949Pages(input: TaxReturnInput, federal: Federal1040Result) {
  const allocated = allocateForm8949Lots(scheduleDForm8949Lots(input, federal), federal.roundingMode);
  const paginate = <Box extends Form8949ShortBox | Form8949LongBox>(boxes: readonly Box[]) =>
    boxes.flatMap((box) => {
      const entries = allocated.filter((entry) => entry.box === box);
      const pages: Array<{ box: Box; entries: AllocatedForm8949Lot[]; totals: ColumnCents; boxRowCount: number }> = [];
      for (let start = 0; start < entries.length; start += FORM_8949_ROWS_PER_PAGE) {
        const slice = entries.slice(start, start + FORM_8949_ROWS_PER_PAGE);
        pages.push({ box, entries: slice, totals: sumColumns(slice.map(({ amount }) => amount)), boxRowCount: entries.length });
      }
      return pages;
    });
  return { short: paginate(FORM_8949_SHORT_BOXES), long: paginate(FORM_8949_LONG_BOXES) };
}

export function scheduleDSpecialTotals(sd: ScheduleDSummary): { shortTermCents: number; longTermCents: number } {
  return {
    shortTermCents: sumSafeCents([
      sd.form6252ShortTermGainCents ?? 0,
      sd.form8824ShortTermGainCents ?? 0,
      sd.form6781ShortTermGainLossCents ?? 0,
      sd.section1244ShortTermLossCents ?? 0,
      sd.involuntaryConversionShortTermGainCents ?? 0,
      sd.capitalLossSpecialShortTermLossCents ?? 0,
      sd.form4684ShortTermGainCents ?? 0,
      sd.qofInclusionShortTermGainCents ?? 0,
      sd.giftAnnuityShortTermGainCents ?? 0,
    ]),
    longTermCents: sumSafeCents([
      sd.form4797Section1231GainLossCents,
      sd.form6252LongTermGainCents ?? 0,
      sd.form8824LongTermGainCents ?? 0,
      sd.form6781LongTermGainLossCents ?? 0,
      sd.section1244LongTermLossCents ?? 0,
      sd.involuntaryConversionLongTermGainCents ?? 0,
      sd.capitalLossSpecialLongTermLossCents ?? 0,
      sd.form4684LongTermGainCents ?? 0,
      sd.qofInclusionLongTermGainCents ?? 0,
      sd.giftAnnuityLongTermGainCents ?? 0,
    ]),
  };
}

export function printedScheduleD(input: TaxReturnInput, federal: Federal1040Result): ScheduleDPrint {
  const mode = federal.roundingMode;
  const sd = federal.scheduleD;
  const homeSale = federal.individualBreaks?.homeSale;
  const lots = scheduleDForm8949Lots(input, federal);
  const line1b = lineFor(lots, ["A", "G"], mode);
  const line2 = lineFor(lots, ["B", "H"], mode);
  const line3 = lineFor(lots, ["C", "I"], mode, homeSaleRow(homeSale, sd.homeSaleShortTermGainCents ?? 0));
  const line8b = lineFor(lots, ["D", "J"], mode);
  const line9 = lineFor(lots, ["E", "K"], mode);
  const line10 = lineFor(lots, ["F", "L"], mode, homeSaleRow(homeSale, sd.homeSaleTaxableGainCents ?? 0));
  const shortTermGainCents = sumSafeCents([line1b, line2, line3].map((row) => row.totals.gainLossCents));
  const longTermGainCents = sumSafeCents([line8b, line9, line10].map((row) => row.totals.gainLossCents));
  const special = scheduleDSpecialTotals(sd);
  const line4Cents = special.shortTermCents;
  const line5Cents = sd.k1ShortTermGainLossCents;
  const line6Cents = lineRound(input.priorShortTermLossCarryforwardCents, mode);
  const line7Cents = sumSafeCents([shortTermGainCents, line4Cents, line5Cents, -line6Cents]);
  const line11Cents = special.longTermCents;
  const line12Cents = sd.k1LongTermGainLossCents;
  const line13Cents = sd.capitalGainDistributionsCents;
  const line14Cents = lineRound(input.priorLongTermLossCarryforwardCents, mode);
  const line15Cents = sumSafeCents([longTermGainCents, line11Cents, line12Cents, line13Cents, -line14Cents]);
  const line16Cents = sumSafeCents([line7Cents, line15Cents]);
  const allowableCents = sd.allowableCapitalGainLossCents;
  return {
    line1b,
    line2,
    line3,
    line8b,
    line9,
    line10,
    line4Cents,
    line5Cents,
    line6Cents,
    line7Cents,
    line11Cents,
    line12Cents,
    line13Cents,
    line14Cents,
    line15Cents,
    line16Cents,
    allowableCents,
  };
}

export function isScheduleDTriggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const sd = result.federal.scheduleD;
  return (
    form8949Lots(includedCapitalInput(input), result.federal.roundingMode).length > 0 ||
    sd.k1ShortTermGainLossCents !== 0 ||
    sd.k1LongTermGainLossCents !== 0 ||
    (sd.passThroughBasisShortTermGainCents ?? 0) !== 0 ||
    (sd.passThroughBasisLongTermGainCents ?? 0) !== 0 ||
    sd.form4797Section1231GainLossCents !== 0 ||
    input.priorShortTermLossCarryforwardCents !== 0 ||
    input.priorLongTermLossCarryforwardCents !== 0 ||
    (sd.homeSaleShortTermGainCents ?? 0) !== 0 ||
    (sd.homeSaleTaxableGainCents ?? 0) !== 0 ||
    (sd.form6252ShortTermGainCents ?? 0) !== 0 ||
    (sd.form6252LongTermGainCents ?? 0) !== 0 ||
    (sd.form8824ShortTermGainCents ?? 0) !== 0 ||
    (sd.form8824LongTermGainCents ?? 0) !== 0 ||
    (sd.form6781ShortTermGainLossCents ?? 0) !== 0 ||
    (sd.form6781LongTermGainLossCents ?? 0) !== 0 ||
    (sd.section1244ShortTermLossCents ?? 0) !== 0 ||
    (sd.section1244LongTermLossCents ?? 0) !== 0 ||
    (sd.involuntaryConversionShortTermGainCents ?? 0) !== 0 ||
    (sd.involuntaryConversionLongTermGainCents ?? 0) !== 0 ||
    (sd.capitalLossSpecialShortTermLossCents ?? 0) !== 0 ||
    (sd.capitalLossSpecialLongTermLossCents ?? 0) !== 0 ||
    (sd.form4684ShortTermGainCents ?? 0) !== 0 ||
    (sd.form4684LongTermGainCents ?? 0) !== 0 ||
    (sd.qofInclusionShortTermGainCents ?? 0) !== 0 ||
    (sd.qofInclusionLongTermGainCents ?? 0) !== 0 ||
    (sd.giftAnnuityShortTermGainCents ?? 0) !== 0 ||
    (sd.giftAnnuityLongTermGainCents ?? 0) !== 0 ||
    (sd.rate28GainCents ?? 0) !== 0 ||
    (sd.unrecapturedSection1250GainCents ?? 0) !== 0
  );
}

export function isScheduleDNotRequired(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return result.federal.scheduleD.capitalGainDistributionsCents > 0 && !isScheduleDTriggered(input, result);
}

export function shouldAttachScheduleD(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const sd = result.federal.scheduleD;
  return (
    isScheduleDTriggered(input, result) ||
    sd.capitalGainDistributionsCents !== 0 ||
    sd.allowableCapitalGainLossCents !== 0 ||
    sd.combinedCapitalGainLossCents !== 0
  );
}

export function shouldAttachForm8949(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return scheduleDForm8949Lots(input, result.federal).length > 0;
}

export function capitalFormsNeeded(rawInput: TaxReturnInputDraft, result: TaxCalculationResult): { scheduleD: boolean; form8949: boolean } {
  const input = parseExportInput(rawInput);
  return { scheduleD: shouldAttachScheduleD(input, result), form8949: shouldAttachForm8949(input, result) };
}

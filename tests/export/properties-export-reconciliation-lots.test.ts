import { it } from "vitest";
import {
  FORM_1040_FIELDS,
  FORM_8949_ROWS_PER_PAGE,
  FORM_8949_TOTAL_FIELDS,
  type FormFieldValues,
  form8949RowFields,
  mapForm1040Fields,
  mapForm8949Sheets,
  mapScheduleDFields,
  SCHEDULE_D_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { allocateWholeDollarsCents } from "../../src/export/field-format.js";
import { reconcileOfficialPdfFields, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";

import { roundToWholeDollarsCents, sumSafeCents } from "../../src/tax/core/money.js";
import {
  type CapitalLot,
  type FilingStatus,
  type RoundingMode,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mulberry32, runProperty } from "../helpers/property-harness.js";

type Box = "A" | "B" | "C" | "G" | "H" | "I" | "D" | "E" | "F" | "J" | "K" | "L";

const SHORT_BOXES = ["A", "B", "C", "G", "H", "I"] as const satisfies readonly Box[];
const LONG_BOXES = ["D", "E", "F", "J", "K", "L"] as const satisfies readonly Box[];

const GROUPS = [
  {
    boxes: ["A", "G"],
    proceeds: SCHEDULE_D_FIELDS.line1bProceeds,
    basis: SCHEDULE_D_FIELDS.line1bBasis,
    adjustments: SCHEDULE_D_FIELDS.line1bAdjustments,
    gain: SCHEDULE_D_FIELDS.line1bGainLoss,
  },
  {
    boxes: ["B", "H"],
    proceeds: SCHEDULE_D_FIELDS.line2Proceeds,
    basis: SCHEDULE_D_FIELDS.line2Basis,
    adjustments: SCHEDULE_D_FIELDS.line2Adjustments,
    gain: SCHEDULE_D_FIELDS.line2GainLoss,
  },
  {
    boxes: ["C", "I"],
    proceeds: SCHEDULE_D_FIELDS.line3Proceeds,
    basis: SCHEDULE_D_FIELDS.line3Basis,
    adjustments: SCHEDULE_D_FIELDS.line3Adjustments,
    gain: SCHEDULE_D_FIELDS.line3GainLoss,
  },
  {
    boxes: ["D", "J"],
    proceeds: SCHEDULE_D_FIELDS.line8bProceeds,
    basis: SCHEDULE_D_FIELDS.line8bBasis,
    adjustments: SCHEDULE_D_FIELDS.line8bAdjustments,
    gain: SCHEDULE_D_FIELDS.line8bGainLoss,
  },
  {
    boxes: ["E", "K"],
    proceeds: SCHEDULE_D_FIELDS.line9Proceeds,
    basis: SCHEDULE_D_FIELDS.line9Basis,
    adjustments: SCHEDULE_D_FIELDS.line9Adjustments,
    gain: SCHEDULE_D_FIELDS.line9GainLoss,
  },
  {
    boxes: ["F", "L"],
    proceeds: SCHEDULE_D_FIELDS.line10Proceeds,
    basis: SCHEDULE_D_FIELDS.line10Basis,
    adjustments: SCHEDULE_D_FIELDS.line10Adjustments,
    gain: SCHEDULE_D_FIELDS.line10GainLoss,
  },
] as const satisfies ReadonlyArray<{ boxes: readonly Box[]; proceeds: string; basis: string; adjustments: string; gain: string }>;

function same(label: string, actual: number, expected: number): void {
  if (actual !== expected) throw new Error(`${label}: ${actual} !== ${expected}`);
}

function parseAmount(text: string | undefined): number {
  if (text === undefined || text.trim() === "") return 0;
  const trimmed = text.trim();
  const paren = trimmed.startsWith("(") && trimmed.endsWith(")");
  const body = (paren ? trimmed.slice(1, -1) : trimmed).replace(/[$,\s]/g, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(body);
  if (!match) throw new Error(`Cannot parse amount "${text}"`);
  const cents = Number(match[2]) * 100 + Number((match[3] ?? "").padEnd(2, "0"));
  return paren || match[1] === "-" ? -cents : cents;
}

function boxOf(lot: CapitalLot): Box {
  if (lot.source === "crypto") {
    if (lot.reportedOn1099B === false) return lot.term === "short" ? "I" : "L";
    if (lot.covered) return lot.term === "short" ? "G" : "J";
    return lot.term === "short" ? "H" : "K";
  }
  if (lot.reportedOn1099B === false) return lot.term === "short" ? "C" : "F";
  if (lot.covered) return lot.term === "short" ? "A" : "D";
  return lot.term === "short" ? "B" : "E";
}

type ExpectedColumns = ReadonlyMap<string, { basis: number; adjustment: number }>;

function entered(cents: number, wholeDollar: boolean): number {
  return wholeDollar ? roundToWholeDollarsCents(cents) : cents;
}

function assertPages(
  columns: ExpectedColumns,
  part: 1 | 2,
  lots: readonly CapitalLot[],
  boxes: readonly Box[],
  pages: Array<{ box: Box; fields: FormFieldValues }>,
  wholeDollar: boolean,
  label: string,
): Array<{ box: Box; description: string; proceeds: number; basis: number; adjustment: number; gain: number }> {
  const expected = boxes.flatMap((box) => lots.filter((lot) => boxOf(lot) === box));
  const printed: Array<{ box: Box; description: string; proceeds: number; basis: number; adjustment: number; gain: number }> = [];
  const totalNames =
    part === 1
      ? {
          proceeds: FORM_8949_TOTAL_FIELDS.part1Proceeds,
          basis: FORM_8949_TOTAL_FIELDS.part1Basis,
          adjustments: FORM_8949_TOTAL_FIELDS.part1Adjustments,
          gain: FORM_8949_TOTAL_FIELDS.part1GainLoss,
        }
      : {
          proceeds: FORM_8949_TOTAL_FIELDS.part2Proceeds,
          basis: FORM_8949_TOTAL_FIELDS.part2Basis,
          adjustments: FORM_8949_TOTAL_FIELDS.part2Adjustments,
          gain: FORM_8949_TOTAL_FIELDS.part2GainLoss,
        };
  for (const page of pages) {
    let proceeds = 0;
    let basis = 0;
    let adjustment = 0;
    let gain = 0;
    let count = 0;
    for (let index = 0; index < FORM_8949_ROWS_PER_PAGE; index++) {
      const fields = form8949RowFields(part, index);
      const description = page.fields.text[fields.description];
      if (description === undefined) continue;
      const rowProceeds = parseAmount(page.fields.text[fields.proceeds]);
      const rowBasis = parseAmount(page.fields.text[fields.basis]);
      const rowAdjustment = parseAmount(page.fields.text[fields.adjustment]);
      const rowGain = parseAmount(page.fields.text[fields.gainLoss]);
      same(`${label} ${description} (h)`, rowGain, rowProceeds - rowBasis + rowAdjustment);
      proceeds += rowProceeds;
      basis += rowBasis;
      adjustment += rowAdjustment;
      gain += rowGain;
      count += 1;
      printed.push({ box: page.box, description, proceeds: rowProceeds, basis: rowBasis, adjustment: rowAdjustment, gain: rowGain });
    }
    if (count === 0) throw new Error(`${label}: empty ${page.box} page`);
    same(`${label} ${page.box} page proceeds`, parseAmount(page.fields.text[totalNames.proceeds]), proceeds);
    same(`${label} ${page.box} page basis`, parseAmount(page.fields.text[totalNames.basis]), basis);
    same(`${label} ${page.box} page gain`, parseAmount(page.fields.text[totalNames.gain]), gain);
    const adjustmentText = page.fields.text[totalNames.adjustments];
    if ((adjustment === 0) !== (adjustmentText === undefined)) {
      throw new Error(`${label}: ${page.box} adjustment total presence`);
    }
    same(`${label} ${page.box} page adjustment`, parseAmount(adjustmentText), adjustment);
  }
  same(`${label} rows`, printed.length, expected.length);
  printed.forEach((row, index) => {
    const lot = expected[index];
    if (!lot) throw new Error(`${label}: missing lot ${index}`);
    if (row.box !== boxOf(lot)) throw new Error(`${label}: ${lot.description} printed in box ${row.box}`);
    if (row.description !== lot.description) throw new Error(`${label}: ${row.description} !== ${lot.description}`);
    if (wholeDollar) {
      for (const [col, actualVal, exactVal] of [
        ["proceeds", row.proceeds, lot.proceedsCents],
        ["basis", row.basis, columns.get(lot.id)?.basis ?? lot.costBasisCents],
        ["adjustment", row.adjustment, columns.get(lot.id)?.adjustment ?? 0],
      ] as const) {
        if (actualVal % 100 !== 0) throw new Error(`${label} ${lot.description} ${col}: non-whole-dollar ${actualVal}`);
        if (Math.abs(actualVal - exactVal) >= 100)
          throw new Error(`${label} ${lot.description} ${col}: |${actualVal} - ${exactVal}| >= 100`);
      }
    } else {
      same(`${label} ${lot.description} proceeds`, row.proceeds, lot.proceedsCents);
      same(`${label} ${lot.description} basis`, row.basis, columns.get(lot.id)?.basis ?? lot.costBasisCents);
      same(`${label} ${lot.description} adjustment`, row.adjustment, columns.get(lot.id)?.adjustment ?? 0);
    }
  });
  return printed;
}

function reconcile(draft: TaxReturnInputDraft, label: string, columns: ExpectedColumns = new Map()): void {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const wholeDollar = input.roundingMode === "wholeDollar";
  const sheets = mapForm8949Sheets(input, result).sheets;
  const scheduleD = mapScheduleDFields(input, result);
  const form1040 = mapForm1040Fields(input, result);
  const part1 = sheets.flatMap((sheet) => (sheet.part1 ? [sheet.part1] : []));
  const part2 = sheets.flatMap((sheet) => (sheet.part2 ? [sheet.part2] : []));
  const printedRows = [
    ...assertPages(columns, 1, input.capitalLots, SHORT_BOXES, part1, wholeDollar, `${label} short`),
    ...assertPages(columns, 2, input.capitalLots, LONG_BOXES, part2, wholeDollar, `${label} long`),
  ];
  for (const group of GROUPS) {
    const matched = input.capitalLots.filter((lot) => (group.boxes as readonly Box[]).includes(boxOf(lot)));
    const proceeds = entered(
      matched.reduce((sum, lot) => sum + lot.proceedsCents, 0),
      wholeDollar,
    );
    const basis = entered(
      matched.reduce((sum, lot) => sum + (columns.get(lot.id)?.basis ?? lot.costBasisCents), 0),
      wholeDollar,
    );
    const adjustment = entered(
      matched.reduce((sum, lot) => sum + (columns.get(lot.id)?.adjustment ?? 0), 0),
      wholeDollar,
    );
    const gain = proceeds - basis + adjustment;
    const groupPrinted = printedRows.filter((row) => (group.boxes as readonly Box[]).includes(row.box));
    if (wholeDollar) {
      same(
        `${label} 8949 group ${group.proceeds}`,
        groupPrinted.reduce((sum, row) => sum + row.proceeds, 0),
        proceeds,
      );
      same(
        `${label} 8949 group ${group.basis}`,
        groupPrinted.reduce((sum, row) => sum + row.basis, 0),
        basis,
      );
      same(
        `${label} 8949 group ${group.adjustments}`,
        groupPrinted.reduce((sum, row) => sum + row.adjustment, 0),
        adjustment,
      );
      same(
        `${label} 8949 group ${group.gain}`,
        groupPrinted.reduce((sum, row) => sum + row.gain, 0),
        gain,
      );
    }
    const present = matched.length > 0;
    const read = (name: string): number => {
      const raw = scheduleD.text[name];
      if (!present) {
        if (raw !== undefined) throw new Error(`${label}: unexpected ${name}`);
        return 0;
      }
      if (raw === undefined) throw new Error(`${label}: missing ${name}`);
      return parseAmount(raw);
    };
    same(`${label} ${group.proceeds}`, read(group.proceeds), proceeds);
    same(`${label} ${group.basis}`, read(group.basis), basis);
    same(`${label} ${group.adjustments}`, read(group.adjustments), adjustment);
    const printedGain = read(group.gain);
    same(`${label} ${group.gain}`, printedGain, gain);
    if (present) same(`${label} ${group.gain} (h)`, printedGain, proceeds - basis + adjustment);
  }
  const line7a = parseAmount(form1040.text[FORM_1040_FIELDS.line7aCapitalGainLoss]);
  const line1z = parseAmount(form1040.text[FORM_1040_FIELDS.line1zTotalWages]);
  const line2b = parseAmount(form1040.text[FORM_1040_FIELDS.line2bTaxableInterest]);
  const line3b = parseAmount(form1040.text[FORM_1040_FIELDS.line3bOrdinaryDividends]);
  const line8 = parseAmount(form1040.text[FORM_1040_FIELDS.line8OtherIncome]);
  const line9 = parseAmount(form1040.text[FORM_1040_FIELDS.line9TotalIncome]);
  const line10 = parseAmount(form1040.text[FORM_1040_FIELDS.line10Adjustments]);
  const line11 = parseAmount(form1040.text[FORM_1040_FIELDS.line11aAgi]);
  same(
    `${label} line 7`,
    parseAmount(scheduleD.text[SCHEDULE_D_FIELDS.line7NetShortTerm]),
    result.federal.scheduleD.netShortTermGainLossCents,
  );
  same(`${label} line 7a`, line7a, result.federal.scheduleD.allowableCapitalGainLossCents);
  same(`${label} line 9`, line9, line1z + line2b + line3b + line7a + line8);
  same(`${label} line 11`, line11, line9 - line10);
  same(`${label} engine line 9`, line9, result.federal.totalIncomeCents);
  same(`${label} engine line 11`, line11, result.federal.agiCents);
}

function hundredLots(): TaxReturnInputDraft["capitalLots"] {
  return Array.from({ length: 100 }, (_, index) => ({
    id: `h${index}`,
    description: `H${index}`,
    source: "1099-b" as const,
    broker: "Broker",
    term: "short" as const,
    covered: true,
    proceedsCents: 149,
    costBasisCents: 0,
  }));
}

it("keeps Form 1040 line 7a inside line 9 and AGI for boundary lot counts up to 500", () => {
  for (const mode of ["cents", "wholeDollar"] as const) {
    const draft: TaxReturnInputDraft = { taxYear: 2025, roundingMode: mode, capitalLots: hundredLots() };
    reconcile(draft, `hundred ${mode}`);
    const result = calculateReturn(draft);
    same(`hundred ${mode} line 7a`, result.federal.scheduleD.allowableCapitalGainLossCents, 14_900);
    same(`hundred ${mode} line 9`, result.federal.totalIncomeCents, 14_900);
    same(`hundred ${mode} line 11`, result.federal.agiCents, 14_900);
  }
  const cross: TaxReturnInputDraft = {
    taxYear: 2025,
    roundingMode: "wholeDollar",
    capitalLots: [
      {
        id: "a",
        description: "HALF-A",
        source: "1099-b",
        broker: "Broker",
        term: "short",
        covered: true,
        proceedsCents: 50,
        costBasisCents: 0,
      },
      {
        id: "b",
        description: "HALF-B",
        source: "1099-b",
        broker: "Broker",
        term: "short",
        covered: false,
        proceedsCents: 50,
        costBasisCents: 0,
      },
    ],
  };
  reconcile(cross, "cross-box");
  const crossResult = calculateReturn(cross);
  const crossScheduleD = mapScheduleDFields(cross, crossResult).text;
  same("cross-box engine", crossResult.federal.scheduleD.allowableCapitalGainLossCents, 200);
  same("cross-box line 1b", parseAmount(crossScheduleD[SCHEDULE_D_FIELDS.line1bProceeds]), 100);
  same("cross-box line 2", parseAmount(crossScheduleD[SCHEDULE_D_FIELDS.line2Proceeds]), 100);
  same("cross-box line 7", parseAmount(crossScheduleD[SCHEDULE_D_FIELDS.line7NetShortTerm]), 200);

  const rng = mulberry32(8949032);
  const pick = (min: number, max: number) => min + Math.floor(rng() * (max - min + 1));
  const statuses = ["single", "mfj", "hoh", "mfs"] as const satisfies readonly FilingStatus[];
  const kinds = [
    { term: "short" as const, source: "1099-b" as const, covered: true },
    { term: "short" as const, source: "1099-b" as const, covered: false },
    { term: "short" as const, source: "1099-b" as const, covered: true, reportedOn1099B: false as const },
    { term: "short" as const, source: "crypto" as const, covered: false },
    { term: "long" as const, source: "1099-b" as const, covered: true },
    { term: "long" as const, source: "1099-b" as const, covered: false },
    { term: "long" as const, source: "1099-b" as const, covered: true, reportedOn1099B: false as const },
    { term: "long" as const, source: "crypto" as const, covered: false },
  ];
  const pageWindows = [1, 2, 3, 4, 5].flatMap((page) =>
    Array.from({ length: 17 }, (_, offset) => page * 8 * FORM_8949_ROWS_PER_PAGE - 8 + offset),
  );
  const counts = [...new Set([...Array.from({ length: 24 }, (_, index) => index + 1), ...pageWindows, 497, 498, 499, 500])];
  for (const count of counts) {
    const columns = new Map<string, { basis: number; adjustment: number }>();
    const capitalLots = Array.from({ length: count }, (_, index) => {
      const kind = kinds[index % kinds.length]!;
      const correction = pick(-250, 250);
      const wash = Math.floor(index / kinds.length) % 2 ? 125 : 0;
      const proceedsCents = pick(0, 40) * 100 + pick(0, 99);
      const correctedBasis = (wash ? proceedsCents + wash : 0) + pick(3, 40) * 100 + pick(0, 99);
      const brokerBasis = correctedBasis + correction;
      const id = `l${index}`;
      columns.set(id, kind.covered ? { basis: brokerBasis, adjustment: correction + wash } : { basis: correctedBasis, adjustment: wash });
      return {
        id,
        description: `L${index}`,
        broker: "Broker",
        proceedsCents,
        costBasisCents: brokerBasis,
        ...kind,
        adjustmentCents: correction + wash,
        adjustmentCode: wash ? "BW" : "B",
        washSaleDisallowedCents: wash,
      };
    });
    const draft = {
      taxYear: 2025 as const,
      filingStatus: statuses[count % statuses.length]!,
      capitalLots,
      w2s: [{ id: "w", owner: "primary" as const, employer: "Co", box1WagesCents: 20_000 + (count % 100), box2FedWithheldCents: 1_000 }],
      form1099Ints: [{ id: "int", payer: "Bank", box1InterestCents: count % 100 }],
      adjustmentsToIncomeCents: count % 50,
    };
    for (const roundingMode of ["cents", "wholeDollar"] as const satisfies readonly RoundingMode[]) {
      reconcile({ ...draft, roundingMode }, `${roundingMode} ${count}`, columns);
    }
  }
}, 120_000);

it("allocateWholeDollarsCents conserves cents for negative, mixed-sign, and zero totals", () => {
  same("empty sum", sumSafeCents(allocateWholeDollarsCents([], 500)), 0);
  if (allocateWholeDollarsCents([], 500).length !== 0) throw new Error("empty input must allocate empty output");
  const zero = allocateWholeDollarsCents([0, 0, 0], 0);
  if (zero.some((value) => value !== 0)) throw new Error(`zero total must stay zero: ${zero.join(",")}`);
  const negativeAmounts = [-149, -149];
  const negative = allocateWholeDollarsCents(negativeAmounts, sumSafeCents(negativeAmounts));
  same("negative total", sumSafeCents(negative), roundToWholeDollarsCents(sumSafeCents(negativeAmounts)));
  negative.forEach((value, index) => {
    if (value % 100 !== 0) throw new Error(`negative row ${index} not whole-dollar: ${value}`);
    if (Math.abs(value - negativeAmounts[index]!) >= 100) throw new Error(`negative row ${index} drifted >= 100: ${value}`);
  });
  for (const bad of [[1.5], [Number.NaN], [Number.MAX_SAFE_INTEGER + 1]]) {
    let threw = false;
    try {
      allocateWholeDollarsCents(bad, 0);
    } catch {
      threw = true;
    }
    if (!threw) throw new Error(`unsafe cents must throw: ${bad.join(",")}`);
  }

  runProperty({
    name: "whole-dollar allocation conserves the rounded total",
    runs: 200,
    baseSeed: 0xa110c1,
    generate: (rng) => ({
      amounts: Array.from({ length: rng.int(0, 6) }, () => rng.cents(-200, 200)),
      arbitraryTargetCents: rng.cents(-200, 200),
    }),
    check: ({ amounts, arbitraryTargetCents }) => {
      const roundedTotal = roundToWholeDollarsCents(sumSafeCents(amounts));
      const allocated = allocateWholeDollarsCents(amounts, sumSafeCents(amounts));
      same("allocated length", allocated.length, amounts.length);
      same("allocated sum", sumSafeCents(allocated), roundedTotal);
      allocated.forEach((value, index) => {
        if (value % 100 !== 0) throw new Error(`row ${index} not whole-dollar: ${value}`);
        if (Math.abs(value - amounts[index]!) >= 100) throw new Error(`row ${index} drifted >= 100 from ${amounts[index]!}: ${value}`);
      });

      if (amounts.length > 0) {
        const arbitrary = allocateWholeDollarsCents(amounts, arbitraryTargetCents);
        same("arbitrary-target sum", sumSafeCents(arbitrary), roundToWholeDollarsCents(arbitraryTargetCents));
        if (arbitrary.some((value) => value % 100 !== 0)) throw new Error(`arbitrary-target rows not whole-dollar: ${arbitrary.join(",")}`);
      }
    },
  });
});

it("runtime TXF and Form 8949 reconciliation accepts fractional-cent lots in both rounding modes", () => {
  runProperty({
    name: "mode-aware runtime reconciliation for fractional-cent lots",
    runs: 60,
    baseSeed: 0x8949_7f01,
    generate: (rng) => ({
      filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
      lots: Array.from({ length: rng.int(1, 6) }, (_, index) => {
        const kind = rng.pick([
          { term: "short" as const, source: "1099-b" as const, covered: true },
          { term: "short" as const, source: "1099-b" as const, covered: false },
          { term: "short" as const, source: "crypto" as const, covered: true },
          { term: "long" as const, source: "1099-b" as const, covered: true },
          { term: "long" as const, source: "1099-b" as const, covered: false },
          { term: "long" as const, source: "crypto" as const, covered: false },
        ]);
        const adjustmentKind = rng.int(0, 2);
        return {
          id: `p${index}`,
          broker: "Broker",
          description: `P${index}`,
          proceedsCents: rng.int(0, 9999),
          costBasisCents: rng.int(0, 9999),
          ...kind,
          ...(adjustmentKind === 1 ? { adjustmentCents: rng.int(-2000, 2000), adjustmentCode: "B" as const } : {}),
          ...(adjustmentKind === 2 ? { washSaleDisallowedCents: rng.int(0, 2000) } : {}),
        };
      }),
    }),
    check: ({ filingStatus, lots }) => {
      for (const roundingMode of ["cents", "wholeDollar"] as const) {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus,
          roundingMode,
          state: "none",
          w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
          capitalLots: lots,
        };
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(draft);
        let txf: string;
        try {
          txf = exportTxf(parsed, result);
        } catch (error) {
          throw new Error(`${roundingMode}: valid TXF export rejected: ${(error as Error).message}`);
        }
        try {
          reconcileTxfExport(parsed, result, txf);
          reconcileOfficialPdfFields(draft, result, { form8949Sheets: mapForm8949Sheets(draft, result).sheets });
        } catch (error) {
          throw new Error(`${roundingMode}: valid export failed reconciliation: ${(error as Error).message}`);
        }
      }
    },
  });
});

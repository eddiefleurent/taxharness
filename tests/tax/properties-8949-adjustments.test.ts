import { describe, expect, it } from "vitest";
import { ExtractedCapitalLotSchema, toEngineRecords } from "../../src/ai/extracted.js";
import {
  FORM_8949_TOTAL_FIELDS,
  form8949RowFields,
  mapForm8949Sheets,
  mapScheduleDFields,
  SCHEDULE_D_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { parseBrokerCsv } from "../../src/parsers/broker-csv.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import {
  effectiveWashSaleCents,
  esppBasisAdjustmentCents,
  form8949AdjustmentCents,
  form8949AdjustmentCode,
  form8949GainLossCents,
} from "../../src/tax/core/capital-adjustments.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { CapitalLotSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { currentYearDispositionGainCents } from "../../src/tax/states/dispositions.js";
import { type FixtureSheet, makeXls, makeXlsx, WEALTHFRONT_HEADER } from "../helpers/excel-fixtures.js";
import { runProperty } from "../helpers/property-harness.js";

const base = {
  id: "lot",
  source: "1099-b",
  broker: "Broker",
  description: "Equity compensation",
  term: "short",
  covered: true,
  proceedsCents: 0,
  costBasisCents: 0,
} as const;

function engineLots(payload: Parameters<typeof toEngineRecords>[0]) {
  const converted = toEngineRecords(payload);
  if (converted.kind !== "1099_b") throw new Error("Expected capital lots");
  return converted.records;
}

describe("Form 8949 adjustment properties", () => {
  it("reduces zero-basis RSU and ESPP gains by the full signed code B adjustment", () => {
    for (let i = 1; i <= 80; i++) {
      const proceedsCents = 847 * i;
      for (const gainCents of [-31 * i, 0, 21 * i]) {
        const adjustmentCents = gainCents - proceedsCents;
        const term = i % 2 ? "short" : "long";
        const lot = CapitalLotSchema.parse({
          ...base,
          description: i % 2 ? "RSU" : "ESPP",
          term,
          proceedsCents,
          adjustmentCode: "B",
          adjustmentCents,
        });
        const { scheduleD } = calculateReturn({ taxYear: 2025, capitalLots: [lot] }).federal;
        expect(scheduleD.combinedCapitalGainLossCents).toBe(gainCents);
        expect(scheduleD[`${term}TermAdjustmentsCents`]).toBe(adjustmentCents);
      }
    }
  });

  it("uses the signed net column (g) exactly once with BW and a dedicated wash amount", () => {
    for (let i = 1; i <= 64; i++) {
      const proceedsCents = 830 * i;
      const washSaleDisallowedCents = 100 * i;
      for (const basisCorrection of [50 * i, 100 * i, 160 * i]) {
        const adjustmentCents = washSaleDisallowedCents - basisCorrection;
        const csv = [
          "Description,(d) Proceeds,(e) Cost or other basis,Wash Sale,(f),(g),(h) Gain or (loss),Term",
          [
            "Equity sale",
            proceedsCents / 100,
            0,
            washSaleDisallowedCents / 100,
            "WB",
            adjustmentCents / 100,
            (proceedsCents + adjustmentCents) / 100,
            "short",
          ].join(","),
        ].join("\n");
        const imported = parseBrokerCsv(csv);
        expect(imported.warnings.filter((warning) => !/no coverage column/.test(warning))).toEqual([]);
        expect(imported.capitalLots[0]).toMatchObject({ adjustmentCode: "BW", adjustmentCents, washSaleDisallowedCents });
        const extracted = ExtractedCapitalLotSchema.parse({
          ...base,
          proceedsCents,
          washSaleDisallowedCents,
          adjustmentCode: "w,b",
          adjustmentCents,
          gainOrLossCents: proceedsCents + adjustmentCents,
        });
        const payload = { kind: "1099_b", records: [extracted] } as const satisfies Parameters<typeof toEngineRecords>[0];
        const records = engineLots(payload);
        expect(records[0]).toMatchObject({ adjustmentCode: "BW", adjustmentCents });
        const result = calculateReturn({ taxYear: 2025, capitalLots: records });
        expect(result.invariants).toEqual([]);
        expect(result.federal.scheduleD.shortTermWashSalesCents).toBe(washSaleDisallowedCents);
        expect(result.federal.scheduleD.combinedCapitalGainLossCents).toBe(proceedsCents + adjustmentCents);
      }
    }
  });

  it("keeps legacy wash calculations and distinguishes absent adjustments from printed zero", () => {
    for (let i = 1; i <= 64; i++) {
      const proceedsCents = 107 * i;
      const washSaleDisallowedCents = 71 * i;
      for (const loss of [-30 * i, 0, 40 * i, 90 * i]) {
        const record = { ...base, proceedsCents, costBasisCents: proceedsCents + loss, washSaleDisallowedCents };
        const blank = ExtractedCapitalLotSchema.parse(record);
        const zero = ExtractedCapitalLotSchema.parse({ ...record, adjustmentCents: 0, adjustmentCode: "BW" });
        expect(blank.adjustmentCents).toBeNull();
        expect(zero.adjustmentCents).toBe(0);
        const a = { kind: "1099_b", records: [blank] } as const satisfies Parameters<typeof toEngineRecords>[0];
        const b = { kind: "1099_b", records: [zero] } as const satisfies Parameters<typeof toEngineRecords>[0];
        expect(toEngineRecords(a)).not.toEqual(toEngineRecords(b));
        const legacy = calculateReturn({ taxYear: 2025, capitalLots: engineLots(a) });
        expect(legacy.federal.scheduleD.combinedCapitalGainLossCents).toBe(-loss + Math.min(washSaleDisallowedCents, Math.max(0, loss)));
        expect(legacy.invariants.some((v) => v.code === "WASH_SALE_EXCEEDS_LOSS")).toBe(washSaleDisallowedCents > Math.max(0, loss));
        const explicit = calculateReturn({ taxYear: 2025, capitalLots: engineLots(b) });
        expect(explicit.federal.scheduleD.combinedCapitalGainLossCents).toBe(-loss || 0);
      }
    }
  });

  it("preserves signs at safe cent bounds and rejects unsafe inputs and sums", () => {
    for (const sign of [-1, 1]) {
      for (let i = 0; i < 48; i++) {
        const magnitude = Number.MAX_SAFE_INTEGER - i;
        const adjustmentCents = sign * magnitude;
        const lot = CapitalLotSchema.parse({ ...base, adjustmentCode: "O", adjustmentCents });
        expect(form8949AdjustmentCents(lot)).toBe(adjustmentCents);
        expect(form8949GainLossCents(sign * i, 0, adjustmentCents)).toBe(sign * Number.MAX_SAFE_INTEGER);
        expect(() => form8949GainLossCents(sign * (i + 1), 0, adjustmentCents)).toThrow(RangeError);
      }
      const adjustmentCents = sign * (Number.MAX_SAFE_INTEGER + 1);
      expect(CapitalLotSchema.safeParse({ ...base, adjustmentCents }).success).toBe(false);
      expect(ExtractedCapitalLotSchema.safeParse({ ...base, adjustmentCents }).success).toBe(false);
    }
  });

  it("round-trips signed adjustments through CSV, both Excel formats, and form fields", async () => {
    const sheet: FixtureSheet = { name: "Equity sales", rows: [WEALTHFRONT_HEADER] };
    for (let i = 1; i <= 11; i++) {
      const adjustment = i % 2 ? -2 * i : i;
      sheet.rows.push([
        `Equity lot ${i}`,
        "Various",
        "06/01/2025",
        20 * i,
        0,
        adjustment < 0 ? "B" : "O",
        adjustment,
        20 * i + adjustment,
        "Short-term",
      ]);
    }
    const imports = await Promise.all([
      parseExcel1099(makeXls([sheet])),
      parseExcel1099(makeXlsx([sheet])),
      parseBrokerCsv(sheet.rows.map((row) => row.join(",")).join("\n")),
    ]);
    for (const { capitalLots } of imports) {
      const input = { taxYear: 2025, capitalLots } as const;
      const result = calculateReturn(input);
      const { sheets } = mapForm8949Sheets(input, result);
      const text = sheets[0]!.part1!.fields.text;
      for (const [index, lot] of capitalLots.entries()) {
        const i = index + 1;
        const expectedDollars = i % 2 ? -2 * i : i;
        const fields = form8949RowFields(1, index);
        expect(lot.adjustmentCents).toBe(100 * expectedDollars);
        expect(text[fields.code]).toBe(expectedDollars < 0 ? "B" : "O");
        expect(text[fields.adjustment]).toBe(expectedDollars < 0 ? `(${-expectedDollars}.00)` : `${expectedDollars}.00`);
        expect(text[fields.gainLoss]).toBe(`${20 * i + expectedDollars}.00`);
      }
      expect(text[FORM_8949_TOTAL_FIELDS.part1Adjustments]).toBe("(42.00)");
      expect(mapScheduleDFields(input, result).text[SCHEDULE_D_FIELDS.line1bAdjustments]).toBe("(42.00)");
      expect(result.federal.scheduleD.shortTermAdjustmentsCents).toBe(-4200);
    }
  });

  it("normalizes code-W and uncoded wash-equivalent extractions in toEngineLot while clamping direct code-W and ESPP lots", () => {
    runProperty({
      name: "code-W normalization, clamping, and ESPP preservation",
      runs: 150,
      baseSeed: 0x8949_0001,
      generate: (rng) => ({
        proceedsCents: rng.cents(0, 200_000),
        costBasisCents: rng.cents(0, 200_000),
        washCents: rng.cents(0, 200_000),
        esppOrdinaryIncomeCents: rng.bool(0.5) ? rng.cents(1, 50_000) : 0,
        term: rng.pick(["short", "long"] as const),
      }),
      check: ({ proceedsCents, costBasisCents, washCents, esppOrdinaryIncomeCents, term }) => {
        const extractedW = ExtractedCapitalLotSchema.parse({
          ...base,
          term,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: washCents,
          adjustmentCode: "W",
          adjustmentCents: washCents,
          gainOrLossCents: null,
        });
        const [normalizedW] = engineLots({ kind: "1099_b", records: [extractedW] });
        expect(normalizedW!.washSaleDisallowedCents).toBe(washCents);
        expect(normalizedW!.adjustmentCents).toBeUndefined();
        expect(normalizedW!.adjustmentCode).toBeUndefined();

        const extractedUncodedZero = ExtractedCapitalLotSchema.parse({
          ...base,
          term,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: 0,
          adjustmentCents: 0,
          gainOrLossCents: null,
        });
        const [normalizedUncodedZero] = engineLots({ kind: "1099_b", records: [extractedUncodedZero] });
        expect(normalizedUncodedZero!.adjustmentCents).toBeUndefined();

        const extractedUncodedWash = ExtractedCapitalLotSchema.parse({
          ...base,
          term,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: washCents,
          adjustmentCents: washCents,
          gainOrLossCents: null,
        });
        const [normalizedUncodedWash] = engineLots({ kind: "1099_b", records: [extractedUncodedWash] });
        expect(normalizedUncodedWash!.adjustmentCents).toBeUndefined();
        expect(normalizedUncodedWash!.washSaleDisallowedCents).toBe(washCents);

        const extractedUncodedZeroWithWash = ExtractedCapitalLotSchema.parse({
          ...base,
          term,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: washCents,
          adjustmentCents: 0,
          gainOrLossCents: null,
        });
        const [normalizedUncodedZeroWithWash] = engineLots({ kind: "1099_b", records: [extractedUncodedZeroWithWash] });
        expect(normalizedUncodedZeroWithWash!.adjustmentCents).toBe(washCents === 0 ? undefined : 0);

        const directLot = CapitalLotSchema.parse({
          ...base,
          term,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: 0,
          adjustmentCode: "W",
          adjustmentCents: washCents,
          ...(esppOrdinaryIncomeCents > 0 ? { esppOrdinaryIncomeCents } : {}),
        });
        const expectedEspp = esppOrdinaryIncomeCents > 0 ? -esppOrdinaryIncomeCents : 0;
        const economicLoss = Math.max(0, costBasisCents + esppOrdinaryIncomeCents - proceedsCents);
        const expectedWash = Math.min(washCents, economicLoss);
        expect(esppBasisAdjustmentCents(directLot)).toBe(expectedEspp);
        expect(effectiveWashSaleCents(directLot)).toBe(expectedWash);
        expect(form8949AdjustmentCents(directLot)).toBe(expectedWash + expectedEspp);
        const expectedCode = [expectedEspp < 0 ? "B" : "", expectedWash > 0 ? "W" : ""].join("");
        expect(form8949AdjustmentCode(directLot)).toBe(expectedCode);

        const res = calculateReturn({ taxYear: 2025, capitalLots: [directLot] });
        expect(res.federal.scheduleD[`${term}TermAdjustmentsCents`]).toBe(expectedWash + expectedEspp);
        expect(res.federal.scheduleD[`${term}TermWashSalesCents`]).toBe(expectedWash);
        expect(res.invariants.some((v) => v.code === "WASH_SALE_EXCEEDS_LOSS")).toBe(washCents > economicLoss);
      },
    });
  });

  it("combines non-W adjustments with clamped wash sales without double-counting BW or QW lots", () => {
    runProperty({
      name: "non-W adjustment combined with wash sale vs pre-combined BW/QW",
      runs: 150,
      baseSeed: 0x8949_0002,
      generate: (rng) => ({
        proceedsCents: rng.cents(0, 50_000),
        costBasisCents: rng.cents(0, 50_000),
        nonWashAdjustmentCents: rng.cents(-15_000, 15_000),
        washCents: rng.cents(0, 30_000),
        nonWCode: rng.pick(["B", "O", undefined] as const),
        preCombinedCode: rng.pick(["BW", "QW"] as const),
        term: rng.pick(["short", "long"] as const),
      }),
      check: ({ proceedsCents, costBasisCents, nonWashAdjustmentCents, washCents, nonWCode, preCombinedCode, term }) => {
        const separateLot = CapitalLotSchema.parse({
          ...base,
          term,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: washCents,
          adjustmentCents: nonWashAdjustmentCents,
          ...(nonWCode ? { adjustmentCode: nonWCode } : {}),
        });
        const economicLoss = Math.max(0, costBasisCents - nonWashAdjustmentCents - proceedsCents);
        const expectedWash = Math.min(washCents, economicLoss);
        const expectedTotal = nonWashAdjustmentCents + expectedWash;
        const expectedCode = [...new Set([...(nonWCode ? [nonWCode] : []), ...(expectedWash > 0 ? ["W"] : [])])].sort().join("");

        expect(effectiveWashSaleCents(separateLot)).toBe(expectedWash);
        expect(form8949AdjustmentCents(separateLot)).toBe(expectedTotal);
        expect(form8949AdjustmentCode(separateLot)).toBe(expectedCode);

        const separateResult = calculateReturn({ taxYear: 2025, capitalLots: [separateLot] });
        expect(separateResult.federal.scheduleD[`${term}TermWashSalesCents`]).toBe(expectedWash);
        expect(separateResult.federal.scheduleD[`${term}TermAdjustmentsCents`]).toBe(expectedTotal);
        expect(separateResult.federal.scheduleD.combinedCapitalGainLossCents).toBe(proceedsCents - costBasisCents + expectedTotal);
        expect(separateResult.invariants.some((v) => v.code === "WASH_SALE_EXCEEDS_LOSS")).toBe(washCents > economicLoss);

        const preCombinedLot = CapitalLotSchema.parse({
          ...base,
          term,
          proceedsCents,
          costBasisCents,
          washSaleDisallowedCents: washCents,
          adjustmentCents: nonWashAdjustmentCents,
          adjustmentCode: preCombinedCode,
        });
        expect(effectiveWashSaleCents(preCombinedLot)).toBe(washCents);
        expect(form8949AdjustmentCents(preCombinedLot)).toBe(nonWashAdjustmentCents);
        expect(form8949AdjustmentCode(preCombinedLot)).toBe(preCombinedCode);
      },
    });
  });

  it("imports $0.00 placeholder and combined non-W wash sales consistently across CSV, Excel, PDF, Schedule D, and state math", async () => {
    const zeroHeaders = ["Description", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Wash Sale", "Adjustment", "Term"];
    const zeroRow = ["AAPL", "01/02/2025", "02/03/2025", 1000, 1500, 500, 0, "Short"];
    const zeroCsv = `${zeroHeaders.join(",")}\nAAPL,01/02/2025,02/03/2025,1000.00,1500.00,500.00,0.00,Short`;
    const zeroSheet: FixtureSheet = { name: "Wash Sales", rows: [zeroHeaders, zeroRow] };
    for (const parsed of [
      parseBrokerCsv(zeroCsv),
      await parseExcel1099(makeXls([zeroSheet])),
      await parseExcel1099(makeXlsx([zeroSheet])),
    ]) {
      const lot = parsed.capitalLots[0]!;
      expect(lot.adjustmentCents).toBeUndefined();
      expect(form8949AdjustmentCents(lot)).toBe(50000);
      expect(form8949AdjustmentCode(lot)).toBe("W");
      const result = calculateReturn({ taxYear: 2025, capitalLots: [lot] });
      expect(result.invariants).toEqual([]);
      expect(result.federal.scheduleD.shortTermWashSalesCents).toBe(50000);
      expect(result.federal.scheduleD.shortTermAdjustmentsCents).toBe(50000);
      expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(0);
    }

    const combHeaders = [
      "Description",
      "Date Acquired",
      "Date Sold",
      "Proceeds",
      "Cost Basis",
      "Wash Sale",
      "Adjustment Code",
      "Adjustment",
      "Gain or Loss",
      "Term",
    ];
    const combRow = ["MSFT", "01/05/2025", "03/10/2025", 800, 1000, 300, "B", -100, 0, "Short"];
    const combCsv = `${combHeaders.join(",")}\nMSFT,01/05/2025,03/10/2025,800.00,1000.00,300.00,B,-100.00,0.00,Short`;
    const combSheet: FixtureSheet = { name: "Combined", rows: [combHeaders, combRow] };
    for (const parsed of [
      parseBrokerCsv(combCsv),
      await parseExcel1099(makeXls([combSheet])),
      await parseExcel1099(makeXlsx([combSheet])),
    ]) {
      const lot = parsed.capitalLots[0]!;
      expect(lot).toMatchObject({ adjustmentCode: "B", adjustmentCents: -10000, washSaleDisallowedCents: 30000 });
      expect(form8949AdjustmentCents(lot)).toBe(20000);
      expect(form8949AdjustmentCode(lot)).toBe("BW");
      const input = TaxReturnInputSchema.parse({ taxYear: 2025, capitalLots: [lot] });
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(result.federal.scheduleD.shortTermWashSalesCents).toBe(30000);
      expect(result.federal.scheduleD.shortTermAdjustmentsCents).toBe(20000);
      expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(0);
      const { sheets } = mapForm8949Sheets(input, result);
      const fields = form8949RowFields(1, 0);
      expect(sheets[0]!.part1!.fields.text[fields.code]).toBe("BW");
      expect(sheets[0]!.part1!.fields.text[fields.adjustment]).toBe("200.00");
      expect(sheets[0]!.part1!.fields.text[fields.gainLoss]).toBe("0.00");
      expect(currentYearDispositionGainCents({ ...input, k1ShortTermCapitalGainCents: 50000 }, makeLineMath("cents"))).toBe(50000);
    }

    const preCombinedCsv = `${combHeaders.join(",")}\nNVDA,01/05/2025,03/10/2025,800.00,1000.00,300.00,B,200.00,0.00,Short`;
    const preCombined = parseBrokerCsv(preCombinedCsv).capitalLots[0]!;
    expect(preCombined).toMatchObject({ adjustmentCode: "BW", adjustmentCents: 20000, washSaleDisallowedCents: 30000 });
    expect(form8949AdjustmentCents(preCombined)).toBe(20000);
    expect(form8949AdjustmentCode(preCombined)).toBe("BW");
  });

  it("does not double count an uncoded adjustment that merely repeats the wash sale amount", () => {
    for (const [proceeds, basis, wash] of [
      [100000, 200000, 50000],
      [0, 90000, 90000],
      [250000, 400000, 10000],
    ] as const) {
      const lot = CapitalLotSchema.parse({
        ...base,
        proceedsCents: proceeds,
        costBasisCents: basis,
        washSaleDisallowedCents: wash,
        adjustmentCents: wash,
      });
      expect(form8949AdjustmentCents(lot)).toBe(wash);
      const result = calculateReturn(TaxReturnInputSchema.parse({ taxYear: 2025, capitalLots: [lot] }));
      expect(result.federal.scheduleD.shortTermAdjustmentsCents).toBe(wash);
      expect(result.invariants).toEqual([]);
    }
  });
});

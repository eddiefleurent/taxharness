import { describe, expect, it } from "vitest";
import { parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { parseExcel1099 } from "../../src/parsers/excel.js";
import { type DraftMergeBase, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type CapitalLot, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const EMPTY_SCHEDULE_A = {
  stateAndLocalTaxesCents: 0,
  mortgageInterestCents: 2_500_000,
  realEstateTaxesCents: 300_000,
  mortgageAverageBalanceCents: 0,
  charitableCashCents: 0,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
};

function evaluateWithholding(lots: CapitalLot[], stateCode: "CA" | "NY" | "NC") {
  const base: DraftMergeBase = {
    taxInput: {
      taxYear: 2025,
      filingStatus: "single",
      state: stateCode,
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 12_000_000, box2FedWithheldCents: 0 }],
      scheduleA: EMPTY_SCHEDULE_A,
    },
    audit: [],
    fileKeys: ["base"],
    importWarnings: [],
    totalCostUsd: 0,
  };
  const merged = mergeDraftBatch(base, {
    taxInput: { taxYear: 2025, filingStatus: "single", state: stateCode, roundingMode: "cents", capitalLots: lots },
    fileKeys: ["lots"],
  });
  const result = calculateReturn(TaxReturnInputSchema.parse(merged.taxInput));
  return {
    federalWithheldCents: result.federal.totalWithheldCents,
    stateWithheldCents: result.state.withholdingCents,
    scheduleASaltCents: merged.taxInput.scheduleA?.stateAndLocalTaxesCents ?? 0,
  };
}

describe("property: Box 4, 14, and 16 withholding round-trips across all four capital lot import paths into calculateReturn()", () => {
  it("conserves federal, state, and Schedule A SALT withholding across 1099-B CSV, 1099-DA CSV, consolidated CSV 1099-B, and Excel 1099-B", async () => {
    await runAsyncProperty({
      name: "capital-lot-withholding-four-paths-e2e",
      runs: 25,
      baseSeed: 0x1099_da16,
      generate: (rng) => ({
        fedCents: rng.int(5_000, 500_000),
        stateCents: rng.int(2_000, 150_000),
        stateCode: rng.pick(["CA", "NY", "NC"] as const),
        negativeOutflow: rng.bool(0.5),
      }),
      check: async ({ fedCents, stateCents, stateCode, negativeOutflow }) => {
        const fedStr = negativeOutflow ? `-${dollars(fedCents)}` : dollars(fedCents);
        const stateStr = negativeOutflow ? `-${dollars(stateCents)}` : dollars(stateCents);

        const csv1099B = [
          "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered,4 Federal income tax withheld,14 State,16 State tax withheld",
          `Acme Stock,01/05/2025,06/10/2025,20000.00,15000.00,Yes,${fedStr},${stateCode},${stateStr}`,
        ].join("\n");
        const parsed1099B = parseCapitalCsv(csv1099B, "Broker", "1099b.csv");

        const csv1099DA = [
          "1a Code for digital asset,1b Name of digital asset,1c Number of units,1d Date acquired,1e Date sold or disposed,1f Proceeds,1g Cost or other basis,4 Federal income tax withheld,14 State,16 State tax withheld,1099-DA Box",
          `BTC,Bitcoin,0.5,01/05/2025,06/10/2025,20000.00,15000.00,${fedStr},${stateCode},${stateStr},G`,
        ].join("\n");
        const parsed1099DA = parseCapitalCsv(csv1099DA, "Exchange", "1099da.csv");

        const consolidatedCsv = [
          "1099-B,PAYER NAME 1,DESCRIPTION,DATE ACQUIRED,DATE SOLD,PROCEEDS,COST BASIS,COVERED,FED TAX WH,STATE,STATE TAX WH",
          `1099-B,Broker,Acme Stock,01/05/2025,06/10/2025,20000.00,15000.00,Yes,${fedStr},${stateCode},${stateStr}`,
        ].join("\n");
        const parsedConsolidatedStream = parseCapitalCsv(consolidatedCsv, "Broker", "consolidated.csv");
        const parsedConsolidatedRows = parseCapitalRows(readCsv(consolidatedCsv), "Broker", "consolidated.csv");

        const excelBytes = makeXlsx([
          {
            name: "1099-B",
            rows: [
              [
                "Description",
                "Date Acquired",
                "Date Sold",
                "Proceeds",
                "Cost Basis",
                "Covered",
                "Federal Income Tax Withheld",
                "State",
                "State Tax Withheld",
              ],
              ["Acme Stock", "01/05/2025", "06/10/2025", 20000, 15000, "Yes", fedStr, stateCode, stateStr],
            ],
          },
        ]);
        const parsedExcel = await parseExcel1099(excelBytes, { broker: "Broker", filename: "1099b.xlsx" });

        expect(parsedConsolidatedStream).toEqual(parsedConsolidatedRows);

        for (const parsed of [parsed1099B, parsed1099DA, parsedConsolidatedStream, parsedExcel]) {
          expect(parsed.warnings).toEqual([]);
          expect(parsed.capitalLots).toHaveLength(1);
          expect(parsed.capitalLots[0]).toMatchObject({
            box4FedWithheldCents: fedCents,
            state: stateCode,
            box16StateWithholdingCents: stateCents,
          });
          expect(evaluateWithholding(parsed.capitalLots, stateCode)).toEqual({
            federalWithheldCents: fedCents,
            stateWithheldCents: stateCents,
            scheduleASaltCents: stateCents,
          });
        }
      },
    });
  });

  it("credits both states and sums both into Schedule A SALT for a two-state consolidated 1099-B CSV", () => {
    const states = ["CA", "NY", "NC"] as const;
    runProperty({
      name: "capital-lot-two-state-consolidated-e2e",
      runs: 25,
      baseSeed: 0x1099_b2e2,
      generate: (rng) => {
        const state1 = rng.pick(states);
        const state2 = rng.pick(states.filter((code) => code !== state1));
        return { state1, state2, wh1: rng.int(2_000, 120_000), wh2: rng.int(2_000, 120_000), fedCents: rng.int(5_000, 200_000) };
      },
      check: ({ state1, state2, wh1, wh2, fedCents }) => {
        const csv = [
          "1099-B,PAYER NAME 1,DESCRIPTION,DATE ACQUIRED,DATE SOLD,PROCEEDS,COST BASIS,COVERED,FED TAX WH,STATE,STATE TAX WH,STATE 2,STATE TAX WH 2",
          `1099-B,Broker,Acme Stock,01/05/2025,06/10/2025,20000.00,15000.00,Yes,${dollars(fedCents)},${state1},${dollars(wh1)},${state2},${dollars(wh2)}`,
        ].join("\n");
        const parsed = parseCapitalCsv(csv, "Broker", "consolidated.csv");
        expect(parsed.warnings).toEqual([]);
        expect(parsed.capitalLots).toHaveLength(1);
        expect(evaluateWithholding(parsed.capitalLots, state1)).toEqual({
          federalWithheldCents: fedCents,
          stateWithheldCents: wh1,
          scheduleASaltCents: wh1 + wh2,
        });
        expect(evaluateWithholding(parsed.capitalLots, state2)).toEqual({
          federalWithheldCents: fedCents,
          stateWithheldCents: wh2,
          scheduleASaltCents: wh1 + wh2,
        });
      },
    });
  });
});

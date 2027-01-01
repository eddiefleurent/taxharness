import { describe, expect, it } from "vitest";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { validateCapitalLotFast } from "../../src/parsers/broker-csv-checks.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (cents: number): string => `${Math.trunc(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

const BOX4_HEADERS = [
  "Box 4",
  "4 Federal income tax withheld",
  "Box 4 Federal Income Tax Withheld",
  "Federal income tax withheld",
  "FED TAX WH",
  "Federal Tax Withheld",
  "Backup Withholding",
];

const BOX14_HEADERS = ["State", "STATE", "Box 14 State", "14 State", "State Code", "STATE 1"];

const BOX16_HEADERS = [
  "Box 16 State Tax Withheld",
  "16 State tax withheld",
  "State tax withheld",
  "STATE TAX WH",
  "State Income Tax Withheld",
  "State Withholding",
];

describe("property: capital lot CSV withholding parsing (Box 4, Box 14, Box 16)", () => {
  it("conserves positive and negative outflow withholding across header aliases and row orders", () => {
    runProperty({
      name: "capital-lot-csv-withholding-conservation",
      runs: 40,
      baseSeed: 0x1099_b416,
      generate: (rng) => ({
        box4Header: rng.pick(BOX4_HEADERS),
        box14Header: rng.pick(BOX14_HEADERS),
        box16Header: rng.pick(BOX16_HEADERS),
        stateCode: rng.pick(["CA", "NY", "MA", "NC", "OR"]),
        lowercaseState: rng.bool(0.5),
        negativeOutflow: rng.bool(0.5),
        useParens: rng.bool(0.5),
        lot1Fed: rng.int(100, 600_000),
        lot1State: rng.int(100, 200_000),
        lot2Fed: rng.int(100, 300_000),
        lot2State: rng.int(100, 100_000),
      }),
      check: ({
        box4Header,
        box14Header,
        box16Header,
        stateCode,
        lowercaseState,
        negativeOutflow,
        useParens,
        lot1Fed,
        lot1State,
        lot2Fed,
        lot2State,
      }) => {
        const fmt = (cents: number) => {
          const base = dollars(cents);
          if (!negativeOutflow) return base;
          return useParens ? `($${base})` : `-${base}`;
        };
        const stCell = lowercaseState ? ` ${stateCode.toLowerCase()} ` : stateCode;
        const header = `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered,${box4Header},${box14Header},${box16Header}`;
        const rows = [
          `Alpha Inc,01/02/2025,05/01/2025,20000.00,12000.00,Yes,${fmt(lot1Fed)},${stCell},${fmt(lot1State)}`,
          `Beta Corp,02/03/2022,06/15/2025,15000.00,9000.00,Yes,${fmt(lot2Fed)},${stCell},${fmt(lot2State)}`,
        ];

        for (const order of [rows, [...rows].reverse()]) {
          const result = parseCapitalCsv([header, ...order].join("\n"), "Broker", "1099b.csv");
          expect(result.warnings).toEqual([]);
          expect(result.capitalLots).toHaveLength(2);
          expect(sumSafeCents(result.capitalLots.map((l) => l.box4FedWithheldCents ?? 0))).toBe(lot1Fed + lot2Fed);
          expect(sumSafeCents(result.capitalLots.map((l) => l.box16StateWithholdingCents ?? 0))).toBe(lot1State + lot2State);
          for (const lot of result.capitalLots) {
            expect(lot.state).toBe(stateCode);
          }
        }
      },
    });
  });

  it("omits zero and placeholder withholding values, preserves bare CSVs, and warns when Box 16 lacks Box 14 state", () => {
    const bareCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered",
      "Alpha,01/02/2025,05/01/2025,1000.00,800.00,Yes",
    ].join("\n");
    const bare = parseCapitalCsv(bareCsv, "Broker", "bare.csv");
    expect(bare.warnings).toEqual([]);
    expect(bare.capitalLots).toHaveLength(1);
    expect("box4FedWithheldCents" in bare.capitalLots[0]!).toBe(false);
    expect("state" in bare.capitalLots[0]!).toBe(false);
    expect("box16StateWithholdingCents" in bare.capitalLots[0]!).toBe(false);

    const placeholderCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered,Federal Income Tax Withheld,State,State Tax Withheld",
      "ZeroLot,01/02/2025,05/01/2025,1000.00,800.00,Yes,0.00,-,0.00",
      "DashLot,01/02/2025,05/01/2025,2000.00,1500.00,Yes,-,N/A,-",
      "StateOnlyLot,01/02/2025,05/01/2025,3000.00,2000.00,Yes,0,CA,0",
    ].join("\n");
    const parsedPlaceholders = parseCapitalCsv(placeholderCsv, "Broker", "placeholders.csv");
    expect(parsedPlaceholders.warnings).toEqual([]);
    expect(parsedPlaceholders.capitalLots).toHaveLength(3);
    for (const lot of parsedPlaceholders.capitalLots) {
      expect("box4FedWithheldCents" in lot).toBe(false);
      expect("box16StateWithholdingCents" in lot).toBe(false);
    }
    expect("state" in parsedPlaceholders.capitalLots[0]!).toBe(false);
    expect("state" in parsedPlaceholders.capitalLots[1]!).toBe(false);
    expect(parsedPlaceholders.capitalLots[2]?.state).toBe("CA");

    const missingStateCsv = [
      "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered,Federal Income Tax Withheld,State,State Tax Withheld",
      "NoStateLot,01/02/2025,05/01/2025,5000.00,4000.00,Yes,500.00,,250.00",
    ].join("\n");
    const parsedMissingState = parseCapitalCsv(missingStateCsv, "Broker", "missing-state.csv");
    expect(parsedMissingState.capitalLots).toHaveLength(1);
    expect(parsedMissingState.capitalLots[0]).toMatchObject({ box4FedWithheldCents: 50_000, box16StateWithholdingCents: 25_000 });
    expect("state" in parsedMissingState.capitalLots[0]!).toBe(false);
    expect(parsedMissingState.warnings).toEqual([expect.stringMatching(/Box 16.*state.*Box 14/i)]);
  });

  it("rejects negative or non-integer withholding values in validateCapitalLotFast", () => {
    const baseLot: CapitalLot = {
      id: "lot-1",
      source: "1099-b",
      broker: "Broker",
      description: "Alpha",
      term: "short",
      covered: true,
      proceedsCents: 100_000,
      costBasisCents: 80_000,
      washSaleDisallowedCents: 0,
    };
    expect(validateCapitalLotFast({ ...baseLot, box4FedWithheldCents: 480_000, state: "CA", box16StateWithholdingCents: 100_000 })).toEqual(
      { ...baseLot, box4FedWithheldCents: 480_000, state: "CA", box16StateWithholdingCents: 100_000 },
    );
    expect(() => validateCapitalLotFast({ ...baseLot, box4FedWithheldCents: -1 })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, box4FedWithheldCents: 12.5 })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, box16StateWithholdingCents: -100 })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, box16StateWithholdingCents: 99.9 })).toThrow();
  });
});

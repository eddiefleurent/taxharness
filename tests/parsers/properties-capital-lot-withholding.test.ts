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

  it("rejects negative or non-integer withholding values and invalid additionalStates in validateCapitalLotFast", () => {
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
    const withAdditional: CapitalLot = {
      ...baseLot,
      box4FedWithheldCents: 480_000,
      state: "CA",
      box16StateWithholdingCents: 100_000,
      additionalStates: [{ state: "NY", withheldCents: 25_000 }],
    };
    expect(validateCapitalLotFast(withAdditional)).toEqual(withAdditional);
    expect(() => validateCapitalLotFast({ ...baseLot, box4FedWithheldCents: -1 })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, box4FedWithheldCents: 12.5 })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, box16StateWithholdingCents: -100 })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, box16StateWithholdingCents: 99.9 })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, additionalStates: [{ state: "NY", withheldCents: -1 }] })).toThrow();
    expect(() => validateCapitalLotFast({ ...baseLot, additionalStates: [{ state: "NY", withheldCents: 12.5 }] })).toThrow();
    expect(() =>
      validateCapitalLotFast({ ...baseLot, additionalStates: [{ state: "NY", withheldCents: 100, incomeCents: -5 }] }),
    ).toThrow();
    expect(() =>
      validateCapitalLotFast({
        ...baseLot,
        additionalStates: [
          { state: "NY", withheldCents: 1 },
          { state: "OR", withheldCents: 2 },
          { state: "MA", withheldCents: 3 },
          { state: "NC", withheldCents: 4 },
          { state: "VA", withheldCents: 5 },
        ],
      }),
    ).toThrow();
  });

  it("warns when Box 14 contains a full state name or invalid code with positive Box 16 withholding", () => {
    const INVALID_STATES = ["California", "New York", "North Carolina", "Oregon", "Calif", "ZZ", "XX", "C", "123"];
    const VALID_STATES = ["CA", "ny", "Dc", "PR", "ma", "nc", "or"];

    runProperty({
      name: "capital-lot-csv-invalid-box14-state-warning",
      runs: 40,
      baseSeed: 0x1099_b414,
      generate: (rng) => ({
        isValid: rng.bool(0.45),
        validCode: rng.pick(VALID_STATES),
        invalidValue: rng.pick(INVALID_STATES),
        stateCents: rng.int(1, 250_000),
      }),
      check: ({ isValid, validCode, invalidValue, stateCents }) => {
        const rawState = isValid ? validCode : invalidValue;
        const csv = [
          "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Covered,14 State,16 State tax withheld",
          `Alpha Inc,01/02/2025,05/01/2025,20000.00,12000.00,Yes,${rawState},${dollars(stateCents)}`,
        ].join("\n");
        const parsed = parseCapitalCsv(csv, "Broker", "1099b.csv");
        expect(parsed.capitalLots).toHaveLength(1);
        expect(parsed.capitalLots[0]?.box16StateWithholdingCents).toBe(stateCents);
        expect(parsed.capitalLots[0]?.state).toBe(rawState.toUpperCase());
        if (isValid) {
          expect(parsed.warnings).toEqual([]);
        } else {
          expect(parsed.warnings).toEqual([expect.stringMatching(/Box 16.*invalid Box 14 state code.*2-letter/i)]);
        }
      },
    });
  });

  it("conserves two-state withholding from STATE 2 and STATE TAX WH 2 and warns on missing or invalid second state", () => {
    const BOX14_2_HEADERS = ["STATE 2", "State 2", "Box 14 State 2", "14 State 2", "State Code 2"];
    const BOX16_2_HEADERS = ["STATE TAX WH 2", "State Tax Withheld 2", "Box 16 State Tax Withheld 2", "State Withholding 2"];
    const VALID_STATES = ["CA", "NY", "MA", "NC", "OR", "NJ"];
    const INVALID_STATES = ["", "California", "ZZ"];

    runProperty({
      name: "capital-lot-csv-two-state-withholding",
      runs: 40,
      baseSeed: 0x1099_b216,
      generate: (rng) => {
        const state1 = rng.pick(VALID_STATES);
        const state2Pool = VALID_STATES.filter((code) => code !== state1);
        const badState2 = rng.bool(0.3);
        const zeroState2 = !badState2 && rng.bool(0.25);
        return {
          state1Header: rng.pick(BOX14_HEADERS),
          wh1Header: rng.pick(BOX16_HEADERS),
          state2Header: rng.pick(BOX14_2_HEADERS),
          wh2Header: rng.pick(BOX16_2_HEADERS),
          state1,
          state2: badState2 ? rng.pick(INVALID_STATES) : rng.pick(state2Pool),
          badState2,
          wh1: rng.int(100, 300_000),
          wh2: zeroState2 ? 0 : rng.int(100, 200_000),
          negativeOutflow: rng.bool(0.5),
          lowercase: rng.bool(0.5),
        };
      },
      check: ({ state1Header, wh1Header, state2Header, wh2Header, state1, state2, badState2, wh1, wh2, negativeOutflow, lowercase }) => {
        const fmt = (cents: number) => (negativeOutflow && cents > 0 ? `-${dollars(cents)}` : dollars(cents));
        const st1Cell = lowercase ? state1.toLowerCase() : state1;
        const st2Cell = lowercase && state2 ? state2.toLowerCase() : state2;
        const csv = [
          `1099-B,PAYER NAME 1,DESCRIPTION,DATE ACQUIRED,DATE SOLD,PROCEEDS,COST BASIS,COVERED,${state1Header},${wh1Header},${state2Header},${wh2Header}`,
          `1099-B,Broker,Acme,01/02/2025,05/01/2025,20000.00,12000.00,Yes,${st1Cell},${fmt(wh1)},${st2Cell},${fmt(wh2)}`,
        ].join("\n");
        const parsed = parseCapitalCsv(csv, "Broker", "consolidated.csv");
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        const totalOracle = wh1 + wh2;
        const parsedTotal = sumSafeCents([
          lot.box16StateWithholdingCents ?? 0,
          ...(lot.additionalStates ?? []).map((entry) => entry.withheldCents),
        ]);
        expect(parsedTotal).toBe(totalOracle);
        expect(lot.state).toBe(state1);
        expect(lot.box16StateWithholdingCents).toBe(wh1);
        if (wh2 === 0) {
          expect(lot.additionalStates).toBeUndefined();
          expect(parsed.warnings).toEqual([]);
        } else {
          expect(lot.additionalStates).toEqual([{ state: state2.toUpperCase(), withheldCents: wh2 }]);
          if (badState2) {
            expect(parsed.warnings).toEqual([expect.stringMatching(/second Box 16.*Box 14.*2-letter/i)]);
          } else {
            expect(parsed.warnings).toEqual([]);
          }
        }
      },
    });
  });
});

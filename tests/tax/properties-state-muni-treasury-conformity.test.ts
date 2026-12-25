import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

function baseReturn(state: StateCode, wagesCents: number): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    state,
    filingStatus: "single",
    roundingMode: "cents",
    w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

function warningCodes(result: ReturnType<typeof calculateReturn>): string[] {
  return result.state.warnings.map((w) => w.code);
}

describe("State mutual fund bond conformity and threshold rules", () => {
  it("case 10a: 2025 Illinois return excludes $2,000 US territory bond share from $10,000 muni fund, reducing tax by $99.00", () => {
    const withoutTerritory = calculateReturn({
      ...baseReturn("IL", d(80_000)),
      form1099Divs: [{ id: "div-1", payer: "National Muni Fund", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: d(10_000) }],
    });
    const withTerritory = calculateReturn({
      ...baseReturn("IL", d(80_000)),
      form1099Divs: [
        {
          id: "div-1",
          payer: "National Muni Fund",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: d(10_000),
          usTerritoryExemptInterestDividendsCents: d(2_000),
        },
      ],
    });
    expect(withTerritory.invariants).toStrictEqual([]);
    expect(withoutTerritory.state.taxableIncomeCents - withTerritory.state.taxableIncomeCents).toBe(d(2_000));
    expect(withoutTerritory.state.totalTaxCents - withTerritory.state.totalTaxCents).toBe(d(99));
    expect(warningCodes(withTerritory)).not.toContain("STATE_MUNI_TERRITORY_BREAKDOWN_REVIEW");
  });

  it("property: all_muni_taxable states (IA, IL, OK, WI) exclude US territory shares and warn on legacy inStateExemptInterestDividendsCents", () => {
    runProperty({
      name: "ALL_MUNI_TAXABLE_TERRITORY_EXCLUSION",
      runs: 16,
      baseSeed: 0x111a_0c01,
      generate: (rng: SeededRng) => ({
        state: rng.pick(["IA", "IL", "OK", "WI"] as const),
        totalDollars: rng.int(4_000, 15_000),
        territoryDollars: rng.int(500, 3_500),
      }),
      check: ({ state, totalDollars, territoryDollars }) => {
        const fullTaxable = calculateReturn({
          ...baseReturn(state, d(150_000)),
          form1099Divs: [
            { id: "div-muni", payer: "National Muni", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: d(totalDollars) },
          ],
        });
        const explicitTerritory = calculateReturn({
          ...baseReturn(state, d(150_000)),
          form1099Divs: [
            {
              id: "div-muni",
              payer: "National Muni",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              usTerritoryExemptInterestDividendsCents: d(territoryDollars),
            },
          ],
        });
        const legacyInState = calculateReturn({
          ...baseReturn(state, d(150_000)),
          form1099Divs: [
            {
              id: "div-muni",
              payer: "National Muni",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              inStateExemptInterestDividendsCents: d(territoryDollars),
            },
          ],
        });
        expect(explicitTerritory.invariants).toStrictEqual([]);
        expect(legacyInState.invariants).toStrictEqual([]);
        expect(fullTaxable.state.taxableIncomeCents - explicitTerritory.state.taxableIncomeCents).toBe(d(territoryDollars));
        expect(explicitTerritory.state.totalTaxCents).toBeLessThan(fullTaxable.state.totalTaxCents);
        expect(legacyInState.state.taxableIncomeCents).toBe(explicitTerritory.state.taxableIncomeCents);
        expect(legacyInState.state.totalTaxCents).toBe(explicitTerritory.state.totalTaxCents);
        expect(warningCodes(explicitTerritory)).not.toContain("STATE_MUNI_TERRITORY_BREAKDOWN_REVIEW");
        expect(warningCodes(legacyInState)).toContain("STATE_MUNI_TERRITORY_BREAKDOWN_REVIEW");
      },
    });
  });

  it("case 10b: 2025 California return disallows non-qualifying Treasury and CA muni fund exclusions (<50%), removing ~$418.50 understatement", () => {
    const qualifying = calculateReturn({
      ...baseReturn("CA", d(120_000)),
      form1099Divs: [
        {
          id: "div-bal",
          payer: "Balanced Fund",
          box1aOrdinaryDividendsCents: d(5_000),
          usTreasuryDividendCents: d(3_000),
          usTreasuryFundAssetPercent: 60,
          exemptInterestDividendsCents: d(2_500),
          inStateExemptInterestDividendsCents: d(1_500),
          inStateMuniAssetPercent: 60,
        },
      ],
    });
    const nonQualifying = calculateReturn({
      ...baseReturn("CA", d(120_000)),
      form1099Divs: [
        {
          id: "div-bal",
          payer: "Balanced Fund",
          box1aOrdinaryDividendsCents: d(5_000),
          usTreasuryDividendCents: d(3_000),
          usTreasuryFundAssetPercent: 30,
          exemptInterestDividendsCents: d(2_500),
          inStateExemptInterestDividendsCents: d(1_500),
          inStateMuniAssetPercent: 30,
        },
      ],
    });
    expect(qualifying.invariants).toStrictEqual([]);
    expect(nonQualifying.invariants).toStrictEqual([]);
    expect(nonQualifying.state.taxableIncomeCents - qualifying.state.taxableIncomeCents).toBe(d(4_500));
    expect(nonQualifying.state.totalTaxCents - qualifying.state.totalTaxCents).toBe(41_850);
    expect(warningCodes(qualifying)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
    expect(warningCodes(qualifying)).not.toContain("STATE_MUNI_FUND_THRESHOLD_NOT_MET");
    expect(warningCodes(nonQualifying)).toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
    expect(warningCodes(nonQualifying)).toContain("STATE_MUNI_FUND_THRESHOLD_NOT_MET");
  });

  it("property: CA, CT, and NY enforce 50% US Treasury mutual fund threshold while leaving direct 1099-INT Box 3 Treasury interest exempt", () => {
    runProperty({
      name: "CA_CT_NY_TREASURY_FUND_THRESHOLD",
      runs: 18,
      baseSeed: 0xca0c_7019,
      generate: (rng: SeededRng) => ({
        state: rng.pick(["CA", "CT", "NY"] as const),
        divDollars: rng.int(1_000, 6_000),
        directIntDollars: rng.int(500, 3_000),
        lowPct: rng.int(0, 49),
        highPct: rng.int(50, 100),
      }),
      check: ({ state, divDollars, directIntDollars, lowPct, highPct }) => {
        const directInt = {
          id: "int-ust",
          payer: "TreasuryDirect",
          box1InterestCents: 0,
          box3UsTreasuryInterestCents: d(directIntDollars),
        };
        const noDiv = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Ints: [directInt],
          form1099Divs: [{ id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: d(divDollars), usTreasuryDividendCents: 0 }],
        });
        const below = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Ints: [directInt],
          form1099Divs: [
            {
              id: "div-1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: d(divDollars),
              usTreasuryDividendCents: d(divDollars),
              usTreasuryFundAssetPercent: lowPct,
            },
          ],
        });
        const above = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Ints: [directInt],
          form1099Divs: [
            {
              id: "div-1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: d(divDollars),
              usTreasuryDividendCents: d(divDollars),
              usTreasuryFundAssetPercent: highPct,
            },
          ],
        });
        const omitted = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Ints: [directInt],
          form1099Divs: [
            { id: "div-1", payer: "Fund", box1aOrdinaryDividendsCents: d(divDollars), usTreasuryDividendCents: d(divDollars) },
          ],
        });
        const noDirectInt = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Divs: [
            {
              id: "div-1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: d(divDollars),
              usTreasuryDividendCents: d(divDollars),
              usTreasuryFundAssetPercent: lowPct,
            },
          ],
        });
        expect(below.invariants).toStrictEqual([]);
        expect(above.invariants).toStrictEqual([]);
        expect(omitted.invariants).toStrictEqual([]);
        expect(below.state.taxableIncomeCents).toBe(noDiv.state.taxableIncomeCents);
        expect(below.state.totalTaxCents).toBe(noDiv.state.totalTaxCents);
        expect(below.state.taxableIncomeCents - above.state.taxableIncomeCents).toBe(d(divDollars));
        expect(above.state.totalTaxCents).toBeLessThan(below.state.totalTaxCents);
        expect(omitted.state.taxableIncomeCents).toBe(above.state.taxableIncomeCents);
        expect(omitted.state.totalTaxCents).toBe(above.state.totalTaxCents);
        expect(below.state.taxableIncomeCents).toBe(noDirectInt.state.taxableIncomeCents);
        expect(warningCodes(below)).toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(omitted)).toContain("STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED");
        expect(warningCodes(above)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(above)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED");
      },
    });
  });

  it("property: CA (50%) and MN (95%) enforce municipal fund thresholds while preserving federally exempt territory shares", () => {
    runProperty({
      name: "CA_MN_MUNI_FUND_THRESHOLD",
      runs: 16,
      baseSeed: 0xca4d_4e95,
      generate: (rng: SeededRng) => {
        const state = rng.pick(["CA", "MN"] as const);
        const threshold = state === "CA" ? 50 : 95;
        return {
          state,
          threshold,
          inStateDollars: rng.int(1_000, 4_000),
          territoryDollars: rng.int(500, 2_000),
          otherDollars: rng.int(500, 2_000),
          lowPct: rng.int(0, threshold - 1),
          highPct: rng.int(threshold, 100),
        };
      },
      check: ({ state, inStateDollars, territoryDollars, otherDollars, lowPct, highPct }) => {
        const totalDollars = inStateDollars + territoryDollars + otherDollars;
        const below = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Divs: [
            {
              id: "div-muni",
              payer: "State Muni Fund",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              inStateExemptInterestDividendsCents: d(inStateDollars),
              usTerritoryExemptInterestDividendsCents: d(territoryDollars),
              inStateMuniAssetPercent: lowPct,
            },
          ],
        });
        const above = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Divs: [
            {
              id: "div-muni",
              payer: "State Muni Fund",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              inStateExemptInterestDividendsCents: d(inStateDollars),
              usTerritoryExemptInterestDividendsCents: d(territoryDollars),
              inStateMuniAssetPercent: highPct,
            },
          ],
        });
        const omitted = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Divs: [
            {
              id: "div-muni",
              payer: "State Muni Fund",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              inStateExemptInterestDividendsCents: d(inStateDollars),
              usTerritoryExemptInterestDividendsCents: d(territoryDollars),
            },
          ],
        });
        const noMuni = calculateReturn(baseReturn(state, d(120_000)));
        expect(below.invariants).toStrictEqual([]);
        expect(above.invariants).toStrictEqual([]);
        expect(omitted.invariants).toStrictEqual([]);
        expect(below.state.taxableIncomeCents - noMuni.state.taxableIncomeCents).toBe(d(inStateDollars + otherDollars));
        expect(above.state.taxableIncomeCents - noMuni.state.taxableIncomeCents).toBe(d(otherDollars));
        expect(below.state.taxableIncomeCents - above.state.taxableIncomeCents).toBe(d(inStateDollars));
        expect(omitted.state.taxableIncomeCents).toBe(above.state.taxableIncomeCents);
        expect(warningCodes(below)).toContain("STATE_MUNI_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(omitted)).toContain("STATE_MUNI_FUND_THRESHOLD_UNVERIFIED");
        expect(warningCodes(above)).not.toContain("STATE_MUNI_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(above)).not.toContain("STATE_MUNI_FUND_THRESHOLD_UNVERIFIED");
      },
    });
  });

  it("validates Form 1099-DIV exempt-interest breakdown invariants", () => {
    const territoryExceeds = calculateReturn({
      ...baseReturn("IL", d(60_000)),
      form1099Divs: [
        {
          id: "div-bad-1",
          payer: "Fund A",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: d(1_000),
          usTerritoryExemptInterestDividendsCents: d(1_500),
        },
      ],
    });
    expect(territoryExceeds.invariants.map((v) => v.code)).toContain("DIV_TERRITORY_EXEMPT_EXCEEDS_EXEMPT");

    const combinedExceeds = calculateReturn({
      ...baseReturn("CA", d(60_000)),
      form1099Divs: [
        {
          id: "div-bad-2",
          payer: "Fund B",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: d(1_000),
          usTerritoryExemptInterestDividendsCents: d(600),
          inStateExemptInterestDividendsCents: d(500),
        },
      ],
    });
    expect(combinedExceeds.invariants.map((v) => v.code)).toContain("DIV_EXEMPT_BREAKDOWN_EXCEEDS_EXEMPT");
  });
});

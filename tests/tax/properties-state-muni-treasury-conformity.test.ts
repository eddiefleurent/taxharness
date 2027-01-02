import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

function baseReturn(state: StateCode, wagesCents: number, taxYear: 2025 | 2026 = 2025): TaxReturnInputDraft {
  return {
    taxYear,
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
  it("property: Illinois Pub 101 disallows mutual fund US territory bond pass-through while exempting direct 1099-INT holdings", () => {
    runProperty({
      name: "IL_PUB101_TERRITORY_FUND_DISALLOWED",
      runs: 16,
      baseSeed: 0x1101_0101,
      generate: (rng: SeededRng) => ({
        territory: rng.pick(["PR", "GU", "VI", "AS", "MP"] as const),
        totalDollars: rng.int(4_000, 12_000),
        territoryDollars: rng.int(500, 3_500),
        directDollars: rng.int(500, 3_000),
      }),
      check: ({ territory, totalDollars, territoryDollars, directDollars }) => {
        const baseline = calculateReturn(baseReturn("IL", d(80_000)));
        const directOnly = calculateReturn({
          ...baseReturn("IL", d(80_000)),
          form1099Ints: [
            {
              id: "int-pr",
              payer: "Direct Territory Bond",
              box1InterestCents: 0,
              box8TaxExemptInterestCents: d(directDollars),
              bondIssuerState: territory,
            },
          ],
        });
        const fundWithTerritoryShare = calculateReturn({
          ...baseReturn("IL", d(80_000)),
          form1099Divs: [
            {
              id: "div-muni",
              payer: "National Muni Fund",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              usTerritoryExemptInterestDividendsCents: d(territoryDollars),
            },
          ],
        });
        const fundTerritoryIssuer = calculateReturn({
          ...baseReturn("IL", d(80_000)),
          form1099Divs: [
            {
              id: "div-pr",
              payer: "Territory Muni Fund",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              state: territory,
            },
          ],
        });
        const ilFlatTaxCents = (taxableCents: number) => Number((BigInt(taxableCents) * 495n + 5_000n) / 10_000n);
        const expectedIlTaxCents = ilFlatTaxCents(baseline.state.taxableIncomeCents + d(totalDollars));
        expect(directOnly.invariants).toStrictEqual([]);
        expect(fundWithTerritoryShare.invariants).toStrictEqual([]);
        expect(fundTerritoryIssuer.invariants).toStrictEqual([]);
        expect(directOnly.state.taxableIncomeCents).toBe(baseline.state.taxableIncomeCents);
        expect(directOnly.state.totalTaxCents).toBe(baseline.state.totalTaxCents);
        expect(warningCodes(directOnly)).not.toContain("STATE_MUNI_TERRITORY_FUND_DISALLOWED");
        expect(fundWithTerritoryShare.state.taxableIncomeCents - baseline.state.taxableIncomeCents).toBe(d(totalDollars));
        expect(fundWithTerritoryShare.state.totalTaxCents).toBe(expectedIlTaxCents);
        expect(warningCodes(fundWithTerritoryShare)).toContain("STATE_MUNI_TERRITORY_FUND_DISALLOWED");
        expect(fundTerritoryIssuer.state.taxableIncomeCents - baseline.state.taxableIncomeCents).toBe(d(totalDollars));
        expect(fundTerritoryIssuer.state.totalTaxCents).toBe(expectedIlTaxCents);
        expect(warningCodes(fundTerritoryIssuer)).toContain("STATE_MUNI_TERRITORY_FUND_DISALLOWED");
      },
    });
  });

  it("property: IA, OK, and WI exclude mutual fund US territory shares while keeping home-state muni dividends taxable", () => {
    runProperty({
      name: "ALL_MUNI_TAXABLE_PASS_THROUGH_TERRITORY",
      runs: 18,
      baseSeed: 0x111a_0c01,
      generate: (rng: SeededRng) => ({
        state: rng.pick(["IA", "OK", "WI"] as const),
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
        const homeStateMarked = calculateReturn({
          ...baseReturn(state, d(150_000)),
          form1099Divs: [
            {
              id: "div-muni",
              payer: "State Muni",
              box1aOrdinaryDividendsCents: 0,
              exemptInterestDividendsCents: d(totalDollars),
              inStateExemptInterestDividendsCents: d(territoryDollars),
            },
          ],
        });
        expect(explicitTerritory.invariants).toStrictEqual([]);
        expect(homeStateMarked.invariants).toStrictEqual([]);
        expect(fullTaxable.state.taxableIncomeCents - explicitTerritory.state.taxableIncomeCents).toBe(d(territoryDollars));
        expect(explicitTerritory.state.totalTaxCents).toBeLessThan(fullTaxable.state.totalTaxCents);
        expect(homeStateMarked.state.taxableIncomeCents).toBe(fullTaxable.state.taxableIncomeCents);
        expect(homeStateMarked.state.totalTaxCents).toBe(fullTaxable.state.totalTaxCents);
        expect(warningCodes(explicitTerritory)).not.toContain("STATE_MUNI_TERRITORY_FUND_DISALLOWED");
      },
    });
  });

  it("2025 California return disallows non-qualifying Treasury and CA muni fund exclusions (<50%), adding $418.50 tax at 9.3%", () => {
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

  it("property: CA, CT, and NY enforce 50% US Treasury mutual fund threshold per fund while keeping direct 1099-INT Box 3 exempt", () => {
    runProperty({
      name: "CA_CT_NY_TREASURY_FUND_THRESHOLD",
      runs: 18,
      baseSeed: 0xca0c_7019,
      generate: (rng: SeededRng) => ({
        state: rng.pick(["CA", "CT", "NY"] as const),
        divDollars: rng.int(1_000, 6_000),
        qualifyingDivDollars: rng.int(500, 3_000),
        directIntDollars: rng.int(500, 3_000),
        lowPct: rng.pick([0, 25, 49, 49.99]),
        highPct: rng.pick([50, 50.01, 75, 100]),
      }),
      check: ({ state, divDollars, qualifyingDivDollars, directIntDollars, lowPct, highPct }) => {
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
        const mixedFunds = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Divs: [
            {
              id: "div-low",
              payer: "Mixed Fund",
              box1aOrdinaryDividendsCents: d(divDollars),
              usTreasuryDividendCents: d(divDollars),
              usTreasuryFundAssetPercent: lowPct,
            },
            {
              id: "div-high",
              payer: "Treasury Fund",
              box1aOrdinaryDividendsCents: d(qualifyingDivDollars),
              usTreasuryDividendCents: d(qualifyingDivDollars),
              usTreasuryFundAssetPercent: highPct,
            },
          ],
        });
        const bothDisallowed = calculateReturn({
          ...baseReturn(state, d(120_000)),
          form1099Divs: [
            {
              id: "div-low",
              payer: "Mixed Fund",
              box1aOrdinaryDividendsCents: d(divDollars),
              usTreasuryDividendCents: d(divDollars),
              usTreasuryFundAssetPercent: lowPct,
            },
            { id: "div-high", payer: "Treasury Fund", box1aOrdinaryDividendsCents: d(qualifyingDivDollars), usTreasuryDividendCents: 0 },
          ],
        });
        expect(below.invariants).toStrictEqual([]);
        expect(above.invariants).toStrictEqual([]);
        expect(omitted.invariants).toStrictEqual([]);
        expect(mixedFunds.invariants).toStrictEqual([]);
        expect(below.state.taxableIncomeCents).toBe(noDiv.state.taxableIncomeCents);
        expect(below.state.totalTaxCents).toBe(noDiv.state.totalTaxCents);
        expect(below.state.taxableIncomeCents - above.state.taxableIncomeCents).toBe(d(divDollars));
        expect(above.state.totalTaxCents).toBeLessThan(below.state.totalTaxCents);
        expect(omitted.state.taxableIncomeCents).toBe(above.state.taxableIncomeCents);
        expect(omitted.state.totalTaxCents).toBe(above.state.totalTaxCents);
        expect(below.state.taxableIncomeCents).toBe(noDirectInt.state.taxableIncomeCents);
        expect(bothDisallowed.state.taxableIncomeCents - mixedFunds.state.taxableIncomeCents).toBe(d(qualifyingDivDollars));
        expect(warningCodes(below)).toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(mixedFunds)).toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(omitted)).toContain("STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED");
        expect(warningCodes(above)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(above)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED");
      },
    });
  });

  it("property: CA (50% R&TC 17145) disallows both CA and territory muni shares below threshold, while MN (95% 290.0131) preserves territory share", () => {
    runProperty({
      name: "CA_MN_MUNI_FUND_THRESHOLD",
      runs: 20,
      baseSeed: 0xca4d_4e95,
      generate: (rng: SeededRng) => {
        const state = rng.pick(["CA", "MN"] as const);
        const threshold = state === "CA" ? 50 : 95;
        return {
          state,
          inStateDollars: rng.int(1_000, 4_000),
          territoryDollars: rng.int(500, 2_000),
          otherDollars: rng.int(500, 2_000),
          lowPct: rng.pick([0, Math.floor(threshold / 2), threshold - 1, threshold - 0.01]),
          highPct: rng.pick([threshold, Math.min(100, threshold + 0.01), 100]),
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
        const expectedBelowTaxableDollars = state === "CA" ? totalDollars : inStateDollars + otherDollars;
        expect(below.invariants).toStrictEqual([]);
        expect(above.invariants).toStrictEqual([]);
        expect(omitted.invariants).toStrictEqual([]);
        expect(below.state.taxableIncomeCents - noMuni.state.taxableIncomeCents).toBe(d(expectedBelowTaxableDollars));
        expect(above.state.taxableIncomeCents - noMuni.state.taxableIncomeCents).toBe(d(otherDollars));
        expect(omitted.state.taxableIncomeCents).toBe(above.state.taxableIncomeCents);
        expect(warningCodes(below)).toContain("STATE_MUNI_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(omitted)).toContain("STATE_MUNI_FUND_THRESHOLD_UNVERIFIED");
        expect(warningCodes(above)).not.toContain("STATE_MUNI_FUND_THRESHOLD_NOT_MET");
        expect(warningCodes(above)).not.toContain("STATE_MUNI_FUND_THRESHOLD_UNVERIFIED");
      },
    });
  });

  it("allows sub-50% Treasury dividends in non-threshold states and sub-50% home-state muni dividends in CT and NY", () => {
    for (const state of ["IL", "MA", "MN"] as const) {
      const noTreasury = calculateReturn({
        ...baseReturn(state, d(100_000)),
        form1099Divs: [{ id: "div-1", payer: "Balanced", box1aOrdinaryDividendsCents: d(4_000), usTreasuryDividendCents: 0 }],
      });
      const sub50Treasury = calculateReturn({
        ...baseReturn(state, d(100_000)),
        form1099Divs: [
          {
            id: "div-1",
            payer: "Balanced",
            box1aOrdinaryDividendsCents: d(4_000),
            usTreasuryDividendCents: d(1_500),
            usTreasuryFundAssetPercent: 25,
          },
        ],
      });
      expect(noTreasury.state.taxableIncomeCents - sub50Treasury.state.taxableIncomeCents).toBe(d(1_500));
      expect(warningCodes(sub50Treasury)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
      expect(warningCodes(sub50Treasury)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED");
    }

    for (const state of ["CT", "NY"] as const) {
      const base = calculateReturn(baseReturn(state, d(120_000)));
      const sub50Muni = calculateReturn({
        ...baseReturn(state, d(120_000)),
        form1099Divs: [
          {
            id: "div-muni",
            payer: "National Muni",
            box1aOrdinaryDividendsCents: 0,
            exemptInterestDividendsCents: d(5_000),
            inStateExemptInterestDividendsCents: d(1_000),
            usTerritoryExemptInterestDividendsCents: d(500),
            inStateMuniAssetPercent: 20,
          },
        ],
      });
      expect(sub50Muni.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(3_500));
      expect(warningCodes(sub50Muni)).not.toContain("STATE_MUNI_FUND_THRESHOLD_NOT_MET");
      expect(warningCodes(sub50Muni)).not.toContain("STATE_MUNI_FUND_THRESHOLD_UNVERIFIED");
    }
  });

  it("honors explicit usTerritoryExemptInterestDividendsCents even when Form 1099-DIV state is a territory (PR)", () => {
    const iaBaseline = calculateReturn(baseReturn("IA", d(120_000)));
    const iaPartialPr = calculateReturn({
      ...baseReturn("IA", d(120_000)),
      form1099Divs: [
        {
          id: "div-pr-partial",
          payer: "Mixed Territory Fund",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: d(1_000),
          usTerritoryExemptInterestDividendsCents: d(500),
          state: "PR",
        },
      ],
    });
    expect(iaPartialPr.invariants).toStrictEqual([]);
    expect(iaPartialPr.state.taxableIncomeCents - iaBaseline.state.taxableIncomeCents).toBe(d(500));

    const nyBaseline = calculateReturn(baseReturn("NY", d(120_000)));
    const nyPartialPr = calculateReturn({
      ...baseReturn("NY", d(120_000)),
      form1099Divs: [
        {
          id: "div-pr-partial",
          payer: "Mixed Territory Fund",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: d(1_000),
          usTerritoryExemptInterestDividendsCents: d(500),
          state: "PR",
        },
      ],
    });
    expect(nyPartialPr.invariants).toStrictEqual([]);
    expect(nyPartialPr.state.taxableIncomeCents - nyBaseline.state.taxableIncomeCents).toBe(d(500));

    const ilZeroTerritory = calculateReturn({
      ...baseReturn("IL", d(80_000)),
      form1099Divs: [
        {
          id: "div-pr-zero",
          payer: "Non-Territory Fund",
          box1aOrdinaryDividendsCents: 0,
          exemptInterestDividendsCents: d(1_000),
          usTerritoryExemptInterestDividendsCents: 0,
          state: "PR",
        },
      ],
    });
    expect(ilZeroTerritory.invariants).toStrictEqual([]);
    expect(warningCodes(ilZeroTerritory)).not.toContain("STATE_MUNI_TERRITORY_FUND_DISALLOWED");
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

  it("property: NJ enforces 80% QIF threshold for Treasury and municipal bond funds across TY2025 and TY2026 while keeping direct 1099-INT exempt", () => {
    const njSingleAbove100kTaxCents = (taxableCents: number) =>
      265_125 + Number((BigInt(taxableCents - d(75_000)) * 637n + 5_000n) / 10_000n);
    for (const taxYear of [2025, 2026] as const) {
      const mk = (pct: number) =>
        calculateReturn({
          ...baseReturn("NJ", d(100_000), taxYear),
          form1099Divs: [
            {
              id: "d1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: d(20_000),
              usTreasuryDividendCents: d(20_000),
              usTreasuryFundAssetPercent: pct,
            },
          ],
        });
      const below60 = mk(60);
      const at80 = mk(80);
      expect(below60.invariants).toStrictEqual([]);
      expect(at80.invariants).toStrictEqual([]);
      expect(at80.state.totalTaxCents).toBe(418_200);
      expect(below60.state.totalTaxCents).toBe(545_405);
      expect(below60.state.totalTaxCents - at80.state.totalTaxCents).toBe(127_205);
      expect(warningCodes(below60)).toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
      expect(warningCodes(at80)).not.toContain("STATE_TREASURY_FUND_THRESHOLD_NOT_MET");
    }
    runProperty({
      name: "NJ_QIF_80_PERCENT_FUND_THRESHOLD",
      runs: 24,
      baseSeed: 0x0e08_0080,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        ustLow: rng.int(1_000, 6_000),
        ustHigh: rng.int(1_000, 5_000),
        muniNj: rng.int(1_000, 4_000),
        muniTerr: rng.int(500, 2_000),
        muniOther: rng.int(500, 2_000),
        directUst: rng.int(500, 3_000),
        directMuni: rng.int(500, 3_000),
        lowPct: rng.pick([0, 60, 79, 79.99]),
        highPct: rng.pick([80, 80.01, 95, 100]),
      }),
      check: ({ taxYear, ustLow, ustHigh, muniNj, muniTerr, muniOther, directUst, directMuni, lowPct, highPct }) => {
        const muniTotal = muniNj + muniTerr + muniOther;
        const directInts = [
          { id: "i-ust", payer: "TreasuryDirect", box1InterestCents: 0, box3UsTreasuryInterestCents: d(directUst) },
          { id: "i-nj", payer: "NJ Bond", box1InterestCents: 0, box8TaxExemptInterestCents: d(directMuni), state: "NJ" },
          { id: "i-pr", payer: "PR Bond", box1InterestCents: 0, box8TaxExemptInterestCents: d(directMuni), state: "PR" },
        ];
        const qifDiv = (id: string, ust: number, pct?: number) => ({
          id,
          payer: id,
          box1aOrdinaryDividendsCents: d(ust),
          usTreasuryDividendCents: d(ust),
          ...(pct !== undefined ? { usTreasuryFundAssetPercent: pct, inStateMuniAssetPercent: pct } : {}),
          exemptInterestDividendsCents: d(muniTotal),
          inStateExemptInterestDividendsCents: d(muniNj),
          usTerritoryExemptInterestDividendsCents: d(muniTerr),
        });
        const run = (form1099Divs: NonNullable<TaxReturnInputDraft["form1099Divs"]>) =>
          calculateReturn({ ...baseReturn("NJ", d(120_000), taxYear), form1099Ints: directInts, form1099Divs });
        const base = calculateReturn(baseReturn("NJ", d(120_000), taxYear));
        const directOnly = run([]);
        const below = run([qifDiv("low", ustLow, lowPct)]);
        const atOrAbove = run([qifDiv("high", ustLow, highPct)]);
        const omitted = run([qifDiv("omitted", ustLow)]);
        const mixed = run([qifDiv("low", ustLow, lowPct), qifDiv("high", ustHigh, highPct)]);
        for (const res of [below, atOrAbove, omitted, mixed]) expect(res.invariants).toStrictEqual([]);
        expect(directOnly.state.taxableIncomeCents).toBe(base.state.taxableIncomeCents);
        expect(below.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(ustLow + muniTotal));
        expect(atOrAbove.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(muniOther));
        expect(below.state.totalTaxCents).toBe(njSingleAbove100kTaxCents(below.state.taxableIncomeCents));
        expect(atOrAbove.state.totalTaxCents).toBe(njSingleAbove100kTaxCents(atOrAbove.state.taxableIncomeCents));
        expect(omitted.state.taxableIncomeCents).toBe(atOrAbove.state.taxableIncomeCents);
        expect(mixed.state.taxableIncomeCents - base.state.taxableIncomeCents).toBe(d(ustLow + muniTotal + muniOther));
        const notMet = ["STATE_TREASURY_FUND_THRESHOLD_NOT_MET", "STATE_MUNI_FUND_THRESHOLD_NOT_MET"];
        const unverified = ["STATE_TREASURY_FUND_THRESHOLD_UNVERIFIED", "STATE_MUNI_FUND_THRESHOLD_UNVERIFIED"];
        expect(warningCodes(below)).toEqual(expect.arrayContaining(notMet));
        expect(warningCodes(mixed)).toEqual(expect.arrayContaining(notMet));
        expect(warningCodes(omitted)).toEqual(expect.arrayContaining(unverified));
        for (const code of [...notMet, ...unverified]) expect(warningCodes(atOrAbove)).not.toContain(code);
      },
    });
  });
});

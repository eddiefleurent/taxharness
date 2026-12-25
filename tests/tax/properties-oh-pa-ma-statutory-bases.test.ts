import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/params-years.js";
import type { RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function lineCents(lines: readonly { line: string; amountCents: number }[], code: string): number {
  return lines.find((row) => row.line === code)?.amountCents ?? 0;
}

function flatTaxOracle(baseCents: number, rateBp: number, mode: RoundingMode): number {
  const safeBase = Math.max(0, baseCents);
  const num = BigInt(safeBase) * BigInt(rateBp);
  const den = 1_000_000n;
  if (mode === "wholeDollar") {
    const dollars = (num + den * 50n) / (den * 100n);
    return Number(dollars * 100n);
  }
  return Number((num + den / 2n) / den);
}

describe("Ohio Business Income Deduction with Schedule E pass-through income (ORC 5747.01(A)(28))", () => {
  it("grants the full $250,000 BID on Schedule E pass-through income and taxes only excess at 3%", () => {
    const atCap = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OH",
      roundingMode: "cents",
      scheduleEOrdinaryIncomeCents: d(250_000),
      ohioScheduleEBusinessCents: d(250_000),
    });
    expect(atCap.state.taxableIncomeCents).toBe(0);
    expect(atCap.state.totalTaxCents).toBe(0);
    expect(atCap.invariants).toEqual([]);

    const overCap = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OH",
      roundingMode: "cents",
      scheduleEOrdinaryIncomeCents: d(350_000),
      ohioScheduleEBusinessCents: d(350_000),
    });
    expect(overCap.state.taxableIncomeCents).toBe(d(98_100));
    expect(overCap.state.totalTaxCents).toBe(flatTaxOracle(d(98_100), 30_000, "cents"));

    const mfsAtCap = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "OH",
      roundingMode: "cents",
      scheduleEOrdinaryIncomeCents: d(125_000),
      ohioScheduleEBusinessCents: d(125_000),
    });
    expect(mfsAtCap.state.taxableIncomeCents).toBe(0);
    expect(mfsAtCap.state.totalTaxCents).toBe(0);

    const mfsOverCap = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "OH",
      roundingMode: "cents",
      scheduleEOrdinaryIncomeCents: d(225_000),
      ohioScheduleEBusinessCents: d(225_000),
    });
    expect(mfsOverCap.state.taxableIncomeCents).toBe(d(98_100));
    expect(mfsOverCap.state.totalTaxCents).toBe(flatTaxOracle(d(98_100), 30_000, "cents"));
  });

  it("nets negative Schedule E losses when computing BID on Schedule C profit", () => {
    const withLoss = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "OH",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: d(100_000), box2FedWithheldCents: 0 }],
      scheduleCNetProfitCents: d(200_000),
      scheduleEOrdinaryIncomeCents: -d(20_000),
      ohioScheduleEBusinessCents: -d(20_000),
    });
    const nonbusiness = calculateReturn({ taxYear: 2025, filingStatus: "single", state: "OH", scheduleEOrdinaryIncomeCents: d(100_000) });
    expect(nonbusiness.state.taxableIncomeCents).toBe(d(98_100));
    expect(nonbusiness.state.warnings.some((w) => w.code === "OH_SCHEDULE_E_REVIEW")).toBe(true);
    expect(withLoss.state.taxableIncomeCents).toBe(withLoss.federal.agiCents - d(181_900));
    expect(withLoss.invariants).toEqual([]);
  });

  it("keeps Joint Filing Credit qualifying income consistent with excess Schedule E business income", () => {
    const withExcessScheduleE = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "OH",
      roundingMode: "cents",
      w2s: [{ id: "ws", owner: "spouse", employer: "Spouse Co", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
      scheduleEOrdinaryIncomeCents: d(300_000),
      ohioScheduleEBusinessCents: d(300_000),
    });
    const withoutSpouseWages = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "OH",
      roundingMode: "cents",
      w2s: [{ id: "ws", owner: "spouse", employer: "Spouse Co", box1WagesCents: d(499), box2FedWithheldCents: 0 }],
      scheduleEOrdinaryIncomeCents: d(300_000),
      ohioScheduleEBusinessCents: d(300_000),
    });
    const spouseAt500 = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "OH",
      roundingMode: "cents",
      w2s: [{ id: "ws", owner: "spouse", employer: "Spouse Co", box1WagesCents: d(500), box2FedWithheldCents: 0 }],
      scheduleEOrdinaryIncomeCents: d(300_000),
      ohioScheduleEBusinessCents: d(300_000),
    });
    expect(spouseAt500.state.totalTaxCents).toBeLessThan(withoutSpouseWages.state.totalTaxCents);
    expect(withExcessScheduleE.state.totalTaxCents).toBeGreaterThan(0);
    expect(withExcessScheduleE.invariants).toEqual([]);
  });

  it("property: Ohio Schedule E income up to the BID cap yields zero tax and excess is taxed at 3%", () => {
    runProperty({
      name: "OH_SCHEDULE_E_BID",
      runs: 40,
      baseSeed: 0x4f48_0028,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        mode: rng.pick(["cents", "wholeDollar"] as const),
        schedEDollars: rng.int(0, 450_000),
      }),
      check: ({ year, filingStatus, mode, schedEDollars }) => {
        const cap = filingStatus === "mfs" ? d(125_000) : d(250_000);
        const schedECents = d(schedEDollars);
        const res = calculateReturn({
          taxYear: year,
          filingStatus,
          state: "OH",
          roundingMode: mode,
          scheduleEOrdinaryIncomeCents: schedECents,
          ohioScheduleEBusinessCents: schedECents,
        });
        expect(res.invariants).toEqual([]);
        if (schedECents <= cap) {
          expect(res.state.taxableIncomeCents).toBe(0);
          expect(res.state.totalTaxCents).toBe(0);
        } else {
          expect(res.state.totalTaxCents).toBe(flatTaxOracle(res.state.taxableIncomeCents, 30_000, mode));
        }
      },
    });
  });
});

describe("Pennsylvania PA-40 compensation deferrals and municipal bond interest (72 P.S. 7303)", () => {
  it("adds PA-taxable Box 12 codes D, E, G when PA Box 16 is absent and ignores non-taxable codes", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: "cents",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Keystone Inc",
          state: "PA",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: 0,
          box12: [
            { code: "D", amountCents: d(10_000) },
            { code: "E", amountCents: d(2_000) },
            { code: "G", amountCents: d(1_500) },
            { code: "W", amountCents: d(3_500) },
            { code: "AA", amountCents: d(5_000) },
            { code: "DD", amountCents: d(8_000) },
          ],
        },
      ],
    });
    expect(lineCents(res.state.lines, "1")).toBe(d(93_500));
    expect(res.state.totalTaxCents).toBe(flatTaxOracle(d(93_500), 30_700, "cents"));
    expect(res.invariants).toEqual([]);
  });

  it("uses positive PA Box 16 wages directly without double-counting Box 12 deferrals", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: "cents",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Keystone Inc",
          state: "PA",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(95_000),
          box12: [{ code: "D", amountCents: d(15_000) }],
        },
      ],
    });
    expect(lineCents(res.state.lines, "1")).toBe(d(95_000));
    expect(res.state.totalTaxCents).toBe(flatTaxOracle(d(95_000), 30_700, "cents"));
  });

  it("adds Box 12 deferrals to Box 1 for non-PA W-2s even when out-of-state Box 16 is positive", () => {
    const res = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: "cents",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Empire Corp",
          state: "NY",
          box1WagesCents: d(80_000),
          box2FedWithheldCents: 0,
          box16StateWagesCents: d(80_000),
          box12: [{ code: "D", amountCents: d(12_000) }],
        },
      ],
    });
    expect(lineCents(res.state.lines, "1")).toBe(d(92_000));
    expect(res.state.totalTaxCents).toBe(flatTaxOracle(d(92_000), 30_700, "cents"));
  });

  it("taxes out-of-state Box 8 muni interest, excludes PA muni bonds, and warns on unlabeled Box 8", () => {
    const labeled = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "PA", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
      form1099Ints: [
        { id: "i-ny", payer: "NY Muni", box1InterestCents: d(1_000), box8TaxExemptInterestCents: d(4_000), bondIssuerState: "NY" },
        { id: "i-pa", payer: "PA Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(7_000), bondIssuerState: " pa " },
      ],
    });
    expect(lineCents(labeled.state.lines, "2")).toBe(d(5_000));
    expect(labeled.state.warnings.some((w) => w.code === "PA_MUNI_BOND_STATE_REVIEW")).toBe(false);
    expect(labeled.invariants).toEqual([]);

    const unlabeled = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "PA",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "PA", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i-u", payer: "Muni Fund", box1InterestCents: d(500), box8TaxExemptInterestCents: d(2_500) }],
    });
    expect(lineCents(unlabeled.state.lines, "2")).toBe(d(3_000));
    expect(unlabeled.state.warnings.some((w) => w.code === "PA_MUNI_BOND_STATE_REVIEW")).toBe(true);
    expect(unlabeled.invariants).toEqual([]);
  });

  it("property: PA compensation and interest match independent statutory oracle across years and modes", () => {
    runProperty({
      name: "PA_COMPENSATION_AND_MUNI_INTEREST",
      runs: 40,
      baseSeed: 0x5041_7303,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        mode: rng.pick(["cents", "wholeDollar"] as const),
        box1Dollars: rng.int(30_000, 150_000),
        deferralDollars: rng.int(0, 20_000),
        usePaBox16: rng.bool(),
        outMuniDollars: rng.int(0, 10_000),
        paMuniDollars: rng.int(0, 10_000),
        box12Code: rng.pick(["D", "E", "G", "S"] as const),
      }),
      check: ({ year, mode, box1Dollars, deferralDollars, usePaBox16, outMuniDollars, paMuniDollars, box12Code }) => {
        const expectedComp = d(box1Dollars + deferralDollars);
        const res = calculateReturn({
          taxYear: year,
          filingStatus: "single",
          state: "PA",
          roundingMode: mode,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Co",
              state: "PA",
              box1WagesCents: d(box1Dollars),
              box2FedWithheldCents: 0,
              box16StateWagesCents: usePaBox16 ? expectedComp : 0,
              box12: deferralDollars > 0 ? [{ code: box12Code, amountCents: d(deferralDollars) }] : [],
            },
          ],
          form1099Ints: [
            { id: "i-out", payer: "Out Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(outMuniDollars), bondIssuerState: "NJ" },
            { id: "i-pa", payer: "PA Muni", box1InterestCents: 0, box8TaxExemptInterestCents: d(paMuniDollars), bondIssuerState: "PA" },
          ],
        });
        expect(res.invariants).toEqual([]);
        expect(lineCents(res.state.lines, "1")).toBe(expectedComp);
        expect(lineCents(res.state.lines, "2")).toBe(d(outMuniDollars));
        expect(res.state.totalTaxCents).toBe(flatTaxOracle(expectedComp + d(outMuniDollars), 30_700, mode));
      },
    });
  });
});

describe("Massachusetts 4% Fair Share surtax after charitable deductions (M.G.L. c. 62, 4(d))", () => {
  const SURTAX_THRESHOLDS: Record<Exclude<TaxYear, 2022>, number> = {
    2023: d(1_000_000),
    2024: d(1_053_750),
    2025: d(1_083_150),
    2026: d(1_107_750),
  };

  it("reduces the 4% surtax base by charitable deductions on both Form 1 and Form 1-NR/PY", () => {
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Beacon", state: "MA", box1WagesCents: d(1_200_000), box2FedWithheldCents: 0 }],
    };
    const withoutCharity = calculateReturn(baseDraft);
    const withCharity = calculateReturn({ ...baseDraft, scheduleA: { charitableCashCents: d(50_000) } });
    expect(lineCents(withoutCharity.state.lines, "4") - lineCents(withCharity.state.lines, "4")).toBe(d(2_000));
    expect(withCharity.invariants).toEqual([]);

    const belowThresholdAfterCharity = calculateReturn({
      ...baseDraft,
      w2s: [{ id: "w1", owner: "primary", employer: "Beacon", state: "MA", box1WagesCents: d(1_120_000), box2FedWithheldCents: 0 }],
      scheduleA: { charitableCashCents: d(50_000) },
    });
    expect(lineCents(belowThresholdAfterCharity.state.lines, "4")).toBe(0);

    const nrWithoutCharity = calculateReturn({
      ...baseDraft,
      w2s: [{ id: "w1", owner: "primary", employer: "Beacon", state: "MA", box1WagesCents: d(2_400_000), box2FedWithheldCents: 0 }],
      partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    const nrWithCharity = calculateReturn({
      ...baseDraft,
      w2s: [{ id: "w1", owner: "primary", employer: "Beacon", state: "MA", box1WagesCents: d(2_400_000), box2FedWithheldCents: 0 }],
      scheduleA: { charitableCashCents: d(100_000) },
      partYearStates: [{ state: "MA", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    const nrRowNoCharity = nrWithoutCharity.stateReturns?.[0];
    const nrRowWithCharity = nrWithCharity.stateReturns?.[0];
    if (!nrRowNoCharity || !nrRowWithCharity) throw new Error("Missing MA return");
    expect(lineCents(nrRowNoCharity.lines, "32b") - lineCents(nrRowWithCharity.lines, "32b")).toBe(d(2_000));
    expect(nrWithCharity.invariants).toEqual([]);
  });

  it("property: MA Form 1 and Form 1-NR/PY surtax matches 4% of net taxable income above threshold across 2023-2026", () => {
    runProperty({
      name: "MA_SURTAX_AFTER_CHARITY",
      runs: 40,
      baseSeed: 0x4d41_0062,
      generate: (rng) => ({
        year: rng.pick([2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        mode: rng.pick(["cents", "wholeDollar"] as const),
        wagesDollars: rng.int(1_050_000, 1_800_000),
        charityDollars: rng.int(0, 150_000),
      }),
      check: ({ year, filingStatus, mode, wagesDollars, charityDollars }) => {
        const res = calculateReturn({
          taxYear: year,
          filingStatus,
          state: "MA",
          roundingMode: mode,
          w2s: [{ id: "w1", owner: "primary", employer: "Beacon", state: "MA", box1WagesCents: d(wagesDollars), box2FedWithheldCents: 0 }],
          scheduleA: { charitableCashCents: d(charityDollars) },
        });
        expect(res.invariants).toEqual([]);
        const threshold = SURTAX_THRESHOLDS[year];
        const charitableFloorCents =
          year >= 2026 ? (mode === "wholeDollar" ? Math.round(wagesDollars * 0.005) * 100 : Math.round(d(wagesDollars) * 0.005)) : 0;
        const effectiveCharityCents = Math.max(0, d(charityDollars) - charitableFloorCents);
        const expectedSurtax = flatTaxOracle(Math.max(0, res.state.taxableIncomeCents - effectiveCharityCents - threshold), 40_000, mode);
        expect(lineCents(res.state.lines, "4")).toBe(expectedSurtax);
      },
    });
  });
});

it("keeps PA withholding separate from the issuer and deducts direct HSA contributions once", () => {
  const res = calculateReturn({
    taxYear: 2025,
    filingStatus: "single",
    state: "PA",
    hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: d(500) },
    form1099Ints: [{ id: "a", payer: "Fund", state: "PA", box1InterestCents: d(50000), box8TaxExemptInterestCents: d(1000) }],
    scheduleCNetProfitCents: -d(3000),
  });
  expect(res.state.taxableIncomeCents).toBe(d(50500));
  expect(res.state.warnings.some((w) => w.code === "PA_MUNI_BOND_STATE_REVIEW")).toBe(true);
});

it("preserves MA surtax on dividends when no Part B income is available", () => {
  const draft = {
    taxYear: 2025,
    filingStatus: "single",
    state: "MA",
    form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: d(1200000) }],
  } as const;
  const before = calculateReturn({ ...draft, form1099Divs: [...draft.form1099Divs] });
  const after = calculateReturn({ ...draft, form1099Divs: [...draft.form1099Divs], scheduleA: { charitableCashCents: d(50000) } });
  expect(lineCents(before.state.lines, "4")).toBeGreaterThan(0);
  expect(after.state.totalTaxCents).toBe(before.state.totalTaxCents);
});

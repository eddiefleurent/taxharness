import { describe, expect, it } from "vitest";
import { compareOracles } from "../../scripts/oracles/compare.js";
import { d } from "../../src/tax/core/params-years.js";
import { FILING_STATUSES, type FilingStatus, type StateCode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

function wageReturn(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra?: Partial<TaxReturnInputDraft>,
): TaxReturnInputDraft {
  return {
    state,
    taxYear,
    filingStatus,
    roundingMode: "cents",
    w2s:
      wagesCents > 0
        ? [{ id: "w-primary", owner: "primary", employer: "Test Corp", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }]
        : [],
    ...extra,
  };
}

describe("Oracle 408-vector triangulation statutory state tax fixes", () => {
  it("AR: high-income tax formula is continuous at the threshold across 2022-2026", () => {
    const arHoldouts: readonly { year: TaxYear; status: FilingStatus; wagesCents: number; expectedTaxCents: number }[] = [
      { year: 2022, status: "single", wagesCents: d(96_270), expectedTaxCents: 440_980 },
      { year: 2022, status: "mfj", wagesCents: d(98_540), expectedTaxCents: 438_080 },
      { year: 2023, status: "single", wagesCents: d(102_340), expectedTaxCents: 451_730 },
      { year: 2024, status: "single", wagesCents: d(102_410), expectedTaxCents: 378_360 },
      { year: 2025, status: "single", wagesCents: d(102_470), expectedTaxCents: 378_000 },
      { year: 2026, status: "single", wagesCents: d(102_470), expectedTaxCents: 359_110 },
      { year: 2026, status: "single", wagesCents: d(202_470), expectedTaxCents: 729_110 },
    ];
    for (const h of arHoldouts) {
      expect(calculateReturn(wageReturn("AR", h.year, h.status, h.wagesCents)).state.totalTaxCents).toBe(h.expectedTaxCents);
    }

    const schedules: Record<TaxYear, { threshold: number; topRate: number; stdDed: number }> = {
      2022: { threshold: 94_000, topRate: 0.049, stdDed: 2_270 },
      2023: { threshold: 100_000, topRate: 0.047, stdDed: 2_340 },
      2024: { threshold: 100_000, topRate: 0.039, stdDed: 2_410 },
      2025: { threshold: 100_000, topRate: 0.039, stdDed: 2_470 },
      2026: { threshold: 100_000, topRate: 0.037, stdDed: 2_470 },
    };

    runProperty({
      name: "AR high-income threshold continuity, marginal rate, and credit laws",
      runs: 60,
      baseSeed: 0x408_0001,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        excessCents: rng.int(d(100), d(300_000)),
        deltaCents: rng.int(d(100), d(100_000)),
      }),
      check: ({ taxYear, filingStatus, excessCents, deltaCents }) => {
        const s = schedules[taxYear];
        const filers = filingStatus === "mfj" ? 2 : 1;
        const baseWages = d(s.threshold) + d(s.stdDed) * filers;
        const below = calculateReturn(wageReturn("AR", taxYear, filingStatus, baseWages - 1)).state.totalTaxCents;
        const at = calculateReturn(wageReturn("AR", taxYear, filingStatus, baseWages)).state.totalTaxCents;
        const above = calculateReturn(wageReturn("AR", taxYear, filingStatus, baseWages + excessCents)).state.totalTaxCents;
        const higher = calculateReturn(wageReturn("AR", taxYear, filingStatus, baseWages + excessCents + deltaCents)).state.totalTaxCents;
        expect(at).toBeGreaterThanOrEqual(below);
        expect(at - below).toBeLessThanOrEqual(10);
        const marginal = higher - above;
        expect(marginal).toBeGreaterThanOrEqual(Math.floor(deltaCents * s.topRate) - 1);
        expect(marginal).toBeLessThanOrEqual(Math.ceil(deltaCents * s.topRate) + 1);
        const singleAtSameTaxable = calculateReturn(wageReturn("AR", taxYear, "single", d(s.threshold) + excessCents + d(s.stdDed))).state
          .totalTaxCents;
        const expectedCreditDiff = filingStatus === "mfj" || filingStatus === "hoh" ? d(29) : 0;
        expect(singleAtSameTaxable - above).toBe(expectedCreditDiff);
      },
    });
  });

  it("AZ: 2022 uses enacted $28,653/$57,305 bracket edges and 25% LTCG subtraction is capped by net capital gain", () => {
    const az2022Holdouts: readonly { status: FilingStatus; taxableDollars: number; expectedTaxCents: number }[] = [
      { status: "single", taxableDollars: 28_653, expectedTaxCents: 73_065 },
      { status: "single", taxableDollars: 128_653, expectedTaxCents: 371_065 },
      { status: "mfj", taxableDollars: 57_305, expectedTaxCents: 146_128 },
      { status: "mfj", taxableDollars: 157_305, expectedTaxCents: 444_128 },
    ];
    for (const h of az2022Holdouts) {
      const fedStdDed = calculateReturn(wageReturn("AZ", 2022, h.status, 0)).federal.deductionCents;
      const res = calculateReturn(wageReturn("AZ", 2022, h.status, d(h.taxableDollars) + fedStdDed));
      expect(res.state.totalTaxCents).toBe(h.expectedTaxCents);
    }

    runProperty({
      name: "AZ 2022 bracket marginal rates and filing-status ordering",
      runs: 40,
      baseSeed: 0x408_0002,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        belowDeltaCents: rng.int(d(1_000), d(10_000)),
        aboveOffsetCents: rng.int(d(1_000), d(100_000)),
        aboveDeltaCents: rng.int(d(1_000), d(100_000)),
      }),
      check: ({ filingStatus, belowDeltaCents, aboveOffsetCents, aboveDeltaCents }) => {
        const edge = filingStatus === "mfj" || filingStatus === "hoh" ? d(57_305) : d(28_653);
        const fedStdDed = calculateReturn(wageReturn("AZ", 2022, filingStatus, 0)).federal.deductionCents;
        const atLow = calculateReturn(wageReturn("AZ", 2022, filingStatus, d(15_000) + fedStdDed)).state.totalTaxCents;
        const atLowPlus = calculateReturn(wageReturn("AZ", 2022, filingStatus, d(15_000) + belowDeltaCents + fedStdDed)).state
          .totalTaxCents;
        expect(atLowPlus - atLow).toBeGreaterThanOrEqual(Math.floor(belowDeltaCents * 0.0255) - 1);
        expect(atLowPlus - atLow).toBeLessThanOrEqual(Math.ceil(belowDeltaCents * 0.0255) + 1);

        const atAbove = calculateReturn(wageReturn("AZ", 2022, filingStatus, edge + aboveOffsetCents + fedStdDed)).state.totalTaxCents;
        const atAbovePlus = calculateReturn(wageReturn("AZ", 2022, filingStatus, edge + aboveOffsetCents + aboveDeltaCents + fedStdDed))
          .state.totalTaxCents;
        expect(atAbovePlus - atAbove).toBeGreaterThanOrEqual(Math.floor(aboveDeltaCents * 0.0298) - 1);
        expect(atAbovePlus - atAbove).toBeLessThanOrEqual(Math.ceil(aboveDeltaCents * 0.0298) + 1);
      },
    });

    runProperty({
      name: "AZ short-term losses reduce taxable income by 75% while net gains remain positive",
      runs: 40,
      baseSeed: 0x408_0003,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        ltcgCents: rng.int(d(5_000), d(50_000)),
        stLossCents: rng.int(d(500), d(4_000)),
      }),
      check: ({ taxYear, filingStatus, ltcgCents, stLossCents }) => {
        const base = calculateReturn(
          wageReturn("AZ", taxYear, filingStatus, d(100_000), {
            capitalLots: [
              {
                id: "lt1",
                source: "1099-b",
                broker: "Broker",
                description: "Stock",
                term: "long",
                covered: true,
                dateAcquired: "2020-01-01",
                dateSold: `${taxYear}-06-01`,
                proceedsCents: ltcgCents + d(10_000),
                costBasisCents: d(10_000),
                washSaleDisallowedCents: 0,
              },
            ],
          }),
        );
        const withStLoss = calculateReturn(
          wageReturn("AZ", taxYear, filingStatus, d(100_000), {
            capitalLots: [
              {
                id: "lt1",
                source: "1099-b",
                broker: "Broker",
                description: "Stock",
                term: "long",
                covered: true,
                dateAcquired: "2020-01-01",
                dateSold: `${taxYear}-06-01`,
                proceedsCents: ltcgCents + d(10_000),
                costBasisCents: d(10_000),
                washSaleDisallowedCents: 0,
              },
              {
                id: "st1",
                source: "1099-b",
                broker: "Broker",
                description: "Short",
                term: "short",
                covered: true,
                dateAcquired: `${taxYear}-01-01`,
                dateSold: `${taxYear}-06-01`,
                proceedsCents: d(10_000),
                costBasisCents: d(10_000) + stLossCents,
                washSaleDisallowedCents: 0,
              },
            ],
          }),
        );
        const reduction = base.state.taxableIncomeCents - withStLoss.state.taxableIncomeCents;
        expect(reduction).toBeGreaterThanOrEqual(Math.floor(stLossCents * 0.75));
        expect(reduction).toBeLessThanOrEqual(Math.ceil(stLossCents * 0.75));
      },
    });
  });

  it("CA: CalEITC applies the 85% adjustment factor and matches 2022 FTB 3514 EITC Table across all child tiers", () => {
    const ftb2022Table: readonly (readonly [number, readonly [number, number, number, number]])[] = [
      [5_025, [230, 1_452, 1_709, 1_922]],
      [6_025, [220, 1_741, 2_049, 2_305]],
      [10_025, [184, 790, 2_680, 3_015]],
      [11_225, [173, 565, 2_272, 2_556]],
      [20_025, [92, 300, 418, 424]],
    ];

    for (const [earnedDollars, expectedByDeps] of ftb2022Table) {
      for (let deps = 0; deps <= 3; deps++) {
        const res = calculateReturn(
          wageReturn("CA", 2022, "single", d(earnedDollars), {
            federalDependentCredits: { dependents: Array.from({ length: deps }, () => ({ qualifyingChildUnder17: true })) },
          }),
        );
        const calEitc = res.state.lines.find((l) => l.line === "75")?.amountCents ?? 0;
        expect(calEitc).toBe(d(expectedByDeps[deps]!));
      }
    }

    runProperty({
      name: "CA CalEITC phaseout monotonicity across 2022-2026",
      runs: 50,
      baseSeed: 0x408_0004,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        deps: rng.int(0, 3),
        lowDollars: rng.int(10_500, 22_000),
        deltaDollars: rng.int(500, 6_000),
      }),
      check: ({ taxYear, deps, lowDollars, deltaDollars }) => {
        const extra = { federalDependentCredits: { dependents: Array.from({ length: deps }, () => ({ qualifyingChildUnder17: true })) } };
        const low = calculateReturn(wageReturn("CA", taxYear, "single", d(lowDollars), extra));
        const high = calculateReturn(wageReturn("CA", taxYear, "single", d(lowDollars + deltaDollars), extra));
        const lowCredit = low.state.lines.find((l) => l.line === "75")?.amountCents ?? 0;
        const highCredit = high.state.lines.find((l) => l.line === "75")?.amountCents ?? 0;
        expect(lowCredit).toBeGreaterThanOrEqual(highCredit);
      },
    });
  });

  it("IA: 2022 deducts federal income tax liability (pre-HF 2317) while 2023+ does not", () => {
    const ia2022Single = calculateReturn(wageReturn("IA", 2022, "single", d(100_000)));
    expect(ia2022Single.state.taxableIncomeCents).toBe(8_302_200);
    const ia2023Single = calculateReturn(wageReturn("IA", 2023, "single", d(100_000)));
    expect(ia2023Single.state.taxableIncomeCents).toBe(8_615_000);

    runProperty({
      name: "IA 2022 federal tax deduction vs 2023+ federal taxable income conformity",
      runs: 40,
      baseSeed: 0x408_0005,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        postYear: rng.pick([2023, 2024, 2025, 2026] as const),
        wagesCents: rng.int(d(40_000), d(250_000)),
      }),
      check: ({ filingStatus, postYear, wagesCents }) => {
        const res2022 = calculateReturn(wageReturn("IA", 2022, filingStatus, wagesCents));
        const stdDed = filingStatus === "single" || filingStatus === "mfs" ? d(2_210) : d(5_450);
        const implicitFedDed = res2022.federal.agiCents - stdDed - res2022.state.taxableIncomeCents;
        expect(res2022.federal.totalTaxCents).toBeGreaterThan(0);
        expect(implicitFedDed).toBeGreaterThan(0);
        expect(implicitFedDed).toBeLessThanOrEqual(res2022.federal.totalTaxCents);

        const resPost = calculateReturn(wageReturn("IA", postYear, filingStatus, wagesCents));
        expect(resPost.state.taxableIncomeCents).toBe(resPost.federal.taxableIncomeCents);
      },
    });
  });

  it("ID: assesses $10 Permanent Building Fund tax (Idaho Code § 63-3082) when required to file", () => {
    runProperty({
      name: "ID $10 Permanent Building Fund tax",
      runs: 40,
      baseSeed: 0x408_0006,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.int(d(60_000), d(300_000)),
      }),
      check: ({ taxYear, filingStatus, wagesCents }) => {
        const res = calculateReturn(wageReturn("ID", taxYear, filingStatus, wagesCents));
        const pbfLine = res.state.lines.find((l) => l.line === "29");
        expect(pbfLine?.amountCents).toBe(d(10));

        const zeroRes = calculateReturn(wageReturn("ID", taxYear, filingStatus, 0));
        expect(zeroRes.state.lines.find((l) => l.line === "29")).toBeUndefined();
      },
    });
  });

  it("KY: MFJ Form 740 Filing Status 2 grants each spouse with income up to one standard deduction", () => {
    const kyStdDed: Record<TaxYear, number> = { 2022: d(2_770), 2023: d(2_980), 2024: d(3_160), 2025: d(3_270), 2026: d(3_360) };

    runProperty({
      name: "KY MFJ single-earner vs dual-income standard deduction",
      runs: 40,
      baseSeed: 0x408_0007,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.int(d(60_000), d(200_000)),
        interestCents: rng.int(d(10_000), d(40_000)),
      }),
      check: ({ taxYear, wagesCents, interestCents }) => {
        const stdDed = kyStdDed[taxYear];
        const oneEarner = calculateReturn(wageReturn("KY", taxYear, "mfj", wagesCents));
        expect(oneEarner.federal.agiCents - oneEarner.state.taxableIncomeCents).toBe(stdDed);

        const withUnearned = calculateReturn({
          state: "KY",
          taxYear,
          filingStatus: "mfj",
          roundingMode: "cents",
          w2s: [
            { id: "w-spouse", owner: "spouse", employer: "Spouse Corp", state: "KY", box1WagesCents: wagesCents, box2FedWithheldCents: 0 },
          ],
          form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents, box3UsTreasuryInterestCents: 0 }],
        });
        expect(withUnearned.federal.agiCents - withUnearned.state.taxableIncomeCents).toBe(stdDed * 2);
      },
    });
  });

  it("MA: FICA deduction computes Social Security tax even when only Medicare tax is explicitly withheld", () => {
    runProperty({
      name: "MA FICA independent SS and Medicare computation",
      runs: 40,
      baseSeed: 0x408_0008,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["single", "hoh", "mfs"] as const),
        wagesCents: rng.int(d(40_000), d(150_000)),
      }),
      check: ({ taxYear, filingStatus, wagesCents }) => {
        const medWithheld = Math.round((wagesCents * 14_500) / 1_000_000);
        const withoutSsWithheld = calculateReturn({
          state: "MA",
          taxYear,
          filingStatus,
          roundingMode: "cents",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Corp",
              state: "MA",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              socialSecurityTaxWithheldCents: 0,
              box5MedicareWagesCents: wagesCents,
              box6MedicareWithheldCents: medWithheld,
            },
          ],
        });
        const neitherWithheld = calculateReturn(wageReturn("MA", taxYear, filingStatus, wagesCents));
        expect(withoutSsWithheld.state.taxableIncomeCents).toBe(neitherWithheld.state.taxableIncomeCents);
        expect(withoutSsWithheld.state.totalTaxCents).toBe(neitherWithheld.state.totalTaxCents);
      },
    });
  });

  it("MD: Two-Income Married Couple Subtraction includes unattributed unearned income on primary", () => {
    runProperty({
      name: "MD two-income subtraction with spouse wages and primary unearned income",
      runs: 30,
      baseSeed: 0x408_0009,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        spouseWagesCents: rng.int(d(80_000), d(300_000)),
        interestCents: rng.int(d(2_000), d(20_000)),
      }),
      check: ({ taxYear, spouseWagesCents, interestCents }) => {
        const res = calculateReturn({
          state: "MD",
          taxYear,
          filingStatus: "mfj",
          roundingMode: "cents",
          w2s: [
            {
              id: "w-spouse",
              owner: "spouse",
              employer: "Spouse Corp",
              state: "MD",
              box1WagesCents: spouseWagesCents,
              box2FedWithheldCents: 0,
            },
          ],
          form1099Ints: [{ id: "int-1", payer: "Bank", box1InterestCents: interestCents, box3UsTreasuryInterestCents: 0 }],
        });
        const line14 = res.state.lines.find((l) => l.line === "14")?.amountCents ?? 0;
        expect(line14).toBe(d(1_200));
      },
    });
  });

  it("OK: MFJ/HoH top bracket starts at $12,200 in 2022-2023 and $14,400 in 2024-2026 (68 O.S. § 2355)", () => {
    for (const year of [2022, 2023] as const) {
      expect(calculateReturn(wageReturn("OK", year, "mfj", d(26_900))).state.totalTaxCents).toBe(22_450);
      expect(calculateReturn(wageReturn("OK", year, "mfj", d(126_900))).state.totalTaxCents).toBe(497_450);
    }
    for (const year of [2024, 2025] as const) {
      expect(calculateReturn(wageReturn("OK", year, "mfj", d(29_100))).state.totalTaxCents).toBe(30_700);
      expect(calculateReturn(wageReturn("OK", year, "mfj", d(126_900))).state.totalTaxCents).toBe(495_250);
    }
    expect(calculateReturn(wageReturn("OK", 2026, "mfj", d(29_100))).state.totalTaxCents).toBe(21_850);
    expect(calculateReturn(wageReturn("OK", 2026, "mfj", d(129_100))).state.totalTaxCents).toBe(471_850);
    expect(calculateReturn(wageReturn("OK", 2026, "hoh", d(24_750))).state.totalTaxCents).toBe(21_850);

    runProperty({
      name: "OK MFJ/HoH top bracket marginal rate and 2026 HB 2764 tax cut across 2022-2026",
      runs: 50,
      baseSeed: 0x408_000a,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(["mfj", "hoh"] as const),
        taxableAboveTopCents: rng.int(d(1_000), d(150_000)),
        deltaCents: rng.int(d(1_000), d(100_000)),
      }),
      check: ({ taxYear, filingStatus, taxableAboveTopCents, deltaCents }) => {
        const stdDed = filingStatus === "mfj" ? d(12_700) : d(9_350);
        const exemptions = filingStatus === "mfj" ? d(2_000) : d(1_000);
        const topEdge = taxYear >= 2024 ? d(14_400) : d(12_200);
        const topRate = taxYear === 2026 ? 0.045 : 0.0475;
        const baseWages = topEdge + taxableAboveTopCents + stdDed + exemptions;
        const baseTax = calculateReturn(wageReturn("OK", taxYear, filingStatus, baseWages)).state.totalTaxCents;
        const higherTax = calculateReturn(wageReturn("OK", taxYear, filingStatus, baseWages + deltaCents)).state.totalTaxCents;
        expect(higherTax - baseTax).toBeGreaterThanOrEqual(Math.floor(deltaCents * topRate) - 1);
        expect(higherTax - baseTax).toBeLessThanOrEqual(Math.ceil(deltaCents * topRate) + 1);
        if (taxYear === 2026) {
          const priorYearTax = calculateReturn(wageReturn("OK", 2025, filingStatus, baseWages)).state.totalTaxCents;
          expect(baseTax).toBeLessThan(priorYearTax);
        }
      },
    });
  });

  it("SC: 2023 SC1040TT uses a $670 subtraction in the top bracket", () => {
    for (const status of FILING_STATUSES) {
      const fedDed = calculateReturn(wageReturn("SC", 2023, status, 0)).federal.deductionCents;
      expect(calculateReturn(wageReturn("SC", 2023, status, d(100_000) + fedDed)).state.totalTaxCents).toBe(573_000);
      expect(calculateReturn(wageReturn("SC", 2023, status, d(250_000) + fedDed)).state.totalTaxCents).toBe(1_533_000);
    }

    runProperty({
      name: "SC 2023 top-bracket marginal rate and status invariance",
      runs: 30,
      baseSeed: 0x408_000b,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        taxableCents: rng.int(d(100_000), d(300_000)),
        deltaCents: rng.int(d(1_000), d(100_000)),
      }),
      check: ({ filingStatus, taxableCents, deltaCents }) => {
        const fedDed = calculateReturn(wageReturn("SC", 2023, filingStatus, 0)).federal.deductionCents;
        const singleDed = calculateReturn(wageReturn("SC", 2023, "single", 0)).federal.deductionCents;
        const baseTax = calculateReturn(wageReturn("SC", 2023, filingStatus, taxableCents + fedDed)).state.totalTaxCents;
        const higherTax = calculateReturn(wageReturn("SC", 2023, filingStatus, taxableCents + deltaCents + fedDed)).state.totalTaxCents;
        const singleTax = calculateReturn(wageReturn("SC", 2023, "single", taxableCents + singleDed)).state.totalTaxCents;
        expect(baseTax).toBe(singleTax);
        expect(higherTax - baseTax).toBeGreaterThanOrEqual(Math.floor(deltaCents * 0.064) - 1);
        expect(higherTax - baseTax).toBeLessThanOrEqual(Math.ceil(deltaCents * 0.064) + 1);
        expect(baseTax).toBeLessThan(Math.floor(taxableCents * 0.064));
      },
    });
  });

  it("UT: 2023 Taxpayer Tax Credit uses $1,941 dependent exemption and $16,742/$25,114/$33,484 phaseout thresholds", () => {
    const utCredit = (status: FilingStatus, wagesCents: number, deps: number) =>
      calculateReturn(
        wageReturn("UT", 2023, status, wagesCents, {
          federalDependentCredits: { dependents: Array.from({ length: deps }, () => ({ qualifyingChildUnder17: false })) },
        }),
      ).state.lines.find((l) => l.line === "4")?.amountCents ?? 0;

    expect(utCredit("single", d(16_000), 0)).toBe(83_100);
    expect(utCredit("single", d(16_000), 1)).toBe(94_746);
    expect(utCredit("hoh", d(25_114), 1)).toBe(136_446);
    expect(utCredit("mfj", d(33_484), 2)).toBe(189_492);
    expect(utCredit("single", d(50_000), 2)).toBe(63_157);

    const thresholds: Record<FilingStatus, number> = { single: d(16_742), mfs: d(16_742), hoh: d(25_114), mfj: d(33_484) };

    runProperty({
      name: "UT 2023 Taxpayer Tax Credit dependent, phaseout, and filing-status laws",
      runs: 40,
      baseSeed: 0x408_000c,
      generate: (rng) => ({
        filingStatus: rng.pick(FILING_STATUSES),
        deps: rng.int(0, 2),
        aboveThresholdCents: rng.int(d(1_000), d(40_000)),
        deltaCents: rng.int(d(1_000), d(15_000)),
      }),
      check: ({ filingStatus, deps, aboveThresholdCents, deltaCents }) => {
        const wagesCents = thresholds[filingStatus] + aboveThresholdCents;
        const base = utCredit(filingStatus, wagesCents, deps);
        const withExtraDep = utCredit(filingStatus, wagesCents, deps + 1);
        const atHigherWages = utCredit(filingStatus, wagesCents + deltaCents, deps);
        expect(base).toBeGreaterThanOrEqual(0);
        expect(withExtraDep).toBeGreaterThanOrEqual(base);
        expect(withExtraDep - base).toBeLessThanOrEqual(11_646);
        expect(atHigherWages).toBeLessThanOrEqual(base);
        if (atHigherWages > 0) {
          expect(base - atHigherWages).toBeGreaterThanOrEqual(Math.floor(deltaCents * 0.013) - 1);
          expect(base - atHigherWages).toBeLessThanOrEqual(Math.ceil(deltaCents * 0.013) + 1);
        }
        const mfjAtSame = utCredit("mfj", d(40_000) + aboveThresholdCents, deps);
        const hohAtSame = utCredit("hoh", d(40_000) + aboveThresholdCents, deps);
        const singleAtSame = utCredit("single", d(40_000) + aboveThresholdCents, deps);
        expect(mfjAtSame).toBeGreaterThanOrEqual(hohAtSame);
        expect(hohAtSame).toBeGreaterThanOrEqual(singleAtSame);
      },
    });
  });

  it("Oracle triangulation classifies CO 2023 TABOR and DC independent childless EITC as known_scope_gap", () => {
    const report = compareOracles(
      [
        {
          taxsimid: 1,
          year: 2023,
          state: 6,
          stratum: { filingStatus: "mfj", taxYear: 2023, state: "CO", profile: "mfj_dependents" },
          taxharness: { fiitax: 9253.44, siitax: 3920.93, eitc: 0 },
        },
        {
          taxsimid: 2,
          year: 2022,
          state: 9,
          stratum: { filingStatus: "single", taxYear: 2022, state: "DC", profile: "low_income" },
          taxharness: { fiitax: 492.7, siitax: 197.08, eitc: 0 },
        },
      ],
      [
        { taxsimid: 1, year: 2023, state: 6, fiitax: 9253.44, siitax: 2320.93, eitc: 0 },
        { taxsimid: 2, year: 2022, state: 9, fiitax: 492.7, siitax: -362.92, eitc: 0 },
      ],
      [
        { taxsimid: 1, year: 2023, state: 6, fiitax: 9253.44, siitax: 2320.93, v10: 0, v18: 0, v25: 0 },
        { taxsimid: 2, year: 2022, state: 9, fiitax: 492.7, siitax: -362.92, v10: 0, v18: 0, v25: 0 },
      ],
    );
    expect(report.byCategory.taxharness_outlier).toBe(0);
    expect(report.byCategory.known_scope_gap).toBe(2);
    expect(report.byCategory.all_agree).toBe(2);
  });
});

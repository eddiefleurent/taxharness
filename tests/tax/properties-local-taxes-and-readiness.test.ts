import { describe, expect, it } from "vitest";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness, IN_COUNTIES, type InCounty, MD_COUNTIES, type MdCounty } from "../../src/tax/index.js";
import { runProperty } from "../helpers/property-harness.js";

const dollars = (n: number): number => Math.round(n * 100);

function readyBase(state: "MD" | "IN" | "NY" | "none", overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        employer: "Acme",
        owner: "primary",
        state: state === "none" ? "TX" : state,
        box1WagesCents: dollars(100_000),
        box2FedWithheldCents: dollars(25_000),
        box17StateWithheldCents: state === "none" ? 0 : dollars(5_000),
      },
    ],
    ...overrides,
  };
}

describe("Maryland local income tax properties", () => {
  it("property: every one of the 24 MD jurisdictions computes local tax, populates line 28, and clears MD_LOCAL_INCOME_TAX_NOT_INCLUDED", () => {
    expect(MD_COUNTIES).toHaveLength(24);
    runProperty({
      name: "MD 24-county local income tax",
      runs: 48,
      baseSeed: 0x3d01_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        county: rng.pick(MD_COUNTIES),
        wagesCents: rng.cents(dollars(40_000), dollars(500_000)),
        filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
      }),
      check: ({ taxYear, county, wagesCents, filingStatus }) => {
        const baseInput = readyBase("MD", {
          taxYear,
          filingStatus,
          ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
          ...(filingStatus === "hoh" ? { reviewedWarnings: ["HOH_NO_QUALIFYING_PERSON"] } : {}),
          w2s: [{ ...readyBase("MD").w2s![0]!, box1WagesCents: wagesCents, box2FedWithheldCents: Math.round(wagesCents * 0.35) }],
        });
        const withoutCounty = calculateReturn(baseInput);
        const withCountyInput: TaxReturnInputDraft = { ...baseInput, mdCounty: county };
        const withCounty = calculateReturn(withCountyInput);
        expect(withCounty.invariants).toEqual([]);
        expect(withCounty.state.localTaxCents).toBeGreaterThan(0);
        expect(withCounty.state.totalTaxCents).toBe(withoutCounty.state.totalTaxCents + withCounty.state.localTaxCents!);
        const line28 = withCounty.state.lines.find((row) => row.line === "28")?.amountCents;
        expect(line28).toBe(withCounty.state.localTaxCents);
        expect(withCounty.state.warnings.some((w) => w.code === "MD_LOCAL_INCOME_TAX_NOT_INCLUDED")).toBe(false);
        const readiness = filingReadiness(withCountyInput, withCounty);
        expect(readiness.reasons.some((r) => r.code === "MD_LOCAL_INCOME_TAX_NOT_INCLUDED")).toBe(false);
        expect(readiness.status).toBe("ready");
      },
    });
  });

  it("applies exact 2022-2026 statutory rate changes and Anne Arundel / Frederick graduated brackets", () => {
    const mdTax = (taxYear: TaxYear, mdCounty: MdCounty, wagesDollars: number, filingStatus: "single" | "mfj" = "single") => {
      const input = readyBase("MD", {
        taxYear,
        filingStatus,
        mdCounty,
        roundingMode: "cents",
        w2s: [{ ...readyBase("MD").w2s![0]!, box1WagesCents: dollars(wagesDollars) }],
      });
      return calculateReturn(input).state;
    };

    const aa2022 = mdTax(2022, "Anne Arundel", 200_000);
    expect(aa2022.localTaxCents).toBe(Math.round(aa2022.taxableIncomeCents * 0.0281));

    const aa2024 = mdTax(2024, "Anne Arundel", 500_000);
    const aa2024Expected =
      Math.round(dollars(50_000) * 0.027) +
      Math.round(dollars(350_000) * 0.0281) +
      Math.round((aa2024.taxableIncomeCents - dollars(400_000)) * 0.032);
    expect(aa2024.localTaxCents).toBe(aa2024Expected);

    const aa2025 = mdTax(2025, "Anne Arundel", 500_000);
    const aa2025Expected =
      Math.round(dollars(50_000) * 0.027) +
      Math.round(dollars(350_000) * 0.0294) +
      Math.round((aa2025.taxableIncomeCents - dollars(400_000)) * 0.032);
    expect(aa2025.localTaxCents).toBe(aa2025Expected);

    const fred2022 = mdTax(2022, "Frederick", 200_000);
    expect(fred2022.localTaxCents).toBe(Math.round(fred2022.taxableIncomeCents * 0.0296));

    const fred2025 = mdTax(2025, "Frederick", 200_000);
    expect(fred2025.localTaxCents).toBe(Math.round(fred2025.taxableIncomeCents * 0.032));

    const dorch2024 = mdTax(2024, "Dorchester", 100_000);
    const dorch2025 = mdTax(2025, "Dorchester", 100_000);
    expect(dorch2024.localTaxCents).toBe(Math.round(dorch2024.taxableIncomeCents * 0.032));
    expect(dorch2025.localTaxCents).toBe(Math.round(dorch2025.taxableIncomeCents * 0.033));

    const kent2025 = mdTax(2025, "Kent", 100_000);
    const kent2026 = mdTax(2026, "Kent", 100_000);
    expect(kent2025.localTaxCents).toBe(Math.round(kent2025.taxableIncomeCents * 0.032));
    expect(kent2026.localTaxCents).toBe(Math.round(kent2026.taxableIncomeCents * 0.033));

    const overrideInput = readyBase("MD", { mdLocalTaxRateOverride: 0.0315, roundingMode: "cents" });
    const overrideRes = calculateReturn(overrideInput);
    expect(overrideRes.state.localTaxCents).toBe(Math.round(overrideRes.state.taxableIncomeCents * 0.0315));
    expect(filingReadiness(overrideInput, overrideRes).reasons.map((r) => r.code)).not.toContain("MD_LOCAL_INCOME_TAX_NOT_INCLUDED");
    const overrideReadyInput = readyBase("MD", { mdLocalTaxRateOverride: 0.0315 });
    expect(filingReadiness(overrideReadyInput, calculateReturn(overrideReadyInput)).status).toBe("ready");
  });
});

describe("Indiana county income tax properties", () => {
  it("property: every one of the 92 IN counties computes county tax on line 9 and clears IN_COUNTY_INCOME_TAX_NOT_INCLUDED", () => {
    expect(IN_COUNTIES).toHaveLength(92);
    runProperty({
      name: "IN 92-county local income tax",
      runs: 92,
      baseSeed: 0x1a01_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        county: rng.pick(IN_COUNTIES),
        wagesCents: rng.cents(dollars(30_000), dollars(400_000)),
      }),
      check: ({ taxYear, county, wagesCents }) => {
        const baseInput = readyBase("IN", {
          taxYear,
          w2s: [{ ...readyBase("IN").w2s![0]!, box1WagesCents: wagesCents, box2FedWithheldCents: Math.round(wagesCents * 0.35) }],
        });
        const withoutCounty = calculateReturn(baseInput);
        const withCountyInput: TaxReturnInputDraft = { ...baseInput, inCounty: county };
        const withCounty = calculateReturn(withCountyInput);
        expect(withCounty.invariants).toEqual([]);
        expect(withCounty.state.localTaxCents).toBeGreaterThan(0);
        expect(withCounty.state.totalTaxCents).toBe(withoutCounty.state.totalTaxCents + withCounty.state.localTaxCents!);
        expect(withCounty.state.lines.find((row) => row.line === "9")?.amountCents).toBe(withCounty.state.localTaxCents);
        expect(withCounty.state.warnings.some((w) => w.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(false);
        const readiness = filingReadiness(withCountyInput, withCounty);
        expect(readiness.reasons.some((r) => r.code === "IN_COUNTY_INCOME_TAX_NOT_INCLUDED")).toBe(false);
        expect(readiness.status).toBe("ready");
      },
    });
  });

  it("applies exact 2022-2026 Indiana county rates including Oct 1 annualized blends", () => {
    const inTax = (taxYear: TaxYear, inCounty: InCounty, wagesDollars: number) =>
      calculateReturn(
        readyBase("IN", {
          taxYear,
          inCounty,
          roundingMode: "cents",
          w2s: [{ ...readyBase("IN").w2s![0]!, box1WagesCents: dollars(wagesDollars) }],
        }),
      ).state;

    const marion2025 = inTax(2025, "Marion", 101_000);
    expect(marion2025.taxableIncomeCents).toBe(dollars(100_000));
    expect(marion2025.localTaxCents).toBe(dollars(2_020));

    const boone2022 = inTax(2022, "Boone", 101_000);
    expect(boone2022.localTaxCents).toBe(dollars(1_550));

    const boone2026 = inTax(2026, "Boone", 101_000);
    expect(boone2026.localTaxCents).toBe(dollars(1_702.5));

    const carroll2025 = inTax(2025, "Carroll", 101_000);
    const carroll2026 = inTax(2026, "Carroll", 101_000);
    expect(carroll2025.localTaxCents).toBe(dollars(2_273.3));
    expect(carroll2026.localTaxCents).toBe(dollars(2_473.3));
  });
});

describe("New York MCTMT and local residency hints", () => {
  it("property: computes 2022-2026 Zone 1 and Zone 2 MCTMT with $50k (2022-2025) and $150k (2026) thresholds", () => {
    const zone1Rates: Record<TaxYear, number> = { 2022: 0.0034, 2023: 0.0047, 2024: 0.006, 2025: 0.006, 2026: 0.006 };
    runProperty({
      name: "NY MCTMT Zone 1 and Zone 2",
      runs: 40,
      baseSeed: 0x4e59_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        zone: rng.pick(["zone1", "zone2"] as const),
        profitDollars: rng.int(10_000, 300_000),
      }),
      check: ({ taxYear, zone, profitDollars }) => {
        const input = readyBase("NY", {
          taxYear,
          roundingMode: "cents",
          w2s: [],
          scheduleCNetProfitCents: dollars(profitDollars),
          nyLocalResidency: zone === "zone1" ? { nycFullYearResident: true } : { yonkersFullYearResident: true },
        });
        const result = calculateReturn(input);
        const netSeCents = Math.round(dollars(profitDollars) * 0.9235);
        const thresholdCents = taxYear >= 2026 ? dollars(150_000) : dollars(50_000);
        const rate = zone === "zone1" ? zone1Rates[taxYear] : 0.0034;
        const expectedMctmt = netSeCents > thresholdCents ? Math.round(netSeCents * rate) : 0;
        const line54b = result.state.lines.find((row) => row.line === "54b")?.amountCents ?? 0;
        expect(line54b).toBe(expectedMctmt);
        expect(result.warnings.some((w) => String(w.code) === "NY_MCTMT_NOT_CALCULATED")).toBe(false);
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("evaluates MFJ MCTMT threshold per spouse and supports explicit mctmtZone none", () => {
    const mfjSplit = readyBase("NY", {
      taxYear: 2025,
      filingStatus: "mfj",
      w2s: [],
      fedEstimatedPaymentsCents: dollars(30_000),
      scheduleCNetProfitCents: dollars(48_000),
      spouseScheduleCNetProfitCents: dollars(48_000),
      nyLocalResidency: { nycFullYearResident: true },
    });
    const splitRes = calculateReturn(mfjSplit);
    expect(splitRes.state.lines.find((row) => row.line === "54b")).toBeUndefined();
    expect(filingReadiness(mfjSplit, splitRes).status).toBe("ready");

    const explicitNone = readyBase("NY", {
      taxYear: 2025,
      w2s: [],
      fedEstimatedPaymentsCents: dollars(70_000),
      scheduleCNetProfitCents: dollars(200_000),
      nyLocalResidency: { nycFullYearResident: true, mctmtZone: "none" },
    });
    const noneRes = calculateReturn(explicitNone);
    expect(noneRes.state.lines.find((row) => row.line === "54b")).toBeUndefined();
    expect(filingReadiness(explicitNone, noneRes).status).toBe("ready");

    const missingResidency = readyBase("NY", { w2s: [{ ...readyBase("NY").w2s![0]!, box19NycWithheldCents: dollars(2_000) }] });
    const missingRes = calculateReturn(missingResidency);
    const reason = filingReadiness(missingResidency, missingRes).reasons.find((r) => r.code === "NY_LOCAL_WITHHOLDING_UNSUPPORTED");
    expect(reason?.message).toContain("nyLocalResidency");
    expect(reason?.message).toContain("nycFullYearResident");
  });

  it("property: Form IT-203 allocates part-year MCTMT earnings before cliff across 2022-2026 and separates 54a/54b from 360.1-total", () => {
    const zone1Rates: Record<TaxYear, number> = { 2022: 0.0034, 2023: 0.0047, 2024: 0.006, 2025: 0.006, 2026: 0.006 };
    runProperty({
      name: "NY Form IT-203 part-year MCTMT allocation",
      runs: 40,
      baseSeed: 0x4e59_0203,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        zone: rng.pick(["zone1", "zone2"] as const),
        profitDollars: rng.int(40_000, 360_000),
        ratioBps: rng.pick([2_000, 3_500, 5_000, 7_500, 12_000] as const),
      }),
      check: ({ taxYear, zone, profitDollars, ratioBps }) => {
        const input = readyBase("NY", {
          taxYear,
          roundingMode: "cents",
          w2s: [],
          scheduleCNetProfitCents: dollars(profitDollars),
          partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: ratioBps / 10_000 }],
          nyLocalResidency:
            zone === "zone1"
              ? { nycPartYearResident: true, nycMonthsResident: 6 }
              : { yonkersPartYearResident: true, yonkersMonthsResident: 6 },
        });
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const ny = result.stateReturns?.find((row) => row.code === "NY");
        expect(ny?.formName).toBe("Form IT-203");
        const fedNetSe = Math.round(dollars(profitDollars) * 0.9235);
        const cappedBps = Math.min(10_000, ratioBps);
        const allocatedNetSe = cappedBps === 10_000 ? fedNetSe : Math.round((fedNetSe * cappedBps) / 10_000);
        const thresholdCents = taxYear >= 2026 ? dollars(150_000) : dollars(50_000);
        const rate = zone === "zone1" ? zone1Rates[taxYear] : 0.0034;
        const expectedMctmt = allocatedNetSe > thresholdCents ? Math.round(allocatedNetSe * rate) : 0;
        const line54a = ny?.lines.find((row) => row.line === "54a")?.amountCents ?? 0;
        const line54b = ny?.lines.find((row) => row.line === "54b")?.amountCents ?? 0;
        const line3601 = ny?.lines.find((row) => row.line === "360.1-total")?.amountCents ?? 0;
        const lineNyc = ny?.lines.find((row) => row.line === "360.1-nyc")?.amountCents ?? 0;
        const lineYonkers = ny?.lines.find((row) => row.line === "360.1-yonkers")?.amountCents ?? 0;
        expect(line54b).toBe(expectedMctmt);
        expect(line54a).toBe(expectedMctmt > 0 ? allocatedNetSe : 0);
        expect(line3601).toBe(lineNyc + lineYonkers);
        expect(ny?.localTaxCents).toBe(line3601 + line54b);
      },
    });
  });
});

describe("Form 1116 QDCG auto-clear and Schedule D confirmation", () => {
  it("auto-clears FTC_FORM_1116_QDCG_ADJUSTMENT when the $20k exception is guaranteed and blocks when above $20k or in 20% bracket", () => {
    const under20k = readyBase("none", {
      w2s: [{ ...readyBase("none").w2s![0]!, box1WagesCents: dollars(120_000) }],
      form1099Divs: [
        {
          id: "d1",
          payer: "Intl ETF",
          box1aOrdinaryDividendsCents: dollars(15_000),
          box1bQualifiedDividendsCents: dollars(12_000),
          box7ForeignTaxPaidCents: dollars(1_200),
          foreignPassiveIncomeCents: dollars(15_000),
        },
      ],
    });
    const under20kRes = calculateReturn(under20k);
    expect(under20kRes.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(false);
    expect(filingReadiness(under20k, under20kRes).status).toBe("ready");

    const highBracket = readyBase("none", {
      w2s: [{ ...readyBase("none").w2s![0]!, box1WagesCents: dollars(250_000), box2FedWithheldCents: dollars(75_000) }],
      form1099Divs: [
        {
          id: "d2",
          payer: "Intl ETF",
          box1aOrdinaryDividendsCents: dollars(15_000),
          box1bQualifiedDividendsCents: dollars(12_000),
          box7ForeignTaxPaidCents: dollars(1_200),
          foreignPassiveIncomeCents: dollars(15_000),
        },
      ],
    });
    const highBracketRes = calculateReturn(highBracket);
    expect(highBracketRes.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(true);
    expect(filingReadiness(highBracket, highBracketRes).status).toBe("draft");

    const highBracketSupplied: TaxReturnInputDraft = { ...highBracket, foreignQualifiedDividendsAndLtcgCents: dollars(12_000) };
    const suppliedRes = calculateReturn(highBracketSupplied);
    expect(suppliedRes.warnings.some((w) => w.code === "FTC_FORM_1116_QDCG_ADJUSTMENT")).toBe(false);
    expect(filingReadiness(highBracketSupplied, suppliedRes).status).toBe("ready");
  });

  it("clears SCHEDULE_D_RATE_GAIN_REVIEW when confirmed zero, but refuses to bypass actual 28% or 25% gain", () => {
    const base = readyBase("none", { k1LongTermCapitalGainCents: dollars(25_000), form4797Section1231GainCents: dollars(10_000) });
    const unconfirmed = calculateReturn(base);
    expect(filingReadiness(base, unconfirmed).reasons.map((r) => r.code)).toContain("SCHEDULE_D_RATE_GAIN_REVIEW");
    expect(mapScheduleDFields(base, unconfirmed).checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(false);

    const confirmedInput: TaxReturnInputDraft = { ...base, scheduleDRateGainConfirmed: true };
    const confirmed = calculateReturn(confirmedInput);
    expect(filingReadiness(confirmedInput, confirmed).reasons.map((r) => r.code)).not.toContain("SCHEDULE_D_RATE_GAIN_REVIEW");
    expect(filingReadiness(confirmedInput, confirmed).status).toBe("ready");
    expect(mapScheduleDFields(confirmedInput, confirmed).checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(true);

    const withActualRate28 = readyBase("none", {
      scheduleDRateGainConfirmed: true,
      form6252: {
        description: "Collectible",
        sellingPriceCents: dollars(100_000),
        adjustedBasisCents: dollars(40_000),
        paymentsReceivedCurrentYearCents: dollars(50_000),
        rate28GainCents: dollars(10_000),
      },
    });
    const rate28Res = calculateReturn(withActualRate28);
    expect(filingReadiness(withActualRate28, rate28Res).reasons.map((r) => r.code)).toContain("SCHEDULE_D_RATE_GAIN_REVIEW");
    expect(mapScheduleDFields(withActualRate28, rate28Res).checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(false);
  });
});

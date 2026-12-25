import { describe, expect, it } from "vitest";
import { MN_M1_FIELDS, mapMnM1Fields } from "../../src/export/states/wi-mn-field-maps.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const WA_STD_DEDUCTION_DOLLARS: Record<TaxYear, number> = { 2022: 250_000, 2023: 262_000, 2024: 270_000, 2025: 278_000, 2026: 290_000 };

const WA_MFS_STD_DEDUCTION_DOLLARS: Record<TaxYear, number> = { 2022: 125_000, 2023: 131_000, 2024: 135_000, 2025: 139_000, 2026: 145_000 };

function halfUp(cents: number, num: bigint, den: bigint): number {
  return Number((2n * BigInt(cents) * num + den) / (2n * den));
}

function w2(id: string, state: string, wagesCents: number, owner: "primary" | "spouse" = "primary") {
  return { id, owner, employer: `${state} Co`, state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 };
}

function ltLot(id: string, gainCents: number) {
  return {
    id,
    source: "1099-b" as const,
    broker: "Broker",
    description: "Long-term stock",
    term: "long" as const,
    proceedsCents: Math.max(0, gainCents),
    costBasisCents: Math.max(0, -gainCents),
  };
}

function stateLine(lines: ReadonlyArray<{ line: string; amountCents: number }>, line: string): number {
  return lines.find((row) => row.line === line)?.amountCents ?? 0;
}

describe("WA part-year and multi-state capital gains excise tax (RCW 82.87.040 / 82.87.060 / 82.87.100)", () => {
  it("computes unprorated WA excise tax on boss-mover-ca-wa with and without WA stateSourceIncomeCents", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-ca", "CA", d(120_000)), w2("w-wa", "WA", d(130_000))],
      capitalLots: [ltLot("oct-wa", d(350_000))],
    };

    const withTotalIncome: TaxReturnInputDraft = {
      ...base,
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: d(120_000) },
        { state: "WA", residency: "part_year", stateSourceIncomeCents: d(480_000), stateSourceLongTermCapitalGainCents: d(350_000) },
      ],
    };
    const resBoth = calculateReturn(withTotalIncome);
    expect(resBoth.invariants).toEqual([]);
    const waBoth = resBoth.stateReturns?.find((r) => r.code === "WA");
    const caBoth = resBoth.stateReturns?.find((r) => r.code === "CA");
    expect(waBoth?.status).toBe("calculated");
    expect(waBoth?.formName).toBe("Washington Capital Gains Excise Tax Return");
    expect(waBoth?.taxableIncomeCents).toBe(d(72_000));
    expect(waBoth?.apportionedTaxBeforeCreditsCents).toBe(d(5_040));
    expect(waBoth?.totalTaxCents).toBe(d(5_040));
    expect(waBoth?.ostcEligibleTaxCents).toBe(0);
    expect(waBoth?.otherStateTaxCreditCents).toBe(0);
    expect(stateLine(waBoth?.lines ?? [], "wa-deduction")).toBe(d(278_000));
    expect(caBoth?.otherStateTaxCreditCents).toBe(0);
    expect(resBoth.warnings.map((w) => w.code)).not.toContain("STATE_APPORTIONMENT_INCOMPLETE");
    expect(resBoth.warnings.map((w) => w.code)).not.toContain("STATE_APPORTIONMENT_RATIO_TOTAL");
    expect(filingReadiness(withTotalIncome, resBoth).reasons.map((r) => r.code)).not.toContain("MULTI_STATE_APPORTIONMENT_UNSUPPORTED");

    const ltcgOnly: TaxReturnInputDraft = {
      ...base,
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: d(120_000) },
        { state: "WA", residency: "part_year", stateSourceLongTermCapitalGainCents: d(350_000) },
      ],
    };
    const resLtcgOnly = calculateReturn(ltcgOnly);
    expect(resLtcgOnly.invariants).toEqual([]);
    const waLtcgOnly = resLtcgOnly.stateReturns?.find((r) => r.code === "WA");
    const caLtcgOnly = resLtcgOnly.stateReturns?.find((r) => r.code === "CA");
    expect(waLtcgOnly?.status).toBe("calculated");
    expect(waLtcgOnly?.taxableIncomeCents).toBe(d(72_000));
    expect(waLtcgOnly?.totalTaxCents).toBe(d(5_040));
    expect(caLtcgOnly?.otherStateTaxCreditCents).toBe(0);
    expect(resLtcgOnly.warnings.map((w) => w.code)).not.toContain("STATE_APPORTIONMENT_INCOMPLETE");
    expect(resLtcgOnly.warnings.map((w) => w.code)).not.toContain("STATE_APPORTIONMENT_RATIO_TOTAL");
    expect(filingReadiness(ltcgOnly, resLtcgOnly).reasons.map((r) => r.code)).not.toContain("MULTI_STATE_APPORTIONMENT_UNSUPPORTED");
  });

  it("allocates only WA-domiciled LTCG, suppresses warning below threshold, and activates WA return when federal net LTCG is lowered by non-WA losses", () => {
    const mixedConfirmed = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-ca", "CA", d(100_000)), w2("w-wa", "WA", d(100_000))],
      capitalLots: [ltLot("ca-lot", d(150_000)), ltLot("wa-lot", d(350_000))],
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: d(250_000) },
        { state: "WA", residency: "part_year", stateSourceIncomeCents: d(450_000), stateSourceLongTermCapitalGainCents: d(350_000) },
      ],
    });
    expect(mixedConfirmed.invariants).toEqual([]);
    const waMixed = mixedConfirmed.stateReturns?.find((r) => r.code === "WA");
    expect(waMixed?.taxableIncomeCents).toBe(d(72_000));
    expect(waMixed?.totalTaxCents).toBe(d(5_040));

    const belowThresholdUnconfirmed = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      w2s: [w2("w-ca", "CA", d(100_000)), w2("w-wa", "WA", d(100_000))],
      capitalLots: [ltLot("ca-lot", d(400_000)), ltLot("wa-lot", d(100_000))],
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: d(500_000) },
        { state: "WA", residency: "part_year", stateSourceLongTermCapitalGainCents: d(100_000) },
      ],
    });
    expect(belowThresholdUnconfirmed.invariants).toEqual([]);
    const waBelow = belowThresholdUnconfirmed.stateReturns?.find((r) => r.code === "WA");
    expect(waBelow?.totalTaxCents).toBe(0);
    expect(waBelow?.warnings.map((w) => w.code)).not.toContain("WA_CAPITAL_GAINS_EXCISE_TAX");

    const federalLossOffsetsWaGain = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "WA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      stateEstimatedPaymentsCents: { WA: d(6_000) },
      w2s: [w2("w-ca", "CA", d(100_000)), w2("w-wa", "WA", d(100_000))],
      capitalLots: [ltLot("ca-loss", -d(200_000)), ltLot("wa-gain", d(350_000))],
      partYearStates: [
        { state: "CA", residency: "part_year", stateSourceIncomeCents: d(100_000) },
        { state: "WA", residency: "part_year", stateSourceLongTermCapitalGainCents: d(350_000) },
      ],
    });
    expect(federalLossOffsetsWaGain.invariants).toEqual([]);
    const waOffset = federalLossOffsetsWaGain.stateReturns?.find((r) => r.code === "WA");
    expect(waOffset?.status).toBe("calculated");
    expect(waOffset?.formName).toBe("Washington Capital Gains Excise Tax Return");
    expect(waOffset?.taxableIncomeCents).toBe(d(72_000));
    expect(waOffset?.totalTaxCents).toBe(d(5_040));
    expect(waOffset?.estimatedPaymentsCents).toBe(d(6_000));
    expect(waOffset?.refundCents).toBe(d(960));
    expect(waOffset?.warnings.map((w) => w.code)).not.toContain("STATE_ESTIMATED_PAYMENTS_NOT_APPLIED");
  });

  it("never grants another state an Other State Tax Credit for WA's capital gains excise tax (Quinn v. State)", () => {
    const caResWaNr = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "cents",
      waCapitalGainsConfirmed: true,
      w2s: [w2("w-ca", "CA", d(200_000))],
      capitalLots: [ltLot("wa-tangible", d(400_000))],
      partYearStates: [
        {
          state: "CA",
          residency: "full_year",
          otherStateCredits: [{ otherState: "WA", doubleTaxedIncomeCents: d(400_000), actualOtherStateTaxPaidCents: d(8_540) }],
        },
        { state: "WA", residency: "nonresident", stateSourceLongTermCapitalGainCents: d(400_000) },
      ],
    });
    expect(caResWaNr.invariants).toEqual([]);
    const caReturn = caResWaNr.stateReturns?.find((r) => r.code === "CA");
    const waReturn = caResWaNr.stateReturns?.find((r) => r.code === "WA");
    expect(waReturn?.totalTaxCents).toBe(d(8_540));
    expect(caReturn?.otherStateTaxCreditCents).toBe(0);
    expect(caReturn?.otherStateTaxCredits).toEqual([]);
  });

  it("property: WA part-year excise tax is invariant to non-WA wages, uses full annual standard deduction, and never creates CA OSTC", () => {
    runProperty({
      name: "wa-partyear-unprorated-capgains-and-zero-ostc",
      runs: 60,
      baseSeed: 0x2026_9a01,
      generate: (rng) => ({
        taxYear: rng.pick<TaxYear>([2022, 2023, 2024, 2025, 2026]),
        filingStatus: rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]),
        caWagesDollars: rng.int(40_000, 300_000),
        waWagesDollars: rng.int(0, 250_000),
        caLtcgDollars: rng.int(0, 200_000),
        waLtcgDollars: rng.pick([0, 150_000, 350_000, 600_000, 1_500_000]),
        includeWaSourceIncome: rng.bool(),
      }),
      check: ({ taxYear, filingStatus, caWagesDollars, waWagesDollars, caLtcgDollars, waLtcgDollars, includeWaSourceIncome }) => {
        const waStdCents = d(filingStatus === "mfs" ? WA_MFS_STD_DEDUCTION_DOLLARS[taxYear] : WA_STD_DEDUCTION_DOLLARS[taxYear]);
        const waLtcgCents = d(waLtcgDollars);
        const expectedTaxableCents = Math.max(0, waLtcgCents - waStdCents);
        const expectedBaseTaxCents = halfUp(expectedTaxableCents, 7n, 100n);
        const expectedSurtaxCents = taxYear >= 2025 ? halfUp(Math.max(0, expectedTaxableCents - d(1_000_000)), 29n, 1_000n) : 0;
        const expectedTaxCents = expectedBaseTaxCents + expectedSurtaxCents;

        const caSourceCents = d(caWagesDollars + caLtcgDollars);
        const waSourceCents = d(waWagesDollars + waLtcgDollars);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "WA",
          roundingMode: "cents",
          waCapitalGainsConfirmed: true,
          w2s: [w2("w-ca", "CA", d(caWagesDollars)), ...(waWagesDollars > 0 ? [w2("w-wa", "WA", d(waWagesDollars))] : [])],
          capitalLots: [
            ...(caLtcgDollars > 0 ? [ltLot("ca-lot", d(caLtcgDollars))] : []),
            ...(waLtcgDollars > 0 ? [ltLot("wa-lot", waLtcgCents)] : []),
          ],
          partYearStates: [
            { state: "CA", residency: "part_year", stateSourceIncomeCents: caSourceCents },
            {
              state: "WA",
              residency: "part_year",
              ...(includeWaSourceIncome ? { stateSourceIncomeCents: waSourceCents } : {}),
              stateSourceLongTermCapitalGainCents: waLtcgCents,
            },
          ],
        };
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const waRet = res.stateReturns?.find((r) => r.code === "WA");
        const caRet = res.stateReturns?.find((r) => r.code === "CA");
        expect(waRet?.taxableIncomeCents).toBe(expectedTaxableCents);
        expect(waRet?.totalTaxCents).toBe(expectedTaxCents);
        expect(waRet?.otherStateTaxCreditCents).toBe(0);
        expect(caRet?.otherStateTaxCreditCents).toBe(0);
        expect(res.warnings.map((w) => w.code)).not.toContain("STATE_APPORTIONMENT_INCOMPLETE");
      },
    });
  });
});

describe("MN Schedule M1M charitable contribution subtraction for nonitemizers (Minn. Stat. 290.0132 subd. 7 / 290.0122 subd. 4)", () => {
  it("computes exact statutory subtraction on boss-2026-obbb (2026 1% AGI floor + $500 threshold + 50%) and 2022-2025 fixtures", () => {
    const boss2026Obbb: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MN",
      roundingMode: "cents",
      primaryAge: 67,
      spouseAge: 66,
      w2s: [w2("w1", "MN", d(136_000))],
      scheduleA: {
        stateAndLocalTaxesCents: d(15_000),
        realEstateTaxesCents: d(8_000),
        mortgageInterestCents: d(14_000),
        charitableCashCents: d(5_000),
      },
    };
    const res2026 = calculateReturn(boss2026Obbb);
    expect(res2026.invariants).toEqual([]);
    expect(res2026.federal.deductionUsed).toBe("itemized");
    expect(stateLine(res2026.state.lines, "4")).toBe(d(33_800));
    expect(res2026.state.lines.find((l) => l.line === "4")?.label).toContain("standard deduction");
    expect(stateLine(res2026.state.lines, "3b")).toBe(d(1_570));
    expect(res2026.state.taxableIncomeCents).toBe(d(136_000) - d(33_800) - d(1_570));

    const exported2026 = mapMnM1Fields(boss2026Obbb, res2026.state, res2026);
    expect(exported2026.text[MN_M1_FIELDS.subtractions]).toBe("1570");
    expect(exported2026.text[MN_M1_FIELDS.totalSubtractions]).toBe("35370");

    const mn2025 = calculateReturn({ ...boss2026Obbb, taxYear: 2025 });
    expect(mn2025.invariants).toEqual([]);
    expect(stateLine(mn2025.state.lines, "4")).toBe(d(33_000));
    expect(stateLine(mn2025.state.lines, "3b")).toBe(d(2_250));
    expect(mn2025.state.taxableIncomeCents).toBe(d(136_000) - d(33_000) - d(2_250));

    const mn2024DorExample = calculateReturn({
      taxYear: 2024,
      filingStatus: "single",
      state: "MN",
      roundingMode: "cents",
      w2s: [w2("w1", "MN", d(80_000))],
      scheduleA: { charitableCashCents: d(1_300) },
    });
    expect(mn2024DorExample.invariants).toEqual([]);
    expect(stateLine(mn2024DorExample.state.lines, "3b")).toBe(d(400));

    const at500 = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      roundingMode: "cents",
      w2s: [w2("w1", "MN", d(80_000))],
      scheduleA: { charitableCashCents: d(500) },
    });
    expect(stateLine(at500.state.lines, "3b")).toBe(0);
  });

  it("avoids double-counting when MN itemizes on M1SA, optimizes near the break-even, handles OBBBA nonItemizerCharitableCashCents, and excludes QCDs", () => {
    const mnItemizing = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      roundingMode: "cents",
      w2s: [w2("w1", "MN", d(120_000))],
      scheduleA: { mortgageInterestCents: d(22_000), charitableCashCents: d(6_000) },
    });
    expect(mnItemizing.invariants).toEqual([]);
    expect(mnItemizing.state.lines.find((l) => l.line === "4")?.label).toContain("itemized");
    expect(stateLine(mnItemizing.state.lines, "3b")).toBe(0);

    const mfsForcedItemize = calculateReturn({
      taxYear: 2025,
      filingStatus: "mfs",
      spouseItemizes: true,
      state: "MN",
      roundingMode: "cents",
      w2s: [w2("w1", "MN", d(80_000))],
      scheduleA: { mortgageInterestCents: d(1_000), charitableCashCents: d(4_000) },
    });
    expect(mfsForcedItemize.invariants).toEqual([]);
    expect(mfsForcedItemize.state.lines.find((l) => l.line === "4")?.label).toContain("itemized");
    expect(stateLine(mfsForcedItemize.state.lines, "3b")).toBe(0);

    const breakEven = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      roundingMode: "cents",
      w2s: [w2("w1", "MN", d(90_000))],
      scheduleA: { mortgageInterestCents: d(10_000), charitableCashCents: d(5_500) },
    });
    expect(breakEven.invariants).toEqual([]);
    expect(breakEven.state.lines.find((l) => l.line === "4")?.label).toContain("standard deduction");
    expect(stateLine(breakEven.state.lines, "4")).toBe(d(14_950));
    expect(stateLine(breakEven.state.lines, "3b")).toBe(d(2_500));

    const obbbOnly = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MN",
      roundingMode: "cents",
      w2s: [w2("w1", "MN", d(100_000))],
      obbbDeductions: { nonItemizerCharitableCashCents: d(3_500) },
    });
    expect(obbbOnly.invariants).toEqual([]);
    expect(obbbOnly.federal.agiCents).toBe(d(100_000));
    expect(stateLine(obbbOnly.state.lines, "3b")).toBe(d(1_000));

    const obbbAndScheduleA = calculateReturn({
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MN",
      roundingMode: "cents",
      w2s: [w2("w1", "MN", d(100_000))],
      scheduleA: { charitableCashCents: d(3_500) },
      obbbDeductions: { nonItemizerCharitableCashCents: d(3_500) },
    });
    expect(stateLine(obbbAndScheduleA.state.lines, "3b")).toBe(d(1_000));

    const qcdExcluded = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MN",
      roundingMode: "cents",
      primaryAge: 72,
      w2s: [w2("w1", "MN", d(80_000))],
      form1099Rs: [
        {
          id: "ira-1",
          owner: "primary",
          payer: "Custodian",
          box1GrossDistributionCents: d(10_000),
          box2aTaxableAmountCents: d(10_000),
          box7DistributionCode: "7",
          iraSepSimple: true,
        },
      ],
      qcd: { primary: { distributionCents: d(5_000), age70HalfOrOlder: true } },
      scheduleA: { charitableCashCents: d(5_000) },
    });
    expect(qcdExcluded.invariants).toEqual([]);
    expect(stateLine(qcdExcluded.state.lines, "3b")).toBe(0);
  });

  it("property: MN Schedule M1M charitable subtraction matches Minn. Stat. 290.0132 subd. 7 across 2022-2026 and never increases tax", () => {
    runProperty({
      name: "mn-m1m-charitable-subtraction-oracle-and-monotonicity",
      runs: 80,
      baseSeed: 0x2026_6170,
      generate: (rng) => ({
        taxYear: rng.pick<TaxYear>([2022, 2023, 2024, 2025, 2026]),
        filingStatus: rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]),
        wagesDollars: rng.int(40_000, 180_000),
        cashCharityDollars: rng.int(0, 12_000),
        nonCashCharityDollars: rng.int(0, 4_000),
      }),
      check: ({ taxYear, filingStatus, wagesDollars, cashCharityDollars, nonCashCharityDollars }) => {
        const agiCents = d(wagesDollars);
        const cashCents = d(cashCharityDollars);
        const nonCashCents = d(nonCashCharityDollars);
        const floorCents = taxYear >= 2026 ? halfUp(agiCents, 1n, 100n) : 0;
        const nonCashAfterFloor = Math.max(0, nonCashCents - floorCents);
        const remFloor = Math.max(0, floorCents - nonCashCents);
        const cashAfterFloor = Math.max(0, cashCents - remFloor);
        const cashDed = Math.min(cashAfterFloor, halfUp(agiCents, 3n, 5n));
        const nonCashDed = Math.min(nonCashAfterFloor, halfUp(agiCents, 3n, 10n), Math.max(0, halfUp(agiCents, 1n, 2n) - cashDed));
        const allowableCents = cashDed + nonCashDed;
        const expectedSubCents = allowableCents > d(500) ? halfUp(allowableCents - d(500), 1n, 2n) : 0;

        const baseDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "MN",
          roundingMode: "cents",
          ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
          w2s: [w2("w1", "MN", agiCents)],
        };
        const withCharity = calculateReturn({
          ...baseDraft,
          scheduleA: { charitableCashCents: cashCents, charitableNonCashCents: nonCashCents },
        });
        const withoutCharity = calculateReturn(baseDraft);
        expect(withCharity.invariants).toEqual([]);
        expect(withoutCharity.invariants).toEqual([]);
        expect(withCharity.state.totalTaxCents).toBeLessThanOrEqual(withoutCharity.state.totalTaxCents);

        const usedItemized = withCharity.state.lines.find((l) => l.line === "4")?.label.includes("itemized") ?? false;
        if (usedItemized) {
          expect(stateLine(withCharity.state.lines, "3b")).toBe(0);
        } else {
          expect(stateLine(withCharity.state.lines, "3b")).toBe(expectedSubCents);
          expect(withoutCharity.state.taxableIncomeCents - withCharity.state.taxableIncomeCents).toBe(
            Math.min(withoutCharity.state.taxableIncomeCents, expectedSubCents),
          );
        }
      },
    });
  });
});

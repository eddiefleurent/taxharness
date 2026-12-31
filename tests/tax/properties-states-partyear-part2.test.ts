import { describe, expect, it } from "vitest";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { MT_STATE_MODULE } from "../../src/tax/states/jurisdictions/mt.js";
import type { StateFederalContext } from "../../src/tax/states/types.js";
import {
  codes,
  draft,
  ltcgLot,
  RATIO_OF_TAX_STATES,
  type Residency,
  rowFor,
  withDeps,
} from "../helpers/properties-states-partyear-helpers.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("part-year review findings: out-of-state losses, SC/HI/KY/AL/WI statutory forms", () => {
  it("ratio-of-tax states cap the ratio at 100% of the all-source resident tax when out-of-state losses exceed worldwide income, with a loss-review warning", () => {
    const ar = calculateReturn({
      ...draft("AR", 2025, "single", "cents", 10_000_000),
      scheduleCNetProfitCents: -12_000_000,
      partYearStates: [{ state: "AR", residency: "nonresident", stateSourceIncomeCents: 10_000_000 }],
    });
    const arRow = ar.stateReturns![0]!;
    expect(ar.federal.agiCents).toBeLessThan(0);
    expect(arRow.code).toBe("AR");
    expect(arRow.lines.find((l) => l.line === "Ratio")!.label).toContain("1.0000");
    expect(arRow.totalTaxCents).toBe(ar.state.totalTaxCents);
    expect(codes(arRow.warnings)).toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
    expect(ar.invariants).toEqual([]);
    for (const state of RATIO_OF_TAX_STATES) {
      runProperty({
        name: `${state} out-of-state loss`,
        runs: 6,
        baseSeed: 0x5059_6000 + state.charCodeAt(0) * 131 + state.charCodeAt(1),
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          wagesCents: rng.cents(80_000, 250_000),
          lossBp: rng.int(1_000, 30_000),
          residency: rng.pick(["part_year", "nonresident"] as const),
        }),
        check: ({ taxYear, wagesCents, lossBp, residency }) => {
          const base = draft(state, taxYear, "single", "cents", wagesCents);
          const scaledLossCents = Number((BigInt(wagesCents) * BigInt(lossBp)) / 10_000n);
          const lossCents = Math.max(wagesCents + 1, scaledLossCents);
          const lossy = { ...base, scheduleCNetProfitCents: -lossCents };
          const result = calculateReturn({ ...lossy, partYearStates: [{ state, residency, stateSourceIncomeCents: wagesCents }] });
          const row = result.stateReturns![0]!;
          expect(row.code).toBe(state);
          expect(row.lines.find((l) => l.line === "Ratio")!.label, `${state} ${lossCents}`).toContain("1.0000");
          expect(row.totalTaxCents, `${state} ${lossCents}`).toBe(calculateReturn(state === "CT" ? base : lossy).state.totalTaxCents);
          expect(codes(row.warnings), `${state} ${lossCents}`).toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
          expect(result.invariants).toEqual([]);
          const noLoss = rowFor(base, { state, residency, stateSourceIncomeCents: wagesCents });
          expect(codes(noLoss.warnings)).not.toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
        },
      });
    }
  });

  it("CT-1040NR/PY taxes the greater of CT AGI or CT-source income, so out-of-state losses never erase CT-source tax", () => {
    const wages = 10_000_000;
    const lossy = { ...draft("CT", 2025, "single", "cents", wages), scheduleCNetProfitCents: -wages };
    const result = calculateReturn({
      ...lossy,
      partYearStates: [{ state: "CT", residency: "nonresident", stateSourceIncomeCents: wages }],
    });
    expect(result.federal.agiCents).toBe(0);
    expect(result.stateReturns![0]!.totalTaxCents).toBeGreaterThan(0);
    expect(result.stateReturns![0]!.totalTaxCents).toBe(calculateReturn(draft("CT", 2025, "single", "cents", wages)).state.totalTaxCents);
    runProperty({
      name: "CT greater of AGI or CT-source income",
      runs: 40,
      baseSeed: 0x5059_6050,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.cents(3_000_000, 40_000_000),
        lossBp: rng.int(1, 20_000),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, filingStatus, wagesCents, lossBp, residency }) => {
        const base = draft("CT", taxYear, filingStatus, "cents", wagesCents);
        const lossCents = Math.max(1, Number((BigInt(wagesCents) * BigInt(lossBp)) / 10_000n));
        const row = rowFor(
          { ...base, scheduleCNetProfitCents: -lossCents },
          { state: "CT", residency, stateSourceIncomeCents: wagesCents },
        );
        expect(row.totalTaxCents).toBe(calculateReturn(base).state.totalTaxCents);
        expect(codes(row.warnings)).toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
      },
    });
  });

  it("SC Schedule NR flags Treasury interest and Social Security subtractions for individual Column B sourcing", () => {
    const base = draft("SC", 2025, "single", "cents", 6_000_000);
    const entry = { state: "SC" as const, residency: "part_year" as const, stateSourceIncomeCents: 3_000_000 };
    const treasury = { ...base, form1099Ints: [{ id: "t", payer: "Broker", box1InterestCents: 0, box3UsTreasuryInterestCents: 500_000 }] };
    const ss = { ...base, ssa1099s: [{ box5NetBenefitsCents: 3_000_000, box6FederalTaxWithheldCents: 0 }] };
    for (const input of [treasury, ss]) {
      const result = calculateReturn({ ...input, partYearStates: [entry] });
      expect(codes(result.stateReturns![0]!.warnings)).toContain("SC_PART_YEAR_SUBTRACTION_SOURCING_REVIEW");
      expect(codes(result.invariants)).not.toContain("SC_PART_YEAR_SUBTRACTION_SOURCING_REVIEW");
    }
    expect(codes(rowFor(base, entry).warnings)).not.toContain("SC_PART_YEAR_SUBTRACTION_SOURCING_REVIEW");
  });

  it("SC Schedule NR prorates by state-source income over federal AGI, so dependent exemptions never move the ratio", () => {
    runProperty({
      name: "SC Schedule NR federal-AGI ratio",
      runs: 60,
      baseSeed: 0x5059_6100,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(40_000, 400_000),
        sourceBp: rng.int(1, 10_000),
        deps: rng.int(1, 4),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, wagesCents, sourceBp, deps, residency }) => {
        const base = draft("SC", taxYear, "hoh", "cents", wagesCents);
        const sourceCents = Number((BigInt(wagesCents) * BigInt(sourceBp)) / 10_000n);
        const entry = { state: "SC" as const, residency, stateSourceIncomeCents: sourceCents };
        const without = calculateReturn({ ...base, partYearStates: [entry] });
        const withDependents = calculateReturn({ ...withDeps(base, deps), partYearStates: [entry] });
        const agi = BigInt(without.federal.agiCents);
        const hundredths = Number((2n * BigInt(sourceCents) * 100n + agi) / (2n * agi));
        expect(Math.round(without.stateReturns![0]!.apportionmentRatio * 100)).toBe(Math.min(100, hundredths));
        expect(withDependents.stateReturns![0]!.apportionmentRatio).toBe(without.stateReturns![0]!.apportionmentRatio);
        expect(withDependents.stateReturns![0]!.taxableIncomeCents).toBeLessThanOrEqual(without.stateReturns![0]!.taxableIncomeCents);
      },
    });
  });

  it("HI Form N-15 never applies the 7.25% capital-gain rate to unsourced federal long-term gains and flags them for review", () => {
    runProperty({
      name: "HI N-15 LTCG sourcing",
      runs: 30,
      baseSeed: 0x5059_6200,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(60_000, 200_000),
        gainCents: rng.cents(100_000, 600_000),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, wagesCents, gainCents, residency }) => {
        const base = draft("HI", taxYear, "single", "cents", wagesCents);
        const entry = { state: "HI" as const, residency, stateSourceIncomeCents: wagesCents };
        const row = (term: "short" | "long") =>
          calculateReturn({ ...base, capitalLots: [ltcgLot(gainCents, term)], partYearStates: [entry] }).stateReturns![0]!;
        const [longTerm, shortTerm] = [row("long"), row("short")];
        expect(longTerm.taxableIncomeCents).toBe(shortTerm.taxableIncomeCents);
        expect(longTerm.totalTaxCents).toBe(shortTerm.totalTaxCents);
        expect(codes(longTerm.warnings)).toContain("HI_PART_YEAR_LTCG_SOURCE_REVIEW");
        expect(codes(shortTerm.warnings)).not.toContain("HI_PART_YEAR_LTCG_SOURCE_REVIEW");
      },
    });
  });

  it("KY Form 740-NP denies the child and dependent care credit to full-year nonresidents and prorates it for part-year residents", () => {
    const care = (expensesCents: number): TaxReturnInputDraft => ({
      ...withDeps(draft("KY", 2025, "single", "cents", 6_000_000), 2),
      filingStatus: "hoh",
      ...(expensesCents > 0 ? { dependentCareExpensesCents: expensesCents, dependentCareQualifyingPersons: 2 } : {}),
    });
    const tax = (expensesCents: number, residency: Residency) =>
      rowFor(care(expensesCents), { state: "KY", residency, apportionmentRatio: 0.5 }).totalTaxCents;
    expect(calculateReturn(care(600_000)).federal.childAndDependentCareCreditCents).toBeGreaterThan(0);
    expect(tax(600_000, "nonresident")).toBe(tax(0, "nonresident"));
    expect(tax(600_000, "part_year")).toBeLessThan(tax(0, "part_year"));
  });

  it("AL part-year Form 40 warns about the companion Form 40NR; Form 40NR does not", () => {
    const base = draft("AL", 2025, "single", "cents", 8_000_000);
    const result = (residency: Residency) =>
      calculateReturn({ ...base, partYearStates: [{ state: "AL", residency, apportionmentRatio: 0.5 }] });
    expect(codes(result("part_year").stateReturns![0]!.warnings)).toContain("AL_PART_YEAR_DUAL_RETURN_CHECK");
    expect(result("part_year").invariants).toEqual([]);
    expect(codes(result("nonresident").stateReturns![0]!.warnings)).not.toContain("AL_PART_YEAR_DUAL_RETURN_CHECK");
  });

  it("WI Form 1NPR apportions gross tax before credits and claims neither the full-year-only Wisconsin EITC nor child care credit", () => {
    runProperty({
      name: "WI Form 1NPR credit ordering",
      runs: 40,
      baseSeed: 0x5059_6300,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(15_000, 120_000),
        deps: rng.int(0, 3),
        bp: rng.int(1, 10_000),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, wagesCents, deps, bp, residency }) => {
        const base = withDeps(draft("WI", taxYear, "hoh", "cents", wagesCents), deps);
        const careBase = deps > 0 ? { ...base, dependentCareExpensesCents: 400_000, dependentCareQualifyingPersons: deps } : base;
        const row = rowFor(careBase, { state: "WI", residency, apportionmentRatio: bp / 10_000 });
        const amount = (line: string) => row.lines.find((l) => l.line === line)!.amountCents;
        expect(row.formName).toBe("Wisconsin Form 1NPR");
        expect(row.refundableCreditsCents ?? 0).toBe(0);
        expect(Math.abs(amount("Apportioned") - (amount("Gross") * bp) / 10_000)).toBeLessThanOrEqual(0.5);
        expect(amount("Credits")).toBeLessThanOrEqual(amount("Apportioned"));
        expect(row.totalTaxCents).toBe(amount("Apportioned") - amount("Credits"));
        const full = calculateReturn(careBase);
        if ((full.state.refundableCreditsCents ?? 0) > 0) expect(codes(row.warnings)).toContain("WI_EITC_FULL_YEAR_ONLY");
        const noCare = rowFor(base, { state: "WI", residency, apportionmentRatio: bp / 10_000 });
        expect(amount("Credits")).toBe(noCare.lines.find((l) => l.line === "Credits")!.amountCents);
        expect(row.totalTaxCents).toBe(noCare.totalTaxCents);
        const hasWiCdcc = taxYear >= 2024 ? deps > 0 : full.federal.childAndDependentCareCreditCents > 0;
        if (hasWiCdcc) expect(codes(row.warnings)).toContain("WI_CDCC_FULL_YEAR_ONLY");
        else expect(codes(row.warnings)).not.toContain("WI_CDCC_FULL_YEAR_ONLY");
      },
    });
  });

  it("WI Form 1NPR line 33 uses Wisconsin income when out-of-state losses push it above federal income, so WI tax survives the loss", () => {
    const wages = 10_000_000;
    const lossy = { ...draft("WI", 2025, "single", "cents", wages), scheduleCNetProfitCents: -12_000_000 };
    const result = calculateReturn({
      ...lossy,
      partYearStates: [{ state: "WI", residency: "nonresident", stateSourceIncomeCents: wages }],
    });
    const row = result.stateReturns![0]!;
    expect(result.federal.agiCents).toBe(-2_000_000);
    expect(row.lines.find((l) => l.line === "33")!.amountCents).toBe(wages);
    expect(row.totalTaxCents).toBeGreaterThan(0);
    expect(row.totalTaxCents).toBeLessThan(calculateReturn(draft("WI", 2025, "single", "cents", wages)).state.totalTaxCents);
    expect(codes(row.warnings)).toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
    expect(result.invariants).toEqual([]);
    runProperty({
      name: "WI 1NPR line 33 larger of WI or federal income",
      runs: 30,
      baseSeed: 0x5059_6400,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(20_000, 300_000),
        lossBp: rng.int(1, 20_000),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, wagesCents, lossBp, residency }) => {
        const base = draft("WI", taxYear, "single", "cents", wagesCents);
        const lossCents = Math.max(1, Number((BigInt(wagesCents) * BigInt(lossBp)) / 10_000n));
        const npr = rowFor(
          { ...base, scheduleCNetProfitCents: -lossCents },
          { state: "WI", residency, stateSourceIncomeCents: wagesCents },
        );
        expect(npr.lines.find((l) => l.line === "33")!.amountCents).toBe(wagesCents);
        const lossyResident = calculateReturn({ ...base, scheduleCNetProfitCents: -lossCents }).state;
        expect(npr.lines.find((l) => l.line === "Std")!.amountCents).toBe(lossyResident.lines.find((l) => l.line === "8")!.amountCents);
        expect(npr.totalTaxCents).toBeLessThanOrEqual(calculateReturn(base).state.totalTaxCents);
      },
    });
    const withTreasury = rowFor(
      {
        ...draft("WI", 2025, "single", "cents", 2_500_000),
        form1099Ints: [{ id: "t", payer: "US", box1InterestCents: 0, box3UsTreasuryInterestCents: 1_000_000 }],
      },
      { state: "WI", residency: "nonresident", stateSourceIncomeCents: 2_500_000 },
    );
    expect(codes(withTreasury.warnings)).toContain("WI_1NPR_SUBTRACTION_SOURCING_REVIEW");
    expect(withTreasury.lines.find((l) => l.line === "Std")!.amountCents).toBe(
      calculateReturn(draft("WI", 2025, "single", "cents", 3_500_000)).state.lines.find((l) => l.line === "8")!.amountCents,
    );
  });

  it("MT 2024+ part-year/nonresident returns with long-term gains warn that Schedule II apportions capital-gains tax separately", () => {
    runProperty({
      name: "MT Schedule II LTCG ratio review",
      runs: 30,
      baseSeed: 0x5059_6500,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(20_000, 300_000),
        gainCents: rng.cents(1, 100_000),
        bp: rng.int(1, 9_999),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, wagesCents, gainCents, bp, residency }) => {
        const base = draft("MT", taxYear, "single", "cents", wagesCents);
        const entry = { state: "MT" as const, residency, apportionmentRatio: bp / 10_000 };
        const withGain = calculateReturn({
          ...base,
          form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 0, box2aCapitalGainDistCents: gainCents }],
          partYearStates: [entry],
        });
        const gainCodes = codes(withGain.stateReturns![0]!.warnings);
        if (taxYear >= 2024) expect(gainCodes).toContain("MT_PART_YEAR_LTCG_RATIO_REVIEW");
        else expect(gainCodes).not.toContain("MT_PART_YEAR_LTCG_RATIO_REVIEW");
        expect(codes(withGain.invariants)).not.toContain("MT_PART_YEAR_LTCG_RATIO_REVIEW");
        expect(codes(rowFor(base, entry).warnings)).not.toContain("MT_PART_YEAR_LTCG_RATIO_REVIEW");
      },
    });
  });

  it("MT Schedule III breakdown advisory reaches resident, full-year, part-year, and nonresident returns once with no unrelated warnings", () => {
    const code = "MT_SCHEDULE_III_BREAKDOWN_REVIEW";
    const math = makeLineMath("cents");
    const countCode = (warnings: readonly { code: string }[] | undefined) =>
      (warnings ?? []).filter((warning) => warning.code === code).length;
    const federalFrom = (res: ReturnType<typeof calculateReturn>): StateFederalContext => ({
      agiCents: res.federal.agiCents,
      taxableIncomeCents: res.federal.taxableIncomeCents,
      totalFederalTaxCents: res.federal.totalTaxCents,
      federalIncomeTaxCents: res.federal.incomeTaxCents,
      federalIncomeTaxAfterCreditsCents: res.federal.incomeTaxCents,
      federalNetInvestmentIncomeTaxCents: 0,
      deductionCents: res.federal.deductionCents,
      qbiDeductionCents: 0,
      wagesCents: res.federal.agiCents,
      taxableInterestCents: 0,
      ordinaryDividendsCents: 0,
      investmentIncomeCents: 0,
      netShortTermGainLossCents: 0,
      netLongTermGainLossCents: 0,
      combinedCapitalGainLossCents: 0,
      childTaxCreditAndOdcCents: res.federal.childTaxCreditAndOdcCents ?? 0,
      additionalChildTaxCreditCents: res.federal.additionalChildTaxCreditCents ?? 0,
      usTreasuryInterestCents: 0,
      usTreasuryDividendCents: 0,
      eicEarnedIncomeCents: res.federal.agiCents,
      earnedIncomeCreditCents: res.federal.earnedIncomeCreditCents,
      childAndDependentCareCreditCents: res.federal.childAndDependentCareCreditCents,
      childAndDependentCareTentativeCreditCents: res.federal.childAndDependentCareCreditCents,
    });
    const scheduleA = {
      stateAndLocalTaxesCents: 0,
      mortgageInterestCents: 2_000_000,
      realEstateTaxesCents: 0,
      charitableCashCents: 500_000,
      charitableNonCashCents: 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
    };
    const cases = [
      { mode: "lump" as const, expectCount: 1 },
      { mode: "scheduleA" as const, expectCount: 0 },
      { mode: "scheduleAAndLump" as const, expectCount: 0 },
      { mode: "none" as const, expectCount: 0 },
    ];
    for (const taxYear of TAX_YEARS) {
      for (const { mode, expectCount } of cases) {
        const expected = taxYear <= 2023 ? expectCount : 0;
        const base: TaxReturnInputDraft = {
          ...draft("MT", taxYear, "single", "cents", 15_000_000),
          ...(mode === "lump" || mode === "scheduleAAndLump" ? { itemizedDeductionsCents: 3_000_000 } : {}),
          ...(mode === "scheduleA" || mode === "scheduleAAndLump" ? { scheduleA } : {}),
        };
        const resident = calculateReturn(base);
        expect(countCode(resident.state.warnings)).toBe(expected);
        expect(countCode(resident.warnings)).toBe(expected);
        expect(codes(resident.invariants)).not.toContain(code);
        const residentCodes = new Set(codes(resident.state.warnings));
        for (const residency of ["full_year", "part_year", "nonresident"] as const) {
          const entry = { state: "MT" as const, residency, ...(residency !== "full_year" ? { apportionmentRatio: 0.5 } : {}) };
          const apportioned = calculateReturn({ ...base, partYearStates: [entry] });
          const row = apportioned.stateReturns![0]!;
          expect(countCode(row.warnings)).toBe(expected);
          expect(countCode(apportioned.state.warnings)).toBe(expected);
          expect(countCode(apportioned.warnings)).toBe(expected);
          expect(codes(apportioned.invariants)).not.toContain(code);
          expect(codes(row.warnings).filter((warningCode) => warningCode !== code && !residentCodes.has(warningCode))).toEqual([]);
          if (residency !== "full_year") {
            const parsed = TaxReturnInputSchema.parse(base);
            const direct = MT_STATE_MODULE.calculate(parsed, federalFrom(resident), math).apportionment!.calculate(entry, {
              num: 1n,
              den: 2n,
            });
            expect(countCode(direct.warnings)).toBe(expected);
            expect(codes(direct.warnings ?? []).filter((warningCode) => warningCode !== code)).toEqual([]);
          }
        }
      }
    }
    runProperty({
      name: "MT Schedule III advisory ratio-of-tax propagation",
      runs: 20,
      baseSeed: 0x4d54_5333,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(50_000, 250_000, false),
        lumpCents: rng.cents(1, 50_000, false),
        bp: rng.int(1, 9_999),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        hasScheduleA: rng.bool(0.35),
      }),
      check: ({ taxYear, wagesCents, lumpCents, bp, residency, hasScheduleA }) => {
        const expected = taxYear <= 2023 && !hasScheduleA ? 1 : 0;
        const base: TaxReturnInputDraft = {
          ...draft("MT", taxYear, "single", "cents", wagesCents),
          itemizedDeductionsCents: lumpCents,
          ...(hasScheduleA ? { scheduleA } : {}),
        };
        const entry = { state: "MT" as const, residency, ...(residency !== "full_year" ? { apportionmentRatio: bp / 10_000 } : {}) };
        const res = calculateReturn({ ...base, partYearStates: [entry] });
        expect(countCode(res.stateReturns![0]!.warnings)).toBe(expected);
        expect(countCode(res.state.warnings)).toBe(expected);
        expect(countCode(res.warnings)).toBe(expected);
        expect(codes(res.invariants)).not.toContain(code);
        if (residency !== "full_year") {
          const parsed = TaxReturnInputSchema.parse(base);
          const direct = MT_STATE_MODULE.calculate(parsed, federalFrom(res), math).apportionment!.calculate(entry, {
            num: BigInt(bp),
            den: 10_000n,
          });
          expect(countCode(direct.warnings)).toBe(expected);
          expect(codes(direct.warnings ?? []).filter((warningCode) => warningCode !== code)).toEqual([]);
        }
      },
    });
  });

  it("MT gates resident-only EITC out of nonresident apportionment on single-ratio and dual-ratio paths while keeping part-year proration", () => {
    const roundHalfUp = (num: bigint, den: bigint): number => Number((2n * num + den) / (2n * den));
    const mtTwoBracketTaxOracle = (taxYear: 2025 | 2026, taxableCents: number, netLtcgCents: number): { ord: number; ltcg: number } => {
      const edge = taxYear === 2025 ? 2_110_000 : 4_750_000;
      const topRate = taxYear === 2025 ? 59_000n : 56_500n;
      const ltcgTaxable = Math.min(taxableCents, Math.max(0, netLtcgCents));
      const ordTaxable = taxableCents - ltcgTaxable;
      const lowOrd = Math.min(ordTaxable, edge);
      const highOrd = Math.max(0, ordTaxable - edge);
      const ord = roundHalfUp(BigInt(lowOrd) * 47_000n + BigInt(highOrd) * topRate, 1_000_000n);
      const lowerRoom = Math.max(0, edge - ordTaxable);
      const ltcgLow = Math.min(ltcgTaxable, lowerRoom);
      const ltcgHigh = ltcgTaxable - ltcgLow;
      const ltcg = roundHalfUp(BigInt(ltcgLow) * 30_000n, 1_000_000n) + roundHalfUp(BigInt(ltcgHigh) * 41_000n, 1_000_000n);
      return { ord, ltcg };
    };
    const mtClampedRatioOracle = (numCents: number, denCents: number): { num: bigint; den: bigint } => {
      if (denCents <= 0 || numCents <= 0) return { num: 0n, den: 1n };
      if (numCents >= denCents) return { num: 1n, den: 1n };
      return { num: BigInt(roundHalfUp(1_000_000n * BigInt(numCents), BigInt(denCents))), den: 1_000_000n };
    };
    const eicBase = {
      qualifyingChildrenCount: 3,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
    };
    for (const taxYear of [2025, 2026] as const) {
      const eitcRatePct = taxYear === 2025 ? 10n : 20n;
      runProperty({
        name: `MT ${taxYear} nonresident vs part-year EITC Path A`,
        runs: 24,
        baseSeed: 0x4d54_e100 + taxYear,
        generate: (rng) => ({ wagesCents: rng.cents(18_000, 42_000, false), bp: rng.int(1_000, 9_000) }),
        check: ({ wagesCents, bp }) => {
          const base: TaxReturnInputDraft = { ...draft("MT", taxYear, "single", "cents", wagesCents), earnedIncomeCredit: eicBase };
          const fullYear = calculateReturn(base);
          expect(fullYear.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
          const expectedFullEitc = roundHalfUp(BigInt(fullYear.federal.earnedIncomeCreditCents) * eitcRatePct, 100n);
          const { ord } = mtTwoBracketTaxOracle(taxYear, fullYear.state.taxableIncomeCents, 0);
          expect(fullYear.state.totalTaxCents).toBe(Math.max(0, ord - expectedFullEitc));
          expect(fullYear.state.refundableCreditsCents ?? 0).toBe(Math.max(0, expectedFullEitc - ord));

          const nrRow = rowFor(base, { state: "MT", residency: "nonresident", apportionmentRatio: bp / 10_000 });
          const expectedNrTax = roundHalfUp(BigInt(ord) * BigInt(bp), 10_000n);
          expect(nrRow.totalTaxCents).toBe(expectedNrTax);
          expect(nrRow.refundableCreditsCents ?? 0).toBe(0);
          expect(codes(nrRow.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");

          const pyRow = rowFor(base, { state: "MT", residency: "part_year", apportionmentRatio: bp / 10_000 });
          expect(pyRow.totalTaxCents).toBe(roundHalfUp(BigInt(fullYear.state.totalTaxCents) * BigInt(bp), 10_000n));
          expect(pyRow.refundableCreditsCents ?? 0).toBe(
            roundHalfUp(BigInt(fullYear.state.refundableCreditsCents ?? 0) * BigInt(bp), 10_000n),
          );
          if ((fullYear.state.refundableCreditsCents ?? 0) > 0) {
            expect(codes(pyRow.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
          }
        },
      });

      runProperty({
        name: `MT ${taxYear} nonresident vs part-year EITC Path B`,
        runs: 24,
        baseSeed: 0x4d54_e200 + taxYear,
        generate: (rng) => ({
          wagesCents: rng.cents(18_000, 38_000, false),
          gainCents: rng.cents(1_000, 6_000, false),
          mtOrdBp: rng.int(1_000, 9_000),
          mtGainBp: rng.int(1_000, 9_000),
        }),
        check: ({ wagesCents, gainCents, mtOrdBp, mtGainBp }) => {
          const base: TaxReturnInputDraft = {
            ...draft("MT", taxYear, "single", "cents", wagesCents),
            capitalLots: [ltcgLot(gainCents, "long")],
            earnedIncomeCredit: eicBase,
          };
          const fullYear = calculateReturn(base);
          expect(fullYear.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
          const mtOrdCents = roundHalfUp(BigInt(wagesCents) * BigInt(mtOrdBp), 10_000n);
          const mtGainCents = roundHalfUp(BigInt(gainCents) * BigInt(mtGainBp), 10_000n);
          const mtTotalCents = mtOrdCents + mtGainCents;
          const { ord, ltcg } = mtTwoBracketTaxOracle(taxYear, fullYear.state.taxableIncomeCents, gainCents);
          const ordRatio = mtClampedRatioOracle(mtOrdCents, wagesCents);
          const ltcgRatio = mtClampedRatioOracle(mtGainCents, gainCents);
          const grossDualTax =
            roundHalfUp(BigInt(ord) * ordRatio.num, ordRatio.den) + roundHalfUp(BigInt(ltcg) * ltcgRatio.num, ltcgRatio.den);

          const nrRow = rowFor(base, {
            state: "MT",
            residency: "nonresident",
            stateSourceIncomeCents: mtTotalCents,
            stateSourceLongTermCapitalGainCents: mtGainCents,
          });
          expect(nrRow.totalTaxCents).toBe(grossDualTax);
          expect(nrRow.refundableCreditsCents ?? 0).toBe(0);
          expect(codes(nrRow.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");

          const pyRow = rowFor(base, {
            state: "MT",
            residency: "part_year",
            stateSourceIncomeCents: mtTotalCents,
            stateSourceLongTermCapitalGainCents: mtGainCents,
          });
          const expectedFullEitc = roundHalfUp(BigInt(fullYear.federal.earnedIncomeCreditCents) * eitcRatePct, 100n);
          const proratedEitc = roundHalfUp(BigInt(expectedFullEitc) * BigInt(mtTotalCents), BigInt(wagesCents + gainCents));
          expect(pyRow.totalTaxCents).toBe(Math.max(0, grossDualTax - proratedEitc));
          expect(pyRow.refundableCreditsCents ?? 0).toBe(Math.max(0, proratedEitc - grossDualTax));
          expect(codes(pyRow.warnings)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
        },
      });
    }

    const lossBase: TaxReturnInputDraft = {
      ...draft("MT", 2026, "single", "cents", 3_000_000),
      scheduleCNetProfitCents: -1_000_000,
      earnedIncomeCredit: eicBase,
    };
    const nrLossPathA = rowFor(lossBase, { state: "MT", residency: "nonresident", stateSourceIncomeCents: 3_000_000 });
    expect(codes(nrLossPathA.warnings)).toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
    expect(codes(nrLossPathA.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(nrLossPathA.refundableCreditsCents ?? 0).toBe(0);
    const nrLossPathB = rowFor(lossBase, {
      state: "MT",
      residency: "nonresident",
      stateSourceIncomeCents: 3_000_000,
      stateSourceLongTermCapitalGainCents: 0,
    });
    expect(codes(nrLossPathB.warnings)).toContain("STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW");
    expect(codes(nrLossPathB.warnings)).not.toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(nrLossPathB.refundableCreditsCents ?? 0).toBe(0);
  });
});

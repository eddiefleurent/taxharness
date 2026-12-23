import { describe, expect, it } from "vitest";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { FILING_STATUSES, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES, type FilingStateCode, NC_PARAMS } from "../../src/tax/states/index.js";
import { draft, entryFor, type Residency, rowFor, scaled } from "../helpers/properties-states-partyear-helpers.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("part-year and nonresident apportionment across all income-tax states", () => {
  it("covers exactly the 42 calculated income-tax states with a statutory or ratio-of-tax method", () => {
    expect(CALCULATED_STATES).toHaveLength(42);
    const base = draft("KS", 2025, "single", "cents", 6_000_000);
    for (const state of CALCULATED_STATES) {
      const row = rowFor(
        { ...base, state, w2s: [{ ...base.w2s![0]!, state }] },
        { state, residency: "part_year", apportionmentRatio: 0.5 },
      );
      expect(row.formName, state).not.toBeNull();
      expect(row.formName!.length, state).toBeGreaterThan(0);
      expect(row.residency).toBe("part_year");
    }
  });
  it("ratio 1 matches the full-year resident tax and ratio 0 yields $0 for every state", () => {
    for (const state of CALCULATED_STATES) {
      runProperty({
        name: `${state} part-year endpoints`,
        runs: 12,
        baseSeed: 0x5059_0000 + state.charCodeAt(0) * 131 + state.charCodeAt(1),
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          mode: rng.pick(ROUNDING_MODES),
          wagesCents: rng.cents(30_000, 400_000),
          residency: rng.pick(["part_year", "nonresident"] as const),
        }),
        check: ({ taxYear, filingStatus, mode, wagesCents, residency }) => {
          const base = draft(state, taxYear, filingStatus, mode, wagesCents);
          const resident = calculateReturn(base).state;
          const zero = rowFor(base, entryFor(state, residency, 0, taxYear));
          expect(zero.totalTaxCents).toBe(0);
          const full = rowFor(base, entryFor(state, "part_year", 1, taxYear));
          expect(full.apportionmentRatio).toBe(1);
          expect(full.taxableIncomeCents).toBe(resident.taxableIncomeCents);
          const caRateRoundingCents =
            state === "CA" ? Math.ceil(resident.taxableIncomeCents / 20_000) + (mode === "wholeDollar" ? 100 : 1) : 0;
          const coRefundableAppliedCents = state === "CO" ? (resident.lines.find((row) => row.line === "32b")?.amountCents ?? 0) : 0;
          const ndRelief = state === "ND" && taxYear === 2022 ? resident.lines.find((line) => line.line === "20")?.amountCents : 0;
          expect(Math.abs(sumSafeCents([full.totalTaxCents, -resident.totalTaxCents, -(ndRelief ?? 0)]))).toBeLessThanOrEqual(
            caRateRoundingCents + coRefundableAppliedCents,
          );
        },
      });
    }
  });

  it("part-year tax is monotone in the residency ratio: 0 <= tax(0.25) <= tax(0.5) <= tax(1)", () => {
    for (const state of CALCULATED_STATES) {
      runProperty({
        name: `${state} part-year monotonicity`,
        runs: 12,
        baseSeed: 0x5059_1000 + state.charCodeAt(0) * 131 + state.charCodeAt(1),
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents: rng.cents(30_000, 600_000),
          residency: rng.pick(["part_year", "nonresident"] as const),
        }),
        check: ({ taxYear, filingStatus, wagesCents, residency }) => {
          const base = draft(state, taxYear, filingStatus, "cents", wagesCents);
          const taxes = [0.25, 0.5, 1].map((ratio) => rowFor(base, entryFor(state, residency, ratio, taxYear)).totalTaxCents);
          expect(taxes[0]!).toBeGreaterThanOrEqual(0);
          expect(taxes[1]!).toBeGreaterThanOrEqual(taxes[0]!);
          expect(taxes[2]!).toBeGreaterThanOrEqual(taxes[1]!);
        },
      });
    }
  });

  it("KY Form 740-NP subtracts the full standard deduction from Kentucky-source income (2025: $50k KY of $100k → $1,869.20)", () => {
    const base = draft("KY", 2025, "single", "cents", 10_000_000);
    for (const residency of ["part_year", "nonresident"] as const) {
      const row = rowFor(base, { state: "KY", residency, stateSourceIncomeCents: 5_000_000 });
      expect(row.formName).toBe("Form 740-NP");
      expect(row.taxableIncomeCents).toBe(4_673_000);
      expect(row.totalTaxCents).toBe(186_920);
    }
  });

  it("KY Form 740-NP taxes $50,000 of Kentucky wages at each year's flat rate after the full standard deduction, and $0 at or below it", () => {
    const oracle: Record<TaxYear, { taxable: number; tax: number }> = {
      2022: { taxable: 4_723_000, tax: 236_150 },
      2023: { taxable: 4_702_000, tax: 211_590 },
      2024: { taxable: 4_684_000, tax: 187_360 },
      2025: { taxable: 4_673_000, tax: 186_920 },
      2026: { taxable: 4_664_000, tax: 163_240 },
    };
    runProperty({
      name: "KY 740-NP full standard deduction",
      runs: 40,
      baseSeed: 0x5059_2100,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        wagesCents: rng.cents(60_000, 500_000),
        smallSourceCents: rng.cents(0, 2_700),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, wagesCents, smallSourceCents, residency }) => {
        const base = draft("KY", taxYear, "single", "cents", wagesCents);
        const row = rowFor(base, { state: "KY", residency, stateSourceIncomeCents: 5_000_000 });
        expect(row.taxableIncomeCents).toBe(oracle[taxYear].taxable);
        expect(row.totalTaxCents).toBe(oracle[taxYear].tax);
        const below = rowFor(base, { state: "KY", residency, stateSourceIncomeCents: smallSourceCents });
        expect(below.taxableIncomeCents).toBe(0);
        expect(below.totalTaxCents).toBe(0);
      },
    });
  });

  it("KY prorates credits on Form 740-NP and flags the approximation as a warning", () => {
    const base = { ...draft("KY", 2025, "single", "cents", 8_000_000), primaryAge: 70 };
    const full = calculateReturn(base).state;
    const row = rowFor(base, { state: "KY", residency: "part_year", apportionmentRatio: 0.5 });
    expect(row.warnings.map((w) => w.code)).toContain("STATE_PART_YEAR_CREDIT_PRORATION");
    expect(row.totalTaxCents).toBeLessThan(full.totalTaxCents);
    expect(
      calculateReturn({ ...base, partYearStates: [{ state: "KY", residency: "part_year", apportionmentRatio: 0.5 }] }).invariants,
    ).toEqual([]);
  });

  it("AL Form 40 (Part-Year) prorates itemized deductions and the federal tax deduction but keeps the full exemption; Form 40NR prorates all three deductions", () => {
    const base = draft("AL", 2025, "single", "cents", 10_000_000);
    const resident = calculateReturn(base).state;
    const line = (n: string) => resident.lines.find((l) => l.line === n)!.amountCents;
    const [standard, exemption, federalTax] = [line("3"), line("4"), line("5")];
    expect(exemption).toBe(150_000);
    const partYear = rowFor(base, { state: "AL", residency: "part_year", apportionmentRatio: 0.5 });
    const nonresident = rowFor(base, { state: "AL", residency: "nonresident", apportionmentRatio: 0.5 });
    expect(partYear.formName).toBe("Form 40 (Part-Year)");
    expect(nonresident.formName).toBe("Form 40NR");
    const deductionLine = (row: typeof partYear) => row.lines.find((l) => l.line === "Deductions")!.amountCents;
    expect(deductionLine(partYear)).toBe(exemption + Math.round((standard + federalTax) / 2));
    expect(deductionLine(nonresident)).toBe(Math.round((standard + exemption + federalTax) / 2));
    expect(partYear.taxableIncomeCents).toBe(5_000_000 - deductionLine(partYear));
    expect(nonresident.taxableIncomeCents).toBe(5_000_000 - deductionLine(nonresident));
    const alTax = (t: number) => 1_000 + 10_000 + Math.round((t - 300_000) / 20);
    expect(partYear.totalTaxCents).toBe(alTax(partYear.taxableIncomeCents));
    expect(nonresident.totalTaxCents).toBe(alTax(nonresident.taxableIncomeCents));
    expect(partYear.totalTaxCents).toBeLessThan(nonresident.totalTaxCents);
  });

  it("explicit state-source income is never capped at worldwide income when out-of-state losses reduce AGI", () => {
    const wages = 10_000_000;
    const withLoss = (state: FilingStateCode, lossCents: number) => ({
      ...draft(state, 2025, "single", "cents", wages),
      scheduleCNetProfitCents: -lossCents,
    });
    for (const lossCents of [6_000_000, 10_000_000, 12_000_000]) {
      const result = calculateReturn({
        ...withLoss("KY", lossCents),
        partYearStates: [{ state: "KY", residency: "nonresident", stateSourceIncomeCents: wages }],
      });
      const row = result.stateReturns![0]!;
      expect(result.warnings.map((w) => w.code)).not.toContain("STATE_APPORTIONMENT_INCOMPLETE");
      expect(row.lines.find((l) => l.line === "9")!.amountCents).toBe(wages);
      expect(row.taxableIncomeCents).toBe(wages - 327_000);
      if (lossCents < wages) expect(row.totalTaxCents).toBe(386_920);
    }
    for (const state of ["AL", "HI", "MS", "SC"] as const) {
      for (const lossCents of [6_000_000, 12_000_000]) {
        const row = calculateReturn({
          ...withLoss(state, lossCents),
          partYearStates: [{ state, residency: "nonresident", stateSourceIncomeCents: wages }],
        }).stateReturns![0]!;
        expect(row.lines[0]!.amountCents, `${state} ${lossCents}`).toBe(wages);
        expect(row.totalTaxCents, `${state} ${lossCents}`).toBeGreaterThan(0);
      }
    }
  });

  it("no state return is dropped when state-source income is positive and worldwide income is zero or negative", () => {
    for (const state of CALCULATED_STATES) {
      runProperty({
        name: `${state} non-positive worldwide income`,
        runs: 4,
        baseSeed: 0x5059_3100 + state.charCodeAt(0) * 131 + state.charCodeAt(1),
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          wagesCents: rng.cents(20_000, 200_000),
          extraLossCents: rng.cents(0, 50_000),
          residency: rng.pick(["part_year", "nonresident"] as const),
        }),
        check: ({ taxYear, wagesCents, extraLossCents, residency }) => {
          const base = draft(state, taxYear, "single", "cents", wagesCents);
          const withheld = { ...base.w2s![0]!, box17StateWithheldCents: 50_000 };
          const result = calculateReturn({
            ...base,
            w2s: [withheld],
            scheduleCNetProfitCents: -(wagesCents + extraLossCents),
            partYearStates: [{ state, residency, stateSourceIncomeCents: wagesCents }],
          });
          expect(result.warnings.map((w) => w.code)).not.toContain("STATE_APPORTIONMENT_INCOMPLETE");
          const row = result.stateReturns![0]!;
          expect(row.code).toBe(state);
          expect(row.totalTaxCents).toBeGreaterThanOrEqual(0);
          expect(row.refundCents - row.amountOwedCents).toBe(
            row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) - row.totalTaxCents,
          );
        },
      });
    }
  });

  it("MS part-year residents who itemize get a Form 80-205 residency-period itemized warning (never an invariant)", () => {
    const base = { ...draft("MS", 2025, "single", "cents", 10_000_000), scheduleA: { mortgageInterestCents: 2_000_000 } };
    const entry = (residency: Residency) => ({ ...base, partYearStates: [{ state: "MS" as const, residency, apportionmentRatio: 0.5 }] });
    const partYear = calculateReturn(entry("part_year"));
    expect(partYear.stateReturns![0]!.warnings.map((w) => w.code)).toContain("MS_PART_YEAR_ITEMIZED_ESTIMATE");
    expect(partYear.invariants).toEqual([]);
    expect(calculateReturn(entry("nonresident")).warnings.map((w) => w.code)).not.toContain("MS_PART_YEAR_ITEMIZED_ESTIMATE");
    const standard = calculateReturn({ ...entry("part_year"), scheduleA: undefined });
    expect(standard.warnings.map((w) => w.code)).not.toContain("MS_PART_YEAR_ITEMIZED_ESTIMATE");
  });

  it("statutory-method states are monotone in state-source income and never tax a zero-source filer", () => {
    for (const state of ["AL", "DC", "HI", "KY", "MS", "SC"] as const) {
      runProperty({
        name: `${state} source-income monotonicity`,
        runs: 12,
        baseSeed: 0x5059_3200 + state.charCodeAt(0) * 131 + state.charCodeAt(1),
        generate: (rng) => ({
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          wagesCents: rng.cents(60_000, 500_000),
          lowBp: rng.int(0, 5_000),
          highBp: rng.int(5_000, 10_000),
        }),
        check: ({ taxYear, filingStatus, wagesCents, lowBp, highBp }) => {
          const base = draft(state, taxYear, filingStatus, "cents", wagesCents);
          const days = taxYear % 4 === 0 ? 366 : 365;
          const taxAt = (bp: number) =>
            rowFor(base, {
              state,
              residency: "part_year",
              residentDays: Math.round(days / 2),
              stateSourceIncomeCents: Number((BigInt(wagesCents) * BigInt(bp)) / 10_000n),
            }).totalTaxCents;
          expect(taxAt(0)).toBe(0);
          expect(taxAt(highBp)).toBeGreaterThanOrEqual(taxAt(lowBp));
        },
      });
    }
  });

  it("DC never taxes nonresidents and prorates part-year deductions by resident days", () => {
    runProperty({
      name: "DC D-40 part-year and D-40B nonresident",
      runs: 30,
      baseSeed: 0x5059_4000,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wagesCents: rng.cents(60_000, 400_000),
        sourceBp: rng.int(1, 10_000),
        days: rng.int(1, 364),
      }),
      check: ({ taxYear, filingStatus, wagesCents, sourceBp, days }) => {
        const plain = draft("DC", taxYear, filingStatus, "cents", wagesCents);
        const base = { ...plain, w2s: [{ ...plain.w2s![0]!, box17StateWithheldCents: 40_000 }] };
        const resident = calculateReturn(base).state;
        const sourceCents = Number((BigInt(wagesCents) * BigInt(sourceBp)) / 10_000n);
        const nonresident = rowFor(base, { state: "DC", residency: "nonresident", stateSourceIncomeCents: sourceCents });
        expect(nonresident.totalTaxCents).toBe(0);
        expect(nonresident.refundCents).toBe(nonresident.withholdingCents);
        expect(nonresident.warnings.map((w) => w.code)).toContain("DC_NONRESIDENT_NOT_TAXABLE");
        const allDays = taxYear % 4 === 0 ? 366 : 365;
        const fullYear = rowFor(base, { state: "DC", residency: "part_year", stateSourceIncomeCents: wagesCents, residentDays: allDays });
        expect(fullYear.totalTaxCents).toBe(resident.totalTaxCents);
        const shortStay = rowFor(base, { state: "DC", residency: "part_year", stateSourceIncomeCents: sourceCents, residentDays: days });
        const longStay = rowFor(base, {
          state: "DC",
          residency: "part_year",
          stateSourceIncomeCents: sourceCents,
          residentDays: Math.min(allDays, days + 60),
        });
        expect(longStay.totalTaxCents).toBeLessThanOrEqual(shortStay.totalTaxCents);
        expect(longStay.taxableIncomeCents).toBeLessThanOrEqual(sourceCents);
      },
    });
  });

  it("NC Schedule PN rounds the ratio to four decimals and taxes prorated taxable income at the flat rate (2022–2026)", () => {
    runProperty({
      name: "NC D-400 Schedule PN parity",
      runs: 80,
      baseSeed: 0x5059_5000,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        mode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.cents(30_000, 500_000),
        sourceBp: rng.int(0, 10_000),
        residency: rng.pick(["part_year", "nonresident"] as const),
      }),
      check: ({ taxYear, filingStatus, mode, wagesCents, sourceBp, residency }) => {
        const base = draft("NC", taxYear, filingStatus, mode, wagesCents);
        const result = calculateReturn(base);
        const resident = result.state;
        const sourceCents = Number((BigInt(wagesCents) * BigInt(sourceBp)) / 10_000n);
        const row = rowFor(base, { state: "NC", residency, stateSourceIncomeCents: sourceCents });
        const agi = BigInt(result.federal.agiCents);
        const ratio4 = agi > 0n ? Number((2n * BigInt(sourceCents) * 10_000n + agi) / (2n * agi)) : 0;
        expect(Math.round(row.apportionmentRatio * 10_000)).toBe(Math.min(10_000, ratio4));
        const unit = mode === "wholeDollar" ? 100 : 1;
        expect(Math.abs(row.taxableIncomeCents - scaled(resident.taxableIncomeCents, Math.min(10_000, ratio4), 0n))).toBeLessThanOrEqual(
          unit,
        );
        const rate = NC_PARAMS[taxYear].flatRate;
        expect(Math.abs(row.totalTaxCents - row.taxableIncomeCents * rate)).toBeLessThanOrEqual(unit);
        expect(row.totalTaxCents).toBeLessThanOrEqual(resident.totalTaxCents + unit);
        if (sourceCents === wagesCents) expect(row.totalTaxCents).toBe(resident.totalTaxCents);
      },
    });
  });

  it("NC 2019–2021 cannot be computed: the engine supports tax years 2022–2026 only", () => {
    for (const taxYear of [2019, 2020, 2021]) {
      expect(() =>
        calculateReturn({ ...draft("NC", 2022, "single", "cents", 5_000_000), taxYear } as unknown as TaxReturnInputDraft),
      ).toThrow(/invalid_union|invalid_value/);
    }
  });
});

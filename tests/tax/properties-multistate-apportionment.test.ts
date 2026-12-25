import { describe, expect, it } from "vitest";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { FILING_STATUSES, type StateResidency, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { CALCULATED_STATES, NC_PARAMS, NO_INCOME_TAX_STATES } from "../../src/tax/states/index.js";
import { apportioned, fence, fenceCodes, partYear, roundingModes, wage } from "../helpers/properties-multistate-apportionment-helpers.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("multi-state and part-year apportionment", () => {
  it("preserves federal amounts and reconciles ratio endpoints and intermediate tax in every state", () => {
    const statutoryNonProportional = new Set([
      "AL",
      "AZ",
      "CA",
      "CO",
      "DC",
      "DE",
      "GA",
      "HI",
      "ID",
      "IL",
      "IN",
      "KY",
      "LA",
      "MA",
      "MD",
      "MI",
      "MN",
      "MS",
      "NJ",
      "OH",
      "OR",
      "PA",
      "SC",
      "VA",
      "WI",
    ]);
    for (const state of [...CALCULATED_STATES, ...NO_INCOME_TAX_STATES].filter((code) => !statutoryNonProportional.has(code))) {
      runProperty({
        name: `${state} ratio endpoints, proportionality, and monotonicity`,
        runs: 24,
        baseSeed: 0x51_1000,
        generate: (rng) => {
          const lower = rng.int(0, 10_000);
          return {
            lower,
            upper: rng.int(lower, 10_000),
            taxYear: rng.pick(TAX_YEARS),
            filingStatus: rng.pick(FILING_STATUSES),
            roundingMode: rng.pick(roundingModes),
            wages: rng.cents(0, 1_000_000),
          };
        },
        check: ({ lower, upper, taxYear, filingStatus, roundingMode, wages }) => {
          const input = { taxYear, filingStatus, roundingMode, state, w2s: [wage("w", state, wages)] };
          const resident = calculateReturn(input);
          const calculate = (basisPoints: number) => {
            const result = calculateReturn({ ...input, partYearStates: [partYear(state, basisPoints / 10_000)] });
            expect(result.federal).toEqual(resident.federal);
            expect(result.invariants).toEqual(resident.invariants);
            expect(result.stateReturns).toEqual([result.state]);
            return result.state.totalTaxCents;
          };
          expect(resident.stateReturns).toBeUndefined();
          expect(calculate(0)).toBe(0);
          const ndRelief = state === "ND" && taxYear === 2022 ? resident.state.lines.find((line) => line.line === "20")?.amountCents : 0;
          const partYearBase = sumSafeCents([resident.state.totalTaxCents, ndRelief ?? 0]);
          expect(calculate(10_000)).toBe(partYearBase);
          const quantum = roundingMode === "wholeDollar" ? 100 : 1;
          const low = calculate(lower);
          const high = calculate(upper);
          const expected = (bp: number) =>
            state === "NC"
              ? apportioned(
                  apportioned(resident.state.taxableIncomeCents, bp, 10_000, quantum),
                  Math.round(NC_PARAMS[taxYear].flatRate * 1_000_000),
                  1_000_000,
                  quantum,
                )
              : apportioned(partYearBase, bp, 10_000, quantum);
          expect(low).toBe(expected(lower));
          expect(high).toBe(expected(upper));
          expect(low).toBeLessThanOrEqual(high);
        },
      });
    }
  }, 15_000);
  it("attributes every Box 17 amount to its own state and reconciles each balance", () => {
    runProperty({
      name: "isolated mover withholding, NC estimates and state-selection independence",
      runs: 120,
      baseSeed: 0x51_1001,
      generate: (rng) => ({
        other: rng.pick(["CA", "NY", "TX"] as const),
        split: rng.int(1, 9_999),
        amounts: [rng.cents(0, 15_000), rng.cents(0, 15_000), rng.cents(0, 15_000), rng.cents(0, 15_000)] as const,
        payment: rng.cents(0, 15_000),
        roundingMode: rng.pick(roundingModes),
      }),
      check: ({ other, split, amounts: [primary, foreign, second, excluded], payment, roundingMode }) => {
        const w2s = [
          wage("a", " nc ", 4_000_000, primary),
          wage("b", other, 6_000_000, foreign),
          wage("c", "NC", 0, second),
          { ...wage("spouse", "NC", 10_000_000, excluded), owner: "spouse" as const },
        ];
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: other,
          w2s,
          roundingMode,
          ncEstimatedPaymentsCents: payment,
          partYearStates: [partYear("NC", split / 10_000), partYear(other, (10_000 - split) / 10_000)],
        };
        const result = calculateReturn(input);
        const [nc, away] = result.stateReturns!;
        const line = (amount: number) => (roundingMode === "wholeDollar" ? Math.floor((amount + 50) / 100) * 100 : amount);
        expect(nc?.withholdingCents).toBe(line(primary + second));
        expect(away?.withholdingCents).toBe(line(foreign));
        expect(nc?.estimatedPaymentsCents).toBe(line(payment));
        expect(away?.estimatedPaymentsCents).toBe(0);
        expect(result.state).toEqual(away);
        for (const entry of result.stateReturns!) {
          expect(entry.refundCents - entry.amountOwedCents).toBe(
            entry.withholdingCents + entry.estimatedPaymentsCents - entry.totalTaxCents,
          );
          expect(Math.min(entry.refundCents, entry.amountOwedCents)).toBe(0);
        }
        expect(result.warnings.map(({ code }) => code)).not.toContain("STATE_W2_STATE_MISMATCH");
        expect(result.warnings.map(({ code }) => code)).not.toContain("STATE_APPORTIONMENT_RATIO_TOTAL");
      },
    });
  });

  it("uses the exact 0.6513 Schedule PN fraction in a CA–NC mover estimate and emits part-year transfer lines", async () => {
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      w2s: [wage("a", "NC", 6_513_000, 250_000), wage("b", "CA", 3_487_000, 500_000)],
      partYearStates: [partYear("CA", 0.3487), partYear("NC", 0.6513)],
    } satisfies TaxReturnInputDraft;
    const result = calculateReturn(input);
    expect(result.stateReturns?.map(({ code }) => code)).toEqual(["CA", "NC"]);
    expect(result.state).toMatchObject({
      code: "NC",
      apportionmentRatio: 0.6513,
      taxableIncomeCents: 5_682_593,
      totalTaxCents: 241_510,
      withholdingCents: 250_000,
      refundCents: 8_490,
    });
    expect(fenceCodes(input)).not.toContain(fence);

    const sheet = buildFilingTransferSheet(result);
    expect(sheet.some(({ form }) => form === "NC D-400")).toBe(false);
    const ncPartYear = sheet.filter(({ form }) => form === "NC D-400 (Part-Year / Schedule PN)");
    expect(ncPartYear.find((row) => row.line === "6")?.amountCents).toBe(10_000_000);
    expect(ncPartYear.find((row) => row.line === "11")?.amountCents).toBe(1_275_000);
    expect(ncPartYear.find((row) => row.line === "12b")?.amountCents).toBe(8_725_000);
    expect(ncPartYear.find((row) => row.line === "14")).toMatchObject({
      label: "Prorated NC taxable income (Schedule PN 0.6513)",
      amountCents: 5_682_593,
    });
    expect(ncPartYear.find((row) => row.line === "15")).toMatchObject({
      label: "Prorated NC income tax (4.25% × 0.6513)",
      amountCents: 241_510,
    });
    expect(ncPartYear.find((row) => row.line === "20")?.amountCents).toBe(250_000);
    expect(ncPartYear.find((row) => row.line === "28")?.amountCents).toBe(8_490);

    const caPartYear = sheet.filter(({ form }) => form === "Form 540NR");
    expect(caPartYear.find((row) => row.line === "74")?.amountCents).toBe(result.stateReturns?.[0]?.totalTaxCents);
    expect(caPartYear.find((row) => row.line === "81")?.amountCents).toBe(500_000);
    const { pdf: pdfBytes } = await generateValidatedFilingPacket(result, { input });
    expect(pdfBytes.byteLength).toBeGreaterThan(500);
  });

  it("gives a NY–TX mover two balances with no Texas income tax", () => {
    const input = {
      taxYear: 2025,
      state: "NY",
      w2s: [wage("a", "NY", 8_000_000, 400_000), wage("b", "TX", 2_000_000)],
      partYearStates: [partYear("NY", 0.8), partYear("TX", 0.2)],
    } satisfies TaxReturnInputDraft;
    const { stateReturns } = calculateReturn(input);
    expect(stateReturns?.[0]?.totalTaxCents).toBeGreaterThan(0);
    expect(stateReturns?.[1]).toMatchObject({
      code: "TX",
      status: "no_income_tax",
      totalTaxCents: 0,
      withholdingCents: 0,
      refundCents: 0,
      amountOwedCents: 0,
    });
    expect(fenceCodes(input)).not.toContain(fence);
  });

  it("derives and clamps exact source-income fractions, with explicit fractions taking precedence", () => {
    runProperty({
      name: "rational source income and explicit precedence",
      runs: 100,
      baseSeed: 0x51_1002,
      generate: (rng) => {
        const agi = rng.cents(30_000, 400_000);
        return { agi, source: rng.pick([rng.int(-agi, 2 * agi), 0, agi, 2 * agi]) };
      },
      check: ({ agi, source }) => {
        const input: TaxReturnInputDraft = { taxYear: 2025, state: "NY", w2s: [wage("a", "NY", agi)] };
        const resident = calculateReturn(input);
        const entry: StateResidency = { state: "NY", residency: "nonresident", stateSourceIncomeCents: source };
        const result = calculateReturn({ ...input, partYearStates: [entry] });
        const numerator = Math.max(0, source);
        expect(result.state.totalTaxCents).toBe(apportioned(resident.state.totalTaxCents, apportioned(10_000, numerator, agi), 10_000));
        expect(result.warnings.map(({ code }) => code)).toContain("STATE_APPORTIONMENT_RATIO_UNVERIFIED");
        const nonpositive = calculateReturn({ ...input, adjustmentsToIncomeCents: agi + 1, partYearStates: [entry] });
        expect(nonpositive.stateReturns?.[0]).toMatchObject({ apportionmentRatio: 0, totalTaxCents: 0 });
        expect(calculateReturn({ ...input, partYearStates: [{ ...entry, apportionmentRatio: 0.5 }] }).state.totalTaxCents).toBe(
          apportioned(resident.state.totalTaxCents, 1, 2),
        );
      },
    });
  });

  it("fences omitted, partial, and unusable allocations and lifts for complete inputs", () => {
    runProperty({
      name: "distinct W-2 jurisdiction coverage",
      runs: 80,
      baseSeed: 0x51_1003,
      generate: (rng) => {
        const [first, second] = rng.shuffle(CALCULATED_STATES);
        return { first: first!, second: second!, wages: rng.cents(40_000, 300_000, false) };
      },
      check: ({ first, second, wages }) => {
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          state: first,
          roundingMode: "wholeDollar",
          fedEstimatedPaymentsCents: Math.round(wages * 0.8),
          federalDependentCredits: { dependents: [] },
          w2s: [wage("a", first, wages), wage("b", second.toLowerCase(), wages), wage("c", first, 0)],
        };
        expect(fenceCodes(input)).toContain(fence);
        expect(filingReadiness(input, calculateReturn(input)).status).toBe("draft");
        expect(fenceCodes({ ...input, partYearStates: [partYear(first, 0.5)] })).toContain(fence);
        expect(fenceCodes({ ...input, partYearStates: [partYear(first, 0.5), partYear(second)] })).toContain(fence);
        const complete = {
          ...input,
          orLocalResidency: { metroShsResident: false, multnomahPfaResident: false },
          partYearStates: [first, second].map((state) => ({
            ...partYear(state),
            stateSourceIncomeCents: wages,
            residentDays: 183,
            residentMonths: 6,
          })),
        };
        expect(fenceCodes(complete)).not.toContain(fence);
        expect(filingReadiness(complete, calculateReturn(complete)).status).toBe(/MD|IN|IA/.test(`${first},${second}`) ? "draft" : "ready");
        const noAgi = { ...complete, adjustmentsToIncomeCents: wages * 2 };
        expect(fenceCodes(noAgi)).not.toContain(fence);
        expect(
          calculateReturn(noAgi)
            .stateReturns?.map(({ code }) => code)
            .sort(),
        ).toEqual([first, second].sort());
        const discrepant = { ...input, partYearStates: [partYear(first, 0.5), partYear(second, 0.8)] };
        expect(fenceCodes(discrepant)).not.toContain(fence);
        const result = calculateReturn(discrepant);
        expect(result.warnings.map(({ code }) => code)).toContain("STATE_APPORTIONMENT_RATIO_TOTAL");
        expect(filingReadiness(discrepant, result).status).toBe("draft");
        expect(filingReadiness(discrepant, result).reasons.map((r) => r.code)).toContain("STATE_APPORTIONMENT_RATIO_TOTAL");
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("uses full-year residency at 100% and rejects duplicate states and invalid ratios", () => {
    const input = { taxYear: 2025, state: "NC", w2s: [wage("a", "NC", 5_000_000)] } satisfies TaxReturnInputDraft;
    const legacy = calculateReturn(input);
    const explicit = calculateReturn({ ...input, partYearStates: [{ state: "NC", residency: "full_year" }] });
    expect(explicit.stateReturns?.[0]).toEqual({
      ...legacy.state,
      residency: "full_year",
      apportionmentRatio: 1,
      apportionedTaxBeforeCreditsCents: legacy.state.totalTaxCents,
      ostcEligibleTaxCents: legacy.state.totalTaxCents,
      otherStateTaxCreditCents: 0,
      otherStateTaxCredits: [],
    });
    for (const ratio of [-0.1, 1.1, NaN, Infinity]) {
      expect(() => calculateReturn({ ...input, partYearStates: [partYear("VA", ratio)] })).toThrow(/apportionmentRatio/);
    }
    expect(() => calculateReturn({ ...input, partYearStates: [partYear("NC", 0.5), partYear("NC", 0.5)] })).toThrow(/unique by state/);
    expect(() => calculateReturn({ ...input, partYearStates: [{ state: "NC", residency: "full_year", apportionmentRatio: 0.5 }] })).toThrow(
      /Full-year/,
    );
  });
});

import { describe, expect, it } from "vitest";
import { dePitNonFieldsForYear, mapDe20002Fields } from "../../src/export/states/pynr-de-field-map.js";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/index.js";
import { runProperty } from "../helpers/property-harness.js";

function w2(state: FilingStateCode, wagesCents: number) {
  return {
    id: `w2-${state}`,
    owner: "primary" as const,
    employer: "Acme Corp",
    state,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    box17StateWithheldCents: 0,
  };
}

function eitcCdccReturn(
  state: FilingStateCode,
  taxYear: TaxYear,
  wagesCents: number,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "hoh",
    roundingMode: "cents",
    state,
    w2s: [w2(state, wagesCents)],
    dependentCareExpensesCents: d(3_000),
    dependentCareQualifyingPersons: 1,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      dependents: [
        {
          age: 8,
          tin: "work_ssn",
          meetsCitizenshipRequirement: true,
          qualifyingChildUnder17: true,
          eicDetails: { qualifyingForEic: true },
        },
      ],
    },
    earnedIncomeCredit: {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      isQualifyingChildOfAnother: false,
    },
    ...extra,
  };
}

function rowOf(input: TaxReturnInputDraft, state: FilingStateCode) {
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  const row = result.stateReturns?.find((entry) => entry.code === state);
  if (!row) throw new Error(`Missing stateReturns row for ${state}`);
  return { result, row };
}

function roundHalfUpCents(value: number): number {
  return Math.floor(value + 0.5);
}

function ratioFromSource(sourceCents: number, worldCents: number): number {
  if (worldCents <= 0) return sourceCents > 0 ? 1 : 0;
  return Math.max(0, Math.min(1, sourceCents / worldCents));
}

function progressiveBracketTax(
  taxableCents: number,
  brackets: readonly { readonly upToCents: number | null; readonly rate: number }[],
): number {
  let prev = 0;
  let total = 0;
  for (const bracket of brackets) {
    if (taxableCents <= prev) break;
    const upper = bracket.upToCents ?? taxableCents;
    const slice = Math.max(0, Math.min(taxableCents, upper) - prev);
    total += roundHalfUpCents(slice * bracket.rate);
    prev = upper;
  }
  return total;
}

const DE_BRACKETS = [
  { upToCents: d(2_000), rate: 0 },
  { upToCents: d(5_000), rate: 0.022 },
  { upToCents: d(10_000), rate: 0.039 },
  { upToCents: d(20_000), rate: 0.048 },
  { upToCents: d(25_000), rate: 0.052 },
  { upToCents: d(60_000), rate: 0.0555 },
  { upToCents: null, rate: 0.066 },
] as const;

const LA_PRE2025_SINGLE_BRACKETS = [
  { upToCents: d(12_500), rate: 0.0185 },
  { upToCents: d(50_000), rate: 0.035 },
  { upToCents: null, rate: 0.0425 },
] as const;

describe("DE Form PIT-NON prorated resident tax (30 Del. C. 1121)", () => {
  it("prorates progressive tax on total taxable income and the personal credit", () => {
    runProperty({
      name: "DE_PRORATED_DEDUCTION_PROGRESSIVE_ORACLE",
      runs: 30,
      baseSeed: 0xde20_0021,
      generate: (rng) => ({
        residency: rng.pick(["part_year", "nonresident"] as const),
        wagesDollars: rng.int(15_000, 120_000),
        ratioPct: rng.int(10, 90),
      }),
      check: ({ residency, wagesDollars, ratioPct }) => {
        const wagesCents = d(wagesDollars);
        const ratio = ratioPct / 100;
        const { row } = rowOf(
          {
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            state: "DE",
            w2s: [w2("DE", wagesCents)],
            partYearStates: [{ state: "DE", residency, apportionmentRatio: ratio }],
          },
          "DE",
        );

        const deSourceCents = roundHalfUpCents(wagesCents * ratio);
        const proratedStdDedCents = roundHalfUpCents(d(3_250) * ratio);
        const expectedTaxableCents = Math.max(0, deSourceCents - proratedStdDedCents);
        const fullTaxCents = progressiveBracketTax(Math.max(0, wagesCents - d(3_250)), DE_BRACKETS);
        const grossTaxCents = Number((BigInt(fullTaxCents) * BigInt(ratioPct) + 50n) / 100n);
        const proratedPersonalCreditCents = roundHalfUpCents(d(110) * ratio);
        const expectedTaxCents = Math.max(0, grossTaxCents - proratedPersonalCreditCents);

        expect(row.formName).toBe("Form 200-02");
        expect(row.taxableIncomeCents).toBe(expectedTaxableCents);
        expect(row.totalTaxCents).toBe(expectedTaxCents);
      },
    });
  });

  it("equals the DE-source share of resident tax when worldwide income reaches a higher bracket", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DE",
      w2s: [w2("DE", d(100_000))],
    };
    const fullYear = calculateReturn(base).state;
    const { row } = rowOf({ ...base, partYearStates: [{ state: "DE", residency: "nonresident", apportionmentRatio: 0.2 }] }, "DE");
    const naiveRatioTaxCents = roundHalfUpCents(fullYear.totalTaxCents * 0.2);

    expect(row.totalTaxCents).toBe(naiveRatioTaxCents);
  });

  it("gates CDCC and EITC to 0 on Form 200-02 for both part-year and nonresident filers while preserving them on Form PIT-RES", () => {
    const wholeDollars = (cents: number) => String(Math.floor((cents + 50) / 100));
    runProperty({
      name: "DE_FORM_200_02_CDCC_EITC_GATE_AND_PDF_ORACLE",
      runs: 36,
      baseSeed: 0xde20_0201,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        residency: rng.pick(["full_year", "part_year", "nonresident"] as const),
        wagesDollars: rng.pick([9_500, 14_000, 22_000, 28_000, 38_000] as const),
        ratioPct: rng.pick([15, 25, 50, 75] as const),
      }),
      check: ({ taxYear, residency, wagesDollars, ratioPct }) => {
        const base = eitcCdccReturn("DE", taxYear, d(wagesDollars));
        const ratio = ratioPct / 100;
        const entry = residency === "full_year" ? undefined : { state: "DE" as const, residency, apportionmentRatio: ratio };
        const input: TaxReturnInputDraft = entry ? { ...base, partYearStates: [entry] } : base;
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const row = entry ? result.stateReturns?.find((stateRow) => stateRow.code === "DE") : result.state;
        if (!row) throw new Error("Missing DE state result");
        const fedCdccCents = result.federal.childAndDependentCareCreditCents ?? 0;
        const fedEicCents = result.federal.earnedIncomeCreditCents ?? 0;
        const fullTaxableCents = Math.max(0, d(wagesDollars) - d(3_250));
        const fullGrossTaxCents = progressiveBracketTax(fullTaxableCents, DE_BRACKETS);
        const fullPersonalCreditCents = d(110) * 2;
        const warningCodes = row.warnings.map((warning) => warning.code);

        if (residency === "full_year") {
          const afterPersonalCents = Math.max(0, fullGrossTaxCents - fullPersonalCreditCents);
          const deCdccCents = Math.min(afterPersonalCents, roundHalfUpCents(fedCdccCents * 0.5));
          const afterCdccCents = afterPersonalCents - deCdccCents;
          const deNonrefEitcCents = Math.min(afterCdccCents, roundHalfUpCents(fedEicCents * 0.2));
          const deRefEitcCents = roundHalfUpCents(fedEicCents * 0.045);
          const deEitcCents = Math.max(deNonrefEitcCents, deRefEitcCents);
          expect(row.formName).toBe("Form PIT-RES");
          expect(row.totalTaxCents).toBe(Math.max(0, afterCdccCents - deEitcCents));
          expect(row.refundableCreditsCents ?? 0).toBe(Math.max(0, deEitcCents - afterCdccCents));
          expect(warningCodes).not.toContain("DE_PART_YEAR_CREDITS_RESIDENT_ONLY");
          return;
        }

        const grossApportionedTaxCents = Number((BigInt(fullGrossTaxCents) * BigInt(ratioPct) + 50n) / 100n);
        const proratedPersonalCreditCents = roundHalfUpCents(fullPersonalCreditCents * ratio);
        const expectedNetTaxCents = Math.max(0, grossApportionedTaxCents - proratedPersonalCreditCents);
        expect(row.formName).toBe("Form 200-02");
        expect(row.totalTaxCents).toBe(expectedNetTaxCents);
        expect(row.refundableCreditsCents ?? 0).toBe(0);
        expect(row.refundCents).toBe(0);
        if (residency === "part_year" && (fedCdccCents > 0 || fedEicCents > 0)) {
          expect(warningCodes).toContain("DE_PART_YEAR_CREDITS_RESIDENT_ONLY");
        } else {
          expect(warningCodes).not.toContain("DE_PART_YEAR_CREDITS_RESIDENT_ONLY");
        }

        const fields = mapDe20002Fields(input, row, result, entry);
        const names = dePitNonFieldsForYear(taxYear);
        expect(fields.text[names.taxLiability43]).toBe(wholeDollars(grossApportionedTaxCents));
        expect(fields.text[names.otherNonrefCredits46]).toBe("0");
        expect(fields.text[names.totalNonrefCredits47]).toBe(wholeDollars(proratedPersonalCreditCents));
        expect(fields.text[names.balance48]).toBe(wholeDollars(expectedNetTaxCents));
        expect(fields.text[names.refundableCredits52]).toBe("0");
      },
    });
  });

  it("keeps Form 200-02 Line 43 equal to apportioned tax before credits when prorated personal credits exceed tax", () => {
    for (const taxYear of [2025, 2026] as const) {
      const entry = { state: "DE" as const, residency: "part_year" as const, apportionmentRatio: 0.5 };
      const input: TaxReturnInputDraft = { ...eitcCdccReturn("DE", taxYear, d(7_500)), partYearStates: [entry] };
      const { result, row } = rowOf(input, "DE");
      const expectedFullTaxCents = progressiveBracketTax(d(7_500) - d(3_250), DE_BRACKETS);
      const expectedLine43Cents = roundHalfUpCents(expectedFullTaxCents * 0.5);
      expect(expectedLine43Cents).toBeLessThan(d(110));
      expect(row.totalTaxCents).toBe(0);
      expect(row.refundableCreditsCents ?? 0).toBe(0);

      const fields = mapDe20002Fields(input, row, result, entry);
      const names = dePitNonFieldsForYear(taxYear);
      expect(fields.text[names.taxLiability43]).toBe(String(Math.floor((expectedLine43Cents + 50) / 100)));
      expect(fields.text[names.otherNonrefCredits46]).toBe("0");
      expect(fields.text[names.totalNonrefCredits47]).toBe("110");
      expect(fields.text[names.balance48]).toBe("0");
      expect(fields.text[names.refundableCredits52]).toBe("0");
    }
  });
});

describe("LA Form IT-540B prorated-deduction apportionment & EITC gate (La. R.S. 47:293-294, 47:297.8)", () => {
  it("preserves 2022-2024 bracket-offset tax and 2025+ flat 3% tax on prorated-deduction taxable income", () => {
    runProperty({
      name: "LA_PRORATED_DEDUCTION_2024_AND_2025_ORACLE",
      runs: 30,
      baseSeed: 0x1a54_0b01,
      generate: (rng) => ({
        taxYear: rng.pick([2024, 2025] as const),
        residency: rng.pick(["part_year", "nonresident"] as const),
        wagesDollars: rng.int(20_000, 120_000),
        ratioPct: rng.int(10, 90),
      }),
      check: ({ taxYear, residency, wagesDollars, ratioPct }) => {
        const wagesCents = d(wagesDollars);
        const ratio = ratioPct / 100;
        const { row } = rowOf(
          {
            taxYear,
            filingStatus: "single",
            roundingMode: "cents",
            state: "LA",
            w2s: [w2("LA", wagesCents)],
            partYearStates: [{ state: "LA", residency, apportionmentRatio: ratio }],
          },
          "LA",
        );

        const laSourceCents = roundHalfUpCents(wagesCents * ratio);
        const fullDedCents = taxYear >= 2025 ? d(12_500) : d(4_500);
        const proratedDedCents = roundHalfUpCents(fullDedCents * ratio);
        const expectedTaxableCents = Math.max(0, laSourceCents - proratedDedCents);

        let expectedTaxCents: number;
        if (taxYear >= 2025) {
          expectedTaxCents = roundHalfUpCents(expectedTaxableCents * 0.03);
        } else {
          const taxGross = progressiveBracketTax(expectedTaxableCents + proratedDedCents, LA_PRE2025_SINGLE_BRACKETS);
          const taxOffset = progressiveBracketTax(proratedDedCents, LA_PRE2025_SINGLE_BRACKETS);
          expectedTaxCents = Math.max(0, taxGross - taxOffset);
        }

        expect(row.formName).toBe("Form IT-540B");
        expect(row.taxableIncomeCents).toBe(expectedTaxableCents);
        expect(row.totalTaxCents).toBe(expectedTaxCents);
      },
    });
  });

  it("gates LA EITC to 0 for nonresidents while preserving part-year and full-year EITC", () => {
    const base = eitcCdccReturn("LA", 2025, d(24_000));
    const fullYear = calculateReturn(base).state;
    const py = rowOf({ ...base, partYearStates: [{ state: "LA", residency: "part_year", apportionmentRatio: 0.5 }] }, "LA").row;
    const nr = rowOf({ ...base, partYearStates: [{ state: "LA", residency: "nonresident", apportionmentRatio: 0.5 }] }, "LA").row;

    expect(fullYear.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(py.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(nr.refundableCreditsCents ?? 0).toBe(0);
    expect(nr.refundCents).toBe(0);
  });
});

describe("10 ratio-of-tax states use state-modified AGI denominators", () => {
  const RATIO_OF_TAX_STATES = ["AR", "KS", "MO", "ND", "NE", "NM", "OK", "RI", "UT", "WV"] as const;

  it("excludes U.S. Treasury interest from worldwide denominator so state-source ratio is not diluted", () => {
    runProperty({
      name: "RATIO_OF_TAX_STATE_AGI_DENOMINATOR",
      runs: 40,
      baseSeed: 0xa610_2025,
      generate: (rng) => ({
        state: rng.pick(RATIO_OF_TAX_STATES),
        residency: rng.pick(["part_year", "nonresident"] as const),
        wagesDollars: rng.int(40_000, 90_000),
        treasuryDollars: rng.int(10_000, 30_000),
        sourcePct: rng.int(20, 80),
      }),
      check: ({ state, residency, wagesDollars, treasuryDollars, sourcePct }) => {
        const wagesCents = d(wagesDollars);
        const treasuryCents = d(treasuryDollars);
        const sourceCents = Math.round((wagesCents * sourcePct) / 100);

        const baseInput: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state,
          w2s: [w2(state, wagesCents)],
          form1099Ints: [
            {
              id: "int-us",
              payer: "US Treasury",
              box1InterestCents: 0,
              box3UsTreasuryInterestCents: treasuryCents,
              box4FedWithheldCents: 0,
              box8TaxExemptInterestCents: 0,
            },
          ],
          partYearStates: [{ state, residency, stateSourceIncomeCents: sourceCents }],
        };

        const { row: withTreasury } = rowOf(baseInput, state);
        const { row: withoutTreasury } = rowOf({ ...baseInput, form1099Ints: [] }, state);

        const expectedRatio = ratioFromSource(sourceCents, wagesCents);
        const dilutedFedRatio = ratioFromSource(sourceCents, wagesCents + treasuryCents);

        expect(withTreasury.apportionmentRatio).toBeCloseTo(expectedRatio, 4);
        expect(withTreasury.apportionmentRatio).toBeGreaterThan(dilutedFedRatio);
        if (state !== "MO") {
          expect(withTreasury.totalTaxCents).toBe(withoutTreasury.totalTaxCents);
        }
      },
    });
  });

  it("excludes Social Security from worldwide denominator for states with full SS exemption", () => {
    const fullSsExemptStates = ["AR", "KS", "ND", "NE", "OK"] as const;
    const wagesCents = d(60_000);
    const ssCents = d(24_000);
    const sourceCents = d(30_000);

    for (const state of fullSsExemptStates) {
      const withSs = rowOf(
        {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state,
          primaryAge: 65,
          w2s: [w2(state, wagesCents)],
          ssa1099s: [{ box5NetBenefitsCents: ssCents, box6FederalTaxWithheldCents: 0 }],
          partYearStates: [{ state, residency: "nonresident", stateSourceIncomeCents: sourceCents }],
        },
        state,
      ).row;

      expect(withSs.apportionmentRatio).toBeCloseTo(0.5, 4);
    }
  });

  it("MO-NRI line 2 is MO-1040 line 5, which still counts Social Security because its exemption is line 8", () => {
    const { row, result } = rowOf(
      {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "MO",
        primaryAge: 65,
        w2s: [w2("MO", d(60_000))],
        ssa1099s: [{ box5NetBenefitsCents: d(24_000), box6FederalTaxWithheldCents: 0 }],
        partYearStates: [{ state: "MO", residency: "nonresident", stateSourceIncomeCents: d(30_000) }],
      },
      "MO",
    );
    expect(result.federal.agiCents).toBe(d(60_000) + (d(24_000) * 85) / 100);
    expect(row.apportionmentRatio).toBeCloseTo(30_000 / 80_400, 6);
  });
});

describe("residency credit gates for MI, NJ, and PA", () => {
  it("MI: allows the full EITC to part-year residents and to nonresidents with taxable Michigan income only", () => {
    const base = eitcCdccReturn("MI", 2025, d(24_000));
    const py = rowOf({ ...base, partYearStates: [{ state: "MI", residency: "part_year", apportionmentRatio: 0.5 }] }, "MI").row;
    const nr = rowOf({ ...base, partYearStates: [{ state: "MI", residency: "nonresident", apportionmentRatio: 0.5 }] }, "MI").row;

    expect(py.lines.find((l) => l.line === "28b")?.amountCents).toBeGreaterThan(0);
    expect(py.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(nr.taxableIncomeCents).toBeGreaterThan(0);
    expect(nr.lines.find((l) => l.line === "28b")?.amountCents).toBe(py.lines.find((l) => l.line === "28b")?.amountCents);
    const noSource = rowOf({ ...base, partYearStates: [{ state: "MI", residency: "nonresident", stateSourceIncomeCents: 0 }] }, "MI").row;
    expect(noSource.lines.find((l) => l.line === "28b")).toBeUndefined();
    expect(noSource.refundableCreditsCents ?? 0).toBe(0);
  });

  it("NJ: gates CDCC to 0 on Form NJ-1040NR while preserving part-year CDCC (N.J.S.A. 54A:4-18)", () => {
    const base = eitcCdccReturn("NJ", 2025, d(40_000), { earnedIncomeCredit: undefined });
    const fullYear = calculateReturn(base).state;
    const fullYearWithoutCdcc = calculateReturn({ ...base, dependentCareExpensesCents: 0, dependentCareQualifyingPersons: 0 }).state;
    const py = rowOf({ ...base, partYearStates: [{ state: "NJ", residency: "part_year", apportionmentRatio: 0.5 }] }, "NJ").row;
    const nr = rowOf({ ...base, partYearStates: [{ state: "NJ", residency: "nonresident", apportionmentRatio: 0.5 }] }, "NJ").row;
    const nrWithoutCdcc = rowOf(
      {
        ...base,
        dependentCareExpensesCents: 0,
        dependentCareQualifyingPersons: 0,
        partYearStates: [{ state: "NJ", residency: "nonresident", apportionmentRatio: 0.5 }],
      },
      "NJ",
    ).row;

    expect(fullYear.totalTaxCents).toBeLessThan(fullYearWithoutCdcc.totalTaxCents);
    expect(py.formName).toBe("Form NJ-1040 (Part-Year)");
    expect(py.totalTaxCents).toBeLessThan(nr.totalTaxCents);
    expect(nr.formName).toBe("Form NJ-1040NR");
    expect(nr.totalTaxCents).toBe(nrWithoutCdcc.totalTaxCents);
    expect(nr.refundableCreditsCents ?? 0).toBe(0);
  });

  it("PA: applies CDCC to part-year residents only and 2025+ WPTC to every filer with Pennsylvania taxable income", () => {
    const base2025 = eitcCdccReturn("PA", 2025, d(24_000));
    const fullYear2025 = calculateReturn(base2025);
    const fedEicCents = fullYear2025.federal.earnedIncomeCreditCents ?? 0;
    const expectedPaCdccCents = d(900);
    expect(fedEicCents).toBeGreaterThan(0);

    const py2025 = rowOf({ ...base2025, partYearStates: [{ state: "PA", residency: "part_year", apportionmentRatio: 0.5 }] }, "PA").row;
    const nr2025 = rowOf({ ...base2025, partYearStates: [{ state: "PA", residency: "nonresident", apportionmentRatio: 0.5 }] }, "PA").row;

    expect(py2025.formName).toBe("PA-40 (Schedule NRH)");
    expect(py2025.lines.find((l) => l.line === "DC")?.amountCents).toBe(expectedPaCdccCents);
    expect(py2025.lines.find((l) => l.line === "WPTC")?.amountCents).toBe(roundHalfUpCents(fedEicCents * 0.1));
    expect(py2025.refundableCreditsCents ?? 0).toBeGreaterThan(0);
    expect(py2025.refundCents).toBeGreaterThan(0);

    expect(nr2025.formName).toBe("PA-40 (Schedule NRH)");
    expect(nr2025.lines.find((l) => l.line === "DC")).toBeUndefined();
    expect(nr2025.lines.find((l) => l.line === "WPTC")?.amountCents).toBe(roundHalfUpCents(fedEicCents * 0.1));

    const base2024 = eitcCdccReturn("PA", 2024, d(24_000));
    const py2024 = rowOf({ ...base2024, partYearStates: [{ state: "PA", residency: "part_year", apportionmentRatio: 0.5 }] }, "PA").row;
    expect(py2024.lines.find((l) => l.line === "DC")?.amountCents).toBeGreaterThan(0);
    expect(py2024.lines.find((l) => l.line === "WPTC")).toBeUndefined();
  });
});

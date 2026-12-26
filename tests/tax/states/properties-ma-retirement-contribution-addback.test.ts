import { describe, expect, it } from "vitest";
import { MA_FORM1_FIELDS, mapMaForm1Fields } from "../../../src/export/states/state-field-maps.js";
import { MA_FORM1_NRPY_FIELDS, mapMaForm1NrPyFields } from "../../../src/export/states/state-pynr-field-maps.js";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../../src/tax/core/schemas.js";
import { calculateReturn } from "../../../src/tax/engine.js";
import { runProperty } from "../../helpers/property-harness.js";

const YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const EXEMPTION_DOLLARS = { single: 4_400, mfj: 8_800 } as const;

function wage(owner: "primary" | "spouse", dollars: number) {
  return {
    id: `w-${owner}`,
    owner,
    employer: "Synthetic Employer",
    state: "MA",
    box1WagesCents: dollars * 100,
    box2FedWithheldCents: 0,
    box4SocialSecurityWithheldCents: 250_000,
    box16StateWagesCents: dollars * 100,
  };
}

function iraDraft(
  taxYear: TaxYear,
  filingStatus: "single" | "mfj",
  wagesDollars: number,
  primaryIraDollars: number,
  spouseIraDollars: number,
  residency?: StateResidency,
): TaxReturnInputDraft {
  const joint = filingStatus === "mfj";
  return {
    taxYear,
    state: "MA",
    filingStatus,
    roundingMode: "cents",
    primaryAge: 40,
    ...(joint ? { spouseAge: 40 } : {}),
    w2s: [wage("primary", wagesDollars), ...(joint ? [wage("spouse", wagesDollars)] : [])],
    iraDeduction: {
      primary: { traditionalContributionCents: primaryIraDollars * 100, coveredByWorkplacePlan: false },
      ...(joint ? { spouse: { traditionalContributionCents: spouseIraDollars * 100, coveredByWorkplacePlan: false } } : {}),
    },
    ...(residency ? { partYearStates: [residency] } : {}),
  };
}

function sepDraft(taxYear: TaxYear, owner: "primary" | "spouse", profitDollars: number, sepDollars: number): TaxReturnInputDraft {
  return {
    taxYear,
    state: "MA",
    filingStatus: "mfj",
    roundingMode: "cents",
    primaryAge: 40,
    spouseAge: 40,
    w2s: [wage(owner === "primary" ? "spouse" : "primary", 60_000)],
    scheduleCOwner: owner,
    scheduleCNetProfitCents: profitDollars * 100,
    ...(sepDollars > 0 ? { seRetirement: { planType: "sep_ira" as const, owner, employerContributionCents: sepDollars * 100 } } : {}),
  };
}

describe("Massachusetts disallows federal retirement contribution deductions (G.L. c. 62, s. 2(d)(1)(D) and (F))", () => {
  it("taxes wages without any reduction for deductible traditional IRA contributions", () => {
    runProperty({
      name: "MA IRC 219 deduction disallowed",
      runs: 80,
      baseSeed: 0x4d41_0219,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        filingStatus: rng.pick(["single", "mfj"] as const),
        wagesDollars: rng.int(50_000, 200_000),
        primaryIraDollars: rng.int(1, 6_000),
        spouseIraDollars: rng.int(1, 6_000),
      }),
      check: ({ taxYear, filingStatus, wagesDollars, primaryIraDollars, spouseIraDollars }) => {
        const filers = filingStatus === "mfj" ? 2 : 1;
        const result = calculateReturn(iraDraft(taxYear, filingStatus, wagesDollars, primaryIraDollars, spouseIraDollars));
        const contributed = primaryIraDollars + (filers === 2 ? spouseIraDollars : 0);
        const taxableDollars = filers * (wagesDollars - 2_000) - EXEMPTION_DOLLARS[filingStatus];
        expect(result.invariants).toEqual([]);
        expect(result.federal.agiCents).toBe((filers * wagesDollars - contributed) * 100);
        expect(result.state.lines.find((row) => row.line === "RET-ADD")?.amountCents).toBe(contributed * 100);
        expect(result.state.taxableIncomeCents).toBe(taxableDollars * 100);
        expect(result.state.totalTaxCents).toBe(taxableDollars * 5);
      },
    });
  });

  it("leaves Massachusetts tax unchanged by a self-employed SEP contribution for either spouse", () => {
    runProperty({
      name: "MA IRC 404 self-employed deduction disallowed",
      runs: 60,
      baseSeed: 0x4d41_0404,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        owner: rng.pick(["primary", "spouse"] as const),
        profitDollars: rng.int(60_000, 180_000),
        sepDollars: rng.int(100, 10_000),
      }),
      check: ({ taxYear, owner, profitDollars, sepDollars }) => {
        const without = calculateReturn(sepDraft(taxYear, owner, profitDollars, 0));
        const withSep = calculateReturn(sepDraft(taxYear, owner, profitDollars, sepDollars));
        const taxableDollars = 60_000 + profitDollars - 4_000 - 8_800;
        expect(withSep.invariants).toEqual([]);
        expect(without.federal.agiCents - withSep.federal.agiCents).toBe(sepDollars * 100);
        expect(without.state.taxableIncomeCents).toBe(taxableDollars * 100);
        expect(withSep.state.taxableIncomeCents).toBe(taxableDollars * 100);
        expect(withSep.state.totalTaxCents).toBe(taxableDollars * 5);
      },
    });
  });

  it("does not let an IRA contribution create No Tax Status", () => {
    const { state } = calculateReturn(iraDraft(2025, "single", 14_100, 6_500, 0));
    expect(state.lines.find((row) => row.line === "4b")?.amountCents).toBe(0);
    expect(state.taxableIncomeCents).toBe(862_135);
    expect(state.totalTaxCents).toBe(43_107);
  });

  it("carries the disallowed deduction into Form 1 and Form 1-NR/PY exports", () => {
    const fullInput = TaxReturnInputSchema.parse(iraDraft(2025, "single", 60_000, 5_000, 0));
    const full = calculateReturn(fullInput);
    const form1 = mapMaForm1Fields(fullInput, full.state, full);
    expect(form1.text[MA_FORM1_FIELDS.federalAgi]).toBe("55000");
    expect(form1.text[MA_FORM1_FIELDS.taxableIncome]).toBe("53600");
    expect(form1.text[MA_FORM1_FIELDS.totalTax]).toBe("2680");

    const residency: StateResidency = { state: "MA", residency: "nonresident", apportionmentRatio: 0.5 };
    const nrInput = TaxReturnInputSchema.parse(iraDraft(2025, "single", 60_000, 5_000, 0, residency));
    const nr = calculateReturn(nrInput);
    const nrpy = mapMaForm1NrPyFields(nrInput, nr.state, nr, residency);
    expect(nr.state.taxableIncomeCents).toBe(2_680_000);
    expect(nrpy.text[MA_FORM1_NRPY_FIELDS.totalIncome]).toBe("60000");
    expect(nrpy.text[MA_FORM1_NRPY_FIELDS.sourceIncome]).toBe("30000");
    expect(nrpy.text[MA_FORM1_NRPY_FIELDS.taxableIncome]).toBe("26800");
  });
});

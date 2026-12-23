import { describe, expect, it } from "vitest";
import { mapMnM1FieldsPyNr } from "../../src/export/states/pynr-mn-ut-field-maps.js";
import { MN_M1_FIELDS, mapMnM1Fields } from "../../src/export/states/wi-mn-field-maps.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number) => dollars * 100;

function w2(owner: "primary" | "spouse", wagesCents: number, state: string) {
  return {
    id: `w-${owner}`,
    owner,
    employer: "Synthetic Corp",
    box1WagesCents: wagesCents,
    box2FedWithheldCents: 0,
    state,
    box17StateWithheldCents: 0,
  };
}

function pension(owner: "primary" | "spouse", cents: number) {
  return {
    id: `r-${owner}`,
    payer: "Synthetic Pension Trust",
    box1GrossDistributionCents: cents,
    box2aTaxableAmountCents: cents,
    box7DistributionCode: "7",
    iraSepSimple: false,
    owner,
  };
}

const depUnder17 = { qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const };

describe("Arizona itemized-vs-standard-plus-charity regression", () => {
  it("2025: $18,000 itemized loses to $15,750 standard + $3,400 charity add-on (34% of $10,000)", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "AZ")],
      scheduleA: { charitableCashCents: d(10_000), otherItemizedCents: d(8_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(80_000) - d(19_150));
    expect(r.state.totalTaxCents).toBe(152_125);
    expect(r.state.lines.find((l) => l.line === "2")?.label).toContain("Standard deduction");
  });

  it("2025: $20,000 itemized beats standard-plus-charity and the add-on is zeroed", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(80_000), "AZ")],
      scheduleA: { charitableCashCents: d(10_000), otherItemizedCents: d(10_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(80_000) - d(20_000));
    expect(r.state.totalTaxCents).toBe(150_000);
  });

  it("2026: dedicated non-itemizer cash charity field earns the add-on without Schedule A", () => {
    const r = calculateReturn({
      taxYear: 2026,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AZ")],
      obbbDeductions: { nonItemizerCharitableCashCents: d(10_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(50_000) - d(16_100) - d(1_000));
  });

  it("same cash gift entered in both Schedule A and the dedicated field is not double-counted", () => {
    const r = calculateReturn({
      taxYear: 2025,
      state: "AZ",
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [w2("primary", d(50_000), "AZ")],
      scheduleA: { charitableCashCents: d(10_000) },
      obbbDeductions: { nonItemizerCharitableCashCents: d(10_000) },
    });
    expect(r.state.taxableIncomeCents).toBe(d(50_000) - d(15_750) - d(3_400));
  });
});

describe("Arizona 140PY/140NR apportionment regression", () => {
  const base: TaxReturnInputDraft = {
    taxYear: 2025,
    state: "AZ",
    filingStatus: "mfj",
    roundingMode: "cents",
    primaryAge: 66,
    spouseAge: 66,
    primaryBlind: true,
    spouseBlind: true,
    w2s: [w2("primary", d(80_000), "AZ")],
    scheduleA: { charitableCashCents: d(10_000) },
  };

  it("ratio = 1 reconciles with resident for both part-year and nonresident (senior + blind + charity)", () => {
    const resident = calculateReturn(base);
    expect(resident.state.taxableIncomeCents).toBe(d(25_900));
    for (const residency of ["part_year", "nonresident"] as const) {
      const apportioned = calculateReturn({ ...base, partYearStates: [{ state: "AZ", residency, apportionmentRatio: 1 }] });
      expect(apportioned.state.taxableIncomeCents).toBe(resident.state.taxableIncomeCents);
      expect(apportioned.state.totalTaxCents).toBe(resident.state.totalTaxCents);
      expect(apportioned.state.formName).toBe(residency === "part_year" ? "Form 140PY" : "Form 140NR");
    }
  });

  it("ratio = 0.5 prorates standard deduction, age/blind exemptions, and OBBBA senior subtraction", () => {
    const half = calculateReturn({ ...base, partYearStates: [{ state: "AZ", residency: "nonresident", apportionmentRatio: 0.5 }] });
    expect(half.state.taxableIncomeCents).toBe(d(12_950));
    expect(half.state.totalTaxCents).toBe(32_375);
  });
});

describe("Michigan QSS and Schedule NR regression", () => {
  it("qualifying surviving spouse is Single: $67,610 pension cap in 2026 and no spouse blind special exemption", () => {
    const qss = calculateReturn({
      taxYear: 2026,
      state: "MI",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      roundingMode: "cents",
      primaryAge: 85,
      spouseAge: 85,
      spouseBlind: true,
      form1099Rs: [pension("primary", d(100_000))],
    });
    expect(qss.state.taxableIncomeCents).toBe(d(26_490));
    expect(qss.state.totalTaxCents).toBe(112_583);
  });

  it("qualifying surviving spouse senior gets the single $20,000 senior standard deduction, not joint $40,000", () => {
    const wages = (qualifyingSurvivingSpouse: boolean) =>
      calculateReturn({
        taxYear: 2026,
        state: "MI",
        filingStatus: "mfj",
        qualifyingSurvivingSpouse,
        roundingMode: "cents",
        primaryAge: 70,
        spouseAge: 70,
        w2s: [w2("primary", d(50_000), "MI")],
      });
    expect(wages(true).state.taxableIncomeCents).toBe(d(30_000));
    expect(wages(false).state.taxableIncomeCents).toBe(d(10_000));
  });

  it("Schedule NR ratio = 1 reconciles with resident retiree pension subtraction", () => {
    const base: TaxReturnInputDraft = {
      taxYear: 2026,
      state: "MI",
      filingStatus: "single",
      roundingMode: "cents",
      primaryAge: 85,
      form1099Rs: [pension("primary", d(100_000))],
    };
    const resident = calculateReturn(base);
    expect(resident.state.taxableIncomeCents).toBe(d(26_490));
    for (const residency of ["part_year", "nonresident"] as const) {
      const apportioned = calculateReturn({ ...base, partYearStates: [{ state: "MI", residency, apportionmentRatio: 1 }] });
      expect(apportioned.state.taxableIncomeCents).toBe(resident.state.taxableIncomeCents);
      expect(apportioned.state.totalTaxCents).toBe(resident.state.totalTaxCents);
    }
  });
});

describe("Minnesota 2025 dependent-exemption phaseout export parity", () => {
  it("M1 and M1NR exports agree with mn.ts at AGI $280,000 MFJ with one dependent", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      state: "MN",
      filingStatus: "mfj",
      roundingMode: "cents",
      w2s: [w2("primary", d(280_000), "MN")],
      federalDependentCredits: { dependents: [depUnder17] },
    };
    const resident = calculateReturn(input);
    expect(resident.state.taxableIncomeCents).toBe(24_613_150);

    const m1 = mapMnM1Fields(input, resident.state, resident);
    expect(m1.text[MN_M1_FIELDS.exemptions]).toBe("5200");
    expect(m1.text[MN_M1_FIELDS.taxableIncome]).toBe("246132");

    const nonresidentEntry = { state: "MN", residency: "nonresident", apportionmentRatio: 1 } as const;
    const nr = calculateReturn({ ...input, partYearStates: [nonresidentEntry] });
    expect(nr.state.taxableIncomeCents).toBe(resident.state.taxableIncomeCents);
    const m1nr = mapMnM1FieldsPyNr(input, nr.state, nr, nonresidentEntry);
    expect(m1nr.text[MN_M1_FIELDS.exemptions]).toBe("5200");
    expect(m1nr.text[MN_M1_FIELDS.taxableIncome]).toBe("246132");
  });
});

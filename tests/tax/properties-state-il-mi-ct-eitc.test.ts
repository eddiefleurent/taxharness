import { describe, expect, it } from "vitest";
import type { StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const WAGES_CENTS = 1_200_000;
const FEDERAL_EIC_CENTS = 408_900;

function eicReturn(state: StateCode, wagesCents: number = WAGES_CENTS): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "hoh",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w2-1",
        owner: "primary",
        employer: "Primary Co",
        state,
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
    ],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
    },
    earnedIncomeCredit: { qualifyingChildrenCount: 1, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: true },
  };
}

describe("IL/MI/CT refundable EITC residency rules (2025 audit P1-4/P1-5/P1-6)", () => {
  it("P1-4 IL Schedule NR apportions both IL EITC and IL CTC and keeps them refundable", () => {
    const resident = calculateReturn(eicReturn("IL"));
    expect(resident.federal.earnedIncomeCreditCents).toBe(FEDERAL_EIC_CENTS);

    const prorated = calculateReturn({
      ...eicReturn("IL"),
      partYearStates: [{ state: "IL", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    expect(prorated.invariants).toEqual([]);
    const row = prorated.stateReturns![0]!;
    expect(row.lines.find((l) => l.line === "IL-EIC 9")?.amountCents).toBe(40_900);
    expect(row.lines.find((l) => l.line === "30")?.amountCents).toBe(16_400);
    expect(row.totalTaxCents).toBe(15_600);
    expect(row.refundableCreditsCents).toBe(57_300);
    expect(row.refundCents).toBe(41_700);
    expect(row.amountOwedCents).toBe(0);
  });

  it("property: $102 IL EITC at 60% apportionment prorates to $61 first, then the under-12 child credit is $24 on line 30", () => {
    runProperty({
      name: "IL_NR_PRORATED_EITC_THEN_CTC_WHOLE_DOLLAR",
      runs: 8,
      baseSeed: 0x494c_0012,
      generate: (rng) => rng.pick(["part_year", "nonresident"] as const),
      check: (residency) => {
        const base: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "IL",
          roundingMode: "wholeDollar",
          primaryAge: 24,
          w2s: [{ id: "w", owner: "primary", employer: "E", state: "IL", box1WagesCents: 665_000, box2FedWithheldCents: 0 }],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ age: 3, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
          earnedIncomeCredit: { qualifyingChildrenCount: 0, allRequiredSsnsValidForEmployment: true, meetsAgeAndResidencyRules: false },
          ilCredits: { childlessAgeException: true },
        };
        const resident = calculateReturn(base);
        expect(resident.invariants).toEqual([]);
        expect(resident.state.lines.find((l) => l.line === "29")?.amountCents).toBe(10_200);
        expect(resident.state.lines.find((l) => l.line === "30")?.amountCents).toBe(4_100);
        const row = calculateReturn({ ...base, partYearStates: [{ state: "IL", residency, apportionmentRatio: 0.6 }] }).stateReturns![0]!;
        expect(row.lines.find((l) => l.line === "IL-EIC 9")?.amountCents).toBe(6_100);
        expect(row.lines.find((l) => l.line === "30")?.amountCents).toBe(2_400);
        expect(row.refundableCreditsCents).toBe(8_500);
        expect(row.totalTaxCents).toBe(2_800);
        expect(row.refundCents).toBe(5_700);
      },
    });
  });

  it("P1-5 MI part-year residents and nonresidents with taxable Michigan income get the full unapportioned EITC (MI-1040 line 28b)", () => {
    const partYear = calculateReturn({
      ...eicReturn("MI"),
      partYearStates: [{ state: "MI", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    expect(partYear.invariants).toEqual([]);
    const pyRow = partYear.stateReturns?.[0];
    if (!pyRow) throw new Error("Missing MI part-year state return");
    expect(pyRow.lines.find((l) => l.line === "28b")?.amountCents).toBe(122_700);
    expect(pyRow.totalTaxCents).toBe(900);
    expect(pyRow.refundableCreditsCents).toBe(122_700);
    expect(pyRow.refundCents).toBe(121_800);
    expect(pyRow.amountOwedCents).toBe(0);

    const nonresident = calculateReturn({
      ...eicReturn("MI"),
      partYearStates: [{ state: "MI", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    expect(nonresident.invariants).toEqual([]);
    const nrRow = nonresident.stateReturns?.[0];
    if (!nrRow) throw new Error("Missing MI nonresident state return");
    expect(nrRow.lines.find((l) => l.line === "28b")?.amountCents).toBe(122_700);
    expect(nrRow.totalTaxCents).toBe(900);
    expect(nrRow.refundableCreditsCents).toBe(122_700);
    expect(nrRow.refundCents).toBe(121_800);
    expect(nrRow.amountOwedCents).toBe(0);
  });

  it("P1-5 guard: MI nonresident with zero MI-source income receives no MI EITC refund", () => {
    for (const entry of [
      { state: "MI" as const, residency: "nonresident" as const, apportionmentRatio: 0 },
      { state: "MI" as const, residency: "nonresident" as const, stateSourceIncomeCents: 0 },
    ]) {
      const zeroMi = calculateReturn({ ...eicReturn("MI"), partYearStates: [entry] });
      expect(zeroMi.invariants).toEqual([]);
      const row = zeroMi.stateReturns![0]!;
      expect(row.lines.find((l) => l.line === "28b")).toBeUndefined();
      expect(row.refundableCreditsCents ?? 0).toBe(0);
      expect(row.refundCents).toBe(0);
      expect(row.amountOwedCents).toBe(0);
    }
  });

  it("P1-6 CT pays no EITC on part-year or nonresident returns (full-year resident only)", () => {
    const resident = calculateReturn(eicReturn("CT"));
    expect(resident.federal.earnedIncomeCreditCents).toBe(FEDERAL_EIC_CENTS);
    expect(resident.state.lines.find((l) => l.line === "20a")?.amountCents).toBe(188_600);
    expect(resident.state.refundCents).toBe(188_600);

    for (const residency of ["part_year", "nonresident"] as const) {
      const prorated = calculateReturn({ ...eicReturn("CT"), partYearStates: [{ state: "CT", residency, apportionmentRatio: 0.5 }] });
      expect(prorated.invariants).toEqual([]);
      const row = prorated.stateReturns![0]!;
      expect(row.refundableCreditsCents ?? 0).toBe(0);
      expect(row.refundCents).toBe(0);
      expect(row.amountOwedCents).toBe(0);
    }
  });

  it("property: IL apportioned credits grow with the NR ratio and always reconcile to the balance", () => {
    runProperty({
      name: "IL_NR_EITC_CTC_PRORATED_REFUNDABLE",
      runs: 24,
      baseSeed: 0x494c_5004,
      generate: (rng) => ({ residency: rng.pick(["part_year", "nonresident"] as const), ratio: rng.pick([0.25, 0.5, 0.75] as const) }),
      check: ({ residency, ratio }) => {
        const at = (r: number) =>
          calculateReturn({ ...eicReturn("IL"), partYearStates: [{ state: "IL", residency, apportionmentRatio: r }] });
        const row = at(ratio).stateReturns![0]!;
        const eitc = row.lines.find((l) => l.line === "IL-EIC 9")?.amountCents ?? 0;
        const ctc = row.lines.find((l) => l.line === "30")?.amountCents ?? 0;
        expect(eitc).toBeGreaterThan(0);
        expect(ctc).toBeGreaterThan(0);
        expect(row.refundCents).toBeGreaterThan(0);
        expect(row.refundCents - row.amountOwedCents).toBe(
          row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) - row.totalTaxCents,
        );
        if (ratio === 0.5) {
          expect(at(0.75).stateReturns![0]!.refundCents).toBeGreaterThan(row.refundCents);
          expect(at(0.25).stateReturns![0]!.refundCents).toBeLessThan(row.refundCents);
        }
      },
    });
  });

  it("property: MI line 28b EITC is unapportioned for part-year residents and for nonresidents with taxable Michigan income", () => {
    runProperty({
      name: "MI_EITC_UNAPPORTIONED_ON_PY_AND_TAXABLE_NR",
      runs: 24,
      baseSeed: 0x4d49_5005,
      generate: (rng) => ({ residency: rng.pick(["part_year", "nonresident"] as const), ratio: rng.pick([0.25, 0.5, 0.75] as const) }),
      check: ({ residency, ratio }) => {
        const at = (r: number) =>
          calculateReturn({ ...eicReturn("MI"), partYearStates: [{ state: "MI", residency, apportionmentRatio: r }] }).stateReturns![0]!;
        const row = at(ratio);
        const line28b = row.lines.find((l) => l.line === "28b")?.amountCents ?? 0;
        if (residency === "part_year" || row.taxableIncomeCents > 0) {
          expect(line28b).toBe(122_700);
          expect(row.refundCents).toBeGreaterThan(0);
          if (ratio === 0.5) {
            expect(at(0.25).refundCents).toBeGreaterThan(row.refundCents);
            expect(at(0.75).refundCents).toBeLessThan(row.refundCents);
            if (residency === "part_year") expect(at(0.25).lines.find((l) => l.line === "28b")?.amountCents).toBe(line28b);
            expect(at(0.75).lines.find((l) => l.line === "28b")?.amountCents).toBe(line28b);
          }
        } else {
          expect(line28b).toBe(0);
          expect(row.refundableCreditsCents ?? 0).toBe(0);
          expect(row.refundCents).toBe(0);
        }
        expect(row.refundCents - row.amountOwedCents).toBe(
          row.withholdingCents + row.estimatedPaymentsCents + (row.refundableCreditsCents ?? 0) - row.totalTaxCents,
        );
      },
    });
  });

  it("property: CT EITC is zero for every part-year/nonresident ratio and residency", () => {
    runProperty({
      name: "CT_EITC_FULL_YEAR_RESIDENT_ONLY",
      runs: 24,
      baseSeed: 0x4354_5006,
      generate: (rng) => ({ residency: rng.pick(["part_year", "nonresident"] as const), ratio: rng.pick([0.25, 0.5, 0.75, 1] as const) }),
      check: ({ residency, ratio }) => {
        const result = calculateReturn({ ...eicReturn("CT"), partYearStates: [{ state: "CT", residency, apportionmentRatio: ratio }] });
        expect(result.invariants).toEqual([]);
        const row = result.stateReturns![0]!;
        expect(row.refundableCreditsCents ?? 0).toBe(0);
        expect(row.refundCents).toBe(0);
        expect(row.amountOwedCents).toBe(0);
        expect(row.warnings.some((w) => w.code === "CT_EITC_FULL_YEAR_ONLY")).toBe(true);
      },
    });
  });

  const ilUseTaxReturn = (useTaxCents: number, filingStatus: "single" | "mfj" = "single"): TaxReturnInputDraft => ({
    taxYear: 2025,
    filingStatus,
    state: "IL",
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
    ilCredits: { useTaxCents },
  });

  it("IL use tax above the ST-44 threshold is excluded from IL-1040 with a warning", () => {
    const baseline = calculateReturn(ilUseTaxReturn(0));
    const over = calculateReturn(ilUseTaxReturn(70_000));
    expect(over.state.totalTaxCents).toBe(baseline.state.totalTaxCents);
    expect(over.state.warnings.some((w) => w.code === "IL_USE_TAX_REQUIRES_ST44")).toBe(true);
    const atCap = calculateReturn(ilUseTaxReturn(60_000));
    expect(atCap.state.totalTaxCents).toBe(baseline.state.totalTaxCents + 60_000);
    expect(atCap.state.lines.find((l) => l.line === "21")?.amountCents).toBe(60_000);
    expect(atCap.state.lines.find((l) => l.line === "22")).toBeUndefined();
    expect(atCap.state.warnings.some((w) => w.code === "IL_USE_TAX_REQUIRES_ST44")).toBe(false);
    const mfjBaseline = calculateReturn(ilUseTaxReturn(0, "mfj"));
    const mfjAtCap = calculateReturn(ilUseTaxReturn(120_000, "mfj"));
    expect(mfjAtCap.state.totalTaxCents).toBe(mfjBaseline.state.totalTaxCents + 120_000);
    expect(mfjAtCap.state.warnings.some((w) => w.code === "IL_USE_TAX_REQUIRES_ST44")).toBe(false);
    const mfjOver = calculateReturn(ilUseTaxReturn(120_100, "mfj"));
    expect(mfjOver.state.totalTaxCents).toBe(mfjBaseline.state.totalTaxCents);
    expect(mfjOver.state.warnings.some((w) => w.code === "IL_USE_TAX_REQUIRES_ST44")).toBe(true);
    expect(over.invariants).toEqual([]);
  });

  it("property: IL resident use tax delta is the entered amount at or under the cap and zero above it", () => {
    runProperty({
      name: "IL_USE_TAX_ST44_THRESHOLD",
      runs: 16,
      baseSeed: 0x494c_5007,
      generate: (rng) => rng.int(0, 2000),
      check: (useTaxDollars) => {
        const useTaxCents = useTaxDollars * 100;
        const withTax = calculateReturn(ilUseTaxReturn(useTaxCents));
        const without = calculateReturn(ilUseTaxReturn(0));
        const reportable = useTaxCents <= 60_000 ? useTaxCents : 0;
        expect(withTax.state.totalTaxCents).toBe(without.state.totalTaxCents + reportable);
        expect(withTax.state.warnings.some((w) => w.code === "IL_USE_TAX_REQUIRES_ST44")).toBe(useTaxCents > 60_000);
        expect(withTax.invariants).toEqual([]);
      },
    });
  });

  it("IL Schedule NR retains reportable use tax and apportioned nonrefundable credits", () => {
    const partYear = (extra: Partial<TaxReturnInputDraft>): TaxReturnInputDraft => ({
      ...ilUseTaxReturn(0),
      ...extra,
      partYearStates: [{ state: "IL", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const withUseResult = calculateReturn(partYear({ ilCredits: { useTaxCents: 10_000 } }));
    const withUse = withUseResult.stateReturns![0]!;
    const withoutUse = calculateReturn(partYear({})).stateReturns![0]!;
    expect(withUse.totalTaxCents).toBe(withoutUse.totalTaxCents + 10_000);
    expect(withUse.lines.find((l) => l.line === "21")?.amountCents).toBe(10_000);
    expect(withUse.lines.find((l) => l.line === "NR 22")).toBeUndefined();
    expect(withUse.lines.some((l) => l.line === "41")).toBe(true);
    expect(withUse.warnings.some((w) => w.code === "IL_USE_TAX_REQUIRES_ST44")).toBe(false);
    const overCap = calculateReturn(partYear({ ilCredits: { useTaxCents: 70_000 } })).stateReturns![0]!;
    expect(overCap.totalTaxCents).toBe(withoutUse.totalTaxCents);
    expect(overCap.warnings.some((w) => w.code === "IL_USE_TAX_REQUIRES_ST44")).toBe(true);
    const refundResult = calculateReturn(
      partYear({
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "Synthetic",
            box1WagesCents: 5_000_000,
            box2FedWithheldCents: 0,
            state: "IL",
            box17StateWithheldCents: 500_000,
          },
        ],
      }),
    );
    expect(refundResult.stateReturns![0]!.lines.some((l) => l.line === "38")).toBe(true);
    const withCredit = calculateReturn(partYear({ ilCredits: { propertyTaxCents: 1_000_000 } })).stateReturns![0]!;
    expect(withoutUse.totalTaxCents - withCredit.totalTaxCents).toBe(50_000);
    expect(withUseResult.invariants).toEqual([]);
  });

  it("IL Schedule ICR bars nonresidents from the property tax credit but Schedule 1299-C keeps the full educator credit capped at IL tax", () => {
    const credits = { propertyTaxCents: 1_000_000, primaryEducatorCents: 50_000 };
    const forResidency = (residency: "part_year" | "nonresident") =>
      calculateReturn({ ...ilUseTaxReturn(0), ilCredits: credits, partYearStates: [{ state: "IL", residency, apportionmentRatio: 0.5 }] })
        .stateReturns![0]!;
    const baseline = (residency: "part_year" | "nonresident") =>
      calculateReturn({ ...ilUseTaxReturn(0), partYearStates: [{ state: "IL", residency, apportionmentRatio: 0.5 }] }).stateReturns![0]!;
    const nonresident = forResidency("nonresident");
    const nonresidentBaseline = baseline("nonresident");
    expect(nonresidentBaseline.totalTaxCents - nonresident.totalTaxCents).toBe(50_000);
    expect(nonresident.lines.find((l) => l.line === "NR 18")?.amountCents).toBe(50_000);
    const propertyOnly = calculateReturn({
      ...ilUseTaxReturn(0),
      ilCredits: { propertyTaxCents: 1_000_000 },
      partYearStates: [{ state: "IL", residency: "nonresident", apportionmentRatio: 0.5 }],
    }).stateReturns![0]!;
    expect(propertyOnly.totalTaxCents).toBe(nonresidentBaseline.totalTaxCents);
    expect(propertyOnly.lines.find((l) => l.line === "NR 18")?.amountCents ?? 0).toBe(0);
    const partYearRow = forResidency("part_year");
    expect(baseline("part_year").totalTaxCents - partYearRow.totalTaxCents).toBe(100_000);
    expect(partYearRow.lines.find((l) => l.line === "NR 18")?.amountCents).toBe(100_000);
  });

  it("claimable dependents earning $4,000 with no qualifying children get zero federal and federal-linked state EIC", () => {
    for (const state of ["CA", "NY", "IL"] as const) {
      const base: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state,
        primaryAge: 30,
        primaryClaimable: true,
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state, box1WagesCents: 400_000, box2FedWithheldCents: 0 }],
        earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true },
      };
      const claimable = calculateReturn(base);
      const notClaimable = calculateReturn({ ...base, primaryClaimable: false });
      expect(notClaimable.federal.earnedIncomeCreditCents).toBeGreaterThan(0);
      expect(claimable.federal.earnedIncomeCreditCents).toBe(0);
      expect(claimable.federal.earnedIncomeCredit?.disqualifiedReason).toBe("claimable_dependent");
      if (state === "IL") expect(claimable.state.lines.find((l) => l.line === "29")?.amountCents ?? 0).toBe(0);
      if (state === "NY") expect(claimable.state.lines.find((l) => l.line === "65")?.amountCents ?? 0).toBe(0);
      expect(claimable.state.refundableCreditsCents ?? 0).toBe(0);
      expect(claimable.warnings.some((w) => w.code === "EIC_CLAIMABLE_DEPENDENT")).toBe(true);
      const mfjSpouseClaimable = calculateReturn({
        ...base,
        filingStatus: "mfj",
        primaryClaimable: false,
        spouseClaimable: true,
        spouseAge: 30,
      });
      expect(mfjSpouseClaimable.federal.earnedIncomeCreditCents).toBe(0);
      expect(mfjSpouseClaimable.federal.earnedIncomeCredit?.disqualifiedReason).toBe("claimable_dependent");
    }
  });
});

import { describe, expect, it } from "vitest";
import { DC_D40_FIELDS, mapDcD40Fields } from "../../src/export/states/id-dc-mt-field-maps.js";
import { mapDcD40FieldsPyNr } from "../../src/export/states/pynr-mi-dc-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateReceipt } from "../../src/tax/state-receipt.js";

describe("DC TY2026 out-of-state PTET add-back edge cases", () => {
  it("adds $925.00 in the 9.25% bracket and $1,075.00 in the 10.75% bracket per $10,000 of MD PTET with D.C. Code § 47-1803.02(a)(1) receipt", () => {
    for (const { wages, expectedDelta } of [
      { wages: 25_000_000, expectedDelta: 92_500 },
      { wages: 110_000_000, expectedDelta: 107_500 },
    ]) {
      const makeDraft = (mdPtetCents: number): TaxReturnInputDraft => ({
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: "cents",
        state: "DC",
        w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        k1s: [
          {
            entityName: "Chesapeake LP",
            entityType: "P",
            nonpassiveIncomeCents: 10_000_000,
            ptetElections: mdPtetCents > 0 ? [{ state: "MD", entityPtetPaidCents: mdPtetCents, ownerCreditCents: 0 }] : [],
          },
        ],
        partYearStates: [
          { state: "DC", residency: "full_year", otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 10_000_000 }] },
          { state: "MD", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
        ],
      });
      const base = calculateReturn(makeDraft(0)).stateReturns?.find((r) => r.code === "DC");
      const withDraft = makeDraft(1_000_000);
      const withPtet = calculateReturn(withDraft).stateReturns?.find((r) => r.code === "DC");
      expect((withPtet?.apportionedTaxBeforeCreditsCents ?? 0) - (base?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(expectedDelta);
      expect(withPtet?.outOfStatePtetAddbackCents).toBe(1_000_000);
      const receipt = withPtet ? stateReceipt(withPtet, withDraft) : undefined;
      expect(
        receipt?.inputs.some(
          (item) =>
            item.factId === "state.DC.out_of_state_ptet_addback" &&
            item.amountCents === 1_000_000 &&
            item.statute === "D.C. Code § 47-1803.02(a)(1)",
        ),
      ).toBe(true);
      expect(receipt?.notes.some((note) => note.includes("D.C. Code § 47-1803.02(a)(1)"))).toBe(true);
    }
  });

  it("keeps zero PTET add-back for single-state TY2026 DC returns without OSTC, Form D-40B nonresidents, and non-overlapping part-year returns", () => {
    const single = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DC",
      w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "Chesapeake LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [{ state: "MD", entityPtetPaidCents: 1_000_000, ownerCreditCents: 0 }],
        },
      ],
    });
    expect(single.state.outOfStatePtetAddbackCents).toBeUndefined();
    expect(single.state.lines.find((line) => line.line === "PTET-OOS-ADD")).toBeUndefined();

    const nonresident = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "MD",
      w2s: [{ id: "w1", owner: "primary", employer: "Beltway Co", state: "MD", box1WagesCents: 15_000_000, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "Chesapeake LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [{ state: "MD", entityPtetPaidCents: 1_000_000, ownerCreditCents: 0 }],
        },
      ],
      partYearStates: [
        { state: "MD", residency: "full_year" },
        { state: "DC", residency: "nonresident", stateSourceIncomeCents: 5_000_000 },
      ],
    });
    const dcNr = nonresident.stateReturns?.find((r) => r.code === "DC");
    expect(dcNr?.formName).toBe("Form D-40B (Nonresident Refund Request)");
    expect(dcNr?.totalTaxCents).toBe(0);
    expect(dcNr?.outOfStatePtetAddbackCents).toBeUndefined();

    const nonOverlap = calculateReturn({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DC",
      w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "Empire LP",
          entityType: "P",
          nonpassiveIncomeCents: 20_000_000,
          ptetElections: [{ state: "NY", entityPtetPaidCents: 2_000_000, ownerCreditCents: 0 }],
        },
      ],
      partYearStates: [
        { state: "DC", residency: "part_year", stateSourceIncomeCents: 13_000_000 },
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 13_000_000 },
      ],
    });
    const dcNonOverlap = nonOverlap.stateReturns?.find((r) => r.code === "DC");
    expect(dcNonOverlap?.otherStateTaxCreditCents).toBe(0);
    expect(dcNonOverlap?.outOfStatePtetAddbackCents).toBeUndefined();
    expect(dcNonOverlap?.lines.find((line) => line.line === "PTET-OOS-ADD")).toBeUndefined();
  });

  it("includes confirmed MD PTET add-back in part-year DC taxable income for both source-income and ratio inputs", () => {
    const makePartYearDraft = (mdPtetCents: number, mode: "source" | "ratio"): TaxReturnInputDraft => ({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DC",
      w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "Chesapeake LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: mdPtetCents > 0 ? [{ state: "MD", entityPtetPaidCents: mdPtetCents, ownerCreditCents: 0 }] : [],
        },
      ],
      partYearStates: [
        {
          state: "DC",
          residency: "part_year",
          residentDays: 182,
          ...(mode === "source" ? { stateSourceIncomeCents: 14_700_000 } : { apportionmentRatio: 0.5 }),
          otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 10_000_000 }],
        },
        { state: "MD", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    });

    const sourceBase = calculateReturn(makePartYearDraft(0, "source")).stateReturns?.find((r) => r.code === "DC");
    const sourceWith = calculateReturn(makePartYearDraft(1_000_000, "source")).stateReturns?.find((r) => r.code === "DC");
    expect(sourceWith?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
    expect((sourceWith?.taxableIncomeCents ?? 0) - (sourceBase?.taxableIncomeCents ?? 0)).toBe(1_000_000);
    expect((sourceWith?.apportionedTaxBeforeCreditsCents ?? 0) - (sourceBase?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(85_000);
    expect(sourceWith?.lines.find((line) => line.line === "Line 8")?.amountCents).toBe(15_700_000);
    expect(sourceWith?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(1_000_000);
    expect(sourceWith?.outOfStatePtetAddbackCents).toBe(1_000_000);

    const ratioBase = calculateReturn(makePartYearDraft(0, "ratio")).stateReturns?.find((r) => r.code === "DC");
    const ratioWith = calculateReturn(makePartYearDraft(1_000_000, "ratio")).stateReturns?.find((r) => r.code === "DC");
    expect(ratioWith?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
    expect((ratioWith?.taxableIncomeCents ?? 0) - (ratioBase?.taxableIncomeCents ?? 0)).toBe(500_000);
    expect((ratioWith?.apportionedTaxBeforeCreditsCents ?? 0) - (ratioBase?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(42_500);
    expect(ratioWith?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(500_000);
    expect(ratioWith?.outOfStatePtetAddbackCents).toBe(500_000);
  });

  it("attributes spouse-owned MD PTET add-back to spouse in DC combined-separate calculation", () => {
    const makeJointDraft = (owner: "primary" | "spouse", mdPtetCents: number): TaxReturnInputDraft => ({
      taxYear: 2026,
      filingStatus: "mfj",
      roundingMode: "cents",
      state: "DC",
      w2s: [
        { id: "w1", owner: "primary", employer: "Primary Co", state: "DC", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 },
        { id: "w2", owner: "spouse", employer: "Spouse Co", state: "DC", box1WagesCents: 16_000_000, box2FedWithheldCents: 0 },
      ],
      k1s: [
        {
          entityName: "Chesapeake LP",
          entityType: "P",
          owner,
          nonpassiveIncomeCents: 5_000_000,
          ptetElections: mdPtetCents > 0 ? [{ state: "MD", entityPtetPaidCents: mdPtetCents, ownerCreditCents: 0 }] : [],
        },
      ],
      partYearStates: [
        { state: "DC", residency: "full_year", otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 5_000_000 }] },
        { state: "MD", residency: "nonresident", stateSourceIncomeCents: 5_000_000 },
      ],
    });
    const base = calculateReturn(makeJointDraft("spouse", 0)).stateReturns?.find((r) => r.code === "DC");
    const spousePtet = calculateReturn(makeJointDraft("spouse", 1_000_000)).stateReturns?.find((r) => r.code === "DC");
    const primaryPtet = calculateReturn(makeJointDraft("primary", 1_000_000)).stateReturns?.find((r) => r.code === "DC");
    expect((spousePtet?.apportionedTaxBeforeCreditsCents ?? 0) - (base?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(85_000);
    expect((primaryPtet?.apportionedTaxBeforeCreditsCents ?? 0) - (base?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(92_500);
  });

  it("wires full-year DC PTET add-back into Form D-40 Line 6/7/15/16 totals and reconciler", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DC",
      w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: 25_000_000, box2FedWithheldCents: 0 }],
      k1s: [
        {
          entityName: "Chesapeake LP",
          entityType: "P",
          nonpassiveIncomeCents: 10_000_000,
          ptetElections: [{ state: "MD", entityPtetPaidCents: 1_000_000, ownerCreditCents: 0 }],
        },
      ],
      partYearStates: [
        { state: "DC", residency: "full_year", otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 10_000_000 }] },
        { state: "MD", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
      ],
    };
    const result = calculateReturn(draft);
    const plan = planStatePdfExports(draft, result).find((p) => p.code === "DC");
    const spec = plan?.specs[0];
    expect(spec?.key).toBe("dc_d40");
    if (!plan || !spec) return;
    const mapped = mapDcD40Fields(draft, plan.stateReturn, result);
    expect(mapped.text[DC_D40_FIELDS.federalAgi]).toBe("350000");
    expect(mapped.text[DC_D40_FIELDS.additionsOther]).toBe("10000");
    expect(mapped.text[DC_D40_FIELDS.additionsTotal]).toBe("360000");
    expect(mapped.text[DC_D40_FIELDS.subtractionsTotal]).toBe("0");
    expect(mapped.text[DC_D40_FIELDS.dcAgi]).toBe("360000");
    expect(() =>
      reconcileStateReadback(
        spec,
        { text: mapped.text, checkboxes: mapped.checkboxes, radios: mapped.radios ?? {}, warnings: mapped.warnings },
        draft,
        plan.stateReturn,
        result,
        plan.residency,
      ),
    ).not.toThrow();
    expect(() =>
      reconcileStateReadback(
        spec,
        {
          text: { ...mapped.text, [DC_D40_FIELDS.additionsOther]: "0", [DC_D40_FIELDS.additionsTotal]: "350000" },
          checkboxes: mapped.checkboxes,
          radios: mapped.radios ?? {},
          warnings: mapped.warnings,
        },
        draft,
        plan.stateReturn,
        result,
        plan.residency,
      ),
    ).toThrow();
  });

  it("does not report false D-40 Line 6 additions for negative federal AGI with no PTET add-back", () => {
    const fullYearDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DC",
      scheduleCNetProfitCents: -500_000,
    };
    const fullYearResult = calculateReturn(fullYearDraft);
    expect(fullYearResult.federal.agiCents).toBe(-500_000);
    const fullYearPlan = planStatePdfExports(fullYearDraft, fullYearResult).find((p) => p.code === "DC");
    const fullYearSpec = fullYearPlan?.specs[0];
    expect(fullYearSpec?.key).toBe("dc_d40");
    if (!fullYearPlan || !fullYearSpec) return;
    const fullYearMapped = mapDcD40Fields(fullYearDraft, fullYearPlan.stateReturn, fullYearResult);
    expect(fullYearMapped.text[DC_D40_FIELDS.federalAgi]).toBe("-5000");
    expect(fullYearMapped.text[DC_D40_FIELDS.additionsOther]).toBe("0");
    expect(fullYearMapped.text[DC_D40_FIELDS.additionsTotal]).toBe("-5000");
    expect(fullYearMapped.text[DC_D40_FIELDS.subtractionsTotal]).toBe("0");
    expect(fullYearMapped.text[DC_D40_FIELDS.dcAgi]).toBe("0");
    expect(fullYearMapped.warnings.some((w) => w.startsWith("DC_SCHEDULE_I_REQUIRED:"))).toBe(false);
    expect(() =>
      reconcileStateReadback(
        fullYearSpec,
        {
          text: fullYearMapped.text,
          checkboxes: fullYearMapped.checkboxes,
          radios: fullYearMapped.radios ?? {},
          warnings: fullYearMapped.warnings,
        },
        fullYearDraft,
        fullYearPlan.stateReturn,
        fullYearResult,
        fullYearPlan.residency,
      ),
    ).not.toThrow();

    const partYearDraft: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "DC",
      scheduleCNetProfitCents: -500_000,
      partYearStates: [{ state: "DC", residency: "part_year", residentDays: 182, stateSourceIncomeCents: 0 }],
    };
    const partYearResult = calculateReturn(partYearDraft);
    expect(partYearResult.federal.agiCents).toBe(-500_000);
    const partYearPlan = planStatePdfExports(partYearDraft, partYearResult).find((p) => p.code === "DC");
    const partYearSpec = partYearPlan?.specs[0];
    expect(partYearSpec?.key).toBe("dc_d40");
    if (!partYearPlan || !partYearSpec) return;
    const partYearMapped = mapDcD40FieldsPyNr(partYearDraft, partYearPlan.stateReturn, partYearResult, partYearPlan.residency);
    expect(partYearMapped.text[DC_D40_FIELDS.federalAgi]).toBe("-5000");
    expect(partYearMapped.text[DC_D40_FIELDS.additionsOther]).toBe("0");
    expect(partYearMapped.text[DC_D40_FIELDS.additionsTotal]).toBe("-5000");
    expect(partYearMapped.text[DC_D40_FIELDS.subtractionsTotal]).toBe("0");
    expect(partYearMapped.text[DC_D40_FIELDS.dcAgi]).toBe("0");
    expect(partYearMapped.warnings.some((w) => w.startsWith("DC_SCHEDULE_I_REQUIRED:"))).toBe(false);
    expect(partYearMapped.warnings.some((w) => w.startsWith("DC_PY_SOURCE_EXCEEDS_FEDERAL_AGI:"))).toBe(false);
    expect(() =>
      reconcileStateReadback(
        partYearSpec,
        {
          text: partYearMapped.text,
          checkboxes: partYearMapped.checkboxes,
          radios: partYearMapped.radios ?? {},
          warnings: partYearMapped.warnings,
        },
        partYearDraft,
        partYearPlan.stateReturn,
        partYearResult,
        partYearPlan.residency,
      ),
    ).not.toThrow();
  });
});

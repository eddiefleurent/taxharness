import { describe, expect, it } from "vitest";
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

  it("keeps zero PTET add-back for single-state TY2026 DC returns without OSTC, Form D-40B nonresidents, and Pass 2 OSTC rollback", () => {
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

    const rollback = calculateReturn({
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
        { state: "DC", residency: "part_year", stateSourceIncomeCents: 14_700_000 },
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 14_700_000 },
      ],
    });
    const dcRollback = rollback.stateReturns?.find((r) => r.code === "DC");
    expect(dcRollback?.otherStateTaxCreditCents).toBe(0);
    expect(dcRollback?.outOfStatePtetAddbackCents).toBeUndefined();
    expect(dcRollback?.lines.find((line) => line.line === "PTET-OOS-ADD")).toBeUndefined();
  });
});

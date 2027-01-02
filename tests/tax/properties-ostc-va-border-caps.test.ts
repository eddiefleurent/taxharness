import { describe, expect, it } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { oracleProportionalTax } from "../helpers/properties-multistate-other-state-credit-helpers.js";

describe("Virginia border-state OSTC guard edge cases", () => {
  it("preserves the 100% Virginia border-state cap for valid border-only wage, Schedule C, 1099-NEC, and MFS returns", () => {
    const scenarios: readonly { label: string; draft: TaxReturnInputDraft }[] = [
      {
        label: "border W-2 plus border-sourced scalar Schedule C",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          scheduleCNetProfitCents: 4_000_000,
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "pure border-state 1099-NEC with business expenses",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [],
          form1099Necs: [{ id: "nec", payer: "NC Client", state: "NC", box1NonemployeeCompensationCents: 10_000_000 }],
          scheduleCExpensesCents: 1_000_000,
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 9_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 380_000,
            },
          ],
        },
      },
      {
        label: "pure border-state Schedule C business record",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [],
          scheduleCBusinesses: [
            {
              id: "biz-nc",
              owner: "primary",
              businessName: "Border Studio",
              businessCityStateZip: "Charlotte, NC 28202",
              grossReceiptsCents: 10_000_000,
            },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "pure border-state Schedule C business record without comma",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [],
          scheduleCBusinesses: [
            {
              id: "biz-nc-nocomma",
              owner: "primary",
              businessName: "Border Studio",
              businessCityStateZip: "Charlotte NC 28202",
              grossReceiptsCents: 10_000_000,
            },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "pure border-state Schedule C business record with PO Box and multiple commas",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [],
          scheduleCBusinesses: [
            {
              id: "biz-nc-pobox",
              owner: "primary",
              businessName: "Border Studio",
              businessCityStateZip: "Charlotte, PO Box 5, NC 28202",
              grossReceiptsCents: 10_000_000,
            },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "MFS primary border W-2 ignoring excluded spouse VA W-2",
        draft: {
          taxYear: 2025,
          filingStatus: "mfs",
          roundingMode: "cents",
          state: "VA",
          w2s: [
            { id: "w-p", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 },
            { id: "w-s", owner: "spouse", employer: "VA Co", state: "VA", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
    ];
    for (const { label, draft } of scenarios) {
      const result = calculateReturn(draft);
      const va = result.stateReturns!.find((r) => r.code === "VA")!;
      const paid = draft.partYearStates![1]!.actualOtherStateTaxPaidCents!;
      expect(va.otherStateTaxCredits, label).toHaveLength(1);
      expect(va.otherStateTaxCredits[0]!.overlapRatio, label).toBe(1);
      expect(va.otherStateTaxCreditCents, label).toBe(Math.min(paid, va.apportionedTaxBeforeCreditsCents));
      expect(result.invariants, label).toEqual([]);
    }
  });

  it("rejects Virginia border-state 100% cap for VA Schedule C, non-border 1099-NEC, passive income, masked gambling, and zero double-taxed income", () => {
    const disqualified: readonly { label: string; draft: TaxReturnInputDraft }[] = [
      {
        label: "VA-sourced Schedule C business address even with full stateSourceIncomeCents",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          scheduleCBusinesses: [
            {
              id: "biz-va",
              owner: "primary",
              businessName: "VA Consulting",
              businessCityStateZip: "Richmond, VA 23219",
              grossReceiptsCents: 4_000_000,
            },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "VA-sourced Schedule C business address without comma even with full stateSourceIncomeCents",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          scheduleCBusinesses: [
            {
              id: "biz-va-nocomma",
              owner: "primary",
              businessName: "VA Consulting",
              businessCityStateZip: "Richmond VA 23219",
              grossReceiptsCents: 4_000_000,
            },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "Puerto Rico Schedule C business address even with full stateSourceIncomeCents",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          scheduleCBusinesses: [
            {
              id: "biz-pr",
              owner: "primary",
              businessName: "Island Consulting",
              businessCityStateZip: "San Juan, PR 00901",
              grossReceiptsCents: 4_000_000,
            },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "tax-exempt municipal bond interest on 1099-INT",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "muni", payer: "Muni Bond", box1InterestCents: 0, box8TaxExemptInterestCents: 500_000 }],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "unattributed 1099-NEC missing state",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
          form1099Necs: [{ id: "nec", payer: "Client", box1NonemployeeCompensationCents: 4_000_000 }],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 6_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "U.S. Treasury interest on 1099-INT",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: 500_000 }],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "capital gain lot",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          capitalLots: [
            {
              id: "lot1",
              source: "1099-b",
              broker: "Synthetic Broker",
              description: "Stock",
              dateAcquired: "2020-01-01",
              dateSold: "2025-06-01",
              proceedsCents: 2_000_000,
              costBasisCents: 1_000_000,
              term: "long",
            },
          ],
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
      {
        label: "gambling winnings masked by offsetting Schedule C loss",
        draft: {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          state: "VA",
          w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
          gamblingWinningsCents: 1_000_000,
          scheduleCNetProfitCents: -1_000_000,
          partYearStates: [
            { state: "VA", residency: "full_year" },
            {
              state: "NC",
              residency: "nonresident",
              stateSourceIncomeCents: 10_000_000,
              doubleTaxedIncomeCents: 5_000_000,
              actualOtherStateTaxPaidCents: 420_000,
            },
          ],
        },
      },
    ];
    for (const { label, draft } of disqualified) {
      const result = calculateReturn(draft);
      const va = result.stateReturns!.find((r) => r.code === "VA")!;
      const doubleTaxed = draft.partYearStates![1]!.doubleTaxedIncomeCents!;
      const paid = draft.partYearStates![1]!.actualOtherStateTaxPaidCents!;
      const propCap = oracleProportionalTax(va.apportionedTaxBeforeCreditsCents, doubleTaxed, va.taxableIncomeCents, "cents", 1_000n);
      const minCap = oracleProportionalTax(va.apportionedTaxBeforeCreditsCents, 1, 1_000, "cents");
      expect(va.otherStateTaxCreditCents, label).toBe(Math.min(Math.max(propCap, minCap), paid, va.apportionedTaxBeforeCreditsCents));
      expect(va.otherStateTaxCredits[0]!.overlapRatio, label).toBeLessThan(1);
      expect(result.invariants, label).toEqual([]);
    }

    const zeroDoubleTaxed = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "VA",
      w2s: [{ id: "w", owner: "primary", employer: "NC Co", state: "NC", box1WagesCents: 10_000_000, box2FedWithheldCents: 0 }],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        {
          state: "NC",
          residency: "nonresident",
          stateSourceIncomeCents: 10_000_000,
          doubleTaxedIncomeCents: 0,
          actualOtherStateTaxPaidCents: 300_000,
        },
      ],
    });
    expect(zeroDoubleTaxed.stateReturns!.find((r) => r.code === "VA")!.otherStateTaxCreditCents).toBe(0);
    expect(zeroDoubleTaxed.invariants).toEqual([]);
  });
});

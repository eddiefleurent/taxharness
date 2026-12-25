import { describe, expect, it } from "vitest";
import { FILING_STATUSES, TAX_YEARS, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { oracleProportionalTax, roundLineCents } from "../helpers/properties-multistate-other-state-credit-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

const IN_STATUTORY_RATES: Readonly<Record<(typeof TAX_YEARS)[number], bigint>> = {
  2022: 32_300n,
  2023: 31_500n,
  2024: 30_500n,
  2025: 30_000n,
  2026: 29_500n,
};

function oracleInFlatTax(incomeCents: number, rateMillionths: bigint, mode: "cents" | "wholeDollar"): number {
  if (incomeCents <= 0) return 0;
  const num = BigInt(incomeCents) * rateMillionths;
  const den = 1_000_000n;
  if (mode === "wholeDollar") return Number(((num + (den * 100n) / 2n) / (den * 100n)) * 100n);
  return Number((num + den / 2n) / den);
}

describe("Indiana multi-state flat-rate OSTC ledger and Virginia border-state guard edge cases", () => {
  it("enforces the Indiana multi-state aggregate flat-rate ledger across 2022-2026 without crediting county tax", () => {
    runProperty({
      name: "IN multi-state aggregate flat-rate ledger across 2022-2026",
      runs: 80,
      baseSeed: 0x494e_4d53,
      generate: (rng) => {
        const wagesCents = rng.cents(60_000, 240_000);
        const equalAmounts = rng.bool(0.3);
        const caDoubleTaxed = rng.int(1_000_000, wagesCents);
        const nyDoubleTaxed = equalAmounts ? caDoubleTaxed : rng.int(1_000_000, wagesCents);
        return {
          taxYear: rng.pick(TAX_YEARS),
          filingStatus: rng.pick(FILING_STATUSES),
          roundingMode: rng.pick(["cents", "wholeDollar"] as const),
          withCounty: rng.bool(0.5),
          wagesCents,
          caDoubleTaxed,
          nyDoubleTaxed,
          caPaid: rng.cents(500, 10_000),
          nyPaid: rng.cents(500, 10_000),
        };
      },
      check: (c) => {
        const result = calculateReturn({
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          state: "IN",
          ...(c.withCounty ? { inCounty: "Marion" } : {}),
          w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "IN", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
          partYearStates: [
            { state: "IN", residency: "full_year" },
            {
              state: "CA",
              residency: "nonresident",
              stateSourceIncomeCents: c.caDoubleTaxed,
              doubleTaxedIncomeCents: c.caDoubleTaxed,
              actualOtherStateTaxPaidCents: c.caPaid,
            },
            {
              state: "NY",
              residency: "nonresident",
              stateSourceIncomeCents: c.nyDoubleTaxed,
              doubleTaxedIncomeCents: c.nyDoubleTaxed,
              actualOtherStateTaxPaidCents: c.nyPaid,
            },
          ],
        });
        const inRow = result.stateReturns!.find((r) => r.code === "IN")!;
        const stateTaxOnly = inRow.ostcEligibleTaxCents ?? inRow.apportionedTaxBeforeCreditsCents;
        const rate = IN_STATUTORY_RATES[c.taxYear];
        const totalFlatCap = oracleInFlatTax(inRow.taxableIncomeCents, rate, c.roundingMode);
        const caQual = Math.min(c.caDoubleTaxed, inRow.taxableIncomeCents);
        const nyQual = Math.min(c.nyDoubleTaxed, inRow.taxableIncomeCents);
        const caCap = oracleInFlatTax(caQual, rate, c.roundingMode);
        const nyCap = oracleInFlatTax(nyQual, rate, c.roundingMode);
        const caPaid = roundLineCents(c.caPaid, c.roundingMode);
        const nyPaid = roundLineCents(c.nyPaid, c.roundingMode);
        const expectedCa = Math.min(caCap, caPaid, stateTaxOnly, totalFlatCap);
        const expectedNy = Math.min(nyCap, nyPaid, stateTaxOnly - expectedCa, totalFlatCap - expectedCa);

        expect(inRow.otherStateTaxCreditCents).toBe(expectedCa + expectedNy);
        expect(inRow.otherStateTaxCreditCents).toBeLessThanOrEqual(stateTaxOnly);
        expect(inRow.otherStateTaxCreditCents).toBeLessThanOrEqual(totalFlatCap);
        expect(result.invariants).toEqual([]);
      },
    });
  });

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

  it("preserves MD/VA reciprocal wage exemption when tax-exempt municipal interest is present with only an apportionment ratio", () => {
    const cases: readonly { label: string; extra: Partial<TaxReturnInputDraft> }[] = [
      {
        label: "1099-INT box 8 tax-exempt municipal interest",
        extra: { form1099Ints: [{ id: "muni", payer: "Muni Fund", box1InterestCents: 0, box8TaxExemptInterestCents: 500_000 }] },
      },
      {
        label: "1099-DIV exempt-interest dividends",
        extra: {
          form1099Divs: [{ id: "muni-div", payer: "Muni ETF", box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: 500_000 }],
        },
      },
    ];
    for (const { label, extra } of cases) {
      const result = calculateReturn({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "VA",
        w2s: [
          {
            id: "w-md",
            owner: "primary",
            employer: "Maryland Co",
            state: "MD",
            box1WagesCents: 8_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 320_000,
          },
        ],
        ...extra,
        partYearStates: [
          { state: "VA", residency: "full_year" },
          { state: "MD", residency: "nonresident", apportionmentRatio: 1 },
        ],
      });
      const va = result.stateReturns!.find((r) => r.code === "VA")!;
      const md = result.stateReturns!.find((r) => r.code === "MD")!;
      expect(md.taxableIncomeCents, label).toBe(0);
      expect(md.totalTaxCents, label).toBe(0);
      expect(md.refundCents, label).toBe(320_000);
      expect(va.otherStateTaxCreditCents, label).toBe(0);
      expect(result.invariants, label).toEqual([]);
    }
  });
});

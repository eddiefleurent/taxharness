import { describe, expect, it } from "vitest";
import { azDeductionDetails } from "../../src/export/states/co-az-md-in-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { stateItemizedDeductionCents } from "../../src/tax/states/brackets.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";
import { runProperty } from "../helpers/property-harness.js";

describe("State itemized deduction federal Schedule A unification", () => {
  it("matches statutory 2025 NY and MD tax outcomes for investment interest, capped charity, and conservation easements", () => {
    const invBase: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 200_000_00, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 60_000_00 }],
      scheduleA: { investmentInterest: { expensesCents: 50_000_00 }, mortgageInterestCents: 20_000_00, realEstateTaxesCents: 10_000_00 },
    };
    expect(calculateReturn({ ...invBase, state: "NY" }).state?.totalTaxCents).toBe(1_200_000);
    expect(calculateReturn({ ...invBase, state: "MD" }).state?.totalTaxCents).toBe(915_750);

    const mdHighCharity = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MD",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 0 }],
      scheduleA: { charitableCashCents: 90_000_00 },
    });
    expect(mdHighCharity.state?.totalTaxCents).toBe(169_700);

    const mdEasement = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "MD",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 180_000_00, box2FedWithheldCents: 0 }],
      scheduleA: { conservationEasement: { fairMarketValueCents: 50_000_00 } },
    });
    expect(mdEasement.state?.totalTaxCents).toBe(621_000);
  });

  it("includes investment interest by default, honors opt-out, and enforces IRC 170(b) caps in stateItemizedDeductionCents", () => {
    runProperty({
      name: "stateItemizedDeductionCents investment interest and charity cap invariants",
      runs: 50,
      baseSeed: 9101,
      generate: (r) => ({
        agiDollars: r.int(50_000, 200_000),
        invInterestDollars: r.int(1_000, 40_000),
        excessCashDollars: r.int(5_000, 40_000),
        easementDollars: r.int(5_000, 20_000),
      }),
      check: (g) => {
        const agiCents = g.agiDollars * 100;
        const invCents = g.invInterestDollars * 100;
        const cashCapCents = Math.round(agiCents * 0.6);
        const easementCents = g.easementDollars * 100;
        const input = TaxReturnInputSchema.parse({
          state: "MD",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          scheduleA: { investmentInterest: { expensesCents: invCents }, charitableCashCents: cashCapCents + g.excessCashDollars * 100 },
        });
        const withInv = stateItemizedDeductionCents(input, agiCents);
        const withoutInv = stateItemizedDeductionCents(input, agiCents, { includeInvestmentInterest: false });
        expect(withInv - withoutInv).toBe(invCents);
        expect(withoutInv).toBe(cashCapCents);

        const easementInput = TaxReturnInputSchema.parse({
          state: "MD",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          scheduleA: { conservationEasement: { fairMarketValueCents: easementCents } },
        });
        const expectedEasement = Math.min(easementCents, Math.round(agiCents * 0.5));
        expect(stateItemizedDeductionCents(easementInput, agiCents)).toBe(expectedEasement);
      },
    });
  });

  it("enforces ME and OK caps, NC and KS exclusions, and DC and HI phaseout exemptions for investment interest", () => {
    runProperty({
      name: "jurisdiction investment interest caps, exclusions, and phaseout exemptions",
      runs: 30,
      baseSeed: 9102,
      generate: (r) => ({
        wagesDollars: r.int(220_000, 320_000),
        invDollars: r.int(10_000, 40_000),
        mortgageDollars: r.int(20_000, 35_000),
      }),
      check: (g) => {
        const makeDraft = (state: "ME" | "OK" | "NC" | "KS" | "DC" | "HI", invDollars: number): TaxReturnInputDraft => ({
          state,
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesDollars * 100, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: (g.invDollars + 10_000) * 100 }],
          scheduleA: {
            mortgageInterestCents: g.mortgageDollars * 100,
            ...(invDollars > 0 ? { investmentInterest: { expensesCents: invDollars * 100 } } : {}),
          },
        });

        expect(calculateReturn(makeDraft("NC", g.invDollars)).state?.totalTaxCents).toBe(
          calculateReturn(makeDraft("NC", 0)).state?.totalTaxCents,
        );
        expect(calculateReturn(makeDraft("KS", g.invDollars)).state?.totalTaxCents).toBe(
          calculateReturn(makeDraft("KS", 0)).state?.totalTaxCents,
        );

        expect(calculateReturn(makeDraft("OK", g.invDollars)).state?.totalTaxCents).toBe(
          calculateReturn(makeDraft("OK", 0)).state?.totalTaxCents,
        );

        const meWith = calculateReturn({
          ...makeDraft("ME", g.invDollars),
          scheduleA: { mortgageInterestCents: 40_000_00, investmentInterest: { expensesCents: g.invDollars * 100 } },
        });
        const meWithout = calculateReturn({ ...makeDraft("ME", 0), scheduleA: { mortgageInterestCents: 40_000_00 } });
        expect(meWith.state?.totalTaxCents).toBe(meWithout.state?.totalTaxCents);

        const dcWith = calculateReturn(makeDraft("DC", g.invDollars));
        const dcWithout = calculateReturn(makeDraft("DC", 0));
        expect(dcWith.state?.taxableIncomeCents).toBe(dcWithout.state!.taxableIncomeCents - g.invDollars * 100);

        const hiWith = calculateReturn(makeDraft("HI", g.invDollars));
        const hiWithout = calculateReturn(makeDraft("HI", 0));
        expect(hiWith.state?.taxableIncomeCents).toBe(hiWithout.state!.taxableIncomeCents - g.invDollars * 100);
      },
    });
  });

  it("enforces IRC 170(b) charitable caps and conservation easements across NY, KY, OR, MA, VT, WI, and MN", () => {
    const customStates = ["NY", "KY", "OR", "MA", "VT", "WI", "MN"] as const;
    runProperty({
      name: "custom state modules charitable cap and conservation easement flow",
      runs: 25,
      baseSeed: 9103,
      generate: (r) => ({
        wagesDollars: r.int(80_000, 140_000),
        excessCharityDollars: r.int(10_000, 40_000),
        easementDollars: r.int(20_000, 35_000),
      }),
      check: (g) => {
        const capCents = Math.round(g.wagesDollars * 100 * 0.6);
        for (const state of customStates) {
          const atCap = calculateReturn({
            state,
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesDollars * 100, box2FedWithheldCents: 0 }],
            scheduleA: { charitableCashCents: capCents },
          });
          const aboveCap = calculateReturn({
            state,
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesDollars * 100, box2FedWithheldCents: 0 }],
            scheduleA: { charitableCashCents: capCents + g.excessCharityDollars * 100 },
          });
          expect(aboveCap.state?.totalTaxCents).toBe(atCap.state?.totalTaxCents);

          const noEasement = calculateReturn({
            state,
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesDollars * 100, box2FedWithheldCents: 0 }],
            scheduleA: { mortgageInterestCents: 15_000_00 },
          });
          const withEasement = calculateReturn({
            state,
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesDollars * 100, box2FedWithheldCents: 0 }],
            scheduleA: { mortgageInterestCents: 15_000_00, conservationEasement: { fairMarketValueCents: g.easementDollars * 100 } },
          });
          expect(withEasement.state!.totalTaxCents).toBeLessThan(noEasement.state!.totalTaxCents);
        }
      },
    });
  });

  it("preserves MN 2026 1% AGI charitable floor while including conservation easements and keeps AZ export consistent", () => {
    const mn2026Base = calculateReturn({
      state: "MN",
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 0 }],
      scheduleA: { mortgageInterestCents: 25_000_00 },
    });
    const mn2026BelowFloor = calculateReturn({
      state: "MN",
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 0 }],
      scheduleA: { mortgageInterestCents: 25_000_00, charitableCashCents: 900_00 },
    });
    const mn2026WithEasement = calculateReturn({
      state: "MN",
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 0 }],
      scheduleA: { mortgageInterestCents: 25_000_00, conservationEasement: { fairMarketValueCents: 20_000_00 } },
    });
    expect(mn2026BelowFloor.state?.taxableIncomeCents).toBe(mn2026Base.state?.taxableIncomeCents);
    expect(mn2026WithEasement.state?.taxableIncomeCents).toBe(mn2026Base.state!.taxableIncomeCents - 19_000_00);

    const azDraft: TaxReturnInputDraft = {
      state: "AZ",
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 0 }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 30_000_00 }],
      scheduleA: { investmentInterest: { expensesCents: 25_000_00 }, charitableCashCents: 90_000_00 },
    };
    const azResult = calculateReturn(azDraft);
    const details = azDeductionDetails(azDraft, azResult);
    expect(details.usingItemized).toBe(true);
    expect(details.azItemized).toBe(25_000_00 + Math.round(130_000_00 * 0.6));
  });

  it("deducts net-investment-income-capped interest entered without a Schedule A while federal takes the standard deduction", () => {
    runProperty({
      name: "state investment interest is independent of the federal deduction choice and entry field",
      runs: 12,
      baseSeed: 9104,
      generate: (r) => ({
        wagesDollars: r.int(70_000, 140_000),
        interestDollars: r.int(4_000, 9_000),
        expenseDollars: r.int(3_500, 12_000),
      }),
      check: (g) => {
        const draft = (state: (typeof CALCULATED_STATES)[number]): TaxReturnInputDraft => ({
          state,
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesDollars * 100, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: g.interestDollars * 100 }],
        });
        const expenseCents = g.expenseDollars * 100;
        const allowedDollars = Math.min(g.expenseDollars, g.interestDollars);
        const expectedTaxableCents = (g.wagesDollars + g.interestDollars - Math.max(3_250, allowedDollars)) * 100;
        const entries: Partial<TaxReturnInputDraft>[] = [
          { investmentInterestExpenseCents: expenseCents },
          { priorYearInvestmentInterestCarryforwardCents: expenseCents },
        ];
        for (const entry of entries) {
          const de = calculateReturn({ ...draft("DE"), ...entry });
          expect(de.federal.deductionUsed).toBe("standard");
          expect(de.state?.taxableIncomeCents).toBe(expectedTaxableCents);
        }
        const largeCents = 30_000_00 + expenseCents;
        for (const state of ["DE", "GA"] as const) {
          const large = calculateReturn({
            ...draft(state),
            form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 40_000_00 }],
            investmentInterestExpenseCents: largeCents,
          });
          expect(large.federal.deductionUsed).toBe("itemized");
          expect(large.state?.taxableIncomeCents).toBe(g.wagesDollars * 100 + 40_000_00 - Math.min(largeCents, 40_000_00));
        }
        const azDraft = {
          ...draft("AZ"),
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 30_000_00 }],
          investmentInterestExpenseCents: expenseCents + 20_000_00,
        };
        const azDetails = azDeductionDetails(azDraft, calculateReturn(azDraft));
        expect(azDetails.azItemized).toBe(Math.min(expenseCents + 20_000_00, 30_000_00));
        for (const state of CALCULATED_STATES) {
          const topLevel = calculateReturn({ ...draft(state), investmentInterestExpenseCents: expenseCents });
          const nested = calculateReturn({ ...draft(state), scheduleA: { investmentInterest: { expensesCents: expenseCents } } });
          expect([state, topLevel.state?.totalTaxCents]).toEqual([state, nested.state?.totalTaxCents]);
        }
      },
    });
  });

  it("keeps non-itemizer gift benefits when investment interest is entered without a Schedule A", () => {
    runProperty({
      name: "MA and VT gift benefits survive top-level investment interest",
      runs: 12,
      baseSeed: 9105,
      generate: (r) => ({ wagesDollars: r.int(70_000, 140_000), interestDollars: r.int(5_000, 9_000), giftDollars: r.int(600, 1_000) }),
      check: (g) => {
        const draft = (state: "MA" | "VT" | "DE"): TaxReturnInputDraft => ({
          state,
          taxYear: 2026,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesDollars * 100, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: g.interestDollars * 100 }],
          investmentInterestExpenseCents: 5_000_00,
        });
        const giftCents = g.giftDollars * 100;
        const rates = { MA: 0.05, VT: 0.05 };
        for (const state of ["MA", "VT"] as const) {
          const without = calculateReturn(draft(state));
          const withGift = calculateReturn({ ...draft(state), obbbDeductions: { nonItemizerCharitableCashCents: giftCents } });
          expect(withGift.federal.deductionUsed).toBe("standard");
          const savedCents = (without.state?.totalTaxCents ?? 0) - (withGift.state?.totalTaxCents ?? 0);
          expect(savedCents).toBeGreaterThanOrEqual(Math.floor(giftCents * rates[state]) - 1);
        }
        const de = calculateReturn({ ...draft("DE"), obbbDeductions: { nonItemizerCharitableCashCents: giftCents } });
        expect(de.federal.deductionUsed).toBe("standard");
        expect(de.state?.taxableIncomeCents).toBe((g.wagesDollars + g.interestDollars - 5_000) * 100);
      },
    });
  });
});

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (amount: number): number => amount * 100;

function calc(draft: TaxReturnInputDraft) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  return { input, result, breaks: discoverEligibleTaxBreaks(input, result) };
}

function byId(breaks: EligibleTaxBreak[]): Map<string, EligibleTaxBreak> {
  return new Map(breaks.map((item) => [item.id, item]));
}

describe("Property: modeled tax-break discovery edge cases", () => {
  it("suppresses home_office when a Schedule C business already deducts homeOfficeCents", () => {
    fc.assert(
      fc.property(fc.integer({ min: 40_000, max: 150_000 }), fc.integer({ min: 500, max: 5_000 }), (gross, homeOfficeDollars) => {
        const withoutHomeOffice = calc({
          taxYear: 2025,
          filingStatus: "single",
          state: "TX",
          primaryAge: 40,
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          scheduleCBusinesses: [{ id: "b1", owner: "primary", businessName: "Studio", grossReceiptsCents: dollars(gross) }],
        });
        expect(byId(withoutHomeOffice.breaks).has("home_office")).toBe(true);

        const withBusinessHomeOffice = calc({
          taxYear: 2025,
          filingStatus: "single",
          state: "TX",
          primaryAge: 40,
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          scheduleCBusinesses: [
            {
              id: "b1",
              owner: "primary",
              businessName: "Studio",
              grossReceiptsCents: dollars(gross),
              homeOfficeCents: dollars(homeOfficeDollars),
            },
          ],
        });
        expect(withBusinessHomeOffice.result.federal.scheduleCNetProfitCents).toBeGreaterThan(0);
        expect(byId(withBusinessHomeOffice.breaks).has("home_office")).toBe(false);
      }),
      { numRuns: 10 },
    );

    const mfsSpouseBusinessHomeOffice = calc({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "TX",
      primaryAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      scheduleCBusinesses: [
        { id: "b1", owner: "primary", businessName: "Main", grossReceiptsCents: dollars(50_000) },
        { id: "b2", owner: "spouse", businessName: "Other", grossReceiptsCents: dollars(30_000), homeOfficeCents: dollars(1_200) },
      ],
    });
    expect(byId(mfsSpouseBusinessHomeOffice.breaks).has("home_office")).toBe(true);
  });

  it("prompts for explicit age 70.5 confirmation when an eligible filer with a traditional IRA distribution is age 70", () => {
    const iraForm = (owner: "primary" | "spouse", amountDollars: number) => ({
      id: `r-${owner}`,
      owner,
      payer: "Custodian",
      box1GrossDistributionCents: dollars(amountDollars),
      box2aTaxableAmountCents: dollars(amountDollars),
      box7DistributionCode: "7",
      iraSepSimple: true,
    });

    const single70Draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "TX",
      primaryAge: 70,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      form1099Rs: [iraForm("primary", 40_000)],
    };
    const single70 = calc(single70Draft);
    const single70Qcd = byId(single70.breaks).get("qcd");
    expect(single70Qcd?.inputField).toBe("qcd");
    expect(single70Qcd?.question).toContain("qcd.primary.age70HalfOrOlder: true");

    const withoutConfirm = calc({ ...single70Draft, qcd: { primary: { distributionCents: dollars(10_000) } } });
    expect(withoutConfirm.result.federal.individualBreaks?.qcd?.excludedQcdCents ?? 0).toBe(0);
    expect(withoutConfirm.result.federal.totalTaxCents).toBe(single70.result.federal.totalTaxCents);

    const withConfirm = calc({ ...single70Draft, qcd: { primary: { distributionCents: dollars(10_000), age70HalfOrOlder: true } } });
    expect(withConfirm.result.federal.individualBreaks?.qcd?.excludedQcdCents).toBe(dollars(10_000));
    expect(withConfirm.result.federal.totalTaxCents).toBeLessThan(single70.result.federal.totalTaxCents);
    expect(byId(withConfirm.breaks).has("qcd")).toBe(false);

    const single71 = calc({ ...single70Draft, primaryAge: 71 });
    expect(byId(single71.breaks).get("qcd")?.question).not.toContain("age70HalfOrOlder");

    const mfjSpouse70Draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 68,
      spouseAge: 70,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      form1099Rs: [iraForm("spouse", 70_000)],
    };
    const mfjSpouse70 = calc(mfjSpouse70Draft);
    const spouseQcd = byId(mfjSpouse70.breaks).get("qcd");
    expect(spouseQcd?.question).toContain("qcd.spouse.age70HalfOrOlder: true");
    expect(spouseQcd?.question).not.toContain("qcd.primary.age70HalfOrOlder");

    const mfjSpouseWithConfirm = calc({
      ...mfjSpouse70Draft,
      qcd: { spouse: { distributionCents: dollars(10_000), age70HalfOrOlder: true } },
    });
    expect(mfjSpouseWithConfirm.result.federal.individualBreaks?.qcd?.excludedQcdCents).toBe(dollars(10_000));
    expect(mfjSpouseWithConfirm.result.federal.totalTaxCents).toBeLessThan(mfjSpouse70.result.federal.totalTaxCents);

    const mfjBoth70 = calc({ ...mfjSpouse70Draft, primaryAge: 70, form1099Rs: [iraForm("primary", 25_000), iraForm("spouse", 35_000)] });
    const bothQcd = byId(mfjBoth70.breaks).get("qcd");
    expect(bothQcd?.question).toContain("qcd.primary.age70HalfOrOlder: true");
    expect(bothQcd?.question).toContain("qcd.spouse.age70HalfOrOlder: true");
  });

  it("instructs MFJ filers to set owner to spouse for spouse-only SEP retirement and home office deductions", () => {
    fc.assert(
      fc.property(fc.integer({ min: 40_000, max: 140_000 }), (profit) => {
        const baseDraft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "mfj",
          state: "TX",
          primaryAge: 42,
          spouseAge: 39,
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          scheduleCBusinesses: [{ id: "sb1", owner: "spouse", businessName: "Design", grossReceiptsCents: dollars(profit) }],
        };
        const base = calc(baseDraft);
        const map = byId(base.breaks);
        expect(map.get("se_retirement")?.inputField).toBe("seRetirement");
        expect(map.get("se_retirement")?.question).toContain('seRetirement.owner to "spouse"');
        expect(map.get("home_office")?.inputField).toBe("homeOffice");
        expect(map.get("home_office")?.question).toContain('homeOffice.owner to "spouse"');

        const ownerlessSep = calc({
          ...baseDraft,
          seRetirement: { planType: "sep_ira", employerContributionCents: dollars(5_000), employeeDeferralCents: 0 },
        });
        expect(ownerlessSep.result.federal.individualBreaks?.seRetirement?.deductionCents ?? 0).toBe(0);

        const spouseSep = calc({
          ...baseDraft,
          seRetirement: { planType: "sep_ira", owner: "spouse", employerContributionCents: dollars(5_000), employeeDeferralCents: 0 },
        });
        expect(spouseSep.result.federal.individualBreaks?.seRetirement?.deductionCents).toBe(dollars(5_000));
        expect(spouseSep.result.federal.totalTaxCents).toBeLessThan(base.result.federal.totalTaxCents);
        expect(byId(spouseSep.breaks).has("se_retirement")).toBe(false);

        const ownerlessHome = calc({ ...baseDraft, homeOffice: { method: "simplified", squareFeet: 200 } });
        expect(ownerlessHome.result.federal.individualBreaks?.form8829?.deductionCents ?? 0).toBe(0);

        const spouseHome = calc({ ...baseDraft, homeOffice: { method: "simplified", squareFeet: 200, owner: "spouse" } });
        expect(spouseHome.result.federal.individualBreaks?.form8829?.deductionCents).toBe(dollars(1_000));
        expect(spouseHome.result.federal.totalTaxCents).toBeLessThan(base.result.federal.totalTaxCents);
        expect(byId(spouseHome.breaks).has("home_office")).toBe(false);
      }),
      { numRuns: 10 },
    );
  });

  it("handles primary-loss plus spouse-profit MFJ Schedule C home office cap and spouse-only K-1 SE owner hint", () => {
    const lossAndProfit = calc({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 42,
      spouseAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      scheduleCBusinesses: [
        { id: "p1", owner: "primary", businessName: "Loss", grossReceiptsCents: dollars(1_000), suppliesCents: dollars(3_000) },
        { id: "s1", owner: "spouse", businessName: "Gain", grossReceiptsCents: dollars(2_500) },
      ],
    });
    const lossHome = byId(lossAndProfit.breaks).get("home_office");
    expect(lossHome?.question).toContain('homeOffice.owner to "spouse"');
    const lossHomeApplied = calc({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 42,
      spouseAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      scheduleCBusinesses: [
        { id: "p1", owner: "primary", businessName: "Loss", grossReceiptsCents: dollars(1_000), suppliesCents: dollars(3_000) },
        { id: "s1", owner: "spouse", businessName: "Gain", grossReceiptsCents: dollars(2_500) },
      ],
      homeOffice: { method: "simplified", squareFeet: 300, owner: "spouse" },
    });
    expect(lossHomeApplied.result.federal.individualBreaks?.form8829?.deductionCents).toBe(dollars(1_500));

    const spouseK1 = calc({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 42,
      spouseAge: 40,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      k1s: [
        {
          id: "k1",
          owner: "spouse",
          entityType: "P",
          entityName: "Partner Co",
          nonpassiveIncomeCents: dollars(60_000),
          selfEmploymentEarningsCents: dollars(60_000),
        },
      ],
    });
    expect(byId(spouseK1.breaks).get("se_retirement")?.question).toContain('seRetirement.owner to "spouse"');
    expect(byId(spouseK1.breaks).has("home_office")).toBe(false);
  });

  it("uses only the sole earning spouse's catch-up limit for SE retirement cap estimation", () => {
    const olderPrimary = calc({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 62,
      spouseAge: 35,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      scheduleCBusinesses: [{ id: "s1", owner: "spouse", businessName: "Solo", grossReceiptsCents: dollars(200_000) }],
    });
    const olderSpouse = calc({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "TX",
      primaryAge: 35,
      spouseAge: 62,
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      scheduleCBusinesses: [{ id: "s1", owner: "spouse", businessName: "Solo", grossReceiptsCents: dollars(200_000) }],
    });
    const primaryAgeBenefit = byId(olderPrimary.breaks).get("se_retirement")?.maxPotentialBenefitCents ?? 0;
    const spouseAgeBenefit = byId(olderSpouse.breaks).get("se_retirement")?.maxPotentialBenefitCents ?? 0;
    expect(spouseAgeBenefit).toBeGreaterThan(primaryAgeBenefit);
  });

  it("surfaces 2025 Oregon nonresident kicker through discovery without affecting non-OR returns", () => {
    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      partYearStates: [{ state: "OR", residency: "nonresident", apportionmentRatio: 0.5 }],
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: dollars(80_000), box2FedWithheldCents: 0 }],
    };
    const base = calc(baseDraft);
    const orBreak = byId(base.breaks).get("or_kicker_credit");
    expect(orBreak?.scope).toBe("OR");
    expect(orBreak?.inputField).toBe("or2024TaxLiabilityCents");
    expect(orBreak?.maxPotentialBenefitCents).toBeNull();

    const withKicker = calc({ ...baseDraft, or2024TaxLiabilityCents: dollars(5_000) });
    expect(byId(withKicker.breaks).has("or_kicker_credit")).toBe(false);
    const baseOr = base.result.stateReturns?.find((s) => s.code === "OR");
    const nextOr = withKicker.result.stateReturns?.find((s) => s.code === "OR");
    expect(baseOr?.status === "calculated" && nextOr?.status === "calculated").toBe(true);
    if (baseOr?.status === "calculated" && nextOr?.status === "calculated") {
      expect(baseOr.formName).toBe("Form OR-40-N");
      expect(nextOr.refundCents - nextOr.amountOwedCents).toBeGreaterThan(baseOr.refundCents - baseOr.amountOwedCents);
    }
  });
});

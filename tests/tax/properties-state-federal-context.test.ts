import { describe, expect, it } from "vitest";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import type { StateFederalContext, StateModule } from "../../src/tax/core/state-types.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { stateItemizedDeductionCents } from "../../src/tax/states/brackets.js";
import { runProperty } from "../helpers/property-harness.js";

describe("StateFederalContext plumbing and stateItemizedDeductionCents", () => {
  it("populates all new StateFederalContext fields from computed federal values", () => {
    runProperty({
      name: "StateFederalContext federal parity",
      runs: 40,
      baseSeed: 401,
      generate: (r) => ({
        wagesCents: r.int(3_000_000, 12_000_000),
        necCents: r.int(0, 2_000_000),
        tipsCents: r.int(0, 500_000),
        overtimeCents: r.int(0, 500_000),
        autoLoanCents: r.int(0, 300_000),
        educatorCents: r.int(0, 50_000),
        studentLoanCents: r.int(0, 300_000),
        careCents: r.int(0, 300_000),
        tuitionCents: r.int(0, 400_000),
        itemizedOtherCents: r.pick([0, 3_000_000] as const),
        sepCents: r.int(0, 1_000_000),
        healthCents: r.int(0, 1_000_000),
      }),
      check: (g) => {
        let captured: StateFederalContext | undefined;
        const probeModule: StateModule<"NC"> = {
          code: "NC",
          calculate: (_input, federal) => {
            captured = federal;
            return {
              state: {
                code: "NC",
                name: "North Carolina",
                status: "calculated",
                formName: "D-400",
                taxableIncomeCents: 0,
                totalTaxCents: 0,
                withholdingCents: 0,
                estimatedPaymentsCents: 0,
                refundCents: 0,
                amountOwedCents: 0,
                lines: [],
                warnings: [],
              },
              nc: null,
            };
          },
        };
        const draft: TaxReturnInputDraft = {
          state: "NC",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: g.wagesCents, box2FedWithheldCents: 0 }],
          form1099Necs: g.necCents > 0 ? [{ id: "n1", owner: "primary", payer: "Cli", box1NonemployeeCompensationCents: g.necCents }] : [],
          ...(g.sepCents > 0 ? { seRetirement: { planType: "sep_ira" as const, employerContributionCents: g.sepCents } } : {}),
          seHealthInsurance: {
            owner: "primary" as const,
            premiumsPaidCents: g.healthCents,
            employerSubsidizedPlanEligible: false,
            eligibleMonths: 12,
          },
          obbbDeductions: {
            qualifiedTipsCents: g.tipsCents,
            qualifiedOvertimeCents: g.overtimeCents,
            qualifiedAutoLoanInterestCents: g.autoLoanCents,
            primaryAge65OrOlder: true,
          },
          educatorExpenses: { primaryExpensesCents: g.educatorCents, primaryEligibleEducator: true },
          studentLoanInterest: { interestPaidCents: g.studentLoanCents, form1098EReceived: true },
          dependentCareQualifyingPersons: 1,
          dependentCareExpensesCents: g.careCents,
          form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: g.tuitionCents, meetsAotcEligibility: true }] },
          scheduleA: { otherItemizedCents: g.itemizedOtherCents },
        };
        const result = calculateReturnWithState(draft, () => probeModule);
        expect(captured === undefined).toBe(false);
        const fed = captured!;
        const f = result.federal;
        expect(fed.usedItemizedDeduction).toBe(f.deductionUsed === "itemized");
        expect(fed.seTaxCents).toBe(f.seTaxCents);
        expect(fed.additionalMedicareTaxCents).toBe(f.additionalMedicareTaxCents);
        expect(fed.educatorExpenseDeductionCents).toBe(f.individualBreaks?.educatorExpenses?.deductionCents ?? 0);
        expect(fed.studentLoanInterestDeductionCents).toBe(f.individualBreaks?.studentLoanInterest?.deductionCents ?? 0);
        expect(fed.hsaDeductionCents).toBe(f.hsa?.deductionCents ?? 0);
        expect(fed.tipDeductionCents).toBe(f.obbbDeductions?.tipsDeductionCents);
        expect(fed.overtimeDeductionCents).toBe(f.obbbDeductions?.overtimeDeductionCents);
        expect(fed.seniorDeductionCents).toBe(f.obbbDeductions?.seniorDeductionCents);
        expect(fed.obbbTotalDeductionCents).toBe(
          (f.obbbDeductions?.tipsDeductionCents ?? 0) +
            (f.obbbDeductions?.overtimeDeductionCents ?? 0) +
            (f.obbbDeductions?.seniorDeductionCents ?? 0) +
            (f.obbbDeductions?.autoLoanInterestDeductionCents ?? 0),
        );
        expect(fed.educationNonrefundableCreditCents).toBe(f.educationNonrefundableCreditCents);
        expect(fed.form2441CreditRatePercent).toBe(f.form2441?.applicableRatePercent);
        const seRet = f.individualBreaks?.seRetirement;
        expect(fed.primarySeRetirementDeductionCents).toBe(seRet?.owner === "primary" ? seRet.deductionCents : 0);
        expect(fed.spouseSeRetirementDeductionCents).toBe(seRet?.owner === "spouse" ? seRet.deductionCents : 0);
        const seHealth = f.individualBreaks?.seHealthInsurance;
        expect(fed.primarySeHealthInsuranceDeductionCents).toBe(seHealth?.owner === "primary" ? seHealth.deductionCents : 0);
        expect(fed.spouseSeHealthInsuranceDeductionCents).toBe(seHealth?.owner === "spouse" ? seHealth.deductionCents : 0);
        expect(fed.primaryDeductibleHalfSeTaxCents).toBeGreaterThanOrEqual(0);
        expect(fed.spouseDeductibleHalfSeTaxCents).toBeGreaterThanOrEqual(0);
        expect(fed.primaryTaxableNonIraPensionCents).toBe(0);
        expect(fed.spouseTaxableNonIraPensionCents).toBe(0);
        expect(fed.miscRoyaltiesCents).toBe(0);
      },
    });
  });

  it("excludes state/local taxes by default and respects medical floor and mortgage+property caps", () => {
    runProperty({
      name: "stateItemizedDeductionCents invariants",
      runs: 50,
      baseSeed: 402,
      generate: (r) => ({
        agiCents: r.int(1_000_000, 15_000_000),
        saltCents: r.int(0, 2_000_000),
        mortgageCents: r.int(0, 3_000_000),
        medicalCents: r.int(0, 2_000_000),
        cashCharityCents: r.int(0, 1_000_000),
        nonCashCharityCents: r.int(0, 500_000),
        otherCents: r.int(0, 300_000),
      }),
      check: (g) => {
        const input = TaxReturnInputSchema.parse({
          state: "NC",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          scheduleA: {
            stateAndLocalTaxesCents: g.saltCents,
            mortgageInterestCents: g.mortgageCents,
            medicalExpensesCents: g.medicalCents,
            charitableCashCents: g.cashCharityCents,
            charitableNonCashCents: g.nonCashCharityCents,
            otherItemizedCents: g.otherCents,
          },
        });
        const withoutSalt = stateItemizedDeductionCents(input, g.agiCents);
        const withSalt = stateItemizedDeductionCents(input, g.agiCents, { includeStateAndLocalTaxes: true });
        expect(withSalt).toBe(withoutSalt + g.saltCents);

        const alMedical = stateItemizedDeductionCents(input, g.agiCents, { medicalFloorPercent: 4 });
        expect(alMedical).toBeGreaterThanOrEqual(withoutSalt);

        const capped = stateItemizedDeductionCents(input, g.agiCents, { mortgageAndPropertyCapCents: 2_000_000 });
        expect(capped).toBeLessThanOrEqual(withoutSalt);
        if (g.mortgageCents <= 2_000_000) {
          expect(capped).toBe(withoutSalt);
        } else {
          expect(withoutSalt - capped).toBe(g.mortgageCents - 2_000_000);
        }

        const withoutSchA = TaxReturnInputSchema.parse({
          state: "NC",
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          itemizedDeductionsCents: g.saltCents + g.mortgageCents,
        });
        expect(stateItemizedDeductionCents(withoutSchA, g.agiCents)).toBe(0);
      },
    });
  });

  it("includes personalPropertyTaxesCents by default, respects opt-outs, and caps combined property taxes", () => {
    runProperty({
      name: "stateItemizedDeductionCents personal property tax invariants",
      runs: 50,
      baseSeed: 403,
      generate: (r) => ({
        agiCents: r.int(2_000_000, 15_000_000),
        mortgageCents: r.int(0, 1_500_000),
        realEstateCents: r.int(0, 1_200_000),
        personalPropertyCents: r.int(10_000, 800_000),
        charityCents: r.int(0, 500_000),
        capCents: r.int(400_000, 1_500_000),
      }),
      check: (g) => {
        const makeInput = (personalPropertyTaxesCents: number) =>
          TaxReturnInputSchema.parse({
            state: "NY",
            taxYear: 2025,
            filingStatus: "single",
            roundingMode: "cents",
            scheduleA: {
              mortgageInterestCents: g.mortgageCents,
              realEstateTaxesCents: g.realEstateCents,
              personalPropertyTaxesCents,
              charitableCashCents: g.charityCents,
            },
          });

        const withPersonal = makeInput(g.personalPropertyCents);
        const withoutPersonal = makeInput(0);

        const defaultWith = stateItemizedDeductionCents(withPersonal, g.agiCents);
        const defaultWithout = stateItemizedDeductionCents(withoutPersonal, g.agiCents);
        expect(defaultWith - defaultWithout).toBe(g.personalPropertyCents);

        const optOutPersonal = stateItemizedDeductionCents(withPersonal, g.agiCents, { includePersonalPropertyTaxes: false });
        expect(optOutPersonal).toBe(defaultWithout);

        const optOutRealEstate = stateItemizedDeductionCents(withPersonal, g.agiCents, { includeRealEstateTaxes: false });
        expect(optOutRealEstate).toBe(g.mortgageCents + g.charityCents);

        const onlyPersonal = stateItemizedDeductionCents(withPersonal, g.agiCents, {
          includeRealEstateTaxes: false,
          includePersonalPropertyTaxes: true,
        });
        expect(onlyPersonal).toBe(g.mortgageCents + g.personalPropertyCents + g.charityCents);

        const capped = stateItemizedDeductionCents(withPersonal, g.agiCents, { realEstateTaxCapCents: g.capCents });
        const expectedProperty = Math.min(g.realEstateCents + g.personalPropertyCents, g.capCents);
        expect(capped).toBe(g.mortgageCents + expectedProperty + g.charityCents);
      },
    });
  });
});

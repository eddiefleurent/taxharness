import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

describe("property: GA QSS/SE retirement exclusion and MD spouse pension allocation", () => {
  it("applies $12,000 GA QSS standard deduction and caps GA single senior SE income at $5,000", () => {
    const gaQss = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        state: "GA",
        primaryAge: 40,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        federalDependentCredits: { dependents: [{ age: 8, qualifyingChildUnder17: true }] },
      }),
    );
    expect(gaQss.state.taxableIncomeCents).toBe(4_400_000);

    const gaSingleSe = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "GA",
        primaryAge: 65,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Miscs: [{ id: "m-1", owner: "primary", payer: "P", box3OtherIncomeCents: 1_000_000, subjectToSeTax: true }],
      }),
    );
    expect(gaSingleSe.state.taxableIncomeCents).toBe(5_229_352);
  });

  it("includes spouse non-IRA pension in MD two-income subtraction alongside spouse IRA deduction", () => {
    const mdPension = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        primaryAge: 60,
        spouseAge: 60,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E1",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
          {
            id: "w2",
            owner: "spouse",
            employer: "E2",
            state: "MD",
            box1WagesCents: 500_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        iraDeduction: { spouse: { traditionalContributionCents: 500_000 } },
        form1099Rs: [
          {
            id: "r-sp",
            owner: "spouse",
            payer: "Plan",
            box1GrossDistributionCents: 500_000,
            box2aTaxableAmountCents: 500_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
          },
        ],
      }),
    );
    expect(mdPension.state.lines.find((l) => l.line === "14")?.amountCents).toBe(120_000);
    expect(mdPension.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_380_000);

    const mdHealth = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E1",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        scheduleCOwner: "spouse",
        scheduleCNetProfitCents: 1_000_000,
        seHealthInsurance: { owner: "spouse", premiumsPaidCents: 1_000_000, employerSubsidizedPlanEligible: false, eligibleMonths: 12 },
      }),
    );
    expect(mdHealth.state.lines.find((l) => l.line === "14")?.amountCents).toBe(0);
    expect(mdHealth.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_000_000);

    const ga2023Qss = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2023,
        filingStatus: "mfj",
        qualifyingSurvivingSpouse: true,
        state: "GA",
        primaryAge: 40,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        federalDependentCredits: { dependents: [{ age: 8, qualifyingChildUnder17: true }] },
      }),
    );
    expect(ga2023Qss.state.taxableIncomeCents).toBe(4_890_000);

    for (const owner of ["primary", "spouse"] as const) {
      const gaDualSenior = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "GA",
          primaryAge: 65,
          spouseAge: 65,
          w2s: [
            { id: "w1", owner, employer: "E", state: "GA", box1WagesCents: 6_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 0 },
          ],
        }),
      );
      expect(gaDualSenior.state.taxableIncomeCents).toBe(3_100_000);

      const gaDualPension = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "GA",
          primaryAge: 65,
          spouseAge: 65,
          form1099Rs: [
            {
              id: "r-1",
              owner,
              payer: "Pension",
              box1GrossDistributionCents: 10_000_000,
              box2aTaxableAmountCents: 10_000_000,
              box4FedWithheldCents: 0,
              box7DistributionCode: "7",
              iraSepSimple: false,
            },
          ],
        }),
      );
      expect(gaDualPension.state.taxableIncomeCents).toBe(1_100_000);
    }

    const ga2023Single = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2023,
        filingStatus: "single",
        state: "GA",
        primaryAge: 65,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    expect(ga2023Single.state.taxableIncomeCents).toBe(4_790_000);

    const mdEducator = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E1",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
          {
            id: "w2",
            owner: "spouse",
            employer: "E2",
            state: "MD",
            box1WagesCents: 500_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        iraDeduction: { spouse: { traditionalContributionCents: 400_000 } },
        educatorExpenses: {
          primaryExpensesCents: 0,
          spouseExpensesCents: 30_000,
          primaryEligibleEducator: false,
          spouseEligibleEducator: true,
        },
      }),
    );
    expect(mdEducator.state.lines.find((l) => l.line === "14")?.amountCents).toBe(70_000);
    expect(mdEducator.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_000_000);

    for (const owner of ["primary", "spouse"] as const) {
      const gaQcd = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfj",
          state: "GA",
          primaryAge: 72,
          spouseAge: 72,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "E",
              state: "GA",
              box1WagesCents: 6_000_000,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ],
          form1099Rs: [
            {
              id: "r-qcd",
              owner,
              payer: "IRA",
              box1GrossDistributionCents: 3_000_000,
              box2aTaxableAmountCents: 3_000_000,
              box4FedWithheldCents: 0,
              box7DistributionCode: "7",
              iraSepSimple: true,
            },
          ],
          qcd: owner === "primary" ? { primary: { distributionCents: 3_000_000 } } : { spouse: { distributionCents: 3_000_000 } },
        }),
      );
      expect(gaQcd.state.taxableIncomeCents).toBe(3_100_000);
    }

    const mdQcdAntiAbuse = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        primaryAge: 72,
        spouseAge: 72,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E1",
            state: "MD",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
          {
            id: "w2",
            owner: "spouse",
            employer: "E2",
            state: "MD",
            box1WagesCents: 400_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        iraDeduction: { spouse: { traditionalContributionCents: 400_000 } },
        form1099Rs: [
          {
            id: "r-sp-qcd",
            owner: "spouse",
            payer: "IRA",
            box1GrossDistributionCents: 1_000_000,
            box2aTaxableAmountCents: 1_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: true,
          },
        ],
        qcd: { spouse: { distributionCents: 1_000_000 } },
      }),
    );
    expect(mdQcdAntiAbuse.state.lines.find((l) => l.line === "14")?.amountCents).toBe(120_000);
    expect(mdQcdAntiAbuse.state.lines.find((l) => l.line === "16")?.amountCents).toBe(6_280_000);

    const gaPassiveRent = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "GA",
        primaryAge: 67,
        spouseAge: 67,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E1",
            state: "GA",
            box1WagesCents: 5_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
          {
            id: "w2",
            owner: "spouse",
            employer: "E2",
            state: "GA",
            box1WagesCents: 5_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Miscs: [{ id: "m-rent", owner: "primary", payer: "Tenant", box1RentsCents: 2_000_000, subjectToSeTax: false }],
        priorYearSuspendedPassiveLossCents: 2_000_000,
      }),
    );
    expect(gaPassiveRent.state.taxableIncomeCents).toBe(6_600_000);
    expect(gaPassiveRent.state.totalTaxCents).toBe(342_540);

    const mdPassiveRent = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E1",
            state: "MD",
            box1WagesCents: 8_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Miscs: [{ id: "m-rent", owner: "spouse", payer: "Tenant", box1RentsCents: 500_000, subjectToSeTax: false }],
        priorYearNonActivePassiveLossCents: 500_000,
      }),
    );
    expect(mdPassiveRent.state.lines.find((l) => l.line === "14")?.amountCents).toBe(0);
    expect(mdPassiveRent.state.lines.find((l) => l.line === "16")?.amountCents).toBe(8_000_000);
  });

  it("excludes Georgia gambling winnings from the retirement exclusion for single and dual seniors", () => {
    const gaSingle = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "GA",
        primaryAge: 65,
        gamblingWinningsCents: 1_000_000,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    expect(gaSingle.state.taxableIncomeCents).toBe(5_300_000);

    const gaDual = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode: "cents",
        state: "GA",
        primaryAge: 65,
        spouseAge: 65,
        gamblingWinningsCents: 1_000_000,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    expect(gaDual.state.taxableIncomeCents).toBe(4_100_000);
  });

  it("allocates a dual-senior joint capital loss and ignores a single senior IRA deduction in GA unearned income", () => {
    const gaDualCapLoss = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "GA",
        primaryAge: 65,
        spouseAge: 65,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "Pension",
            box1GrossDistributionCents: 1_000_000,
            box2aTaxableAmountCents: 1_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
          },
          {
            id: "r2",
            owner: "spouse",
            payer: "Pension",
            box1GrossDistributionCents: 1_000_000,
            box2aTaxableAmountCents: 1_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
          },
        ],
        capitalLots: [
          {
            id: "l1",
            source: "1099-b",
            broker: "Broker",
            description: "TEST",
            symbol: "TEST",
            dateAcquired: "2020-01-01",
            dateSold: "2025-06-01",
            proceedsCents: 0,
            costBasisCents: 300_000,
            term: "short",
          },
        ],
      }),
    );
    expect(gaDualCapLoss.state.taxableIncomeCents).toBe(3_100_000);

    const gaSingleIra = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "GA",
        primaryAge: 65,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "E",
            state: "GA",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
        form1099Rs: [
          {
            id: "r1",
            owner: "primary",
            payer: "Pension",
            box1GrossDistributionCents: 2_000_000,
            box2aTaxableAmountCents: 2_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
          },
        ],
        iraDeduction: { primary: { traditionalContributionCents: 700_000 } },
      }),
    );
    expect(gaSingleIra.state.taxableIncomeCents).toBe(3_600_000);
  });

  it("subtracts spouse HSA deduction in MD two-income subtraction", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfj",
        state: "MD",
        w2s: [
          { id: "w1", owner: "primary", employer: "E1", state: "MD", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 },
          { id: "w2", owner: "spouse", employer: "E2", state: "MD", box1WagesCents: 100_000, box2FedWithheldCents: 0 },
        ],
        form1099Rs: [
          {
            id: "r-sp",
            owner: "spouse",
            payer: "Plan",
            box1GrossDistributionCents: 100_000,
            box2aTaxableAmountCents: 100_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: false,
          },
        ],
        hsa: {
          coverage: "self",
          eligibleMonths: 0,
          spouseCoverage: "self",
          spouseEligibleMonths: 12,
          spouseDirectContributionsCents: 150_000,
        },
      }),
    );
    expect(result.state.lines.find((l) => l.line === "14")?.amountCents).toBe(50_000);
  });

  it("includes substitute payments in GA retirement exclusion", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "cents",
        state: "GA",
        primaryAge: 67,
        w2s: [{ id: "w1", owner: "primary", employer: "E", state: "GA", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
        form1099Miscs: [{ id: "m-sub", owner: "primary", payer: "Broker", box8SubstitutePaymentsCents: 1_000_000, subjectToSeTax: false }],
      }),
    );
    expect(result.state.taxableIncomeCents).toBe(4_300_000);
  });

  it("does not require Form 1116 for spouse-owned 1099-DIV foreign tax on nonjoint returns", () => {
    const div = { id: "d-sp", owner: "spouse" as const, payer: "P", box1aOrdinaryDividendsCents: 500_000, box7ForeignTaxPaidCents: 70_000 };
    for (const extra of [
      { filingStatus: "single" },
      { filingStatus: "mfs" },
      { filingStatus: "mfj", qualifyingSurvivingSpouse: true },
    ] as const) {
      const result = calculateReturn(TaxReturnInputSchema.parse({ taxYear: 2025, state: "GA", w2s: [], form1099Divs: [div], ...extra }));
      expect(result.invariants.map((v) => v.code)).not.toContain("FTC_FORM_1116_REQUIRED");
      expect(result.warnings.map((v) => v.code)).not.toContain("FTC_FORM_1116_REQUIRED");
    }
    const joint = calculateReturn(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "mfj", state: "GA", w2s: [], form1099Divs: [div] }),
    );
    expect(joint.invariants.map((v) => v.code)).toContain("FTC_FORM_1116_REQUIRED");
  });
});

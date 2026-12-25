import { describe, expect, it } from "vitest";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty, TAX_YEARS } from "../helpers/property-harness.js";

const BASE = {
  taxYear: 2025 as const,
  filingStatus: "single" as const,
  roundingMode: "wholeDollar" as const,
  state: "none" as const,
  federalDependentCredits: { dependents: [] },
  fedEstimatedPaymentsCents: 3_000_000,
};

const W2_80K = {
  id: "w-1",
  owner: "primary" as const,
  employer: "Acme Corp",
  box1WagesCents: 8_000_000,
  box2FedWithheldCents: 1_000_000,
  box3SsWagesCents: 8_000_000,
  socialSecurityTaxWithheldCents: 496_000,
  box5MedicareWagesCents: 8_000_000,
  box6MedicareWithheldCents: 116_000,
};

describe("Group 5: overlap routes, capital lot dates/basis, and totals vs detail checks", () => {
  it("warns on 1099-NEC + scheduleCBusinesses only when grossReceiptsCents > 0, and stays clean for zero-receipts expense businesses", () => {
    const withReceipts = {
      ...BASE,
      w2s: [W2_80K],
      form1099Necs: [{ id: "n1", owner: "primary" as const, payer: "Client Co", box1NonemployeeCompensationCents: 5_000_000 }],
      scheduleCBusinesses: [{ id: "b1", owner: "primary" as const, businessName: "Design LLC", grossReceiptsCents: 5_000_000 }],
    };
    const r1 = calculateReturn(withReceipts);
    expect(r1.warnings.map((w) => w.code)).toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");
    expect(filingReadiness(withReceipts, r1).status).toBe("draft");
    expect(filingReadiness({ ...withReceipts, reviewedWarnings: ["SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED"] }, r1).status).toBe("ready");

    const expensesOnly = {
      ...BASE,
      w2s: [W2_80K],
      form1099Necs: [{ id: "n1", owner: "primary" as const, payer: "Client Co", box1NonemployeeCompensationCents: 5_000_000 }],
      scheduleCBusinesses: [
        { id: "b1", owner: "primary" as const, businessName: "Design LLC", grossReceiptsCents: 0, officeExpenseCents: 800_000 },
      ],
    };
    const rZero = calculateReturn(expensesOnly);
    expect(rZero.warnings.map((w) => w.code)).not.toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");
    expect(rZero.federal.scheduleCNetProfitCents).toBe(4_200_000);
    expect(filingReadiness(expensesOnly, rZero).status).toBe("ready");

    const careOverlap = {
      ...BASE,
      w2s: [{ ...W2_80K, box10DependentCareBenefitsCents: 500_000 }],
      dependentCareQualifyingPersons: 1,
      dependentCareExpensesCents: 500_000,
      employerDependentCareBenefitsCents: 500_000,
    };
    const rCare = calculateReturn(careOverlap);
    expect(rCare.warnings.map((w) => w.code)).toContain("PARALLEL_INPUT_OVERLAP_REVIEW");
    expect(filingReadiness(careOverlap, rCare).status).toBe("draft");

    const tipsOverlap = {
      ...BASE,
      w2s: [W2_80K],
      form4137: { cashTipsReceivedCents: 200_000, employers: [{ employerName: "Bistro", cashTipsReceivedCents: 200_000 }] },
    };
    expect(calculateReturn(tipsOverlap).warnings.map((w) => w.code)).toContain("PARALLEL_INPUT_OVERLAP_REVIEW");
  });

  it("confirms capital lot dateSold outside taxYear, term contradicting dates, and negative basis, while allowing negative proceeds and inherited/various acquired dates", () => {
    const priorYearSale = {
      ...BASE,
      w2s: [W2_80K],
      capitalLots: [
        {
          id: "l-old",
          source: "1099-b" as const,
          broker: "Fidelity",
          description: "AAPL",
          term: "long" as const,
          dateAcquired: "2020-01-01",
          dateSold: "2024-12-15",
          proceedsCents: 2_000_000,
          costBasisCents: 1_000_000,
        },
      ],
    };
    const rOld = calculateReturn(priorYearSale);
    expect(rOld.warnings.map((w) => w.code)).toContain("CAPITAL_LOT_CONSISTENCY_REVIEW");
    expect(filingReadiness(priorYearSale, rOld).status).toBe("draft");
    expect(filingReadiness({ ...priorYearSale, reviewedWarnings: ["CAPITAL_LOT_CONSISTENCY_REVIEW"] }, rOld).status).toBe("ready");

    const badTerm = {
      ...BASE,
      w2s: [W2_80K],
      capitalLots: [
        {
          id: "l-term",
          source: "1099-b" as const,
          broker: "Fidelity",
          description: "MSFT",
          term: "long" as const,
          dateAcquired: "2025-02-01",
          dateSold: "2025-06-15",
          proceedsCents: 1_500_000,
          costBasisCents: 1_000_000,
        },
      ],
    };
    expect(calculateReturn(badTerm).warnings.map((w) => w.code)).toContain("CAPITAL_LOT_CONSISTENCY_REVIEW");

    const inheritedShortDates = {
      ...BASE,
      w2s: [W2_80K],
      capitalLots: [
        {
          id: "l-inh",
          source: "1099-b" as const,
          broker: "Fidelity",
          description: "VTI",
          term: "long" as const,
          dateAcquired: "INHERITED",
          dateSold: "2025-06-15",
          proceedsCents: 1_500_000,
          costBasisCents: 1_000_000,
        },
      ],
    };
    const rInh = calculateReturn(inheritedShortDates);
    expect(rInh.warnings.map((w) => w.code)).not.toContain("CAPITAL_LOT_CONSISTENCY_REVIEW");
    expect(filingReadiness(inheritedShortDates, rInh).status).toBe("ready");

    for (const token of [" Inherited ", "INHERIT", "inh"]) {
      const inheritedWrongTerm = {
        ...BASE,
        w2s: [W2_80K],
        capitalLots: [
          {
            id: "l-inh-short",
            source: "1099-b" as const,
            broker: "Fidelity",
            description: "VTI",
            term: "short" as const,
            dateAcquired: token,
            dateSold: "2025-06-15",
            proceedsCents: 1_500_000,
            costBasisCents: 1_000_000,
          },
        ],
      };
      const rInhShort = calculateReturn(inheritedWrongTerm);
      const inhShortWarning = rInhShort.warnings.find((w) => w.code === "CAPITAL_LOT_CONSISTENCY_REVIEW");
      expect(inhShortWarning?.message).toContain("long-term");
      expect(filingReadiness(inheritedWrongTerm, rInhShort).status).toBe("draft");
      expect(filingReadiness({ ...inheritedWrongTerm, reviewedWarnings: ["CAPITAL_LOT_CONSISTENCY_REVIEW"] }, rInhShort).status).toBe(
        "ready",
      );
    }

    const inheritedShortWithoutSoldDate = {
      ...BASE,
      w2s: [W2_80K],
      capitalLots: [
        {
          id: "l-inh-nosold",
          source: "1099-b" as const,
          broker: "Fidelity",
          description: "VTI",
          term: "short" as const,
          dateAcquired: "INH",
          proceedsCents: 1_500_000,
          costBasisCents: 1_000_000,
        },
      ],
    };
    const rInhNoSold = calculateReturn(inheritedShortWithoutSoldDate);
    expect(rInhNoSold.warnings.find((w) => w.code === "CAPITAL_LOT_CONSISTENCY_REVIEW")?.message).toContain("long-term");

    const variousShort = {
      ...BASE,
      w2s: [W2_80K],
      capitalLots: [
        {
          id: "l-var-short",
          source: "1099-b" as const,
          broker: "Fidelity",
          description: "VTI",
          term: "short" as const,
          dateAcquired: "VARIOUS",
          dateSold: "2025-06-15",
          proceedsCents: 1_500_000,
          costBasisCents: 1_000_000,
        },
      ],
    };
    const rVarShort = calculateReturn(variousShort);
    expect(rVarShort.warnings.map((w) => w.code)).not.toContain("CAPITAL_LOT_CONSISTENCY_REVIEW");
    expect(filingReadiness(variousShort, rVarShort).status).toBe("ready");

    const negProceedsValid = {
      ...BASE,
      w2s: [W2_80K],
      capitalLots: [
        {
          id: "l-opt",
          source: "1099-b" as const,
          broker: "Schwab",
          description: "SPY PUT",
          term: "short" as const,
          dateAcquired: "2025-03-01",
          dateSold: "2025-04-01",
          proceedsCents: -200_000,
          costBasisCents: 0,
        },
      ],
    };
    const rOpt = calculateReturn(negProceedsValid);
    expect(rOpt.warnings.map((w) => w.code)).not.toContain("CAPITAL_LOT_CONSISTENCY_REVIEW");
    expect(filingReadiness(negProceedsValid, rOpt).status).toBe("ready");

    const negBasis = {
      ...BASE,
      w2s: [W2_80K],
      capitalLots: [
        {
          id: "l-negb",
          source: "1099-b" as const,
          broker: "Schwab",
          description: "XYZ",
          term: "short" as const,
          dateAcquired: "2025-03-01",
          dateSold: "2025-04-01",
          proceedsCents: 500_000,
          costBasisCents: -100_000,
        },
      ],
    };
    expect(calculateReturn(negBasis).warnings.map((w) => w.code)).toContain("CAPITAL_LOT_CONSISTENCY_REVIEW");
  });

  it("blocks MFJ Form 8962 familySize < 2 (except when spouseClaimable), 8829 business sqft > home sqft, and Schedule E days > days in year", () => {
    const mfjFam1 = {
      ...BASE,
      filingStatus: "mfj" as const,
      w2s: [
        {
          ...W2_80K,
          box1WagesCents: 4_500_000,
          box3SsWagesCents: 4_500_000,
          socialSecurityTaxWithheldCents: 279_000,
          box5MedicareWagesCents: 4_500_000,
          box6MedicareWithheldCents: 65_250,
        },
      ],
      form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 1_000_000, slcspCents: 1_000_000, aptcCents: 500_000 } },
    };
    expect(calculateReturn(mfjFam1).warnings.map((w) => w.code)).toContain("FORM_8962_MFJ_FAMILY_SIZE_INVALID");
    expect(filingReadiness(mfjFam1, calculateReturn(mfjFam1)).status).toBe("draft");

    const mfjSpouseClaimable = { ...mfjFam1, spouseClaimable: true };
    const rSpClaim = calculateReturn(mfjSpouseClaimable);
    expect(rSpClaim.warnings.map((w) => w.code)).not.toContain("FORM_8962_MFJ_FAMILY_SIZE_INVALID");
    expect(filingReadiness(mfjSpouseClaimable, rSpClaim).status).toBe("ready");

    const badSqft = {
      ...BASE,
      w2s: [W2_80K],
      scheduleCNetProfitCents: 2_000_000,
      homeOffice: { method: "regular" as const, squareFeet: 2_000, totalHomeSquareFeet: 1_500, indirectUtilitiesCents: 300_000 },
    };
    expect(calculateReturn(badSqft).warnings.map((w) => w.code)).toContain("FORM_8829_BUSINESS_SQFT_EXCEEDS_HOME");
    expect(filingReadiness(badSqft, calculateReturn(badSqft)).status).toBe("draft");

    runProperty({
      name: "Schedule E fairRentalDays + personalUseDays vs days in year",
      runs: 10,
      baseSeed: 0x0c12_0001,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS) }),
      check: ({ taxYear }) => {
        const leap = (taxYear % 4 === 0 && taxYear % 100 !== 0) || taxYear % 400 === 0;
        const maxDays = leap ? 366 : 365;
        const over = {
          ...BASE,
          taxYear,
          w2s: [W2_80K],
          scheduleEProperties: [{ id: "p1", fairRentalDays: 300, personalUseDays: maxDays - 299, rentsReceivedCents: 2_000_000 }],
        };
        const exact = {
          ...BASE,
          taxYear,
          w2s: [W2_80K],
          scheduleEProperties: [{ id: "p1", fairRentalDays: 300, personalUseDays: maxDays - 300, rentsReceivedCents: 2_000_000 }],
        };
        expect(calculateReturn(over).warnings.map((w) => w.code)).toContain("SCHEDULE_E_DAYS_EXCEED_YEAR");
        expect(filingReadiness(over, calculateReturn(over)).status).toBe("draft");
        expect(calculateReturn(exact).warnings.map((w) => w.code)).not.toContain("SCHEDULE_E_DAYS_EXCEED_YEAR");
      },
    });
  });

  it("confirms 1099-Q box 2+3 != box 1, Form 8962 annual vs months mismatch, and Form 2210 quarters vs fedEstimatedPaymentsCents mismatch", () => {
    const bad1099Q = {
      ...BASE,
      w2s: [W2_80K],
      form1099Qs: [{ box1GrossDistributionCents: 1_000_000, box2EarningsCents: 400_000, box3BasisCents: 300_000 }],
    };
    const rQ = calculateReturn(bad1099Q);
    expect(rQ.warnings.map((w) => w.code)).toContain("FORM_1099Q_BOX_SUM_MISMATCH");
    expect(filingReadiness(bad1099Q, rQ).status).toBe("draft");
    expect(filingReadiness({ ...bad1099Q, reviewedWarnings: ["FORM_1099Q_BOX_SUM_MISMATCH"] }, rQ).status).toBe("ready");

    const good1099Q = {
      ...BASE,
      w2s: [W2_80K],
      form1099Qs: [{ box1GrossDistributionCents: 1_000_000, box2EarningsCents: 400_000, box3BasisCents: 600_000 }],
    };
    expect(calculateReturn(good1099Q).warnings.map((w) => w.code)).not.toContain("FORM_1099Q_BOX_SUM_MISMATCH");

    const omittedBox3 = {
      ...BASE,
      w2s: [W2_80K],
      form1099Qs: [{ box1GrossDistributionCents: 1_000_000, box2EarningsCents: 400_000, qualifiedEducationExpensesCents: 1_000_000 }],
    };
    const rOmitted = calculateReturn(omittedBox3);
    expect(rOmitted.warnings.map((w) => w.code)).not.toContain("FORM_1099Q_BOX_SUM_MISMATCH");
    expect(filingReadiness(omittedBox3, rOmitted).status).toBe("ready");

    const earningsOverGross = {
      ...BASE,
      w2s: [W2_80K],
      form1099Qs: [{ box1GrossDistributionCents: 1_000_000, box2EarningsCents: 1_200_000 }],
    };
    expect(calculateReturn(earningsOverGross).warnings.map((w) => w.code)).toContain("FORM_1099Q_BOX_SUM_MISMATCH");

    const mismatch8962 = {
      ...BASE,
      w2s: [
        {
          ...W2_80K,
          box1WagesCents: 3_500_000,
          box3SsWagesCents: 3_500_000,
          socialSecurityTaxWithheldCents: 217_000,
          box5MedicareWagesCents: 3_500_000,
          box6MedicareWithheldCents: 50_750,
        },
      ],
      form8962: {
        familySize: 1,
        annual: { enrollmentPremiumsCents: 600_000, slcspCents: 600_000, aptcCents: 300_000 },
        months: [{ enrollmentPremiumsCents: 100_000, slcspCents: 100_000, aptcCents: 50_000 }],
      },
    };
    expect(calculateReturn(mismatch8962).warnings.map((w) => w.code)).toContain("FORM_8962_ANNUAL_MONTHS_MISMATCH");

    const mismatch2210 = {
      ...BASE,
      w2s: [W2_80K],
      fedEstimatedPaymentsCents: 1_000_000,
      form2210: {
        priorYearTaxCents: 1_000_000,
        priorYearAgiCents: 8_000_000,
        quarterlyEstimatedPaymentsCents: [400_000, 400_000, 400_000, 400_000] as [number, number, number, number],
      },
    };
    const r2210 = calculateReturn(mismatch2210);
    expect(r2210.warnings.map((w) => w.code)).toContain("FORM_2210_ESTIMATED_PAYMENTS_MISMATCH");
    expect(filingReadiness(mismatch2210, r2210).status).toBe("draft");
    expect(filingReadiness({ ...mismatch2210, reviewedWarnings: ["FORM_2210_ESTIMATED_PAYMENTS_MISMATCH"] }, r2210).status).toBe("ready");

    const matching2210 = { ...mismatch2210, fedEstimatedPaymentsCents: 1_600_000 };
    expect(calculateReturn(matching2210).warnings.map((w) => w.code)).not.toContain("FORM_2210_ESTIMATED_PAYMENTS_MISMATCH");
  });
});

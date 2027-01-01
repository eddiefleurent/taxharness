import { describe, expect, it, vi } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { buildExtraFilingPlanSections } from "../../src/export/filing-plan/filing-plan-sections-extra.js";
import { STATE_FILING_PORTALS, stateFilingPortalsFor } from "../../src/export/state-filing-portals.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { formLabel } from "../../src/mcp/packet/cover-checklist.js";
import { parseTxf } from "../../src/parsers/txf.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { statePdfFormLabel } from "../../src/tax/states/pdf-tier.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";
import { runProperty } from "../helpers/property-harness.js";

function richInput(amountSeed = 1) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        box1WagesCents: 8_500_000,
        box2FedWithheldCents: 900_000,
        box3SsWagesCents: 8_500_000,
        socialSecurityTaxWithheldCents: 527_000,
        box5MedicareWagesCents: 8_500_000,
        box6MedicareWithheldCents: 123_250,
        state: "CA",
        box16StateWagesCents: 8_500_000,
        box17StateWithheldCents: 400_000,
        box19NycWithheldCents: 10_000 * amountSeed,
        box14Items: [{ code: "CASDI", amountCents: 5_000 }],
        box14NyPretaxCents: 2_500,
      },
    ],
    form1099Ints: [
      {
        id: "i1",
        payer: "Bank",
        box1InterestCents: 100_00,
        box2EarlyWithdrawalPenaltyCents: 2_00,
        box3UsTreasuryInterestCents: 3_00,
        box4FedWithheldCents: 4_00,
        box8TaxExemptInterestCents: 5_00,
        box9PrivateActivityBondInterestCents: 6_00,
        box17StateWithholdingCents: 7_00,
        state: "CA",
      },
    ],
    form1099Divs: [
      {
        id: "d1",
        payer: "Fund",
        box1aOrdinaryDividendsCents: 600_00,
        box1bQualifiedDividendsCents: 200_00,
        box4FedWithheldCents: 9_00,
        section199aDividendsCents: 1100_00,
        exemptInterestDividendsCents: 1200_00,
        box16StateWithholdingCents: 13_00,
        state: "CA",
      },
    ],
    form1099Rs: [
      {
        id: "r1",
        payer: "Pension Co",
        box1GrossDistributionCents: 50_000_00,
        box2aTaxableAmountCents: 48_000_00,
        box4FedWithheldCents: 1_000_00,
        stateWithheldCents: 200_00,
        state: "CA",
      },
    ],
    form1099Necs: [{ id: "n1", payer: "Client", box1NonemployeeCompensationCents: 20_000_00, box4FedWithheldCents: 300_00 }],
    form1099Miscs: [{ id: "m1", payer: "Misc Co", box1RentsCents: 1_000_00, box3OtherIncomeCents: 2_00, box4FedWithheldCents: 3_00 }],
    form1099Gs: [
      {
        id: "g1",
        payerName: "EDD",
        box1UnemploymentCents: 15_000_00,
        box2StateLocalRefundCents: 400_00,
        box3RefundYear: 2024,
        box4FederalWithholdingCents: 500_00,
        box11StateWithholdingCents: 100_00,
        state: "CA",
      },
    ],
    formW2Gs: [
      {
        id: "wg1",
        payerName: "Casino",
        box1GrossWinningsCents: 5_000_00,
        box4FederalWithholdingCents: 1_000_00,
        box15StateWithholdingCents: 200_00,
        state: "CA",
      },
    ],
    form1098Es: [{ id: "e1", lenderName: "Loan Co", box1StudentLoanInterestCents: 1_200_00 }],
    scheduleEOrdinaryIncomeCents: 7_000_00,
    scheduleA: {
      mortgageInterestCents: 12_000_00,
      realEstateTaxesCents: 6_000_00,
      stateAndLocalTaxesCents: 10_000_00,
      charitableCashCents: 3_000_00,
      charitableNonCashCents: 500_00,
      medicalExpensesCents: 800_00,
    },
    scheduleCNetProfitCents: 25_000_00,
    scheduleCExpensesCents: 5_000_00,
    iraDeduction: { primary: { traditionalContributionCents: 4_000_00, rothContributionCents: 2_000_00 } },
    hsa: { coverage: "self", directContributionsCents: 4_150_00, eligibleMonths: 12 },
    fedEstimatedPaymentsCents: 2_000_00,
    stateEstimatedPaymentsCents: { CA: 600_00 },
    form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 600_000, slcspCents: 700_000, aptcCents: 100_000 } },
  });
}

describe("filing plan sections completeness", () => {
  it("surfaces W-2 boxes 3-6, 14, 15, 16-20 and 1099-INT/DIV extended boxes", () => {
    const input = richInput();
    const plan = buildFilingPlan(input, calculateReturn(input));
    const labels = plan.sections.flatMap((section) => section.items.map((item) => item.label));
    for (const fragment of [
      "Box 3 Social security wages",
      "Box 4 Social security tax withheld",
      "Box 5 Medicare wages",
      "Box 6 Medicare tax withheld",
      "Box 14 CASDI",
      "Box 15 State",
      "Box 16 State wages",
      "Box 19 NYC city withheld (Box 20 locality NYC)",
      "Box 2 Early withdrawal penalty",
      "Box 9 Private activity bond interest",
      "Box 17 State withheld",
      "Box 4 Federal withheld",
      "Box 5 Section 199A",
      "Box 12 Exempt-interest dividends",
      "Box 16 State withheld",
    ]) {
      expect(
        labels.some((label) => label.includes(fragment)),
        fragment,
      ).toBe(true);
    }
    const caState = labels.find((label) => label.includes("1099-DIV #1 Box 14 State"));
    expect(caState).toBe("1099-DIV #1 Box 14 State");
  });

  it("adds Schedule E/A, 1099-G/MISC, W-2G, education, ACA, contributions and estimated payment sections", () => {
    const input = richInput();
    const plan = buildFilingPlan(input, calculateReturn(input));
    const byId = new Map(plan.sections.map((section) => [section.id, section]));
    for (const id of [
      "schedule_e",
      "schedule_a",
      "form_1099_g",
      "form_1099_misc",
      "form_w2g",
      "education",
      "health_aca",
      "contributions",
      "estimated_payments",
    ]) {
      expect(byId.get(id)?.present, id).toBe(true);
      expect((byId.get(id)?.items.length ?? 0) > 0, id).toBe(true);
    }
    expect(byId.get("schedule_e")?.items[0]?.amountCents).toBe(7_000_00);
    expect(byId.get("schedule_a")?.items.some((item) => item.label.includes("mortgage interest"))).toBe(true);
    expect(byId.get("form_1099_g")?.items.some((item) => item.label.includes("Box 1 Unemployment"))).toBe(true);
    expect(byId.get("estimated_payments")?.items.some((item) => item.label.includes("Federal estimated"))).toBe(true);
    expect(byId.get("estimated_payments")?.items.some((item) => item.label.includes("CA estimated"))).toBe(true);
    const orders = plan.sections.map((section) => section.wizardOrder);
    expect(orders).toEqual([...orders].sort((left, right) => left - right));
  });

  it("omits empty extra sections content when nothing is populated", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: 100_00, box2FedWithheldCents: 0 }],
    });
    const plan = buildFilingPlan(input, calculateReturn(input));
    for (const id of [
      "schedule_e",
      "schedule_a",
      "form_1099_g",
      "form_1099_misc",
      "form_w2g",
      "education",
      "contributions",
      "estimated_payments",
    ]) {
      const section = plan.sections.find((entry) => entry.id === id);
      expect(section?.present ?? true, id).toBe(section ? section.items.length > 0 : true);
    }
  });
});

describe("42-state official portal directory", () => {
  it("covers exactly the calculated states with official .gov e-file and payment URLs", () => {
    expect(new Set(STATE_FILING_PORTALS.map((portal) => portal.code))).toEqual(new Set(CALCULATED_STATES));
    expect(STATE_FILING_PORTALS).toHaveLength(42);
    for (const portal of STATE_FILING_PORTALS) {
      expect(new URL(portal.efileUrl).hostname.endsWith(".gov"), portal.code).toBe(true);
      expect(new URL(portal.paymentUrl).hostname.endsWith(".gov"), portal.code).toBe(true);
      expect(portal.agencyName.length).toBeGreaterThan(3);
      expect(JSON.stringify(portal)).not.toContain("P.O. Box");
    }
    expect(stateFilingPortalsFor(["CA", "NY", "TX"]).map((portal) => portal.code)).toEqual(["CA", "NY"]);
  });

  it("wires return states into filing plan channels and top-level statePortals", () => {
    const input = richInput();
    const plan = buildFilingPlan(input, calculateReturn(input));
    expect(plan.statePortals.map((portal) => portal.code)).toContain("CA");
    const channel = plan.officialChannels.find((entry) => entry.id === "state_revenue_portal");
    expect(channel?.statePortals?.map((portal) => portal.code)).toEqual(plan.statePortals.map((portal) => portal.code));
    expect(plan.statePortals[0]?.efileUrl).toContain(".ca.gov");
  });
});

describe("expanded TXF export", () => {
  it("emits standard V042 codes for W-2, 1099-R, NEC, Schedule A/C and DIV box 12 with signed withholding/expenses", () => {
    const input = richInput();
    const text = exportTxf(input, calculateReturn(input));
    for (const code of [460, 461, 462, 480, 464, 475, 476, 529, 530, 561, 558, 283, 276, 280, 293, 302, 487]) {
      expect(text, `N${code}`).toContain(`\r\nN${code}\r\n`);
    }
    expect(text).not.toContain("\r\nN686\r\n");
    expect(text).toContain("TS\r\nN461\r\nL1\r\n$-9000.00\r\nPW-2 wages");
    expect(text).toContain("TS\r\nN283\r\nL1\r\n$-12000.00\r\nPSchedule A");
    expect(text).toContain("TS\r\nN293\r\nC1\r\nL1\r\n$25000.00\r\nPSchedule C");
    expect(text).toContain("TS\r\nN302\r\nC1\r\nL1\r\n$-5000.00\r\nPSchedule C");
    expect(text).toContain("TS\r\nN487\r\nL1\r\n$1200.00\r\nPFund");
    const parsed = parseTxf(text, { exportVerification: true });
    expect(parsed.warnings).toEqual([]);
    expect(parsed.form1099Divs[0]?.exemptInterestDividendsCents).toBe(1200_00);
  });

  it("filters spouse records on MFS in both TXF and filing plan sections, and sanitizes arbitrary free-text fields", () => {
    const mfs = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "CA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 60_000_00,
          box2FedWithheldCents: 6_000_00,
          box14Items: [{ code: "SSN 123-45-6789", amountCents: 500_00 }],
        },
        { id: "w2", owner: "spouse", employer: "Spouse Co", box1WagesCents: 40_000_00, box2FedWithheldCents: 4_000_00 },
      ],
      spouseScheduleCNetProfitCents: 15_000_00,
      passiveActivities: [{ id: "p1", name: "Jane Doe 123 Main St", currentIncomeOrLossCents: 3_000_00 }],
      formW2Gs: [{ id: "g1", owner: "primary", box1GrossWinningsCents: 2_000_00, box2DateWon: "Jane Doe 123-45-6789", state: "CA" }],
    });
    const txf = exportTxf(mfs, calculateReturn(mfs));
    expect(txf).toContain("\r\nN460\r\n");
    expect(txf).not.toContain("\r\nN506\r\n");
    expect(txf).not.toContain("Schedule C spouse");

    const plan = buildFilingPlan(mfs, calculateReturn(mfs));
    const serialized = JSON.stringify(plan.sections);
    expect(serialized).not.toContain("123-45-6789");
    expect(serialized).not.toContain("Jane Doe");
    expect(serialized).not.toContain("40,000");
    expect(serialized).toContain("Box 14 Other");
    expect(serialized).toContain("Box 13 State");
  });

  it("property: expanded TXF amounts round-trip DIV box 12 and never leak employer or payer identifiers", () => {
    runProperty({
      name: "expanded txf div boxes",
      runs: 40,
      baseSeed: 0x7a7a_0b00,
      generate: (rng) => ({ exempt: rng.cents(0, 10_000), wages: rng.cents(1_000, 100_000) }),
      check: ({ exempt, wages }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          w2s: [{ id: "w", owner: "primary", employer: "Secret Employer 12345678", box1WagesCents: wages, box2FedWithheldCents: 100 }],
          form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 500_00, exemptInterestDividendsCents: exempt }],
        });
        const text = exportTxf(input);
        expect(text).not.toContain("Secret Employer");
        expect(text).not.toContain("12345678");
        const parsed = parseTxf(text, { exportVerification: true });
        expect(parsed.warnings).toEqual([]);
        expect(parsed.form1099Divs[0]?.exemptInterestDividendsCents ?? 0).toBe(exempt);
      },
    });
  });

  it("exports Schedule C businesses, Schedule E/K-1, 1099-G/MISC/K, SSA-1099 and 1098-E with valid TXF codes and no PII labels", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      federalDependentCredits: { dependents: [] },
      scheduleCBusinesses: [
        { owner: "primary", businessName: "Secret Biz 123-45-6789", grossReceiptsCents: 30_000_00, advertisingCents: 5_000_00 },
        { owner: "spouse", grossReceiptsCents: 10_000_00, suppliesCents: 2_000_00 },
      ],
      spouseScheduleCNetProfitCents: 7_000_00,
      scheduleEProperties: [
        { name: "123 Main St Secret", rentsReceivedCents: 24_000_00, mortgageInterestCents: 6_000_00, repairsCents: 1_000_00 },
      ],
      k1s: [{ entityName: "Secret Entity 987654321", nonpassiveIncomeCents: 9_000_00, passiveLossCents: 1_000_00 }],
      k1ShortTermCapitalGainCents: 4_000_00,
      form1099Gs: [{ id: "g1", box1UnemploymentCents: 12_000_00, box4FederalWithholdingCents: 1_200_00 }],
      form1099Miscs: [{ id: "m1", payer: "Payer", box1RentsCents: 3_000_00, box3OtherIncomeCents: 2_000_00, box4FedWithheldCents: 500_00 }],
      form1099Ks: [{ id: "k1", box1aGrossAmountCents: 8_000_00, box4FederalWithholdingCents: 300_00 }],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 20_000_00, box6FederalTaxWithheldCents: 1_000_00 }],
      form1098Es: [{ id: "e1", lenderName: "Loan Co", box1StudentLoanInterestCents: 2_500_00 }],
    });
    const text = exportTxf(input, calculateReturn(input));
    for (const code of [293, 302, 326, 334, 336, 448, 453, 479, 606, 555, 557, 558, 266, 611, 636]) {
      expect(text, `N${code}`).toContain(`\r\nN${code}\r\n`);
    }
    expect(text).toContain("TS\r\nN326\r\n");
    expect(text).not.toContain("N558\r\nL1\r\n$-300.00");
    expect(text).not.toContain("1099-K gross receipts");
    expect(text).toContain("PK-1 1");
    expect(text).toContain("PStudent loan interest 1");
    expect(text).not.toContain("Loan Co");
    expect(text).not.toContain("123-45-6789");
    expect(text).not.toContain("123 Main St");
    expect(text).not.toContain("987654321");
    expect(parseTxf(text, { exportVerification: true }).warnings).toEqual([]);
    const plan = buildFilingPlan(input, calculateReturn(input));
    const txfOption = plan.options.find((option) => option.id === "txf");
    expect(txfOption?.eligible).toBe(true);
    expect(JSON.stringify(txfOption)).not.toContain("Investment records only");
    const serialized = JSON.stringify(plan.sections);
    expect(serialized).toContain("Schedule C business #1");
    expect(serialized).toContain("Schedule E property #1");
    expect(serialized).toContain("K-1 #1");
    expect(serialized).not.toContain("123 Main St");
    expect(serialized).not.toContain("Secret Entity");
  });

  it("does not report TXF eligibility for MFS spouse-only records", () => {
    const mfs = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w-spouse", owner: "spouse", employer: "Spouse Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 5_000_00 }],
      form1099Ints: [{ id: "i-spouse", payer: "Spouse Bank", owner: "spouse", box1InterestCents: 1_000_00 }],
      form1099Ks: [{ id: "k-spouse", owner: "spouse", box1aGrossAmountCents: 9_000_00 }],
      spouseScheduleCNetProfitCents: 15_000_00,
    });
    const plan = buildFilingPlan(mfs, calculateReturn(mfs));
    expect(plan.options.find((option) => option.id === "txf")?.eligible).toBe(false);
    const kOnly = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      federalDependentCredits: { dependents: [] },
      form1099Ks: [{ id: "k1", box1aGrossAmountCents: 9_000_00, box4FederalWithholdingCents: 400_00 }],
    });
    expect(buildFilingPlan(kOnly, calculateReturn(kOnly)).options.find((option) => option.id === "txf")?.eligible).toBe(false);
    expect(exportTxf(kOnly)).not.toContain("\r\nN293\r\n");
    expect(exportTxf(kOnly)).not.toContain("\r\nN558\r\n");
  });

  it("emits Schedule C business components on 293/296/295/303 with distinct TXF copies", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      scheduleCBusinesses: [
        {
          owner: "primary",
          grossReceiptsCents: 150_000_00,
          returnsAndAllowancesCents: 5_000_00,
          costOfGoodsSoldCents: 10_000_00,
          otherIncomeCents: 2_000_00,
          advertisingCents: 1_200_00,
        },
        { owner: "spouse", grossReceiptsCents: 25_000_00, suppliesCents: 1_000_00 },
      ],
    });
    const text = exportTxf(input);
    expect(text).toContain("TS\r\nN293\r\nC1\r\nL3\r\n$150000.00\r\nPSchedule C business");
    expect(text).toContain("TS\r\nN296\r\nC1\r\nL3\r\n$-5000.00\r\nPSchedule C business");
    expect(text).toContain("TS\r\nN295\r\nC1\r\nL3\r\n$-10000.00\r\nPSchedule C business");
    expect(text).toContain("TS\r\nN303\r\nC1\r\nL3\r\n$2000.00\r\nPSchedule C business");
    expect(text).toContain("TS\r\nN293\r\nC2\r\nL4\r\n$25000.00\r\nPSchedule C spouse business");
    expect(parseTxf(text, { exportVerification: true }).warnings).toEqual([]);
  });

  it("suppresses scalar Schedule E N325 when passiveActivities are present and copies properties/K-1s", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      scheduleEOrdinaryIncomeCents: 7_000_00,
      passiveActivities: [{ id: "p1", name: "Activity", currentIncomeOrLossCents: 7_000_00 }],
      scheduleEProperties: [
        { rentsReceivedCents: 24_000_00, mortgageInterestCents: 6_000_00 },
        { rentsReceivedCents: 12_000_00, repairsCents: 1_000_00 },
      ],
      k1s: [
        { entityName: "Oak Ventures LP", nonpassiveIncomeCents: 9_000_00 },
        { entityName: "Second Entity LP", nonpassiveIncomeCents: 4_000_00 },
      ],
    });
    const text = exportTxf(input);
    expect(text).not.toContain("\r\nN325\r\n");
    expect(text).toContain("TS\r\nN326\r\nC1\r\nL2\r\n$24000.00\r\nPSchedule E rental");
    expect(text).toContain("TS\r\nN326\r\nC2\r\nL3\r\n$12000.00\r\nPSchedule E rental");
    expect(text).toContain("TS\r\nN448\r\nC1\r\nL2\r\n$9000.00\r\nPK-1 1");
    expect(text).toContain("TS\r\nN448\r\nC2\r\nL3\r\n$4000.00\r\nPK-1 2");
    expect(text).not.toContain("Oak Ventures LP");
    expect(parseTxf(text, { exportVerification: true }).warnings).toEqual([]);
  });

  it("labels Schedule R and dedicated PY/NR state forms accurately", () => {
    expect(formLabel("f1040sr")).toBe("Schedule R");
    expect(statePdfFormLabel("NJ", "nonresident")).toBe("NJ-1040NR");
    expect(statePdfFormLabel("NJ", "part_year")).toBe("NJ-1040 (Part-Year)");
    expect(statePdfFormLabel("VA", "part_year")).toBe("760PY");
    expect(statePdfFormLabel("VA", "nonresident")).toBe("763");
    expect(statePdfFormLabel("MA", "nonresident")).toBe("Form 1-NR/PY");
    expect(statePdfFormLabel("IL", "part_year")).toBe("IL-1040 + Schedule NR");
    expect(statePdfFormLabel("NJ", "full_year")).toBe("NJ-1040");
  });

  it("labels PA, OH, GA, MI, CO, and OR forms accurately across all residency types", () => {
    const cases: readonly [Parameters<typeof statePdfFormLabel>[0], string, string, string][] = [
      ["PA", "PA-40", "PA-40 + Schedule NRH", "PA-40 + Schedule NRH"],
      ["OH", "IT 1040", "IT 1040 + Schedule IT NRC", "IT 1040 + Schedule IT NRC"],
      ["GA", "Form 500", "Form 500 (Schedule 3)", "Form 500 (Schedule 3)"],
      ["MI", "MI-1040", "MI-1040 + Schedule NR", "MI-1040 + Schedule NR"],
      ["CO", "DR 0104", "DR 0104 + DR 0104PN", "DR 0104 + DR 0104PN"],
      ["OR", "OR-40", "OR-40-P", "OR-40-N"],
    ];
    for (const [code, fullYear, partYear, nonresident] of cases) {
      expect(statePdfFormLabel(code)).toBe(fullYear);
      expect(statePdfFormLabel(code, "full_year")).toBe(fullYear);
      expect(statePdfFormLabel(code, "part_year")).toBe(partYear);
      expect(statePdfFormLabel(code, "nonresident")).toBe(nonresident);
    }
  });

  it("adds Form 5695, Form 8958 and Schedule R filing-plan sections only when present", () => {
    const energy = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "Solar Co", box1WagesCents: 95_000_00, box2FedWithheldCents: 14_000_00 }],
      form5695: { solarElectricCostCents: 22_000_00, batteryStorageCostCents: 10_000_00, batteryStorageCapacityKwh: 13.5 },
      scheduleR: { spouseAge65OrOlder: false, primaryAge65OrOlder: true, primaryDisabled: false, spouseDisabled: false },
    });
    const energyPlan = buildFilingPlan(energy, calculateReturn(energy));
    const energySerialized = JSON.stringify(energyPlan.sections);
    expect(energyPlan.sections.find((s) => s.id === "form_5695")?.present).toBe(true);
    expect(energySerialized).toContain("Form 5695");
    expect(energyPlan.sections.find((s) => s.id === "form_8958")?.present).toBe(false);

    const mfs = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "TX",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 9_000_00 }],
      form8958: {
        spouseAllocationConfirmed: true,
        wages: { totalCents: 120_000_00, taxpayerCents: 60_000_00, spouseCents: 60_000_00 },
        taxesWithheld: { totalCents: 18_000_00, taxpayerCents: 9_000_00, spouseCents: 9_000_00 },
      },
    });
    const mfsPlan = buildFilingPlan(mfs, calculateReturn(mfs));
    const section = mfsPlan.sections.find((s) => s.id === "form_8958");
    expect(section?.present).toBe(true);
    expect(section?.items.map((i) => i.label).join(" ")).toContain("Form 8958 allocated to spouse");
  });

  it("parses TaxReturnInputSchema once per buildFilingPlan call and supports standalone buildExtraFilingPlanSections", () => {
    const input = richInput();
    const result = calculateReturn(input);
    const parseSpy = vi.spyOn(TaxReturnInputSchema, "parse");
    try {
      buildFilingPlan(input, result);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      parseSpy.mockClear();
      const extra = buildExtraFilingPlanSections(input, result);
      expect(extra.length).toBeGreaterThan(0);
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
    }
  });
});

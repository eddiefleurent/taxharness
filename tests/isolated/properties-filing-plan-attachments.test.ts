import { describe, expect, it, vi } from "vitest";
import { SUPPORTING_FORM_KEYS, SUPPORTING_FORMS } from "../../src/export/federal/supporting-forms.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const d = (dollars: number): number => dollars * 100;

function baseReturn(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "TX",
    federalDependentCredits: { dependents: [] },
    w2s: [],
    ...overrides,
  };
}

describe("paperPacket.requiredAttachments derivation", () => {
  it("lists all withholding statements, triggered schedules/forms, and CA attachments for the 2025 CA high-earner case in IRS sequence order", () => {
    const input = baseReturn({
      state: "CA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: d(260_000),
          box2FedWithheldCents: d(58_000),
          box5MedicareWagesCents: d(260_000),
          box6MedicareWithheldCents: d(4_310),
          state: "CA",
          box16StateWagesCents: d(260_000),
          box17StateWithheldCents: d(22_000),
        },
      ],
      form1099Ints: [
        {
          id: "i1",
          payer: "Bank A",
          box1InterestCents: d(3_200),
          box4FedWithheldCents: d(400),
          state: "CA",
          box17StateWithholdingCents: d(200),
        },
        {
          id: "i2",
          payer: "Bank B",
          box1InterestCents: d(1_100),
          box4FedWithheldCents: d(100),
          state: "CA",
          box17StateWithholdingCents: d(50),
        },
      ],
      form1099Divs: [
        {
          id: "d1",
          payer: "Broker A",
          box1aOrdinaryDividendsCents: d(4_500),
          box1bQualifiedDividendsCents: d(3_500),
          box4FedWithheldCents: d(300),
        },
      ],
      scheduleA: { mortgageInterestCents: d(18_000), stateAndLocalTaxesCents: d(10_000), charitableCashCents: d(4_000) },
    });

    const result = calculateReturn(input);
    const parseSpy = vi.spyOn(TaxReturnInputSchema, "parse");
    let plan: ReturnType<typeof buildFilingPlan>;
    try {
      plan = buildFilingPlan(input, result);
      expect(parseSpy).toHaveBeenCalledTimes(1);
    } finally {
      parseSpy.mockRestore();
    }

    const attachments = plan.paperPacket.requiredAttachments;
    expect(attachments).toContain("W-2 Copy B (attach to front of Form 1040)");
    expect(attachments).toContain("Form 1099-INT (attach to front of Form 1040 — federal tax withheld in Box 4)");
    expect(attachments).toContain("Form 1099-DIV (attach to front of Form 1040 — federal tax withheld in Box 4)");
    expect(attachments).toContain("Schedule 2 (included in Federal packet)");
    expect(attachments).toContain("Schedule A (included in Federal packet)");
    expect(attachments).toContain("Schedule B (included in Federal packet)");
    expect(attachments).toContain("Form 8959 (included in Federal packet)");
    expect(attachments).toContain("Form 8960 (included in Federal packet)");
    expect(attachments).toContain("CA Form 540 (included in CA state packet)");
    expect(attachments).toContain("CA state withholding: W-2 Copy 2 (attach to CA return)");
    expect(attachments).toContain("CA state withholding: Form 1099-INT (attach to CA return)");

    expect(attachments.filter((item) => item.includes("Form 1099-INT (attach to front")).length).toBe(1);
    expect(attachments.filter((item) => item.includes("CA state withholding: Form 1099-INT")).length).toBe(1);

    const idx = (needle: string) => attachments.findIndex((item) => item.includes(needle));
    expect(idx("W-2 Copy B")).toBeLessThan(idx("Form 1099-INT (attach to front"));
    expect(idx("Form 1099-DIV (attach to front")).toBeLessThan(idx("Schedule 2"));
    expect(idx("Schedule 2")).toBeLessThan(idx("Schedule A"));
    expect(idx("Schedule A")).toBeLessThan(idx("Schedule B"));
    expect(idx("Schedule B")).toBeLessThan(idx("Form 8959"));
    expect(idx("Form 8959")).toBeLessThan(idx("Form 8960"));
    expect(idx("Form 8960")).toBeLessThan(idx("CA Form 540"));
    expect(idx("CA Form 540")).toBeLessThan(idx("CA state withholding: W-2 Copy 2"));
  });

  it("emits a checklist entry for every key in SUPPORTING_FORM_KEYS when its trigger predicate returns true", () => {
    expect(SUPPORTING_FORM_KEYS.length).toBeGreaterThanOrEqual(42);
    const input = baseReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(50_000), box2FedWithheldCents: d(5_000) }],
    });
    const result = calculateReturn(input);

    for (const key of SUPPORTING_FORM_KEYS) {
      const spy = vi.spyOn(SUPPORTING_FORMS[key], "triggered").mockReturnValue(true);
      try {
        const plan = buildFilingPlan(input, result);
        expect(plan.paperPacket.requiredAttachments, `key=${key}`).toContain(`${SUPPORTING_FORMS[key].label} (included in Federal packet)`);
      } finally {
        spy.mockRestore();
      }
    }
  });

  it("checks all 10 federal withholding form types, respects spouse filtering, and avoids duplicates", () => {
    const allTenDraft = (filingStatus: "single" | "mfj", owner: "primary" | "spouse"): TaxReturnInputDraft =>
      baseReturn({
        filingStatus,
        w2s: [
          { id: "w1", owner, employer: "Acme", box1WagesCents: d(40_000), box2FedWithheldCents: d(4_000) },
          { id: "w2", owner, employer: "Beta", box1WagesCents: d(10_000), box2FedWithheldCents: d(1_000) },
        ],
        form1099Rs: [
          {
            id: "r1",
            owner,
            payer: "IRA",
            box1GrossDistributionCents: d(5_000),
            box2aTaxableAmountCents: d(5_000),
            box4FedWithheldCents: d(500),
          },
          {
            id: "r2",
            owner,
            payer: "IRA2",
            box1GrossDistributionCents: d(2_000),
            box2aTaxableAmountCents: d(2_000),
            box4FedWithheldCents: d(200),
          },
        ],
        form1099Ints: [{ id: "i1", owner, payer: "Bank", box1InterestCents: d(500), box4FedWithheldCents: d(50) }],
        form1099Divs: [{ id: "d1", owner, payer: "Broker", box1aOrdinaryDividendsCents: d(500), box4FedWithheldCents: d(50) }],
        form1099Gs: [{ id: "g1", owner, payerName: "State", box1UnemploymentCents: d(1_000), box4FederalWithholdingCents: d(100) }],
        form1099Ks: [
          {
            id: "k1",
            owner,
            payerName: "PayApp",
            box1aGrossAmountCents: d(1_000),
            box4FederalWithholdingCents: d(100),
            isPersonalOrNonBusiness: true,
          },
        ],
        formW2Gs: [{ id: "wg1", owner, payerName: "Casino", box1GrossWinningsCents: d(2_000), box4FederalWithholdingCents: d(400) }],
        ssa1099s: [{ recipient: owner, box5NetBenefitsCents: d(12_000), box6FederalTaxWithheldCents: d(1_200) }],
        form1099Necs: [{ id: "n1", owner, payer: "Client", box1NonemployeeCompensationCents: d(3_000), box4FedWithheldCents: d(300) }],
        form1099Miscs: [{ id: "m1", owner, payer: "Publisher", box3OtherIncomeCents: d(1_000), box4FedWithheldCents: d(100) }],
      });

    const singlePrimary = allTenDraft("single", "primary");
    const singlePlan = buildFilingPlan(singlePrimary, calculateReturn(singlePrimary));
    const expectedPrefixes = [
      "W-2 Copy B (attach to front of Form 1040)",
      "Form 1099-R (attach to front of Form 1040",
      "Form 1099-INT (attach to front of Form 1040",
      "Form 1099-DIV (attach to front of Form 1040",
      "Form 1099-G (attach to front of Form 1040",
      "Form 1099-K (attach to front of Form 1040",
      "Form W-2G (attach to front of Form 1040",
      "Form SSA-1099 (attach to front of Form 1040",
      "Form 1099-NEC (attach to front of Form 1040",
      "Form 1099-MISC (attach to front of Form 1040",
    ];
    for (const prefix of expectedPrefixes) {
      const matches = singlePlan.paperPacket.requiredAttachments.filter((item) => item.startsWith(prefix));
      expect(matches.length, prefix).toBe(1);
    }

    const singleSpouse = allTenDraft("single", "spouse");
    const singleSpousePlan = buildFilingPlan(singleSpouse, calculateReturn(singleSpouse));
    for (const prefix of expectedPrefixes) {
      const matches = singleSpousePlan.paperPacket.requiredAttachments.filter((item) => item.startsWith(prefix));
      expect(matches.length, `excluded spouse on single: ${prefix}`).toBe(0);
    }

    const mfjSpouse = allTenDraft("mfj", "spouse");
    const mfjSpousePlan = buildFilingPlan(mfjSpouse, calculateReturn(mfjSpouse));
    for (const prefix of expectedPrefixes) {
      const matches = mfjSpousePlan.paperPacket.requiredAttachments.filter((item) => item.startsWith(prefix));
      expect(matches.length, `included spouse on mfj: ${prefix}`).toBe(1);
    }
  });

  it("handles Schedule D lot and non-lot triggers, omits Schedule D when line 7b scheduleDNotRequired applies, and includes Schedule 8812 and Form 8949", () => {
    const capGainDistOnly = baseReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(6_000) }],
      form1099Divs: [{ id: "d1", payer: "Vanguard", box1aOrdinaryDividendsCents: d(500), box2aCapitalGainDistCents: d(2_000) }],
    });
    const distPlan = buildFilingPlan(capGainDistOnly, calculateReturn(capGainDistOnly));
    expect(distPlan.paperPacket.requiredAttachments).not.toContain("Schedule D (included in Federal packet)");
    expect(distPlan.paperPacket.requiredAttachments).not.toContain("Form 8949 (included in Federal packet)");

    const nonLotCases: Array<{ name: string; overrides: Partial<TaxReturnInputDraft> }> = [
      { name: "K-1 short-term", overrides: { k1ShortTermCapitalGainCents: d(1_500) } },
      { name: "K-1 long-term", overrides: { k1LongTermCapitalGainCents: d(2_500) } },
      { name: "Form 4797 Section 1231 gain", overrides: { form4797Section1231GainCents: d(4_000) } },
      { name: "prior ST loss carryforward", overrides: { priorShortTermLossCarryforwardCents: d(3_000) } },
      { name: "prior LT loss carryforward", overrides: { priorLongTermLossCarryforwardCents: d(5_000) } },
    ];
    for (const testCase of nonLotCases) {
      const input = baseReturn({
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(60_000), box2FedWithheldCents: d(6_000) }],
        ...testCase.overrides,
      });
      const plan = buildFilingPlan(input, calculateReturn(input));
      expect(plan.paperPacket.requiredAttachments, testCase.name).toContain("Schedule D (included in Federal packet)");
      expect(plan.paperPacket.requiredAttachments, testCase.name).not.toContain("Form 8949 (included in Federal packet)");
    }

    const lotsAndK1AndDependent = baseReturn({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(75_000), box2FedWithheldCents: d(7_500) }],
      k1LongTermCapitalGainCents: d(1_000),
      capitalLots: [
        {
          id: "lot1",
          source: "1099-b",
          broker: "Fidelity",
          description: "AAPL",
          dateAcquired: "2023-01-10",
          dateSold: "2025-06-15",
          proceedsCents: d(12_000),
          costBasisCents: d(10_000),
          term: "long",
          covered: true,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
    });
    const combinedPlan = buildFilingPlan(lotsAndK1AndDependent, calculateReturn(lotsAndK1AndDependent));
    const list = combinedPlan.paperPacket.requiredAttachments;
    expect(list.filter((item) => item === "Schedule D (included in Federal packet)").length).toBe(1);
    expect(list).toContain("Form 8949 (included in Federal packet)");
    expect(list).toContain("Schedule 8812 (included in Federal packet)");
    expect(list.indexOf("Schedule D (included in Federal packet)")).toBeLessThan(list.indexOf("Form 8949 (included in Federal packet)"));
    expect(list.indexOf("Form 8949 (included in Federal packet)")).toBeLessThan(list.indexOf("Schedule 8812 (included in Federal packet)"));
  });

  it("marks supporting, core, and state forms as manual when paperPacket.supported is false", () => {
    const input2024 = baseReturn({
      taxYear: 2024,
      state: "CA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: d(90_000),
          box2FedWithheldCents: d(14_000),
          state: "CA",
          box16StateWagesCents: d(90_000),
          box17StateWithheldCents: d(5_000),
        },
      ],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(2_000), box4FedWithheldCents: d(200) }],
      scheduleCBusinesses: [{ owner: "primary", grossReceiptsCents: d(15_000), suppliesCents: d(3_000) }],
    });
    const plan = buildFilingPlan(input2024, calculateReturn(input2024));
    expect(plan.paperPacket.supported).toBe(false);
    const list = plan.paperPacket.requiredAttachments;
    expect(list.some((item) => item.includes("included in Federal packet"))).toBe(false);
    expect(list.some((item) => item.includes("included in CA state packet"))).toBe(false);
    expect(list).toContain("Schedule B (complete and attach manually — official PDF packet not bundled for 2024)");
    expect(list).toContain("Schedule C (complete and attach manually — official PDF packet not bundled for 2024)");
    expect(list).toContain("Schedule SE (complete and attach manually — official PDF packet not bundled for 2024)");
    expect(list).toContain("CA Form 540 (complete and attach manually — official PDF packet not bundled for 2024)");
  });

  it("includes state returns, worksheet fallbacks, and state withholding copies for multi-state, part-year, and worksheet-tier returns", () => {
    const partYearNyNj = baseReturn({
      state: "NY",
      partYearStates: [
        { state: "NY", residency: "part_year", apportionmentRatio: 0.5, residentDays: 180 },
        { state: "NJ", residency: "part_year", apportionmentRatio: 0.5, residentDays: 185 },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "East Co",
          box1WagesCents: d(120_000),
          box2FedWithheldCents: d(20_000),
          state: "NY",
          box16StateWagesCents: d(60_000),
          box17StateWithheldCents: d(3_500),
          additionalStates: [{ state: "NJ", incomeCents: d(60_000), withheldCents: d(2_500) }],
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "Plan",
          box1GrossDistributionCents: d(5_000),
          box2aTaxableAmountCents: d(5_000),
          state: "NJ",
          stateWithheldCents: d(300),
        },
      ],
    });
    const pyPlan = buildFilingPlan(partYearNyNj, calculateReturn(partYearNyNj));
    const pyList = pyPlan.paperPacket.requiredAttachments;
    expect(pyList.some((item) => item.includes("IT-203") && item.includes("included in NY state packet"))).toBe(true);
    expect(pyList).toContain("NY state withholding: W-2 Copy 2 (attach to NY return)");
    expect(pyList.some((item) => item.includes("NJ-1040") && item.includes("included in NJ state packet"))).toBe(true);
    expect(pyList).toContain("NJ state withholding: W-2 Copy 2 (attach to NJ return)");
    expect(pyList).toContain("NJ state withholding: Form 1099-R (attach to NJ return)");

    const njHigh = baseReturn({
      state: "NJ",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Big Co",
          box1WagesCents: d(1_200_000),
          box2FedWithheldCents: d(350_000),
          state: "NJ",
          box16StateWagesCents: d(1_200_000),
          box17StateWithheldCents: d(110_000),
        },
      ],
    });
    const njHighPlan = buildFilingPlan(njHigh, calculateReturn(njHigh));
    expect(
      njHighPlan.paperPacket.requiredAttachments.some((item) => item.includes("NJ-1040") && !item.includes("worksheet fallback")),
    ).toBe(true);

    const ctReturn = baseReturn({
      state: "CT",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Hartford Co",
          box1WagesCents: d(85_000),
          box2FedWithheldCents: d(12_000),
          state: "CT",
          box16StateWagesCents: d(85_000),
          box17StateWithheldCents: d(4_000),
        },
      ],
    });
    const ctPlan = buildFilingPlan(ctReturn, calculateReturn(ctReturn));
    expect(ctPlan.paperPacket.requiredAttachments.some((item) => item.includes("CT") && item.includes("filing worksheet included"))).toBe(
      true,
    );
    expect(ctPlan.paperPacket.requiredAttachments).toContain("CT state withholding: W-2 Copy 2 (attach to CT return)");
  });
});

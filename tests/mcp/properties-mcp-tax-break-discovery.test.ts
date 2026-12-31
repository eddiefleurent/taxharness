import { spawn } from "node:child_process";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { discoverEligibleTaxBreaks, type EligibleTaxBreak } from "../../src/mcp/core/tax-break-discovery.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { MCP_LOCAL_SERVER } from "../helpers/mcp-server.js";

const dollars = (amount: number): number => amount * 100;

function parseAndDiscover(draft: TaxReturnInputDraft): EligibleTaxBreak[] {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  return discoverEligibleTaxBreaks(input, result);
}

function checkGapsBreaks(input: Record<string, unknown>): EligibleTaxBreak[] {
  const res = dispatchReasoningTool("taxharness_check_gaps", { input });
  expect(res.isError).not.toBe(true);
  const payload = JSON.parse(res.content[0]?.text ?? "{}") as { eligibleTaxBreaks?: EligibleTaxBreak[] };
  expect(Array.isArray(payload.eligibleTaxBreaks)).toBe(true);
  return payload.eligibleTaxBreaks ?? [];
}

function byId(breaks: EligibleTaxBreak[]): Map<string, EligibleTaxBreak> {
  return new Map(breaks.map((item) => [item.id, item]));
}

function expectRanked(breaks: EligibleTaxBreak[]): void {
  for (let i = 1; i < breaks.length; i += 1) {
    const prev = breaks[i - 1];
    const curr = breaks[i];
    if (!prev || !curr) continue;
    if (prev.maxPotentialBenefitCents === null) {
      expect(curr.maxPotentialBenefitCents).toBeNull();
    } else if (curr.maxPotentialBenefitCents !== null) {
      expect(prev.maxPotentialBenefitCents).toBeGreaterThanOrEqual(curr.maxPotentialBenefitCents);
    }
  }
}

describe("Property: deterministic tax-break eligibility discovery", () => {
  it("excludes Saver's Credit, EITC, Student Loan Interest, Education Credits, and OBBB senior/auto/tips/overtime for phased-out high earners", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"single" | "mfj">("single", "mfj"),
        fc.constantFrom<2025 | 2026>(2025, 2026),
        fc.integer({ min: 600_000, max: 1_200_000 }),
        (filingStatus, taxYear, wageDollars) => {
          const breaks = parseAndDiscover({
            taxYear,
            filingStatus,
            state: "TX",
            roundingMode: "wholeDollar",
            federalDependentCredits: { dependents: [] },
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Corp",
                box1WagesCents: dollars(wageDollars),
                box2FedWithheldCents: dollars(Math.floor(wageDollars / 4)),
                box13: { retirementPlan: true },
              },
            ],
          });
          const ids = breaks.map((b) => b.id);
          expect(ids).not.toContain("savers_credit");
          expect(ids).not.toContain("eitc");
          expect(ids).not.toContain("student_loan_interest");
          expect(ids).not.toContain("education_credits");
          expect(ids).not.toContain("obbb_senior");
          expect(ids).not.toContain("obbb_auto_loan_interest");
          expect(ids).not.toContain("obbb_tips");
          expect(ids).not.toContain("obbb_overtime");
          expect(ids).not.toContain("traditional_ira");
          expectRanked(breaks);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("surfaces eligible federal breaks with exact inputField hints for low/moderate AGI filers", () => {
    fc.assert(
      fc.property(fc.integer({ min: 16_000, max: 18_500 }), (wageDollars) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "TX",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            { id: "w1", owner: "primary", employer: "Shop", box1WagesCents: dollars(wageDollars), box2FedWithheldCents: dollars(1_500) },
          ],
        };
        const base = calculateReturn(draft);
        const breaks = parseAndDiscover(draft);
        const map = byId(breaks);
        const withEitc = calculateReturn({
          ...draft,
          earnedIncomeCredit: { qualifyingChildrenCount: 0, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
        });
        const withAotc = calculateReturn({
          ...draft,
          form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: dollars(4_000), meetsAotcEligibility: true }] },
        });
        expect(map.get("eitc")?.inputField).toBe("earnedIncomeCredit");
        expect(map.get("eitc")?.maxPotentialBenefitCents).toBe(withEitc.federal.refundOrOwedCents - base.federal.refundOrOwedCents);
        expect(map.get("savers_credit")?.inputField).toBe("saversCredit");
        expect(map.get("student_loan_interest")?.inputField).toBe("studentLoanInterest.interestPaidCents");
        expect(map.get("education_credits")?.inputField).toBe("form8863.students");
        expect(map.get("education_credits")?.maxPotentialBenefitCents).toBe(
          withAotc.federal.refundOrOwedCents - base.federal.refundOrOwedCents,
        );
        expect(map.get("traditional_ira")?.inputField).toBe("iraDeduction.primary.traditionalContributionCents");
        expect(map.get("hsa_contribution")?.inputField).toBe("hsa");
        expect(map.get("educator_expenses")?.inputField).toBe("educatorExpenses.primaryExpensesCents");
        expect(map.get("obbb_tips")?.inputField).toBe("obbbDeductions.qualifiedTipsCents");
        expect(map.get("obbb_overtime")?.inputField).toBe("obbbDeductions.qualifiedOvertimeCents");
        expect(map.get("obbb_senior")?.inputField).toBe("primaryAge");
        expect(map.get("obbb_auto_loan_interest")?.inputField).toBe("obbbDeductions.qualifiedAutoLoanInterestCents");
        expect(map.has("obbb_non_itemizer_charitable")).toBe(false);
        expect(breaks.every((b) => b.scope === "federal")).toBe(true);
        expectRanked(breaks);
      }),
      { numRuns: 15 },
    );
  });

  it("gates OBBB deductions by tax year and senior age eligibility and omits 2024 OBBB breaks", () => {
    const base = {
      filingStatus: "single" as const,
      state: "FL" as const,
      roundingMode: "wholeDollar" as const,
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: dollars(45_000), box2FedWithheldCents: dollars(5_000) }],
    };

    const y2024Ids = parseAndDiscover({ ...base, taxYear: 2024 }).map((b) => b.id);
    expect(y2024Ids).not.toContain("obbb_tips");
    expect(y2024Ids).not.toContain("obbb_overtime");
    expect(y2024Ids).not.toContain("obbb_senior");
    expect(y2024Ids).not.toContain("obbb_auto_loan_interest");
    expect(y2024Ids).not.toContain("obbb_non_itemizer_charitable");

    const young2025Ids = parseAndDiscover({ ...base, taxYear: 2025, primaryAge: 34 }).map((b) => b.id);
    expect(young2025Ids).not.toContain("obbb_senior");
    expect(young2025Ids).toContain("obbb_tips");

    const senior2025Ids = parseAndDiscover({ ...base, taxYear: 2025, primaryAge: 68 }).map((b) => b.id);
    expect(senior2025Ids).not.toContain("obbb_senior");

    const y2026Ids = parseAndDiscover({ ...base, taxYear: 2026, primaryAge: 34 }).map((b) => b.id);
    expect(y2026Ids).toContain("obbb_non_itemizer_charitable");
  });

  it("omits breaks already claimed or explicitly ruled out on the return", () => {
    const breaks = parseAndDiscover({
      taxYear: 2026,
      filingStatus: "mfj",
      primaryAge: 40,
      spouseAge: 38,
      state: "MA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [{ age: 6, qualifyingChildUnder17: true }] },
      w2s: [
        { id: "w1", owner: "primary", employer: "A", box1WagesCents: dollars(28_000), box2FedWithheldCents: dollars(2_000) },
        { id: "w2", owner: "spouse", employer: "B", box1WagesCents: dollars(12_000), box2FedWithheldCents: dollars(1_000) },
      ],
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true, allRequiredSsnsValidForEmployment: true },
      saversCredit: { primary: { contributionsCents: dollars(1_000), distributionsCents: 0 } },
      dependentCareExpensesCents: dollars(2_000),
      form8863: { students: [{ id: "s1", creditType: "aotc", qualifiedExpensesCents: dollars(4_000) }] },
      iraDeduction: { primary: { traditionalContributionCents: dollars(2_000), rothContributionCents: 0 } },
      hsa: { coverage: "family", directContributionsCents: dollars(1_000) },
      studentLoanInterest: { interestPaidCents: dollars(500) },
      educatorExpenses: { primaryExpensesCents: dollars(250), spouseExpensesCents: 0 },
      obbbDeductions: {
        qualifiedTipsCents: dollars(1_000),
        qualifiedOvertimeCents: dollars(1_000),
        qualifiedAutoLoanInterestCents: dollars(1_000),
        nonItemizerCharitableCashCents: dollars(500),
      },
      maRentPaidCents: dollars(12_000),
    });

    const ids = breaks.map((b) => b.id);
    for (const claimed of [
      "eitc",
      "savers_credit",
      "child_dependent_care_credit",
      "education_credits",
      "traditional_ira",
      "hsa_contribution",
      "student_loan_interest",
      "educator_expenses",
      "obbb_tips",
      "obbb_overtime",
      "obbb_senior",
      "obbb_auto_loan_interest",
      "obbb_non_itemizer_charitable",
      "ma_rental_deduction",
    ]) {
      expect(ids).not.toContain(claimed);
    }
  });

  it("scopes state breaks strictly to taxpayers filing in that state", () => {
    const cases: readonly [string, string, string][] = [
      ["MA", "ma_rental_deduction", "maRentPaidCents"],
      ["CA", "ca_renters_credit", "caRentersCredit"],
      ["NJ", "nj_property_tax_benefit", "scheduleA.realEstateTaxesCents"],
      ["MN", "mn_charitable_subtraction", "obbbDeductions.nonItemizerCharitableCashCents"],
      ["WI", "wi_school_property_tax_credit", "scheduleA.realEstateTaxesCents"],
      ["IN", "in_renters_deduction", "inRentPaidCents"],
      ["IL", "il_property_tax_credit", "ilCredits.propertyTaxCents"],
      ["NY", "ny_real_property_tax_credit", "nyRealPropertyTaxCredit"],
      ["SC", "sc_529_deduction", "scOtherSubtractionsCents"],
      ["OR", "or_kicker_credit", "or2024TaxLiabilityCents"],
    ];

    fc.assert(
      fc.property(fc.integer({ min: 0, max: cases.length - 1 }), (index) => {
        const selected = cases[index];
        if (!selected) return;
        const [stateCode, expectedId, expectedField] = selected;
        const wages = stateCode === "NY" ? dollars(15_000) : dollars(40_000);
        const breaks = parseAndDiscover({
          taxYear: 2025,
          filingStatus: "single",
          state: stateCode as TaxReturnInputDraft["state"],
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: wages, box2FedWithheldCents: dollars(2_000) }],
        });
        const stateBreaks = breaks.filter((b) => b.scope !== "federal");
        expect(stateBreaks.every((b) => b.scope === stateCode)).toBe(true);
        const match = stateBreaks.find((b) => b.id === expectedId);
        expect(match?.inputField).toBe(expectedField);
        for (const [otherState, otherId] of cases) {
          if (otherState !== stateCode) {
            expect(stateBreaks.map((b) => b.id)).not.toContain(otherId);
          }
        }
      }),
      { numRuns: 20 },
    );

    const nonresident = parseAndDiscover({
      taxYear: 2025,
      filingStatus: "single",
      partYearStates: [{ state: "CA", residency: "nonresident", apportionmentRatio: 0.5 }],
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: dollars(30_000), box2FedWithheldCents: dollars(2_000) }],
    });
    expect(nonresident.filter((b) => b.scope === "CA")).toHaveLength(0);
  });

  it("exposes eligibleTaxBreaks through taxharness_check_gaps and inside taxharness_code_execute", async () => {
    const sampleInput = {
      taxYear: 2025,
      filingStatus: "single",
      state: "MA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: dollars(18_000), box2FedWithheldCents: dollars(1_500) }],
    };

    const direct = checkGapsBreaks(sampleInput);
    const directMap = byId(direct);
    expect(directMap.get("ma_rental_deduction")?.maxPotentialBenefitCents).toBe(dollars(200));
    expect(directMap.get("eitc")?.maxPotentialBenefitCents).toBe(dollars(116));

    const req = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "taxharness_code_execute",
        arguments: {
          code: `const res = await taxharness.check_gaps({ input: ${JSON.stringify(sampleInput)} }); return res.eligibleTaxBreaks.map((b) => ({ id: b.id, scope: b.scope, inputField: b.inputField }));`,
        },
      },
    });
    const stdout = await new Promise<string>((done, fail) => {
      const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        out += chunk;
      });
      child.on("error", fail).on("close", () => done(out));
      child.stdin.end(`${req}\n`);
    });
    const parsed = JSON.parse(stdout.trim()) as {
      result?: { isError?: boolean; structuredContent?: { result?: Array<{ id: string; scope: string; inputField: string }> } };
    };
    expect(parsed.result?.isError).not.toBe(true);
    const codeRows = parsed.result?.structuredContent?.result ?? [];
    expect(codeRows).toEqual(direct.map(({ id, scope, inputField }) => ({ id, scope, inputField })));

    const blockedReq = JSON.stringify({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: {
        name: "taxharness_code_execute",
        arguments: { code: 'return await taxharness.check_gaps({ workspace: "demo", inventory: [] });' },
      },
    });
    const blockedOut = await new Promise<string>((done, fail) => {
      const child = spawn("bun", [MCP_LOCAL_SERVER], { stdio: ["pipe", "pipe", "pipe"] });
      let out = "";
      child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
        out += chunk;
      });
      child.on("error", fail).on("close", () => done(out));
      child.stdin.end(`${blockedReq}\n`);
    });
    const blocked = JSON.parse(blockedOut.trim()) as { result?: { isError?: boolean; content?: Array<{ text?: string }> } };
    expect(blocked.result?.isError).toBe(true);
    expect(blocked.result?.content?.[0]?.text ?? "").toContain("read-only local tools only");
  }, 30_000);
});

describe("Property: discovery respects income adjustments and already credited inputs", () => {
  function discover(wages: number, overrides: Partial<TaxReturnInputDraft> = {}) {
    return byId(
      parseAndDiscover({
        taxYear: 2025,
        filingStatus: "single",
        state: "TX",
        primaryAge: 35,
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Corp",
            box1WagesCents: dollars(wages),
            box2FedWithheldCents: 0,
            box13: { retirementPlan: true },
          },
        ],
        ...overrides,
      }),
    );
  }

  it("suppresses the Illinois prompt when Schedule A supplies the credit base", () => {
    expect(discover(60000, { state: "IL" }).has("il_property_tax_credit")).toBe(true);
    expect(discover(60000, { state: "IL", scheduleA: { realEstateTaxesCents: dollars(3000) } }).has("il_property_tax_credit")).toBe(false);
  });

  it("restores foreign earnings and housing exclusions for student loan eligibility", () => {
    expect(discover(60000).has("student_loan_interest")).toBe(true);
    for (const housing of [0, 45000]) {
      expect(
        discover(60000, {
          form2555: { foreignEarnedIncomeExclusionCents: dollars(60000 - housing), foreignHousingExclusionCents: dollars(housing) },
        }).has("student_loan_interest"),
      ).toBe(false);
    }
  });

  it("uses the one-child nonjoint EITC cutoff for surviving spouses", () => {
    const joint: Partial<TaxReturnInputDraft> = {
      filingStatus: "mfj",
      federalDependentCredits: { dependents: [{ age: 6, qualifyingChildUnder17: true }] },
    };
    expect(discover(52000, joint).has("eitc")).toBe(true);
    expect(discover(52000, { ...joint, qualifyingSurvivingSpouse: true }).has("eitc")).toBe(false);
  });

  it("asks for the other spouse's age after one senior deduction", () => {
    const senior = { filingStatus: "mfj", primaryAge: 70 } as const;
    expect(discover(80000, senior).get("obbb_senior")).toMatchObject({ inputField: "spouseAge", maxPotentialBenefitCents: dollars(912) });
    expect(discover(80000, { ...senior, spouseAge: 70 }).has("obbb_senior")).toBe(false);
  });

  it("keeps EITC available for business gains below the AGI cutoff", () => {
    expect(discover(5000, { form4797Section1231GainCents: dollars(12500) }).has("eitc")).toBe(true);
    expect(discover(5000, { form4797Section1231GainCents: dollars(20000) }).has("eitc")).toBe(false);
  });

  it("tests workplace IRA eligibility before deducting student loan interest", () => {
    const loan = { studentLoanInterest: { interestPaidCents: dollars(2500) } };
    expect(discover(88999, loan).has("traditional_ira")).toBe(true);
    expect(discover(89000, loan).has("traditional_ira")).toBe(false);
  });
});

describe("Property: modular federal and Oregon modeled tax-break discovery", () => {
  const baseSingle = (taxYear: 2022 | 2023 | 2024 | 2025 | 2026, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
    taxYear,
    filingStatus: "single",
    state: "TX",
    primaryAge: 42,
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    ...overrides,
  });

  function calc(draft: TaxReturnInputDraft) {
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    return { input, result, breaks: discoverEligibleTaxBreaks(input, result) };
  }

  it("surfaces SE retirement, SE health insurance, and home office for profitable Schedule C filers with counterfactual savings", () => {
    fc.assert(
      fc.property(fc.constantFrom<2024 | 2025 | 2026>(2024, 2025, 2026), fc.integer({ min: 40_000, max: 180_000 }), (taxYear, profit) => {
        const baseDraft = baseSingle(taxYear, { scheduleCNetProfitCents: dollars(profit) });
        const base = calc(baseDraft);
        const map = byId(base.breaks);
        expect(map.get("se_retirement")?.inputField).toBe("seRetirement");
        expect(map.get("se_retirement")?.maxPotentialBenefitCents).toBeGreaterThan(0);
        expect(map.get("se_health_insurance")?.inputField).toBe("seHealthInsurance");
        expect(map.get("home_office")?.inputField).toBe("homeOffice");
        expect(map.get("home_office")?.maxPotentialBenefitCents).toBeGreaterThan(0);
        expectRanked(base.breaks);

        const withSeRet = calc({
          ...baseDraft,
          seRetirement: { planType: "sep_ira", employerContributionCents: dollars(5_000), employeeDeferralCents: 0 },
        });
        expect(byId(withSeRet.breaks).has("se_retirement")).toBe(false);
        expect(withSeRet.result.federal.totalTaxCents).toBeLessThan(base.result.federal.totalTaxCents);

        const withHealth = calc({ ...baseDraft, seHealthInsurance: { premiumsPaidCents: dollars(4_800) } });
        expect(byId(withHealth.breaks).has("se_health_insurance")).toBe(false);
        expect(withHealth.result.federal.totalTaxCents).toBeLessThan(base.result.federal.totalTaxCents);

        const withHome = calc({ ...baseDraft, homeOffice: { method: "simplified", squareFeet: 200 } });
        expect(byId(withHome.breaks).has("home_office")).toBe(false);
        expect(withHome.result.federal.totalTaxCents).toBeLessThan(base.result.federal.totalTaxCents);
      }),
      { numRuns: 12 },
    );

    const bizSep = calc(
      baseSingle(2025, {
        scheduleCBusinesses: [
          { id: "b1", owner: "primary", businessName: "Studio", grossReceiptsCents: dollars(90_000), sepContributionCents: dollars(5_000) },
        ],
      }),
    );
    expect(byId(bizSep.breaks).has("se_retirement")).toBe(false);

    const zeroIds = calc(baseSingle(2025, { scheduleCNetProfitCents: 0 })).breaks.map((b) => b.id);
    expect(zeroIds).not.toContain("se_retirement");
    expect(zeroIds).not.toContain("se_health_insurance");
    expect(zeroIds).not.toContain("home_office");
  });

  it("gates QCD by age 70+ and taxable non-conversion IRA distributions with counterfactual savings", () => {
    const iraForm = (amountDollars: number, overrides: Record<string, unknown> = {}) => ({
      id: "r1",
      owner: "primary" as const,
      payer: "Custodian",
      box1GrossDistributionCents: dollars(amountDollars),
      box2aTaxableAmountCents: dollars(amountDollars),
      box7DistributionCode: "7",
      iraSepSimple: true,
      ...overrides,
    });

    fc.assert(
      fc.property(fc.integer({ min: 71, max: 85 }), fc.integer({ min: 30_000, max: 140_000 }), (age, iraDollars) => {
        const baseDraft = baseSingle(2025, { primaryAge: age, form1099Rs: [iraForm(iraDollars)] });
        const base = calc(baseDraft);
        const qcdBreak = byId(base.breaks).get("qcd");
        expect(qcdBreak?.inputField).toBe("qcd");
        expect(qcdBreak?.maxPotentialBenefitCents).toBeGreaterThan(0);
        expectRanked(base.breaks);

        const withQcd = calc({ ...baseDraft, qcd: { primary: { distributionCents: dollars(10_000) } } });
        expect(byId(withQcd.breaks).has("qcd")).toBe(false);
        expect(withQcd.result.federal.totalTaxCents).toBeLessThan(base.result.federal.totalTaxCents);
      }),
      { numRuns: 10 },
    );

    expect(byId(calc(baseSingle(2025, { primaryAge: 70, form1099Rs: [iraForm(40_000)] })).breaks).has("qcd")).toBe(true);
    expect(byId(calc(baseSingle(2025, { primaryAge: 69, form1099Rs: [iraForm(40_000)] })).breaks).has("qcd")).toBe(false);
    expect(
      byId(calc(baseSingle(2025, { primaryAge: 75, form1099Rs: [iraForm(40_000, { isRothConversion: true })] })).breaks).has("qcd"),
    ).toBe(false);
    expect(
      byId(calc(baseSingle(2025, { primaryAge: 75, form1099Rs: [iraForm(40_000, { box7DistributionCode: "Q" })] })).breaks).has("qcd"),
    ).toBe(false);
    expect(byId(calc(baseSingle(2025, { primaryAge: 75, form1099Rs: [iraForm(40_000, { iraSepSimple: false })] })).breaks).has("qcd")).toBe(
      false,
    );
  });

  it("surfaces Form 5695 for TY2022-TY2025 positive tax returns and excludes TY2026 and zero-tax returns", () => {
    const w2 = (amountDollars: number) => [
      { id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: dollars(amountDollars), box2FedWithheldCents: 0 },
    ];
    fc.assert(
      fc.property(
        fc.constantFrom<2022 | 2023 | 2024 | 2025>(2022, 2023, 2024, 2025),
        fc.integer({ min: 50_000, max: 150_000 }),
        (taxYear, wageDollars) => {
          const baseDraft = baseSingle(taxYear, { w2s: w2(wageDollars) });
          const base = calc(baseDraft);
          const energyBreak = byId(base.breaks).get("residential_energy_credits");
          expect(energyBreak?.inputField).toBe("form5695");
          expect(energyBreak?.maxPotentialBenefitCents).toBeGreaterThan(0);
          expectRanked(base.breaks);

          const withSolar = calc({ ...baseDraft, form5695: { solarElectricCostCents: dollars(20_000) } });
          expect(byId(withSolar.breaks).has("residential_energy_credits")).toBe(false);
          expect(withSolar.result.federal.totalTaxCents).toBeLessThan(base.result.federal.totalTaxCents);
        },
      ),
      { numRuns: 10 },
    );

    expect(byId(calc(baseSingle(2026, { w2s: w2(90_000) })).breaks).has("residential_energy_credits")).toBe(false);
    expect(byId(calc(baseSingle(2025, { w2s: w2(8_000) })).breaks).has("residential_energy_credits")).toBe(false);
  });

  it("surfaces 2025 Oregon kicker credit for full-year, part-year, and nonresident filers and verifies counterfactual Oregon savings", () => {
    const w2 = [{ id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: dollars(80_000), box2FedWithheldCents: 0 }];
    fc.assert(
      fc.property(
        fc.constantFrom<"full_year" | "part_year" | "nonresident">("full_year", "part_year", "nonresident"),
        fc.integer({ min: 1_000, max: 15_000 }),
        (res, liab) => {
          const baseDraft = baseSingle(2025, {
            w2s: w2,
            ...(res === "full_year"
              ? { state: "OR" as const }
              : { state: "none" as const, partYearStates: [{ state: "OR" as const, residency: res, apportionmentRatio: 0.6 }] }),
          });
          const base = calc(baseDraft);
          const orBreak = byId(base.breaks).get("or_kicker_credit");
          expect(orBreak?.scope).toBe("OR");
          expect(orBreak?.inputField).toBe("or2024TaxLiabilityCents");
          expect(orBreak?.maxPotentialBenefitCents).toBeNull();
          expectRanked(base.breaks);

          const withKicker = calc({ ...baseDraft, or2024TaxLiabilityCents: dollars(liab) });
          expect(byId(withKicker.breaks).has("or_kicker_credit")).toBe(false);
          const baseOr = base.result.stateReturns?.find((s) => s.code === "OR") ?? base.result.state;
          const nextOr = withKicker.result.stateReturns?.find((s) => s.code === "OR") ?? withKicker.result.state;
          expect(baseOr.status === "calculated" && nextOr.status === "calculated").toBe(true);
          if (baseOr.status === "calculated" && nextOr.status === "calculated") {
            expect(nextOr.refundCents - nextOr.amountOwedCents).toBeGreaterThan(baseOr.refundCents - baseOr.amountOwedCents);
          }
        },
      ),
      { numRuns: 15 },
    );

    for (const taxYear of [2024, 2026] as const) {
      expect(byId(calc(baseSingle(taxYear, { state: "OR", w2s: w2 })).breaks).has("or_kicker_credit")).toBe(false);
    }
    const nonOr = calc(baseSingle(2025, { state: "CA", w2s: w2 }));
    expect(byId(nonOr.breaks).has("or_kicker_credit")).toBe(false);
  });
});

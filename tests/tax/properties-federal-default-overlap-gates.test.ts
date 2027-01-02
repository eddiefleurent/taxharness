import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, type ExportBlockedBody, evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { runProperty } from "../helpers/property-harness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

const dollars = (n: number): number => n * 100;
const TARGET_YEARS: readonly TaxYear[] = [2025, 2026];

function baseReturn(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return cleanReturn({
    taxYear,
    state: "none",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state: "",
        box1WagesCents: dollars(120_000),
        box2FedWithheldCents: dollars(30_000),
        box3SsWagesCents: dollars(120_000),
      },
    ],
    ...overrides,
  });
}

function assertConfirmableGate(draft: TaxReturnInputDraft, code: string): ReturnType<typeof calculateReturn> {
  const policy = warningReadinessPolicy(code);
  expect(policy?.disposition).toBe("confirmable");
  expect(typeof policy?.manualStep).toBe("string");
  expect(typeof policy?.confirmLabel).toBe("string");
  expect(typeof policy?.confirmedSummary).toBe("string");

  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  expect(result.warnings.some((w) => w.code === code)).toBe(true);

  const readiness = filingReadiness(draft, result);
  expect(readiness.status).toBe("draft");
  const reason = readiness.reasons.find((r) => r.code === code);
  expect(reason?.code).toBe(code);
  expect(reason?.confirmable).toBe(true);
  expect(reason?.confirmLabel).toBe(policy?.confirmLabel);
  expect(readiness.manualSteps.some((s) => s.code === code && s.confirmable === true)).toBe(true);

  const blockedGate = evaluateExportGate(draft, result);
  expect(blockedGate.ok).toBe(false);
  if (!blockedGate.ok) {
    expect(blockedGate.response.status).toBe(422);
    expect(blockedGate.response.headers.get("X-TaxHarness-Readiness")).toBe("draft");
  }

  const confirmedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: [code] };
  expect(TaxReturnInputSchema.safeParse(confirmedDraft).success).toBe(true);
  const confirmedResult = calculateReturn(confirmedDraft);
  expect(confirmedResult.invariants).toEqual([]);
  expect(confirmedResult.federal.totalTaxCents).toBe(result.federal.totalTaxCents);
  expect(confirmedResult.federal.taxableIraAndPensionCents).toBe(result.federal.taxableIraAndPensionCents);
  expect(confirmedResult.federal.childAndDependentCareCreditCents).toBe(result.federal.childAndDependentCareCreditCents);
  expect(confirmedResult.federal.deductionCents).toBe(result.federal.deductionCents);
  expect(confirmedResult.federal.form4952?.deductibleCents).toBe(result.federal.form4952?.deductibleCents);
  expect(confirmedResult.federal.niitCents).toBe(result.federal.niitCents);

  const confirmedReadiness = filingReadiness(confirmedDraft, confirmedResult);
  expect(confirmedReadiness.status).toBe("ready");
  expect(confirmedReadiness.reasons).toEqual([]);
  expect(evaluateExportGate(confirmedDraft, confirmedResult).ok).toBe(true);
  return result;
}

describe("Federal default and overlap confirmable readiness gates", () => {
  it("property: FORM_1099R_EXCESS_RETURN_MISSING_BOX2A gates TY2025 and TY2026 exports until Box 2a or confirmation is supplied", () => {
    runProperty({
      name: "form1099r excess return missing box2a confirmable gate",
      runs: 25,
      baseSeed: 0x1099_802a,
      generate: (rng) => ({
        taxYear: rng.pick(TARGET_YEARS),
        code: rng.pick(["8", "P", "J8", "JP"] as const),
        grossDollars: rng.int(1_000, 12_000),
      }),
      check: ({ taxYear, code, grossDollars }) => {
        const draft = baseReturn(taxYear, {
          primaryAge: 35,
          form1099Rs: [
            {
              id: "r-excess-1",
              payer: "IRA Custodian",
              box1GrossDistributionCents: dollars(grossDollars),
              box7DistributionCode: code,
              iraSepSimple: !code.startsWith("J"),
              recipientUnderAge59Half: true,
            },
          ],
        });
        const result = assertConfirmableGate(draft, "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A");
        expect(result.federal.taxableIraAndPensionCents).toBe(0);

        const resolved: TaxReturnInputDraft = { ...draft, form1099Rs: [{ ...draft.form1099Rs![0]!, box2aTaxableAmountCents: 0 }] };
        const resolvedResult = calculateReturn(resolved);
        expect(resolvedResult.warnings.some((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A")).toBe(false);
        expect(filingReadiness(resolved, resolvedResult).status).toBe("ready");
      },
    });
  });

  it("property: FORM_2441_OVERLAPPING_DEEMED_MONTHS gates TY2025 and TY2026 MFJ exports until overlap is removed or confirmed", () => {
    runProperty({
      name: "form2441 overlapping deemed months confirmable gate",
      runs: 25,
      baseSeed: 0x2441_0c12,
      generate: (rng) => {
        const primaryMonths = rng.int(7, 12);
        const spouseMonths = rng.int(13 - primaryMonths, 12);
        return {
          taxYear: rng.pick(TARGET_YEARS),
          primaryMonths,
          spouseMonths,
          qualifyingPersons: rng.int(1, 2),
          careExpensesDollars: rng.int(2_000, 6_000),
        };
      },
      check: ({ taxYear, primaryMonths, spouseMonths, qualifyingPersons, careExpensesDollars }) => {
        const draft = baseReturn(taxYear, {
          filingStatus: "mfj",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme Corp",
              state: "",
              box1WagesCents: dollars(80_000),
              box2FedWithheldCents: dollars(18_000),
              box3SsWagesCents: dollars(80_000),
            },
            {
              id: "w2",
              owner: "spouse",
              employer: "Beta Corp",
              state: "",
              box1WagesCents: dollars(2_000),
              box2FedWithheldCents: dollars(200),
              box3SsWagesCents: dollars(2_000),
            },
          ],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: false,
            dependents: Array.from({ length: qualifyingPersons }, () => ({
              tin: "work_ssn" as const,
              meetsCitizenshipRequirement: true,
              qualifyingChildUnder17: true,
            })),
          },
          dependentCareQualifyingPersons: qualifyingPersons,
          dependentCareExpensesCents: dollars(careExpensesDollars),
          dependentCarePrimaryStudentOrDisabledMonths: primaryMonths,
          dependentCareSpouseStudentOrDisabledMonths: spouseMonths,
        });
        assertConfirmableGate(draft, "FORM_2441_OVERLAPPING_DEEMED_MONTHS");

        const resolved: TaxReturnInputDraft = { ...draft, dependentCareSpouseStudentOrDisabledMonths: 12 - primaryMonths };
        const resolvedResult = calculateReturn(resolved);
        expect(resolvedResult.warnings.some((w) => w.code === "FORM_2441_OVERLAPPING_DEEMED_MONTHS")).toBe(false);
        expect(filingReadiness(resolved, resolvedResult).status).toBe("ready");
      },
    });
  });

  it("property: FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING gates TY2025 and TY2026 exports until mortgage interest or confirmation is supplied", () => {
    runProperty({
      name: "form8396 schedule a missing mortgage interest confirmable gate",
      runs: 25,
      baseSeed: 0x8396_05ca,
      generate: (rng) => ({
        taxYear: rng.pick(TARGET_YEARS),
        paidDollars: rng.int(4_000, 22_000),
        ratePct: rng.pick([15, 20, 25, 30] as const),
        charityDollars: rng.int(1_000, 10_000),
      }),
      check: ({ taxYear, paidDollars, ratePct, charityDollars }) => {
        const draft = baseReturn(taxYear, {
          form8396: { mortgageInterestPaidCents: dollars(paidDollars), certificateCreditRatePercent: ratePct },
          scheduleA: { charitableCashCents: dollars(charityDollars), realEstateTaxesCents: dollars(6_000) },
        });
        const result = assertConfirmableGate(draft, "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING");
        expect(result.federal.scheduleA?.mortgageInterestCents ?? 0).toBe(0);

        const resolved: TaxReturnInputDraft = { ...draft, scheduleA: { ...draft.scheduleA, mortgageInterestCents: dollars(paidDollars) } };
        const resolvedResult = calculateReturn(resolved);
        expect(resolvedResult.warnings.some((w) => w.code === "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING")).toBe(false);
        expect(filingReadiness(resolved, resolvedResult).status).toBe("ready");
      },
    });
  });

  it("property: FORM_4952_ROYALTY_EXPENSES_COMBINED gates TY2025 and TY2026 exports until overlap is cleared or confirmed", () => {
    runProperty({
      name: "form4952 royalty expenses combined confirmable gate",
      runs: 25,
      baseSeed: 0x4952_c0ab,
      generate: (rng) => ({
        taxYear: rng.pick(TARGET_YEARS),
        interestDollars: rng.int(5_000, 20_000),
        royaltyDollars: rng.int(3_000, 15_000),
        royaltyExpenseDollars: rng.int(500, 4_000),
        manualExpenseDollars: rng.int(500, 3_000),
      }),
      check: ({ taxYear, interestDollars, royaltyDollars, royaltyExpenseDollars, manualExpenseDollars }) => {
        const draft = baseReturn(taxYear, {
          electItemized: true,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(interestDollars) }],
          scheduleEProperties: [
            {
              id: "roy-1",
              name: "Portfolio Royalty",
              isRoyalty: true,
              royaltiesReceivedCents: dollars(royaltyDollars),
              otherExpensesCents: dollars(royaltyExpenseDollars),
            },
          ],
          scheduleA: { investmentInterest: { expensesCents: dollars(25_000), investmentExpensesCents: dollars(manualExpenseDollars) } },
        });
        assertConfirmableGate(draft, "FORM_4952_ROYALTY_EXPENSES_COMBINED");

        const resolved: TaxReturnInputDraft = {
          ...draft,
          scheduleA: { investmentInterest: { expensesCents: dollars(25_000), investmentExpensesCents: 0 } },
        };
        const resolvedResult = calculateReturn(resolved);
        expect(resolvedResult.warnings.some((w) => w.code === "FORM_4952_ROYALTY_EXPENSES_COMBINED")).toBe(false);
        expect(filingReadiness(resolved, resolvedResult).status).toBe("ready");
      },
    });
  });

  it("property: NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW gates TY2025 and TY2026 exports until attribution is confirmed", () => {
    runProperty({
      name: "niit form4797 business attribution review confirmable gate",
      runs: 25,
      baseSeed: 0x8960_4797,
      generate: (rng) => ({
        taxYear: rng.pick(TARGET_YEARS),
        wagesDollars: rng.int(240_000, 360_000),
        interestDollars: rng.int(20_000, 80_000),
        section1231LossDollars: rng.int(5_000, 30_000),
      }),
      check: ({ taxYear, wagesDollars, interestDollars, section1231LossDollars }) => {
        const draft = baseReturn(taxYear, {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme Corp",
              state: "",
              box1WagesCents: dollars(wagesDollars),
              box2FedWithheldCents: dollars(110_000),
              box3SsWagesCents: dollars(176_100),
            },
          ],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(interestDollars) }],
          form4797Section1231GainCents: -dollars(section1231LossDollars),
        });
        assertConfirmableGate(draft, "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW");

        const resolved: TaxReturnInputDraft = { ...draft, form4797Section1231GainCents: 0 };
        const resolvedResult = calculateReturn(resolved);
        expect(resolvedResult.warnings.some((w) => w.code === "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW")).toBe(false);
        expect(filingReadiness(resolved, resolvedResult).status).toBe("ready");
      },
    });
  });

  it("returns HTTP 422 ExportBlockedBody with X-TaxHarness-Readiness draft for all five codes and allows export once confirmed", async () => {
    const cases: ReadonlyArray<{ code: string; draft: TaxReturnInputDraft }> = [
      {
        code: "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A",
        draft: baseReturn(2025, {
          primaryAge: 35,
          form1099Rs: [
            { id: "r1", payer: "Custodian", box1GrossDistributionCents: dollars(5_000), box7DistributionCode: "8", iraSepSimple: true },
          ],
        }),
      },
      {
        code: "FORM_2441_OVERLAPPING_DEEMED_MONTHS",
        draft: baseReturn(2026, {
          filingStatus: "mfj",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme Corp",
              state: "",
              box1WagesCents: dollars(90_000),
              box2FedWithheldCents: dollars(20_000),
              box3SsWagesCents: dollars(90_000),
            },
          ],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            spouseTin: "work_ssn",
            specialSituations: false,
            dependents: [{ tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true }],
          },
          dependentCareQualifyingPersons: 1,
          dependentCareExpensesCents: dollars(3_000),
          dependentCarePrimaryStudentOrDisabledMonths: 8,
          dependentCareSpouseStudentOrDisabledMonths: 8,
        }),
      },
      {
        code: "FORM_8396_SCHEDULE_A_MORTGAGE_INTEREST_MISSING",
        draft: baseReturn(2025, {
          form8396: { mortgageInterestPaidCents: dollars(12_000), certificateCreditRatePercent: 20 },
          scheduleA: { charitableCashCents: dollars(5_000), realEstateTaxesCents: dollars(6_000) },
        }),
      },
      {
        code: "FORM_4952_ROYALTY_EXPENSES_COMBINED",
        draft: baseReturn(2026, {
          electItemized: true,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(10_000) }],
          scheduleEProperties: [
            {
              id: "roy-1",
              name: "Portfolio Royalty",
              isRoyalty: true,
              royaltiesReceivedCents: dollars(8_000),
              otherExpensesCents: dollars(2_000),
            },
          ],
          scheduleA: { investmentInterest: { expensesCents: dollars(20_000), investmentExpensesCents: dollars(1_500) } },
        }),
      },
      {
        code: "NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW",
        draft: baseReturn(2025, {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme Corp",
              state: "",
              box1WagesCents: dollars(280_000),
              box2FedWithheldCents: dollars(100_000),
              box3SsWagesCents: dollars(176_100),
            },
          ],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(40_000) }],
          form4797Section1231GainCents: -dollars(10_000),
        }),
      },
    ];

    for (const { code, draft } of cases) {
      const result = calculateReturn(draft);
      const blocked = evaluateExportGate(draft, result);
      expect(blocked.ok, code).toBe(false);
      if (!blocked.ok) {
        expect(blocked.response.status, code).toBe(422);
        expect(blocked.response.headers.get("X-TaxHarness-Readiness"), code).toBe("draft");
        const body: ExportBlockedBody = await blocked.response.json();
        expect(body.error, code).toBe(EXPORT_BLOCKED_ERROR);
        expect(body.status, code).toBe("draft");
        expect(
          body.reasons.some((r) => r.code === code && r.confirmable === true),
          code,
        ).toBe(true);
      }

      const confirmed: TaxReturnInputDraft = { ...draft, reviewedWarnings: [code] };
      const confirmedGate = evaluateExportGate(confirmed, calculateReturn(confirmed));
      expect(confirmedGate.ok, code).toBe(true);
      expect(confirmedGate.readiness.status, code).toBe("ready");
    }
  });
});

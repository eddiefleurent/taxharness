import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { form4952Triggered } from "../../src/export/federal/f4952-fields.js";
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

describe("Federal default and overlap gate review edge cases", () => {
  it("property: FORM_2441_OVERLAPPING_DEEMED_MONTHS does not emit or block when qualifyingPersons is 0", () => {
    runProperty({
      name: "form2441 overlap ignored with zero qualifying persons",
      runs: 25,
      baseSeed: 0x2441_0000,
      generate: (rng) => {
        const primaryMonths = rng.int(7, 12);
        return {
          taxYear: rng.pick(TARGET_YEARS),
          primaryMonths,
          spouseMonths: rng.int(13 - primaryMonths, 12),
          primaryWagesDollars: rng.int(20_000, 90_000),
          spouseWagesDollars: rng.int(0, 20_000),
          careExpensesDollars: rng.int(1_000, 6_000),
        };
      },
      check: ({ taxYear, primaryMonths, spouseMonths, primaryWagesDollars, spouseWagesDollars, careExpensesDollars }) => {
        const base = (p: number, s: number) =>
          baseReturn(taxYear, {
            filingStatus: "mfj",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Acme Corp",
                state: "",
                box1WagesCents: dollars(primaryWagesDollars),
                box2FedWithheldCents: dollars(Math.ceil(primaryWagesDollars * 0.2)),
                box3SsWagesCents: dollars(primaryWagesDollars),
              },
              ...(spouseWagesDollars > 0
                ? [
                    {
                      id: "w2",
                      owner: "spouse" as const,
                      employer: "Beta Corp",
                      state: "",
                      box1WagesCents: dollars(spouseWagesDollars),
                      box2FedWithheldCents: dollars(Math.ceil(spouseWagesDollars * 0.2)),
                      box3SsWagesCents: dollars(spouseWagesDollars),
                    },
                  ]
                : []),
            ],
            dependentCareQualifyingPersons: 0,
            dependentCareExpensesCents: dollars(careExpensesDollars),
            dependentCarePrimaryStudentOrDisabledMonths: p,
            dependentCareSpouseStudentOrDisabledMonths: s,
          });
        const draft = base(primaryMonths, spouseMonths);
        const result = calculateReturn(draft);
        const zeroMonths = calculateReturn(base(0, 0));
        expect(result.invariants).toEqual([]);
        expect(result.federal.form2441?.primaryEarnedIncomeCents).toBe(zeroMonths.federal.form2441?.primaryEarnedIncomeCents);
        expect(result.federal.form2441?.spouseEarnedIncomeCents).toBe(zeroMonths.federal.form2441?.spouseEarnedIncomeCents);
        expect(result.warnings.some((w) => w.code === "FORM_2441_OVERLAPPING_DEEMED_MONTHS")).toBe(false);
        expect(filingReadiness(draft, result).status).toBe("ready");
        expect(evaluateExportGate(draft, result).ok).toBe(true);
      },
    });
  });

  it("property: FORM_4952_ROYALTY_EXPENSES_COMBINED skips unused Form 4952 and gates only when Form 4952 is triggered", () => {
    runProperty({
      name: "form4952 royalty overlap unused vs effective election",
      runs: 25,
      baseSeed: 0x4952_0000,
      generate: (rng) => ({
        taxYear: rng.pick(TARGET_YEARS),
        interestDollars: rng.int(2_000, 15_000),
        qualifiedDivDollars: rng.int(2_000, 10_000),
        royaltyDollars: rng.int(3_000, 12_000),
        royaltyExpenseDollars: rng.int(500, 4_000),
        manualExpenseDollars: rng.int(500, 3_000),
        electionDollars: rng.pick([0, rng.int(500, 2_000)]),
      }),
      check: ({
        taxYear,
        interestDollars,
        qualifiedDivDollars,
        royaltyDollars,
        royaltyExpenseDollars,
        manualExpenseDollars,
        electionDollars,
      }) => {
        const draft = baseReturn(taxYear, {
          electItemized: true,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(interestDollars) }],
          form1099Divs: [
            {
              id: "d1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: dollars(qualifiedDivDollars),
              box1bQualifiedDividendsCents: dollars(qualifiedDivDollars),
            },
          ],
          scheduleEProperties: [
            {
              id: "roy-1",
              name: "Portfolio Royalty",
              isRoyalty: true,
              royaltiesReceivedCents: dollars(royaltyDollars),
              otherExpensesCents: dollars(royaltyExpenseDollars),
            },
          ],
          scheduleA: {
            investmentInterest: {
              expensesCents: 0,
              carryforwardCents: 0,
              electionCents: dollars(electionDollars),
              investmentExpensesCents: dollars(manualExpenseDollars),
            },
          },
        });
        const result = calculateReturn(draft);
        const triggered = form4952Triggered(TaxReturnInputSchema.parse(draft), result);
        expect(triggered).toBe(electionDollars > 0);
        expect(result.warnings.some((w) => w.code === "FORM_4952_ROYALTY_EXPENSES_COMBINED")).toBe(triggered);
        expect(filingReadiness(draft, result).status).toBe(triggered ? "draft" : "ready");
        expect(evaluateExportGate(draft, result).ok).toBe(!triggered);
      },
    });
  });

  it("property: FORM_1099R_EXCESS_RETURN_MISSING_BOX2A distinguishes prior-year code P from current-year code 8", () => {
    runProperty({
      name: "form1099r code P vs code 8 guidance",
      runs: 20,
      baseSeed: 0x1099_0080,
      generate: (rng) => ({
        taxYear: rng.pick(TARGET_YEARS),
        code: rng.pick(["8", "J8", "P", "JP"] as const),
        grossDollars: rng.int(2_000, 10_000),
        earningsDollars: rng.int(100, 1_000),
      }),
      check: ({ taxYear, code, grossDollars, earningsDollars }) => {
        const isCodeP = code.includes("P");
        const draft = baseReturn(taxYear, {
          primaryAge: 35,
          form1099Rs: [
            {
              id: "r1",
              payer: "Custodian",
              box1GrossDistributionCents: dollars(grossDollars),
              box7DistributionCode: code,
              iraSepSimple: !code.startsWith("J"),
              recipientUnderAge59Half: true,
            },
          ],
        });
        const policy = warningReadinessPolicy("FORM_1099R_EXCESS_RETURN_MISSING_BOX2A");
        expect(policy?.manualStep).toContain("prior-year return");
        expect(policy?.manualStep).toContain("do not enter prior-year earnings in Box 2a");
        const result = calculateReturn(draft);
        const warning = result.warnings.find((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A");
        if (!warning) throw new Error("Expected FORM_1099R_EXCESS_RETURN_MISSING_BOX2A warning");
        expect(warning.message.includes("prior-year return")).toBe(isCodeP);
        if (isCodeP) {
          expect(warning.message).toContain("same-year return");
          expect(warning.message).toContain("Form 1040-X");
        }
        const withBox2a = calculateReturn({
          ...draft,
          form1099Rs: [{ ...draft.form1099Rs![0]!, box2aTaxableAmountCents: dollars(earningsDollars) }],
        });
        expect(withBox2a.federal.taxableIraAndPensionCents).toBe(dollars(earningsDollars));
        expect(withBox2a.warnings.some((w) => w.code === "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A")).toBe(false);
      },
    });
  });

  it("property: NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW discloses missing direct loss exclusion without blocking reviewed export", () => {
    const policy = warningReadinessPolicy("NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW");
    expect(policy?.disposition).toBe("confirmable");
    expect(policy?.confirmLabel).toBe("Confirm as reviewed");
    expect(policy?.manualStep).toContain("niitAdditionalModificationsCents is nonnegative only");
    expect(policy?.manualStep).toContain("Form 8960 line 5b outside TaxHarness");

    runProperty({
      name: "niit form4797 direct loss review oracle",
      runs: 15,
      baseSeed: 0x8960_1055,
      generate: (rng) => ({
        taxYear: rng.pick(TARGET_YEARS),
        wagesDollars: rng.int(260_000, 340_000),
        interestDollars: rng.int(25_000, 60_000),
        lossDollars: rng.int(5_000, 20_000),
      }),
      check: ({ taxYear, wagesDollars, interestDollars, lossDollars }) => {
        const draft = baseReturn(taxYear, {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Acme Corp",
              state: "",
              box1WagesCents: dollars(wagesDollars),
              box2FedWithheldCents: dollars(100_000),
              box3SsWagesCents: dollars(176_100),
            },
          ],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: dollars(interestDollars) }],
          form4797Section1231GainCents: -dollars(lossDollars),
        });
        const result = calculateReturn(draft);
        const niiDollars = Math.max(0, interestDollars - lossDollars);
        const excessMagiDollars = Math.max(0, wagesDollars + interestDollars - lossDollars - 200_000);
        const baseDollars = Math.min(niiDollars, excessMagiDollars);
        expect(result.federal.niitCents).toBe(100 * Math.round((baseDollars * 38) / 1000));

        const withPositiveMod = calculateReturn({ ...draft, niitAdditionalModificationsCents: dollars(lossDollars) });
        expect(withPositiveMod.federal.niitCents).toBeLessThanOrEqual(result.federal.niitCents);

        const reviewed: TaxReturnInputDraft = { ...draft, reviewedWarnings: ["NIIT_FORM_4797_BUSINESS_ATTRIBUTION_REVIEW"] };
        const reviewedResult = calculateReturn(reviewed);
        expect(reviewedResult.federal.agiCents).toBe(result.federal.agiCents);
        expect(reviewedResult.federal.form4797OrdinaryLossCents).toBe(-dollars(lossDollars));
        expect(evaluateExportGate(reviewed, reviewedResult).ok).toBe(true);
      },
    });
  });
});

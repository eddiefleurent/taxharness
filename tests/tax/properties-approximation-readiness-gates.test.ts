import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, type ExportBlockedBody, evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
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
        box1WagesCents: dollars(180_000),
        box2FedWithheldCents: dollars(120_000),
        box3SsWagesCents: dollars(176_100),
      },
    ],
    ...overrides,
  });
}

function assertConfirmableGate(draft: TaxReturnInputDraft, code: string): void {
  const result = calculateReturn(draft);
  expect(result.invariants).toEqual([]);
  expect(result.warnings.some((w) => w.code === code)).toBe(true);

  const readiness = filingReadiness(draft, result);
  expect(readiness.status).toBe("draft");
  const reason = readiness.reasons.find((r) => r.code === code);
  expect(reason?.code).toBe(code);
  expect(reason?.confirmable).toBe(true);
  expect(reason?.confirmLabel).toBe("Confirm as accurate");
  expect(readiness.manualSteps.some((s) => s.code === code && s.confirmable === true)).toBe(true);

  const blockedGate = evaluateExportGate(draft, result);
  expect(blockedGate.ok).toBe(false);
  if (!blockedGate.ok) {
    expect(blockedGate.response.status).toBe(422);
  }

  const confirmedDraft: TaxReturnInputDraft = { ...draft, reviewedWarnings: [code] };
  expect(TaxReturnInputSchema.safeParse(confirmedDraft).success).toBe(true);
  const confirmedResult = calculateReturn(confirmedDraft);
  expect(confirmedResult.invariants).toEqual([]);
  expect(confirmedResult.federal.totalTaxCents).toBe(result.federal.totalTaxCents);
  expect(confirmedResult.federal.foreignTaxCreditCents).toBe(result.federal.foreignTaxCreditCents);
  expect(confirmedResult.federal.amtCents).toBe(result.federal.amtCents);
  expect(confirmedResult.federal.socialSecurityTaxableCents).toBe(result.federal.socialSecurityTaxableCents);
  expect(confirmedResult.federal.form2210?.requiredAnnualPaymentCents).toBe(result.federal.form2210?.requiredAnnualPaymentCents);

  const confirmedReadiness = filingReadiness(confirmedDraft, confirmedResult);
  expect(confirmedReadiness.status).toBe("ready");
  expect(confirmedReadiness.reasons).toEqual([]);
  expect(evaluateExportGate(confirmedDraft, confirmedResult).ok).toBe(true);
}

describe("Form 1116, Form 2210, and SSA-1099 approximation readiness gates", () => {
  it("property: FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW gates TY2025 and TY2026 exports until confirmed", () => {
    runProperty({
      name: "form1116 amt non-passive confirmable gate",
      runs: 25,
      baseSeed: 0x1116_6251,
      generate: (rng) => ({
        taxYear: TARGET_YEARS[rng.int(0, 1)] ?? 2025,
        foreignIncome: rng.int(30_000, 90_000),
        foreignTax: rng.int(3_000, 12_000),
        amtPreference: rng.int(40_000, 120_000),
      }),
      check: ({ taxYear, foreignIncome, foreignTax, amtPreference }) => {
        const draft = baseReturn(taxYear, {
          foreignGeneralIncomeCents: dollars(foreignIncome),
          foreignGeneralTaxPaidCents: dollars(foreignTax),
          foreignGeneralExpensesCents: 0,
          isoBargainElementCents: dollars(amtPreference),
        });
        assertConfirmableGate(draft, "FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW");

        const withoutAmtPreference: TaxReturnInputDraft = { ...draft, isoBargainElementCents: 0 };
        const cleanResult = calculateReturn(withoutAmtPreference);
        expect(cleanResult.warnings.some((w) => w.code === "FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW")).toBe(false);
        expect(filingReadiness(withoutAmtPreference, cleanResult).status).toBe("ready");
      },
    });
  });

  it("property: FTC_FORM_1116_GROSS_INCOME_REVIEW gates TY2025 and TY2026 exports until gross receipts or confirmation are provided", () => {
    runProperty({
      name: "form1116 line 3e gross income confirmable gate",
      runs: 25,
      baseSeed: 0x1116_003e,
      generate: (rng) => ({
        taxYear: TARGET_YEARS[rng.int(0, 1)] ?? 2025,
        netProfit: rng.int(15_000, 60_000),
        foreignDivs: rng.int(10_000, 35_000),
        foreignTax: rng.int(1_000, 5_000),
      }),
      check: ({ taxYear, netProfit, foreignDivs, foreignTax }) => {
        const draft = baseReturn(taxYear, {
          scheduleCNetProfitCents: dollars(netProfit),
          form1099Divs: [
            {
              id: "div-1",
              payer: "Global Fund",
              box1aOrdinaryDividendsCents: dollars(foreignDivs),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: dollars(foreignTax),
            },
          ],
          foreignPassiveIncomeCents: dollars(foreignDivs),
        });
        assertConfirmableGate(draft, "FTC_FORM_1116_GROSS_INCOME_REVIEW");

        const withGrossReceipts: TaxReturnInputDraft = {
          ...draft,
          scheduleCNetProfitCents: undefined,
          scheduleCBusinesses: [
            {
              id: "biz-1",
              businessName: "Advisory",
              owner: "primary",
              grossReceiptsCents: dollars(netProfit + 10_000),
              suppliesCents: dollars(10_000),
            },
          ],
        };
        const cleanResult = calculateReturn(withGrossReceipts);
        expect(cleanResult.warnings.some((w) => w.code === "FTC_FORM_1116_GROSS_INCOME_REVIEW")).toBe(false);
        expect(filingReadiness(withGrossReceipts, cleanResult).status).toBe("ready");
      },
    });
  });

  it("property: FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW gates TY2025 and TY2026 exports until Schedule A detail or confirmation is provided", () => {
    runProperty({
      name: "form1116 line 3a lump-sum confirmable gate",
      runs: 25,
      baseSeed: 0x1116_003a,
      generate: (rng) => ({
        taxYear: TARGET_YEARS[rng.int(0, 1)] ?? 2025,
        itemizedAmount: rng.int(25_000, 60_000),
        foreignDivs: rng.int(10_000, 35_000),
        foreignTax: rng.int(1_000, 5_000),
      }),
      check: ({ taxYear, itemizedAmount, foreignDivs, foreignTax }) => {
        const draft = baseReturn(taxYear, {
          itemizedDeductionsCents: dollars(itemizedAmount),
          form1099Divs: [
            {
              id: "div-1",
              payer: "Global Fund",
              box1aOrdinaryDividendsCents: dollars(foreignDivs),
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: dollars(foreignTax),
            },
          ],
          foreignPassiveIncomeCents: dollars(foreignDivs),
        });
        assertConfirmableGate(draft, "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW");

        const withScheduleA: TaxReturnInputDraft = {
          ...draft,
          itemizedDeductionsCents: 0,
          scheduleA: { charitableCashCents: dollars(itemizedAmount) },
        };
        const cleanResult = calculateReturn(withScheduleA);
        expect(cleanResult.warnings.some((w) => w.code === "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW")).toBe(false);
        expect(filingReadiness(withScheduleA, cleanResult).status).toBe("ready");
      },
    });
  });

  it("property: FORM_2210_BOX_E_ALLOCATION_ESTIMATE gates TY2025 and TY2026 exports until allocation ratio or confirmation is provided", () => {
    runProperty({
      name: "form2210 box e allocation confirmable gate",
      runs: 25,
      baseSeed: 0x2210_000e,
      generate: (rng) => ({
        taxYear: TARGET_YEARS[rng.int(0, 1)] ?? 2025,
        priorYearTax: rng.int(20_000, 80_000),
        priorYearAgi: rng.int(100_000, 300_000),
        ratio: rng.int(25, 75) / 100,
      }),
      check: ({ taxYear, priorYearTax, priorYearAgi, ratio }) => {
        const draft = baseReturn(taxYear, {
          filingStatus: "single",
          form2210: { priorYearTaxCents: dollars(priorYearTax), priorYearAgiCents: dollars(priorYearAgi), priorYearFilingStatus: "mfj" },
        });
        assertConfirmableGate(draft, "FORM_2210_BOX_E_ALLOCATION_ESTIMATE");

        const withRatio: TaxReturnInputDraft = {
          ...draft,
          form2210: {
            priorYearTaxCents: dollars(priorYearTax),
            priorYearAgiCents: dollars(priorYearAgi),
            priorYearFilingStatus: "mfj",
            priorYearJointTaxAllocationRatio: ratio,
          },
        };
        const cleanResult = calculateReturn(withRatio);
        expect(cleanResult.warnings.some((w) => w.code === "FORM_2210_BOX_E_ALLOCATION_ESTIMATE")).toBe(false);
        expect(filingReadiness(withRatio, cleanResult).status).toBe("ready");
      },
    });
  });

  it("property: SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW gates TY2025 and TY2026 exports until confirmed", () => {
    runProperty({
      name: "ssa1099 negative net benefits confirmable gate",
      runs: 25,
      baseSeed: 0x1099_1341,
      generate: (rng) => ({ taxYear: TARGET_YEARS[rng.int(0, 1)] ?? 2025, repayment: rng.int(1_000, 15_000) }),
      check: ({ taxYear, repayment }) => {
        const draft = baseReturn(taxYear, {
          ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: -dollars(repayment), box6FederalTaxWithheldCents: 0 }],
        });
        assertConfirmableGate(draft, "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW");

        const nonNegative: TaxReturnInputDraft = {
          ...draft,
          ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: dollars(repayment), box6FederalTaxWithheldCents: 0 }],
        };
        const cleanResult = calculateReturn(nonNegative);
        expect(cleanResult.warnings.some((w) => w.code === "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW")).toBe(false);
        expect(filingReadiness(nonNegative, cleanResult).status).toBe("ready");
      },
    });
  });

  it("returns HTTP 422 ExportBlockedBody for all five approximation codes across TY2025 and TY2026", async () => {
    for (const taxYear of TARGET_YEARS) {
      const cases: Array<{ code: string; draft: TaxReturnInputDraft }> = [
        {
          code: "FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW",
          draft: baseReturn(taxYear, {
            foreignGeneralIncomeCents: dollars(60_000),
            foreignGeneralTaxPaidCents: dollars(6_000),
            foreignGeneralExpensesCents: 0,
            isoBargainElementCents: dollars(80_000),
          }),
        },
        {
          code: "FTC_FORM_1116_GROSS_INCOME_REVIEW",
          draft: baseReturn(taxYear, {
            scheduleCNetProfitCents: dollars(30_000),
            form1099Divs: [
              {
                id: "div-1",
                payer: "Global Fund",
                box1aOrdinaryDividendsCents: dollars(20_000),
                box1bQualifiedDividendsCents: 0,
                box7ForeignTaxPaidCents: dollars(2_000),
              },
            ],
            foreignPassiveIncomeCents: dollars(20_000),
          }),
        },
        {
          code: "FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW",
          draft: baseReturn(taxYear, {
            itemizedDeductionsCents: dollars(35_000),
            form1099Divs: [
              {
                id: "div-1",
                payer: "Global Fund",
                box1aOrdinaryDividendsCents: dollars(20_000),
                box1bQualifiedDividendsCents: 0,
                box7ForeignTaxPaidCents: dollars(2_000),
              },
            ],
            foreignPassiveIncomeCents: dollars(20_000),
          }),
        },
        {
          code: "FORM_2210_BOX_E_ALLOCATION_ESTIMATE",
          draft: baseReturn(taxYear, {
            form2210: { priorYearTaxCents: dollars(40_000), priorYearAgiCents: dollars(200_000), priorYearFilingStatus: "mfj" },
          }),
        },
        {
          code: "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW",
          draft: baseReturn(taxYear, {
            ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: -dollars(5_000), box6FederalTaxWithheldCents: 0 }],
          }),
        },
      ];

      for (const { code, draft } of cases) {
        const result = calculateReturn(draft);
        const gate = evaluateExportGate(draft, result);
        expect(gate.ok, `${taxYear} ${code}`).toBe(false);
        if (!gate.ok) {
          expect(gate.response.status, `${taxYear} ${code}`).toBe(422);
          const body: ExportBlockedBody = await gate.response.json();
          expect(body.error, `${taxYear} ${code}`).toBe(EXPORT_BLOCKED_ERROR);
          expect(body.status, `${taxYear} ${code}`).toBe("draft");
          const matched = body.reasons.find((r) => r.code === code);
          expect(matched?.confirmable, `${taxYear} ${code}`).toBe(true);
        }
      }
    }
  });
});

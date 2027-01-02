import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, type ExportBlockedBody, evaluateExportGate } from "../../src/export/export-gate.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { createInitialReturnDocument, reduceReturnDocument } from "../../src/ui/draft/return-state.js";
import { inputAfterEdit } from "../../src/workspace/return-edits.js";
import { applyEditSidecarCleanup } from "../../src/workspace/revisions.js";
import type { WorkspaceSidecar } from "../../src/workspace/sidecar-store.js";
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

  it("property: editing form2210 Box E basis invalidates FORM_2210_BOX_E_ALLOCATION_ESTIMATE without dropping sibling confirmations or penalty-only edits", () => {
    const BOX_E = "FORM_2210_BOX_E_ALLOCATION_ESTIMATE";
    const SSA = "SSA_1099_NEGATIVE_NET_BENEFITS_REVIEW";
    const EDIT_KINDS = ["tax", "agi", "priorStatus", "ratioAdded", "removed", "penaltyOnly"] as const;

    runProperty({
      name: "form2210 box e confirmation invalidation oracle",
      runs: 60,
      baseSeed: 0x2210_b0ce,
      generate: (rng) => {
        const priorYearTax = rng.int(10_000, 100_000);
        const taxDelta = rng.int(1_000, 400_000);
        const priorYearAgi = rng.int(80_000, 250_000);
        const agiDelta = rng.int(10_000, 120_000);
        return {
          taxYear: TARGET_YEARS[rng.int(0, 1)] ?? 2025,
          filingStatus: (rng.int(0, 1) === 0 ? "single" : "mfs") as "single" | "mfs",
          priorYearTax,
          nextPriorYearTax: priorYearTax + taxDelta,
          priorYearAgi,
          nextPriorYearAgi: priorYearAgi + agiDelta,
          ratio: rng.int(25, 75) / 100,
          repayment: rng.int(1_000, 15_000),
          editKind: EDIT_KINDS[rng.int(0, EDIT_KINDS.length - 1)] ?? "tax",
          includeSibling: rng.int(0, 1) === 1,
        };
      },
      check: ({
        taxYear,
        filingStatus,
        priorYearTax,
        nextPriorYearTax,
        priorYearAgi,
        nextPriorYearAgi,
        ratio,
        repayment,
        editKind,
        includeSibling,
      }) => {
        const initialReviewed = includeSibling ? [BOX_E, SSA] : [BOX_E];
        const base = baseReturn(taxYear, {
          filingStatus,
          ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
          form2210: { priorYearTaxCents: dollars(priorYearTax), priorYearAgiCents: dollars(priorYearAgi), priorYearFilingStatus: "mfj" },
          ssa1099s: includeSibling
            ? [{ recipient: "primary", box5NetBenefitsCents: -dollars(repayment), box6FederalTaxWithheldCents: 0 }]
            : undefined,
          reviewedWarnings: initialReviewed,
        });
        const initialResult = calculateReturn(base);
        expect(filingReadiness(base, initialResult).status).toBe("ready");
        expect(evaluateExportGate(base, initialResult).ok).toBe(true);

        const nextForm2210 =
          editKind === "tax"
            ? {
                priorYearTaxCents: dollars(nextPriorYearTax),
                priorYearAgiCents: dollars(priorYearAgi),
                priorYearFilingStatus: "mfj" as const,
              }
            : editKind === "agi"
              ? {
                  priorYearTaxCents: dollars(priorYearTax),
                  priorYearAgiCents: dollars(nextPriorYearAgi),
                  priorYearFilingStatus: "mfj" as const,
                }
              : editKind === "priorStatus"
                ? {
                    priorYearTaxCents: dollars(priorYearTax),
                    priorYearAgiCents: dollars(priorYearAgi),
                    priorYearFilingStatus: "single" as const,
                  }
                : editKind === "ratioAdded"
                  ? {
                      priorYearTaxCents: dollars(priorYearTax),
                      priorYearAgiCents: dollars(priorYearAgi),
                      priorYearFilingStatus: "mfj" as const,
                      priorYearJointTaxAllocationRatio: ratio,
                    }
                  : editKind === "removed"
                    ? undefined
                    : {
                        priorYearTaxCents: dollars(priorYearTax),
                        priorYearAgiCents: dollars(priorYearAgi),
                        priorYearFilingStatus: "mfj" as const,
                        penaltyTiming: {
                          estimatedPayments: [{ date: `${taxYear}-06-15`, amountCents: dollars(5_000) }],
                          asOfDate: `${taxYear + 1}-04-15`,
                        },
                      };

        const boxEBasisChanged = editKind !== "penaltyOnly";
        const expectedReviewed = boxEBasisChanged ? (includeSibling ? [SSA] : undefined) : initialReviewed;
        const proposed: TaxReturnInputDraft = { ...base, form2210: nextForm2210 };

        const edited = inputAfterEdit(base, proposed);
        expect(edited.reviewedWarnings).toEqual(expectedReviewed);
        if (expectedReviewed === undefined) expect(Object.hasOwn(edited, "reviewedWarnings")).toBe(false);

        const doc = createInitialReturnDocument({ taxInput: base, result: initialResult });
        const proposedResult = calculateReturn(proposed);
        const reduced = reduceReturnDocument(doc, { type: "apply_calculation", taxInput: proposed, result: proposedResult });
        expect(reduced.kind).toBe("loaded");
        if (reduced.kind === "loaded") {
          expect(reduced.taxInput.reviewedWarnings).toEqual(expectedReviewed);
        }

        const sidecar: WorkspaceSidecar = {
          schemaVersion: 1,
          confirmations: { resolvedUnreadPages: [], confirmedW2Owners: {}, reviewedWarnings: initialReviewed },
        };
        const cleaned = applyEditSidecarCleanup(sidecar, base, proposed);
        expect(cleaned.changed).toBe(boxEBasisChanged);
        expect(cleaned.sidecar.confirmations?.reviewedWarnings).toEqual(expectedReviewed);

        const readiness = filingReadiness(edited, proposedResult);
        const gate = evaluateExportGate(edited, proposedResult);
        if (editKind === "tax" || editKind === "agi") {
          expect(proposedResult.warnings.some((w) => w.code === BOX_E)).toBe(true);
          expect(readiness.status).toBe("draft");
          expect(readiness.reasons.some((r) => r.code === BOX_E && r.confirmable)).toBe(true);
          expect(gate.ok).toBe(false);
          if (!gate.ok) expect(gate.response.status).toBe(422);
        } else {
          expect(readiness.status).toBe("ready");
          expect(gate.ok).toBe(true);
        }
      },
    });
  });

  it("re-blocks Box E export when prior-year joint tax changes from $40,000 to $400,000 without an allocation ratio", () => {
    const BOX_E = "FORM_2210_BOX_E_ALLOCATION_ESTIMATE";
    const confirmed = baseReturn(2025, {
      filingStatus: "single",
      form2210: { priorYearTaxCents: dollars(40_000), priorYearAgiCents: dollars(200_000), priorYearFilingStatus: "mfj" },
      reviewedWarnings: [BOX_E],
    });
    expect(evaluateExportGate(confirmed, calculateReturn(confirmed)).ok).toBe(true);

    const updated: TaxReturnInputDraft = {
      ...confirmed,
      form2210: { priorYearTaxCents: dollars(400_000), priorYearAgiCents: dollars(200_000), priorYearFilingStatus: "mfj" },
    };
    const edited = inputAfterEdit(confirmed, updated);
    const result = calculateReturn(edited);
    expect(Object.hasOwn(edited, "reviewedWarnings")).toBe(false);
    expect(result.warnings.some((w) => w.code === BOX_E)).toBe(true);
    expect(filingReadiness(edited, result).status).toBe("draft");
    expect(evaluateExportGate(edited, result).ok).toBe(false);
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

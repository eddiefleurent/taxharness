import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const BASE_SINGLE_2025: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "cents",
  state: "none",
  w2s: [{ id: "w2-1", employer: "Acme Corp", owner: "primary", box1WagesCents: 12_000_000, box2FedWithheldCents: 1_800_000 }],
};

const c1099 = (creditor: string, box2AmountOfDebtDischargedCents: number, box6IdentifiableEventCode?: "A" | "G") => ({
  creditor,
  box2AmountOfDebtDischargedCents,
  box3InterestIncludedCents: 0,
  box5PersonallyLiable: true,
  box7FairMarketValueOfPropertyCents: 0,
  ...(box6IdentifiableEventCode ? { box6IdentifiableEventCode } : {}),
});

const ltc1099 = (
  payer: string,
  box1GrossLtcBenefitsCents: number,
  overrides: Partial<{
    box3PerDiem: boolean;
    box3ReimbursedAmount: boolean;
    box4QualifiedContract: boolean;
    box5ChronicallyIll: boolean;
    box5TerminallyIll: boolean;
  }> = {},
) => ({
  payer,
  box1GrossLtcBenefitsCents,
  box2AcceleratedDeathBenefitsCents: 0,
  box3PerDiem: false,
  box3ReimbursedAmount: false,
  box4QualifiedContract: true,
  box5ChronicallyIll: false,
  box5TerminallyIll: false,
  ...overrides,
});

describe("form collection expansion and double-count guards", () => {
  it("folds form1098s on a 2025 single return to itemize on Schedule A and reduce totalTaxCents below 1786700", () => {
    const baseline = calculateReturn(BASE_SINGLE_2025);
    expect(baseline.federal.totalTaxCents).toBe(1_786_700);
    expect(baseline.federal.deductionUsed).toBe("standard");

    const with1098 = calculateReturn({
      ...BASE_SINGLE_2025,
      form1098s: [
        {
          id: "f1098-1",
          lender: "First Mortgage Co",
          box1MortgageInterestCents: 2_500_000,
          box2OutstandingPrincipalCents: 45_000_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 500_000,
        },
      ],
    });
    expect(with1098.invariants).toEqual([]);
    expect(with1098.federal.deductionUsed).toBe("itemized");
    expect(with1098.federal.totalTaxCents).toBeLessThan(1_786_700);
    expect(with1098.warnings.some((w) => w.code === "FORM_1098_MORTGAGE_LIMIT_REVIEW")).toBe(true);

    const directScheduleA = calculateReturn({
      ...BASE_SINGLE_2025,
      scheduleA: { mortgageInterestCents: 2_500_000, mortgageAverageBalanceCents: 45_000_000, realEstateTaxesCents: 500_000 },
    });
    expect(with1098.federal.totalTaxCents).toBe(directScheduleA.federal.totalTaxCents);
    expect(with1098.federal.deductionCents).toBe(directScheduleA.federal.deductionCents);
  });

  it("folds isoExercises, form1099Cs, and form1099Ltcs with measurable tax impact and advisory warnings", () => {
    const baseline = calculateReturn(BASE_SINGLE_2025);

    const withIso = calculateReturn({
      ...BASE_SINGLE_2025,
      isoExercises: [
        {
          id: "iso-1",
          corporation: "Acme Corp",
          exercisePricePerShareMicros: 10_000_000,
          fmvPerShareAtExerciseMicros: 110_000_000,
          sharesTransferred: 1_000,
          bargainElementCents: 10_000_000,
        },
      ],
    });
    expect(withIso.invariants).toEqual([]);
    expect(withIso.federal.amtCents).toBeGreaterThan(0);
    expect(withIso.federal.totalTaxCents).toBeGreaterThan(baseline.federal.totalTaxCents);
    expect(withIso.federal.form6251?.isoBargainElementCents).toBe(10_000_000);
    expect(withIso.warnings.some((w) => w.code === "AMT_FORM_6251_TRIGGERED")).toBe(true);

    const with1099C = calculateReturn({ ...BASE_SINGLE_2025, form1099Cs: [c1099("Card Bank", 1_500_000)] });
    expect(with1099C.invariants).toEqual([]);
    expect(with1099C.federal.totalTaxCents).toBeGreaterThan(baseline.federal.totalTaxCents);
    expect(with1099C.federal.form982?.canceledDebtCents).toBe(1_500_000);
    expect(with1099C.warnings.some((w) => w.code === "FORM_1099C_INSOLVENCY_REVIEW")).toBe(true);
    expect(with1099C.warnings.some((w) => w.code === "FORM_982_TAXABLE_CANCELED_DEBT")).toBe(true);

    const with1099Ltc = calculateReturn({
      ...BASE_SINGLE_2025,
      form1099Ltcs: [ltc1099("Care Life Insurer", 2_000_000, { box3PerDiem: true, box5ChronicallyIll: true })],
    });
    expect(with1099Ltc.invariants).toEqual([]);
    expect(with1099Ltc.federal.totalTaxCents).toBeGreaterThan(baseline.federal.totalTaxCents);
    expect(with1099Ltc.federal.individualBreaks?.acceleratedDeathBenefits?.grossBenefitsReceivedCents).toBe(2_000_000);
    expect(with1099Ltc.federal.individualBreaks?.acceleratedDeathBenefits?.illnessStatus).toBe("chronically_ill");
    expect(with1099Ltc.warnings.some((w) => w.code === "FORM_1099_LTC_RECONCILIATION")).toBe(true);
    expect(with1099Ltc.warnings.some((w) => w.code === "ACCELERATED_DEATH_BENEFITS_UNLICENSED_PROVIDER")).toBe(true);
  });

  it("property: form1098s folding matches equivalent scheduleA across arbitrary positive cent arrays", () => {
    fc.assert(
      fc.property(
        fc.array(
          fc.record({
            box1: fc.integer({ min: 0, max: 3_000_000 }),
            box6: fc.integer({ min: 0, max: 300_000 }),
            box2: fc.integer({ min: 0, max: 40_000_000 }),
            box5: fc.integer({ min: 0, max: 200_000 }),
            box10: fc.integer({ min: 0, max: 1_000_000 }),
          }),
          { minLength: 1, maxLength: 4 },
        ),
        (rows) => {
          const form1098s = rows.map((row, idx) => ({
            id: `f1098-${idx}`,
            lender: `Lender ${idx}`,
            box1MortgageInterestCents: row.box1,
            box6PointsPaidCents: row.box6,
            box2OutstandingPrincipalCents: row.box2,
            box5MortgageInsurancePremiumsCents: row.box5,
            box10PropertyTaxesCents: row.box10,
          }));
          const interest = rows.reduce((acc, r) => acc + r.box1 + r.box6, 0);
          const principal = rows.reduce((acc, r) => acc + r.box2, 0);
          const pmi = rows.reduce((acc, r) => acc + r.box5, 0);
          const propertyTax = rows.reduce((acc, r) => acc + r.box10, 0);
          const hasAny = interest + principal + pmi + propertyTax > 0;

          const fromArray = calculateReturn({ ...BASE_SINGLE_2025, form1098s });
          const fromDerived = calculateReturn({
            ...BASE_SINGLE_2025,
            ...(hasAny
              ? {
                  scheduleA: {
                    ...(interest > 0 ? { mortgageInterestCents: interest } : {}),
                    ...(principal > 0 ? { mortgageAverageBalanceCents: principal } : {}),
                    ...(pmi > 0 ? { mortgageInsurancePremiumsCents: pmi } : {}),
                    ...(propertyTax > 0 ? { realEstateTaxesCents: propertyTax } : {}),
                  },
                }
              : {}),
          });
          expect(fromArray.invariants).toEqual([]);
          expect(fromArray.federal.totalTaxCents).toBe(fromDerived.federal.totalTaxCents);
          expect(fromArray.federal.deductionCents).toBe(fromDerived.federal.deductionCents);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("property: double-count guards preserve derived fields with zero double-counting and warn only on disagreement", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 4_000_000 }),
        fc.integer({ min: 100_000, max: 4_000_000 }),
        (arrayCents, explicitCents) => {
          const same = arrayCents === explicitCents;

          const form1098s = [
            { id: "m1", lender: "Lender A", box1MortgageInterestCents: arrayCents, box6PointsPaidCents: 0, box10PropertyTaxesCents: 0 },
          ];
          const onlyScheduleA = calculateReturn({
            ...BASE_SINGLE_2025,
            scheduleA: { mortgageInterestCents: explicitCents, charitableCashCents: 200_000 },
          });
          const both1098 = calculateReturn({
            ...BASE_SINGLE_2025,
            form1098s,
            scheduleA: { mortgageInterestCents: explicitCents, charitableCashCents: 200_000 },
          });
          expect(both1098.federal.totalTaxCents).toBe(onlyScheduleA.federal.totalTaxCents);
          expect(both1098.warnings.some((w) => w.code === "FORM_1098_SCHEDULE_A_MISMATCH")).toBe(!same);

          const isoExercises = [
            {
              id: "iso-1",
              corporation: "Corp",
              exercisePricePerShareMicros: 1_000_000,
              fmvPerShareAtExerciseMicros: 2_000_000,
              sharesTransferred: 100,
              bargainElementCents: arrayCents,
            },
          ];
          const onlyIso = calculateReturn({ ...BASE_SINGLE_2025, isoBargainElementCents: explicitCents });
          const bothIso = calculateReturn({ ...BASE_SINGLE_2025, isoExercises, isoBargainElementCents: explicitCents });
          expect(bothIso.federal.totalTaxCents).toBe(onlyIso.federal.totalTaxCents);
          expect(bothIso.warnings.some((w) => w.code === "ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH")).toBe(!same);

          const form1099Cs = [c1099("Bank", arrayCents)];
          const only982 = calculateReturn({ ...BASE_SINGLE_2025, form982: { canceledDebtCents: explicitCents } });
          const both982 = calculateReturn({ ...BASE_SINGLE_2025, form1099Cs, form982: { canceledDebtCents: explicitCents } });
          expect(both982.federal.totalTaxCents).toBe(only982.federal.totalTaxCents);
          expect(both982.warnings.some((w) => w.code === "FORM_1099C_FORM_982_MISMATCH")).toBe(!same);

          const form1099Ltcs = [ltc1099("Insurer", arrayCents)];
          const onlyAdb = calculateReturn({ ...BASE_SINGLE_2025, acceleratedDeathBenefits: { grossBenefitsReceivedCents: explicitCents } });
          const bothAdb = calculateReturn({
            ...BASE_SINGLE_2025,
            form1099Ltcs,
            acceleratedDeathBenefits: { grossBenefitsReceivedCents: explicitCents },
          });
          expect(bothAdb.federal.totalTaxCents).toBe(onlyAdb.federal.totalTaxCents);
          expect(bothAdb.warnings.some((w) => w.code === "FORM_1099_LTC_ADB_MISMATCH")).toBe(!same);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("property: adding form1098s to a lump-sum itemized return without scheduleA preserves the lump deduction and its warning", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 5_000_000 }),
        fc.integer({ min: 100_000, max: 3_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        (lumpCents, interestCents, taxCents) => {
          const lumpOnly = calculateReturn({ ...BASE_SINGLE_2025, itemizedDeductionsCents: lumpCents });
          const with1098 = calculateReturn({
            ...BASE_SINGLE_2025,
            itemizedDeductionsCents: lumpCents,
            form1098s: [
              {
                id: "m1",
                lender: "Lender A",
                box1MortgageInterestCents: interestCents,
                box6PointsPaidCents: 0,
                box10PropertyTaxesCents: taxCents,
              },
            ],
          });
          expect(with1098.invariants).toEqual([]);
          expect(with1098.federal.deductionUsed).toBe(lumpOnly.federal.deductionUsed);
          expect(with1098.federal.deductionCents).toBe(lumpOnly.federal.deductionCents);
          expect(with1098.federal.totalTaxCents).toBe(lumpOnly.federal.totalTaxCents);
          expect(with1098.federal.scheduleA).toBeUndefined();
          expect(with1098.warnings.some((w) => w.code === "LUMP_SUM_ITEMIZED_DEDUCTIONS")).toBe(true);
          expect(with1098.warnings.some((w) => w.code === "FORM_1098_SCHEDULE_A_MISMATCH")).toBe(true);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("property: form1098s fills only unentered scheduleA fields and preserves entered fields without double-counting", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(0), fc.integer({ min: 100_000, max: 3_000_000 })),
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.oneof(fc.constant(0), fc.integer({ min: 100_000, max: 1_000_000 })),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 100_000, max: 60_000_000 }),
        fc.integer({ min: 0, max: 200_000 }),
        (enteredInterestCents, formInterestCents, enteredTaxCents, formTaxCents, balanceCents, formPmiCents) => {
          const partial = calculateReturn({
            ...BASE_SINGLE_2025,
            scheduleA: {
              mortgageInterestCents: enteredInterestCents,
              mortgageAverageBalanceCents: balanceCents,
              realEstateTaxesCents: enteredTaxCents,
            },
            form1098s: [
              {
                id: "m1",
                lender: "Lender A",
                box1MortgageInterestCents: formInterestCents,
                box6PointsPaidCents: 0,
                box2OutstandingPrincipalCents: balanceCents,
                box5MortgageInsurancePremiumsCents: formPmiCents,
                box10PropertyTaxesCents: formTaxCents,
              },
            ],
          });
          const expectedInterestCents = enteredInterestCents > 0 ? enteredInterestCents : formInterestCents;
          const direct = calculateReturn({
            ...BASE_SINGLE_2025,
            scheduleA: {
              mortgageInterestCents: expectedInterestCents,
              mortgageAverageBalanceCents: balanceCents,
              mortgageInsurancePremiumsCents: formPmiCents,
              realEstateTaxesCents: enteredTaxCents > 0 ? enteredTaxCents : formTaxCents,
            },
          });
          expect(partial.invariants).toEqual([]);
          expect(partial.federal.totalTaxCents).toBe(direct.federal.totalTaxCents);
          expect(partial.federal.deductionCents).toBe(direct.federal.deductionCents);
          expect(partial.federal.scheduleA?.mortgageInterestCents).toBe(expectedInterestCents);
          const disagrees =
            (enteredInterestCents > 0 && enteredInterestCents !== formInterestCents) ||
            (enteredTaxCents > 0 && formTaxCents > 0 && enteredTaxCents !== formTaxCents);
          expect(partial.warnings.some((w) => w.code === "FORM_1098_SCHEDULE_A_MISMATCH")).toBe(disagrees);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("preserves supplemental scheduleA and form982 fields when folding raw arrays", () => {
    const withCharity = calculateReturn({
      ...BASE_SINGLE_2025,
      scheduleA: { charitableCashCents: 400_000 },
      form1098s: [
        { id: "f1098-c", lender: "Lender", box1MortgageInterestCents: 2_000_000, box6PointsPaidCents: 0, box10PropertyTaxesCents: 500_000 },
      ],
    });
    const directCharity = calculateReturn({
      ...BASE_SINGLE_2025,
      scheduleA: { charitableCashCents: 400_000, mortgageInterestCents: 2_000_000, realEstateTaxesCents: 500_000 },
    });
    expect(withCharity.federal.totalTaxCents).toBe(directCharity.federal.totalTaxCents);
    expect(withCharity.federal.scheduleA?.charitableCashDeductibleCents).toBe(400_000);

    const withInsolvency = calculateReturn({
      ...BASE_SINGLE_2025,
      form1099Cs: [c1099("Bank", 1_500_000)],
      form982: { insolvency: true, liabilitiesBeforeDischargeCents: 5_000_000, assetsFmvBeforeDischargeCents: 3_000_000 },
    });
    expect(withInsolvency.federal.form982?.appliedExclusion).toBe("insolvency");
    expect(withInsolvency.federal.form982?.excludedCanceledDebtCents).toBe(1_500_000);
    expect(withInsolvency.federal.form982?.taxableCanceledDebtCents).toBe(0);
    expect(withInsolvency.warnings.some((w) => w.code === "FORM_1099C_INSOLVENCY_REVIEW")).toBe(false);
  });

  it("emits domain warnings and enforces readiness gating for mixed 1099-C, 1099-LTC, and mismatch records", () => {
    const mixed1099C = calculateReturn({
      ...BASE_SINGLE_2025,
      form1099Cs: [c1099("Bank A", 1_000_000, "A"), c1099("Bank B", 500_000, "G")],
    });
    expect(mixed1099C.invariants).toEqual([]);
    expect(mixed1099C.federal.form982?.title11Bankruptcy).toBe(false);
    expect(mixed1099C.warnings.some((w) => w.code === "FORM_1099C_MIXED_BANKRUPTCY_CODES")).toBe(true);

    const mixedLtc = calculateReturn({
      ...BASE_SINGLE_2025,
      form1099Ltcs: [
        ltc1099("Insurer A", 1_000_000, { box3PerDiem: true, box4QualifiedContract: false, box5ChronicallyIll: true }),
        ltc1099("Insurer B", 500_000, { box3ReimbursedAmount: true, box5TerminallyIll: true }),
      ],
    });
    expect(mixedLtc.invariants).toEqual([]);
    expect(mixedLtc.federal.individualBreaks?.acceleratedDeathBenefits?.illnessStatus).toBe("none");
    expect(mixedLtc.warnings.some((w) => w.code === "FORM_1099_LTC_NONQUALIFIED_CONTRACT")).toBe(true);
    expect(mixedLtc.warnings.some((w) => w.code === "FORM_1099_LTC_MIXED_ILLNESS_STATUS")).toBe(true);
    expect(mixedLtc.warnings.some((w) => w.code === "FORM_1099_LTC_MIXED_PAYMENT_TYPE")).toBe(true);

    for (const code of ["FORM_1098_MORTGAGE_LIMIT_REVIEW", "FORM_1099C_INSOLVENCY_REVIEW"]) {
      expect(warningReadinessPolicy(code)?.disposition, code).toBe("advisory");
    }
    for (const code of [
      "ISO_EXERCISES_BARGAIN_ELEMENT_MISMATCH",
      "ISO_EXERCISES_INCOMPLETE_PRICES",
      "FORM_1098_SCHEDULE_A_MISMATCH",
      "FORM_1099C_BOX3_INTEREST_REVIEW",
      "FORM_1099C_FORM_982_MISMATCH",
      "FORM_1099_LTC_ADB_MISMATCH",
    ]) {
      expect(warningReadinessPolicy(code)?.disposition, code).toBe("confirmable");
    }
    for (const code of [
      "FORM_1099C_MIXED_BANKRUPTCY_CODES",
      "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION",
      "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION",
      "FORM_1099_LTC_NONQUALIFIED_CONTRACT",
      "FORM_1099_LTC_MIXED_ILLNESS_STATUS",
      "FORM_1099_LTC_MIXED_PAYMENT_TYPE",
    ]) {
      expect(warningReadinessPolicy(code)?.disposition, code).toBe("blocking");
    }

    fc.assert(
      fc.property(fc.integer({ min: 100_000, max: 3_000_000 }), fc.integer({ min: 100_000, max: 3_000_000 }), (a, b) => {
        const clean1098 = cleanReturn({
          form1098s: [{ id: "m1", lender: "L", box1MortgageInterestCents: a, box6PointsPaidCents: 0, box10PropertyTaxesCents: 0 }],
        });
        expect(filingReadiness(clean1098, calculateReturn(clean1098)).status).toBe("ready");
        const clean1099C = cleanReturn({ form1099Cs: [c1099("B", a)] });
        expect(filingReadiness(clean1099C, calculateReturn(clean1099C)).status).toBe("ready");
        const diff = a === b ? b + 100 : b;
        const confirmableCases: Array<[string, TaxReturnInputDraft]> = [
          ["FORM_1098_SCHEDULE_A_MISMATCH", cleanReturn({ scheduleA: { mortgageInterestCents: diff }, form1098s: clean1098.form1098s })],
          ["FORM_1099C_FORM_982_MISMATCH", cleanReturn({ form982: { canceledDebtCents: diff }, form1099Cs: [c1099("B", a)] })],
          [
            "FORM_1099_LTC_ADB_MISMATCH",
            cleanReturn({
              acceleratedDeathBenefits: { grossBenefitsReceivedCents: diff, illnessStatus: "chronically_ill", form1099LtcReceived: true },
              form1099Ltcs: [ltc1099("I", a, { box5ChronicallyIll: true })],
            }),
          ],
        ];
        for (const [code, draft] of confirmableCases) {
          const res = calculateReturn(draft);
          const gate = evaluateExportGate(draft, res);
          expect(gate.ok, code).toBe(false);
          expect(gate.readiness.status, code).toBe("draft");
          expect(gate.readiness.manualSteps.length, code).toBeGreaterThan(0);
          expect(evaluateExportGate({ ...draft, reviewedWarnings: [code] }, res).ok, code).toBe(true);
        }
        const blockingCases: Array<[string, TaxReturnInputDraft]> = [
          ["FORM_1099C_MIXED_BANKRUPTCY_CODES", cleanReturn({ form1099Cs: [c1099("A", a, "A"), c1099("B", diff, "G")] })],
          [
            "FORM_1099_LTC_NONQUALIFIED_CONTRACT",
            cleanReturn({ form1099Ltcs: [ltc1099("A", a, { box4QualifiedContract: false, box5ChronicallyIll: true })] }),
          ],
          [
            "FORM_1099_LTC_MIXED_ILLNESS_STATUS",
            cleanReturn({ form1099Ltcs: [ltc1099("A", a, { box5ChronicallyIll: true }), ltc1099("B", diff, { box5TerminallyIll: true })] }),
          ],
          [
            "FORM_1099_LTC_MIXED_PAYMENT_TYPE",
            cleanReturn({
              form1099Ltcs: [
                ltc1099("A", a, { box3PerDiem: true, box5ChronicallyIll: true }),
                ltc1099("B", diff, { box3ReimbursedAmount: true, box5ChronicallyIll: true }),
              ],
            }),
          ],
        ];
        for (const [code, draft] of blockingCases) {
          const res = calculateReturn(draft);
          const gate = evaluateExportGate({ ...draft, reviewedWarnings: [code] }, res);
          expect(gate.ok, code).toBe(false);
          expect(gate.readiness.status, code).toBe("draft");
          expect(gate.readiness.manualSteps.length, code).toBeGreaterThan(0);
        }
      }),
      { numRuns: 20 },
    );
  });

  it("persists draft.form1098s with ownerHint, corrected, and accountLast4 in taxharness_submit_extraction without double-counting", async () => {
    const result = await dispatchLocalSubmitExtraction({
      draft: BASE_SINGLE_2025,
      documents: [
        {
          form1098s: [
            {
              lender: "First Mortgage Co",
              box1MortgageInterestCents: 2_500_000,
              box2OutstandingPrincipalCents: 45_000_000,
              box6PointsPaidCents: 0,
              box10PropertyTaxesCents: 500_000,
              ownerHint: "primary",
              corrected: true,
              accountLast4: "4321",
            },
          ],
        },
      ],
    });
    expect(result.isError).toBeUndefined();
    const payload = payloadOf(result);
    const draft = payload.draft as TaxReturnInputDraft;
    expect(draft.form1098s).toHaveLength(1);
    expect(draft.form1098s?.[0]).toMatchObject({
      lender: "First Mortgage Co",
      box1MortgageInterestCents: 2_500_000,
      box2OutstandingPrincipalCents: 45_000_000,
      box10PropertyTaxesCents: 500_000,
      ownerHint: "primary",
      corrected: true,
      accountLast4: "4321",
    });

    const calcFromSubmitted = calculateReturn(draft);
    const { form1098s: _omitted, ...draftWithoutArray } = draft;
    const calcFromDerivedOnly = calculateReturn(draftWithoutArray);
    expect(calcFromSubmitted.federal.totalTaxCents).toBe(calcFromDerivedOnly.federal.totalTaxCents);
    expect(calcFromSubmitted.warnings.some((w) => w.code === "FORM_1098_SCHEDULE_A_MISMATCH")).toBe(false);
  });

  it("applies pre-expansion in taxharness_validate, taxharness_calculate, and taxharness_workspace_patch flows", async () => {
    const inputWith1098: TaxReturnInputDraft = {
      ...BASE_SINGLE_2025,
      form1098s: [
        {
          id: "f1098-mcp",
          lender: "MCP Lender",
          box1MortgageInterestCents: 2_500_000,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 500_000,
        },
      ],
    };
    const valPayload = payloadOf(dispatchToolCall("taxharness_validate", { input: inputWith1098 }));
    expect(valPayload.ok).toBe(true);
    const calcPayload = payloadOf(dispatchToolCall("taxharness_calculate", { input: inputWith1098 }));
    const federal = calcPayload.federal as { totalTaxCents: number; deductionUsed: string };
    expect(federal.deductionUsed).toBe("itemized");
    expect(federal.totalTaxCents).toBeLessThan(1_786_700);
    expect((calcPayload.invariants as unknown[]).length).toBe(0);
    expect((calcPayload.warnings as Array<{ code: string }>).some((w) => w.code === "FORM_1098_MORTGAGE_LIMIT_REVIEW")).toBe(true);

    const dir = mkdtempSync(join(tmpdir(), "taxharness-fold-"));
    try {
      const created = payloadOf(
        await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "fold-test", input: BASE_SINGLE_2025 }, { root: dir }),
      );
      const workspace = "fold-test";
      const rev1 = created.revision as number;
      expect(rev1).toBe(1);
      const patched = payloadOf(
        await dispatchWorkspaceTool(
          "taxharness_workspace_patch",
          {
            workspace,
            expectedRevision: rev1,
            includeInput: true,
            operations: [
              {
                op: "add",
                collection: "form1098s",
                record: {
                  id: "ws-1098",
                  lender: "Workspace Lender",
                  box1MortgageInterestCents: 2_500_000,
                  box6PointsPaidCents: 0,
                  box10PropertyTaxesCents: 500_000,
                },
              },
              {
                op: "add",
                collection: "isoExercises",
                record: {
                  id: "ws-iso",
                  corporation: "Workspace Corp",
                  exercisePricePerShareMicros: 10_000_000,
                  fmvPerShareAtExerciseMicros: 110_000_000,
                  sharesTransferred: 1_000,
                  bargainElementCents: 10_000_000,
                },
              },
              { op: "add", collection: "form1099Cs", record: c1099("Workspace Bank", 1_500_000) },
              { op: "add", collection: "form1099Ltcs", record: ltc1099("Workspace Insurer", 2_000_000, { box5ChronicallyIll: true }) },
            ],
          },
          { root: dir },
        ),
      );
      expect(patched.revision).toBe(rev1 + 1);
      const status = payloadOf(
        await dispatchWorkspaceTool("taxharness_workspace_status", { workspace, includeInput: true }, { root: dir }),
      );
      const wsCalc = payloadOf(dispatchToolCall("taxharness_calculate", { input: status.input }));
      const wsFed = wsCalc.federal as { deductionUsed: string; amtCents: number; totalTaxCents: number };
      expect(wsFed.deductionUsed).toBe("itemized");
      expect(wsFed.amtCents).toBeGreaterThan(0);
      expect(wsFed.totalTaxCents).not.toBe(1_786_700);
      expect((wsCalc.invariants as unknown[]).length).toBe(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

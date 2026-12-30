import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { assemble1099Cs, type Native1099C } from "../../src/pipeline/special-forms-assembly.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { cleanReturn } from "../helpers/warning-readiness-fixtures.js";

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}") as Record<string, unknown>;
}

const rec1099C = (
  creditor: string,
  box2AmountOfDebtDischargedCents: number,
  overrides: Partial<{
    box3InterestIncludedCents: number;
    box5PersonallyLiable: boolean;
    box6IdentifiableEventCode: string;
    box7FairMarketValueOfPropertyCents: number;
  }> = {},
): Native1099C => ({
  creditor,
  box2AmountOfDebtDischargedCents,
  box3InterestIncludedCents: 0,
  box5PersonallyLiable: false,
  box7FairMarketValueOfPropertyCents: 0,
  ...overrides,
});

const wholeDollarCents = (minDollars: number, maxDollars: number) => fc.integer({ min: minDollars, max: maxDollars }).map((d) => d * 100);

describe("Form 1099-C Box 3, Box 5, and Box 7 treatment and readiness gates", () => {
  it("property: nonrecourse property foreclosure produces zero COD income, no form982, no insolvency warning, and a non-bypassable blocking gate", () => {
    const baselineDraft = cleanReturn();
    const baseline = calculateReturn(baselineDraft);
    fc.assert(
      fc.property(
        wholeDollarCents(1_000, 50_000),
        wholeDollarCents(0, 5_000),
        wholeDollarCents(1, 250_000),
        (debtCents, interestCents, fmvCents) => {
          const draft = cleanReturn({
            form1099Cs: [
              rec1099C("Nonrecourse Lender", debtCents, {
                box3InterestIncludedCents: interestCents,
                box5PersonallyLiable: false,
                box6IdentifiableEventCode: "D",
                box7FairMarketValueOfPropertyCents: fmvCents,
              }),
            ],
          });
          const res = calculateReturn(draft);
          expect(res.invariants).toEqual([]);
          expect(res.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);
          expect(res.federal.form982).toBeUndefined();
          expect(res.warnings.some((w) => w.code === "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION")).toBe(true);
          expect(res.warnings.some((w) => w.code === "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION")).toBe(false);
          expect(res.warnings.some((w) => w.code === "FORM_1099C_BOX3_INTEREST_REVIEW")).toBe(false);
          expect(res.warnings.some((w) => w.code === "FORM_1099C_INSOLVENCY_REVIEW")).toBe(false);

          const gate = evaluateExportGate(draft, res);
          expect(gate.ok).toBe(false);
          expect(gate.readiness.status).toBe("draft");
          expect(gate.readiness.reasons.some((r) => r.code === "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION")).toBe(true);

          const bypass = evaluateExportGate({ ...draft, reviewedWarnings: ["FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION"] }, res);
          expect(bypass.ok).toBe(false);
          expect(bypass.readiness.status).toBe("draft");
        },
      ),
      { numRuns: 25 },
    );
  });

  it("property: recourse property foreclosure blocks filing readiness and cannot be bypassed via reviewedWarnings", () => {
    fc.assert(
      fc.property(wholeDollarCents(1_000, 50_000), wholeDollarCents(1, 250_000), (debtCents, fmvCents) => {
        const draft = cleanReturn({
          form1099Cs: [
            rec1099C("Recourse Lender", debtCents, {
              box5PersonallyLiable: true,
              box6IdentifiableEventCode: "D",
              box7FairMarketValueOfPropertyCents: fmvCents,
            }),
          ],
        });
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        expect(res.federal.form982?.canceledDebtCents).toBe(debtCents);
        expect(res.warnings.some((w) => w.code === "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION")).toBe(true);
        expect(res.warnings.some((w) => w.code === "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION")).toBe(false);

        const gate = evaluateExportGate(draft, res);
        expect(gate.ok).toBe(false);
        expect(gate.readiness.reasons.some((r) => r.code === "FORM_1099C_RECOURSE_PROPERTY_DISPOSITION")).toBe(true);

        const bypass = evaluateExportGate({ ...draft, reviewedWarnings: ["FORM_1099C_RECOURSE_PROPERTY_DISPOSITION"] }, res);
        expect(bypass.ok).toBe(false);
      }),
      { numRuns: 25 },
    );
  });

  it("property: populated Box 3 interest triggers confirmable gate that clears on review or explicit form982.canceledDebtCents override", () => {
    fc.assert(
      fc.property(wholeDollarCents(2_000, 40_000), wholeDollarCents(100, 1_900), (debtCents, interestCents) => {
        const draft = cleanReturn({
          form1099Cs: [rec1099C("Card Bank", debtCents, { box3InterestIncludedCents: interestCents, box5PersonallyLiable: true })],
        });
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        expect(res.warnings.some((w) => w.code === "FORM_1099C_BOX3_INTEREST_REVIEW")).toBe(true);

        const gate = evaluateExportGate(draft, res);
        expect(gate.ok).toBe(false);
        expect(gate.readiness.status).toBe("draft");

        const confirmedGate = evaluateExportGate({ ...draft, reviewedWarnings: ["FORM_1099C_BOX3_INTEREST_REVIEW"] }, res);
        expect(confirmedGate.ok).toBe(true);
        expect(confirmedGate.readiness.status).toBe("ready");

        const netPrincipalCents = debtCents - interestCents;
        const overriddenDraft = cleanReturn({ form1099Cs: draft.form1099Cs, form982: { canceledDebtCents: netPrincipalCents } });
        const overriddenRes = calculateReturn(overriddenDraft);
        expect(overriddenRes.invariants).toEqual([]);
        expect(overriddenRes.federal.form982?.canceledDebtCents).toBe(netPrincipalCents);
        expect(overriddenRes.warnings.some((w) => w.code === "FORM_1099C_BOX3_INTEREST_REVIEW")).toBe(false);
        expect(overriddenRes.warnings.some((w) => w.code === "FORM_1099C_FORM_982_MISMATCH")).toBe(true);
        expect(overriddenRes.federal.totalTaxCents).toBeLessThan(res.federal.totalTaxCents);
      }),
      { numRuns: 25 },
    );
  });

  it("property: Box 3 interest still requires review after form982 is auto-populated from the same import", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 2_000, max: 40_000 }), fc.integer({ min: 1, max: 1_900 }), async (debt, interest) => {
        const submitted = await dispatchLocalSubmitExtraction({
          draft: cleanReturn(),
          documents: [
            {
              form1099Cs: [
                {
                  payerOrEmployerName: "Card Bank",
                  box2AmountOfDebtDischarged: `${debt}.00`,
                  box3InterestIncluded: `${interest}.00`,
                  box5PersonallyLiable: true,
                },
              ],
            },
          ],
        });
        expect(submitted.isError).toBeUndefined();
        const draft = payloadOf(submitted).draft as TaxReturnInputDraft;
        expect(draft.form982?.canceledDebtCents).toBe(debt * 100);
        const res = calculateReturn(draft);
        const gate = evaluateExportGate(draft, res);
        expect(gate.ok).toBe(false);
        expect(gate.readiness.reasons.some((r) => r.code === "FORM_1099C_BOX3_INTEREST_REVIEW")).toBe(true);
        expect(evaluateExportGate({ ...draft, reviewedWarnings: ["FORM_1099C_BOX3_INTEREST_REVIEW"] }, res).ok).toBe(true);
      }),
      { numRuns: 10 },
    );
  });

  it("property: unsecured records omitting Box 5 with Box 7 = 0 remain backward-compatible and ready", () => {
    fc.assert(
      fc.property(wholeDollarCents(1_000, 30_000), (debtCents) => {
        const draft = cleanReturn({ form1099Cs: [{ creditor: "Card Co", box2AmountOfDebtDischargedCents: debtCents }] });
        const direct = cleanReturn({ form982: { canceledDebtCents: debtCents } });
        const res = calculateReturn(draft);
        const directRes = calculateReturn(direct);
        expect(res.invariants).toEqual([]);
        expect(res.federal.totalTaxCents).toBe(directRes.federal.totalTaxCents);
        expect(res.federal.form982?.canceledDebtCents).toBe(debtCents);
        expect(filingReadiness(draft, res).status).toBe("ready");
      }),
      { numRuns: 20 },
    );
  });

  it("property: mixing nonrecourse foreclosure with unsecured COD excludes only the nonrecourse record and preserves mixed-bankruptcy checks", () => {
    fc.assert(
      fc.property(
        wholeDollarCents(1_000, 30_000),
        wholeDollarCents(1_000, 20_000),
        wholeDollarCents(1_000, 20_000),
        wholeDollarCents(10_000, 200_000),
        (nrDebtCents, bkDebtCents, unsecuredDebtCents, fmvCents) => {
          const mixedDraft = cleanReturn({
            form1099Cs: [
              rec1099C("Mortgage Co", nrDebtCents, {
                box5PersonallyLiable: false,
                box6IdentifiableEventCode: "D",
                box7FairMarketValueOfPropertyCents: fmvCents,
              }),
              rec1099C("Card Bank", unsecuredDebtCents, { box5PersonallyLiable: false, box6IdentifiableEventCode: "G" }),
            ],
          });
          const unsecuredOnly = calculateReturn(cleanReturn({ form982: { canceledDebtCents: unsecuredDebtCents } }));
          const mixedRes = calculateReturn(mixedDraft);
          expect(mixedRes.invariants).toEqual([]);
          expect(mixedRes.federal.form982?.canceledDebtCents).toBe(unsecuredDebtCents);
          expect(mixedRes.federal.totalTaxCents).toBe(unsecuredOnly.federal.totalTaxCents);
          expect(mixedRes.warnings.some((w) => w.code === "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION")).toBe(true);
          expect(mixedRes.warnings.some((w) => w.code === "FORM_1099C_MIXED_BANKRUPTCY_CODES")).toBe(false);

          const mixedBkDraft = cleanReturn({
            form1099Cs: [
              rec1099C("Mortgage Co", nrDebtCents, {
                box5PersonallyLiable: false,
                box6IdentifiableEventCode: "D",
                box7FairMarketValueOfPropertyCents: fmvCents,
              }),
              rec1099C("Bankruptcy Bank", bkDebtCents, { box5PersonallyLiable: true, box6IdentifiableEventCode: "A" }),
              rec1099C("Card Bank", unsecuredDebtCents, { box5PersonallyLiable: true, box6IdentifiableEventCode: "G" }),
            ],
          });
          const mixedBkRes = calculateReturn(mixedBkDraft);
          expect(mixedBkRes.invariants).toEqual([]);
          expect(mixedBkRes.federal.form982?.canceledDebtCents).toBe(bkDebtCents + unsecuredDebtCents);
          expect(mixedBkRes.warnings.some((w) => w.code === "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION")).toBe(true);
          expect(mixedBkRes.warnings.some((w) => w.code === "FORM_1099C_MIXED_BANKRUPTCY_CODES")).toBe(true);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("mirrors nonrecourse exclusion and Box 3/5/7 warnings in assemble1099Cs and taxharness_submit_extraction", async () => {
    const nonrecourse = rec1099C("Mortgage Co", 5_000_000, {
      box5PersonallyLiable: false,
      box6IdentifiableEventCode: "D",
      box7FairMarketValueOfPropertyCents: 20_000_000,
    });
    const recourseWithBox3 = rec1099C("Second Lender", 1_000_000, {
      box3InterestIncludedCents: 150_000,
      box5PersonallyLiable: true,
      box6IdentifiableEventCode: "D",
      box7FairMarketValueOfPropertyCents: 5_000_000,
    });

    const assembled = assemble1099Cs([nonrecourse, recourseWithBox3]);
    expect(assembled.form982?.canceledDebtCents).toBe(1_000_000);
    expect(assembled.warnings.some((w) => w.message.includes("nonrecourse property disposition"))).toBe(true);
    expect(assembled.warnings.some((w) => w.message.includes("recourse property disposition"))).toBe(true);
    expect(assembled.warnings.some((w) => w.message.includes("Box 3"))).toBe(true);

    const submitted = await dispatchLocalSubmitExtraction({
      draft: cleanReturn(),
      documents: [
        {
          form1099Cs: [
            {
              payerOrEmployerName: "Mortgage Co",
              box2AmountOfDebtDischarged: "$50,000.00",
              box3InterestIncluded: "$0.00",
              box5PersonallyLiable: false,
              box6IdentifiableEventCode: "D",
              box7FairMarketValueOfProperty: "$200,000.00",
            },
          ],
        },
      ],
    });
    expect(submitted.isError).toBeUndefined();
    const payload = payloadOf(submitted);
    const submittedDraft = payload.draft as TaxReturnInputDraft;
    expect(submittedDraft.form1099Cs).toHaveLength(1);
    expect(submittedDraft.form982?.canceledDebtCents).toBe(0);
    const calc = calculateReturn(submittedDraft);
    expect(calc.federal.form982).toBeUndefined();
    expect(calc.warnings.some((w) => w.code === "FORM_1099C_NONRECOURSE_PROPERTY_DISPOSITION")).toBe(true);
    expect(evaluateExportGate(submittedDraft, calc).ok).toBe(false);
  });
});

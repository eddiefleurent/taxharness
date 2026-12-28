import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { IL_1040X_FIELDS, mapIl1040XFields } from "../../src/export/amendments/state-amendment-ca-il-maps.js";
import { MA_FORM1_AMENDED_FIELDS } from "../../src/export/amendments/state-amendment-ma-va-maps.js";
import { buildStateAmendmentPackets } from "../../src/export/amendments/state-amendment-packet.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { RESIDENT_AMENDMENT_LINE_SUMS, verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { KS_K40_AMENDED_FIELDS, KY_740_AMENDED_FIELDS } from "../../src/export/amendments/state-amendment-wi-in-ia-ks-ky-or-maps.js";
import { ID_40_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import { KY_740_FIELDS } from "../../src/export/states/la-ky-or-field-maps.js";
import { RI_RI1040_FIELDS } from "../../src/export/states/nd-ri-field-maps.js";
import { MA_FORM1_FIELDS } from "../../src/export/states/state-field-maps.js";
import { KS_K40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { testWithOfficialForms } from "../helpers/official-forms.js";

const parseDollars = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");

function buildPtetInput(state: FilingStateCode, wagesDollars: number, withheldDollars: number, ptetCreditDollars: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        state,
        box1WagesCents: wagesDollars * 100,
        box2FedWithheldCents: 1_500_000,
        box16StateWagesCents: wagesDollars * 100,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    k1s:
      ptetCreditDollars > 0
        ? [
            {
              id: "k1",
              owner: "primary",
              entityName: "PassThrough LLC",
              entityType: "P",
              ordinaryBusinessIncomeCents: 5_000_000,
              ptetElections: [{ state, entityPtetPaidCents: ptetCreditDollars * 100, ownerCreditCents: ptetCreditDollars * 100 }],
            },
          ]
        : [],
  });
}

function runStateAmendment(
  state: FilingStateCode,
  ptetCreditDollars: number,
  withheldDollars: number,
  priorPaidDollars: number,
  priorOverpayDollars: number,
) {
  const original = buildPtetInput(state, 100_000, withheldDollars, ptetCreditDollars);
  const corrected = buildPtetInput(state, 105_000, withheldDollars, ptetCreditDollars);
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const report = calculateAmendment(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { [state]: { paidCents: priorPaidDollars * 100, overpaymentCents: priorOverpayDollars * 100 } },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const stateReport = report.states.find((item) => item.code === state);
  if (!stateReport?.settlement) throw new Error(`missing ${state} settlement`);
  const settlementNetDollars = Math.round(
    (stateReport.settlement.additionalRefundCents - stateReport.settlement.additionalOwedCents) / 100,
  );
  const amendInput = {
    isAmended: true as const,
    priorPaidCents: stateReport.settlement.priorPaidCents,
    priorOverpaymentCents: stateReport.settlement.priorOverpaymentCents,
    explanation: report.explanation,
  };
  return { original, corrected, before, after, report, stateReport, settlementNetDollars, amendInput };
}

describe("PTET preservation and line-sum verification across IL, OH, RI, ID, MA, KS, KY", () => {
  it("maps IL-1040-X PTET credit into Line 28 and Line 32, matches settlement, and catches line-sum drift", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 5_000 }),
        fc.integer({ min: 1_000, max: 5_000 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        (ptetDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          const { corrected, before, after, report, stateReport, settlementNetDollars } = runStateAmendment(
            "IL",
            ptetDollars,
            withheldDollars,
            priorPaidDollars,
            priorOverpayDollars,
          );
          const mapped = mapIl1040XFields(corrected, before.state, after.state, after, stateReport, report);
          const F = IL_1040X_FIELDS;
          expect(parseDollars(mapped.text, F.ptetCredit)).toBe(ptetDollars);
          expect(parseDollars(mapped.text, F.totalPayments)).toBe(withheldDollars + ptetDollars + priorPaidDollars);
          expect(parseDollars(mapped.text, F.refund) - parseDollars(mapped.text, F.amountOwed)).toBe(settlementNetDollars);

          const entry = {
            templateKey: "il_1040x",
            label: "IL Form IL-1040-X",
            values: mapped,
            pageIndices: [0, 1],
            reconcileFields: [],
            reconcileLineSums: RESIDENT_AMENDMENT_LINE_SUMS.IL,
          };
          expect(verifyReconciliation(entry, mapped)).toBeUndefined();
          const drifted = {
            ...mapped,
            text: { ...mapped.text, [F.totalPayments]: String(parseDollars(mapped.text, F.totalPayments) - ptetDollars) },
          };
          expect(verifyReconciliation(entry, drifted)).toMatch(/line-sum check/);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("preserves OH IT 1040 L16 PTET credit and includes Schedule A (page 2) and Schedule of Credits (page 7)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 5_000 }),
        fc.integer({ min: 1_000, max: 5_000 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        (ptetDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          const { corrected, before, after, report, stateReport, settlementNetDollars, amendInput } = runStateAmendment(
            "OH",
            ptetDollars,
            withheldDollars,
            priorPaidDollars,
            priorOverpayDollars,
          );
          const entry = planStateAmendmentEntries({
            code: "OH",
            input: corrected,
            beforeState: before.state,
            before,
            afterState: after.state,
            after,
            stateReport,
            report,
            amendInput,
          })?.[0];
          if (!entry) throw new Error("missing OH entry");
          expect(parseDollars(entry.values.text, "L16")).toBe(ptetDollars);
          expect(parseDollars(entry.values.text, "L17")).toBe(withheldDollars + priorPaidDollars + ptetDollars);
          expect(parseDollars(entry.values.text, "L26") - parseDollars(entry.values.text, "L22")).toBe(settlementNetDollars);
          expect(entry.pageIndices).toContain(2);
          expect(entry.pageIndices).toContain(7);
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();

          const lineSumOnly = { ...entry, reconcileFields: [], reconcileCheckboxes: [], reconcileRadios: [] };
          const drifted = { ...entry.values, text: { ...entry.values.text, L16: "0" } };
          expect(verifyReconciliation(lineSumOnly, drifted)).toMatch(/line-sum check/);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("preserves RI-1040 Line 14f PTET credit plus priorPaid and passes RI line-sum checks", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 5_000 }),
        fc.integer({ min: 1_000, max: 5_000 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        (ptetDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          const { corrected, before, after, report, stateReport, settlementNetDollars, amendInput } = runStateAmendment(
            "RI",
            ptetDollars,
            withheldDollars,
            priorPaidDollars,
            priorOverpayDollars,
          );
          const entry = planStateAmendmentEntries({
            code: "RI",
            input: corrected,
            beforeState: before.state,
            before,
            afterState: after.state,
            after,
            stateReport,
            report,
            amendInput,
          })?.[0];
          if (!entry) throw new Error("missing RI entry");
          const F = RI_RI1040_FIELDS;
          expect(parseDollars(entry.values.text, F.otherPayments)).toBe(ptetDollars + priorPaidDollars);
          expect(parseDollars(entry.values.text, F.totalPayments)).toBe(withheldDollars + ptetDollars + priorPaidDollars);
          expect(parseDollars(entry.values.text, F.refund) - parseDollars(entry.values.text, F.totalAmountDue)).toBe(settlementNetDollars);
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
        },
      ),
      { numRuns: 25 },
    );
  });

  it("verifies ID Form 40 Line 50 with Line 48 PTET credit included", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 5_000 }),
        fc.integer({ min: 1_000, max: 5_000 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        (ptetDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          const { corrected, before, after, report, stateReport, amendInput } = runStateAmendment(
            "ID",
            ptetDollars,
            withheldDollars,
            priorPaidDollars,
            priorOverpayDollars,
          );
          const entry = planStateAmendmentEntries({
            code: "ID",
            input: corrected,
            beforeState: before.state,
            before,
            afterState: after.state,
            after,
            stateReport,
            report,
            amendInput,
          })?.[0];
          if (!entry) throw new Error("missing ID entry");
          const F = ID_40_FIELDS;
          expect(parseDollars(entry.values.text, F.entityPayments)).toBe(ptetDollars);
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();

          const lineSumOnly = { ...entry, reconcileFields: [], reconcileCheckboxes: [], reconcileRadios: [] };
          const drifted = { ...entry.values, text: { ...entry.values.text, [F.entityPayments]: "0" } };
          expect(verifyReconciliation(lineSumOnly, drifted)).toMatch(/line-sum check/);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("balances MA Form 1, KS K-40, and KY 740 amended payment totals with PTET and enforces line-sum checks", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500, max: 5_000 }),
        fc.integer({ min: 500, max: 5_000 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 8_000 }),
        (ptetDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          for (const code of ["MA", "KS", "KY"] as const) {
            const { corrected, before, after, report, stateReport, settlementNetDollars, amendInput } = runStateAmendment(
              code,
              ptetDollars,
              withheldDollars,
              priorPaidDollars,
              priorOverpayDollars,
            );
            const entry = planStateAmendmentEntries({
              code,
              input: corrected,
              beforeState: before.state,
              before,
              afterState: after.state,
              after,
              stateReport,
              report,
              amendInput,
            })?.[0];
            if (!entry) throw new Error(`missing ${code} entry`);
            expect(verifyReconciliation(entry, entry.values)).toBeUndefined();

            const lineSumOnly = { ...entry, reconcileFields: [], reconcileCheckboxes: [], reconcileRadios: [] };
            if (code === "MA") {
              const F = MA_FORM1_FIELDS;
              const A = MA_FORM1_AMENDED_FIELDS;
              expect(parseDollars(entry.values.text, F.totalPayments)).toBe(
                withheldDollars + priorPaidDollars + parseDollars(entry.values.text, F.totalRefundableCredits),
              );
              expect(parseDollars(entry.values.text, F.totalTaxLine37)).toBe(
                parseDollars(entry.values.text, F.taxAfterCredits) + parseDollars(entry.values.text, A.priorOverpayment),
              );
              expect(parseDollars(entry.values.text, F.refund) - parseDollars(entry.values.text, F.taxDue)).toBe(settlementNetDollars);
              const drifted = {
                ...entry.values,
                text: { ...entry.values.text, [F.totalPayments]: String(parseDollars(entry.values.text, F.totalPayments) - ptetDollars) },
              };
              expect(verifyReconciliation(lineSumOnly, drifted)).toMatch(/line-sum check/);
            } else if (code === "KS") {
              const F = KS_K40_FIELDS;
              const A = KS_K40_AMENDED_FIELDS;
              expect(parseDollars(entry.values.text, F.ptetCredit)).toBe(ptetDollars);
              expect(parseDollars(entry.values.text, F.refund) - parseDollars(entry.values.text, F.amountOwed)).toBe(settlementNetDollars);
              const expected27 = withheldDollars + ptetDollars + priorPaidDollars - priorOverpayDollars;
              expect(entry.values.checkboxes[A.totalRefundableNegative]).toBe(expected27 < 0);
              expect(parseDollars(entry.values.text, F.totalRefundable)).toBe(Math.abs(expected27));
              const drifted = { ...entry.values, text: { ...entry.values.text, [F.ptetCredit]: "0" } };
              expect(verifyReconciliation(lineSumOnly, drifted)).toMatch(/line-sum check/);
            } else {
              const F = KY_740_FIELDS;
              const A = KY_740_AMENDED_FIELDS;
              expect(parseDollars(entry.values.text, F.line31g)).toBe(ptetDollars);
              expect(parseDollars(entry.values.text, F.line32)).toBe(withheldDollars + ptetDollars + priorPaidDollars);
              expect(parseDollars(entry.values.text, F.line30)).toBe(
                parseDollars(entry.values.text, F.line28) + parseDollars(entry.values.text, A.priorOverpayment),
              );
              expect(parseDollars(entry.values.text, F.line41) - parseDollars(entry.values.text, F.line36)).toBe(settlementNetDollars);
              const drifted = {
                ...entry.values,
                text: { ...entry.values.text, [F.line32]: String(parseDollars(entry.values.text, F.line32) - ptetDollars) },
              };
              expect(verifyReconciliation(lineSumOnly, drifted)).toMatch(/line-sum check/);
            }
          }
        },
      ),
      { numRuns: 20 },
    );
  });

  testWithOfficialForms(
    "emits verified official PDFs with zero worksheet fallbacks for all seven PTET states",
    async () => {
      const loadTemplate = async (key: string): Promise<Uint8Array | undefined> => {
        const rel = key.startsWith("states/") ? `${key}.pdf` : `states/${key}.pdf`;
        try {
          return new Uint8Array(readFileSync(resolve(process.cwd(), "assets/forms/2025", rel)));
        } catch {
          return undefined;
        }
      };

      for (const code of ["IL", "OH", "RI", "ID", "MA", "KS", "KY"] as const) {
        const { corrected, before, after, report, settlementNetDollars } = runStateAmendment(code, 3_000, 5_000, 200, 100);
        const packets = await buildStateAmendmentPackets({ input: corrected, before, after, report, loadTemplate });
        const packet = packets[0];
        expect(packet?.tier, code).toBe("official");
        expect(packet?.fallback, code).toBe(false);
        if (!packet) continue;
        const doc = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
        const form = doc.getForm();
        if (code === "IL") {
          expect(Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.ptetCredit}`).getText())).toBe(3_000);
          expect(Number(form.getTextField(`il_1040x.${IL_1040X_FIELDS.refund}`).getText())).toBe(settlementNetDollars);
        } else if (code === "OH") {
          expect(Number(form.getTextField("oh_it1040.L16").getText())).toBe(3_000);
          expect(Number(form.getTextField("oh_it1040.L26").getText())).toBe(settlementNetDollars);
        } else if (code === "RI") {
          expect(Number(form.getTextField(`ri_ri1040.${RI_RI1040_FIELDS.otherPayments}`).getText())).toBe(3_200);
          expect(Number(form.getTextField(`ri_ri1040.${RI_RI1040_FIELDS.refund}`).getText())).toBe(settlementNetDollars);
        }
      }
    },
    60_000,
  );
});

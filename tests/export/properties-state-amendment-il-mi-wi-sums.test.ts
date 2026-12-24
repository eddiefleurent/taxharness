import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { IL_1040X_FIELDS, mapIl1040XFields } from "../../src/export/amendments/state-amendment-ca-il-maps.js";
import { planStateAmendmentEntries } from "../../src/export/amendments/state-amendment-plans.js";
import { verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { MI_1040_FIELDS } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { reconcileStateReadback, STATE_ACROFORM_REGISTRY } from "../../src/export/states/state-acroform-registry.js";
import { WI_FORM1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

const parseDollars = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");

function buildIlInput(useTaxDollars: number, withheldDollars: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "IL",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    ilCredits: { useTaxCents: useTaxDollars * 100 },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Prairie Co",
        box1WagesCents: 6_000_000,
        box2FedWithheldCents: 900_000,
        state: "IL",
        box16StateWagesCents: 6_000_000,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
  });
}

function buildMiInput(ptetCreditDollars: number, withheldDollars: number, interestDollars: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "MI",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Great Lakes Co",
        box1WagesCents: 7_500_000,
        box2FedWithheldCents: 1_500_000,
        state: "MI",
        box16StateWagesCents: 7_500_000,
        box17StateWithheldCents: withheldDollars * 100,
      },
    ],
    form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Lake Bank", box1InterestCents: interestDollars * 100 }] : [],
    k1s:
      ptetCreditDollars > 0
        ? [
            {
              id: "k1",
              owner: "primary",
              entityName: "Michigan Pass-Through LLC",
              entityType: "P",
              ordinaryBusinessIncomeCents: 1_000_000,
              ptetElections: [{ state: "MI", entityPtetPaidCents: ptetCreditDollars * 100, ownerCreditCents: ptetCreditDollars * 100 }],
            },
          ]
        : [],
  });
}

function buildWiInput(
  withheldCents: number,
  estimatedCents: number,
  interestCents: number,
  roundingMode: "wholeDollar" | "cents",
  wagesCents = 7_500_000,
) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "WI",
    roundingMode,
    federalDependentCredits: { dependents: [] },
    ...(estimatedCents > 0 ? { stateEstimatedPaymentsCents: { WI: estimatedCents } } : {}),
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Badger Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 1_500_000,
        state: "WI",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: withheldCents,
      },
    ],
    form1099Ints: interestCents > 0 ? [{ id: "i1", payer: "Lake Bank", box1InterestCents: interestCents }] : [],
  });
}

describe("IL-1040-X use tax amendment lookup", () => {
  it("uses amended Line 21 use tax across increases, decreases, and zeroing to $0", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 0, max: 600 }),
        fc.integer({ min: 1_500, max: 4_000 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        (origUseTaxDollars, corrUseTaxDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          const original = buildIlInput(origUseTaxDollars, withheldDollars);
          const corrected = buildIlInput(corrUseTaxDollars, withheldDollars);
          const before = calculateReturn(original);
          const after = calculateReturn(corrected);
          const report = calculateAmendment(
            corrected,
            {
              original,
              previouslyAdjusted: false,
              paidCents: 0,
              overpaymentCents: 0,
              statePayments: { IL: { paidCents: priorPaidDollars * 100, overpaymentCents: priorOverpayDollars * 100 } },
              reason: "other",
              confirmed: true,
            },
            calculateReturn,
          );
          const stateReport = report.states.find((item) => item.code === "IL");
          if (!stateReport?.settlement) throw new Error("missing IL state settlement");

          const mapped = mapIl1040XFields(corrected, before.state, after.state, after, stateReport, report);
          const F = IL_1040X_FIELDS;
          const useTax = parseDollars(mapped.text, F.useTax);
          const taxAfterCredits = parseDollars(mapped.text, F.taxAfterCredits);
          const totalTax = parseDollars(mapped.text, F.totalTax);
          const totalTax24 = parseDollars(mapped.text, F.totalTaxLine24);
          const totalPayments = parseDollars(mapped.text, F.totalPayments);
          const refund = parseDollars(mapped.text, F.refund);
          const amountOwed = parseDollars(mapped.text, F.amountOwed);

          expect(useTax).toBe(corrUseTaxDollars);
          expect(totalTax).toBe(taxAfterCredits + corrUseTaxDollars);
          expect(totalTax24).toBe(totalTax);
          expect(totalTax * 100).toBe(after.state.totalTaxCents);
          expect(totalPayments).toBe(withheldDollars + priorPaidDollars);

          const expectedNetDollars = Math.round(
            (stateReport.settlement.additionalRefundCents - stateReport.settlement.additionalOwedCents) / 100,
          );
          expect(refund - amountOwed).toBe(expectedNetDollars);
          expect(refund - amountOwed).toBe(totalPayments - priorOverpayDollars - totalTax);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("emits 0 on Line 21 when IL use tax is amended down to $0", () => {
    const original = buildIlInput(250, 2_500);
    const corrected = buildIlInput(0, 2_500);
    const before = calculateReturn(original);
    const after = calculateReturn(corrected);
    const report = calculateAmendment(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { IL: { paidCents: 10_000, overpaymentCents: 0 } },
        reason: "other",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find((item) => item.code === "IL");
    if (!stateReport?.settlement) throw new Error("missing IL state settlement");

    const mapped = mapIl1040XFields(corrected, before.state, after.state, after, stateReport, report);
    expect(mapped.text[IL_1040X_FIELDS.useTax]).toBe("0");
    expect(parseDollars(mapped.text, IL_1040X_FIELDS.totalTax) * 100).toBe(after.state.totalTaxCents);
  });
});

describe("MI-1040 Amended PTET credit payment sums and verification", () => {
  it("includes MI PTET credit on Line 30 in Line 34 and matches amended settlement", () => {
    fc.assert(
      fc.property(
        fc.oneof(fc.constant(0), fc.integer({ min: 100, max: 6_000 })),
        fc.integer({ min: 500, max: 4_000 }),
        fc.integer({ min: 0, max: 500 }),
        fc.integer({ min: 0, max: 500 }),
        (ptetCreditDollars, withheldDollars, priorPaidDollars, priorOverpayDollars) => {
          const original = buildMiInput(0, withheldDollars, 0);
          const corrected = buildMiInput(ptetCreditDollars, withheldDollars, 1_000);
          const before = calculateReturn(original);
          const after = calculateReturn(corrected);
          const report = calculateAmendment(
            corrected,
            {
              original,
              previouslyAdjusted: false,
              paidCents: 0,
              overpaymentCents: 0,
              statePayments: { MI: { paidCents: priorPaidDollars * 100, overpaymentCents: priorOverpayDollars * 100 } },
              reason: "credits",
              confirmed: true,
            },
            calculateReturn,
          );
          const stateReport = report.states.find((item) => item.code === "MI");
          if (!stateReport?.settlement) throw new Error("missing MI state settlement");

          const entries = planStateAmendmentEntries({
            code: "MI",
            input: corrected,
            beforeState: before.state,
            before,
            afterState: after.state,
            after,
            stateReport,
            report,
            amendInput: {
              isAmended: true,
              priorPaidCents: stateReport.settlement.priorPaidCents,
              priorOverpaymentCents: stateReport.settlement.priorOverpaymentCents,
              explanation: report.explanation,
            },
          });
          const entry = entries?.[0];
          if (!entry) throw new Error("missing MI amended entry");

          const text = entry.values.text;
          const line25 = parseDollars(text, MI_1040_FIELDS.totalTaxLiability);
          const line28b = parseDollars(text, MI_1040_FIELDS.michiganEitc);
          const line30 = parseDollars(text, MI_1040_FIELDS.ptetCredit);
          const line31 = parseDollars(text, MI_1040_FIELDS.withholding);
          const line32 = parseDollars(text, MI_1040_FIELDS.estimatedPayments);
          const line33c = parseDollars(text, "Line 33c");
          const line34 = parseDollars(text, MI_1040_FIELDS.totalPayments);
          const line36 = parseDollars(text, MI_1040_FIELDS.amountOwed);
          const line37 = parseDollars(text, MI_1040_FIELDS.overpayment);
          const line39 = parseDollars(text, MI_1040_FIELDS.refund);

          if (ptetCreditDollars > 0) {
            expect(line30).toBe(ptetCreditDollars);
          } else {
            expect(text[MI_1040_FIELDS.ptetCredit]).toBeUndefined();
          }
          expect(line33c).toBe(priorPaidDollars - priorOverpayDollars);
          expect(line34).toBe(line28b + ptetCreditDollars + line31 + line32 + line33c);
          expect(line37 - line36).toBe(line34 - line25);
          expect(line39).toBe(line37);

          const expectedNetDollars = Math.round(
            (stateReport.settlement.additionalRefundCents - stateReport.settlement.additionalOwedCents) / 100,
          );
          expect(line37 - line36).toBe(expectedNetDollars);
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();

          const lineSumOnly = { ...entry, reconcileFields: [], reconcileCheckboxes: [], reconcileRadios: [] };
          const drifted = { ...entry.values, text: { ...text, [MI_1040_FIELDS.totalPayments]: String(line34 + 1) } };
          expect(verifyReconciliation(lineSumOnly, drifted)).toMatch(/line-sum check/);
        },
      ),
      { numRuns: 30 },
    );
  });
});

describe("WI Form 1 Amended line-sum verification", () => {
  it("reconciles an original Form 1 cents export with allocated payment lines", () => {
    const input = buildWiInput(100_050, 50_050, 15_049, "cents");
    const result = calculateReturn(input);
    const spec = STATE_ACROFORM_REGISTRY.WI(undefined).find((candidate) => candidate.key === "wi_form1");
    if (!spec || result.state.status !== "calculated") throw new Error("missing WI Form 1 spec");
    const mapped = spec.mapFields(input, result.state, result);
    expect(parseDollars(mapped.text, WI_FORM1_FIELDS.withholding)).toBe(1_001);
    expect(parseDollars(mapped.text, WI_FORM1_FIELDS.estimatedPayments)).toBe(500);
    expect(() => reconcileStateReadback(spec, mapped, input, result.state, result)).not.toThrow();
  });

  it("caps amended WI Form 1 payments at the rounded amount actually paid", () => {
    const original = buildWiInput(100_050, 50_050, 10_049, "cents", 3_360_112);
    const corrected = buildWiInput(100_050, 50_050, 15_049, "cents", 3_360_112);
    const before = calculateReturn(original);
    const after = calculateReturn(corrected);
    const report = calculateAmendment(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { WI: { paidCents: 0, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find((item) => item.code === "WI");
    const settlement = stateReport?.settlement;
    if (!stateReport || !settlement) throw new Error("missing WI state settlement");
    expect(settlement.additionalRefundCents).toBe(70_050);
    const entries = planStateAmendmentEntries({
      code: "WI",
      input: corrected,
      beforeState: before.state,
      before,
      afterState: after.state,
      after,
      stateReport,
      report,
      amendInput: {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: report.explanation,
      },
    });
    const wiForm1 = entries?.find((entry) => entry.templateKey === "wi_form1");
    if (!wiForm1) throw new Error("missing WI Form 1 amended entry");
    const F = WI_FORM1_FIELDS;
    const text = wiForm1.values.text;
    expect(parseDollars(text, F.totalTax)).toBe(801);
    expect(parseDollars(text, F.withholding)).toBe(1_001);
    expect(parseDollars(text, F.estimatedPayments)).toBe(500);
    expect(parseDollars(text, F.totalPayments)).toBe(1_501);
    expect(parseDollars(text, F.refund)).toBe(700);
    expect(verifyReconciliation(wiForm1, wiForm1.values)).toBeUndefined();
  });

  it("rounds a ten-cent amended WI Form 1 refund to zero instead of overstating it", () => {
    const original = buildWiInput(0, 0, 10_049, "cents", 3_767_782);
    const corrected = buildWiInput(0, 0, 15_049, "cents", 3_767_782);
    const before = calculateReturn(original);
    const after = calculateReturn(corrected);
    const report = calculateAmendment(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { WI: { paidCents: 100_150, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find((item) => item.code === "WI");
    const settlement = stateReport?.settlement;
    if (!stateReport || !settlement) throw new Error("missing WI state settlement");
    expect(settlement.additionalRefundCents).toBe(10);
    const entries = planStateAmendmentEntries({
      code: "WI",
      input: corrected,
      beforeState: before.state,
      before,
      afterState: after.state,
      after,
      stateReport,
      report,
      amendInput: {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: report.explanation,
      },
    });
    const wiForm1 = entries?.find((entry) => entry.templateKey === "wi_form1");
    if (!wiForm1) throw new Error("missing WI Form 1 amended entry");
    const F = WI_FORM1_FIELDS;
    const text = wiForm1.values.text;
    expect(parseDollars(text, F.totalTax)).toBe(1_001);
    expect(parseDollars(text, F.previousPayments)).toBe(1_001);
    expect(parseDollars(text, F.totalPayments)).toBe(1_001);
    expect(parseDollars(text, F.refund)).toBe(0);
    expect(parseDollars(text, F.amountOwed)).toBe(0);
    expect(verifyReconciliation(wiForm1, wiForm1.values)).toBeUndefined();
  });

  it("keeps exact prior payments on Line 36 when fractional payments round to zero", () => {
    const original = buildWiInput(40, 7, 0, "cents", 1_700_000);
    const corrected = buildWiInput(40, 7, 0, "cents", 1_713_100);
    const before = calculateReturn(original);
    const after = calculateReturn(corrected);
    const report = calculateAmendment(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { WI: { paidCents: 500, overpaymentCents: 49 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find((item) => item.code === "WI");
    const settlement = stateReport?.settlement;
    if (!stateReport || !settlement) throw new Error("missing WI state settlement");
    expect(settlement.additionalOwedCents).toBe(9_551);
    const entries = planStateAmendmentEntries({
      code: "WI",
      input: corrected,
      beforeState: before.state,
      before,
      afterState: after.state,
      after,
      stateReport,
      report,
      amendInput: {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: report.explanation,
      },
    });
    const wiForm1 = entries?.find((entry) => entry.templateKey === "wi_form1");
    if (!wiForm1) throw new Error("missing WI Form 1 amended entry");
    const F = WI_FORM1_FIELDS;
    const text = wiForm1.values.text;
    expect(parseDollars(text, F.totalTax)).toBe(100);
    expect(parseDollars(text, F.withholding)).toBe(0);
    expect(parseDollars(text, F.estimatedPayments)).toBe(0);
    expect(parseDollars(text, F.previousPayments)).toBe(5);
    expect(parseDollars(text, F.totalPayments)).toBe(5);
    expect(parseDollars(text, F.previousRefunds)).toBe(0);
    expect(parseDollars(text, F.netPayments)).toBe(5);
    expect(parseDollars(text, F.overpaid)).toBe(0);
    expect(parseDollars(text, F.refund)).toBe(0);
    expect(parseDollars(text, F.underpaid)).toBe(95);
    expect(parseDollars(text, F.amountOwed)).toBe(95);
    expect(wiForm1.reconcileLineSums?.map((check) => check.label)).toEqual([
      "Line 37 = sum(Lines 28..36)",
      "Line 39 = Line 37 - Line 38",
      "Line 40 - Line 43 = Line 39 - Line 27",
      "Line 41 = Line 40 - Line 42",
      "Line 45 = Line 43 + Line 44",
    ]);
    expect(verifyReconciliation(wiForm1, wiForm1.values)).toBeUndefined();
  });

  it("reconciles WI Form 1 payments with the amended settlement when payment lines have cents", () => {
    const original = buildWiInput(100_050, 50_050, 10_049, "cents");
    const corrected = buildWiInput(100_050, 50_050, 15_049, "cents");
    const before = calculateReturn(original);
    const after = calculateReturn(corrected);
    const report = calculateAmendment(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { WI: { paidCents: 0, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      calculateReturn,
    );
    const stateReport = report.states.find((item) => item.code === "WI");
    const settlement = stateReport?.settlement;
    if (!settlement) throw new Error("missing WI state settlement");
    const entries = planStateAmendmentEntries({
      code: "WI",
      input: corrected,
      beforeState: before.state,
      before,
      afterState: after.state,
      after,
      stateReport,
      report,
      amendInput: {
        isAmended: true,
        priorPaidCents: settlement.priorPaidCents,
        priorOverpaymentCents: settlement.priorOverpaymentCents,
        explanation: report.explanation,
      },
    });
    const wiForm1 = entries?.find((entry) => entry.templateKey === "wi_form1");
    if (!wiForm1) throw new Error("missing WI Form 1 amended entry");
    const F = WI_FORM1_FIELDS;
    const text = wiForm1.values.text;
    const expectedNetDollars =
      settlement.additionalRefundCents > 0
        ? Math.round(settlement.additionalRefundCents / 100)
        : -Math.round(settlement.additionalOwedCents / 100);
    expect(parseDollars(text, F.refund) - parseDollars(text, F.amountOwed)).toBe(expectedNetDollars);
    expect(parseDollars(text, F.withholding) + parseDollars(text, F.estimatedPayments)).toBe(1_501);
    expect(verifyReconciliation(wiForm1, wiForm1.values)).toBeUndefined();
  });

  it("reconciles WI Form 1 within one dollar of settlement net and verifies every line-sum equation across rounding modes", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 500_000 }),
        fc.integer({ min: 0, max: 150_000 }),
        fc.integer({ min: 0, max: 80_000 }),
        fc.integer({ min: 0, max: 80_000 }),
        fc.constantFrom("wholeDollar" as const, "cents" as const),
        (withheldCents, estimatedCents, priorPaidCents, priorOverpayCents, roundingMode) => {
          const original = buildWiInput(withheldCents, estimatedCents, 10_049, roundingMode);
          const corrected = buildWiInput(withheldCents, estimatedCents, 150_049, roundingMode);
          const before = calculateReturn(original);
          const after = calculateReturn(corrected);
          const report = calculateAmendment(
            corrected,
            {
              original,
              previouslyAdjusted: false,
              paidCents: 0,
              overpaymentCents: 0,
              statePayments: { WI: { paidCents: priorPaidCents, overpaymentCents: priorOverpayCents } },
              reason: "income",
              confirmed: true,
            },
            calculateReturn,
          );
          const stateReport = report.states.find((item) => item.code === "WI");
          const settlement = stateReport?.settlement;
          if (!stateReport || !settlement) throw new Error("missing WI state settlement");

          const entries = planStateAmendmentEntries({
            code: "WI",
            input: corrected,
            beforeState: before.state,
            before,
            afterState: after.state,
            after,
            stateReport,
            report,
            amendInput: {
              isAmended: true,
              priorPaidCents: settlement.priorPaidCents,
              priorOverpaymentCents: settlement.priorOverpaymentCents,
              explanation: report.explanation,
            },
          });
          const wiForm1 = entries?.find((e) => e.templateKey === "wi_form1");
          if (!wiForm1) throw new Error("missing WI Form 1 amended entry");

          const F = WI_FORM1_FIELDS;
          const text = wiForm1.values.text;
          const expectedNetDollars =
            settlement.additionalRefundCents > 0
              ? Math.round(settlement.additionalRefundCents / 100)
              : -Math.round(settlement.additionalOwedCents / 100);
          const refund = parseDollars(text, F.refund);
          const owed = parseDollars(text, F.amountOwed);
          const formNet = refund - owed;
          expect(parseDollars(text, F.totalTax)).toBe(Math.round(after.state.totalTaxCents / 100));
          expect(Math.abs(parseDollars(text, F.previousPayments) - Math.round(settlement.priorPaidCents / 100))).toBeLessThanOrEqual(1);
          expect(parseDollars(text, F.previousRefunds)).toBe(Math.round(settlement.priorOverpaymentCents / 100));
          expect(refund === 0 || owed === 0).toBe(true);
          expect(Math.abs(formNet - expectedNetDollars)).toBeLessThanOrEqual(1);
          expect(formNet * expectedNetDollars).toBeGreaterThanOrEqual(0);
          expect(verifyReconciliation(wiForm1, wiForm1.values)).toBeUndefined();

          const lineSumOnly = { ...wiForm1, reconcileFields: [], reconcileCheckboxes: [], reconcileRadios: [] };
          const checkedFields = [
            F.totalTax,
            F.withholding,
            F.estimatedPayments,
            F.eitc,
            F.farmlandA,
            F.farmlandB,
            F.repaymentCredit,
            F.homesteadCredit,
            F.veteransCredit,
            F.refundableScheduleCr,
            F.previousPayments,
            F.totalPayments,
            F.previousRefunds,
            F.netPayments,
            F.overpaid,
            F.refund,
            F.appliedToNextYear,
            F.underpaid,
            F.underpaymentInterest,
            F.amountOwed,
          ];
          for (const field of checkedFields) {
            const drifted = { ...wiForm1.values, text: { ...text, [field]: String(parseDollars(text, field) + 1) } };
            expect(verifyReconciliation(lineSumOnly, drifted), field).toMatch(/line-sum check/);
          }
        },
      ),
      { numRuns: 30 },
    );
  });
});

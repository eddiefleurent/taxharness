import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  AL_FORM40_AMENDED_FIELDS,
  AR_AR1000F_AMENDED_FIELDS,
  ID_40_AMENDED_FIELDS,
  NE_1040N_AMENDED_FIELDS,
  planLaAlArUtIdHiNeAmendment,
  UT_TC40_AMENDED_FIELDS,
} from "../../src/export/amendments/state-amendment-la-al-ar-ut-id-hi-ne-maps.js";
import {
  DC_D40_AMENDED_FIELDS,
  MT_FORM2_AMENDED_FIELDS,
  mtForm2AmendedFieldsForYear,
  planMtDeDcVtRiNdAmendment,
} from "../../src/export/amendments/state-amendment-mt-de-dc-vt-ri-nd-maps.js";
import { type OfficialAmendedFormEntry, verifyReconciliation } from "../../src/export/amendments/state-amendment-verify.js";
import { IA_1040_AMENDED_FIELDS, planWiInIaKsKyOrAmendment } from "../../src/export/amendments/state-amendment-wi-in-ia-ks-ky-or-maps.js";
import { AL_FORM40_FIELDS } from "../../src/export/states/al-hi-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS, MT_FORM2_FIELDS } from "../../src/export/states/id-dc-mt-field-maps.js";
import { mtForm2FieldsForYear } from "../../src/export/states/mt-form2-field-map.js";
import { RI_RI1040_FIELDS } from "../../src/export/states/nd-ri-field-maps.js";
import { NE_1040N_FIELDS } from "../../src/export/states/ne-ky-in-field-maps.js";
import { AR_AR1000F_FIELDS } from "../../src/export/states/ut-ar-field-maps.js";
import { IA_1040_FIELDS, UT_TC40_FIELDS } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment } from "../../src/tax/index.js";

type WholeDollarState = "MT" | "DC" | "UT" | "ID" | "NE" | "AR" | "AL";
type CentsState = "RI" | "IA";
type TargetState = WholeDollarState | CentsState;
type RoundingMode = "cents" | "wholeDollar";

const WHOLE_DOLLAR_STATES: readonly WholeDollarState[] = ["MT", "DC", "UT", "ID", "NE", "AR", "AL"];
const CENTS_STATES: readonly CentsState[] = ["RI", "IA"];

interface AmendmentScenario {
  state: TargetState;
  roundingMode: RoundingMode;
  withheldCents: number;
  estimatedCents: number;
  priorPaidCents: number;
  priorOverpaymentCents: number;
  taxYear?: 2025 | 2026;
}

function buildInput(s: AmendmentScenario, interestCents: number) {
  return AuditInputSchema.parse({
    taxYear: s.taxYear ?? 2025,
    filingStatus: "single",
    state: s.state,
    ...(s.state === "IA" ? { iaSchoolDistrictSurtaxRate: 0 } : {}),
    roundingMode: s.roundingMode,
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Example Payroll LLC",
        box1WagesCents: 7_500_000,
        box2FedWithheldCents: 1_200_000,
        state: s.state,
        box16StateWagesCents: 7_500_000,
        box17StateWithheldCents: s.withheldCents,
      },
    ],
    form1099Ints: interestCents > 0 ? [{ id: "i1", payer: "Example Bank", box1InterestCents: interestCents }] : [],
    stateEstimatedPaymentsCents: { [s.state]: s.estimatedCents },
  });
}

function runAmendment(s: AmendmentScenario) {
  const original = buildInput(s, 100_000);
  const corrected = buildInput(s, 500_000);
  const before = calculateReturn(original);
  const after = calculateReturn(corrected);
  const report = calculateAmendment(
    corrected,
    {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      statePayments: { [s.state]: { paidCents: s.priorPaidCents, overpaymentCents: s.priorOverpaymentCents } },
      reason: "income",
      confirmed: true,
    },
    calculateReturn,
  );
  const stateReport = report.states.find((item) => item.code === s.state);
  if (!stateReport?.settlement) throw new Error(`missing settlement for ${s.state}`);
  const args = {
    code: s.state,
    input: corrected,
    beforeState: before.state,
    before,
    afterState: after.state,
    after,
    stateReport,
    report,
    amendInput: {
      isAmended: true as const,
      priorPaidCents: s.priorPaidCents,
      priorOverpaymentCents: s.priorOverpaymentCents,
      explanation: report.explanation,
    },
  };
  const entries = planLaAlArUtIdHiNeAmendment(args) ?? planMtDeDcVtRiNdAmendment(args) ?? planWiInIaKsKyOrAmendment(args);
  const entry = entries?.find((e) => e.templateKey !== "ia_102");
  if (!entry) throw new Error(`missing amended form entry for ${s.state}`);
  return { entry, settlement: stateReport.settlement };
}

const intVal = (text: Record<string, string>, field: string): number => Number((text[field] ?? "0").trim());

function readSplitCents(text: Record<string, string>, dollarsField: string, centsField: string): number {
  const rawD = (text[dollarsField] ?? "0").trim();
  const rawC = (text[centsField] ?? "0").trim();
  const sign = rawD.startsWith("-") ? -1 : 1;
  return sign * (Math.abs(Number(rawD)) * 100 + Math.abs(Number(rawC)));
}

const riCentsField = (dollarsField: string): string => {
  const i = dollarsField.lastIndexOf("[0]");
  return `${dollarsField.slice(0, i)}-00[0]`;
};

function assertExactWholeDollarPaymentFootings(state: WholeDollarState, entry: OfficialAmendedFormEntry): void {
  const t = entry.values.text;
  if (state === "MT") {
    const F = MT_FORM2_FIELDS;
    const A = MT_FORM2_AMENDED_FIELDS;
    expect(intVal(t, F.totalPayments)).toBe(
      intVal(t, F.totalWithholding) +
        intVal(t, F.estimatedPayments) +
        intVal(t, F.earnedIncomeCredit) +
        intVal(t, A.priorPaid) -
        intVal(t, A.priorOverpayment),
    );
  } else if (state === "DC") {
    const F = DC_D40_FIELDS;
    const A = DC_D40_AMENDED_FIELDS;
    expect(intVal(t, F.totalPayments)).toBe(
      intVal(t, F.totalRefundableCredits) +
        intVal(t, F.withholding) +
        intVal(t, F.estimatedPayments) +
        intVal(t, F.extensionPayment) +
        intVal(t, A.priorPaid),
    );
  } else if (state === "UT") {
    const F = UT_TC40_FIELDS;
    const A = UT_TC40_AMENDED_FIELDS;
    expect(intVal(t, F.totalWithholdingRefundable)).toBe(intVal(t, F.withholding) + intVal(t, F.prepaid) + intVal(t, A.priorPaid));
  } else if (state === "ID") {
    const F = ID_40_FIELDS;
    const A = ID_40_AMENDED_FIELDS;
    expect(intVal(t, F.totalPayments)).toBe(
      intVal(t, F.foodTaxCredit) + intVal(t, F.withholding) + intVal(t, F.estimatedPayments) + intVal(t, F.entityPayments),
    );
    expect(intVal(t, F.overpaid) - intVal(t, F.totalDue)).toBe(intVal(t, F.totalPayments) - intVal(t, F.totalPlusDonations));
    expect(intVal(t, A.amendedNet)).toBe(intVal(t, A.line58) + intVal(t, A.priorOverpayment) - intVal(t, A.priorPaid));
  } else if (state === "NE") {
    const F = NE_1040N_FIELDS;
    const A = NE_1040N_AMENDED_FIELDS;
    expect(intVal(t, F.totalPayments)).toBe(
      intVal(t, F.withholdingW2) +
        intVal(t, F.withholdingOther) +
        intVal(t, F.withholdingK1n) +
        intVal(t, F.ptetCredit) +
        intVal(t, F.estimatedPayments) +
        intVal(t, F.cdccRefundable) +
        intVal(t, F.eitcRefundable) +
        intVal(t, A.priorPaid),
    );
  } else if (state === "AR") {
    const F = AR_AR1000F_FIELDS;
    const A = AR_AR1000F_AMENDED_FIELDS;
    expect(intVal(t, F.totalPayments44)).toBe(intVal(t, F.withholding39a) + intVal(t, F.estimated40) + intVal(t, A.priorPaid));
  } else if (state === "AL") {
    const F = AL_FORM40_FIELDS;
    const A = AL_FORM40_AMENDED_FIELDS;
    expect(intVal(t, F.totalPayments)).toBe(
      intVal(t, F.withholdingTotal) + intVal(t, F.estimatedPayments) + intVal(t, F.refundableCredits) + intVal(t, A.priorPaid),
    );
  }
}

function readCentsNetBalance(state: CentsState, entry: OfficialAmendedFormEntry): number {
  const t = entry.values.text;
  if (state === "RI") {
    const F = RI_RI1040_FIELDS;
    const refund = readSplitCents(t, F.refund, riCentsField(F.refund));
    const owed = readSplitCents(t, F.totalAmountDue, riCentsField(F.totalAmountDue));
    return refund - owed;
  }
  const F = IA_1040_FIELDS;
  const refund = readSplitCents(t, F.refund, `${F.refund} (cents)`);
  const owed = readSplitCents(t, F.totalAmountDue, `${F.totalAmountDue} (cents)`);
  return refund - owed;
}

describe("State amendment PDF fractional-cent payment rounding", () => {
  it.each(WHOLE_DOLLAR_STATES)("foots printed payment totals exactly for %s when payments have fractional cents", (state) => {
    const { entry } = runAmendment({
      state,
      roundingMode: "cents",
      withheldCents: 120_049,
      estimatedCents: 50_049,
      priorPaidCents: 12_345,
      priorOverpaymentCents: 6_750,
    });
    expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
    assertExactWholeDollarPaymentFootings(state, entry);
  });

  it("excludes tax and withholding from base payments on 2026 Montana amended returns and reconciles strictly", () => {
    const { entry } = runAmendment({
      state: "MT",
      taxYear: 2026,
      roundingMode: "cents",
      withheldCents: 200_049,
      estimatedCents: 50_049,
      priorPaidCents: 12_345,
      priorOverpaymentCents: 6_750,
    });
    expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
    const F = mtForm2FieldsForYear(2026);
    const A = mtForm2AmendedFieldsForYear(2026);
    const t = entry.values.text;
    expect(intVal(t, F.taxAfterCredits)).toBeGreaterThan(0);
    expect(intVal(t, F.totalWithholding)).toBeGreaterThan(0);
    expect(intVal(t, F.totalPayments)).toBe(
      intVal(t, F.totalWithholding) +
        intVal(t, F.estimatedPayments) +
        intVal(t, F.earnedIncomeCredit) +
        intVal(t, A.priorPaid) -
        intVal(t, A.priorOverpayment),
    );
    expect(intVal(t, F.totalPayments)).not.toBe(
      intVal(t, F.taxAfterCredits) + intVal(t, F.totalWithholding) + intVal(t, A.priorPaid) - intVal(t, A.priorOverpayment),
    );
    expect(intVal(t, F.overpaid) - intVal(t, F.taxDue)).toBe(intVal(t, F.totalPayments) - intVal(t, F.taxAfterCredits));
    expect(intVal(t, F.refund)).toBe(intVal(t, F.overpaid));
  });

  it.each(CENTS_STATES)("preserves exact cents for prior payments on %s in cents mode", (state) => {
    const { entry, settlement } = runAmendment({
      state,
      roundingMode: "cents",
      withheldCents: 120_049,
      estimatedCents: 50_049,
      priorPaidCents: 12_345,
      priorOverpaymentCents: 6_750,
    });
    expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
    const expectedNet = settlement.additionalRefundCents - settlement.additionalOwedCents;
    expect(readCentsNetBalance(state, entry)).toBe(expectedNet);
    const t = entry.values.text;
    if (state === "RI") {
      const F = RI_RI1040_FIELDS;
      expect(readSplitCents(t, F.previouslyIssued, riCentsField(F.previouslyIssued))).toBe(6_750);
      expect(readSplitCents(t, F.otherPayments, riCentsField(F.otherPayments))).toBe(12_345);
    } else {
      const F = IA_1040_FIELDS;
      const A = IA_1040_AMENDED_FIELDS;
      expect(readSplitCents(t, A.previousRefunds, `${A.previousRefunds} (cents)`)).toBe(6_750);
      expect(readSplitCents(t, F.estimatedPayments, `${F.estimatedPayments} (cents)`)).toBe(50_049 + 12_345);
    }
  });

  it("reconciles all 7 whole-dollar amendment mappers for arbitrary fractional-cent payments across both rounding modes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<WholeDollarState>(...WHOLE_DOLLAR_STATES),
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 0, max: 500_099 }),
        fc.integer({ min: 0, max: 200_099 }),
        fc.integer({ min: 0, max: 100_099 }),
        fc.integer({ min: 0, max: 100_099 }),
        (state, roundingMode, withheldCents, estimatedCents, priorPaidCents, priorOverpaymentCents) => {
          const { entry } = runAmendment({ state, roundingMode, withheldCents, estimatedCents, priorPaidCents, priorOverpaymentCents });
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
          assertExactWholeDollarPaymentFootings(state, entry);
        },
      ),
      { numRuns: 70 },
    );
  });

  it("preserves exact cents-mode balances and whole-dollar balances on RI and IA for arbitrary fractional-cent payments", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<CentsState>(...CENTS_STATES),
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.integer({ min: 0, max: 500_099 }),
        fc.integer({ min: 0, max: 200_099 }),
        fc.integer({ min: 0, max: 100_099 }),
        fc.integer({ min: 0, max: 100_099 }),
        (state, roundingMode, withheldCents, estimatedCents, priorPaidCents, priorOverpaymentCents) => {
          const { entry, settlement } = runAmendment({
            state,
            roundingMode,
            withheldCents,
            estimatedCents,
            priorPaidCents,
            priorOverpaymentCents,
          });
          expect(verifyReconciliation(entry, entry.values)).toBeUndefined();
          const expectedNet = settlement.additionalRefundCents - settlement.additionalOwedCents;
          expect(readCentsNetBalance(state, entry)).toBe(expectedNet);
        },
      ),
      { numRuns: 60 },
    );
  });
});

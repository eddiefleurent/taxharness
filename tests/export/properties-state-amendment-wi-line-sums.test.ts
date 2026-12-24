import { describe, expect, it } from "vitest";
import {
  type OfficialAmendedFormEntry,
  RESIDENT_AMENDMENT_LINE_SUMS,
  verifyReconciliation,
} from "../../src/export/amendments/state-amendment-verify.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { WI_FORM1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";

const F = WI_FORM1_FIELDS;
const paymentFields = [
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
] as const;

const entry: OfficialAmendedFormEntry = {
  templateKey: "wi_form1",
  label: "WI Form 1",
  values: { text: {}, checkboxes: {}, warnings: [] },
  reconcileFields: [],
  reconcileCheckboxes: [],
  reconcileRadios: [],
  reconcileLineSums: RESIDENT_AMENDMENT_LINE_SUMS.WI,
  pageIndices: [0, 1, 2, 3, 4],
};

const cases: ReadonlyArray<{ name: string; text: Record<string, string> }> = [
  {
    name: "overpaid",
    text: {
      [F.totalTax]: "1000",
      [F.withholding]: "300",
      [F.estimatedPayments]: "200",
      [F.eitc]: "150",
      [F.farmlandA]: "50",
      [F.farmlandB]: "25",
      [F.repaymentCredit]: "15",
      [F.homesteadCredit]: "10",
      [F.veteransCredit]: "20",
      [F.refundableScheduleCr]: "30",
      [F.previousPayments]: "400",
      [F.totalPayments]: "1200",
      [F.previousRefunds]: "100",
      [F.netPayments]: "1100",
      [F.overpaid]: "100",
      [F.refund]: "70",
      [F.appliedToNextYear]: "30",
      [F.underpaid]: "0",
      [F.underpaymentInterest]: "0",
      [F.amountOwed]: "0",
    },
  },
  {
    name: "underpaid",
    text: {
      [F.totalTax]: "1000",
      [F.withholding]: "110",
      [F.estimatedPayments]: "90",
      [F.eitc]: "40",
      [F.farmlandA]: "15",
      [F.farmlandB]: "5",
      [F.repaymentCredit]: "20",
      [F.homesteadCredit]: "25",
      [F.veteransCredit]: "35",
      [F.refundableScheduleCr]: "45",
      [F.previousPayments]: "15",
      [F.totalPayments]: "400",
      [F.previousRefunds]: "50",
      [F.netPayments]: "350",
      [F.overpaid]: "0",
      [F.refund]: "0",
      [F.appliedToNextYear]: "0",
      [F.underpaid]: "650",
      [F.underpaymentInterest]: "12",
      [F.amountOwed]: "662",
    },
  },
];

const readback = (text: Record<string, string>): FormFieldValues => ({ text, checkboxes: {}, warnings: [] });
const lineFields = [
  F.totalTax,
  ...paymentFields,
  F.totalPayments,
  F.previousRefunds,
  F.netPayments,
  F.overpaid,
  F.refund,
  F.appliedToNextYear,
  F.underpaid,
  F.underpaymentInterest,
  F.amountOwed,
] as const;

describe("WI Form 1 independent line-sum oracle", () => {
  it("accepts hand-computed Form 1 values across overpayment and underpayment lines", () => {
    for (const item of cases) {
      expect(verifyReconciliation(entry, readback(item.text)), item.name).toBeUndefined();
    }
  });

  it("rejects a one-dollar error in every line participating in a Form 1 sum", () => {
    for (const item of cases) {
      for (const field of lineFields) {
        const drifted = { ...item.text, [field]: String(Number(item.text[field] ?? "0") + 1) };
        expect(verifyReconciliation(entry, readback(drifted)), `${item.name}:${field}`).toMatch(/line-sum check/);
      }
    }
  });
});

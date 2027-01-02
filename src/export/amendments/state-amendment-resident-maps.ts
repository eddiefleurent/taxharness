import { roundToWholeDollarsCents as round, sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import type { FormFieldValues } from "../field-format.js";
import { GA_500_FIELDS, ga500FieldsForYear, mapGa500Fields } from "../states/ga-500-field-map.js";
import { mapMi1040Fields, mapOhIt1040Fields } from "../states/il-pa-oh-ga-mi-field-maps.js";
import { mi1040FieldForYear, mi1040FieldsForYear, mi1040TotalDueFieldForYear } from "../states/mi-year-amounts.js";
import type { StateAmendmentFieldInput } from "../states/state-field-map-kit.js";
export interface StateAmendmentPlanArgs {
  code: string;
  input: TaxReturnInput;
  beforeState: StateReturnResult;
  before: TaxCalculationResult;
  afterState: StateReturnResult;
  after: TaxCalculationResult;
  stateReport: StateAmendmentReport;
  report: AmendmentReport;
  amendInput: StateAmendmentFieldInput;
}

import { stateLineCents, statePaymentsTotal, wholeDollarDigits as w } from "../states/state-field-map-kit.js";
import {
  type LineSumCheck,
  type OfficialAmendedFormEntry,
  RESIDENT_AMENDMENT_LINE_SUMS,
  reconcilePairs,
  reconcileRadioPairs,
} from "./state-amendment-verify.js";

const MN_M1X_ORIG_STATUS = {
  single: "Single",
  mfj: "Married filing jointly",
  mfs: "Married filing separately",
  hoh: "Head of household",
  qss: "Qualifying surviving spouse",
} as const;

const MN_M1X_AMENDED_STATUS = {
  single: "Single_2",
  mfj: "Married filing jointly_2",
  mfs: "Married filing separately_2",
  hoh: "Head of household_2",
  qss: "Qualifying surviving spouse_2",
} as const;

const textDollarsToCents = (v: FormFieldValues, field: string): number => Number(v.text[field] ?? "0") * 100;

const hashes: Record<string, string> = {
  ga_500x: "998bd535e026a5a92235ea20cdbf7c410fa2119e52fa7a04626a47eb3e4593f2",
  mi_1040: "98e6d52b88e412a5d51529bc3144bd137eb24554e30c918f63fdcf82cf9cd01c",
  oh_it1040: "4e6432e23df3bf181a8e9d7ee5d5bb7e2e96a6a21dd65fa39c625fb8a7e2f57c",
  co_0104x: "ef6860e32a1a0abd9dc9257ac1d3d68775d3e684aa36a44716d52a57c1b1008b",
  az_140x: "24309f0542a8a853e23371dcc5eaffe9609d9187bcf6f070a4df201051b04a64",
  mn_m1x: "c4471bb97e029a8165c26f0c20b4cf8079be3b33a93defc2eb174006d1a5729e",
};

export function residentAmendment({
  code,
  input,
  beforeState: b,
  before,
  afterState: s,
  after,
  stateReport,
  report,
}: StateAmendmentPlanArgs): OfficialAmendedFormEntry | undefined {
  const settlement = stateReport.settlement;
  if (!settlement) return;
  const paid = round(settlement.priorPaidCents),
    prior = round(settlement.priorOverpaymentCents);
  const payments = round(statePaymentsTotal(s)),
    adjusted = sumSafeCents([payments, paid, -prior]);
  const refund = round(settlement.additionalRefundCents),
    due = round(settlement.additionalOwedCents);
  const agi = after.federal.agiCents,
    tax = s.totalTaxCents;
  const values: FormFieldValues = { text: {}, checkboxes: {}, warnings: [] };
  function entry(
    templateKey: string,
    label: string,
    v: FormFieldValues,
    pageIndices: readonly number[],
    reconcileLineSums?: readonly LineSumCheck[],
  ): OfficialAmendedFormEntry {
    return {
      templateKey,
      label,
      values: v,
      pageIndices,
      expectedTemplateSha256:
        templateKey === "ga_500x" && input.taxYear === 2026
          ? "cd49bef86c557adcd1e6fb0893009f911e48d597156f0767af4f918dc2c92f9b"
          : templateKey === "oh_it1040" && input.taxYear >= 2026
            ? "65e0b6e0f633b266989beb618c14470284311e3f4ad6e386bf3c59e3dcdafd0e"
            : templateKey === "mi_1040" && input.taxYear === 2026
              ? "8c4da4856bb0c64028d681f7a2394f9dcbda450af1c883fc806355aaa9dab5a1"
              : hashes[templateKey],
      reconcileFields: reconcilePairs(v, Object.keys(v.text)),
      reconcileCheckboxes: Object.keys(v.checkboxes).filter((k) => v.checkboxes[k] === true),
      reconcileRadios: reconcileRadioPairs(v, Object.keys(v.radios ?? {})),
      ...(reconcileLineSums ? { reconcileLineSums } : {}),
    };
  }
  function put(rows: Record<string, number>, prefix = "") {
    for (const [key, cents] of Object.entries(rows)) values.text[prefix + key] = w(cents);
  }
  function triple(keys: [string, string, string], a: number, c: number) {
    put({ [keys[0]]: a, [keys[1]]: sumSafeCents([round(c), -round(a)]), [keys[2]]: c });
  }
  if (code === "GA") {
    const v = mapGa500Fields(input, s, after);
    delete v.text.L45;
    delete v.text.L46;
    delete v.text[ga500FieldsForYear(input.taxYear).sch1Path2College529];
    delete v.text.S1L14;
    Object.assign(v.text, {
      L27: w(paid),
      L28: w(s.refundableCreditsCents ?? 0),
      L29: w(sumSafeCents([payments, paid])),
      L30: w(prior),
      L31: w(adjusted),
      L32: w(due),
      L33: w(refund),
      L38: w(due),
      L39: w(refund),
      EXPLANATION_OF_CHANGES: report.explanation.slice(0, 240),
    });
    return entry("ga_500x", "GA Form 500X", v, [0, 1, 2, 3, 4]);
  }
  if (code === "OH") {
    const v = mapOhIt1040Fields(input, s, after);
    v.checkboxes.CHK_AMD = true;
    const ohTax = textDollarsToCents(v, "L13");
    const ohWithholding = textDollarsToCents(v, "L14");
    const ohEstimatedAndPrior = sumSafeCents([textDollarsToCents(v, "L15"), paid]);
    const ohBaseRefundable = textDollarsToCents(v, "L16");
    const ohRefundable = ohBaseRefundable > 0 ? ohBaseRefundable : round(s.refundableCreditsCents ?? 0);
    const ohTotalPayments = sumSafeCents([ohWithholding, ohEstimatedAndPrior, ohRefundable]);
    const ohNet = sumSafeCents([ohTotalPayments, -prior]);
    const ohDue = Math.max(0, sumSafeCents([ohTax, -ohNet]));
    const ohRefund = Math.max(0, sumSafeCents([ohNet, -ohTax]));
    Object.assign(v.text, {
      L15: w(ohEstimatedAndPrior),
      L16: w(ohRefundable),
      L17: w(ohTotalPayments),
      L18: w(prior),
      L19: w(Math.abs(ohNet)),
      L20: w(ohDue),
      L22: w(ohDue),
      L23: w(ohRefund),
      L26: w(ohRefund),
    });
    if (ohNet < 0) v.text.L19_NEG = "-";
    else delete v.text.L19_NEG;
    const filled = (schedule: string): boolean => Object.keys(v.text).some((field) => field.startsWith(schedule));
    v.warnings.push(`Complete and attach Ohio IT RE separately. The official ${input.taxYear} IT RE PDF has no fillable fields.`);
    return entry(
      "oh_it1040",
      "OH IT 1040 (Amended)",
      v,
      [0, 1, ...(filled("SchedA_") ? [2, 3] : []), ...(filled("SchedITBUS_") ? [4, 5] : []), ...(filled("SchedC_") ? [6, 7] : [])],
      RESIDENT_AMENDMENT_LINE_SUMS.OH,
    );
  }
  if (code === "MI") {
    const v = mapMi1040Fields(input, s, after);
    const F = mi1040FieldsForYear(input.taxYear);
    const rename = (field: string) => mi1040FieldForYear(field, input.taxYear);
    const priorPaymentField = rename("Line 33c");
    v.checkboxes["Amended Return Checkbox"] = true;
    v.checkboxes[rename("Line 33a Checkbox")] = prior > 0;
    v.checkboxes[rename("Line 33b Checkbox")] = paid > 0;
    const miTax = textDollarsToCents(v, F.totalTaxLiability);
    const miEitc = textDollarsToCents(v, F.michiganEitc);
    const miPtet = textDollarsToCents(v, F.ptetCredit);
    const miWithholding = textDollarsToCents(v, F.withholding);
    const miEstimated = textDollarsToCents(v, F.estimatedPayments);
    const miLine33c = sumSafeCents([paid, -prior]);
    const miLine34 = sumSafeCents([miEitc, miPtet, miWithholding, miEstimated, miLine33c]);
    const miDue = Math.max(0, sumSafeCents([miTax, -miLine34]));
    const miRefund = Math.max(0, sumSafeCents([miLine34, -miTax]));
    Object.assign(v.text, {
      [priorPaymentField]: w(miLine33c),
      [F.totalPayments]: w(miLine34),
      [F.amountOwed]: w(miDue),
      [F.overpayment]: w(miRefund),
      [F.refund]: w(miRefund),
    });
    if (input.taxYear === 2026) v.text[mi1040TotalDueFieldForYear(input.taxYear)] = w(miDue);
    v.warnings.push("Complete and attach Michigan Schedule AMD (Form 5530) separately.");
    const lineSums = RESIDENT_AMENDMENT_LINE_SUMS.MI.map((check) => ({
      ...check,
      left: check.left.map((term) => ({ ...term, field: rename(term.field) })),
      right: check.right.map((term) => ({ ...term, field: rename(term.field) })),
    }));
    return entry("mi_1040", "MI-1040 (Amended)", v, [0, 1, 2], lineSums);
  }
  if (code === "MN") {
    const mnOrigStatus =
      before.filingStatus === "mfj" && input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true
        ? "qss"
        : before.filingStatus;
    const mnAmendedStatus = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse === true ? "qss" : input.filingStatus;
    values.checkboxes[MN_M1X_ORIG_STATUS[mnOrigStatus]] = true;
    values.checkboxes[MN_M1X_AMENDED_STATUS[mnAmendedStatus]] = true;
    triple(["1", "undefined_2", "undefined_3"], before.federal.agiCents, agi);
    triple(["5 Minnesota taxable income Subtract line 4 from line 3    5", "2_4", "2_5"], b.taxableIncomeCents, s.taxableIncomeCents);
    triple(["14 Subtract line 13 from line 12 if zero or less enter 0   14", "undefined_10", "undefined_11"], b.totalTaxCents, tax);
    triple(["15", "undefined_12", "undefined_13"], b.withholdingCents, s.withholdingCents);
    triple(
      ["16 Minnesota estimated tax payments made for 2025    16", "1_10", "undefined_14"],
      b.estimatedPaymentsCents,
      s.estimatedPaymentsCents,
    );
    const mnLine18CreditFields: [string, string, string] = ["19", "3_2", "2_11"];
    triple(mnLine18CreditFields, b.refundableCreditsCents ?? 0, s.refundableCreditsCents ?? 0);
    const mnTotalPayments = sumSafeCents([
      round(s.withholdingCents),
      round(s.estimatedPaymentsCents),
      round(s.refundableCreditsCents ?? 0),
      paid,
    ]);
    const mnAdjusted = sumSafeCents([mnTotalPayments, -prior]);
    const mnTax = round(tax);
    const mnRefund = Math.max(0, sumSafeCents([mnAdjusted, -mnTax]));
    const mnDue = Math.max(0, sumSafeCents([mnTax, -mnAdjusted]));
    put({ 23: paid, 24: mnTotalPayments, 25: prior, 26: mnAdjusted, 27: mnRefund, 29: mnDue, 31: mnDue, 33: mnDue });
    values.text.explain = report.explanation.slice(0, 220);
    values.checkboxes["Other explain on back page"] = true;
    values.warnings.push("Verify M1X credit details manually. The official form reverses the field names for lines 18 and 19.");
    return entry("mn_m1x", "MN M1X", values, [0, 1], RESIDENT_AMENDMENT_LINE_SUMS.MN);
  }
  if (code === "AZ") {
    put({
      17: agi,
      19: agi,
      36: s.taxableIncomeCents,
      42: tax,
      "43a": s.withholdingCents,
      "43b": s.estimatedPaymentsCents,
      "43e": sumSafeCents([s.withholdingCents, s.estimatedPaymentsCents]),
      46: paid,
      47: sumSafeCents([payments, paid]),
      48: prior,
      49: adjusted,
      50: refund,
      52: refund,
      53: due,
    });
    values.radios = {
      rdoResidency: "Resident",
      rdoFS: { single: "7", mfj: "Married filing joint return", mfs: "6", hoh: "Head of household" }[input.filingStatus],
    };
    values.text["55aa"] = "Federal adjusted gross income";
    triple(["55ab", "55ac", "55ad"], before.federal.agiCents, agi);
    values.text["57"] = report.explanation.slice(0, 220);
    values.warnings.push(
      "Arizona 140X supplemental schedules contain overlapping fields. Complete applicable schedules separately and verify deductions and credits.",
    );
    return entry("az_140x", "AZ Form 140X", values, [0, 1, 2, 3]);
  }
  if (code === "CO") {
    const line = (n: string): number => stateLineCents(s, n) ?? 0;
    const taborRaw = line("32b");
    const refundableFromLines = sumSafeCents([line("31"), line("CN 4"), line("32"), taborRaw, line("DR 0347")]);
    const excess = s.refundableCreditsCents ?? 0;
    const refundable = refundableFromLines > 0 ? refundableFromLines : excess;
    const coTabor = round(taborRaw);
    const coRefundable31 = round(Math.max(0, sumSafeCents([refundable, -taborRaw])));
    const coWithholding = round(sumSafeCents([s.withholdingCents, s.localWithholdingCents ?? 0]));
    const coEstimated = round(s.estimatedPaymentsCents);
    const coPayments33 = sumSafeCents([coWithholding, coEstimated, coRefundable31]);
    const coTotal39 = sumSafeCents([coPayments33, coTabor]);
    const coTax = round(Math.max(0, sumSafeCents([tax, refundable, -excess])));
    const over = Math.max(0, sumSafeCents([coTotal39, -coTax]));
    const owed = Math.max(0, sumSafeCents([coTax, -coTotal39]));
    const coPriorOver = Math.max(0, sumSafeCents([prior, -paid]));
    const coPriorOwed = Math.max(0, sumSafeCents([paid, -prior]));
    const line44 = Math.max(0, sumSafeCents([coPriorOver, -over]));
    const line45 = Math.max(0, sumSafeCents([owed, -coPriorOwed]));
    const line46 = sumSafeCents([line44, line45]);
    const line51 = Math.max(0, sumSafeCents([over, -coPriorOver]));
    const line52 = Math.max(0, sumSafeCents([coPriorOwed, -owed]));
    const line53 = sumSafeCents([line51, line52]);
    put(
      {
        1: after.federal.taxableIncomeCents,
        12: s.taxableIncomeCents,
        23: coTax,
        24: coWithholding,
        26: coEstimated,
        31: coRefundable31,
        33: coPayments33,
        34: agi,
        38: coTabor,
        39: coTotal39,
        40: over,
        42: coPriorOver,
        43: owed,
        57: coPriorOwed,
        46: line44,
        47: line45,
        48: line46,
        59: line46,
        51: line51,
        52: line52,
        53: line53,
        55: line53,
      },
      "Form Question ",
    );
    values.radios = { RadioButton5: "RadioButton5" };
    values.warnings.push(
      "Attach a Colorado explanation of changes. Verify DR 0104X lines 41–50 against the printed labels because the official field numbers differ.",
    );
    return entry("co_0104x", "CO DR 0104X", values, [4, 5, 6, 7, 8, 9, 10, 11, 12], RESIDENT_AMENDMENT_LINE_SUMS.CO);
  }
  return;
}

const { sch1Path2College529: _gaSch1L9, sch1NetAdjustments: _gaSch1L14, ...GA_500_MAIN_FIELDS } = GA_500_FIELDS;

export const GA_500X_FIELDS = {
  ...GA_500_MAIN_FIELDS,
  totalPrepayments: "L29",
  balanceDue: "L32",
  overpayment: "L33",
  priorPaid: "L27",
  refundableCredits: "L28",
  priorOverpayment: "L30",
  net: "L31",
  owed: "L38",
  refund: "L39",
  explanation: "EXPLANATION_OF_CHANGES",
};
export const CO_0104X_FIELDS = [
  "RadioButton5",
  ...[1, 12, 23, 24, 26, 31, 33, 34, 38, 39, 40, 42, 43, 57, 46, 47, 48, 59, 51, 52, 53, 55].map((n) => `Form Question ${n}`),
];
export const AZ_140X_FIELDS = [
  "17",
  "19",
  "36",
  "42",
  "43a",
  "43b",
  "43e",
  "46",
  "47",
  "48",
  "49",
  "50",
  "52",
  "53",
  "55aa",
  "55ab",
  "55ac",
  "55ad",
  "57",
  "rdoResidency",
  "rdoFS",
];
export const MN_M1X_FIELDS = [
  ...Object.values(MN_M1X_ORIG_STATUS),
  ...Object.values(MN_M1X_AMENDED_STATUS),
  "1",
  "undefined_2",
  "undefined_3",
  "5 Minnesota taxable income Subtract line 4 from line 3    5",
  "2_4",
  "2_5",
  "14 Subtract line 13 from line 12 if zero or less enter 0   14",
  "undefined_10",
  "undefined_11",
  "15",
  "undefined_12",
  "undefined_13",
  "16 Minnesota estimated tax payments made for 2025    16",
  "1_10",
  "undefined_14",
  "19",
  "3_2",
  "2_11",
  "23",
  "24",
  "25",
  "26",
  "27",
  "29",
  "31",
  "33",
  "explain",
  "Other explain on back page",
];

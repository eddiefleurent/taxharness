import { MA_FORM1_AMENDED_FIELDS, VA_760_AMENDED_FIELDS, mapMaForm1AmendedFields, mapVa760AmendedFields } from "../../../src/export/amendments/state-amendment-ma-va-maps.js";
import { GA_500X_FIELDS } from "../../../src/export/amendments/state-amendment-resident-maps.js";
import { IN_IT40_AMENDED_FIELDS, OR_40_AMENDED_FIELDS } from "../../../src/export/amendments/state-amendment-wi-in-ia-ks-ky-or-maps.js";
import { IN_IT40_FIELDS } from "../../../src/export/states/co-az-md-in-field-maps.js";
import { MI_1040_FIELDS, OH_IT1040_FIELDS } from "../../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { OR_40_FIELDS } from "../../../src/export/states/la-ky-or-field-maps.js";
import { MA_FORM1_FIELDS, VA_760_FIELDS } from "../../../src/export/states/state-field-maps.js";
import { mustGet } from "./shared.js";
import { STATE_AMENDMENT_CONTRACTS_PART_B } from "./state-amendment-contracts-b.js";
import { STATE_AMENDMENT_CONTRACTS_PART_C } from "./state-amendment-contracts-c.js";
import { type StateAmendmentContract, assertAmendmentNet, assertLineEquation, assertStatusCheckbox, assertStatusRadio, plannedEntriesFor, readDollarInt, readOptionalDollarInt } from "./state-amendment-helpers.js";

const STATE_AMENDMENT_CONTRACTS_PART_A: readonly StateAmendmentContract[] = [
  {
    stateCode: "MA",
    label: "MA Form 1 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["ma_form1"],
    expectedPageCount: 5,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: (ctx) => [
      {
        templateKey: "ma_form1",
        label: `${ctx.label} (MA Form 1)`,
        expected: mapMaForm1AmendedFields(
          ctx.corrected,
          ctx.after.state,
          ctx.after,
          {
            isAmended: true,
            priorPaidCents: ctx.settlement.priorPaidCents,
            priorOverpaymentCents: ctx.settlement.priorOverpaymentCents,
            explanation: ctx.packet.report.explanation,
          },
          ctx.packet.report,
        ),
      },
    ],
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ma_form1, "ma_form1 readback");
      assertStatusCheckbox(rb, MA_FORM1_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, MA_FORM1_AMENDED_FIELDS.federalAmendmentCheckbox, true, ctx.label);
      assertStatusRadio(rb, "line 1 filing status", "Single", ctx.label);
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ma_form1, "ma_form1 readback");
      const F = MA_FORM1_FIELDS;
      const refund = readDollarInt(rb, F.refund, ctx.label);
      const due = readDollarInt(rb, F.taxDue, ctx.label);
      assertAmendmentNet(ctx.label, refund - due, ctx.netDollars);
      assertLineEquation(`${ctx.label} total tax`, readDollarInt(rb, F.taxAfterCredits, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ma_form1, "ma_form1 readback");
      const F = MA_FORM1_FIELDS;
      const A = MA_FORM1_AMENDED_FIELDS;
      const line32 = readDollarInt(rb, F.taxAfterCredits, ctx.label);
      const line36 = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const line37 = readDollarInt(rb, F.totalTaxLine37, ctx.label);
      const line38 = readDollarInt(rb, F.withholding, ctx.label);
      const line40 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const line42 = readDollarInt(rb, A.priorPaid, ctx.label);
      const line48 = readOptionalDollarInt(rb, F.totalRefundableCredits);
      const line51 = readDollarInt(rb, F.totalPayments, ctx.label);
      const line52 = readDollarInt(rb, F.overpayment, ctx.label);
      const line54 = readDollarInt(rb, F.refund, ctx.label);
      const line55 = readDollarInt(rb, F.taxDue, ctx.label);
      assertLineEquation(`${ctx.label} line37 = line32 + line36`, line37, line32 + line36);
      assertLineEquation(`${ctx.label} line51 = line38 + line40 + line42 + line48`, line51, line38 + line40 + line42 + line48);
      assertLineEquation(`${ctx.label} line52 - line55 = line51 - line37`, line52 - line55, line51 - line37);
      assertLineEquation(`${ctx.label} line54 = line52`, line54, line52);
      return 4;
    },
  },
  {
    stateCode: "VA",
    label: "VA Form 760 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["va_760"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: (ctx) => [
      {
        templateKey: "va_760",
        label: `${ctx.label} (VA Form 760)`,
        expected: mapVa760AmendedFields(ctx.corrected, ctx.after.state, ctx.after, ctx.packet.report),
      },
    ],
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.va_760, "va_760 readback");
      assertStatusCheckbox(rb, VA_760_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, "Federal Head of household", false, ctx.label);
      if ((rb.text[VA_760_AMENDED_FIELDS.reasonCode] ?? "").trim() !== "03") {
        throw new Error(`${ctx.label} VA Reason Code expected "03", got "${rb.text[VA_760_AMENDED_FIELDS.reasonCode]}"`);
      }
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.va_760, "va_760 readback");
      const F = VA_760_FIELDS;
      const refund = readDollarInt(rb, F.refund, ctx.label);
      const owed = readDollarInt(rb, F.amountOwed, ctx.label);
      assertAmendmentNet(ctx.label, refund - owed, ctx.asIfOriginalNetDollars);
      if ((ctx.after.state.refundableCreditsCents ?? 0) === 0) {
        assertLineEquation(`${ctx.label} net tax`, readDollarInt(rb, F.netTax, ctx.label), ctx.correctedTaxDollars);
      }
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.va_760, "va_760 readback");
      const F = VA_760_FIELDS;
      const line18 = readDollarInt(rb, F.netTax, ctx.label);
      const line19a = readDollarInt(rb, F.withholding, ctx.label);
      const line20 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const line23 = readOptionalDollarInt(rb, F.creditLowIncome);
      const line26 = readDollarInt(rb, F.totalPayments, ctx.label);
      const line27 = readDollarInt(rb, F.taxOwed, ctx.label);
      const line28 = readDollarInt(rb, F.overpayment, ctx.label);
      const line35 = readDollarInt(rb, F.amountOwed, ctx.label);
      const line36 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} line26 = line19a + line20 + line23`, line26, line19a + line20 + line23);
      assertLineEquation(`${ctx.label} line28 - line27 = line26 - line18`, line28 - line27, line26 - line18);
      assertLineEquation(`${ctx.label} line36 = line28`, line36, line28);
      assertLineEquation(`${ctx.label} line35 = line27`, line35, line27);
      return 4;
    },
  },
  {
    stateCode: "GA",
    label: "GA Form 500X (Amended)",
    expectedTemplates: ["ga_500x"],
    expectedPageCount: 6,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ga_500x, "ga_500x readback");
      if (!rb.text[GA_500X_FIELDS.explanation]?.trim()) throw new Error(`${ctx.label} GA amendment explanation missing`);
      if ((rb.text[GA_500X_FIELDS.filingStatus] ?? "").trim() !== "A") {
        throw new Error(`${ctx.label} GA filing status expected "A", got "${rb.text[GA_500X_FIELDS.filingStatus]}"`);
      }
      if ((rb.text[GA_500X_FIELDS.residencyStatus] ?? "").trim() !== "1") {
        throw new Error(`${ctx.label} GA residency status expected "1", got "${rb.text[GA_500X_FIELDS.residencyStatus]}"`);
      }
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ga_500x, "ga_500x readback");
      const F = GA_500X_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.owed, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} L23 tax`, readDollarInt(rb, F.balanceAfterCredits, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ga_500x, "ga_500x readback");
      const F = GA_500X_FIELDS;
      const l23 = readDollarInt(rb, F.balanceAfterCredits, ctx.label);
      const l24 = readDollarInt(rb, F.withholding, ctx.label);
      const l26 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l27 = readDollarInt(rb, F.priorPaid, ctx.label);
      const l28 = readDollarInt(rb, F.refundableCredits, ctx.label);
      const l29 = readDollarInt(rb, F.totalPrepayments, ctx.label);
      const l30 = readDollarInt(rb, F.priorOverpayment, ctx.label);
      const l31 = readDollarInt(rb, F.net, ctx.label);
      const l32 = readDollarInt(rb, F.balanceDue, ctx.label);
      const l33 = readDollarInt(rb, F.overpayment, ctx.label);
      const l38 = readDollarInt(rb, F.owed, ctx.label);
      const l39 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} L29 = L24 + L26 + L27 + L28`, l29, l24 + l26 + l27 + l28);
      assertLineEquation(`${ctx.label} L31 = L29 - L30`, l31, l29 - l30);
      assertLineEquation(`${ctx.label} L33 - L32 = L31 - L23`, l33 - l32, l31 - l23);
      assertLineEquation(`${ctx.label} L39 = L33`, l39, l33);
      assertLineEquation(`${ctx.label} L38 = L32`, l38, l32);
      return 5;
    },
  },
  {
    stateCode: "OR",
    label: "OR Form OR-40 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["or_40"],
    expectedPageCount: 9,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.or_40, "or_40 readback");
      assertStatusCheckbox(rb, OR_40_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusRadio(rb, "or-40_p1_33", "Choice1", ctx.label);
      if (!(rb.text[OR_40_AMENDED_FIELDS.amendedStatement] ?? "").trim()) {
        throw new Error(`${ctx.label} OR amended statement is blank`);
      }
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.or_40, "or_40 readback");
      const F = OR_40_FIELDS;
      const refund = readDollarInt(rb, F.netRefund53, ctx.label);
      const owed = readDollarInt(rb, F.amountOwed46, ctx.label);
      assertAmendmentNet(ctx.label, refund - owed, ctx.asIfOriginalNetDollars);
      if ((ctx.after.state.refundableCreditsCents ?? 0) === 0) {
        assertLineEquation(`${ctx.label} net tax`, readDollarInt(rb, F.taxAfterCredits31, ctx.label), ctx.correctedTaxDollars);
      }
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.or_40, "or_40 readback");
      const F = OR_40_FIELDS;
      const totalTax = readDollarInt(rb, F.taxAfterCredits31, ctx.label);
      const withholding = readDollarInt(rb, F.withholding33, ctx.label);
      const estimated = readDollarInt(rb, F.estimated35, ctx.label);
      const eitc = readOptionalDollarInt(rb, F.eitc37);
      const kidsCredit = readOptionalDollarInt(rb, F.kidsCredit38);
      const totalPayments = readDollarInt(rb, F.totalPayments40, ctx.label);
      const overpayment = readDollarInt(rb, F.overpayment41, ctx.label);
      const taxToPay = readDollarInt(rb, F.netTax42, ctx.label);
      const refund = readDollarInt(rb, F.netRefund53, ctx.label);
      const amountOwed = readDollarInt(rb, F.amountOwed46, ctx.label);
      assertLineEquation(`${ctx.label} totalPayments = withholding + estimated + credits`, totalPayments, withholding + estimated + eitc + kidsCredit);
      assertLineEquation(`${ctx.label} overpayment - taxToPay = totalPayments - totalTax`, overpayment - taxToPay, totalPayments - totalTax);
      assertLineEquation(`${ctx.label} refund = overpayment`, refund, overpayment);
      assertLineEquation(`${ctx.label} amountOwed = taxToPay`, amountOwed, taxToPay);
      return 4;
    },
  },
  {
    stateCode: "IN",
    label: "IN Form IT-40 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["in_it40"],
    expectedPageCount: 3,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.in_it40, "in_it40 readback");
      assertStatusCheckbox(rb, IN_IT40_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, "Married Filing Separately", false, ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.in_it40, "in_it40 readback");
      const F = IN_IT40_FIELDS;
      const refund = readDollarInt(rb, F.refund, ctx.label);
      const owed = readDollarInt(rb, F.amountOwed, ctx.label);
      assertAmendmentNet(ctx.label, refund - owed, ctx.netDollars + ctx.priorOverpaymentDollars);
      assertLineEquation(`${ctx.label} Line 15 tax`, readDollarInt(rb, F.taxesCarried, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.in_it40, "in_it40 readback");
      const F = IN_IT40_FIELDS;
      const line8 = readDollarInt(rb, F.stateTax, ctx.label);
      const line9 = readDollarInt(rb, F.countyTax, ctx.label);
      const line11 = readDollarInt(rb, F.totalTaxes, ctx.label);
      const line12 = readDollarInt(rb, F.credits, ctx.label);
      const line13 = readOptionalDollarInt(rb, F.offsetCredits);
      const line14 = readDollarInt(rb, F.totalCredits, ctx.label);
      const line15 = readDollarInt(rb, F.taxesCarried, ctx.label);
      const line16 = readDollarInt(rb, F.excessCredits, ctx.label);
      const line21 = readDollarInt(rb, F.refund, ctx.label);
      const line23 = readDollarInt(rb, F.amountDueBeforePenalties, ctx.label);
      const line26 = readDollarInt(rb, F.amountOwed, ctx.label);
      assertLineEquation(`${ctx.label} Line 11 = Line 8 + Line 9`, line11, line8 + line9);
      assertLineEquation(`${ctx.label} Line 15 = Line 11`, line15, line11);
      assertLineEquation(`${ctx.label} Line 14 = Line 12 + Line 13`, line14, line12 + line13);
      assertLineEquation(`${ctx.label} Line 21 - Line 26 = Line 14 - Line 15`, line21 - line26, line14 - line15);
      assertLineEquation(`${ctx.label} Line 16 = Line 21`, line16, line21);
      assertLineEquation(`${ctx.label} Line 23 = Line 26`, line23, line26);
      return 6;
    },
  },
  {
    stateCode: "OH",
    label: "OH Form IT 1040 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["oh_it1040"],
    expectedPageCount: 3,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.oh_it1040, "oh_it1040 readback");
      assertStatusCheckbox(rb, "CHK_AMD", true, ctx.label);
      assertStatusCheckbox(rb, "CHK_FILING_STATUS", "1", ctx.label);
      assertStatusCheckbox(rb, "CHK_PRIM_RES", "1", ctx.label);
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.oh_it1040, "oh_it1040 readback");
      const F = OH_IT1040_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountDue, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} L13 tax`, readDollarInt(rb, F.totalTax, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.oh_it1040, "oh_it1040 readback");
      const F = OH_IT1040_FIELDS;
      const l13 = readDollarInt(rb, F.totalTax, ctx.label);
      const l14 = readDollarInt(rb, F.withholding, ctx.label);
      const l15 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l16 = readOptionalDollarInt(rb, "L16");
      const l17 = readDollarInt(rb, "L17", ctx.label);
      const l18 = readDollarInt(rb, "L18", ctx.label);
      const l19Abs = readDollarInt(rb, "L19", ctx.label);
      const l19 = (rb.text.L19_NEG ?? "").trim() === "-" ? -l19Abs : l19Abs;
      const l20 = readDollarInt(rb, F.taxDue, ctx.label);
      const l22 = readDollarInt(rb, F.amountDue, ctx.label);
      const l23 = readDollarInt(rb, F.overpayment, ctx.label);
      const l26 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} L17 = L14 + L15 + L16`, l17, l14 + l15 + l16);
      assertLineEquation(`${ctx.label} L19 = L17 - L18`, l19, l17 - l18);
      assertLineEquation(`${ctx.label} L23 - L20 = L19 - L13`, l23 - l20, l19 - l13);
      assertLineEquation(`${ctx.label} L26 = L23`, l26, l23);
      assertLineEquation(`${ctx.label} L22 = L20`, l22, l20);
      return 5;
    },
  },
  {
    stateCode: "MI",
    label: "MI Form MI-1040 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["mi_1040"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mi_1040, "mi_1040 readback");
      assertStatusCheckbox(rb, "Amended Return Checkbox", true, ctx.label);
      assertStatusCheckbox(rb, MI_1040_FIELDS.singleCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, MI_1040_FIELDS.residentCheckbox, true, ctx.label);
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mi_1040, "mi_1040 readback");
      const F = MI_1040_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountOwed, ctx.label), ctx.netDollars);
      if ((ctx.after.state.refundableCreditsCents ?? 0) === 0) {
        assertLineEquation(`${ctx.label} Line 25 tax`, readDollarInt(rb, F.totalTaxLiability, ctx.label), ctx.correctedTaxDollars);
      }
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mi_1040, "mi_1040 readback");
      const F = MI_1040_FIELDS;
      const line25 = readDollarInt(rb, F.totalTaxLiability, ctx.label);
      const line28b = readOptionalDollarInt(rb, F.michiganEitc);
      const line30 = readOptionalDollarInt(rb, F.ptetCredit);
      const line31 = readDollarInt(rb, F.withholding, ctx.label);
      const line32 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const line33c = readDollarInt(rb, "Line 33c", ctx.label);
      const line34 = readDollarInt(rb, F.totalPayments, ctx.label);
      const line36 = readDollarInt(rb, F.amountOwed, ctx.label);
      const line37 = readDollarInt(rb, F.overpayment, ctx.label);
      const line39 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(
        `${ctx.label} Line 34 = Line 28b + Line 30 + Line 31 + Line 32 + Line 33c`,
        line34,
        line28b + line30 + line31 + line32 + line33c,
      );
      assertLineEquation(`${ctx.label} Line 37 - Line 36 = Line 34 - Line 25`, line37 - line36, line34 - line25);
      assertLineEquation(`${ctx.label} Line 39 = Line 37`, line39, line37);
      return 3;
    },
  },
  {
    stateCode: "CO",
    label: "CO Form DR 0104X (Amended)",
    expectedTemplates: ["co_0104x"],
    expectedPageCount: 10,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.co_0104x, "co_0104x readback");
      assertStatusRadio(rb, "RadioButton5", "RadioButton5", ctx.label);
      return 1;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.co_0104x, "co_0104x readback");
      const refund = readDollarInt(rb, "Form Question 55", ctx.label);
      const owed = readDollarInt(rb, "Form Question 59", ctx.label);
      assertAmendmentNet(ctx.label, refund - owed, ctx.netDollars);
      const excessDollars = Math.round((ctx.after.state.refundableCreditsCents ?? 0) / 100);
      const creditsDollars = readOptionalDollarInt(rb, "Form Question 31") + readOptionalDollarInt(rb, "Form Question 38");
      assertLineEquation(
        `${ctx.label} FQ23 - FQ31 - FQ38 = tax after refundable credits - excess`,
        readDollarInt(rb, "Form Question 23", ctx.label) - creditsDollars,
        ctx.correctedTaxDollars - excessDollars,
      );
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.co_0104x, "co_0104x readback");
      const fq23 = readDollarInt(rb, "Form Question 23", ctx.label);
      const fq33 = readDollarInt(rb, "Form Question 33", ctx.label);
      const fq39 = readDollarInt(rb, "Form Question 39", ctx.label);
      const fq40 = readDollarInt(rb, "Form Question 40", ctx.label);
      const fq42 = readDollarInt(rb, "Form Question 42", ctx.label);
      const fq43 = readDollarInt(rb, "Form Question 43", ctx.label);
      const fq48 = readDollarInt(rb, "Form Question 48", ctx.label);
      const fq53 = readDollarInt(rb, "Form Question 53", ctx.label);
      const fq55 = readDollarInt(rb, "Form Question 55", ctx.label);
      const fq57 = readDollarInt(rb, "Form Question 57", ctx.label);
      const fq59 = readDollarInt(rb, "Form Question 59", ctx.label);
      const fq38 = readOptionalDollarInt(rb, "Form Question 38");
      const fq46 = readOptionalDollarInt(rb, "Form Question 46");
      const fq47 = readOptionalDollarInt(rb, "Form Question 47");
      const fq51 = readOptionalDollarInt(rb, "Form Question 51");
      const fq52 = readOptionalDollarInt(rb, "Form Question 52");
      assertLineEquation(`${ctx.label} FQ39 = FQ33 + FQ38`, fq39, fq33 + fq38);
      assertLineEquation(`${ctx.label} Line 46 (FQ48) = FQ46 + FQ47`, fq48, fq46 + fq47);
      assertLineEquation(`${ctx.label} Line 53 (FQ53) = FQ51 + FQ52`, fq53, fq51 + fq52);
      assertLineEquation(`${ctx.label} Lines 50 and 55 are not both positive`, Math.min(fq55, fq59), 0);
      assertLineEquation(`${ctx.label} FQ40 - FQ43 = FQ39 - FQ23`, fq40 - fq43, fq39 - fq23);
      assertLineEquation(`${ctx.label} FQ53 - FQ48 = (FQ39 + FQ57 - FQ42) - FQ23`, fq53 - fq48, fq39 + fq57 - fq42 - fq23);
      assertLineEquation(`${ctx.label} FQ55 = FQ53`, fq55, fq53);
      assertLineEquation(`${ctx.label} FQ59 = FQ48`, fq59, fq48);
      return 8;
    },
  },

];

export const STATE_AMENDMENT_CONTRACTS: readonly StateAmendmentContract[] = [
  ...STATE_AMENDMENT_CONTRACTS_PART_A,
  ...STATE_AMENDMENT_CONTRACTS_PART_B,
  ...STATE_AMENDMENT_CONTRACTS_PART_C,
];

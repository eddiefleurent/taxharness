import { AR_AR1000F_AMENDED_FIELDS, HI_N11_AMENDED_FIELDS, ID_40_AMENDED_FIELDS, NE_1040N_AMENDED_FIELDS, UT_TC40_AMENDED_FIELDS } from "../../../src/export/amendments/state-amendment-la-al-ar-ut-id-hi-ne-maps.js";
import { DC_D40_AMENDED_FIELDS, DE_PIT_RES_AMENDED_FIELDS, MT_FORM2_AMENDED_FIELDS, ND_ND1_AMENDED_FIELDS, RI_RI1040_AMENDED_FIELDS, VT_IN111_AMENDED_FIELDS } from "../../../src/export/amendments/state-amendment-mt-de-dc-vt-ri-nd-maps.js";
import { HI_N11_FIELDS } from "../../../src/export/states/al-hi-field-maps.js";
import { DE_PIT_RES_FIELDS, VT_IN111_FIELDS } from "../../../src/export/states/de-vt-field-maps.js";
import { DC_D40_FIELDS, ID_40_FIELDS, MT_FORM2_FIELDS } from "../../../src/export/states/id-dc-mt-field-maps.js";
import { ND_ND1_FIELDS, RI_RI1040_FIELDS } from "../../../src/export/states/nd-ri-field-maps.js";
import { NE_1040N_FIELDS } from "../../../src/export/states/ne-ky-in-field-maps.js";
import { AR_AR1000F_FIELDS } from "../../../src/export/states/ut-ar-field-maps.js";
import { UT_TC40_FIELDS } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import { mustGet } from "./shared.js";
import { type StateAmendmentContract, assertAmendmentNet, assertLineEquation, assertStatusCheckbox, assertStatusRadio, plannedEntriesFor, readDollarInt } from "./state-amendment-helpers.js";

export const STATE_AMENDMENT_CONTRACTS_PART_C: readonly StateAmendmentContract[] = [
  {
    stateCode: "AR",
    label: "AR Form AR1000F (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["ar_ar1000f"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ar_ar1000f, "ar_ar1000f readback");
      assertStatusCheckbox(rb, AR_AR1000F_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusRadio(rb, "F_NR-1-33", "1", ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ar_ar1000f, "ar_ar1000f readback");
      const F = AR_AR1000F_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund50, ctx.label) - readDollarInt(rb, F.totalDue52c, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} net tax`, readDollarInt(rb, F.netTax38, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ar_ar1000f, "ar_ar1000f readback");
      const F = AR_AR1000F_FIELDS;
      const A = AR_AR1000F_AMENDED_FIELDS;
      const tax = readDollarInt(rb, F.netTax38, ctx.label);
      const wh = readDollarInt(rb, F.withholding39a, ctx.label);
      const est = readDollarInt(rb, F.estimated40, ctx.label);
      const paid = readDollarInt(rb, A.priorPaid, ctx.label);
      const tot44 = readDollarInt(rb, F.totalPayments44, ctx.label);
      const prior = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const adj46 = readDollarInt(rb, F.adjustedPayments46, ctx.label);
      const over47 = readDollarInt(rb, F.overpayment47, ctx.label);
      const ref50 = readDollarInt(rb, F.refund50, ctx.label);
      const due51 = readDollarInt(rb, F.amountDue51, ctx.label);
      const due52c = readDollarInt(rb, F.totalDue52c, ctx.label);
      assertLineEquation(`${ctx.label} L44 = L39a + L40 + PAID`, tot44, wh + est + paid);
      assertLineEquation(`${ctx.label} L46 = L44 - PRIOR`, adj46, tot44 - prior);
      assertLineEquation(`${ctx.label} L47 - L51 = L46 - L38`, over47 - due51, adj46 - tax);
      assertLineEquation(`${ctx.label} L50 = L47`, ref50, over47);
      assertLineEquation(`${ctx.label} L52c = L51`, due52c, due51);
      return 5;
    },
  },
  {
    stateCode: "UT",
    label: "UT Form TC-40 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["ut_tc40"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase", "state_only"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ut_tc40, "ut_tc40 readback");
      const expectedCode = ctx.profile === "state_only" ? "2" : "1";
      const actualCode = (rb.text[UT_TC40_AMENDED_FIELDS.amendedCode] ?? "").trim();
      if (actualCode !== expectedCode) {
        throw new Error(`${ctx.label} UT amended code expected "${expectedCode}", got "${actualCode}"`);
      }
      return 1;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ut_tc40, "ut_tc40 readback");
      const F = UT_TC40_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.totalDue, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} tax after nonref`, readDollarInt(rb, F.afterApportionment, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ut_tc40, "ut_tc40 readback");
      const F = UT_TC40_FIELDS;
      const A = UT_TC40_AMENDED_FIELDS;
      const l27 = readDollarInt(rb, F.afterApportionment, ctx.label);
      const l29 = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const l32 = readDollarInt(rb, F.totalTaxUseTax, ctx.label);
      const l33 = readDollarInt(rb, F.withholding, ctx.label);
      const l34 = readDollarInt(rb, F.prepaid, ctx.label);
      const l35 = readDollarInt(rb, A.priorPaid, ctx.label);
      const l38 = readDollarInt(rb, F.totalWithholdingRefundable, ctx.label);
      const l39 = readDollarInt(rb, F.taxDue, ctx.label);
      const l41 = readDollarInt(rb, F.totalDue, ctx.label);
      const l42 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} L32 = L27 + L29`, l32, l27 + l29);
      assertLineEquation(`${ctx.label} L38 = L33 + L34 + L35`, l38, l33 + l34 + l35);
      assertLineEquation(`${ctx.label} L42 - L39 = L38 - L32`, l42 - l39, l38 - l32);
      assertLineEquation(`${ctx.label} L41 = L39`, l41, l39);
      return 4;
    },
  },
  {
    stateCode: "ID",
    label: "ID Form 40 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["id_40"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase", "state_only"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.id_40, "id_40 readback");
      assertStatusCheckbox(rb, ID_40_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, ID_40_FIELDS.singleCheckbox, true, ctx.label);
      const expectedReason = ctx.profile === "state_only" ? "4" : "3";
      const actualReason = (rb.text[ID_40_AMENDED_FIELDS.reasonCodeDigit] ?? "").trim();
      if (actualReason !== expectedReason) {
        throw new Error(`${ctx.label} ID reason code expected "${expectedReason}", got "${actualReason}"`);
      }
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.id_40, "id_40 readback");
      assertAmendmentNet(ctx.label, -readDollarInt(rb, ID_40_AMENDED_FIELDS.amendedNet, ctx.label), ctx.netDollars);
      assertLineEquation(
        `${ctx.label} net tax after grocery credit`,
        readDollarInt(rb, ID_40_FIELDS.totalTax, ctx.label) - readDollarInt(rb, ID_40_FIELDS.foodTaxCredit, ctx.label),
        ctx.correctedTaxDollars,
      );
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.id_40, "id_40 readback");
      const F = ID_40_FIELDS;
      const A = ID_40_AMENDED_FIELDS;
      const l41 = readDollarInt(rb, F.totalPlusDonations, ctx.label);
      const l43 = readDollarInt(rb, F.foodTaxCredit, ctx.label);
      const l46 = readDollarInt(rb, F.withholding, ctx.label);
      const l47 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l50 = readDollarInt(rb, F.totalPayments, ctx.label);
      const l54 = readDollarInt(rb, F.totalDue, ctx.label);
      const l55 = readDollarInt(rb, F.overpaid, ctx.label);
      const l58 = readDollarInt(rb, A.line58, ctx.label);
      const l59 = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const l60 = readDollarInt(rb, A.priorPaid, ctx.label);
      const l61 = readDollarInt(rb, A.amendedNet, ctx.label);
      assertLineEquation(`${ctx.label} L50 = L43 + L46 + L47`, l50, l43 + l46 + l47);
      assertLineEquation(`${ctx.label} L55 - L54 = L50 - L41`, l55 - l54, l50 - l41);
      assertLineEquation(`${ctx.label} L58 = L54 - L55`, l58, l54 - l55);
      assertLineEquation(`${ctx.label} L61 = L58 + L59 - L60`, l61, l58 + l59 - l60);
      return 4;
    },
  },
  {
    stateCode: "HI",
    label: "HI Form N-11 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["hi_n11"],
    expectedPageCount: 5,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.hi_n11, "hi_n11 readback");
      assertStatusCheckbox(rb, HI_N11_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, HI_N11_FIELDS.singleCheckbox, true, ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.hi_n11, "hi_n11 readback");
      const F = HI_N11_FIELDS;
      assertAmendmentNet(
        ctx.label,
        readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountOwed, ctx.label),
        ctx.asIfOriginalNetDollars,
      );
      assertLineEquation(`${ctx.label} balance tax`, readDollarInt(rb, F.balance, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.hi_n11, "hi_n11 readback");
      const F = HI_N11_FIELDS;
      const l36 = readDollarInt(rb, F.balance, ctx.label);
      const l37 = readDollarInt(rb, F.withholding, ctx.label);
      const l38 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l39 = readDollarInt(rb, F.appliedFromPriorYear, ctx.label);
      const l40 = readDollarInt(rb, F.extensionPaid, ctx.label);
      const l41 = readDollarInt(rb, F.totalPayments, ctx.label);
      const l42 = readDollarInt(rb, F.overpaid, ctx.label);
      const l47a = readDollarInt(rb, F.refund, ctx.label);
      const l48 = readDollarInt(rb, F.amountOwed, ctx.label);
      assertLineEquation(`${ctx.label} L41 = L37 + L38 + L39 + L40`, l41, l37 + l38 + l39 + l40);
      assertLineEquation(`${ctx.label} L42 - L48 = L41 - L36`, l42 - l48, l41 - l36);
      assertLineEquation(`${ctx.label} L47a = L42`, l47a, l42);
      return 3;
    },
  },
  {
    stateCode: "NE",
    label: "NE Form 1040N (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["ne_1040n"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase", "state_only"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ne_1040n, "ne_1040n readback");
      const A = NE_1040N_AMENDED_FIELDS;
      assertStatusCheckbox(rb, A.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, A.otherReasonCheckbox, true, ctx.label);
      assertStatusRadio(rb, A.dorAuditRadio, "No", ctx.label);
      assertStatusRadio(rb, A.irsCorrectedRadio, "No", ctx.label);
      assertStatusRadio(rb, A.federalAmendedRadio, ctx.profile === "refund_increase" ? "Yes" : "No", ctx.label);
      assertStatusRadio(rb, A.nolCarrybackRadio, "No", ctx.label);
      assertStatusRadio(rb, "Single", "Choice1", ctx.label);
      assertStatusRadio(rb, "3_Resident", "Choice12", ctx.label);
      return 8;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ne_1040n, "ne_1040n readback");
      const F = NE_1040N_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountOwed, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} tax after credits`, readDollarInt(rb, F.taxAfterCredits, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ne_1040n, "ne_1040n readback");
      const F = NE_1040N_FIELDS;
      const A = NE_1040N_AMENDED_FIELDS;
      const l35 = readDollarInt(rb, F.taxAfterCredits, ctx.label);
      const l36 = readDollarInt(rb, F.withholdingW2, ctx.label);
      const l37 = readDollarInt(rb, F.withholdingOther, ctx.label);
      const l38 = readDollarInt(rb, F.withholdingK1n, ctx.label);
      const l39 = readDollarInt(rb, F.ptetCredit, ctx.label);
      const l40 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l42 = readDollarInt(rb, F.cdccRefundable, ctx.label);
      const l44 = readDollarInt(rb, F.eitcRefundable, ctx.label);
      const l52 = readDollarInt(rb, A.priorPaid, ctx.label);
      const l53 = readDollarInt(rb, F.totalPayments, ctx.label);
      const l54 = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const l55 = readDollarInt(rb, F.actualTaxPaid, ctx.label);
      const l59 = readDollarInt(rb, F.amountOwed, ctx.label);
      const l60 = readDollarInt(rb, F.overpayment, ctx.label);
      const l63 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} L53 = sum(36..44) + L52`, l53, l36 + l37 + l38 + l39 + l40 + l42 + l44 + l52);
      assertLineEquation(`${ctx.label} L55 = L53 - L54`, l55, l53 - l54);
      assertLineEquation(`${ctx.label} L60 - L59 = L55 - L35`, l60 - l59, l55 - l35);
      assertLineEquation(`${ctx.label} L63 = L60`, l63, l60);
      return 4;
    },
  },
  {
    stateCode: "MT",
    label: "MT Form 2 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["mt_form2"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase", "state_only"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mt_form2, "mt_form2 readback");
      const A = MT_FORM2_AMENDED_FIELDS;
      assertStatusCheckbox(rb, A.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(
        rb,
        A.adjustmentTypeCheckbox,
        ctx.profile === "state_only" ? "Montana#20adjustment" : "Amended#20federal#20return",
        ctx.label,
      );
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mt_form2, "mt_form2 readback");
      const F = MT_FORM2_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.taxDue, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} tax after credits`, readDollarInt(rb, F.taxAfterCredits, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mt_form2, "mt_form2 readback");
      const F = MT_FORM2_FIELDS;
      const A = MT_FORM2_AMENDED_FIELDS;
      const l10 = readDollarInt(rb, F.taxAfterCredits, ctx.label);
      const l11 = readDollarInt(rb, F.totalWithholding, ctx.label);
      const l12 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l15 = readDollarInt(rb, F.earnedIncomeCredit, ctx.label);
      const l18 = readDollarInt(rb, A.priorPaid, ctx.label);
      const l20 = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const l21 = readDollarInt(rb, F.totalPayments, ctx.label);
      const l22 = readDollarInt(rb, F.taxDue, ctx.label);
      const l23 = readDollarInt(rb, F.overpaid, ctx.label);
      const l26 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} L21 = L11 + L12 + L15 + L18 - L20`, l21, l11 + l12 + l15 + l18 - l20);
      assertLineEquation(`${ctx.label} L23 - L22 = L21 - L10`, l23 - l22, l21 - l10);
      assertLineEquation(`${ctx.label} L26 = L23`, l26, l23);
      return 3;
    },
  },
  {
    stateCode: "DE",
    label: "DE Form PIT-RES (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["de_pit_res"],
    expectedPageCount: 5,
    profiles: ["balance_due", "refund_increase", "state_only"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.de_pit_res, "de_pit_res readback");
      const A = DE_PIT_RES_AMENDED_FIELDS;
      assertStatusCheckbox(rb, A.amendedCheckbox, true, ctx.label);
      assertStatusRadio(rb, A.amendedFederalRadio, ctx.profile === "state_only" ? "false" : "true", ctx.label);
      assertStatusRadio(rb, A.auditAdvisedRadio, "false", ctx.label);
      assertStatusRadio(rb, A.protectiveClaimRadio, "No", ctx.label);
      assertStatusRadio(rb, "filingStatusRadio", "SINGLE", ctx.label);
      if (ctx.profile === "state_only" && (rb.text[A.line60Detail] ?? "").trim().length === 0) {
        throw new Error(`${ctx.label} DE state-only amendment missing Line 60 detail`);
      }
      return 5;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.de_pit_res, "de_pit_res readback");
      const A = DE_PIT_RES_AMENDED_FIELDS;
      assertAmendmentNet(
        ctx.label,
        readDollarInt(rb, A.netRefund59, ctx.label) - readDollarInt(rb, A.netBalanceDue58, ctx.label),
        ctx.netDollars,
      );
      assertLineEquation(`${ctx.label} balance after credits`, readDollarInt(rb, DE_PIT_RES_FIELDS.balanceAfterCredits, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.de_pit_res, "de_pit_res readback");
      const F = DE_PIT_RES_FIELDS;
      const A = DE_PIT_RES_AMENDED_FIELDS;
      const l33 = readDollarInt(rb, F.balanceAfterCredits, ctx.label);
      const l34 = readDollarInt(rb, F.earnedIncomeCredit, ctx.label);
      const l40 = readDollarInt(rb, F.totalRefundableCredits, ctx.label);
      const l48 = readDollarInt(rb, A.totalRefundable48, ctx.label);
      const l49 = readDollarInt(rb, A.priorPaid49, ctx.label);
      const l50 = readDollarInt(rb, A.subtotal50, ctx.label);
      const l51 = readDollarInt(rb, A.priorRefund51, ctx.label);
      const l52 = readDollarInt(rb, A.priorCarryover52, ctx.label);
      const l53 = readDollarInt(rb, A.netPayments53, ctx.label);
      const l54 = readDollarInt(rb, A.balanceDue54, ctx.label);
      const l55 = readDollarInt(rb, A.overpayment55, ctx.label);
      const l56 = readDollarInt(rb, A.appliedNextYear56, ctx.label);
      const l57 = readDollarInt(rb, A.penaltiesInterest57, ctx.label);
      const l58 = readDollarInt(rb, A.netBalanceDue58, ctx.label);
      const l59 = readDollarInt(rb, A.netRefund59, ctx.label);
      assertLineEquation(`${ctx.label} L48 = L40 + L34`, l48, l40 + l34);
      assertLineEquation(`${ctx.label} L50 = L48 + L49`, l50, l48 + l49);
      assertLineEquation(`${ctx.label} L53 = L50 - L51 - L52`, l53, l50 - l51 - l52);
      assertLineEquation(`${ctx.label} L55 - L54 = L53 - L33`, l55 - l54, l53 - l33);
      assertLineEquation(`${ctx.label} L58 = L54 + L57`, l58, l54 + l57);
      assertLineEquation(`${ctx.label} L59 = L55 - L56`, l59, l55 - l56);
      return 6;
    },
  },
  {
    stateCode: "DC",
    label: "DC Form D-40 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["dc_d40"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.dc_d40, "dc_d40 readback");
      assertStatusCheckbox(rb, DC_D40_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusRadio(rb, "FS", "1", ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.dc_d40, "dc_d40 readback");
      const F = DC_D40_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.totalAmountDue, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} total tax`, readDollarInt(rb, F.totalTax, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.dc_d40, "dc_d40 readback");
      const F = DC_D40_FIELDS;
      const A = DC_D40_AMENDED_FIELDS;
      const tax = readDollarInt(rb, F.totalTax, ctx.label);
      const cr = readDollarInt(rb, F.totalRefundableCredits, ctx.label);
      const wh = readDollarInt(rb, F.withholding, ctx.label);
      const est = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const ext = readDollarInt(rb, F.extensionPayment, ctx.label);
      const paid = readDollarInt(rb, A.priorPaid, ctx.label);
      const totPmt = readDollarInt(rb, F.totalPayments, ctx.label);
      const prior = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const due = readDollarInt(rb, F.taxDue, ctx.label);
      const over = readDollarInt(rb, F.overpayment, ctx.label);
      const totDue = readDollarInt(rb, F.totalAmountDue, ctx.label);
      const refund = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} TOTAL_PAYMENT = CR + WH + EST + EXT + PAID`, totPmt, cr + wh + est + ext + paid);
      assertLineEquation(`${ctx.label} OVERPAYMENT - TAX_DUE = TOTAL_PAYMENT - PRIOR - TAX`, over - due, totPmt - prior - tax);
      assertLineEquation(`${ctx.label} TOTAL AMOUNT DUE = TAX_DUE`, totDue, due);
      assertLineEquation(`${ctx.label} NET_REFUND = OVERPAYMENT`, refund, over);
      return 4;
    },
  },
  {
    stateCode: "VT",
    label: "VT Form IN-111 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["vt_in111"],
    expectedPageCount: 3,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.vt_in111, "vt_in111 readback");
      assertStatusCheckbox(rb, VT_IN111_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusRadio(rb, "Filing Status", "Single ($7650)", ctx.label);
      assertStatusRadio(rb, "Residency", "Resident", ctx.label);
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.vt_in111, "vt_in111 readback");
      const F = VT_IN111_FIELDS;
      assertAmendmentNet(
        ctx.label,
        readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountDue, ctx.label),
        ctx.asIfOriginalNetDollars,
      );
      assertLineEquation(`${ctx.label} total taxes`, readDollarInt(rb, F.totalTaxes, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.vt_in111, "vt_in111 readback");
      const F = VT_IN111_FIELDS;
      const l25 = readDollarInt(rb, F.totalWithContributions, ctx.label);
      const l26a = readDollarInt(rb, F.withholding, ctx.label);
      const l26b = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l26c = readDollarInt(rb, F.refundableCredits, ctx.label);
      const l26d = readDollarInt(rb, F.realEstateWithholding, ctx.label);
      const l26e = readDollarInt(rb, F.nonresidentEstimated, ctx.label);
      const l26f = readDollarInt(rb, F.totalPayments, ctx.label);
      const l27 = readDollarInt(rb, F.overpayment, ctx.label);
      const l29 = readDollarInt(rb, F.refund, ctx.label);
      const l30 = readDollarInt(rb, F.taxDueBeforePenalty, ctx.label);
      const l32 = readDollarInt(rb, F.amountDue, ctx.label);
      assertLineEquation(`${ctx.label} L26f = sum(26a..26e)`, l26f, l26a + l26b + l26c + l26d + l26e);
      assertLineEquation(`${ctx.label} L27 - L30 = L26f - L25`, l27 - l30, l26f - l25);
      assertLineEquation(`${ctx.label} L29 = L27`, l29, l27);
      assertLineEquation(`${ctx.label} L32 = L30`, l32, l30);
      return 4;
    },
  },
  {
    stateCode: "RI",
    label: "RI Form RI-1040 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["ri_ri1040"],
    expectedPageCount: 6,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ri_ri1040, "ri_ri1040 readback");
      assertStatusCheckbox(rb, RI_RI1040_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, RI_RI1040_FIELDS.singleCheckbox, true, ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ri_ri1040, "ri_ri1040 readback");
      const F = RI_RI1040_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.totalAmountDue, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} total tax`, readDollarInt(rb, F.totalTax13b, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ri_ri1040, "ri_ri1040 readback");
      const F = RI_RI1040_FIELDS;
      const tax = readDollarInt(rb, F.totalTax13b, ctx.label);
      const wh = readDollarInt(rb, F.withholding, ctx.label);
      const est = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const prop = readDollarInt(rb, F.propertyTaxRelief, ctx.label);
      const eitc = readDollarInt(rb, F.eitcPayment14d, ctx.label);
      const lead = readDollarInt(rb, F.leadPaintCredit, ctx.label);
      const other = readDollarInt(rb, F.otherPayments, ctx.label);
      const tot14g = readDollarInt(rb, F.totalPayments, ctx.label);
      const prev14h = readDollarInt(rb, F.previouslyIssued, ctx.label);
      const net14i = readDollarInt(rb, F.netPayments, ctx.label);
      const due15a = readDollarInt(rb, F.amountDue15a, ctx.label);
      const int15b = readDollarInt(rb, F.underestimatingInterest, ctx.label);
      const totDue15c = readDollarInt(rb, F.totalAmountDue, ctx.label);
      const over16 = readDollarInt(rb, F.amountOverpaid, ctx.label);
      const ref17 = readDollarInt(rb, F.refund, ctx.label);
      const app18 = readDollarInt(rb, F.appliedToNextYear, ctx.label);
      assertLineEquation(`${ctx.label} L14g = sum(14a..14f)`, tot14g, wh + est + prop + eitc + lead + other);
      assertLineEquation(`${ctx.label} L14i = L14g - L14h`, net14i, tot14g - prev14h);
      assertLineEquation(`${ctx.label} L16 - L15a = L14i - L13b`, over16 - due15a, net14i - tax);
      assertLineEquation(`${ctx.label} L15c = L15a + L15b`, totDue15c, due15a + int15b);
      assertLineEquation(`${ctx.label} L17 = L16 - L18`, ref17, over16 - app18);
      return 5;
    },
  },
  {
    stateCode: "ND",
    label: "ND Form ND-1 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["nd_nd1"],
    expectedPageCount: 3,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.nd_nd1, "nd_nd1 readback");
      assertStatusCheckbox(rb, ND_ND1_AMENDED_FIELDS.amendedGeneralCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, ND_ND1_FIELDS.singleCheckbox, true, ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.nd_nd1, "nd_nd1 readback");
      const F = ND_ND1_FIELDS;
      assertAmendmentNet(
        ctx.label,
        readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.balanceDue, ctx.label),
        ctx.asIfOriginalNetDollars,
      );
      assertLineEquation(`${ctx.label} net tax`, readDollarInt(rb, F.netTax, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.nd_nd1, "nd_nd1 readback");
      const F = ND_ND1_FIELDS;
      const tax = readDollarInt(rb, F.netTax, ctx.label);
      const wh = readDollarInt(rb, F.withholding, ctx.label);
      const est = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const totPmt = readDollarInt(rb, F.totalPayments, ctx.label);
      const over = readDollarInt(rb, F.overpayment, ctx.label);
      const refund = readDollarInt(rb, F.refund, ctx.label);
      const taxDue = readDollarInt(rb, F.taxDue, ctx.label);
      const balDue = readDollarInt(rb, F.balanceDue, ctx.label);
      assertLineEquation(`${ctx.label} L28 = L26 + L27`, totPmt, wh + est);
      assertLineEquation(`${ctx.label} L29 - L33 = L28 - L25`, over - taxDue, totPmt - tax);
      assertLineEquation(`${ctx.label} L32 = L29`, refund, over);
      assertLineEquation(`${ctx.label} L36 = L33`, balDue, taxDue);
      return 4;
    },
  },
];


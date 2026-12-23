import { AL_FORM40_AMENDED_FIELDS, LA_IT540_AMENDED_FIELDS } from "../../../src/export/amendments/state-amendment-la-al-ar-ut-id-hi-ne-maps.js";
import { IA_102_FIELDS, IA_1040_AMENDED_FIELDS, KS_K40_AMENDED_FIELDS, KY_740_AMENDED_FIELDS, WI_FORM1_AMENDED_FIELDS, WI_SCHEDULE_AR_FIELDS } from "../../../src/export/amendments/state-amendment-wi-in-ia-ks-ky-or-maps.js";
import { AL_FORM40_FIELDS } from "../../../src/export/states/al-hi-field-maps.js";
import { KY_740_FIELDS, LA_IT540_FIELDS } from "../../../src/export/states/la-ky-or-field-maps.js";
import { IA_1040_FIELDS, KS_K40_FIELDS } from "../../../src/export/states/ut-ia-ks-field-maps.js";
import { WI_FORM1_FIELDS } from "../../../src/export/states/wi-mn-field-maps.js";
import { mustGet } from "./shared.js";
import { type StateAmendmentContract, assertAmendmentNet, assertLineEquation, assertStatusCheckbox, assertStatusRadio, plannedEntriesFor, readDollarInt, readOptionalDollarInt } from "./state-amendment-helpers.js";

export const STATE_AMENDMENT_CONTRACTS_PART_B: readonly StateAmendmentContract[] = [
  {
    stateCode: "AZ",
    label: "AZ Form 140X (Amended)",
    expectedTemplates: ["az_140x"],
    expectedPageCount: 5,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.az_140x, "az_140x readback");
      assertStatusRadio(rb, "rdoResidency", "Resident", ctx.label);
      assertStatusRadio(rb, "rdoFS", "7", ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.az_140x, "az_140x readback");
      assertAmendmentNet(ctx.label, readDollarInt(rb, "52", ctx.label) - readDollarInt(rb, "53", ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} Line 42 tax`, readDollarInt(rb, "42", ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.az_140x, "az_140x readback");
      const l42 = readDollarInt(rb, "42", ctx.label);
      const l43a = readDollarInt(rb, "43a", ctx.label);
      const l43b = readDollarInt(rb, "43b", ctx.label);
      const l43e = readDollarInt(rb, "43e", ctx.label);
      const l46 = readDollarInt(rb, "46", ctx.label);
      const l47 = readDollarInt(rb, "47", ctx.label);
      const l48 = readDollarInt(rb, "48", ctx.label);
      const l49 = readDollarInt(rb, "49", ctx.label);
      const l50 = readDollarInt(rb, "50", ctx.label);
      const l52 = readDollarInt(rb, "52", ctx.label);
      const l53 = readDollarInt(rb, "53", ctx.label);
      const l55ab = readDollarInt(rb, "55ab", ctx.label);
      const l55ac = readDollarInt(rb, "55ac", ctx.label);
      const l55ad = readDollarInt(rb, "55ad", ctx.label);
      assertLineEquation(`${ctx.label} 43e = 43a + 43b`, l43e, l43a + l43b);
      assertLineEquation(`${ctx.label} 47 = 43e + 46`, l47, l43e + l46);
      assertLineEquation(`${ctx.label} 49 = 47 - 48`, l49, l47 - l48);
      assertLineEquation(`${ctx.label} 50 - 53 = 49 - 42`, l50 - l53, l49 - l42);
      assertLineEquation(`${ctx.label} 52 = 50`, l52, l50);
      assertLineEquation(`${ctx.label} 55ab + 55ac = 55ad`, l55ab + l55ac, l55ad);
      return 6;
    },
  },
  {
    stateCode: "MN",
    label: "MN Form M1X (Amended)",
    expectedTemplates: ["mn_m1x"],
    expectedPageCount: 3,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mn_m1x, "mn_m1x readback");
      assertStatusCheckbox(rb, "Other explain on back page", true, ctx.label);
      if (!(rb.text.explain ?? "").trim()) {
        throw new Error(`${ctx.label} MN explanation is blank`);
      }
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mn_m1x, "mn_m1x readback");
      assertAmendmentNet(ctx.label, readDollarInt(rb, "27", ctx.label) - readDollarInt(rb, "29", ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} amended tax`, readDollarInt(rb, "undefined_11", ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.mn_m1x, "mn_m1x readback");
      const agiOrig = readDollarInt(rb, "1", ctx.label);
      const agiDiff = readDollarInt(rb, "undefined_2", ctx.label);
      const agiAmend = readDollarInt(rb, "undefined_3", ctx.label);
      const taxOrig = readDollarInt(rb, "14 Subtract line 13 from line 12 if zero or less enter 0   14", ctx.label);
      const taxDiff = readDollarInt(rb, "undefined_10", ctx.label);
      const taxAmend = readDollarInt(rb, "undefined_11", ctx.label);
      const l24 = readDollarInt(rb, "24", ctx.label);
      const l25 = readDollarInt(rb, "25", ctx.label);
      const l26 = readDollarInt(rb, "26", ctx.label);
      const l27 = readDollarInt(rb, "27", ctx.label);
      const l29 = readDollarInt(rb, "29", ctx.label);
      assertLineEquation(`${ctx.label} AGI orig + diff = amend`, agiOrig + agiDiff, agiAmend);
      assertLineEquation(`${ctx.label} tax orig + diff = amend`, taxOrig + taxDiff, taxAmend);
      assertLineEquation(`${ctx.label} Line 26 = Line 24 - Line 25`, l26, l24 - l25);
      assertLineEquation(`${ctx.label} Line 27 - Line 29 = Line 26 - Line 14C`, l27 - l29, l26 - taxAmend);
      assertLineEquation(`${ctx.label} Line 31 = Line 29`, readOptionalDollarInt(rb, "31"), l29);
      assertLineEquation(`${ctx.label} Line 33 = Line 31`, readOptionalDollarInt(rb, "33"), readOptionalDollarInt(rb, "31"));
      return 6;
    },
  },
  {
    stateCode: "WI",
    label: "WI Schedule AR + Form 1 (Amended)",
    expectedTemplates: ["wi_schedule_ar"],
    extraStateTemplates: ["wi_form1"],
    expectedPageCount: 7,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const ar = mustGet(ctx.readbackByTemplate.wi_schedule_ar, "wi_schedule_ar readback");
      const form1 = mustGet(ctx.readbackByTemplate.wi_form1, "wi_form1 readback");
      assertStatusCheckbox(ar, WI_SCHEDULE_AR_FIELDS.federalAmended, true, ctx.label);
      assertStatusCheckbox(form1, WI_FORM1_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(form1, "status", "Single", ctx.label);
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.wi_form1, "wi_form1 readback");
      const F = WI_FORM1_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountOwed, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} Line 27 tax`, readDollarInt(rb, F.totalTax, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.wi_form1, "wi_form1 readback");
      const F = WI_FORM1_FIELDS;
      const l27 = readDollarInt(rb, F.totalTax, ctx.label);
      const l37 = readDollarInt(rb, F.totalPayments, ctx.label);
      const l38 = readDollarInt(rb, F.previousRefunds, ctx.label);
      const l39 = readDollarInt(rb, F.netPayments, ctx.label);
      const l40 = readDollarInt(rb, F.overpaid, ctx.label);
      const l41 = readDollarInt(rb, F.refund, ctx.label);
      const l43 = readDollarInt(rb, F.underpaid, ctx.label);
      const l45 = readDollarInt(rb, F.amountOwed, ctx.label);
      assertLineEquation(`${ctx.label} Line 39 = Line 37 - Line 38`, l39, l37 - l38);
      assertLineEquation(`${ctx.label} Line 40 - Line 43 = Line 39 - Line 27`, l40 - l43, l39 - l27);
      assertLineEquation(`${ctx.label} Line 41 = Line 40`, l41, l40);
      assertLineEquation(`${ctx.label} Line 45 = Line 43`, l45, l43);
      return 4;
    },
  },
  {
    stateCode: "IA",
    label: "IA Schedule IA 102 + Form IA 1040 (Amended)",
    expectedTemplates: ["ia_102"],
    extraStateTemplates: ["ia_1040"],
    expectedPageCount: 9,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const ia102 = mustGet(ctx.readbackByTemplate.ia_102, "ia_102 readback");
      const ia1040 = mustGet(ctx.readbackByTemplate.ia_1040, "ia_1040 readback");
      if ((ia102.text[IA_102_FIELDS.taxPeriod] ?? "").trim() !== "12312025") {
        throw new Error(`${ctx.label} IA 102 tax period expected 12312025, got "${ia102.text[IA_102_FIELDS.taxPeriod]}"`);
      }
      assertStatusCheckbox(ia102, IA_102_FIELDS.includedWith, "1040", ctx.label);
      assertStatusCheckbox(ia1040, IA_1040_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(ia1040, "Filing Status", "Single", ctx.label);
      return 4;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ia_1040, "ia_1040 readback");
      const F = IA_1040_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.totalAmountDue, ctx.label), ctx.netDollars);
      if ((ctx.after.state.refundableCreditsCents ?? 0) === 0) {
        assertLineEquation(`${ctx.label} Line 22 tax`, readDollarInt(rb, F.totalWithContributions, ctx.label), ctx.correctedTaxDollars);
      }
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ia_1040, "ia_1040 readback");
      const F = IA_1040_FIELDS;
      const A = IA_1040_AMENDED_FIELDS;
      const l22 = readDollarInt(rb, F.totalWithContributions, ctx.label);
      const l25 = readOptionalDollarInt(rb, F.eitc);
      const l28 = readDollarInt(rb, F.withholding, ctx.label);
      const l29 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l30 = readDollarInt(rb, F.totalPayments, ctx.label);
      const l31a = readDollarInt(rb, F.overpayment, ctx.label);
      const l31b = readDollarInt(rb, A.previousRefunds, ctx.label);
      const l32 = readDollarInt(rb, F.refund, ctx.label);
      const l34 = readDollarInt(rb, F.amountDueBeforePenalty, ctx.label);
      const l37 = readDollarInt(rb, F.totalAmountDue, ctx.label);
      assertLineEquation(`${ctx.label} Line 30 = Line 25 + Line 28 + Line 29`, l30, l25 + l28 + l29);
      assertLineEquation(`${ctx.label} Line 31a = max(0, Line 30 - Line 22)`, l31a, Math.max(0, l30 - l22));
      assertLineEquation(`${ctx.label} Line 32 - Line 37 = (Line 30 - Line 31b) - Line 22`, l32 - l37, l30 - l31b - l22);
      assertLineEquation(`${ctx.label} Line 37 = Line 34`, l37, l34);
      return 4;
    },
  },
  {
    stateCode: "KS",
    label: "KS Form K-40 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["ks_k40"],
    expectedPageCount: 3,
    profiles: ["balance_due", "refund_increase", "refundable_credit"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ks_k40, "ks_k40 readback");
      assertStatusCheckbox(rb, KS_K40_AMENDED_FIELDS.amendedFederal, true, ctx.label);
      assertStatusCheckbox(rb, "filing status - single", true, ctx.label);
      assertStatusCheckbox(rb, "residency status - resident", true, ctx.label);
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ks_k40, "ks_k40 readback");
      const F = KS_K40_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountOwed, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} Line 18 tax`, readDollarInt(rb, F.totalTaxBalance, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ks_k40, "ks_k40 readback");
      const F = KS_K40_FIELDS;
      const A = KS_K40_AMENDED_FIELDS;
      const l18 = readDollarInt(rb, F.totalTaxBalance, ctx.label);
      const l19 = readDollarInt(rb, F.withholding, ctx.label);
      const l20 = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const l22 = readOptionalDollarInt(rb, F.eitcRefundable);
      const l23 = readOptionalDollarInt(rb, F.refundableOther);
      const l24 = readDollarInt(rb, A.priorPaid, ctx.label);
      const l26 = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const l27Abs = readDollarInt(rb, F.totalRefundable, ctx.label);
      const l27 = rb.checkboxes[A.totalRefundableNegative]?.checked ? -l27Abs : l27Abs;
      const l28 = readDollarInt(rb, F.underpayment, ctx.label);
      const l32 = readDollarInt(rb, F.amountOwed, ctx.label);
      const l33 = readDollarInt(rb, F.overpayment, ctx.label);
      const l43 = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} Line 27 = L19+L20+L22+L23+L24-L26`, l27, l19 + l20 + l22 + l23 + l24 - l26);
      assertLineEquation(`${ctx.label} Line 33 - Line 28 = Line 27 - Line 18`, l33 - l28, l27 - l18);
      assertLineEquation(`${ctx.label} Line 43 = Line 33`, l43, l33);
      assertLineEquation(`${ctx.label} Line 32 = Line 28`, l32, l28);
      return 4;
    },
  },
  {
    stateCode: "KY",
    label: "KY Form 740 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["ky_740"],
    expectedPageCount: 4,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ky_740, "ky_740 readback");
      assertStatusCheckbox(rb, KY_740_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, "740FilingStatus", "Single", ctx.label);
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ky_740, "ky_740 readback");
      const F = KY_740_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.line41, ctx.label) - readDollarInt(rb, F.line36, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} Line 28 tax`, readDollarInt(rb, F.line28, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.ky_740, "ky_740 readback");
      const F = KY_740_FIELDS;
      const A = KY_740_AMENDED_FIELDS;
      const l28 = readDollarInt(rb, F.line28, ctx.label);
      const l29 = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const l30 = readDollarInt(rb, F.line30, ctx.label);
      const l31a = readDollarInt(rb, F.line31a, ctx.label);
      const l31b = readDollarInt(rb, F.line31b, ctx.label);
      const l31h = readDollarInt(rb, A.priorPaid, ctx.label);
      const l32 = readDollarInt(rb, F.line32, ctx.label);
      const l33 = readDollarInt(rb, F.line33, ctx.label);
      const l36 = readDollarInt(rb, F.line36, ctx.label);
      const l37 = readDollarInt(rb, F.line37, ctx.label);
      const l41 = readDollarInt(rb, F.line41, ctx.label);
      assertLineEquation(`${ctx.label} Line 30 = Line 28 + Line 29`, l30, l28 + l29);
      assertLineEquation(`${ctx.label} Line 32 = Line 31a + Line 31b + Line 31h`, l32, l31a + l31b + l31h);
      assertLineEquation(`${ctx.label} Line 37 - Line 33 = Line 32 - Line 30`, l37 - l33, l32 - l30);
      assertLineEquation(`${ctx.label} Line 41 = Line 37`, l41, l37);
      assertLineEquation(`${ctx.label} Line 36 = Line 33`, l36, l33);
      return 5;
    },
  },
  {
    stateCode: "LA",
    label: "LA Form IT-540 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["la_it540"],
    expectedPageCount: 5,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.la_it540, "la_it540 readback");
      assertStatusCheckbox(rb, LA_IT540_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      if ((rb.text[LA_IT540_FIELDS.filingStatusCode] ?? "").trim() !== "1") {
        throw new Error(`${ctx.label} LA filing status expected "1", got "${rb.text[LA_IT540_FIELDS.filingStatusCode]}"`);
      }
      return 2;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.la_it540, "la_it540 readback");
      const F = LA_IT540_FIELDS;
      assertAmendmentNet(
        ctx.label,
        readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.balanceDue, ctx.label),
        ctx.asIfOriginalNetDollars,
      );
      assertLineEquation(`${ctx.label} total tax`, readDollarInt(rb, F.totalTax, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.la_it540, "la_it540 readback");
      const F = LA_IT540_FIELDS;
      const totalTax = readDollarInt(rb, F.totalTax, ctx.label);
      const opP2 = readDollarInt(rb, F.overpaymentRefundableP2, ctx.label);
      const refP4 = readDollarInt(rb, F.refundableP4, ctx.label);
      const wh = readDollarInt(rb, F.withholding, ctx.label);
      const fwd = readDollarInt(rb, F.creditCarriedForward, ctx.label);
      const est = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const ext = readDollarInt(rb, F.extensionPayments, ctx.label);
      const totalPayments = readDollarInt(rb, F.totalPayments, ctx.label);
      const overpaid = readDollarInt(rb, F.overpayment, ctx.label);
      const refund = readDollarInt(rb, F.refund, ctx.label);
      const taxDue = readDollarInt(rb, F.amountOwed39, ctx.label);
      const balDue = readDollarInt(rb, F.balanceDue, ctx.label);
      assertLineEquation(`${ctx.label} totalPayments`, totalPayments, opP2 + refP4 + wh + fwd + est + ext);
      assertLineEquation(`${ctx.label} overpayment - taxDue = totalPayments - totalTax`, overpaid - taxDue, totalPayments - totalTax);
      assertLineEquation(`${ctx.label} refund = overpayment`, refund, overpaid);
      assertLineEquation(`${ctx.label} balanceDue = taxDue`, balDue, taxDue);
      return 4;
    },
  },
  {
    stateCode: "AL",
    label: "AL Form 40 (Amended)",
    expectedTemplates: [],
    extraStateTemplates: ["al_40"],
    expectedPageCount: 3,
    profiles: ["balance_due", "refund_increase"],
    expectedMappedFields: plannedEntriesFor,
    verifyStatusFields: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.al_40, "al_40 readback");
      assertStatusCheckbox(rb, AL_FORM40_AMENDED_FIELDS.amendedCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, AL_FORM40_FIELDS.singleCheckbox, true, ctx.label);
      assertStatusCheckbox(rb, AL_FORM40_FIELDS.fullYearResidentCheckbox, true, ctx.label);
      return 3;
    },
    verifySettlement: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.al_40, "al_40 readback");
      const F = AL_FORM40_FIELDS;
      assertAmendmentNet(ctx.label, readDollarInt(rb, F.refund, ctx.label) - readDollarInt(rb, F.amountOwed, ctx.label), ctx.netDollars);
      assertLineEquation(`${ctx.label} total tax`, readDollarInt(rb, F.totalTaxLiability, ctx.label), ctx.correctedTaxDollars);
      return 2;
    },
    verifyLineSums: (ctx) => {
      const rb = mustGet(ctx.readbackByTemplate.al_40, "al_40 readback");
      const F = AL_FORM40_FIELDS;
      const A = AL_FORM40_AMENDED_FIELDS;
      const tax = readDollarInt(rb, F.totalTaxLiability, ctx.label);
      const wh = readDollarInt(rb, F.withholdingTotal, ctx.label);
      const est = readDollarInt(rb, F.estimatedPayments, ctx.label);
      const ref = readDollarInt(rb, F.refundableCredits, ctx.label);
      const paid = readDollarInt(rb, A.priorPaid, ctx.label);
      const totPmt = readDollarInt(rb, F.totalPayments, ctx.label);
      const prior = readDollarInt(rb, A.priorOverpayment, ctx.label);
      const adj = readDollarInt(rb, F.adjustedTotalPayments, ctx.label);
      const due = readDollarInt(rb, F.amountOwed, ctx.label);
      const overpaid = readDollarInt(rb, F.overpaid, ctx.label);
      const refund = readDollarInt(rb, F.refund, ctx.label);
      assertLineEquation(`${ctx.label} TOTPMT = TOTALWH + EST + REF + PAID`, totPmt, wh + est + ref + paid);
      assertLineEquation(`${ctx.label} ADJ = TOTPMT - PRIOR`, adj, totPmt - prior);
      assertLineEquation(`${ctx.label} OVERPAID - AMTOWE = ADJ - TAX`, overpaid - due, adj - tax);
      assertLineEquation(`${ctx.label} REFTOYOU = OVERPAID`, refund, overpaid);
      return 4;
    },
  },

];

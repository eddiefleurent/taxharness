import { roundToWholeDollarsCents as round, sumSafeCents } from "../../tax/core/money.js";
import { AL_FORM40_FIELDS, mapAlForm40Fields, mapHiN11Fields } from "../states/al-hi-field-maps.js";
import { ID_40_FIELDS, mapId40Fields } from "../states/id-dc-mt-field-maps.js";
import { mapLaIt540Fields } from "../states/la-ky-or-field-maps.js";
import { ne1040nFieldForYear, ne1040nFieldsForYear } from "../states/ne-1040n-field-names.js";
import { mapNe1040nFields } from "../states/ne-ky-in-field-maps.js";
import { otherStateCreditCentsOf, stateLineCents, wholeDollarDigits as w } from "../states/state-field-map-kit.js";
import { AR_AR1000F_FIELDS, mapArAr1000fFields } from "../states/ut-ar-field-maps.js";
import { mapUtTc40Fields, UT_TC40_FIELDS } from "../states/ut-ia-ks-field-maps.js";
import { neAmendmentLineSumsForYear } from "./state-amendment-line-sums.js";
import { mandatoryPagesOf, STATE_AMENDMENT_PAGE_MANIFESTS } from "./state-amendment-page-manifests.js";
import type { StateAmendmentPlanArgs } from "./state-amendment-resident-maps.js";
import {
  exactLineSums,
  makeAmendedFormEntry as makeEntry,
  type OfficialAmendedFormEntry,
  parseWholeDollarsCents,
  RESIDENT_AMENDMENT_LINE_SUMS,
  sumWholeDollarsCents as sumPrinted,
} from "./state-amendment-verify.js";

const RESIDENT_SHA256: Record<string, string> = {
  la_it540: "e6b029c3a113b55f308c4b58fc1d67b5f4eb26079b2247290483fa9673a0cd09",
  al_40: "ffea0ca6b0f313ecd42981f9b4e8f6b73d4b80128bb61f6ee51509f9f56fad31",
  ar_ar1000f: "30265c7d372966307b6086aca5d95a9918202349a42c126d887ba4e6ec3d86b0",
  ut_tc40: "0eac22fb3d1487c465d29a4351d5fe3a29c5a511febd5975e0fc2b6688637cdf",
  id_40: "3b6c5eebad4bdc1c0eef4df2dcc476cd756e019817bc7d13dc01b096b8895a9e",
  hi_n11: "e0e707e1d2b3c58ec1e7bc837fce54ec87e61b8933fd2795dd8014147692b999",
  ne_1040n: "db5850008b04901cce2a467707cc8db19e0f9194548d610247403ae8a9e078a3",
};

export const LA_IT540_AMENDED_FIELDS = { amendedCheckbox: "AMMEND" } as const;

export const AL_FORM40_AMENDED_FIELDS = {
  amendedCheckbox: "CHKAMENDED",
  priorPaid: "AMENDEDPAYMENTS",
  priorOverpayment: "AMENDEDRETURNONLY",
} as const;

export const AR_AR1000F_AMENDED_FIELDS = { amendedCheckbox: "F_NR-1-3", priorPaid: "F_NR-3-4", priorOverpayment: "F_NR-3-8" } as const;

export const UT_TC40_AMENDED_FIELDS = { amendedCode: "40 Amended box", priorOverpayment: "40 Line 29", priorPaid: "40 Line 35" } as const;

export const ID_40_AMENDED_FIELDS = {
  amendedCheckbox: "AmendedRtn",
  reasonCodeDigit: "AmendReason",
  line58: "AmendL58",
  priorOverpayment: "AmendL59",
  priorPaid: "AmendL60",
  amendedNet: "AmendL61",
} as const;

export const HI_N11_AMENDED_FIELDS = { amendedCheckbox: "amended_box" } as const;

export const NE_1040N_AMENDED_FIELDS = {
  amendedCheckbox: "Amended Return",
  priorPaid: "52",
  priorOverpayment: "54",
  dorAuditRadio: "The Nebraska Department of Revenue (DOR) has",
  irsCorrectedRadio: "The Internal Revenue Service (IRS) has corrected your federal return?",
  federalAmendedRadio: "The filing of a federal amended return or claim for refund?",
  nolCarrybackRadio: "Carryback of a net operating loss or IRC 1256 loss?",
  onlyFederalChangeCheckbox: "Only Federal change (no NE change)",
  filingStatusChangeCheckbox: "Federal Filing Status change (single, MFJ, MFS, HOH, QSS)",
  exemptionCountChangeCheckbox: "Dependent or personal exemption count change (line 4)",
  childcareCreditChangeCheckbox: "Childcare Credit Change",
  earnedIncomeCreditChangeCheckbox: "Earned Income Credit Change",
  otherReasonCheckbox: "Other Reason for Amending (explain below)",
  explanation: "Explanation of Changes",
} as const;

function neAmendedReasonCheckboxes(args: StateAmendmentPlanArgs, federalChanged: boolean): string[] {
  const { before, after, beforeState, afterState, stateReport, report } = args;
  const A = NE_1040N_AMENDED_FIELDS;
  const onlyFederalChange = federalChanged && !stateReport.changed;
  const filingStatusChanged = before.filingStatus !== after.filingStatus;
  const spouseExemptionChanged = (before.filingStatus === "mfj") !== (after.filingStatus === "mfj");
  const dependentCountChanged = report.dependents.children.changeCount + report.dependents.other.changeCount !== 0;
  const exemptionCountChanged = spouseExemptionChanged || dependentCountChanged;
  const beforeCdcc = before.federal.form2441?.tentativeCreditCents ?? before.federal.childAndDependentCareCreditCents;
  const afterCdcc = after.federal.form2441?.tentativeCreditCents ?? after.federal.childAndDependentCareCreditCents;
  const childcareCreditChanged =
    before.federal.childAndDependentCareCreditCents !== after.federal.childAndDependentCareCreditCents ||
    beforeCdcc !== afterCdcc ||
    ((beforeCdcc > 0 || afterCdcc > 0) &&
      (before.federal.agiCents <= 2_900_000 || after.federal.agiCents <= 2_900_000) &&
      before.federal.agiCents !== after.federal.agiCents);
  const earnedIncomeCreditChanged = before.federal.earnedIncomeCreditCents !== after.federal.earnedIncomeCreditCents;
  const specificReasons: string[] = [];
  if (onlyFederalChange) specificReasons.push(A.onlyFederalChangeCheckbox);
  if (filingStatusChanged) specificReasons.push(A.filingStatusChangeCheckbox);
  if (exemptionCountChanged) specificReasons.push(A.exemptionCountChangeCheckbox);
  if (childcareCreditChanged) specificReasons.push(A.childcareCreditChangeCheckbox);
  if (earnedIncomeCreditChanged) specificReasons.push(A.earnedIncomeCreditChangeCheckbox);
  const agiChanged = before.federal.agiCents !== after.federal.agiCents;
  const neAdjustmentsChanged =
    (stateLineCents(beforeState, "2") ?? 0) !== (stateLineCents(afterState, "2") ?? 0) ||
    (stateLineCents(beforeState, "PTET-ADD") ?? 0) !== (stateLineCents(afterState, "PTET-ADD") ?? 0) ||
    (stateLineCents(beforeState, "MUNI-ADD") ?? 0) !== (stateLineCents(afterState, "MUNI-ADD") ?? 0) ||
    (before.federal.socialSecurityTaxableCents ?? 0) !== (after.federal.socialSecurityTaxableCents ?? 0);
  const deductionChanged =
    before.federal.deductionUsed !== after.federal.deductionUsed ||
    ((!filingStatusChanged || after.federal.deductionUsed === "itemized") &&
      (stateLineCents(beforeState, "3") ?? 0) !== (stateLineCents(afterState, "3") ?? 0));
  const otherStateCreditChanged = otherStateCreditCentsOf(beforeState) !== otherStateCreditCentsOf(afterState);
  const paymentsChanged =
    beforeState.withholdingCents !== afterState.withholdingCents ||
    (beforeState.localWithholdingCents ?? 0) !== (afterState.localWithholdingCents ?? 0) ||
    beforeState.estimatedPaymentsCents !== afterState.estimatedPaymentsCents;
  const hasOtherChanges = agiChanged || neAdjustmentsChanged || deductionChanged || otherStateCreditChanged || paymentsChanged;
  if (specificReasons.length === 0 || (!onlyFederalChange && hasOtherChanges)) {
    specificReasons.push(A.otherReasonCheckbox);
  }
  return specificReasons;
}

export function planLaAlArUtIdHiNeAmendment(args: StateAmendmentPlanArgs): OfficialAmendedFormEntry[] | undefined {
  const { code, input, afterState: s, after, stateReport, report } = args;
  if (!stateReport.settlement) return undefined;
  const paid = round(stateReport.settlement.priorPaidCents);
  const prior = round(stateReport.settlement.priorOverpaymentCents);
  const federalChanged = report.rows.some((row) => row.changeCents !== 0);

  if (code === "LA") {
    const v = mapLaIt540Fields(input, s, after);
    const A = LA_IT540_AMENDED_FIELDS;
    v.checkboxes[A.amendedCheckbox] = true;
    v.warnings.push(
      `Louisiana Form IT-540 reports corrected as-if-original figures; do not adjust the form for prior ${input.taxYear} payments or prior refunds (LDR accounts for them automatically). Attach a written explanation of changes and federal Form 1040-X if applicable.`,
    );
    const manifest = STATE_AMENDMENT_PAGE_MANIFESTS.la_it540;
    return [
      makeEntry(
        "la_it540",
        "LA Form IT-540 (Amended)",
        v,
        [],
        [A.amendedCheckbox],
        RESIDENT_SHA256.la_it540 ?? "",
        mandatoryPagesOf(manifest),
        manifest,
      ),
    ];
  }

  if (code === "AL") {
    const v = mapAlForm40Fields(input, s, after);
    const F = AL_FORM40_FIELDS;
    const A = AL_FORM40_AMENDED_FIELDS;
    const totalTax21 = parseWholeDollarsCents(v.text[F.totalTaxLiability]);
    const basePayments = sumPrinted(v.text, [F.withholdingTotal, F.estimatedPayments, F.refundableCredits]);
    const totalPayments27 = sumSafeCents([basePayments, paid]);
    const adjusted29 = sumSafeCents([totalPayments27, -prior]);
    const due30 = Math.max(0, sumSafeCents([totalTax21, -adjusted29]));
    const overpaid32 = Math.max(0, sumSafeCents([adjusted29, -totalTax21]));
    v.checkboxes[A.amendedCheckbox] = true;
    const patch = {
      [A.priorPaid]: w(paid),
      [F.totalPayments]: w(totalPayments27),
      [A.priorOverpayment]: w(prior),
      [F.adjustedTotalPayments]: w(adjusted29),
      [F.amountOwed]: w(due30),
      [F.overpaid]: w(overpaid32),
      [F.refund]: w(overpaid32),
    };
    Object.assign(v.text, patch);
    v.warnings.push("Attach a written explanation of changes and federal Form 1040-X if applicable with Alabama Form 40.");
    return [
      makeEntry(
        "al_40",
        "AL Form 40 (Amended)",
        v,
        Object.keys(patch),
        [A.amendedCheckbox],
        RESIDENT_SHA256.al_40 ?? "",
        mandatoryPagesOf(STATE_AMENDMENT_PAGE_MANIFESTS.al_40),
        STATE_AMENDMENT_PAGE_MANIFESTS.al_40,
        RESIDENT_AMENDMENT_LINE_SUMS.AL,
      ),
    ];
  }

  if (code === "AR") {
    const v = mapArAr1000fFields(input, s, after);
    const F = AR_AR1000F_FIELDS;
    const A = AR_AR1000F_AMENDED_FIELDS;
    const netTax38 = parseWholeDollarsCents(v.text[F.netTax38]);
    const basePayments = sumPrinted(v.text, [F.withholding39a, F.estimated40]);
    const totalPayments44 = sumSafeCents([basePayments, paid]);
    const adjusted46 = sumSafeCents([totalPayments44, -prior]);
    const overpaid47 = Math.max(0, sumSafeCents([adjusted46, -netTax38]));
    const due51 = Math.max(0, sumSafeCents([netTax38, -adjusted46]));
    v.checkboxes[A.amendedCheckbox] = true;
    const patch = {
      [A.priorPaid]: w(paid),
      [F.totalPayments44]: w(totalPayments44),
      [A.priorOverpayment]: w(prior),
      [F.adjustedPayments46]: w(adjusted46),
      [F.overpayment47]: w(overpaid47),
      [F.refund50]: w(overpaid47),
      [F.amountDue51]: w(due51),
      [F.totalDue52c]: w(due51),
    };
    Object.assign(v.text, patch);
    v.warnings.push("Attach a written explanation of changes and federal Form 1040-X if applicable with Arkansas Form AR1000F.");
    return [
      makeEntry(
        "ar_ar1000f",
        "AR Form AR1000F (Amended)",
        v,
        Object.keys(patch),
        [A.amendedCheckbox],
        RESIDENT_SHA256.ar_ar1000f ?? "",
        [0, 1, 2],
        undefined,
        RESIDENT_AMENDMENT_LINE_SUMS.AR,
      ),
    ];
  }

  if (code === "UT") {
    const v = mapUtTc40Fields(input, s, after);
    const F = UT_TC40_FIELDS;
    const A = UT_TC40_AMENDED_FIELDS;
    const taxAfterNonref27 = parseWholeDollarsCents(v.text[F.afterApportionment]);
    const basePayments = sumPrinted(v.text, [F.withholding, F.prepaid]);
    const totalTax32 = sumSafeCents([taxAfterNonref27, prior]);
    const totalPayments38 = sumSafeCents([basePayments, paid]);
    const due39 = Math.max(0, sumSafeCents([totalTax32, -totalPayments38]));
    const refund42 = Math.max(0, sumSafeCents([totalPayments38, -totalTax32]));
    Object.assign(v.text, {
      [A.amendedCode]: federalChanged ? "1" : "2",
      [A.priorOverpayment]: w(prior),
      [F.totalTaxUseTax]: w(totalTax32),
      [A.priorPaid]: w(paid),
      [F.totalWithholdingRefundable]: w(totalPayments38),
      [F.taxDue]: w(due39),
      [F.totalDue]: w(due39),
      [F.refund]: w(refund42),
    });
    v.warnings.push(
      "Attach federal Form 1040-X (for reason code 1) or a written explanation of changes (for reason code 2) with Utah Form TC-40.",
    );
    return [
      makeEntry(
        "ut_tc40",
        "UT Form TC-40 (Amended)",
        v,
        [
          F.filingStatus,
          F.additions,
          F.totalIncome,
          F.afterExemptions,
          F.stateRefund,
          F.taxableIncome,
          F.phaseoutThreshold,
          F.afterNonrefundable,
          F.nonresidentTax,
          F.afterApportionment,
          A.amendedCode,
          A.priorOverpayment,
          F.totalTaxUseTax,
          A.priorPaid,
          F.totalWithholdingRefundable,
          F.taxDue,
          F.totalDue,
          F.refund,
        ],
        [],
        RESIDENT_SHA256.ut_tc40 ?? "",
        [0, 1, 2],
        undefined,
        after.federal.roundingMode === "wholeDollar" ? exactLineSums(RESIDENT_AMENDMENT_LINE_SUMS.UT) : RESIDENT_AMENDMENT_LINE_SUMS.UT,
      ),
    ];
  }

  if (code === "ID") {
    const v = mapId40Fields(input, s, after);
    const F = ID_40_FIELDS;
    const A = ID_40_AMENDED_FIELDS;
    const totalTax41 = parseWholeDollarsCents(v.text[F.totalPlusDonations]);
    const totalPayments50 = sumPrinted(v.text, [F.foodTaxCredit, F.withholding, F.estimatedPayments, F.entityPayments]);
    const line54 = Math.max(0, sumSafeCents([totalTax41, -totalPayments50]));
    const line55 = Math.max(0, sumSafeCents([totalPayments50, -totalTax41]));
    const line58 = sumSafeCents([line54, -line55]);
    const line61 = sumSafeCents([line58, prior, -paid]);
    v.checkboxes[A.amendedCheckbox] = true;
    const patch = {
      [F.totalPayments]: w(totalPayments50),
      [F.taxDue]: w(line54),
      [F.totalDue]: w(line54),
      [F.overpaid]: w(line55),
      [F.refund]: w(line55),
      [A.reasonCodeDigit]: federalChanged ? "3" : "4",
      [A.line58]: w(line58),
      [A.priorOverpayment]: w(prior),
      [A.priorPaid]: w(paid),
      [A.amendedNet]: w(line61),
    };
    Object.assign(v.text, patch);
    v.warnings.push(
      "Attach a complete copy of federal Form 1040-X (for reason code 3) or a written explanation of changes (for reason code 4) with Idaho Form 40.",
    );
    return [
      makeEntry(
        "id_40",
        "ID Form 40 (Amended)",
        v,
        Object.keys(patch),
        [A.amendedCheckbox],
        RESIDENT_SHA256.id_40 ?? "",
        mandatoryPagesOf(STATE_AMENDMENT_PAGE_MANIFESTS.id_40),
        STATE_AMENDMENT_PAGE_MANIFESTS.id_40,
        RESIDENT_AMENDMENT_LINE_SUMS.ID,
      ),
    ];
  }

  if (code === "HI") {
    const v = mapHiN11Fields(input, s, after);
    const A = HI_N11_AMENDED_FIELDS;
    v.checkboxes[A.amendedCheckbox] = true;
    v.warnings.push(
      `Hawaii Form N-11 reports corrected amounts through Line 50; complete and attach Hawaii Schedule AMD (Explanation of Changes on Amended Return) and reconcile prior ${input.taxYear} payments and prior refunds separately.`,
    );
    const manifest = STATE_AMENDMENT_PAGE_MANIFESTS.hi_n11;
    return [
      makeEntry(
        "hi_n11",
        "HI Form N-11 (Amended)",
        v,
        [],
        [A.amendedCheckbox],
        RESIDENT_SHA256.hi_n11 ?? "",
        mandatoryPagesOf(manifest),
        manifest,
      ),
    ];
  }

  if (code === "NE") {
    const v = mapNe1040nFields(input, s, after);
    const F = ne1040nFieldsForYear(input.taxYear);
    const { priorPaid, priorOverpayment, ...A } = NE_1040N_AMENDED_FIELDS;
    const paidField = ne1040nFieldForYear(priorPaid, input.taxYear);
    const overpaymentField = ne1040nFieldForYear(priorOverpayment, input.taxYear);
    const taxAfterCredits35 = parseWholeDollarsCents(v.text[F.taxAfterCredits]);
    const basePayments = sumPrinted(v.text, [
      F.withholdingW2,
      F.withholdingOther,
      F.withholdingK1n,
      F.ptetCredit,
      F.estimatedPayments,
      F.cdccRefundable,
      F.eitcRefundable,
    ]);
    const totalPayments53 = sumSafeCents([basePayments, paid]);
    const actualPaid55 = sumSafeCents([totalPayments53, -prior]);
    const due59 = Math.max(0, sumSafeCents([taxAfterCredits35, -actualPaid55]));
    const overpaid60 = Math.max(0, sumSafeCents([actualPaid55, -taxAfterCredits35]));
    const checkedReasons = neAmendedReasonCheckboxes(args, federalChanged);
    v.checkboxes[A.amendedCheckbox] = true;
    for (const reason of checkedReasons) {
      v.checkboxes[reason] = true;
    }
    v.radios = {
      ...(v.radios ?? {}),
      [A.dorAuditRadio]: "No",
      [A.irsCorrectedRadio]: "No",
      [A.federalAmendedRadio]: overpaid60 > 0 && federalChanged ? "Yes" : "No",
      [A.nolCarrybackRadio]: "No",
    };
    Object.assign(v.text, {
      [paidField]: w(paid),
      [F.totalPayments]: w(totalPayments53),
      [overpaymentField]: w(prior),
      [F.actualTaxPaid]: w(actualPaid55),
      [F.amountOwed]: w(due59),
      [F.overpayment]: w(overpaid60),
      [F.refund]: w(overpaid60),
      [A.explanation]: report.explanation.slice(0, 500),
    });
    return [
      makeEntry(
        "ne_1040n",
        "NE Form 1040N (Amended)",
        v,
        [paidField, F.totalPayments, overpaymentField, F.actualTaxPaid, F.amountOwed, F.overpayment, F.refund, A.explanation],
        [A.amendedCheckbox, ...checkedReasons],
        input.taxYear === 2026 ? "eb3b5a314d6acbcac2355cf16bbc21e097e8d186997709ba238f60e86dbbeda4" : (RESIDENT_SHA256.ne_1040n ?? ""),
        [0, 1, 2],
        undefined,
        neAmendmentLineSumsForYear(input.taxYear),
      ),
    ];
  }

  return undefined;
}

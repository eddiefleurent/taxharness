import { roundToWholeDollarsCents as round, sumSafeCents } from "../../tax/core/money.js";
import { AL_FORM40_FIELDS, mapAlForm40Fields } from "../states/al-hi-field-maps.js";
import { mapLaIt540Fields } from "../states/la-ky-or-field-maps.js";
import { wholeDollarDigits as w } from "../states/state-field-map-kit.js";
import { AR_AR1000F_FIELDS, mapArAr1000fFields } from "../states/ut-ar-field-maps.js";
import { mandatoryPagesOf, STATE_AMENDMENT_PAGE_MANIFESTS } from "./state-amendment-page-manifests.js";
import type { StateAmendmentPlanArgs } from "./state-amendment-resident-maps.js";
import {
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
};

export const LA_IT540_AMENDED_FIELDS = { amendedCheckbox: "AMMEND" } as const;

export const AL_FORM40_AMENDED_FIELDS = {
  amendedCheckbox: "CHKAMENDED",
  priorPaid: "AMENDEDPAYMENTS",
  priorOverpayment: "AMENDEDRETURNONLY",
} as const;

export const AR_AR1000F_AMENDED_FIELDS = { amendedCheckbox: "F_NR-1-3", priorPaid: "F_NR-3-4", priorOverpayment: "F_NR-3-8" } as const;

export function planLaAlArAmendment(args: StateAmendmentPlanArgs): OfficialAmendedFormEntry[] | undefined {
  const { code, input, afterState: s, after, stateReport } = args;
  if (!stateReport.settlement) return undefined;
  const paid = round(stateReport.settlement.priorPaidCents);
  const prior = round(stateReport.settlement.priorOverpaymentCents);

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

  return undefined;
}

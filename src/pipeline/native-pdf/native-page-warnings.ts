import { type NormalizedPage, unsupportedForm1099MiscBoxWarnings, verifyLotRowChecksums, verifyW2Identities } from "../../ai/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { crossfootBoxes } from "../crossfoot.js";
import { needsStateReview } from "./native-state-rows.js";
import { otherLocal, pageHasGenericSection125Box14 } from "./native-w2-records.js";

interface NativePageWarning {
  code:
    | "box_total_mismatch"
    | "empty_read"
    | "w2_identity"
    | "broker_summary_unapplied"
    | "w2_local_withholding"
    | "w2_multi_state"
    | "w2_generic_section_125"
    | "form_1099_multi_state"
    | "unsupported_1099_misc_box";
  message: string;
  path?: string;
}

function collectBoxConsistencyWarnings(page: NormalizedPage): string[] {
  const out = new Set<string>();
  const add = (cond: boolean, detail: string) => {
    if (cond) out.add(`${detail}. Verify the printed boxes.`);
  };
  const gt = (a: number | undefined, b: number | undefined, detail: string) => add((a ?? 0) > (b ?? 0), detail);
  const missing = (...vals: (number | undefined)[]) => vals.every((v) => v === undefined);
  for (const r of page.form1099Ints ?? []) {
    if (r.voided) continue;
    gt(
      r.box9PrivateActivityBondInterestCents,
      r.box8TaxExemptInterestCents,
      "1099-INT private activity bond interest exceeds tax-exempt interest",
    );
    const noAnchor = missing(r.box1InterestCents, r.box3UsTreasuryInterestCents, r.box8TaxExemptInterestCents);
    add(
      noAnchor && ((r.box2EarlyWithdrawalPenaltyCents ?? 0) > 0 || (r.box6ForeignTaxPaidCents ?? 0) > 0),
      "1099-INT secondary box amounts were reported without an anchor interest amount",
    );
  }
  for (const r of page.form1099Divs ?? []) {
    if (r.voided) continue;
    gt(r.box5Section199aDividendsCents, r.box1aOrdinaryDividendsCents, "1099-DIV Section 199A dividends exceed ordinary dividends");
    gt(
      r.box2bUnrecap1250GainCents,
      r.box2aCapitalGainDistributionsCents,
      "1099-DIV unrecaptured section 1250 gain exceeds capital gain distributions",
    );
    gt(
      r.box13SpecifiedPrivateActivityBondInterestCents,
      r.box12ExemptInterestDividendsCents,
      "1099-DIV private activity bond interest exceeds exempt-interest dividends",
    );
    const noAnchor = missing(
      r.box1aOrdinaryDividendsCents,
      r.box2aCapitalGainDistributionsCents,
      r.box3NondividendDistributionsCents,
      r.box12ExemptInterestDividendsCents,
    );
    add(
      noAnchor && ((r.box7ForeignTaxPaidCents ?? 0) > 0 || (r.box5Section199aDividendsCents ?? 0) > 0),
      "1099-DIV secondary box amounts were reported without an anchor distribution amount",
    );
  }
  for (const r of page.form1099Necs ?? []) {
    if (!r.voided)
      gt(
        r.box4FedWithheldCents,
        r.box1NonemployeeCompCents,
        "1099-NEC federal withholding exceeds Box 1 nonemployee compensation; income in other boxes is not imported",
      );
  }
  for (const r of page.form1099Miscs ?? []) {
    if (r.voided) continue;
    const gross = sumSafeCents([
      r.box1RentsCents ?? 0,
      r.box2RoyaltiesCents ?? 0,
      r.box3OtherIncomeCents ?? 0,
      r.box5FishingBoatProceedsCents ?? 0,
      r.box6MedicalHealthCarePaymentsCents ?? 0,
      r.box8SubstitutePaymentsCents ?? 0,
    ]);
    gt(
      r.box4FedWithheldCents,
      gross,
      "1099-MISC federal withholding exceeds income in Boxes 1, 2, 3, 5, 6, and 8; income in other boxes is not imported",
    );
  }
  return [...out];
}

export function collectNativePageWarnings(
  page: NormalizedPage,
  taxYear: number,
  options?: { roundedRows?: ReadonlySet<object>; skipLotChecksums?: boolean; appliedSummaries?: ReadonlySet<object> },
): NativePageWarning[] {
  const warnings: NativePageWarning[] = [];
  if (!options?.skipLotChecksums) {
    const rows = (page.capitalLots ?? []).filter((row) => !row.voided && !options?.roundedRows?.has(row));
    if (verifyLotRowChecksums(rows).failingIndices.length > 0) {
      warnings.push({
        code: "box_total_mismatch",
        message: "Printed gain or loss disagrees with sale amounts. Verify the affected lots.",
        path: "capitalLots",
      });
    }
  }
  for (const issue of crossfootBoxes(page)) {
    warnings.push({ code: "box_total_mismatch", ...issue });
  }
  for (const message of collectBoxConsistencyWarnings(page)) warnings.push({ code: "box_total_mismatch", message });
  for (const warning of verifyW2Identities(page.w2s ?? [], taxYear)) {
    warnings.push({ code: "w2_identity", message: warning.message, path: `w2s[${warning.index}]` });
  }
  if (
    page.form1099BSummaries?.some(
      (row) => !row.voided && (row.marketDiscountCents || (row.fedWithheldCents && !options?.appliedSummaries?.has(row))),
    ) ||
    page.capitalLots?.some((row) => !row.voided && row.marketDiscountCents)
  ) {
    warnings.push({
      code: "broker_summary_unapplied",
      message: "A broker summary or sale detail reports market discount or withholding that needs manual review.",
    });
  }
  if (page.w2s?.some((row) => !row.voided && (row.states?.length ?? 0) > 1)) {
    warnings.push({
      code: "w2_multi_state",
      message: "A W-2 shows multiple state rows or conflicting state entries. Verify state wages and withholding.",
    });
  }
  if (page.w2s?.some((r) => !r.voided && otherLocal(r) > 0))
    warnings.push({
      code: "w2_local_withholding",
      message: "Other W-2 local withholding is included for Schedule A. Verify locality and state credit, especially for multiple states.",
    });
  if (pageHasGenericSection125Box14(page)) {
    warnings.push({
      code: "w2_generic_section_125",
      message:
        "A W-2 Box 14 reports a generic Section 125 amount (code 125 or IRC125). Confirm NYC flexible benefits program participation before treating any of it as a New York addition; it was not added to New York pretax wages automatically.",
    });
  }
  for (const r of page.form1099Miscs ?? []) {
    if (r.voided) continue;
    for (const message of unsupportedForm1099MiscBoxWarnings(r)) {
      warnings.push({ code: "unsupported_1099_misc_box", message });
    }
  }
  const multiStateForms: ReadonlyArray<readonly [string, ReadonlyArray<Parameters<typeof needsStateReview>[0]> | undefined]> = [
    ["Form 1099-B", page.capitalLots],
    ["Form 1099-B", page.form1099BSummaries],
    ["Form 1099-INT", page.form1099Ints],
    ["Form 1099-DIV", page.form1099Divs],
    ["Form 1099-R", page.form1099Rs],
    ["Form 1099-NEC", page.form1099Necs],
    ["Form 1099-MISC", page.form1099Miscs],
    ["Form 1099-G", page.form1099Gs],
    ["Form 1099-K", page.form1099Ks],
    ["Form W-2G", page.formW2Gs],
  ];
  for (const [label, rows] of multiStateForms) {
    if (rows?.some((row) => !row.voided && needsStateReview(row))) {
      warnings.push({
        code: "form_1099_multi_state",
        message: `A ${label} shows multiple state rows or conflicting state entries. Verify withholding for each state.`,
      });
    }
  }
  return warnings;
}

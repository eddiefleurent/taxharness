import { lotFormName } from "../../tax/core/capital-lot-withholding.js";
import { includedSsa1099s, miscOwner } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { FilingStateCode } from "../../tax/states/client.js";
import { hasOfficialAcroFormTemplates } from "../acroform-years.js";
import { isScheduleDTriggered, scheduleDForm8949Lots } from "../federal/capital-form-amounts.js";
import { type AttachableFederalFormKey, FEDERAL_ATTACHMENT_ORDER, isCoreAttachedFormKey } from "../federal/irs-attachment-order.js";
import { CORE_FORM_LABELS, SUPPORTING_FORMS, triggeredSupportingForms } from "../federal/supporting-forms.js";
import { type PlannedStatePdfMetadata, planStatePdfExportMetadata } from "../states/state-pdf-plan.js";
import { stateScheduleAttachments } from "../states/state-schedule-attachments.js";

const SCHEDULE_B_THRESHOLD_CENTS = 150_000;
const FORM_8283_SECTION_B_THRESHOLD_CENTS = 500_000;

function form8283AppraisalAttachment(result: TaxCalculationResult): string | undefined {
  const { federal } = result;
  const scheduleA = federal.scheduleA;
  if (federal.deductionUsed !== "itemized" || !scheduleA) return undefined;
  const totalNonCashCents = sumSafeCents([
    scheduleA.charitableNonCashDeductibleCents,
    scheduleA.charitableNonCashCarryoverOutCents,
    scheduleA.charitableConservationDeductibleCents,
    scheduleA.charitableConservationCarryoverOutCents,
  ]);
  const hasAppraisalWarning = result.warnings.some((w) => w.code === "CHARITABLE_FORM_8283_APPRAISAL_REVIEW");
  if (hasAppraisalWarning || totalNonCashCents > FORM_8283_SECTION_B_THRESHOLD_CENTS) {
    return "Form 8283 Section B qualified appraisal (attach signed appraisal and Parts IV–V signatures — non-cash charitable gifts exceed $5,000)";
  }
  return undefined;
}

function matchesStateCode(raw: string | undefined, code: FilingStateCode): boolean {
  return (raw ?? "").trim().toUpperCase() === code;
}

function hasStateWithholdingEntry(
  entries: readonly { state: string; withheldCents: number }[] | undefined,
  code: FilingStateCode,
): boolean {
  return (entries ?? []).some((entry) => matchesStateCode(entry.state, code) && entry.withheldCents > 0);
}

function federalWithholdingAttachments(input: TaxReturnInput, includesSpouse: boolean): string[] {
  const attachments: string[] = [];
  const filterOwner = <T extends { owner?: string }>(items: readonly T[]): T[] =>
    includesSpouse ? [...items] : items.filter((item) => item.owner !== "spouse");

  const includedW2s = filterOwner(input.w2s);
  if (includedW2s.length > 0) {
    attachments.push("W-2 Copy B (attach to front of Form 1040)");
  }
  if (filterOwner(input.form1099Rs).some((form) => form.box4FedWithheldCents > 0)) {
    attachments.push("Form 1099-R (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  if (filterOwner(input.form1099Ints).some((form) => form.box4FedWithheldCents > 0)) {
    attachments.push("Form 1099-INT (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  if (filterOwner(input.form1099Divs).some((form) => form.box4FedWithheldCents > 0)) {
    attachments.push("Form 1099-DIV (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  if (filterOwner(input.form1099Gs).some((form) => form.box4FederalWithholdingCents > 0)) {
    attachments.push("Form 1099-G (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  if (filterOwner(input.form1099Ks).some((form) => form.box4FederalWithholdingCents > 0)) {
    attachments.push("Form 1099-K (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  if (filterOwner(input.formW2Gs).some((form) => form.box4FederalWithholdingCents > 0)) {
    attachments.push("Form W-2G (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  if (includedSsa1099s(input.ssa1099s, includesSpouse).some((form) => form.box6FederalTaxWithheldCents > 0)) {
    attachments.push("Form SSA-1099 (attach to front of Form 1040 — federal tax withheld in Box 6)");
  }
  if (filterOwner(input.form1099Necs).some((form) => form.box4FedWithheldCents > 0)) {
    attachments.push("Form 1099-NEC (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  const includedMiscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((form) => miscOwner(form, input) !== "spouse");
  if (includedMiscs.some((form) => form.box4FedWithheldCents > 0)) {
    attachments.push("Form 1099-MISC (attach to front of Form 1040 — federal tax withheld in Box 4)");
  }
  for (const form of ["1099-B", "1099-DA"] as const) {
    if (filterOwner(input.capitalLots).some((lot) => lotFormName(lot) === form && (lot.box4FedWithheldCents ?? 0) > 0)) {
      attachments.push(`Form ${form} (attach to front of Form 1040 — federal tax withheld in Box 4)`);
    }
  }
  return attachments;
}

function isScheduleBTriggered(result: TaxCalculationResult): boolean {
  const { federal } = result;
  const appliedExclusionCents = federal.form8815?.appliedExclusionCents ?? 0;
  const grossInterestCents = sumSafeCents([federal.taxableInterestCents, appliedExclusionCents]);
  const foreignScheduleB = federal.foreignAssets?.scheduleB;
  return (
    grossInterestCents > SCHEDULE_B_THRESHOLD_CENTS ||
    federal.ordinaryDividendsCents > SCHEDULE_B_THRESHOLD_CENTS ||
    appliedExclusionCents > 0 ||
    foreignScheduleB?.line7aAccount === true ||
    foreignScheduleB?.line8ForeignTrust === true
  );
}

function activeFederalFormKeys(input: TaxReturnInput, result: TaxCalculationResult): Set<AttachableFederalFormKey> {
  const active = new Set<AttachableFederalFormKey>(
    triggeredSupportingForms(input, result, { parsedInput: input, includeUnsupportedYears: true }),
  );
  if (isScheduleBTriggered(result)) active.add("f1040sb");
  if (isScheduleDTriggered(input, result)) active.add("f1040sd");
  if (scheduleDForm8949Lots(input, result.federal).length > 0) active.add("f8949");
  if (result.federal.dependentCredits.schedule8812) active.add("f1040s8");
  return active;
}

function formatStateFormLabel(plan: PlannedStatePdfMetadata): string {
  const normalized = plan.formName.trim();
  const upper = normalized.toUpperCase();
  return upper.startsWith(plan.code) ? normalized : `${plan.code} ${normalized}`;
}

function stateReturnAttachment(plan: PlannedStatePdfMetadata, taxYear: number, paperSupported: boolean): string {
  const label = formatStateFormLabel(plan);
  if (!paperSupported) {
    return `${label} (complete and attach manually — official PDF packet not bundled for ${taxYear})`;
  }
  if (plan.tier === "official") {
    return `${label} (included in ${plan.code} state packet)`;
  }
  if (plan.acroformUnavailableReason) {
    return `${label} (worksheet fallback — ${plan.acroformUnavailableReason})`;
  }
  return `${label} (filing worksheet included — transfer to official ${plan.code} return before mailing)`;
}

function stateWithholdingAttachments(
  input: TaxReturnInput,
  reportedW2s: TaxReturnInput["w2s"],
  code: FilingStateCode,
  includesSpouse: boolean,
): string[] {
  const attachments: string[] = [];
  const filterOwner = <T extends { owner?: string }>(items: readonly T[]): T[] =>
    includesSpouse ? [...items] : items.filter((item) => item.owner !== "spouse");

  const hasW2StateCopy = filterOwner(reportedW2s).some(
    (w2) =>
      (matchesStateCode(w2.state, code) && (w2.box17StateWithheldCents > 0 || w2.box16StateWagesCents > 0)) ||
      hasStateWithholdingEntry(w2.additionalStates, code),
  );
  if (hasW2StateCopy) {
    attachments.push(`${code} state withholding: W-2 Copy 2 (attach to ${code} return)`);
  }

  const check1099State = <T extends { state?: string; additionalStates?: readonly { state: string; withheldCents: number }[] }>(
    items: readonly T[],
    withheldCents: (item: T) => number,
    formLabel: string,
  ): void => {
    const hasMatch = items.some(
      (item) => (matchesStateCode(item.state, code) && withheldCents(item) > 0) || hasStateWithholdingEntry(item.additionalStates, code),
    );
    if (hasMatch) {
      attachments.push(`${code} state withholding: ${formLabel} (attach to ${code} return)`);
    }
  };

  check1099State(filterOwner(input.form1099Rs), (form) => form.stateWithheldCents ?? 0, "Form 1099-R");
  check1099State(filterOwner(input.form1099Ints), (form) => form.box17StateWithholdingCents ?? 0, "Form 1099-INT");
  check1099State(filterOwner(input.form1099Divs), (form) => form.box16StateWithholdingCents ?? 0, "Form 1099-DIV");
  check1099State(filterOwner(input.form1099Gs), (form) => form.box11StateWithholdingCents, "Form 1099-G");
  check1099State(filterOwner(input.form1099Ks), (form) => form.box8StateWithholdingCents, "Form 1099-K");
  check1099State(filterOwner(input.formW2Gs), (form) => form.box15StateWithholdingCents, "Form W-2G");
  check1099State(filterOwner(input.form1099Necs), (form) => form.stateWithheldCents ?? 0, "Form 1099-NEC");
  const includedMiscs = includesSpouse ? input.form1099Miscs : input.form1099Miscs.filter((form) => miscOwner(form, input) !== "spouse");
  check1099State(includedMiscs, (form) => form.stateWithheldCents ?? 0, "Form 1099-MISC");
  for (const form of ["1099-B", "1099-DA"] as const) {
    const lots = filterOwner(input.capitalLots).filter((lot) => lotFormName(lot) === form);
    check1099State(lots, (lot) => lot.box16StateWithholdingCents ?? 0, `Form ${form}`);
  }

  return attachments;
}

export function buildPaperPacketAttachments(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  reportedW2s: TaxReturnInput["w2s"] = input.w2s,
): string[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const paperSupported = hasOfficialAcroFormTemplates(input.taxYear);
  const attachments = federalWithholdingAttachments(input, includesSpouse);

  const activeKeys = activeFederalFormKeys(input, result);
  for (const key of FEDERAL_ATTACHMENT_ORDER) {
    if (!activeKeys.has(key)) continue;
    const label = isCoreAttachedFormKey(key) ? CORE_FORM_LABELS[key] : SUPPORTING_FORMS[key].label;
    attachments.push(
      paperSupported
        ? `${label} (included in Federal packet)`
        : `${label} (complete and attach manually — official PDF packet not bundled for ${input.taxYear})`,
    );
  }
  const form8283Step = form8283AppraisalAttachment(result);
  if (form8283Step) {
    attachments.push(form8283Step);
  }

  for (const statePlan of planStatePdfExportMetadata(input, result)) {
    attachments.push(stateReturnAttachment(statePlan, input.taxYear, paperSupported));
    attachments.push(...stateScheduleAttachments(statePlan.stateReturn, input).map((item) => item.message));
    attachments.push(...stateWithholdingAttachments(input, reportedW2s, statePlan.code, includesSpouse));
  }

  return attachments;
}

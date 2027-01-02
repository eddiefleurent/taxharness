import { normalizeStatutoryEmployeeW2s } from "../../tax/core/index.js";
import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../tax/core/schemas.js";
import { normalizeMarketplaceDraft } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import {
  txf1099GStateRefundNotice,
  txfScheduleCAdjustments,
  txfScheduleEWithDepreciation,
  txfTaxableStateRefundCents,
} from "../federal/txf-deductions.js";
import { classifyTxfScheduleACoverage, type TxfScheduleAUncoveredItem } from "../federal/txf-schedule-a.js";
import { txfScheduleCManualEntryNotices } from "../federal/txf-schedule-c.js";
import { txfScheduleEEntries } from "../federal/txf-schedule-e.js";
import { buildTxfUnexportedManifest, type TxfUnexportedDescriptor } from "../federal/txf-unexported.js";
import { expandExportInput } from "../parse-export-input.js";
import { buildCategorizedTxfRecordsFromExpanded, type TxfCategoryId } from "../txf/txf-records.js";
import { detectTxfCoverageModifiers, txfModifierManualEntryNotices } from "./filing-plan-txf-modifiers.js";

export type { TxfCategoryId } from "../txf/txf-records.js";

export interface TxfCoverage {
  hasRecords: boolean;
  categories: TxfCategoryId[];
  formLabels: string[];
  coveredFormStepKeys: string[];
  manualEntryNotices: string[];
  unexportedItems?: readonly TxfUnexportedDescriptor[];
  uncoveredScheduleAItems?: readonly TxfScheduleAUncoveredItem[];
}

const TXF_CATEGORY_ORDER: readonly TxfCategoryId[] = [
  "w2",
  "form_1099_int",
  "form_1099_div",
  "form_8949",
  "form_1099_r",
  "form_1099_nec",
  "schedule_c",
  "schedule_a",
  "schedule_e",
  "k1",
  "form_1099_g",
  "form_1099_misc",
  "ssa_1099",
  "form_1098_e",
];

const TXF_CATEGORY_LABELS: Readonly<Record<TxfCategoryId, string>> = {
  w2: "W-2",
  form_1099_int: "1099-INT",
  form_1099_div: "1099-DIV",
  form_8949: "Form 8949",
  form_1099_r: "1099-R",
  form_1099_nec: "1099-NEC",
  schedule_c: "Schedule C",
  schedule_a: "Schedule A",
  schedule_e: "Schedule E",
  k1: "K-1",
  form_1099_g: "1099-G",
  form_1099_misc: "1099-MISC",
  ssa_1099: "SSA-1099",
  form_1098_e: "1098-E",
};

const TXF_FALLBACK_KEYS: readonly (keyof TaxReturnInputDraft)[] = [
  "qualifyingSurvivingSpouse",
  "roundingMode",
  "w2s",
  "form1099Ints",
  "form1099Divs",
  "capitalLots",
  "capitalAcquisitions",
  "carryoverLedger",
  "form1099Rs",
  "form1099Necs",
  "scheduleCOwner",
  "scheduleCNetProfitCents",
  "scheduleCExpensesCents",
  "spouseScheduleCNetProfitCents",
  "scheduleCBusinesses",
  "oilGasBreaks",
  "scheduleA",
  "itemizedDeductionsCents",
  "form1098s",
  "investmentInterestExpenseCents",
  "priorYearInvestmentInterestCarryforwardCents",
  "qualifiedDisasterLossCents",
  "form4684",
  "form2106",
  "irc1341Repayment",
  "scheduleEOrdinaryIncomeCents",
  "scheduleEProperties",
  "passiveActivities",
  "k1s",
  "scheduleK1s",
  "k1ShortTermCapitalGainCents",
  "k1LongTermCapitalGainCents",
  "form1099Gs",
  "priorYearItemizedDeductions",
  "priorYearSaltPaidCents",
  "priorYearSaltCapCents",
  "priorYearItemizedExcessOverStandardCents",
  "priorYearStateRefundWorksheet",
  "form1099Miscs",
  "ssa1099s",
  "form1098Es",
  "form8606",
  "spouseForm8606",
  "qcd",
  "primaryAge",
  "spouseAge",
  "formW2Gs",
  "gamblingWinningsCents",
  "form1099Ks",
  "form1099SAs",
  "form1099Qs",
  "form4797Section1231GainCents",
  "seHealthInsurance",
  "seRetirement",
  "iraDeduction",
  "educatorExpenses",
  "studentLoanInterest",
  "scheduleF",
  "traderMtm",
  "obbbDeductions",
];

function safePositiveCents(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

function sanitizePartialForm1098s(forms: TaxReturnInputDraft["form1098s"]): unknown {
  if (!Array.isArray(forms)) return undefined;
  return forms.map((form, index) => ({
    ...form,
    id: typeof form?.id === "string" && form.id.length > 0 ? form.id : `f1098-${index + 1}`,
    lender: typeof form?.lender === "string" && form.lender.trim().length > 0 ? form.lender : "Mortgage Lender",
    box1MortgageInterestCents: safePositiveCents(form?.box1MortgageInterestCents),
    box2OutstandingPrincipalCents: safePositiveCents(form?.box2OutstandingPrincipalCents),
    box5MortgageInsurancePremiumsCents: safePositiveCents(form?.box5MortgageInsurancePremiumsCents),
    box6PointsPaidCents: safePositiveCents(form?.box6PointsPaidCents),
    box10PropertyTaxesCents: safePositiveCents(form?.box10PropertyTaxesCents),
  }));
}

function resolveExpandedInput(
  input: TaxReturnInputDraft,
  preParsedInput?: TaxReturnInput,
): { unexpanded: TaxReturnInput; expanded: TaxReturnInput } | null {
  if (preParsedInput) return { unexpanded: preParsedInput, expanded: preParsedInput };
  const normalized = normalizeMarketplaceDraft(input);
  const direct = TaxReturnInputSchema.safeParse(normalized);
  if (direct.success) return { unexpanded: direct.data, expanded: expandExportInput(direct.data) };

  const baseRaw: Record<string, unknown> = { taxYear: input.taxYear, filingStatus: input.filingStatus ?? "mfj" };
  const baseParsed = TaxReturnInputSchema.safeParse(baseRaw);
  if (!baseParsed.success) return null;

  let acc = baseRaw;
  let valid = baseParsed.data;
  for (const key of TXF_FALLBACK_KEYS) {
    const rawValue = key === "form1098s" ? sanitizePartialForm1098s(input.form1098s) : input[key];
    if (rawValue === undefined) continue;
    const candidate = { ...acc, [key]: rawValue };
    const attempt = TaxReturnInputSchema.safeParse(candidate);
    if (attempt.success) {
      acc = candidate;
      valid = attempt.data;
      continue;
    }
    if (Array.isArray(rawValue)) {
      const validItems = rawValue.filter((item) => TaxReturnInputSchema.safeParse({ ...acc, [key]: [item] }).success);
      if (validItems.length > 0) {
        const filteredCandidate = { ...acc, [key]: validItems };
        const filteredAttempt = TaxReturnInputSchema.safeParse(filteredCandidate);
        if (filteredAttempt.success) {
          acc = filteredCandidate;
          valid = filteredAttempt.data;
        }
      }
    }
  }
  return { unexpanded: valid, expanded: expandExportInput(valid) };
}

export function describeTxfCoverage(
  input: TaxReturnInputDraft,
  result?: TaxCalculationResult,
  preParsedInput?: TaxReturnInput,
): TxfCoverage {
  const resolved = resolveExpandedInput(input, preParsedInput);
  if (!resolved) {
    return { hasRecords: false, categories: [], formLabels: [], coveredFormStepKeys: [], manualEntryNotices: [], unexportedItems: [] };
  }
  const expandedInput = resolved.expanded;

  const params = taxParamsFor(input.taxYear, input.filingStatus ?? "mfj", input.qualifyingSurvivingSpouse === true);
  const includesSpouse = params.includesSpouseWages;
  const normalizedW2s = normalizeStatutoryEmployeeW2s(input, includesSpouse);
  const includedByOwner = <T extends { owner?: string }>(forms: readonly T[] | undefined): T[] =>
    includesSpouse ? [...(forms ?? [])] : (forms ?? []).filter((form) => form.owner !== "spouse");

  const recordsByCategory = buildCategorizedTxfRecordsFromExpanded(expandedInput, result);
  const categories = TXF_CATEGORY_ORDER.filter((id) => recordsByCategory[id].length > 0);
  const formLabels = categories.map((id) => TXF_CATEGORY_LABELS[id]);

  const has1099R = recordsByCategory.form_1099_r.length > 0;
  const has1099Nec = recordsByCategory.form_1099_nec.length > 0;
  const has1099Misc = recordsByCategory.form_1099_misc.length > 0;
  const hasScheduleA = recordsByCategory.schedule_a.length > 0;
  const hasScheduleE = recordsByCategory.schedule_e.length > 0;
  const hasK1 = recordsByCategory.k1.length > 0;

  const scheduleCAdjustments = txfScheduleCAdjustments(result, includesSpouse);
  const scheduleACoverage = classifyTxfScheduleACoverage(expandedInput, result);
  const hydratedScheduleE = txfScheduleEWithDepreciation(expandedInput, result);
  const scheduleEEntries = txfScheduleEEntries(hydratedScheduleE.properties, result?.federal.roundingMode ?? expandedInput.roundingMode);

  const modifiers = detectTxfCoverageModifiers(resolved.unexpanded, expandedInput, includesSpouse, result);
  const coveredFormStepKeys: string[] = [];
  if (has1099R && !modifiers.has1099RModifier) coveredFormStepKeys.push("form-1099-r");
  if (has1099Nec) coveredFormStepKeys.push("form-1099-nec");
  if (has1099Misc) coveredFormStepKeys.push("form-1099-misc");
  if (hasScheduleA && scheduleACoverage.uncoveredItems.length === 0) coveredFormStepKeys.push("schedule-a");
  if (
    (hasScheduleE || hasK1) &&
    (input.passiveActivities?.length ?? 0) === 0 &&
    hydratedScheduleE.additionalRentalCents === 0 &&
    !modifiers.hasPassiveLossDisallowance
  )
    coveredFormStepKeys.push("schedule-e");

  const manualEntryNotices: string[] = [];
  const includedRawW2s = includedByOwner(input.w2s);
  const includedNormalizedW2s = includedByOwner(normalizedW2s.w2s);
  const movedStatutoryW2Cents = sumSafeCents(
    includedRawW2s.map((w2, index) =>
      w2.box1WagesCents > 0 && includedNormalizedW2s[index]?.box1WagesCents === 0 ? w2.box1WagesCents : 0,
    ),
  );
  if (movedStatutoryW2Cents > 0) {
    manualEntryNotices.push(
      `Statutory employee W-2 Box 1 wages (${formatUsd(movedStatutoryW2Cents)}) are omitted from TXF W-2 wages and reported on Schedule C; verify the W-2 Box 13 statutory employee checkbox and Schedule C statutory employee indicator in desktop tax software.`,
    );
  }
  const includedDivs = includedByOwner(input.form1099Divs);
  const divSection199aCents = sumSafeCents(includedDivs.map((form) => Math.max(0, form.section199aDividendsCents ?? 0)));
  if (divSection199aCents > 0) {
    manualEntryNotices.push(
      `1099-DIV Box 5 Section 199A dividends (${formatUsd(divSection199aCents)}) are not supported by TXF V042; enter Box 5 manually in desktop tax software to claim the Section 199A QBI REIT dividend deduction.`,
    );
  }
  const includedScheduleK1s = includedByOwner(input.scheduleK1s);
  const k1ReitDividendsCents = sumSafeCents(includedScheduleK1s.map((k1) => Math.max(0, k1.qbiReitDividendsCents ?? 0)));
  if (k1ReitDividendsCents > 0) {
    manualEntryNotices.push(
      `Schedule K-1 Section 199A qualified REIT dividends (${formatUsd(k1ReitDividendsCents)}) are not supported by TXF V042; enter them manually from Schedule K-1 on Form 8995 / 8995-A in desktop tax software.`,
    );
  }
  const includedK1s = includedByOwner(input.k1s);
  const hasK1Qbi =
    includedScheduleK1s.some(
      (k1) =>
        (k1.qbiIncomeCents ?? 0) !== 0 || (k1.qbiW2WagesCents ?? 0) > 0 || (k1.qbiUbiaCents ?? 0) > 0 || (k1.qbiPtpIncomeCents ?? 0) !== 0,
    ) ||
    includedK1s.some(
      (k1) => (k1.qbi?.qbiCents ?? 0) !== 0 || (k1.qbi?.ptpCents ?? 0) !== 0 || (k1.qbiW2WagesCents ?? 0) > 0 || (k1.qbiUbiaCents ?? 0) > 0,
    );
  if (hasK1Qbi) {
    manualEntryNotices.push(
      "Schedule K-1 Section 199A QBI statement items (QBI income, W-2 wages, UBIA, and PTP income) are not supported by TXF V042; enter K-1 Section 199A amounts manually in desktop tax software on Form 8995 / 8995-A.",
    );
  }
  manualEntryNotices.push(...txfModifierManualEntryNotices(modifiers, { has1099R, hasScheduleEOrK1: hasScheduleE || hasK1 }));
  const included1099Gs = includedByOwner(input.form1099Gs);
  const raw1099GStateRefundCents = sumSafeCents(included1099Gs.map((form) => Math.max(0, form.box2StateLocalRefundCents ?? 0)));
  const taxable1099GStateRefundCents = txfTaxableStateRefundCents(expandedInput, result);
  const stateRefundNotice = txf1099GStateRefundNotice(input, raw1099GStateRefundCents, taxable1099GStateRefundCents);
  if (stateRefundNotice) {
    manualEntryNotices.push(stateRefundNotice);
  }
  if (scheduleEEntries.some((entry) => entry.excluded)) {
    manualEntryNotices.push(
      "Schedule E properties excluded under IRC Section 280A (Masters 14-day rule or 0 fair rental days) are omitted from TXF; verify excluded rental activity is not re-entered in desktop tax software.",
    );
  }
  if (scheduleEEntries.some((entry) => !entry.excluded && entry.amounts.section280aApplicable)) {
    manualEntryNotices.push(
      "Schedule E mixed-use vacation home expenses reflect IRC Section 280A(c)(5) day-ratio allocation and gross-rent caps in TXF; verify personal-use days, rental days, and any Section 280A carryover in desktop tax software.",
    );
  }
  const form1098s = input.form1098s ?? [];
  if (form1098s.length > 0) {
    const box5PmiCents = sumSafeCents(form1098s.map((f) => safePositiveCents(f.box5MortgageInsurancePremiumsCents)));
    const sumBox2PrincipalCents = sumSafeCents(form1098s.map((f) => safePositiveCents(f.box2OutstandingPrincipalCents)));
    const hasSplitBalance =
      input.scheduleA?.mortgagePreDec2017AverageBalanceCents !== undefined ||
      input.scheduleA?.mortgagePostDec2017AverageBalanceCents !== undefined;
    const explicitBalanceCents = hasSplitBalance
      ? sumSafeCents([
          safePositiveCents(input.scheduleA?.mortgagePreDec2017AverageBalanceCents),
          safePositiveCents(input.scheduleA?.mortgagePostDec2017AverageBalanceCents),
        ])
      : safePositiveCents(input.scheduleA?.mortgageAverageBalanceCents);
    const hasExplicitBalance = hasSplitBalance || explicitBalanceCents > 0;
    const effectiveBalanceCents = hasExplicitBalance ? explicitBalanceCents : sumBox2PrincipalCents;
    const scheduleAResult = result?.federal.scheduleA;
    const debtLimitCents = scheduleAResult?.mortgageDebtLimitCents ?? params.federal.mortgageDebtLimitCents;
    const debtLimitProrated =
      scheduleAResult !== undefined &&
      scheduleAResult.mortgageInterestDisallowedCents > scheduleAResult.mortgageInterestCreditReductionCents;
    const details: string[] = [];
    if (box5PmiCents > 0) {
      details.push(`Box 5 mortgage insurance premiums (${formatUsd(box5PmiCents)})`);
    }
    const balanceLabel = hasExplicitBalance ? "Schedule A average mortgage balance" : "Form 1098 Box 2 outstanding principal";
    if (effectiveBalanceCents > debtLimitCents) {
      const multiFormNote =
        !hasExplicitBalance && form1098s.length > 1 ? " across multiple Forms 1098 (confirm average balance if refinanced)" : "";
      details.push(
        `${balanceLabel} (${formatUsd(effectiveBalanceCents)}) above the ${formatUsd(debtLimitCents)} debt limit${multiFormNote}`,
      );
    } else if (debtLimitProrated) {
      details.push(
        `mortgage interest limited by the ${formatUsd(debtLimitCents)} mortgage debt cap (${balanceLabel} ${formatUsd(effectiveBalanceCents)})`,
      );
    }
    if (details.length > 0) {
      manualEntryNotices.push(
        `Form 1098 includes ${details.join(" and ")}, which TXF V042 N283 does not carry (N283 carries only gross mortgage interest and points); verify mortgage interest limitations and enter Box 2 / Box 5 details manually in desktop tax software.`,
      );
    }
  }

  if (hydratedScheduleE.additionalRentalCents < 0) {
    manualEntryNotices.push(
      `Form 4562 Schedule E depreciation (${formatUsd(Math.abs(hydratedScheduleE.additionalRentalCents))}) could not be attached to a Schedule E rental property in TXF; enter it manually on Schedule E and Form 4562 in desktop tax software.`,
    );
  }
  const hasScheduleCForm4562 = scheduleCAdjustments.primaryDepreciationCents > 0 || scheduleCAdjustments.spouseDepreciationCents > 0;
  const hasScheduleCForm8829 = scheduleCAdjustments.primaryHomeOfficeCents > 0 || scheduleCAdjustments.spouseHomeOfficeCents > 0;
  const hasAttachedScheduleEForm4562 =
    (result?.federal.form4562?.scheduleEDepreciationCents ?? 0) > 0 && hydratedScheduleE.additionalRentalCents === 0;
  if (hasScheduleCForm4562 || hasScheduleCForm8829 || hasAttachedScheduleEForm4562) {
    const parts: string[] = [];
    if (hasScheduleCForm4562 || hasAttachedScheduleEForm4562) parts.push("Form 4562 asset depreciation schedules");
    if (hasScheduleCForm8829) parts.push("Form 8829 home office details");
    const placement =
      hasScheduleCForm4562 || hasScheduleCForm8829
        ? " and review Schedule C Line 13 (depreciation) and Line 30 (home office) placement"
        : "";
    manualEntryNotices.push(
      `TXF carries computed deduction totals only; attach ${parts.join(" and ")}${placement} in desktop tax software.`,
    );
  }
  manualEntryNotices.push(
    ...txfScheduleCManualEntryNotices(expandedInput, includesSpouse, result?.federal.roundingMode ?? expandedInput.roundingMode, result),
  );
  manualEntryNotices.push(...scheduleACoverage.manualEntryNotices);
  const unexportedManifest = buildTxfUnexportedManifest(expandedInput, result);
  manualEntryNotices.push(...unexportedManifest.items.map((item) => item.notice));
  return {
    hasRecords: categories.length > 0,
    categories,
    formLabels,
    coveredFormStepKeys,
    manualEntryNotices,
    unexportedItems: unexportedManifest.items,
    uncoveredScheduleAItems: scheduleACoverage.uncoveredItems,
  };
}

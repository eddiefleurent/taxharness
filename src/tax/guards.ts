import { ageConsistencyWarnings } from "./age-consistency-warnings.js";
import { businessConsistencyWarnings } from "./business-consistency-warnings.js";
import type { CapitalLotContext } from "./capital-lot-context.js";
import { capitalWarnings, capitalWarningsWithContext, nondividendDistributionWarnings } from "./capital-warnings.js";
import { isGenericSection125Box14Code } from "./core/box14-ny.js";
import type { EngineWarning, WarningTargetGroup } from "./core/engine-warning.js";
import { isW2Jurisdiction, normalizeStatutoryEmployeeW2s, sumW2Box12CodeByOwner } from "./core/index.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { miscOwner, TAX_PARAMS, taxParamsFor } from "./core/params.js";
import type { TaxReturnInput, W2 } from "./core/schemas.js";
import { type AmtForm1116BasketsInputs, socialSecurityWithholdingByOwner } from "./credits.js";
import { disabilityPensionReview } from "./disability-retirement.js";
import { equityCompWarnings } from "./equity-comp-reconciler.js";
import { filingConsistencyWarnings, nonJointSpouseHsaWarnings, withRawScheduleK1sForWarnings } from "./filing-consistency-warnings.js";
import { form1099MiscBox6SeWarnings, scheduleCMiscCombinedWarnings } from "./form-1099-misc-guards.js";
import { foreignTaxCapViolations } from "./form-1116-guards.js";
import type { Form6251Result } from "./form-6251.js";
import { nonJointSpouseWarnings } from "./non-joint-spouse-guards.js";
import { hasConfirmedPriorYearStateRefundWorksheet, isMissingPriorYearSaltCapFor2026 } from "./state-tax-refund.js";
import { totalsDetailWarnings } from "./totals-detail-warnings.js";
import { w2AndWithholdingWarnings } from "./w2-withholding-warnings.js";
import type { WashSaleChainResult } from "./wash-sale-chains.js";

export type { EngineWarning };
export { foreignTaxCapViolations, normalizeStatutoryEmployeeW2s };

export function amtForm6251Warnings(
  amtCents: number,
  tentativeAmt: Form6251Result | undefined,
  amtForm1116Baskets: AmtForm1116BasketsInputs | undefined,
): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (amtCents > 0) {
    warnings.push({
      code: "AMT_FORM_6251_TRIGGERED",
      message: `Form 6251 alternative minimum tax of ${formatUsd(amtCents)} applies. Review eligible deferral items for Form 8801.`,
    });
  }
  const hasNonPassiveAmtBasket = Boolean(
    amtForm1116Baskets && (amtForm1116Baskets.general || amtForm1116Baskets.foreignBranch || amtForm1116Baskets.section951a),
  );
  const hasAmtPreferences = Boolean(
    tentativeAmt &&
      (tentativeAmt.isoBargainElementCents > 0 ||
        tentativeAmt.privateActivityBondInterestCents > 0 ||
        (tentativeAmt.qsbsAmtPreferenceCents ?? 0) > 0 ||
        (tentativeAmt.otherAmtPreferencesCents ?? 0) !== 0),
  );
  const hasPriorCarryforward = Boolean(
    amtForm1116Baskets &&
      ((amtForm1116Baskets.passive?.priorCarryforwardCents ?? 0) > 0 ||
        (amtForm1116Baskets.general?.priorCarryforwardCents ?? 0) > 0 ||
        (amtForm1116Baskets.foreignBranch?.priorCarryforwardCents ?? 0) > 0),
  );
  if (tentativeAmt && hasNonPassiveAmtBasket && (hasAmtPreferences || hasPriorCarryforward)) {
    warnings.push({
      code: "FTC_FORM_1116_AMT_NON_PASSIVE_REVIEW",
      message:
        "AMT Form 1116 was computed for non-passive foreign tax credit categories using regular foreign-source income and carryforward balances. Verify whether any AMT preferences, adjustments, or separate AMT foreign tax credit carryforwards require adjustment on Form 6251 Line 8.",
      target: { section: "review-section-advanced-forms-form1116" },
    });
  }
  return warnings;
}

function lumpSumWarnings(input: TaxReturnInput): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  if (!input.scheduleA && input.itemizedDeductionsCents > 0) {
    warnings.push({
      code: "LUMP_SUM_ITEMIZED_DEDUCTIONS",
      message: `Raw itemized deductions (${formatUsd(input.itemizedDeductionsCents)}) have no Schedule A breakdown. The SALT cap and the other Schedule A limits are not enforced.`,
      target: { section: "review-section-obbb", field: "scheduleA" },
    });
  }
  if (input.adjustmentsToIncomeCents > 0) {
    warnings.push({
      code: "LUMP_SUM_ADJUSTMENTS_TO_INCOME",
      message: `Raw adjustments to income (${formatUsd(input.adjustmentsToIncomeCents)}) have no Form 8889 or IRA breakdown. The HSA and IRA statutory caps are not enforced.`,
      target: { section: "review-section-breaks" },
    });
  }
  return warnings;
}

function socialSecurityWarnings(input: TaxReturnInput, includedW2s: W2[]): EngineWarning[] {
  const owners = socialSecurityWithholdingByOwner(includedW2s, TAX_PARAMS[input.taxYear]);
  const warnings: EngineWarning[] = owners
    .filter((o) => o.employerMustRefundCents > 0)
    .map((o) => {
      const index = input.w2s.findIndex((w) => w.owner === o.owner && w.socialSecurityTaxWithheldCents > 0);
      return {
        code: "SINGLE_EMPLOYER_EXCESS_SOCIAL_SECURITY",
        message: `${o.owner} W-2 Box 4 (${formatUsd(o.withheldCents)}) exceeds the maximum Social Security tax by ${formatUsd(o.employerMustRefundCents)} with one employer. The employer must refund the excess. No credit is taken.`,
        target: index >= 0 ? { group: "w2s", index, field: "socialSecurityTaxWithheldCents" } : { section: "review-group-w2s" },
      };
    });
  for (const owner of owners) {
    if (owner.suppressedCents <= 0) continue;
    const index = input.w2s.findIndex((w) => w.ownerUncertain && w.owner === owner.owner);
    warnings.push({
      code: "EXCESS_SOCIAL_SECURITY_UNCONFIRMED",
      message: `${owner.owner} W-2 ownership is unconfirmed. The excess Social Security credit of ${formatUsd(owner.suppressedCents)} is not claimed. Confirm w2s[i].owner and set w2s[i].ownerUncertain to false.`,
      target: index >= 0 ? { group: "w2s", index } : { section: "review-group-w2s" },
    });
  }
  input.w2s.forEach((w2, index) => {
    if (!w2.ownerUncertain) return;
    warnings.push({
      code: "W2_OWNER_UNCONFIRMED",
      message: `W-2 record ${index + 1} has unconfirmed ownership (${w2.owner}). Confirm w2s[${index}].owner and set w2s[${index}].ownerUncertain to false before claiming excess Social Security credit.`,
      target: { group: "w2s", index },
    });
  });
  return warnings;
}

function extractionFailedWarnings(input: TaxReturnInput): EngineWarning[] {
  return (input.unreadPages ?? []).map((page) => ({
    code: "EXTRACTION_FAILED",
    message:
      page.reason === "unverified_read"
        ? `Page ${page.page} of document ${page.document} was read but could not be verified.`
        : `Page ${page.page} of document ${page.document} could not be read (${page.reason}).`,
    target: { section: "review-unread-pages" },
  }));
}

function form1099StateWithholdingWarnings(input: TaxReturnInput): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const included = (owner?: string) => includesSpouse || owner !== "spouse";
  const check = (
    label: string,
    rows: readonly { state?: string; stateWithheldCents?: number; owner?: string }[],
    group: WarningTargetGroup,
  ) => {
    rows.forEach((row, index) => {
      if (!included(row.owner)) return;
      if ((row.stateWithheldCents ?? 0) > 0 && !isW2Jurisdiction(row.state)) {
        warnings.push({
          code: "FORM_1099_STATE_MISSING",
          message: `${label} record ${index + 1} has state withholding (${formatUsd(row.stateWithheldCents ?? 0)}) without a 2-letter state code. Set ${group}[${index}].state to a 2-letter state code so the withholding is credited.`,
          target: { group, index, field: "state" },
        });
      }
    });
  };
  input.form1099Gs.forEach((row, index) => {
    if (included(row.owner) && (row.box2StateLocalRefundCents ?? 0) > 0 && !hasConfirmedPriorYearStateRefundWorksheet(input)) {
      warnings.push({
        code: "FORM_1099G_STATE_REFUND_REVIEW",
        message: `Form 1099-G record ${index + 1} reports a state/local tax refund (${formatUsd(row.box2StateLocalRefundCents ?? 0)}${row.box3RefundYear ? ` for ${row.box3RefundYear}` : ""}). ${isMissingPriorYearSaltCapFor2026(input) ? "Enter priorYearSaltCapCents (your 2025 SALT cap after any OBBBA MAGI phase-down) before filing; it is not included in income automatically." : "Determine whether the refund is taxable under the tax-benefit rule before filing; it is not included in income automatically."}`,
        target: { group: "form1099Gs", index, field: "box2StateLocalRefundCents" },
      });
    }
  });
  check("Form 1099-R", input.form1099Rs, "form1099Rs");
  check("Form 1099-NEC", input.form1099Necs, "form1099Necs");
  check(
    "Form 1099-MISC",
    input.form1099Miscs.map((row) => ({ ...row, owner: miscOwner(row, input) })),
    "form1099Miscs",
  );
  check(
    "Form 1099-INT",
    input.form1099Ints.map((row) => ({ state: row.state, stateWithheldCents: row.box17StateWithholdingCents, owner: row.owner })),
    "form1099Ints",
  );
  check(
    "Form 1099-DIV",
    input.form1099Divs.map((row) => ({ state: row.state, stateWithheldCents: row.box16StateWithholdingCents, owner: row.owner })),
    "form1099Divs",
  );
  check(
    "Form 1099-G",
    input.form1099Gs.map((row) => ({ state: row.state, stateWithheldCents: row.box11StateWithholdingCents, owner: row.owner })),
    "form1099Gs",
  );
  check(
    "Form 1099-K",
    input.form1099Ks.map((row) => ({ state: row.state, stateWithheldCents: row.box8StateWithholdingCents, owner: row.owner })),
    "form1099Ks",
  );
  check(
    "Form W-2G",
    input.formW2Gs.map((row) => ({ state: row.state, stateWithheldCents: row.box15StateWithholdingCents, owner: row.owner })),
    "formW2Gs",
  );
  check(
    "Form 1099-B or 1099-DA lot",
    input.capitalLots.map((row) => ({ state: row.state, stateWithheldCents: row.box16StateWithholdingCents, owner: row.owner })),
    "capitalLots",
  );
  return warnings;
}

function nyBox14Generic125Warnings(input: TaxReturnInput): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  input.w2s.forEach((w2, index) => {
    if (input.filingStatus !== "mfj" && w2.owner === "spouse") return;
    const generic = (w2.box14Items ?? []).filter((item) => isGenericSection125Box14Code(item.code) && item.amountCents > 0);
    if (generic.length === 0) return;
    warnings.push({
      code: "NY_BOX14_GENERIC_125_REVIEW",
      message: `W-2 record ${index + 1} Box 14 reports a generic Section 125 amount (${formatUsd(sumSafeCents(generic.map((item) => item.amountCents)))}). Confirm NYC flexible benefits program participation before treating any of it as a New York addition; it is not added to New York pretax wages automatically.`,
      target: { group: "w2s", index },
    });
  });
  return warnings;
}

function form1099KClassificationWarnings(input: TaxReturnInput): EngineWarning[] {
  return input.form1099Ks.flatMap((row, index) =>
    !row.isPersonalOrNonBusiness && row.box1aGrossAmountCents > 0
      ? [
          {
            code: "FORM_1099K_CLASSIFICATION_REVIEW",
            message: `Form 1099-K record ${index + 1} reports business gross receipts (${formatUsd(row.box1aGrossAmountCents)}). Verify these are business income (not personal or non-business receipts) and that they are not already included in Schedule C net profit, because business 1099-K amounts are added to Schedule C.`,
            target: { group: "form1099Ks", index, field: "isPersonalOrNonBusiness" },
          },
        ]
      : [],
  );
}

function scheduleCNecCombinedWarnings(input: TaxReturnInput): EngineWarning[] {
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const primaryNecCents = sumSafeCents(
    input.form1099Necs.filter((f) => f.owner !== "spouse").map((f) => f.box1NonemployeeCompensationCents),
  );
  const primaryBizGrossCents = sumSafeCents(
    (input.scheduleCBusinesses ?? []).filter((b) => b.owner !== "spouse").map((b) => b.grossReceiptsCents),
  );
  const primaryEnteredCents = sumSafeCents([
    Math.max(0, input.scheduleCOwner === "primary" ? input.scheduleCNetProfitCents : 0),
    primaryBizGrossCents,
  ]);
  const spouseNecCents = joint
    ? sumSafeCents(input.form1099Necs.filter((f) => f.owner === "spouse").map((f) => f.box1NonemployeeCompensationCents))
    : 0;
  const spouseBizGrossCents = joint
    ? sumSafeCents((input.scheduleCBusinesses ?? []).filter((b) => b.owner === "spouse").map((b) => b.grossReceiptsCents))
    : 0;
  const spouseEnteredCents = joint
    ? sumSafeCents([
        Math.max(0, input.scheduleCOwner === "spouse" ? input.scheduleCNetProfitCents : 0),
        Math.max(0, input.spouseScheduleCNetProfitCents),
        spouseBizGrossCents,
      ])
    : 0;
  const overlaps: Array<{ field: string; necCents: number; baseCents: number }> = [];
  if (primaryNecCents > 0 && primaryEnteredCents > 0) {
    overlaps.push({ field: "your Schedule C net profit", necCents: primaryNecCents, baseCents: primaryEnteredCents });
  }
  if (spouseNecCents > 0 && spouseEnteredCents > 0) {
    const field = "your spouse’s Schedule C net profit";
    overlaps.push({ field, necCents: spouseNecCents, baseCents: spouseEnteredCents });
  }
  if (overlaps.length === 0) return [];
  const necCents = sumSafeCents(overlaps.map((o) => o.necCents));
  const baseCents = sumSafeCents(overlaps.map((o) => o.baseCents));
  const fields = Array.from(new Set(overlaps.map((o) => o.field))).join(" and ");
  const hasSpouseMismatch = spouseNecCents > 0 && spouseEnteredCents > 0 && input.scheduleCOwner !== "spouse";
  const expenseNote = hasSpouseMismatch
    ? "Business expenses currently apply to the primary filer. For spouse-only expenses, select your spouse as the business owner or subtract them from your spouse’s Schedule C net profit."
    : "Enter business expenses for the selected Schedule C owner.";
  return [
    {
      code: "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED",
      message: `Form 1099-NEC income (${formatUsd(necCents)}) and ${fields} (${formatUsd(baseCents)}) are added together as ${formatUsd(sumSafeCents([necCents, baseCents]))} before expenses. If the 1099-NEC income is already included in ${fields}, keep the Form 1099-NEC record (so any Box 4 withholding is preserved) and remove the duplicated amount from ${fields}; if they are separate business income streams, keep both. ${expenseNote}`,
      target: { section: "review-section-tech" },
    },
  ];
}

function scheduleCBusinessAndScalarWarnings(input: TaxReturnInput): EngineWarning[] {
  const businesses = input.scheduleCBusinesses ?? [];
  if (businesses.length === 0) return [];
  const hasPrimaryBiz = businesses.some((b) => b.owner === "primary");
  const hasSpouseBiz = businesses.some((b) => b.owner === "spouse");
  const primaryScalar = input.scheduleCOwner === "primary" && (input.scheduleCNetProfitCents !== 0 || input.scheduleCExpensesCents > 0);
  const spouseScalar =
    (input.scheduleCOwner === "spouse" && (input.scheduleCNetProfitCents !== 0 || input.scheduleCExpensesCents > 0)) ||
    input.spouseScheduleCNetProfitCents !== 0;
  if ((!hasPrimaryBiz || !primaryScalar) && (!hasSpouseBiz || !spouseScalar)) return [];
  return [
    {
      code: "SCHEDULE_C_BUSINESSES_AND_SCALAR_COMBINED",
      message:
        "Schedule C net profit includes both individual businesses and summary amounts for the same owner. Remove any summary amounts that duplicate the individual businesses.",
      target: { section: "review-section-tech" },
    },
  ];
}

function w2CodeWHsaWarnings(input: TaxReturnInput, includesSpouse: boolean): EngineWarning[] {
  return input.w2s.flatMap((w2, index) => {
    if (!includesSpouse && w2.owner === "spouse") return [];
    const codeWCents = sumW2Box12CodeByOwner([w2], w2.owner, "W");
    if (codeWCents <= 0 || input.hsa?.coverage || (w2.owner === "spouse" && input.hsa?.spouseCoverage)) return [];
    return [
      {
        code: "W2_CODE_W_HSA_COVERAGE_MISSING",
        message: `W-2 record ${index + 1} reports ${formatUsd(codeWCents)} in Box 12 Code W employer HSA contributions without HSA coverage details. Enter your HDHP coverage type and eligible months so Form 8889 applies the statutory contribution limit.`,
        target: { group: "w2s" as const, index },
      },
    ];
  });
}

export function collectWarnings(
  input: TaxReturnInput,
  includedW2s: W2[],
  includesSpouse = true,
  washSaleChain?: WashSaleChainResult,
  lotContext?: CapitalLotContext,
  rawScheduleK1s?: TaxReturnInput["scheduleK1s"],
): EngineWarning[] {
  const disability = disabilityPensionReview(input);
  const missingStateW2Index = input.w2s.findIndex((w) => w.box17StateWithheldCents > 0 && !isW2Jurisdiction(w.state));
  const spouseInput = withRawScheduleK1sForWarnings(input, rawScheduleK1s, includesSpouse);
  return [
    ...(input.carryoverLedger && !input.carryoverLedger.reviewed
      ? [
          {
            code: "CARRYOVER_REVIEW" as const,
            message:
              "Review the opening ledger against prior returns. Missing history is not confirmed zero. Check prior issuers and remaining balances.",
          },
        ]
      : []),
    ...extractionFailedWarnings(input),
    ...(disability ? [disability] : []),
    ...(lotContext
      ? capitalWarningsWithContext(lotContext, !includesSpouse, washSaleChain)
      : capitalWarnings(input.capitalLots, input.capitalAcquisitions, !includesSpouse, washSaleChain)),
    ...nondividendDistributionWarnings(input.form1099Divs, !includesSpouse),
    ...equityCompWarnings({ ...input, w2s: includedW2s }, !includesSpouse),
    ...form1099StateWithholdingWarnings(input),
    ...nyBox14Generic125Warnings(input),
    ...form1099KClassificationWarnings(input),
    ...form1099MiscBox6SeWarnings(input),
    ...scheduleCNecCombinedWarnings(input),
    ...scheduleCMiscCombinedWarnings(input),
    ...scheduleCBusinessAndScalarWarnings(input),
    ...(missingStateW2Index >= 0
      ? [
          {
            code: "W2_STATE_MISSING" as const,
            message: "Enter a valid Box 15 jurisdiction for each W-2 with state withholding.",
            target: { group: "w2s" as const, index: missingStateW2Index, field: "state" },
          },
        ]
      : []),
    ...lumpSumWarnings(input),
    ...w2CodeWHsaWarnings(input, includesSpouse),
    ...socialSecurityWarnings(input, includedW2s),
    ...nonJointSpouseWarnings(spouseInput, input.w2s.length - includedW2s.length),
    ...nonJointSpouseHsaWarnings(input),
    ...(input.qualifyingSurvivingSpouse === true && input.filingStatus !== "mfj"
      ? [
          {
            code: "QUALIFYING_SURVIVING_SPOUSE_FILING_STATUS_MISMATCH" as const,
            message: `qualifyingSurvivingSpouse is true with filingStatus "${input.filingStatus}". Qualifying Surviving Spouse (IRC section 2(a)) is only computed when filingStatus is "mfj" with qualifyingSurvivingSpouse: true. Set filingStatus to "mfj" or remove qualifyingSurvivingSpouse.`,
            target: { section: "return-filing-status" },
          },
        ]
      : []),
    ...filingConsistencyWarnings(input),
    ...ageConsistencyWarnings(input, includesSpouse),
    ...w2AndWithholdingWarnings(input, includedW2s, includesSpouse),
    ...businessConsistencyWarnings(input, includedW2s, includesSpouse),
    ...totalsDetailWarnings(input, includedW2s, includesSpouse),
    ...(input.disposedAllPassiveActivities || (input.passiveActivities ?? []).some((a) => a.disposedInFull)
      ? [
          {
            code: "PASSIVE_DISPOSITION_SECTION_469G" as const,
            message:
              "Full passive loss release under IRC section 469(g) requires disposing of your entire interest in the activity to an unrelated party in a fully taxable transaction. Confirm eligibility before filing.",
            target: { section: "review-section-tech" },
          },
        ]
      : []),
  ];
}

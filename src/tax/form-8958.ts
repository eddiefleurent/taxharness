import type { Form8958LineKey, Form8958LineResult, Form8958NamedLineKey, Form8958Result } from "./core/index.js";
import { sumSafeCents } from "./core/money.js";
import type { Form8958AllocationRow, Form8958Input, TaxReturnInput } from "./core/schemas.js";
import type { EngineWarning } from "./guards.js";
import { isCommunityPropertyMfsReturn } from "./scope-fences.js";
import { hasConfirmedPriorYearStateRefundWorksheet, taxableStateTaxRefundCents } from "./state-tax-refund.js";

export type { Form8958LineKey, Form8958LineResult, Form8958NamedLineKey, Form8958Result } from "./core/index.js";

export interface Form8958ReportedSummary {
  wagesCents: number;
  taxableInterestCents: number;
  ordinaryDividendsCents: number;
  stateTaxRefundCents: number;
  scheduleCNetProfitCents: number;
  scheduleFNetProfitCents?: number;
  allowableCapitalGainLossCents: number;
  taxableIraAndPensionCents: number;
  scheduleEOrdinaryIncomeCents: number;
  deductibleHalfSeTaxCents: number;
  seTaxCents: number;
  totalWithheldCents: number;
  otherReportedIncomeCents: number;
  totalIncomeCents: number;
}

interface LineSpec {
  readonly lineNumber: 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 | 11;
  readonly key: Form8958NamedLineKey;
  readonly defaultLabel: string;
  readonly reportedAmount: (summary: Form8958ReportedSummary) => number;
}

const FORM_8958_LINE_SPECS: readonly LineSpec[] = [
  { lineNumber: 1, key: "wages", defaultLabel: "Wages", reportedAmount: (s) => s.wagesCents },
  { lineNumber: 2, key: "interest", defaultLabel: "Interest income", reportedAmount: (s) => s.taxableInterestCents },
  { lineNumber: 3, key: "dividends", defaultLabel: "Dividends", reportedAmount: (s) => s.ordinaryDividendsCents },
  { lineNumber: 4, key: "stateTaxRefund", defaultLabel: "State income tax refund", reportedAmount: (s) => s.stateTaxRefundCents },
  {
    lineNumber: 5,
    key: "selfEmployment",
    defaultLabel: "Self-employment income",
    reportedAmount: (s) => sumSafeCents([s.scheduleCNetProfitCents, s.scheduleFNetProfitCents ?? 0]),
  },
  { lineNumber: 6, key: "capitalGains", defaultLabel: "Capital gains and losses", reportedAmount: (s) => s.allowableCapitalGainLossCents },
  { lineNumber: 7, key: "pension", defaultLabel: "Pension income", reportedAmount: (s) => s.taxableIraAndPensionCents },
  {
    lineNumber: 8,
    key: "rentsRoyalties",
    defaultLabel: "Rents, royalties, partnerships, estates, trusts",
    reportedAmount: (s) => s.scheduleEOrdinaryIncomeCents,
  },
  {
    lineNumber: 9,
    key: "seTaxDeduction",
    defaultLabel: "Deductible part of self-employment tax",
    reportedAmount: (s) => s.deductibleHalfSeTaxCents,
  },
  { lineNumber: 10, key: "seTax", defaultLabel: "Self-employment tax", reportedAmount: (s) => s.seTaxCents },
  { lineNumber: 11, key: "taxesWithheld", defaultLabel: "Taxes withheld", reportedAmount: (s) => s.totalWithheldCents },
];

function evaluateRow(
  lineNumber: Form8958LineResult["lineNumber"],
  key: Form8958LineKey,
  label: string,
  row: Pick<Form8958AllocationRow, "totalCents" | "taxpayerCents" | "spouseCents">,
): Form8958LineResult {
  const allocatedSumCents = sumSafeCents([row.taxpayerCents, row.spouseCents]);
  const discrepancyCents = sumSafeCents([allocatedSumCents, -row.totalCents]);
  return {
    lineNumber,
    key,
    label,
    totalCents: row.totalCents,
    taxpayerCents: row.taxpayerCents,
    spouseCents: row.spouseCents,
    allocatedSumCents,
    discrepancyCents,
    balanced: discrepancyCents === 0,
  };
}

function allocateCategory(form: Form8958Input, key: Form8958NamedLineKey): Form8958AllocationRow | undefined {
  const items = form.ownershipItems?.filter((item) => item.category === key);
  if (!items?.length) return undefined;
  const total = (owner: (typeof items)[number]["ownership"]) =>
    sumSafeCents(items.filter((item) => item.ownership === owner).map((item) => item.amountCents));
  const community = total("community");
  if (community && (key === "seTax" || key === "seTaxDeduction")) throw new RangeError("Self-employment tax requires separate ownership");
  const spouseHalf = Math.trunc(community / 2);
  const taxpayerCents = sumSafeCents([total("taxpayer"), community, -spouseHalf]);
  const spouseCents = sumSafeCents([total("spouse"), spouseHalf]);
  return { totalCents: sumSafeCents(items.map((item) => item.amountCents)), taxpayerCents, spouseCents };
}

export function calculateForm8958(form8958: Form8958Input, reported: Form8958ReportedSummary): Form8958Result {
  const lines: Form8958LineResult[] = [];
  const missingReportedCategories: Form8958LineKey[] = [];

  for (const spec of FORM_8958_LINE_SPECS) {
    const allocated = allocateCategory(form8958, spec.key);
    const row = allocated ?? form8958[spec.key];
    const reportedAmount = spec.reportedAmount(reported);
    if (row) {
      lines.push(evaluateRow(spec.lineNumber, spec.key, row.label ?? spec.defaultLabel, row));
    }
    if ((allocated || reportedAmount !== 0) && (!row || row.taxpayerCents !== reportedAmount)) {
      missingReportedCategories.push(spec.key);
    }
  }

  const otherItems = form8958.otherItems ?? [];
  for (const item of otherItems) {
    lines.push(evaluateRow(12, "otherItems", item.label, item));
  }
  if (reported.otherReportedIncomeCents !== 0) {
    const otherTaxpayerCents = sumSafeCents(otherItems.map((item) => item.taxpayerCents));
    if (otherItems.length === 0 || otherTaxpayerCents !== reported.otherReportedIncomeCents) {
      missingReportedCategories.push("otherItems");
    }
  }

  const unbalancedLines = [...new Set(lines.filter((row) => !row.balanced).map((row) => row.lineNumber))];
  const allRowsBalanced = unbalancedLines.length === 0;
  const hasReportedActivity =
    reported.totalIncomeCents !== 0 ||
    reported.totalWithheldCents !== 0 ||
    reported.stateTaxRefundCents !== 0 ||
    reported.otherReportedIncomeCents !== 0;
  const coversReportedIncome = missingReportedCategories.length === 0 && (lines.length > 0 || !hasReportedActivity);
  const spouseAllocationConfirmed = form8958.spouseAllocationConfirmed === true;
  const isComplete = allRowsBalanced && spouseAllocationConfirmed && coversReportedIncome;

  return {
    spouseAllocationConfirmed,
    lines,
    totalAmountCents: sumSafeCents(lines.map((row) => row.totalCents)),
    totalTaxpayerAllocatedCents: sumSafeCents(lines.map((row) => row.taxpayerCents)),
    totalSpouseAllocatedCents: sumSafeCents(lines.map((row) => row.spouseCents)),
    allRowsBalanced,
    unbalancedLines,
    missingReportedCategories,
    coversReportedIncome,
    isComplete,
  };
}

export function evaluateForm8958(
  input: TaxReturnInput,
  reported: Form8958ReportedSummary,
  appliesToReturn: boolean,
): { result: Form8958Result; warnings: EngineWarning[] } | undefined {
  if (!appliesToReturn || !input.form8958) return undefined;
  const result = calculateForm8958(input.form8958, reported);
  const warnings: EngineWarning[] = [];
  if (result.isComplete) {
    warnings.push({
      code: "COMMUNITY_PROPERTY_FORM_8958_ATTACH",
      message:
        "Form 8958 community property allocation is calculated. Attach Form 8958 to Form 1040 and confirm both spouses report matching allocated amounts.",
    });
  }
  return { result, warnings };
}

export function evaluateForm8958FromEngine(
  input: TaxReturnInput,
  sourceInput: TaxReturnInput,
  stateCode: string,
  line: (cents: number) => number,
  sources: {
    ordinaryDividendsCents: number;
    scheduleCNetProfitCents: number;
    scheduleFNetProfitCents?: number;
    scheduleD: { allowableCapitalGainLossCents: number };
    form4797OrdinaryLossCents: number;
    deductibleHalfSeTaxCents: number;
    seTaxCents: number;
  },
  adj: {
    taxableInterestCents: number;
    taxableIraAndPensionCents: number;
    scheduleEOrdinaryIncomeCents: number;
    otherIncomeCents: number;
    socialSecurityTaxableCents: number;
    totalIncomeCents: number;
  },
  wagesCents: number,
  totalWithheldCents: number,
): { result: Form8958Result; warnings: EngineWarning[] } | undefined {
  const appliesToReturn = isCommunityPropertyMfsReturn(sourceInput, input.filingStatus, stateCode);
  const grossStateTaxRefundCents = line(sumSafeCents(input.form1099Gs.map((f) => f.box2StateLocalRefundCents ?? 0)));
  const confirmedTaxableRefundCents = hasConfirmedPriorYearStateRefundWorksheet(input) ? line(taxableStateTaxRefundCents(input)) : 0;
  const stateTaxRefundCents = hasConfirmedPriorYearStateRefundWorksheet(input) ? confirmedTaxableRefundCents : grossStateTaxRefundCents;
  const otherReportedIncomeCents = sumSafeCents([
    adj.otherIncomeCents,
    sources.form4797OrdinaryLossCents,
    adj.socialSecurityTaxableCents,
    hasConfirmedPriorYearStateRefundWorksheet(input) ? -confirmedTaxableRefundCents : 0,
  ]);
  return evaluateForm8958(
    input,
    {
      wagesCents,
      taxableInterestCents: adj.taxableInterestCents,
      ordinaryDividendsCents: sources.ordinaryDividendsCents,
      stateTaxRefundCents,
      scheduleCNetProfitCents: sources.scheduleCNetProfitCents,
      scheduleFNetProfitCents: sources.scheduleFNetProfitCents ?? 0,
      allowableCapitalGainLossCents: sources.scheduleD.allowableCapitalGainLossCents,
      taxableIraAndPensionCents: adj.taxableIraAndPensionCents,
      scheduleEOrdinaryIncomeCents: adj.scheduleEOrdinaryIncomeCents,
      deductibleHalfSeTaxCents: sources.deductibleHalfSeTaxCents,
      seTaxCents: sources.seTaxCents,
      totalWithheldCents,
      otherReportedIncomeCents,
      totalIncomeCents: adj.totalIncomeCents,
    },
    appliesToReturn,
  );
}

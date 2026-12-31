import { foldForDetection } from "../../redaction/index.js";
import { classify1099RDistributionAccount, taxableAmountFor1099R } from "../../tax/core/form-1099r-helpers.js";
import { isCalendarDate } from "../../tax/core/guards.js";
import { w2TotalLocalWithheldCents } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import { type CapitalLot, computeScheduleCBusinessAmounts, type RoundingMode, type TaxReturnInput } from "../../tax/core/schemas.js";
import { form8949Lots } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { stripContactPii } from "../contact-pii.js";
import { reconcileTxfBasisAdjustments, txfCostBasisCents, txfWashCents } from "../federal/txf-capital-amounts.js";
import { txfScheduleCAdjustments } from "../federal/txf-deductions.js";
import { expandExportInput } from "../parse-export-input.js";
import { reconcileTxfExport } from "../reconcile/runtime-reconcile.js";
import {
  form1098ERecords,
  form1099GRecords,
  form1099MiscRecords,
  k1TxfRecords,
  scheduleERecords,
  ssaRecords,
  summaryRecords,
} from "./txf-export-extra.js";
import type { TxfRecord } from "./txf-record.js";

export { txfCostBasisCents };

const LINE_BREAK = "\r\n";
const RECORD_END = "^";
const IDENTIFIER_SEPARATOR = /(?<=[\d*-])[\u0000-\u001f\u007f\u0085\u2028\u2029^]+(?=[\d*-])/g;
const LABEL_SEPARATOR = /[\u0000-\u0020\u007f\u0085\u2028\u2029^\s]+/g;
const SSN = /(?:\d{3}|\*{3})-(?:\d{2}|\*{2})-(?:\d{4}|\*{4})/g;
const EIN = /\d{2}-\d{7}/g;
const PO_BOX = /\b(?:P\.? *O\.? *|Post Office )Box +#?\d+[A-Z]?\b/gi;
const STREET_SUFFIX =
  /\b\d{1,8} (?:[\p{L}\p{M}\d.'’-]+ ){1,6}?(?:street|st|avenue|ave|road|rd|drive|dr|boulevard|blvd|lane|ln|court|ct|way|parkway|pkwy|place|pl|terrace|ter|circle|cir|highway|hwy|trail|trl|square|sq|plaza|loop|pike)\b\.?(?:,? +(?:(?:apartment|apt|unit|suite|ste|floor|fl|building|bldg|room|rm)\b\.? *#?|#)[A-Z\d-]+\b)?/giu;
const STREET_PREFIX = /\b\d{1,8} (?:rue|avenue|boulevard|chemin|impasse|route|calle|via) [\p{L}\p{M}.'’-]+(?: [\p{L}\p{M}.'’-]+){0,5}/giu;
const ACCOUNT_NUMBER = /\d{6,}/g;
const MAX_LABEL_LENGTH = 80;

function formatCents(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const absolute = Math.abs(cents);
  return `${sign}${Math.floor(absolute / 100)}.${String(absolute % 100).padStart(2, "0")}`;
}

function safeLabel(value: string, fallback: string): string {
  const separated = value.replace(IDENTIFIER_SEPARATOR, "").replace(LABEL_SEPARATOR, " ");
  const cleaned = stripContactPii(foldForDetection(separated))
    .replace(SSN, " ")
    .replace(EIN, " ")
    .replace(PO_BOX, " ")
    .replace(STREET_SUFFIX, " ")
    .replace(STREET_PREFIX, " ")
    .replace(ACCOUNT_NUMBER, " ")
    .replace(/ +/g, " ")
    .trim()
    .slice(0, MAX_LABEL_LENGTH)
    .trim();
  return cleaned || fallback;
}

function txfDate(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^various$/i.test(trimmed)) return "Various";
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
  if (iso) {
    return isCalendarDate(Number(iso[1]), Number(iso[2]), Number(iso[3])) ? `${iso[2]}/${iso[3]}/${iso[1]}` : null;
  }
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(trimmed);
  if (us) {
    const [, month = "", day = "", year = ""] = us;
    return isCalendarDate(Number(year), Number(month), Number(day)) ? `${month.padStart(2, "0")}/${day.padStart(2, "0")}/${year}` : null;
  }
  return null;
}

function capitalCode(lot: CapitalLot): number {
  const long = lot.term === "long";
  if (lot.reportedOn1099B === false) return long ? 714 : 712;
  if (lot.covered) return long ? 323 : 321;
  return long ? 713 : 711;
}

function renderRecord(record: TxfRecord): string[] {
  const lines = [
    `T${record.type}`,
    `N${record.code}`,
    ...(record.copy !== undefined ? [`C${record.copy}`] : []),
    `L${record.line}`,
    ...(record.type === "D" ? [`P${record.description}`, ...(record.dates ?? []).map((date) => `D${date}`)] : []),
    ...record.amounts.map((amount) => `$${formatCents(amount)}`),
    ...(record.type === "S" ? [`P${record.description}`] : []),
    RECORD_END,
  ];
  return lines;
}

function intRecords(input: TaxReturnInput): TxfRecord[] {
  const includedInts = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages
    ? input.form1099Ints
    : input.form1099Ints.filter((f) => f.owner !== "spouse");
  return includedInts.flatMap((form, index) => {
    const boxes: Array<[number, number]> = [
      [265, form.box2EarlyWithdrawalPenaltyCents ?? 0],
      [287, form.box1InterestCents],
      [288, form.box3UsTreasuryInterestCents],
      [289, form.box8TaxExemptInterestCents],
      [290, form.box9PrivateActivityBondInterestCents ?? 0],
      [616, form.box4FedWithheldCents],
      [641, form.box6ForeignTaxPaidCents ?? 0],
    ];
    const description = safeLabel(form.payer, "Interest payer");
    return boxes
      .filter(([, amount]) => amount !== 0)
      .map(([code, amount]) => ({
        type: "S" as const,
        code,
        line: index + 1,
        description,
        amounts: [[265, 615, 616, 641, 649].includes(code) ? -Math.abs(amount) : amount],
      }));
  });
}

function divRecords(input: TaxReturnInput): TxfRecord[] {
  const includedDivs = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages
    ? input.form1099Divs
    : input.form1099Divs.filter((f) => f.owner !== "spouse");
  return includedDivs.flatMap((form, index) => {
    const boxes: Array<[number, number]> = [
      [286, form.box1aOrdinaryDividendsCents],
      [683, form.box1bQualifiedDividendsCents],
      [488, form.box2aCapitalGainDistCents],
      [645, form.box2bUnrecap1250GainCents ?? 0],
      [644, form.box2dCollectiblesGainCents ?? 0],
      [615, form.box4FedWithheldCents],
      [649, form.box7ForeignTaxPaidCents],
      [647, form.box3NondividendDistributionsCents ?? 0],
      [487, form.exemptInterestDividendsCents],
    ];
    const description = safeLabel(form.payer, "Dividend payer");
    return boxes
      .filter(([, amount]) => amount !== 0)
      .map(([code, amount]) => ({
        type: "S" as const,
        code,
        line: index + 1,
        description,
        amounts: [[265, 615, 616, 641, 649].includes(code) ? -Math.abs(amount) : amount],
      }));
  });
}

function capitalRecords(input: TaxReturnInput, mode: RoundingMode): TxfRecord[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const included = includesSpouse ? input : { ...input, capitalLots: input.capitalLots.filter((lot) => lot.owner !== "spouse") };
  const lots = form8949Lots(included, mode);
  const basisAdjustments = mode === "wholeDollar" ? reconcileTxfBasisAdjustments(lots) : null;
  return lots.map((lot, index) => {
    const acquired = txfDate(lot.dateAcquired);
    const sold = txfDate(lot.dateSold);
    const wash = txfWashCents(lot);
    const basis = sumSafeCents([txfCostBasisCents(lot), basisAdjustments?.get(index) ?? 0]);
    return {
      type: "D" as const,
      code: capitalCode(lot),
      line: index + 1,
      description: safeLabel(lot.description, "Security"),
      dates: [acquired ?? "", sold ?? ""],
      amounts: [basis, lot.proceedsCents, ...(wash > 0 ? [wash] : [])],
    };
  });
}

function w2Records(input: TaxReturnInput): TxfRecord[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const included = includesSpouse ? input.w2s : input.w2s.filter((w) => w.owner !== "spouse");
  return included.flatMap((w2, index) => {
    const spouse = w2.owner === "spouse";
    const localWithheld = w2TotalLocalWithheldCents(w2);
    const boxes: Array<[number, number]> = spouse
      ? [
          [506, w2.box1WagesCents],
          [507, w2.box2FedWithheldCents],
          [508, w2.socialSecurityTaxWithheldCents],
          [509, localWithheld],
          [510, w2.box6MedicareWithheldCents],
          [511, w2.box17StateWithheldCents],
        ]
      : [
          [460, w2.box1WagesCents],
          [461, w2.box2FedWithheldCents],
          [462, w2.socialSecurityTaxWithheldCents],
          [480, w2.box6MedicareWithheldCents],
          [464, w2.box17StateWithheldCents],
          [463, localWithheld],
        ];
    return summaryRecords(boxes, index + 1, "W-2 wages");
  });
}

function retirementRecords(input: TaxReturnInput): TxfRecord[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const included = includesSpouse ? input.form1099Rs : input.form1099Rs.filter((f) => f.owner !== "spouse");
  return included.flatMap((form, index) => {
    const taxableCents = taxableAmountFor1099R(form);
    const account = classify1099RDistributionAccount(form);
    const boxes: Array<[number, number]> =
      account === "simple_ira"
        ? [
            [623, form.box1GrossDistributionCents],
            [624, taxableCents],
            [625, form.box4FedWithheldCents],
            [626, form.stateWithheldCents ?? 0],
          ]
        : account === "non_ira_plan"
          ? [
              [475, form.box1GrossDistributionCents],
              [476, taxableCents],
              [529, form.box4FedWithheldCents],
              [530, form.stateWithheldCents ?? 0],
            ]
          : [
              [477, form.box1GrossDistributionCents],
              [478, taxableCents],
              [532, form.box4FedWithheldCents],
              [533, form.stateWithheldCents ?? 0],
            ];
    return summaryRecords(boxes, index + 1, "Retirement distribution");
  });
}

function necRecords(input: TaxReturnInput): TxfRecord[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const included = includesSpouse ? input.form1099Necs : input.form1099Necs.filter((f) => f.owner !== "spouse");
  return included.flatMap((form, index) =>
    summaryRecords(
      [
        [561, form.box1NonemployeeCompensationCents],
        [558, form.box4FedWithheldCents],
      ],
      index + 1,
      "Nonemployee compensation",
    ),
  );
}

function scheduleARecords(input: TaxReturnInput): TxfRecord[] {
  const a = input.scheduleA;
  if (!a) return [];
  return summaryRecords(
    [
      [273, a.medicalExpensesCents ?? 0],
      [275, a.stateAndLocalTaxesCents ?? 0],
      [276, a.realEstateTaxesCents ?? 0],
      [535, a.personalPropertyTaxesCents ?? 0],
      [283, a.mortgageInterestCents],
      [280, a.charitableCashCents],
      [485, a.charitableNonCashCents ?? 0],
    ],
    1,
    "Schedule A",
  );
}

function scheduleCRecords(input: TaxReturnInput, result?: TaxCalculationResult): TxfRecord[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const adjustments = txfScheduleCAdjustments(result, includesSpouse);
  const businesses = input.scheduleCBusinesses ?? [];
  const firstPrimaryBizIdx = businesses.findIndex((b) => b.owner !== "spouse");
  const firstSpouseBizIdx = includesSpouse ? businesses.findIndex((b) => b.owner === "spouse") : -1;
  const block1IsSpouse = input.scheduleCOwner === "spouse";
  const block1Included = includesSpouse || !block1IsSpouse;
  const block1Gross = block1Included ? Math.max(input.scheduleCNetProfitCents, 0) : 0;
  const block1BaseExpenses = block1Included ? sumSafeCents([input.scheduleCExpensesCents, Math.max(-input.scheduleCNetProfitCents, 0)]) : 0;
  const block1HasRaw = block1Gross > 0 || block1BaseExpenses > 0;
  const block2HasRaw = includesSpouse && input.spouseScheduleCNetProfitCents !== 0;

  let block1Extra = 0;
  let block2Extra = 0;
  let primaryBizExtraIdx = -1;
  let spouseBizExtraIdx = -1;
  let extraPrimaryScalar = 0;

  if (adjustments.primaryExtraCents > 0) {
    if (!block1IsSpouse && block1HasRaw) block1Extra = sumSafeCents([block1Extra, adjustments.primaryExtraCents]);
    else if (firstPrimaryBizIdx !== -1) primaryBizExtraIdx = firstPrimaryBizIdx;
    else if (!block1IsSpouse) block1Extra = sumSafeCents([block1Extra, adjustments.primaryExtraCents]);
    else extraPrimaryScalar = adjustments.primaryExtraCents;
  }
  if (adjustments.spouseExtraCents > 0) {
    if (block2HasRaw) block2Extra = sumSafeCents([block2Extra, adjustments.spouseExtraCents]);
    else if (block1IsSpouse && block1HasRaw) block1Extra = sumSafeCents([block1Extra, adjustments.spouseExtraCents]);
    else if (firstSpouseBizIdx !== -1) spouseBizExtraIdx = firstSpouseBizIdx;
    else block2Extra = sumSafeCents([block2Extra, adjustments.spouseExtraCents]);
  }

  const records: TxfRecord[] = [];
  let line = 1;
  let copy = 0;
  if (block1Included) {
    const expenses = sumSafeCents([block1BaseExpenses, block1Extra]);
    if (block1Gross > 0 || expenses > 0) copy += 1;
    if (block1Gross > 0) records.push(...summaryRecords([[293, block1Gross]], line, "Schedule C", copy));
    if (expenses > 0) records.push(...summaryRecords([[302, expenses]], line, "Schedule C", copy));
  }
  line += 1;
  if (includesSpouse && (input.spouseScheduleCNetProfitCents !== 0 || block2Extra > 0)) {
    copy += 1;
    const spouseGross = Math.max(input.spouseScheduleCNetProfitCents, 0);
    const spouseExpenses = sumSafeCents([Math.max(-input.spouseScheduleCNetProfitCents, 0), block2Extra]);
    if (spouseGross > 0) records.push(...summaryRecords([[293, spouseGross]], line, "Schedule C spouse", copy));
    if (spouseExpenses > 0) records.push(...summaryRecords([[302, spouseExpenses]], line, "Schedule C spouse", copy));
  }
  if (extraPrimaryScalar > 0) {
    line += 1;
    copy += 1;
    records.push(...summaryRecords([[302, extraPrimaryScalar]], line, "Schedule C", copy));
  }
  for (const [bizIndex, business] of businesses.entries()) {
    if (business.owner === "spouse" && !includesSpouse) continue;
    line += 1;
    const amounts = computeScheduleCBusinessAmounts(business);
    const extra =
      (bizIndex === primaryBizExtraIdx ? adjustments.primaryExtraCents : 0) +
      (bizIndex === spouseBizExtraIdx ? adjustments.spouseExtraCents : 0);
    const expenseTotal = sumSafeCents([amounts.totalExpensesCents, amounts.homeOfficeCents, extra]);
    const label = business.owner === "spouse" ? "Schedule C spouse business" : "Schedule C business";
    const boxes: Array<[number, number]> = [
      [293, amounts.grossReceiptsCents],
      [296, amounts.returnsAndAllowancesCents],
      [295, amounts.costOfGoodsSoldCents],
      [303, amounts.otherIncomeCents],
      [302, expenseTotal],
    ];
    if (boxes.some(([, amount]) => amount !== 0)) copy += 1;
    records.push(...summaryRecords(boxes, line, label, copy));
  }
  return records;
}

export function exportTxf(rawInput: TaxReturnInput, result?: TaxCalculationResult): string {
  const input = expandExportInput(rawInput);
  const mode = result?.federal.roundingMode ?? input.roundingMode;
  const records = [
    ...intRecords(input),
    ...divRecords(input),
    ...capitalRecords(input, mode),
    ...w2Records(input),
    ...retirementRecords(input),
    ...necRecords(input),
    ...scheduleARecords(input),
    ...scheduleCRecords(input, result),
    ...scheduleERecords(input, mode, result),
    ...k1TxfRecords(input, safeLabel),
    ...form1099GRecords(input),
    ...form1099MiscRecords(input),
    ...ssaRecords(input),
    ...form1098ERecords(input, safeLabel),
  ];
  const output = ["V042", "ATaxHarness", `D12/31/${input.taxYear}`, RECORD_END, ...records.flatMap(renderRecord)].join(LINE_BREAK);
  if (result) {
    reconcileTxfExport(input, result, output);
  }
  return output;
}

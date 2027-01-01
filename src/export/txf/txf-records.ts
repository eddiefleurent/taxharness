import { classify1099RDistributionAccount, taxableAmountFor1099R } from "../../tax/core/form-1099r-helpers.js";
import { isCalendarDate } from "../../tax/core/guards.js";
import { w2TotalLocalWithheldCents } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import type { CapitalLot, RoundingMode, TaxReturnInput } from "../../tax/core/schemas.js";
import { form8949Lots } from "../../tax/index.js";
import type { TaxCalculationResult } from "../../tax/results.js";
import { reconcileTxfBasisAdjustments, txfCostBasisCents, txfWashCents } from "../federal/txf-capital-amounts.js";
import { txfScheduleCAdjustments } from "../federal/txf-deductions.js";
import { txfScheduleCBusinesses } from "../federal/txf-schedule-c.js";
import { expandExportInput } from "../parse-export-input.js";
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

export type TxfCategoryId =
  | "w2"
  | "form_1099_int"
  | "form_1099_div"
  | "form_8949"
  | "form_1099_r"
  | "form_1099_nec"
  | "schedule_c"
  | "schedule_a"
  | "schedule_e"
  | "k1"
  | "form_1099_g"
  | "form_1099_misc"
  | "ssa_1099"
  | "form_1098_e";

export type CategorizedTxfRecords = Record<TxfCategoryId, TxfRecord[]>;

type LabelFn = (value: string, fallback: string) => string;

export interface TxfRecordBuildOptions {
  includeW2Employer?: boolean;
}

const defaultLabel: LabelFn = (value, fallback) => value.trim() || fallback;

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

function intRecords(input: TaxReturnInput, labelFn: LabelFn): TxfRecord[] {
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
    const description = labelFn(form.payer, "Interest payer");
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

function divRecords(input: TaxReturnInput, labelFn: LabelFn): TxfRecord[] {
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
    const description = labelFn(form.payer, "Dividend payer");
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

function capitalRecords(input: TaxReturnInput, mode: RoundingMode, labelFn: LabelFn): TxfRecord[] {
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
      description: labelFn(lot.description, "Security"),
      dates: [acquired ?? "", sold ?? ""],
      amounts: [basis, lot.proceedsCents, ...(wash > 0 ? [wash] : [])],
    };
  });
}

function w2Records(input: TaxReturnInput, labelFn: LabelFn, options?: TxfRecordBuildOptions): TxfRecord[] {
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
    const description = options?.includeW2Employer === false ? "W-2 wages" : labelFn(w2.employer, "W-2 wages");
    return summaryRecords(boxes, index + 1, description);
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

function scheduleCRecords(input: TaxReturnInput, mode: RoundingMode, result?: TaxCalculationResult): TxfRecord[] {
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const adjustments = txfScheduleCAdjustments(result, includesSpouse);
  const businesses = txfScheduleCBusinesses(input, includesSpouse, mode, result);
  const firstPrimaryBizIdx = businesses.findIndex((b) => b.business.owner !== "spouse");
  const firstSpouseBizIdx = includesSpouse ? businesses.findIndex((b) => b.business.owner === "spouse") : -1;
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
  for (const entry of businesses) {
    const { business, index: bizIndex, resolved, baseExpenseTotalCents } = entry;
    line += 1;
    const amounts = resolved.amounts;
    const expenseTotal = sumSafeCents([
      baseExpenseTotalCents,
      bizIndex === primaryBizExtraIdx ? adjustments.primaryExtraCents : 0,
      bizIndex === spouseBizExtraIdx ? adjustments.spouseExtraCents : 0,
    ]);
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

export function buildCategorizedTxfRecordsFromExpanded(
  input: TaxReturnInput,
  result?: TaxCalculationResult,
  labelFn: LabelFn = defaultLabel,
  options?: TxfRecordBuildOptions,
): CategorizedTxfRecords {
  const mode = result?.federal.roundingMode ?? input.roundingMode;
  return {
    w2: w2Records(input, labelFn, options),
    form_1099_int: intRecords(input, labelFn),
    form_1099_div: divRecords(input, labelFn),
    form_8949: capitalRecords(input, mode, labelFn),
    form_1099_r: retirementRecords(input),
    form_1099_nec: necRecords(input),
    schedule_c: scheduleCRecords(input, mode, result),
    schedule_a: scheduleARecords(input),
    schedule_e: scheduleERecords(input, mode, result),
    k1: k1TxfRecords(input, labelFn),
    form_1099_g: form1099GRecords(input, result),
    form_1099_misc: form1099MiscRecords(input),
    ssa_1099: ssaRecords(input),
    form_1098_e: form1098ERecords(input, labelFn),
  };
}

export function buildCategorizedTxfRecords(
  rawInput: TaxReturnInput,
  result?: TaxCalculationResult,
  labelFn: LabelFn = defaultLabel,
  options?: TxfRecordBuildOptions,
): { input: TaxReturnInput; recordsByCategory: CategorizedTxfRecords } {
  const input = expandExportInput(rawInput);
  return { input, recordsByCategory: buildCategorizedTxfRecordsFromExpanded(input, result, labelFn, options) };
}

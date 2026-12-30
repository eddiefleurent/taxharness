import { FORM_1040_FIELDS, FORM_8949_ROWS_PER_PAGE, FORM_8949_TOTAL_FIELDS, SCHEDULE_D_FIELDS, form8949RowFields, mapForm1040Fields, mapForm8949Sheets, mapScheduleDFields } from "../../../src/export/federal/irs-field-maps.js";
import type { FormFieldValues } from "../../../src/export/field-format.js";
import { type CapitalLot, type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { type TaxCalculationResult, calculateReturn } from "../../../src/tax/engine.js";
import { form1040Line38PenaltyCents } from "../../../src/tax/form-1040-balance.js";
import { type Box, type Checked, LONG_BOXES, type MappedForms, type Money, type PrintedPage, type PrintedRow, SHORT_BOXES, assertCents, assertTransfer, isCoveredTraditional1099R, isIra1099R, mustGet, optionalAmount, parseAmount, roundCents, statutory1099RTaxableCents } from "./shared.js";

const GROUP_FIELDS = {
  "1b": {
    proceeds: SCHEDULE_D_FIELDS.line1bProceeds,
    basis: SCHEDULE_D_FIELDS.line1bBasis,
    adjustments: SCHEDULE_D_FIELDS.line1bAdjustments,
    gainLoss: SCHEDULE_D_FIELDS.line1bGainLoss,
  },
  "2": {
    proceeds: SCHEDULE_D_FIELDS.line2Proceeds,
    basis: SCHEDULE_D_FIELDS.line2Basis,
    adjustments: SCHEDULE_D_FIELDS.line2Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line2GainLoss,
  },
  "3": {
    proceeds: SCHEDULE_D_FIELDS.line3Proceeds,
    basis: SCHEDULE_D_FIELDS.line3Basis,
    adjustments: SCHEDULE_D_FIELDS.line3Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line3GainLoss,
  },
  "8b": {
    proceeds: SCHEDULE_D_FIELDS.line8bProceeds,
    basis: SCHEDULE_D_FIELDS.line8bBasis,
    adjustments: SCHEDULE_D_FIELDS.line8bAdjustments,
    gainLoss: SCHEDULE_D_FIELDS.line8bGainLoss,
  },
  "9": {
    proceeds: SCHEDULE_D_FIELDS.line9Proceeds,
    basis: SCHEDULE_D_FIELDS.line9Basis,
    adjustments: SCHEDULE_D_FIELDS.line9Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line9GainLoss,
  },
  "10": {
    proceeds: SCHEDULE_D_FIELDS.line10Proceeds,
    basis: SCHEDULE_D_FIELDS.line10Basis,
    adjustments: SCHEDULE_D_FIELDS.line10Adjustments,
    gainLoss: SCHEDULE_D_FIELDS.line10GainLoss,
  },
} as const;

function boxOf(lot: CapitalLot): Box {
  if (lot.source === "crypto") {
    if (lot.reportedOn1099B === false) return lot.term === "short" ? "I" : "L";
    if (lot.covered) return lot.term === "short" ? "G" : "J";
    return lot.term === "short" ? "H" : "K";
  }
  if (lot.reportedOn1099B === false) return lot.term === "short" ? "C" : "F";
  if (lot.covered) return lot.term === "short" ? "A" : "D";
  return lot.term === "short" ? "B" : "E";
}

function exactOf(lot: CapitalLot): Money & { code: string } {
  const proceeds = BigInt(lot.proceedsCents);
  const reported = BigInt(lot.costBasisCents);
  const explicit = lot.adjustmentCents !== undefined && lot.adjustmentCode !== "W";
  const combined = explicit && lot.adjustmentCode?.includes("W");
  const claimed = BigInt(lot.washSaleDisallowedCents);
  const correction = explicit
    ? BigInt(lot.adjustmentCents ?? 0) - (combined ? claimed : 0n)
    : -BigInt(lot.esppOrdinaryIncomeCents ?? 0);
  const corrected = reported - correction;
  const requested = lot.adjustmentCode === "W" && lot.adjustmentCents !== undefined
    ? BigInt(Math.max(0, lot.adjustmentCents))
    : claimed;
  const loss = corrected > proceeds ? corrected - proceeds : 0n;
  const wash = combined || requested < loss ? requested : loss;
  const code = expectedCode(lot, wash);
  const useCorrected = ["B", "E", "H", "K"].includes(boxOf(lot)) && (code === "B" || code === "BW");
  const basis = useCorrected ? corrected : reported;
  const adjustment = useCorrected ? wash : correction + wash;
  return { proceeds, basis, adjustment, gain: proceeds - corrected + wash, code };
}

function roundMoney(money: Money, wholeDollar: boolean): Money {
  const proceeds = roundCents(money.proceeds, wholeDollar);
  const basis = roundCents(money.basis, wholeDollar);
  const adjustment = roundCents(money.adjustment, wholeDollar);
  return { proceeds, basis, adjustment, gain: proceeds - basis + adjustment };
}

function lotsMoney(lots: readonly CapitalLot[], boxes: readonly Box[]): Money {
  return sumMoney(lots.filter((lot) => boxes.includes(boxOf(lot))).map(exactOf));
}

function sumMoney(items: readonly Money[]): Money {
  const proceeds = items.reduce((sum, item) => sum + item.proceeds, 0n);
  const basis = items.reduce((sum, item) => sum + item.basis, 0n);
  const adjustment = items.reduce((sum, item) => sum + item.adjustment, 0n);
  const gain = proceeds - basis + adjustment;
  const rowGain = items.reduce((sum, item) => sum + item.gain, 0n);
  assertCents("summed column (h)", gain, rowGain);
  return { proceeds, basis, adjustment, gain };
}

function expectedCode(lot: CapitalLot, wash: bigint): string {
  const codes = new Set<string>(lot.adjustmentCode && lot.adjustmentCode !== "W" ? [...lot.adjustmentCode] : []);
  if (wash > 0n) codes.add("W");
  if (lot.adjustmentCents === undefined || lot.adjustmentCode === "W") {
    if ((lot.esppOrdinaryIncomeCents ?? 0) > 0) codes.add("B");
  }
  return [...codes].sort().join("");
}

function lossLimit(status: TaxReturnInput["filingStatus"]): bigint {
  if (status === "mfs") return 150_000n;
  if (status === "mfj" || status === "single" || status === "hoh") return 300_000n;
  throw new Error(`Unsupported filing status ${status}`);
}

function requireAmount(text: Record<string, string>, name: string, label: string): bigint {
  const raw = text[name];
  if (raw === undefined) throw new Error(`${label}: missing ${name}`);
  return parseAmount(raw);
}

function readAmount(
  text: Record<string, string>,
  name: string,
  present: boolean,
  label: string,
): bigint {
  const raw = text[name];
  if (!present) {
    if (raw !== undefined) throw new Error(`${label}: unexpected ${name}`);
    return 0n;
  }
  if (raw === undefined) throw new Error(`${label}: missing ${name}`);
  return parseAmount(raw);
}

function readGroup(
  text: Record<string, string>,
  fields: { proceeds: string; basis: string; adjustments: string; gainLoss: string },
  present: boolean,
  label: string,
): Money {
  const money = {
    proceeds: readAmount(text, fields.proceeds, present, label),
    basis: readAmount(text, fields.basis, present, label),
    adjustment: readAmount(text, fields.adjustments, present, label),
    gain: readAmount(text, fields.gainLoss, present, label),
  };
  if (present) assertCents(`${label} (h)`, money.gain, money.proceeds - money.basis + money.adjustment);
  return money;
}

function assertMoney(label: string, actual: Money, expected: Money): void {
  assertTransfer(`${label} proceeds`, expected.proceeds, actual.proceeds);
  assertTransfer(`${label} basis`, expected.basis, actual.basis);
  assertTransfer(`${label} adjustment`, expected.adjustment, actual.adjustment);
  assertTransfer(`${label} gain`, expected.gain, actual.gain);
}

function readOptional(
  text: Record<string, string>,
  name: string,
  expected: bigint,
  presence: "nonzero" | "positive",
  label: string,
): void {
  const show = presence === "positive" ? expected > 0n : expected !== 0n;
  const raw = text[name];
  if (!show) {
    if (raw !== undefined) throw new Error(`${label}: ${name} should be blank`);
    return;
  }
  if (raw === undefined) throw new Error(`${label}: missing ${name}`);
  assertCents(`${label} ${name}`, parseAmount(raw), expected);
}

function readPage(
  part: 1 | 2,
  section: { box: Box; fields: FormFieldValues },
): PrintedPage {
  const rows: PrintedRow[] = [];
  for (let index = 0; index < FORM_8949_ROWS_PER_PAGE; index++) {
    const fields = form8949RowFields(part, index);
    const description = section.fields.text[fields.description];
    if (description === undefined) continue;
    const proceeds = parseAmount(section.fields.text[fields.proceeds]);
    const basis = parseAmount(section.fields.text[fields.basis]);
    const adjustmentText = section.fields.text[fields.adjustment];
    const adjustment = parseAmount(adjustmentText);
    const gain = parseAmount(section.fields.text[fields.gainLoss]);
    assertCents(`row ${description} (h)`, gain, proceeds - basis + adjustment);
    rows.push({
      description,
      code: section.fields.text[fields.code],
      adjustmentText,
      box: section.box,
      proceeds,
      basis,
      adjustment,
      gain,
    });
  }
  if (rows.length === 0 || rows.length > FORM_8949_ROWS_PER_PAGE) {
    throw new Error(`Box ${section.box} page has ${rows.length} rows`);
  }
  const adjustmentName = part === 1
    ? FORM_8949_TOTAL_FIELDS.part1Adjustments
    : FORM_8949_TOTAL_FIELDS.part2Adjustments;
  const pageTotals = sumMoney(rows);
  const printed = {
    proceeds: parseAmount(section.fields.text[part === 1 ? FORM_8949_TOTAL_FIELDS.part1Proceeds : FORM_8949_TOTAL_FIELDS.part2Proceeds]),
    basis: parseAmount(section.fields.text[part === 1 ? FORM_8949_TOTAL_FIELDS.part1Basis : FORM_8949_TOTAL_FIELDS.part2Basis]),
    adjustment: parseAmount(section.fields.text[adjustmentName]),
    gain: parseAmount(section.fields.text[part === 1 ? FORM_8949_TOTAL_FIELDS.part1GainLoss : FORM_8949_TOTAL_FIELDS.part2GainLoss]),
  };
  assertMoney(`box ${section.box} page total`, printed, pageTotals);
  const adjustmentText = section.fields.text[adjustmentName];
  if ((pageTotals.adjustment === 0n) !== (adjustmentText === undefined)) {
    throw new Error(`Box ${section.box} adjustment total presence`);
  }
  return { box: section.box, rows, totals: printed, adjustmentText };
}

function orderedLots(lots: readonly CapitalLot[], boxes: readonly Box[]): CapitalLot[] {
  return boxes.flatMap((box) => lots.filter((lot) => boxOf(lot) === box));
}

function checkRows(lots: readonly CapitalLot[], pages: readonly PrintedPage[], wholeDollar: boolean, label: string): void {
  const actual = pages.flatMap((page) => page.rows);
  if (actual.length !== lots.length) {
    throw new Error(`${label}: ${actual.length} rows for ${lots.length} lots`);
  }
  pages.forEach((page) => {
    if (page.rows.some((row) => row.box !== page.box)) throw new Error(`${label}: mixed boxes on one page`);
  });
  lots.forEach((lot, index) => {
    const row = actual[index];
    if (!row) throw new Error(`${label}: missing row ${index}`);
    const expected = exactOf(lot);
    if (row.description !== lot.description) throw new Error(`${label}: ${row.description} !== ${lot.description}`);
    if (row.box !== boxOf(lot)) throw new Error(`${label}: ${lot.description} printed in box ${row.box}`);
    if (wholeDollar) {
      for (const [col, actualVal, exactVal] of [
        ["proceeds", row.proceeds, expected.proceeds],
        ["basis", row.basis, expected.basis],
        ["adjustment", row.adjustment, expected.adjustment],
      ] as const) {
        if (actualVal % 100n !== 0n) throw new Error(`${label} ${lot.description} ${col}: non-whole-dollar ${actualVal}`);
        const diff = actualVal >= exactVal ? actualVal - exactVal : exactVal - actualVal;
        if (diff >= 100n) throw new Error(`${label} ${lot.description} ${col}: |${actualVal} - ${exactVal}| >= 100`);
      }
      if (row.gain % 100n !== 0n) throw new Error(`${label} ${lot.description} gain: non-whole-dollar ${row.gain}`);
    } else {
      assertMoney(`${label} ${lot.description}`, row, expected);
    }
    const code = expected.code;
    if (code === "") {
      if (row.code !== undefined) throw new Error(`${label}: unexpected code on ${lot.description}`);
    } else if (row.code !== code) {
      throw new Error(`${label}: code ${row.code} !== ${code}`);
    }
    const showAdjustment = (wholeDollar ? row.adjustment : expected.adjustment) !== 0n || lot.adjustmentCents !== undefined;
    if (showAdjustment === (row.adjustmentText === undefined)) {
      throw new Error(`${label}: adjustment presence on ${lot.description}`);
    }
  });
}

function checkInput(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  label: string,
): Checked {
  if (result.federal.roundingMode !== input.roundingMode) {
    throw new Error(`${label}: result rounding mode does not match the input`);
  }
  const wholeDollar = input.roundingMode === "wholeDollar";
  const mapped: MappedForms = {
    sheets: mapForm8949Sheets(input, result).sheets,
    scheduleD: mapScheduleDFields(input, result),
    form1040: mapForm1040Fields(input, result),
  };
  const { sheets, scheduleD, form1040 } = mapped;
  const part1 = sheets.flatMap((sheet) => (sheet.part1 ? [readPage(1, sheet.part1)] : []));
  const part2 = sheets.flatMap((sheet) => (sheet.part2 ? [readPage(2, sheet.part2)] : []));
  checkRows(orderedLots(input.capitalLots, SHORT_BOXES), part1, wholeDollar, `${label} short`);
  checkRows(orderedLots(input.capitalLots, LONG_BOXES), part2, wholeDollar, `${label} long`);
  const isShortBox = (box: Box): boolean => SHORT_BOXES.some((b) => b === box);
  if (!wholeDollar) {
    for (const box of [...SHORT_BOXES, ...LONG_BOXES]) {
      const pages = isShortBox(box) ? part1 : part2;
      const printed = sumMoney(pages.filter((page) => page.box === box).map((page) => page.totals));
      assertMoney(`${label} Form 8949 box ${box}`, printed, lotsMoney(input.capitalLots, [box]));
    }
  }

  const GROUP_KEYS = ["1b", "2", "3", "8b", "9", "10"] as const;
  const groupBoxes = {
    "1b": ["A", "G"],
    "2": ["B", "H"],
    "3": ["C", "I"],
    "8b": ["D", "J"],
    "9": ["E", "K"],
    "10": ["F", "L"],
  } as const satisfies Record<string, readonly Box[]>;
  const lines = {
    "1b": roundMoney(lotsMoney(input.capitalLots, groupBoxes["1b"]), wholeDollar),
    "2": roundMoney(lotsMoney(input.capitalLots, groupBoxes["2"]), wholeDollar),
    "3": roundMoney(lotsMoney(input.capitalLots, groupBoxes["3"]), wholeDollar),
    "8b": roundMoney(lotsMoney(input.capitalLots, groupBoxes["8b"]), wholeDollar),
    "9": roundMoney(lotsMoney(input.capitalLots, groupBoxes["9"]), wholeDollar),
    "10": roundMoney(lotsMoney(input.capitalLots, groupBoxes["10"]), wholeDollar),
  } as const;
  if (wholeDollar) {
    for (const key of GROUP_KEYS) {
      const boxes: readonly Box[] = groupBoxes[key];
      const pages = isShortBox(mustGet(boxes[0], "box")) ? part1 : part2;
      const printed = sumMoney(pages.filter((page) => boxes.includes(page.box)).map((page) => page.totals));
      assertMoney(`${label} Form 8949 group ${key}`, printed, lines[key]);
    }
  }
  const counts = {
    "1b": input.capitalLots.filter((lot) => (boxOf(lot) === "A" || boxOf(lot) === "G")).length,
    "2": input.capitalLots.filter((lot) => (boxOf(lot) === "B" || boxOf(lot) === "H")).length,
    "3": input.capitalLots.filter((lot) => boxOf(lot) === "C" || boxOf(lot) === "I").length,
    "8b": input.capitalLots.filter((lot) => (boxOf(lot) === "D" || boxOf(lot) === "J")).length,
    "9": input.capitalLots.filter((lot) => (boxOf(lot) === "E" || boxOf(lot) === "K")).length,
    "10": input.capitalLots.filter((lot) => boxOf(lot) === "F" || boxOf(lot) === "L").length,
  };
  const printedGroups = new Map<keyof typeof lines, Money>();
  for (const key of GROUP_KEYS) {
    const printed = readGroup(scheduleD.text, GROUP_FIELDS[key], counts[key] > 0, `${label} Schedule D ${key}`);
    assertMoney(`${label} Schedule D ${key}`, printed, lines[key]);
    printedGroups.set(key, printed);
  }

  const line5 = roundCents(BigInt(input.k1ShortTermCapitalGainCents), wholeDollar);
  const line6 = roundCents(BigInt(input.priorShortTermLossCarryforwardCents), wholeDollar);
  const rounded1231 = roundCents(BigInt(input.form4797Section1231GainCents), wholeDollar);
  const line11 = rounded1231 > 0n ? rounded1231 : 0n;
  const line12 = roundCents(BigInt(input.k1LongTermCapitalGainCents), wholeDollar);
  const dividendCents = input.form1099Divs.reduce(
    (sum, form) => sum + BigInt(form.box2aCapitalGainDistCents),
    0n,
  );
  const line13 = roundCents(dividendCents, wholeDollar);
  const line14 = roundCents(BigInt(input.priorLongTermLossCarryforwardCents), wholeDollar);
  readOptional(scheduleD.text, SCHEDULE_D_FIELDS.line5K1ShortTerm, line5, "nonzero", label);
  readOptional(scheduleD.text, SCHEDULE_D_FIELDS.line6ShortTermCarryover, line6, "positive", label);
  readOptional(scheduleD.text, SCHEDULE_D_FIELDS.line11Form4797, line11, "nonzero", label);
  readOptional(scheduleD.text, SCHEDULE_D_FIELDS.line12K1LongTerm, line12, "nonzero", label);
  readOptional(scheduleD.text, SCHEDULE_D_FIELDS.line13CapGainDistributions, line13, "positive", label);
  readOptional(scheduleD.text, SCHEDULE_D_FIELDS.line14LongTermCarryover, line14, "positive", label);

  const line7 = lines["1b"].gain + lines["2"].gain + lines["3"].gain + line5 - line6;
  const line15 = lines["8b"].gain + lines["9"].gain + lines["10"].gain + line11 + line12 + line13 - line14;
  const line16 = line7 + line15;
  const allowable = line16 >= 0n ? line16 : line16 > -lossLimit(input.filingStatus) ? line16 : -lossLimit(input.filingStatus);
  const printed7 = requireAmount(scheduleD.text, SCHEDULE_D_FIELDS.line7NetShortTerm, label);
  const printed15 = requireAmount(scheduleD.text, SCHEDULE_D_FIELDS.line15NetLongTerm, label);
  const printed16 = requireAmount(scheduleD.text, SCHEDULE_D_FIELDS.line16CombinedGainLoss, label);
  const printed7a = requireAmount(form1040.text, FORM_1040_FIELDS.line7aCapitalGainLoss, label);
  assertCents(`${label} line 7`, printed7, line7);
  assertCents(`${label} line 15`, printed15, line15);
  assertCents(`${label} line 16`, printed16, line16);
  assertTransfer(`${label} Form 1040 line 7a`, allowable, printed7a);
  const engine = result.federal;
  assertCents(`${label} engine line 7`, printed7, BigInt(engine.scheduleD.netShortTermGainLossCents));
  assertCents(`${label} engine line 15`, printed15, BigInt(engine.scheduleD.netLongTermGainLossCents));
  assertCents(`${label} engine line 16`, printed16, BigInt(engine.scheduleD.combinedCapitalGainLossCents));
  assertCents(`${label} engine line 7a`, printed7a, BigInt(engine.scheduleD.allowableCapitalGainLossCents));
  const printed9 = requireAmount(form1040.text, FORM_1040_FIELDS.line9TotalIncome, label);
  const printed10 = optionalAmount(form1040.text, FORM_1040_FIELDS.line10Adjustments);
  const printed11 = requireAmount(form1040.text, FORM_1040_FIELDS.line11aAgi, label);
  const incomeSum = [
    FORM_1040_FIELDS.line1zTotalWages,
    FORM_1040_FIELDS.line2bTaxableInterest,
    FORM_1040_FIELDS.line3bOrdinaryDividends,
    FORM_1040_FIELDS.line4bIraTaxable,
    FORM_1040_FIELDS.line5bPensionsTaxable,
    FORM_1040_FIELDS.line6bSocialSecurityTaxable,
    FORM_1040_FIELDS.line7aCapitalGainLoss,
    FORM_1040_FIELDS.line8OtherIncome,
  ].reduce((sum, name) => sum + optionalAmount(form1040.text, name), 0n);
  assertCents(`${label} line 9`, printed9, incomeSum);
  assertCents(`${label} line 11`, printed11, printed9 - printed10);
  assertCents(`${label} engine line 9`, printed9, BigInt(engine.totalIncomeCents));
  assertCents(`${label} engine line 11`, printed11, BigInt(engine.agiCents));
  checkForm1040Lines(input, result, form1040.text, label, form1040.checkboxes);
  const bothGains = line15 > 0n && line16 > 0n;
  if (scheduleD.checkboxes[SCHEDULE_D_FIELDS.line17BothGainsYes] !== bothGains) {
    throw new Error(`${label}: line 17 yes checkbox`);
  }
  if (scheduleD.checkboxes[SCHEDULE_D_FIELDS.line17BothGainsNo] !== !bothGains) {
    throw new Error(`${label}: line 17 no checkbox`);
  }
  readOptional(
    scheduleD.text,
    SCHEDULE_D_FIELDS.line21AllowableLoss,
    line16 < 0n ? -allowable : 0n,
    "positive",
    label,
  );

  const boxA = sumMoney(part1.filter((page) => page.box === "A").map((page) => page.totals));
  return {
    line1bProceeds: mustGet(printedGroups.get("1b"), "1b").proceeds,
    line1bBasis: mustGet(printedGroups.get("1b"), "1b").basis,
    line3Proceeds: mustGet(printedGroups.get("3"), "3").proceeds,
    line7a: printed7a,
    line9: printed9,
    line11: printed11,
    line16: printed16,
    form8949AProceeds: boxA.proceeds,
    part1Pages: part1.length,
  };
}

export function readBreakAmounts(breaks: TaxCalculationResult["federal"]["individualBreaks"]) {
  return {
    educatorExpenseDeductionCents: breaks?.educatorExpenses?.deductionCents ?? 0,
    studentLoanInterestDeductionCents: breaks?.studentLoanInterest?.deductionCents ?? 0,
    saversCreditCents: breaks?.saversCredit?.creditCents ?? 0,
    adoptionNonrefundableCreditCents: breaks?.adoptionCredit?.nonrefundableCreditCents ?? 0,
    adoptionRefundableCreditCents: breaks?.adoptionCredit?.refundableCreditCents ?? 0,
    form5695PartICreditCents: breaks?.form5695?.partICreditCents ?? 0,
    form5695PartIICreditCents: breaks?.form5695?.partIICreditCents ?? 0,
    mortgageInterestCreditCents: breaks?.form8396?.creditCents ?? 0,
  };
}

export function checkForm1040Lines(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  text: Record<string, string>,
  label: string,
  checkboxes?: Record<string, boolean | string>,
): void {
  const wholeDollar = input.roundingMode === "wholeDollar";
  const engine = result.federal;
  const line = (name: string) => optionalAmount(text, name);
  const exact = (cents: number) => roundCents(BigInt(cents), wholeDollar);
  const floor0 = (value: bigint) => (value > 0n ? value : 0n);
  const F = FORM_1040_FIELDS;
  const careBenefits = exact(engine.form2441?.taxableEmployerBenefitsCents ?? 0);
  const brk = readBreakAmounts(engine.individualBreaks);
  const tipsLine4 = exact(engine.form4137?.unreportedTipsIncomeCents ?? 0);
  const wages8919Line6 = exact(engine.form8919?.totalWagesCents ?? 0);
  const line1h =
    exact(engine.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0) +
    exact(engine.clergyTax?.taxableExcessHousingAllowanceCents ?? 0);
  assertCents(`${label} line 1a`, line(F.line1aWages), exact(engine.wagesCents) - careBenefits - tipsLine4 - wages8919Line6 - line1h);
  assertCents(`${label} line 1c`, line(F.line1cTipIncome), tipsLine4);
  assertCents(`${label} line 1e`, line(F.line1eDependentCareBenefits), careBenefits);
  assertCents(`${label} line 1g`, line(F.line1gForm8919Wages), wages8919Line6);
  assertCents(`${label} line 1h`, line(F.line1hOtherEarnedIncome), line1h);
  assertCents(
    `${label} line 1z`,
    line(F.line1zTotalWages),
    line(F.line1aWages) +
      line(F.line1cTipIncome) +
      line(F.line1eDependentCareBenefits) +
      line(F.line1gForm8919Wages) +
      line(F.line1hOtherEarnedIncome),
  );
  assertCents(`${label} line 2a`, line(F.line2aTaxExemptInterest), exact(engine.taxExemptInterestCents));
  assertCents(`${label} line 2b`, line(F.line2bTaxableInterest), exact(engine.taxableInterestCents));
  assertCents(`${label} line 3a`, line(F.line3aQualifiedDividends), exact(engine.qualifiedDividendsCents));
  assertCents(`${label} line 3b`, line(F.line3bOrdinaryDividends), exact(engine.ordinaryDividendsCents));
  const retirementForms = input.form1099Rs.filter((form) => input.filingStatus === "mfj" || form.owner !== "spouse");
  const pensions = retirementForms.filter((form) => !isIra1099R(form));
  const disasterDeferredNonIra =
    exact(engine.form5329?.totalDisasterDeferredIncomeCents ?? 0) -
    exact(engine.form5329?.primaryDisasterDeferredIraCents ?? 0) -
    exact(engine.form5329?.spouseDisasterDeferredIraCents ?? 0);
  const pensionTaxable =
    roundCents(pensions.reduce((sum, form) => sum + statutory1099RTaxableCents(form), 0n), wholeDollar) -
    disasterDeferredNonIra -
    exact(engine.publicSafety402l?.totalExcludedCents ?? 0);
  const pensionGross = roundCents(pensions.reduce((sum, form) => sum + BigInt(form.box1GrossDistributionCents), 0n), wholeDollar);
  const iraTaxable = exact(engine.taxableIraAndPensionCents) - pensionTaxable;
  const separateIraGross = roundCents(
    retirementForms
      .filter((form) => {
        const ownerForm = form.owner === "spouse" ? engine.spouseForm8606 : engine.form8606;
        return isIra1099R(form) && (!ownerForm || (!isCoveredTraditional1099R(form) && !form.isRothConversion));
      })
      .reduce((sum, form) => sum + BigInt(form.box1GrossDistributionCents), 0n),
    wholeDollar,
  );
  const form8606Gross = [engine.form8606, engine.spouseForm8606].reduce((sum, form) =>
    sum + exact(form?.traditionalIraDistributionsCents ?? 0) + exact(form?.rothConversionCents ?? 0), 0n);
  const iraGross = separateIraGross + form8606Gross > iraTaxable ? separateIraGross + form8606Gross : iraTaxable;
  assertCents(`${label} line 4a`, line(F.line4aIraDistributions), iraGross > iraTaxable ? iraGross : 0n);
  assertCents(`${label} line 4b`, line(F.line4bIraTaxable), iraTaxable);
  assertCents(`${label} line 5a`, line(F.line5aPensionsAnnuities), pensionGross > pensionTaxable ? pensionGross : 0n);
  assertCents(`${label} line 5b`, line(F.line5bPensionsTaxable), pensionTaxable);
  assertCents(`${label} lines 4b+5b`, line(F.line4bIraTaxable) + line(F.line5bPensionsTaxable), exact(engine.taxableIraAndPensionCents));
  assertCents(`${label} line 6a`, line(F.line6aSocialSecurityBenefits), exact(engine.socialSecurityGrossCents ?? 0));
  assertCents(`${label} line 6b`, line(F.line6bSocialSecurityTaxable), exact(engine.socialSecurityTaxableCents ?? 0));
  if (checkboxes) {
    const expected6d =
      result.filingStatus === "mfs" &&
      input.mfsLivedApartAllYear === true &&
      (engine.socialSecurityGrossCents ?? 0) > 0;
    if ((checkboxes[F.line6dMfsLivedApart] ?? false) !== expected6d) {
      throw new Error(`${label} line 6d checkbox ${checkboxes[F.line6dMfsLivedApart]} !== ${expected6d}`);
    }
  }
  assertCents(`${label} line 8`, line(F.line8OtherIncome),
    exact(engine.scheduleCNetProfitCents) + exact(engine.form4797OrdinaryLossCents) + exact(engine.scheduleEOrdinaryIncomeCents) + exact(engine.scheduleF?.line34NetFarmProfitCents ?? 0) + exact(engine.otherIncomeCents));
  assertCents(`${label} line 10`, line(F.line10Adjustments), exact(engine.adjustmentsCents));
  assertCents(`${label} line 11b`, line(F.line11bAgiPage2), line(F.line11aAgi));
  assertCents(`${label} line 12e`, line(F.line12eDeduction), exact(engine.deductionCents));
  assertCents(`${label} line 13a`, line(F.line13aQbiDeduction), exact(engine.qbiDeductionCents));
  assertCents(`${label} line 13b`, line(F.line13bScheduleOneADeductions), exact(engine.obbbDeductionsCents));
  assertCents(`${label} line 14`, line(F.line14TotalDeductions),
    line(F.line12eDeduction) + line(F.line13aQbiDeduction) + line(F.line13bScheduleOneADeductions));
  assertCents(`${label} line 15`, line(F.line15TaxableIncome), floor0(line(F.line11bAgiPage2) - line(F.line14TotalDeductions)));
  assertCents(`${label} engine line 15`, line(F.line15TaxableIncome), exact(engine.taxableIncomeCents));
  assertCents(`${label} line 16`, line(F.line16Tax), exact(engine.incomeTaxCents));
  assertCents(`${label} line 17`, line(F.line17Schedule2Part1), exact(engine.amtCents) + exact(engine.excessAptcRepaymentCents));
  assertCents(`${label} line 18`, line(F.line18TaxPlusSch2), line(F.line16Tax) + line(F.line17Schedule2Part1));
  assertCents(`${label} line 19`, line(F.line19ChildTaxCredit), exact(engine.childTaxCreditAndOdcCents));
  assertCents(`${label} line 20`, line(F.line20Schedule3Credits),
    exact(engine.foreignTaxCreditCents) + exact(engine.childAndDependentCareCreditCents) + exact(brk.saversCreditCents)
    + exact(brk.form5695PartICreditCents) + exact(brk.form5695PartIICreditCents) + exact(engine.scheduleRCreditCents ?? 0)
    + exact(brk.mortgageInterestCreditCents) + exact(engine.priorYearAmtCreditUsedCents) + exact(engine.educationNonrefundableCreditCents)
    + exact(brk.adoptionNonrefundableCreditCents));
  assertCents(`${label} line 21`, line(F.line21TotalCredits), line(F.line19ChildTaxCredit) + line(F.line20Schedule3Credits));
  assertCents(`${label} line 22`, line(F.line22TaxAfterCredits), floor0(line(F.line18TaxPlusSch2) - line(F.line21TotalCredits)));
  assertCents(`${label} line 23`, line(F.line23OtherTaxes), exact(engine.seTaxCents) + exact(engine.niitCents) +
    exact(engine.additionalMedicareTaxCents) + exact(engine.earlyDistributionPenaltyCents) + exact(engine.hsa?.additionalTaxesCents ?? 0) + exact(engine.scheduleH?.totalTaxCents ?? 0)
    + exact(engine.form1099Q?.totalAdditionalTaxCents ?? 0) + exact(engine.form4137?.totalTaxCents ?? 0) + exact(engine.form8919?.totalTaxCents ?? 0)
    + exact(engine.uncollectedFicaTaxCents));
  assertCents(`${label} line 24`, line(F.line24TotalTax), line(F.line22TaxAfterCredits) + line(F.line23OtherTaxes));
  assertCents(`${label} engine line 24`, line(F.line24TotalTax), exact(engine.totalTaxCents));
  const includesSpouse = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
  const owned = <T extends { owner?: string }>(items: readonly T[]): readonly T[] =>
    includesSpouse ? items : items.filter((item) => item.owner !== "spouse");
  const withheld1099 =
    [
      ...owned(input.form1099Ints),
      ...owned(input.form1099Divs),
      ...owned(input.form1099Rs),
      ...owned(input.form1099Necs),
      ...input.form1099Miscs.filter((form) => includesSpouse || (form.owner ?? (form.subjectToSeTax || form.box5FishingBoatProceedsCents > 0 || (form.box6MedicalHealthCarePaymentsCents > 0 && form.box6SubjectToSeTax !== false) ? input.scheduleCOwner : "primary")) !== "spouse"),
    ].reduce((sum, form) => sum + BigInt(form.box4FedWithheldCents), 0n) +
    [...owned(input.form1099Gs), ...owned(input.form1099Ks), ...owned(input.formW2Gs)].reduce(
      (sum, form) => sum + BigInt(form.box4FederalWithholdingCents),
      0n,
    ) +
    owned(input.capitalLots).reduce((sum, lot) => sum + BigInt(lot.box4FedWithheldCents ?? 0), 0n) +
    input.ssa1099s
      .filter((form) => includesSpouse || form.recipient !== "spouse")
      .reduce((sum, form) => sum + BigInt(form.box6FederalTaxWithheldCents), 0n);
  const printed25b = roundCents(withheld1099, wholeDollar);
  assertCents(`${label} line 25a`, line(F.line25aW2Withholding),
    exact(engine.totalWithheldCents) - printed25b - exact(engine.additionalMedicareWithheldCents));
  assertCents(`${label} line 25b`, line(F.line25bForm1099Withholding), printed25b);
  assertCents(`${label} line 25c`, line(F.line25cOtherWithholding), exact(engine.additionalMedicareWithheldCents));
  assertCents(`${label} line 25d`, line(F.line25dTotalWithholding),
    line(F.line25aW2Withholding) + line(F.line25bForm1099Withholding) + line(F.line25cOtherWithholding));
  assertCents(`${label} engine line 25d`, line(F.line25dTotalWithholding), exact(engine.totalWithheldCents));
  assertCents(`${label} line 26`, line(F.line26EstimatedPayments), exact(engine.estimatedPaymentsCents));
  assertCents(`${label} line 27a`, line(F.line27aEarnedIncomeCredit), exact(engine.earnedIncomeCreditCents));
  assertCents(`${label} line 29`, line(F.line29EducationCredit), exact(engine.educationRefundableCreditCents));
  assertCents(`${label} line 28`, line(F.line28AdditionalChildTaxCredit), exact(engine.additionalChildTaxCreditCents));
  assertCents(`${label} line 31`, line(F.line31Schedule3Payments),
    exact(engine.excessSocialSecurityCreditCents) + exact(engine.netPremiumTaxCreditCents) + exact(engine.irc1341?.schedule3Line13zCreditCents ?? 0));
  assertCents(`${label} line 30`, line(F.line30RefundableAdoptionCredit), exact(brk.adoptionRefundableCreditCents));
  assertCents(`${label} line 32`, line(F.line32OtherPayments),
    line(F.line27aEarnedIncomeCredit) + line(F.line28AdditionalChildTaxCredit) + line(F.line29EducationCredit) + line(F.line30RefundableAdoptionCredit) + line(F.line31Schedule3Payments));
  assertCents(`${label} line 33`, line(F.line33TotalPayments),
    line(F.line25dTotalWithholding) + line(F.line26EstimatedPayments) + line(F.line32OtherPayments));
  assertCents(`${label} engine line 33`, line(F.line33TotalPayments), exact(engine.totalPaymentsCents));
  const balance = line(F.line33TotalPayments) - line(F.line24TotalTax);
  assertCents(`${label} line 34`, line(F.line34Overpayment), floor0(balance));
  const penalty = line(F.line38EstimatedTaxPenalty);
  assertCents(`${label} line 38`, penalty, exact(form1040Line38PenaltyCents(engine)));
  assertCents(`${label} line 35a`, line(F.line35aRefunded), floor0(balance - penalty));
  assertCents(`${label} line 37`, line(F.line37AmountOwed), floor0(penalty - balance));
}

export function checkDraft(draft: TaxReturnInputDraft, label: string): Checked {
  const input = TaxReturnInputSchema.parse(draft);
  return checkInput(input, calculateReturn(input), label);
}

export { checkInput, requireAmount };

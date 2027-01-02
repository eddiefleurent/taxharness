export const HI_N15_FIELDS = {
  partYearFromDate: "text1",
  partYearToDate: "text2",
  partYearMark: "ckbox1.0.0",
  nonresidentMark: "ckbox1.0.1",
  singleMark: "CB SINGLE",
  mfjMark: "CB MFJ",
  mfsMark: "CB MFS",
  hohMark: "CB HOH",
  qssMark: "CB QW",
  yourself65Mark: "ckbox1.3.0",
  spouse65Mark: "ckbox1.3.1",
  exemptions6ab: "6B",
  dependentsCount: "6C",
  exemptionsTotalCount: "6E",
  wagesColA: "7a.0",
  wagesColB: "7a.1",
  totalIncomeColA: "20a.0",
  totalIncomeColB: "20a.1",
  totalAdjustmentsColA: "34a",
  totalAdjustmentsColB: "34b",
  agiColA: "35a",
  agiColB: "35b",
  federalAgi36: "36",
  hiAgiRatio: "37",
  itemized39: "39",
  standardFull40a: "40a",
  standardProrated40b: "40b",
  afterDeduction41: "41",
  blindYourselfMark: "ckbx42.0",
  blindSpouseMark: "ckbx42.1",
  exemptionFull42a: "42a",
  exemptionProrated42b: "42b",
  taxableIncome43: "43",
  tax44: "44",
  taxRateScheduleMark: "ckbxTax2",
  foodExcise45: "45",
  cdcc47: "47",
  scheduleCrRefundable49: "49",
  totalRefundable50: "50",
  adjustedTaxLiability51: "51",
  nonrefundableCredits52: "52",
  balance53: "53",
  withholding54: "54",
  estimatedPayments55: "55",
  totalPayments58: "58",
  overpaid59: "59",
  line62: "62",
  appliedNextYear63: "63",
  refund64a: "64a",
  amountOwed65: "65",
  paymentAmount66: "66",
} as const;

const n15Names2026: Readonly<Record<string, string>> = {
  "43": "45",
  "44": "46",
  "45": "47",
  "47": "49",
  "49": "51",
  "50": "52",
  "51": "53",
  "52": "54",
  "53": "55",
  "54": "56",
  "55": "57",
  "58": "60",
  "59": "61",
  "62": "64",
  "63": "65",
  "64a": "66",
  "65": "67",
  "66": "68",
};

export function hiN15Field2026(field: string): string {
  return n15Names2026[field] ?? field;
}

function renameFields<K extends string>(fields: Readonly<Record<K, string>>): Record<K, string> {
  const mapped: Record<K, string> = { ...fields };
  for (const key in mapped) mapped[key] = hiN15Field2026(mapped[key]);
  return mapped;
}

const n15Fields2026 = renameFields(HI_N15_FIELDS);

export function hiN15FieldsForYear(taxYear?: number): Readonly<Record<keyof typeof HI_N15_FIELDS, string>> {
  return (taxYear ?? 0) >= 2026 ? n15Fields2026 : HI_N15_FIELDS;
}

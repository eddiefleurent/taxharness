export const NE_1040N_FIELDS = {
  personalExemptionsSelf: "4a",
  personalExemptionsSpouse: "4b",
  personalExemptionsDependents: "4c",
  personalExemptionsTotal: "4",
  federalAgi: "5",
  standardDeduction: "6",
  totalItemized: "7",
  stateLocalTaxes: "8",
  neItemized: "9",
  deduction: "10",
  incomeBeforeAdjustments: "11",
  adjustmentsIncreasing: "12",
  adjustmentsDecreasing: "13",
  taxableIncome: "14",
  taxBeforeCredits: "15",
  otherTaxA: "16a",
  otherTaxB: "16b",
  otherTaxTotal: "16c",
  otherTax: "16",
  taxBeforePersonalCredit: "17",
  personalExemptionCredit: "18",
  otherStateCredit: "19",
  elderlyDisabledCredit: "20",
  cdccNonrefundable: "23",
  totalNonrefundableCredits: "34",
  taxAfterCredits: "35",
  withholdingW2: "36",
  withholdingOther: "37",
  withholdingK1n: "38",
  ptetCredit: "39",
  estimatedPayments: "40",
  cdccRefundable: "42",
  eitcRefundable: "44",
  totalPayments: "53",
  actualTaxPaid: "55",
  penalty: "56",
  totalTaxPenalty: "57",
  useTax: "58",
  amountOwed: "59",
  overpayment: "60",
  appliedNextYear: "61",
  donations: "62",
  refund: "63",
} as const;

export function ne1040nFieldForYear(field: string, taxYear?: number): string {
  return taxYear === 2026 && /^(?:5[2-9]|6[0-3])$/.test(field) ? String(Number(field) + 1) : field;
}

const ne1040nFields2026 = {
  ...NE_1040N_FIELDS,
  totalPayments: ne1040nFieldForYear(NE_1040N_FIELDS.totalPayments, 2026),
  actualTaxPaid: ne1040nFieldForYear(NE_1040N_FIELDS.actualTaxPaid, 2026),
  penalty: ne1040nFieldForYear(NE_1040N_FIELDS.penalty, 2026),
  totalTaxPenalty: ne1040nFieldForYear(NE_1040N_FIELDS.totalTaxPenalty, 2026),
  useTax: ne1040nFieldForYear(NE_1040N_FIELDS.useTax, 2026),
  amountOwed: ne1040nFieldForYear(NE_1040N_FIELDS.amountOwed, 2026),
  overpayment: ne1040nFieldForYear(NE_1040N_FIELDS.overpayment, 2026),
  appliedNextYear: ne1040nFieldForYear(NE_1040N_FIELDS.appliedNextYear, 2026),
  donations: ne1040nFieldForYear(NE_1040N_FIELDS.donations, 2026),
  refund: ne1040nFieldForYear(NE_1040N_FIELDS.refund, 2026),
};

export function ne1040nFieldsForYear(taxYear?: number) {
  return taxYear === 2026 ? ne1040nFields2026 : NE_1040N_FIELDS;
}

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;
const p3 = (path: string) => `topmostSubform[0].Page3[0].${path}`;

export const SCHEDULE_E_FIELDS = {
  line19OtherDescription: p1("Table_Expenses[0].Line19[0].f1_64[0]"),
  line23aTotalRents: p1("f1_77[0]"),
  line23bTotalRoyalties: p1("f1_78[0]"),
  line23cTotalMortgageInterest: p1("f1_79[0]"),
  line23dTotalDepreciation: p1("f1_80[0]"),
  line23eTotalExpenses: p1("f1_81[0]"),
  line24TotalIncome: p1("f1_82[0]"),
  line25TotalLosses: p1("f1_83[0]"),
  line26PartOneTotal: p1("f1_84[0]"),
  line27PriorUnallowedYes: p2("c2_1[0]"),
  line27PriorUnallowedNo: p2("c2_1[1]"),
  line29aPassiveIncomeTotal: p2("f2_36[0]"),
  line29aNonpassiveIncomeTotal: p2("f2_39[0]"),
  line29bPassiveLossTotal: p2("f2_40[0]"),
  line29bNonpassiveLossTotal: p2("f2_42[0]"),
  line29bSection179Total: p2("f2_43[0]"),
  line30TotalK1Income: p2("f2_45[0]"),
  line31TotalK1Losses: p2("f2_46[0]"),
  line32PartTwoTotal: p2("f2_47[0]"),
  line41TotalIncomeOrLoss: p2("f2_78[0]"),
  line43ReProReconciliation: p2("f2_80[0]"),
} as const;

const COL_ROWS = ["RowA", "RowB", "RowC"] as const;
const colField = (col: 0 | 1 | 2) => {
  const row = COL_ROWS[col];
  return {
    address: p1(`Table_Line1a[0].${row}[0].f1_${3 + col}[0]`),
    type: p1(`Table_Line1b[0].${row}[0].f1_${6 + col}[0]`),
    fairRentalDays: p1(`Table_Line2[0].${row}[0].f1_${9 + col * 2}[0]`),
    personalUseDays: p1(`Table_Line2[0].${row}[0].f1_${10 + col * 2}[0]`),
    qjv: p1(`Table_Line2[0].${row}[0].c1_${3 + col}[0]`),
    line3Rents: p1(`Table_Income[0].Line3[0].f1_${16 + col}[0]`),
    line4Royalties: p1(`Table_Income[0].Line4[0].f1_${19 + col}[0]`),
    line5Advertising: p1(`Table_Expenses[0].Line5[0].f1_${22 + col}[0]`),
    line6AutoTravel: p1(`Table_Expenses[0].Line6[0].f1_${25 + col}[0]`),
    line7Cleaning: p1(`Table_Expenses[0].Line7[0].f1_${28 + col}[0]`),
    line8Commissions: p1(`Table_Expenses[0].Line8[0].f1_${31 + col}[0]`),
    line9Insurance: p1(`Table_Expenses[0].Line9[0].f1_${34 + col}[0]`),
    line10LegalProfessional: p1(`Table_Expenses[0].Line10[0].f1_${37 + col}[0]`),
    line11ManagementFees: p1(`Table_Expenses[0].Line11[0].f1_${40 + col}[0]`),
    line12MortgageInterest: p1(`Table_Expenses[0].Line12[0].f1_${43 + col}[0]`),
    line13OtherInterest: p1(`Table_Expenses[0].Line13[0].f1_${46 + col}[0]`),
    line14Repairs: p1(`Table_Expenses[0].Line14[0].f1_${49 + col}[0]`),
    line15Supplies: p1(`Table_Expenses[0].Line15[0].f1_${52 + col}[0]`),
    line16Taxes: p1(`Table_Expenses[0].Line16[0].f1_${55 + col}[0]`),
    line17Utilities: p1(`Table_Expenses[0].Line17[0].f1_${58 + col}[0]`),
    line18Depreciation: p1(`Table_Expenses[0].Line18[0].f1_${61 + col}[0]`),
    line19OtherExpenses: p1(`Table_Expenses[0].Line19[0].f1_${65 + col}[0]`),
    line20TotalExpenses: p1(`Table_Expenses[0].Line20[0].f1_${68 + col}[0]`),
    line21Net: p1(`Table_Expenses[0].Line21[0].f1_${71 + col}[0]`),
    line22DeductibleLoss: p1(`Table_Expenses[0].Line22[0].f1_${74 + col}[0]`),
  };
};

export const SCHEDULE_E_PROPERTY_COLUMNS = [colField(0), colField(1), colField(2)] as const;

const K1_ROWS = ["RowA", "RowB", "RowC", "RowD"] as const;
const k1Row = (idx: 0 | 1 | 2 | 3) => {
  const row = K1_ROWS[idx];
  return {
    name: p2(`Table_Line28a-f[0].${row}[0].f2_${3 + idx * 3}[0]`),
    code: p2(`Table_Line28a-f[0].${row}[0].f2_${4 + idx * 3}[0]`),
    foreign: p2(`Table_Line28a-f[0].${row}[0].c2_${2 + idx * 3}[0]`),
    ein: p2(`Table_Line28a-f[0].${row}[0].f2_${5 + idx * 3}[0]`),
    basisRequired: p2(`Table_Line28a-f[0].${row}[0].c2_${3 + idx * 3}[0]`),
    notAtRisk: p2(`Table_Line28a-f[0].${row}[0].c2_${4 + idx * 3}[0]`),
    passiveLoss: p2(`Table_Line28g-k[0].${row}[0].f2_${15 + idx * 5}[0]`),
    passiveIncome: p2(`Table_Line28g-k[0].${row}[0].f2_${16 + idx * 5}[0]`),
    nonpassiveLoss: p2(`Table_Line28g-k[0].${row}[0].f2_${17 + idx * 5}[0]`),
    section179: p2(`Table_Line28g-k[0].${row}[0].f2_${18 + idx * 5}[0]`),
    nonpassiveIncome: p2(`Table_Line28g-k[0].${row}[0].f2_${19 + idx * 5}[0]`),
  };
};

export const SCHEDULE_E_PART_II_ROWS = [k1Row(0), k1Row(1), k1Row(2), k1Row(3)] as const;

const SCHEDULE_E_FIELDS_2026 = {
  line19OtherDescription: p1("Table_Expenses[0].Line19[0].f1_82[0]"),
  line23aTotalRents: p1("f1_95[0]"),
  line23bTotalRoyalties: p1("f1_96[0]"),
  line23cTotalMortgageInterest: p1("f1_97[0]"),
  line23dTotalDepreciation: p1("f1_98[0]"),
  line23eTotalExpenses: p1("f1_99[0]"),
  line24TotalIncome: p2("f2_3[0]"),
  line25TotalLosses: p2("f2_4[0]"),
  line26PartOneTotal: p2("f2_5[0]"),
  line27PriorUnallowedYes: p2("c2_1[0]"),
  line27PriorUnallowedNo: p2("c2_1[1]"),
  line29aPassiveIncomeTotal: p2("f2_39[0]"),
  line29aNonpassiveIncomeTotal: p2("f2_42[0]"),
  line29bPassiveLossTotal: p2("f2_43[0]"),
  line29bNonpassiveLossTotal: p2("f2_45[0]"),
  line29bSection179Total: p2("f2_46[0]"),
  line30TotalK1Income: p2("f2_48[0]"),
  line31TotalK1Losses: p2("f2_49[0]"),
  line32PartTwoTotal: p2("f2_50[0]"),
  line41TotalIncomeOrLoss: p3("f3_4[0]"),
  line43ReProReconciliation: p3("Line42_ReadOrder[0].f3_6[0]"),
} as const;

const colField2026 = (col: 0 | 1 | 2) => {
  const row = COL_ROWS[col];
  return {
    address: p1(`Line1aTable[0].${row}[0].f1_${3 + col * 5}[0]`),
    type: p1(`Table_Line1b[0].${row}[0].f1_${18 + col}[0]`),
    fairRentalDays: p1(`Table_Line2[0].${row}[0].f1_${21 + col * 2}[0]`),
    personalUseDays: p1(`Table_Line2[0].${row}[0].f1_${22 + col * 2}[0]`),
    qjv: p1(`Table_Line2[0].${row}[0].c1_${3 + col}[0]`),
    line3Rents: p1(`Table_Income[0].Line3[0].f1_${28 + col}[0]`),
    line4Royalties: p1(`Table_Income[0].Line4[0].f1_${31 + col}[0]`),
    line5Advertising: p1(`Table_Expenses[0].Line5[0].f1_${34 + col}[0]`),
    line6AutoTravel: p1(`Table_Expenses[0].Line6[0].f1_${37 + col}[0]`),
    line7Cleaning: p1(`Table_Expenses[0].Line7[0].f1_${40 + col}[0]`),
    line8Commissions: p1(`Table_Expenses[0].Line8[0].f1_${43 + col}[0]`),
    line9Insurance: p1(`Table_Expenses[0].Line9[0].f1_${46 + col}[0]`),
    line10LegalProfessional: p1(`Table_Expenses[0].Line10[0].f1_${49 + col}[0]`),
    line11ManagementFees: p1(`Table_Expenses[0].Line11[0].f1_${52 + col}[0]`),
    line12MortgageInterest: p1(`Table_Expenses[0].Line12[0].f1_${55 + col}[0]`),
    line13OtherInterest: p1(`Table_Expenses[0].Line13b[0].f1_${64 + col}[0]`),
    line14Repairs: p1(`Table_Expenses[0].Line14[0].f1_${67 + col}[0]`),
    line15Supplies: p1(`Table_Expenses[0].Line15[0].f1_${70 + col}[0]`),
    line16Taxes: p1(`Table_Expenses[0].Line16[0].f1_${73 + col}[0]`),
    line17Utilities: p1(`Table_Expenses[0].Line17[0].f1_${76 + col}[0]`),
    line18Depreciation: p1(`Table_Expenses[0].Line18[0].f1_${79 + col}[0]`),
    line19OtherExpenses: p1(`Table_Expenses[0].Line19[0].f1_${83 + col}[0]`),
    line20TotalExpenses: p1(`Table_Expenses[0].Line20[0].f1_${86 + col}[0]`),
    line21Net: p1(`Table_Expenses[0].Line21[0].f1_${89 + col}[0]`),
    line22DeductibleLoss: p1(`Table_Expenses[0].Line22[0].f1_${92 + col}[0]`),
  };
};

const SCHEDULE_E_PROPERTY_COLUMNS_2026 = [colField2026(0), colField2026(1), colField2026(2)] as const;

const k1Row2026 = (idx: 0 | 1 | 2 | 3) => {
  const row = K1_ROWS[idx];
  return {
    name: p2(`Table_Line28a-f[0].${row}[0].f2_${6 + idx * 3}[0]`),
    code: p2(`Table_Line28a-f[0].${row}[0].f2_${7 + idx * 3}[0]`),
    foreign: p2(`Table_Line28a-f[0].${row}[0].c2_${2 + idx * 3}[0]`),
    ein: p2(`Table_Line28a-f[0].${row}[0].f2_${8 + idx * 3}[0]`),
    basisRequired: p2(`Table_Line28a-f[0].${row}[0].c2_${3 + idx * 3}[0]`),
    notAtRisk: p2(`Table_Line28a-f[0].${row}[0].c2_${4 + idx * 3}[0]`),
    passiveLoss: p2(`Table_Line28g-k[0].${row}[0].f2_${18 + idx * 5}[0]`),
    passiveIncome: p2(`Table_Line28g-k[0].${row}[0].f2_${19 + idx * 5}[0]`),
    nonpassiveLoss: p2(`Table_Line28g-k[0].${row}[0].f2_${20 + idx * 5}[0]`),
    section179: p2(`Table_Line28g-k[0].${row}[0].f2_${21 + idx * 5}[0]`),
    nonpassiveIncome: p2(`Table_Line28g-k[0].${row}[0].f2_${22 + idx * 5}[0]`),
  };
};

const SCHEDULE_E_PART_II_ROWS_2026 = [k1Row2026(0), k1Row2026(1), k1Row2026(2), k1Row2026(3)] as const;

export function scheduleEFieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? SCHEDULE_E_FIELDS_2026 : SCHEDULE_E_FIELDS;
}

export function scheduleEPropertyColumnsForYear(taxYear: number) {
  return taxYear >= 2026 ? SCHEDULE_E_PROPERTY_COLUMNS_2026 : SCHEDULE_E_PROPERTY_COLUMNS;
}

export function scheduleEPartIIRowsForYear(taxYear: number) {
  return taxYear >= 2026 ? SCHEDULE_E_PART_II_ROWS_2026 : SCHEDULE_E_PART_II_ROWS;
}

export interface RenderedScheduleEProperty {
  label: string;
  propertyType: string;
  isRoyalty: boolean;
  fairRentalDays?: number;
  personalUseDays?: number;
  qjv?: boolean;
  rentsCents: number;
  royaltiesCents: number;
  advertisingCents: number;
  autoAndTravelCents: number;
  cleaningAndMaintenanceCents: number;
  commissionsCents: number;
  insuranceCents: number;
  legalAndProfessionalCents: number;
  managementFeesCents: number;
  mortgageInterestCents: number;
  otherInterestCents: number;
  repairsCents: number;
  suppliesCents: number;
  taxesCents: number;
  utilitiesCents: number;
  depreciationCents: number;
  otherExpensesCents: number;
  otherExpenseDescription?: string;
  totalExpensesCents: number;
  line21Cents: number;
  line22DeductibleLossCents: number;
  netScheduleECents: number;
}

export interface RenderedScheduleEK1 {
  entityName: string;
  entityType: "P" | "S";
  ein?: string;
  foreignPartnership: boolean;
  basisComputationRequired: boolean;
  someNotAtRisk: boolean;
  passiveLossAllowedCents: number;
  passiveIncomeCents: number;
  nonpassiveLossAllowedCents: number;
  section179Cents: number;
  nonpassiveIncomeCents: number;
  hasPriorUnallowedLoss: boolean;
}

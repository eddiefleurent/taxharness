import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const SCHEDULE_F_FIELDS = {
  lineAPrincipalCrop: p1("f1_3[0]"),
  lineBAgriculturalCode: p1("CombField_LineB[0].f1_4[0]"),
  accountingCash: p1("LineC_ReadOrder[0].c1_1[0]"),
  accountingAccrual: p1("LineC_ReadOrder[0].c1_1[1]"),
  materialParticipationYes: p1("c1_2[0]"),
  materialParticipationNo: p1("c1_2[1]"),
  line1aPurchasedLivestockSales: p1("f1_6[0]"),
  line1bPurchasedLivestockBasis: p1("f1_7[0]"),
  line1cPurchasedLivestockNet: p1("f1_8[0]"),
  line2RaisedSales: p1("f1_9[0]"),
  line3bCooperativeDistributionsTaxable: p1("f1_11[0]"),
  line4bAgriculturalProgramsTaxable: p1("f1_13[0]"),
  line8OtherFarmIncome: p1("f1_21[0]"),
  line9GrossIncome: p1("f1_22[0]"),
  line12ConservationExpenses: p1("Lines10-22[0].f1_25[0]"),
  line32aOtherExpensesDesc: p1("f1_47[0]"),
  line32aOtherExpensesAmount: p1("f1_48[0]"),
  line33TotalExpenses: p1("f1_59[0]"),
  line34NetFarmProfit: p1("f1_60[0]"),
  line36aAllAtRisk: p1("c1_6[0]"),
  line36bSomeNotAtRisk: p1("c1_6[1]"),
  line37Sales: p2("f2_1[0]"),
  line38aCooperativeTotal: p2("Line38a_ReadOrder[0].f2_2[0]"),
  line38bCooperativeTaxable: p2("f2_3[0]"),
  line39aAgProgramsTotal: p2("Line39a_ReadOrder[0].f2_4[0]"),
  line39bAgProgramsTaxable: p2("f2_5[0]"),
  line40aCccLoansElection: p2("f2_6[0]"),
  line40bCccLoansForfeited: p2("Line40b_ReadOrder[0].f2_7[0]"),
  line40cCccLoansForfeitedTaxable: p2("f2_8[0]"),
  line41CropInsurance: p2("f2_9[0]"),
  line42CustomHire: p2("f2_10[0]"),
  line43OtherIncome: p2("f2_11[0]"),
  line44SubtotalIncome: p2("f2_12[0]"),
  line45BeginningInventory: p2("Line45_ReadOrder[0].f2_13[0]"),
  line46CostOfPurchases: p2("f2_14[0]"),
  line47TotalInventory: p2("f2_15[0]"),
  line48EndingInventory: p2("f2_16[0]"),
  line49CostOfProductsSold: p2("f2_17[0]"),
  line50GrossIncome: p2("f2_18[0]"),
} as const;

const SCHEDULE_F_FIELDS_2026 = {
  ...SCHEDULE_F_FIELDS,
  line32aOtherExpensesDesc: p1("f1_48[0]"),
  line32aOtherExpensesAmount: p1("f1_49[0]"),
  line33TotalExpenses: p1("f1_60[0]"),
  line34NetFarmProfit: p1("f1_61[0]"),
} as const;

export function scheduleFFieldsForYear(taxYear: number) {
  return taxYear >= 2026 ? SCHEDULE_F_FIELDS_2026 : SCHEDULE_F_FIELDS;
}

export function scheduleFTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const f = result.federal.scheduleF;
  return f !== undefined && (f.line9GrossIncomeCents !== 0 || f.line33TotalExpensesCents !== 0 || f.line34NetFarmProfitCents !== 0);
}

export function mapScheduleFFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const f = federal.scheduleF;
  if (!f) return out.done();

  const F = scheduleFFieldsForYear(federal.taxYear);
  const sf = input.scheduleF;
  if (f.accountingMethod === "accrual" && !f.partIII) {
    out.diverge(
      divergence(
        "SCHEDULE_F_ACCRUAL_PART_III_MISSING",
        "Schedule F",
        "accrual accounting method requires Part III income and inventory details (lines 37-50).",
      ),
    );
    return out.done();
  }

  if (sf?.principalCropOrActivity) out.note(F.lineAPrincipalCrop, sf.principalCropOrActivity);
  if (sf?.activityCode) out.note(F.lineBAgriculturalCode, sf.activityCode);
  out.check(f.accountingMethod === "accrual" ? F.accountingAccrual : F.accountingCash, true);
  out.check(sf?.materialParticipation === false ? F.materialParticipationNo : F.materialParticipationYes, true);

  if (f.accountingMethod === "accrual" && f.partIII) {
    const p = f.partIII;
    out.nonZero(F.line37Sales, p.line37SalesCents);
    out.nonZero(F.line38aCooperativeTotal, p.line38aCooperativeTotalCents);
    out.nonZero(F.line38bCooperativeTaxable, p.line38bCooperativeTaxableCents);
    out.nonZero(F.line39aAgProgramsTotal, p.line39aAgProgramsTotalCents);
    out.nonZero(F.line39bAgProgramsTaxable, p.line39bAgProgramsTaxableCents);
    out.nonZero(F.line40aCccLoansElection, p.line40aCccLoansElectionCents);
    out.nonZero(F.line40bCccLoansForfeited, p.line40bCccLoansForfeitedCents);
    out.nonZero(F.line40cCccLoansForfeitedTaxable, p.line40cCccLoansForfeitedTaxableCents);
    out.nonZero(F.line41CropInsurance, p.line41CropInsuranceCents);
    out.nonZero(F.line42CustomHire, p.line42CustomHireCents);
    out.nonZero(F.line43OtherIncome, p.line43OtherIncomeCents);
    out.amount(F.line44SubtotalIncome, p.line44SubtotalIncomeCents);
    out.nonZero(F.line45BeginningInventory, p.line45BeginningInventoryCents);
    out.nonZero(F.line46CostOfPurchases, p.line46CostOfPurchasesCents);
    out.amount(F.line47TotalInventory, p.line47TotalInventoryCents);
    out.nonZero(F.line48EndingInventory, p.line48EndingInventoryCents);
    out.amount(F.line49CostOfProductsSold, p.line49CostOfProductsSoldCents);
    out.amount(F.line50GrossIncome, p.line50GrossIncomeCents);
  } else {
    out.nonZero(F.line1aPurchasedLivestockSales, f.line1aResaleSalesCents);
    out.nonZero(F.line1bPurchasedLivestockBasis, f.line1bResaleCostCents);
    out.nonZero(F.line1cPurchasedLivestockNet, f.line1cResaleProfitCents);
    out.nonZero(F.line2RaisedSales, f.line2RaisedSalesCents);
    out.nonZero(F.line3bCooperativeDistributionsTaxable, f.line3bCooperativeCents);
    out.nonZero(F.line4bAgriculturalProgramsTaxable, f.line4bAgProgramsCents);
    out.nonZero(F.line8OtherFarmIncome, f.line8OtherIncomeCents);
    out.amount(F.line9GrossIncome, f.line9GrossIncomeCents);
  }

  out.nonZero(F.line12ConservationExpenses, f.line12ConservationDeductionCents);
  if (f.otherFarmExpensesCents > 0) {
    out.note(F.line32aOtherExpensesDesc, "Other farm operating expenses");
    out.amount(F.line32aOtherExpensesAmount, f.otherFarmExpensesCents);
  }
  out.amount(F.line33TotalExpenses, f.line33TotalExpensesCents);
  out.amount(F.line34NetFarmProfit, f.line34NetFarmProfitCents);
  if (f.line34NetFarmProfitCents < 0) {
    out.check(f.allInvestmentAtRisk ? F.line36aAllAtRisk : F.line36bSomeNotAtRisk, true);
  }
  return out.done();
}

const pitRes2026Names: Readonly<Record<string, string>> = {
  taxPayerID: "PITRES_PrimaryId",
  spouseTaxpayerID: "PITRES_SpouseId",
  ln01ColB: "PITRES_ColBFederalAGI",
  ln02ColB: "PITRES_ColBInterestOutsideDE",
  ln03ColB: "PITRES_ColBFiduciaryAdjustment",
  ln04ColB: "PITRES_ColBAddSubTotal",
  ln05ColB: "PITRES_ColBInterestReceived",
  ln06ColB: "PITRES_ColBPensionExclusions",
  ln07ColB: "PITRES_ColBDEStateTaxRefund",
  ln08ColB: "PITRES_ColBTaxableSocSec",
  ln08bColB: "PITRES_ColBTuitionProgram",
  ln09ColB: "PITRES_ColBSubSubtotal",
  ln10ColB: "PITRES_ColBSubtractionsSubtotal",
  ln11ColB: "PITRES_ColBExclusionForCertainPersons",
  ln12ColB: "PITRES_ColBTaxModDEAGI",
  ln13ColB: "PITRES_ColBTotalItemDeduction",
  ln14ColB: "PITRES_ColBForeignTaxesPaid",
  ln15ColB: "PITRES_ColBCharitableMileage",
  ln16ColB: "PITRES_ColBActiveLaborOrganization",
  ln17ColB: "PITRES_ColBDeductionsSubtotal",
  ln18ColB: "PITRES_ColBTaxCreditAdj",
  ln19ColB: "PITRES_ColBDeductionstotal",
  ln20ColB: "PITRES_ColBDeductionAmount",
  ln21ColB: "PITRES_ColBAddlStandardDeduction",
  ln22ColB: "PITRES_ColBTotalDeductions",
  ln23ColB: "PITRES_ColBTaxableIncome",
  ln24ColB: "PITRES_ColBTaxLiability",
  ln25ColB: "PITRES_ColBTaxLumpSum",
  ln26ColB: "PITRES_ColBTotalTax",
  ln27aColB: "PITRES_ColBExemptionAmount",
  ln27bColB: "PITRES_ColBBoxesMultiplied",
  ln28ColB: "PITRES_ColBTaxImposedState",
  ln29ColB: "PITRES_ColBFirefighterCredit",
  ln30ColB: "PITRES_ColBOthNonRefundableCrd",
  ln31ColB: "PITRES_ColBChildCareCredit",
  ln32ColB: "PITRES_ColBTotalNonRefundableCrd",
  ln33ColB: "PITRES_ColBBalanceAmt",
  ln34ColB: "PITRES_ColBEarnedIncomeCrd",
  ln35ColB: "PITRES_ColBDETaxWithheld",
  ln36ColB: "PITRES_ColBEstimatedTaxPaid",
  ln37ColB: "PITRES_ColBSCorpPayments",
  ln38ColB: "PITRES_ColBRefundBusCrd",
  ln39ColB: "PITRES_ColBCapitalGains",
  ln40ColB: "PITRES_ColBTotalRefundableCrd",
  ln41ColB: "PITRES_ColBBalanceDue",
  ln42ColB: "PITRES_ColBOverpayment",
  ln43ColB: "PITRES_ColBContributionsToSpecialFunds",
  ln44ColB: "PITRES_ColBCarryForward",
  ln45ColB: "PITRES_ColBPenaltiesAndInterest",
  ln46ColB: "PITRES_ColBNetBalanceDue",
  ln47ColB: "PITRES_ColBNetRefundDue",
  ln27aNoOfExemptionsColB: "PITRES_ColBNumberOfExemptions",
  ln27bnumberBoxesChecked: "PITRES_ColANumberOfCheckboxes",
  ln27bChkBoxSelfOver65: "PITRES_ColBSelf60OrOver",
  ln27bChkBoxSpouseOver65: "PITRES_ColASpouse60OrOver",
  filingStatusRadio: "PITRES_FS",
  eitcRefundable: "PITRES_ColAEICRefundableRadio",
  amendedChk: "PITRES_Amended",
  ln48ColB: "PITRES_AmdColBTotalRefCrds",
  ln49ColB: "PITRES_AmdColBAmountPaid",
  ln50ColB: "PITRES_AmdColBStartingSubtotal",
  ln51ColB: "PITRES_AmdColBRefundReceived",
  ln52ColB: "PITRES_AmdColBCarryfwdOriginalReturn",
  ln53ColB: "PITRES_AmdColBSubtotal",
  ln54ColB: "PITRES_AmdColBBalanceDue",
  ln55ColB: "PITRES_AmdColBOverpayment",
  ln56ColB: "PITRES_AmdCarryForward",
  ln57ColB: "PITRES_AmdPenaltiesAndInterest",
  ln58ColB: "PITRES_AmdNetBalanceDue",
  ln59ColB: "PITRES_AmdNetRefundDue",
  amendedFederal: "PITRES_amendedFederal",
  auditAdvised: "PITRES_auditAdvised",
  protectiveClaim: "PITRES_protectiveClaim",
  ln60Detail: "PITRES_ln60Detail",
  ln62Detail: "PITRES_ln62Detail",
};

export function dePitResFieldForYear(field: string, taxYear?: number): string {
  return (taxYear ?? 2025) >= 2026 ? (pitRes2026Names[field] ?? field) : field;
}

export function dePitNonFieldForYear(field: string, taxYear?: number): string {
  if ((taxYear ?? 2025) < 2026) return field;
  if (field === "filingStatus") return "PITNON_FS";
  const extraL = /^ln(?:3[1-9]|4[0-8])[ab]?ColA$/.test(field) ? "l" : "";
  return `PITNON_${extraL}${field}`;
}

export function deFieldsForYear<K extends string>(
  fields: Readonly<Record<K, string>>,
  rename: (field: string) => string,
): Record<K, string> {
  const mapped: Record<K, string> = { ...fields };
  for (const key in mapped) mapped[key] = rename(mapped[key]);
  return mapped;
}

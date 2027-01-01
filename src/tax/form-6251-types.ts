import type { AmtForm1116BasketsInputs } from "./credits.js";

export interface Form6251Inputs {
  isoBargainElementCents: number;
  privateActivityBondInterestCents?: number;
  qsbsAmtPreferenceCents?: number;
  otherAmtPreferencesCents?: number;
  taxRefundCents?: number;
  independentProducerExcessIdcCents?: number;
  unrecapturedSection1250GainCents?: number;
  rate28GainCents?: number;
  scheduleDLine10Cents?: number;
  priorYearAmtCreditCents: number;
  taxableIncomeBeforeFloorCents: number;
  taxableIncomeCents: number;
  netCapitalGainCents: number;
  deductionUsed: "standard" | "itemized";
  deductionCents: number;
  saltCappedCents: number;
  otherTaxesCents?: number;
  section68ReductionCents?: number;
  amtLine3aExcludedDeductionsCents?: number;
  form1116Itemized?: { mortgageInterestCents: number; investmentInterestCents: number };
  taxAfterForeignCreditCents: number;
  appliedForeignTaxCreditCents: number;
  amtForm1116Baskets?: AmtForm1116BasketsInputs;
  seniorDeductionCents?: number;
  kiddieTaxApplies?: boolean;
  childEarnedIncomeCents?: number;
  form2555StackingCents?: number;
}

export interface Form6251AmtFtcBaskets {
  passiveAllowedCreditCents: number;
  generalAllowedCreditCents: number;
  foreignBranchAllowedCreditCents: number;
  section951aAllowedCreditCents: number;
  tentativeMinimumTaxCapCents: number;
  tentativeMinimumTaxCapAppliedCents: number;
}

export interface Form6251Result {
  netCapitalGainCents: number;
  unrecapturedSection1250GainCents?: number;
  rate28GainCents?: number;
  isoBargainElementCents: number;
  privateActivityBondInterestCents: number;
  qsbsAmtPreferenceCents?: number;
  otherAmtPreferencesCents?: number;
  taxRefundCents?: number;
  independentProducerIdcAmtPreferenceCents?: number;
  deductionAddBackCents: number;
  seniorDeductionAddBackCents: number;
  amtiCents: number;
  mfsHighIncomeAdjustmentCents: number;
  baseExemptionCents: number;
  exemptionReductionCents: number;
  exemptionCents: number;
  amtTaxableExcessCents: number;
  tentativeMinimumTaxBeforeFtcCents: number;
  amtForeignTaxCreditCents: number;
  amtForm1116Baskets?: Form6251AmtFtcBaskets;
  tentativeMinimumTaxCents: number;
  amtCents: number;
  priorYearAmtCreditAvailableCents: number;
  priorYearAmtCreditUsedCents: number;
  amtCreditCarryforwardOutCents: number;
  form8801NetRegularTaxCents?: number;
  form2555StackingCents?: number;
}

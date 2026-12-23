import { sumSafeCents } from "../tax/core/money.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import { internationalTransferLines } from "../tax/index.js";

type AddLine = (form: string, line: string, label: string, amountCents: number) => void;

export function appendSpecializedTransferLines(f: TaxCalculationResult["federal"], add: AddLine): void {
  for (const [form, line, label, cents] of internationalTransferLines(f)) add(form, line, label, cents);
  if (f.scheduleJ?.applied) {
    add("Schedule J", "2a", "Elected farm income", f.scheduleJ.line2aElectedFarmIncomeCents);
    add("Schedule J", "23 (1040 L16)", "Income tax using farm income averaging", f.scheduleJ.line23ScheduleJTaxCents);
    if (f.scheduleJ.taxSavingsCents > 0) {
      add("Schedule J", "Savings", "Schedule J tax savings vs. regular tax", f.scheduleJ.taxSavingsCents);
    }
  }
  if (f.form2106?.eligible && f.form2106.line10TotalCents > 0) {
    add("Form 2106", "10", "Employee business expenses", f.form2106.line10TotalCents);
    if (f.form2106.schedule1Line12Cents > 0) {
      add("Form 2106", "Sch 1 L12", "Certain business expenses (Form 2106)", f.form2106.schedule1Line12Cents);
    }
    if (f.form2106.scheduleALine16Cents > 0) {
      add("Form 2106", "Sch A L16", "Impairment-related work expenses", f.form2106.scheduleALine16Cents);
    }
  }
  if (f.form3903?.eligible && f.form3903.line5DeductionCents > 0) {
    add("Form 3903", "3", "Total qualified moving expenses", f.form3903.line3TotalExpensesCents);
    add("Form 3903", "5 (Sch 1 L14)", "Moving expense deduction (Armed Forces)", f.form3903.line5DeductionCents);
  }
  if (f.form4684) {
    if (f.form4684.scheduleALine15CasualtyLossCents > 0) {
      add("Form 4684", "18 (Sch A L15)", "Personal casualty and theft loss", f.form4684.scheduleALine15CasualtyLossCents);
    }
    if (f.form4684.netQualifiedDisasterLossCents > 0) {
      add("Form 4684", "15 (Sch A L16)", "Net qualified disaster loss", f.form4684.netQualifiedDisasterLossCents);
    }
    if (f.form4684.sectionBScheduleALine16LossCents > 0) {
      add(
        "Form 4684",
        "Sec B (Sch A L16)",
        "Income-producing property theft or casualty loss",
        f.form4684.sectionBScheduleALine16LossCents,
      );
    }
    const form4797Line14Cents = sumSafeCents([
      f.form4684.sectionBLine31NetShortTermCents,
      f.form4684.sectionBLine38aNetLongTermBusinessCents,
    ]);
    if (form4797Line14Cents !== 0) {
      add("Form 4684", "Sec B (Form 4797 L14)", "Business casualty or theft gain/(loss)", form4797Line14Cents);
    }
  }
  if (f.opportunityZones) {
    const oz = f.opportunityZones;
    const part1Total = sumSafeCents([oz.totalBeginningShortTermCents, oz.totalBeginningLongTermCents]);
    const part3Total = sumSafeCents([oz.totalInclusionShortTermCents, oz.totalInclusionLongTermCents]);
    const part4Total = sumSafeCents([oz.totalEndingShortTermCents, oz.totalEndingLongTermCents]);
    if (part1Total !== 0) {
      add("Form 8997", "Part I", "Beginning QOF deferred capital gains", part1Total);
    }
    if (oz.totalDeferredGainCents !== 0) {
      add("Form 8997", "Part II", "Current-year QOF deferred capital gains", oz.totalDeferredGainCents);
    }
    if (part3Total !== 0) {
      add("Form 8997", "Part III", "QOF inclusion events (deferred gain recognized)", part3Total);
    }
    if (part4Total !== 0) {
      add("Form 8997", "Part IV", "Ending QOF deferred capital gains", part4Total);
    }
  }
  if (f.irc1341) {
    if (f.irc1341.scheduleALine16DeductionCents > 0) {
      add("IRC 1341", "Sch A L16", "Claim of right repayment deduction", f.irc1341.scheduleALine16DeductionCents);
    }
    if (f.irc1341.schedule3Line13zCreditCents > 0) {
      add("IRC 1341", "Sch 3 L13b", "Claim of right repayment credit", f.irc1341.schedule3Line13zCreditCents);
    }
    if (f.irc1341.taxBenefitCents > 0) {
      add("IRC 1341", "Benefit", "Claim of right tax benefit", f.irc1341.taxBenefitCents);
    }
  }
  if (f.oilGasBreaks) {
    if (f.oilGasBreaks.totalIdcDeductionCents > 0) {
      add("Oil & Gas", "IDC", "Intangible drilling costs deduction", f.oilGasBreaks.totalIdcDeductionCents);
    }
    if (f.oilGasBreaks.totalAllowedDepletionCents > 0) {
      add("Oil & Gas", "Depletion", "Allowed oil & gas depletion deduction", f.oilGasBreaks.totalAllowedDepletionCents);
    }
    if (f.oilGasBreaks.depletionCarryforwardOutCents > 0) {
      add("Oil & Gas", "Carryfwd", "Disallowed percentage depletion carryforward", f.oilGasBreaks.depletionCarryforwardOutCents);
    }
    if (f.oilGasBreaks.totalAmtPreferenceCents > 0) {
      add("Oil & Gas", "Form 6251", "Oil & gas AMT preference items", f.oilGasBreaks.totalAmtPreferenceCents);
    }
  }
}

import { sumSafeCents } from "../tax/core/money.js";
import type { TaxCalculationResult } from "../tax/engine.js";
import { internationalTransferLines } from "../tax/index.js";
import { schedule2LineLabels } from "./schedule-descriptors.js";

type AddLine = (form: string, line: string, label: string, amountCents: number) => void;

type SupportingTransferRow = readonly [form: string, line: string, label: string, amountCents: number, code: string];

export function supportingBreakdownRows(f: TaxCalculationResult["federal"]): SupportingTransferRow[] {
  const rows: SupportingTransferRow[] = [];
  const push = (form: string, line: string, label: string, amountCents: number, code: string) => {
    rows.push([form, line, label, amountCents, code]);
  };
  const s2 = schedule2LineLabels(f.taxYear);
  const f5695 = f.individualBreaks?.form5695;
  if (f5695 && (f5695.totalCreditCents > 0 || f5695.carryforwardToNextYearCents > 0)) {
    if (f.taxYear >= 2026) {
      if (f5695.partI.priorYearCarryforwardCents > 0) {
        push(
          "Form 5695",
          "1",
          "Prior-year residential clean energy credit carryforward",
          f5695.partI.priorYearCarryforwardCents,
          "form5695_mismatch",
        );
      }
      if (f5695.partI.creditCents > 0) {
        push("Form 5695", "3 (Sch 3 L5a)", "Residential clean energy credit", f5695.partI.creditCents, "form5695_mismatch");
      }
      if (f5695.partI.carryforwardToNextYearCents > 0) {
        push(
          "Form 5695",
          "4 (Carryfwd)",
          "Residential clean energy credit carryforward",
          f5695.partI.carryforwardToNextYearCents,
          "form5695_mismatch",
        );
      }
    } else {
      if (f5695.partI.totalAvailableCents > 0) {
        push("Form 5695", "13", "Total residential clean energy credit available", f5695.partI.totalAvailableCents, "form5695_mismatch");
      }
      if (f5695.partI.creditCents > 0) {
        push("Form 5695", "15 (Sch 3 L5a)", "Residential clean energy credit", f5695.partI.creditCents, "form5695_mismatch");
      }
      if (f5695.partI.carryforwardToNextYearCents > 0) {
        push(
          "Form 5695",
          "16 (Carryfwd)",
          "Residential clean energy credit carryforward",
          f5695.partI.carryforwardToNextYearCents,
          "form5695_mismatch",
        );
      }
      if (f5695.partII.creditCents > 0) {
        push("Form 5695", "32 (Sch 3 L5b)", "Energy efficient home improvement credit", f5695.partII.creditCents, "form5695_mismatch");
      }
    }
  }
  const f8396 = f.individualBreaks?.form8396;
  if (f8396 && (f8396.creditCents > 0 || f8396.carryforwardOutCents > 0)) {
    if (f8396.currentYearCreditCents > 0) {
      push("Form 8396", "3", "Current-year mortgage interest credit", f8396.currentYearCreditCents, "form8396_mismatch");
    }
    if (f8396.creditCents > 0) {
      push("Form 8396", "9 (Sch 3 L6g)", "Mortgage interest credit", f8396.creditCents, "form8396_mismatch");
    }
    if (f8396.carryforwardOutCents > 0) {
      push("Form 8396", "Carryfwd", "Mortgage interest credit carryforward", f8396.carryforwardOutCents, "form8396_mismatch");
    }
  }
  if (f.form6781) {
    push("Form 6781", "7", "Net gain or (loss) from section 1256 contracts", f.form6781.line7NetGainLossCents, "form6781_mismatch");
    push(
      "Form 6781",
      "8 (Sch D L4)",
      "Short-term capital gain or (loss) (40%)",
      f.form6781.line8ShortTermGainLossCents,
      "form6781_mismatch",
    );
    push(
      "Form 6781",
      "9 (Sch D L11)",
      "Long-term capital gain or (loss) (60%)",
      f.form6781.line9LongTermGainLossCents,
      "form6781_mismatch",
    );
  }
  if (f.form8615?.applies && !f.form8615.parentInfoMissing) {
    push("Form 8615", "5", "Net unearned income", f.form8615.line5NetUnearnedIncomeCents, "form8615_mismatch");
    push("Form 8615", "13", "Allocable parental tax", f.form8615.line13AllocableParentalTaxCents, "form8615_mismatch");
    push(
      "Form 8615",
      "18 (1040 L16)",
      "Tax for certain children who have unearned income",
      f.form8615.line18FinalTaxCents,
      "form8615_mismatch",
    );
  }
  if (f.form8958 && f.form8958.lines.length > 0) {
    push(
      "Form 8958",
      "Total",
      "Total community and separate income/withholding allocated",
      f.form8958.totalAmountCents,
      "form8958_mismatch",
    );
    push("Form 8958", "Taxpayer", "Taxpayer allocated share (Form 8958)", f.form8958.totalTaxpayerAllocatedCents, "form8958_mismatch");
    push("Form 8958", "Spouse", "Spouse allocated share (Form 8958)", f.form8958.totalSpouseAllocatedCents, "form8958_mismatch");
  }
  if (f.scheduleH && f.scheduleH.totalTaxCents > 0) {
    if (f.scheduleH.socialSecurityTaxCents > 0) {
      push("Schedule H", "2", "Social security tax on household wages", f.scheduleH.socialSecurityTaxCents, "schedule_h_mismatch");
    }
    if (f.scheduleH.medicareTaxCents > 0) {
      push("Schedule H", "4", "Medicare tax on household wages", f.scheduleH.medicareTaxCents, "schedule_h_mismatch");
    }
    if (f.scheduleH.federalIncomeTaxWithheldCents > 0) {
      push(
        "Schedule H",
        "7",
        "Federal income tax withheld from household wages",
        f.scheduleH.federalIncomeTaxWithheldCents,
        "schedule_h_mismatch",
      );
    }
    if (f.scheduleH.futaTaxCents > 0) {
      push("Schedule H", "24", "FUTA tax on household wages", f.scheduleH.futaTaxCents, "schedule_h_mismatch");
    }
    push("Schedule H", `26 (Sch 2 L${s2.scheduleH})`, "Total household employment taxes", f.scheduleH.totalTaxCents, "schedule_h_mismatch");
  }
  if (f.form982) {
    if (f.form982.excludedCanceledDebtCents > 0) {
      push("Form 982", "2", "Total canceled debt excluded from gross income", f.form982.excludedCanceledDebtCents, "form982_mismatch");
    }
    if (f.form982.taxableCanceledDebtCents > 0) {
      push("Form 982", "Taxable", "Taxable canceled debt (Schedule 1, line 8z)", f.form982.taxableCanceledDebtCents, "form982_mismatch");
    }
    if (f.form982.attributeReductions.totalReportedReductionCents > 0) {
      push(
        "Form 982",
        "Part II",
        "Total tax attribute reductions",
        f.form982.attributeReductions.totalReportedReductionCents,
        "form982_mismatch",
      );
    }
  }
  if (f.form1099Q) {
    if (f.form1099Q.totalGrossDistributionCents > 0) {
      push("Form 1099-Q", "Box 1", "Gross education account distributions", f.form1099Q.totalGrossDistributionCents, "form1099q_mismatch");
    }
    if (f.form1099Q.totalTaxableEarningsCents > 0) {
      push(
        "Form 1099-Q",
        "Taxable (Sch 1 L8z)",
        "Taxable education distribution earnings",
        f.form1099Q.totalTaxableEarningsCents,
        "form1099q_mismatch",
      );
    }
    if (f.form1099Q.totalAdditionalTaxCents > 0) {
      push(
        "Form 1099-Q",
        `Addl Tax (Sch 2 L${s2.earlyDistAnd1099Q})`,
        "Additional 10% tax on taxable education earnings",
        f.form1099Q.totalAdditionalTaxCents,
        "form1099q_mismatch",
      );
    }
  }
  const adb = f.individualBreaks?.acceleratedDeathBenefits;
  if (adb && adb.illnessStatus === "chronically_ill" && adb.grossBenefitsReceivedCents > 0) {
    const line20Cents = sumSafeCents([adb.qualifiedLtcPaymentsCents, adb.acceleratedDeathBenefitsCents]);
    push("Form 8853", "20", "Total qualified LTC and accelerated death benefits", line20Cents, "form8853_mismatch");
    push("Form 8853", "25", "Per-diem limitation (excluded benefits)", adb.excludedCents, "form8853_mismatch");
    push("Form 8853", "26 (Sch 1 L8e)", "Taxable accelerated death benefits", adb.taxableExcessCents, "form8853_mismatch");
  }
  const f8829 = f.individualBreaks?.form8829;
  if (f8829?.method === "regular" && (f8829.deductionCents > 0 || (f8829.totalCarryoverOutCents ?? 0) > 0)) {
    push("Form 8829", "36 (Sch C L30)", "Allowable expenses for business use of home", f8829.deductionCents, "form8829_mismatch");
    const operatingCarryoverCents = f8829.regular?.line43OperatingCarryoverOutCents ?? f8829.operatingCarryoverOutCents ?? 0;
    if (operatingCarryoverCents > 0) {
      push("Form 8829", "43 (Carryfwd)", "Operating expenses carryover to next year", operatingCarryoverCents, "form8829_mismatch");
    }
    const depreciationCarryoverCents = f8829.regular?.line44DepreciationCarryoverOutCents ?? f8829.depreciationCarryoverOutCents ?? 0;
    if (depreciationCarryoverCents > 0) {
      push(
        "Form 8829",
        "44 (Carryfwd)",
        "Excess casualty losses and depreciation carryover to next year",
        depreciationCarryoverCents,
        "form8829_mismatch",
      );
    }
  }
  const pushForm8915F = (form: "Form 8915-F" | "Form 8915-F (Spouse)", partOne: NonNullable<typeof f.form5329>["primary"]["partOne"]) => {
    if (partOne.disasterDistributionCents <= 0 && partOne.disasterDeferredIncomeCents <= 0) return;
    const qualifiedTaxableCents =
      partOne.disasterLines.length > 0
        ? sumSafeCents(partOne.disasterLines.map((line) => line.qualifiedTaxableCents))
        : partOne.disasterDistributionCents;
    const currentYearTaxableCents = sumSafeCents([qualifiedTaxableCents, -partOne.disasterDeferredIncomeCents]);
    push(form, "6", "Qualified disaster retirement distributions", partOne.disasterDistributionCents, "form8915f_mismatch");
    push(form, "Current Yr", "Current-year taxable qualified disaster distributions", currentYearTaxableCents, "form8915f_mismatch");
    if (partOne.disasterDeferredIncomeCents > 0) {
      push(
        form,
        "Deferred",
        "Deferred qualified disaster distribution income (3-year spread)",
        partOne.disasterDeferredIncomeCents,
        "form8915f_mismatch",
      );
    }
  };
  if (f.form5329) {
    pushForm8915F("Form 8915-F", f.form5329.primary.partOne);
    if (f.form5329.spouse) pushForm8915F("Form 8915-F (Spouse)", f.form5329.spouse.partOne);
  }
  return rows;
}

export function appendSpecializedTransferLines(f: TaxCalculationResult["federal"], add: AddLine): void {
  for (const [form, line, label, cents] of internationalTransferLines(f)) add(form, line, label, cents);
  for (const [form, line, label, cents] of supportingBreakdownRows(f)) add(form, line, label, cents);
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

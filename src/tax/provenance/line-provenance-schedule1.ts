import { sumSafeCents } from "../core/money.js";
import { form1099MiscOtherIncomeCents } from "../core/self-employment.js";
import { individualBreakAmounts } from "../individual-breaks.js";
import { additionalIncomeCents } from "./line-provenance-1040-extra.js";
import { type Ctx, finish, formTrace } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

function emitPartLine(
  ctx: Ctx,
  line: string,
  label: string,
  cents: number,
  source: string,
  cite: string,
  statement: string,
  parts: { id: string; amountCents: number }[],
  out: LineProvenance[],
): void {
  if (cents === 0) return;
  const t = formTrace("sched1", "Schedule 1", line, label);
  const f = t.fact(`s1.${line}`, label, source, cents);
  t.step(`s1-${line}`, `schedule-1.${line}`, cite, statement, [f], cents);
  const built = finish(ctx, t);
  out.push(built);
  const last = built.steps.at(-1);
  if (last) parts.push({ id: last.id, amountCents: cents });
}

export function buildSchedule1(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const out: LineProvenance[] = [];
  const addlIncome = additionalIncomeCents(fed);

  const breaks = individualBreakAmounts(fed.individualBreaks);
  const part1Parts: { id: string; amountCents: number }[] = [];

  const schedCSource = input.scheduleCBusinesses?.length ? "input.scheduleCBusinesses" : "input.scheduleCNetProfitCents";
  const schedESource = input.scheduleEProperties?.length ? "input.scheduleEProperties" : "input.scheduleEOrdinaryIncomeCents";
  const hsaOtherIncomeCents = fed.hsa
    ? sumSafeCents([fed.hsa.primary.taxableDistributionCents, fed.hsa.spouse?.taxableDistributionCents ?? 0, fed.hsa.part3TotalIncomeCents])
    : 0;
  const form461 = fed.form461 ?? fed.excessBusinessLoss;
  const excessBusinessLossLine8pCents = form461?.schedule1Line8pCents ?? 0;
  const gambling = fed.gamblingWinningsCents ?? 0;
  const unemployment = fed.unemploymentCompensationCents ?? 0;
  const alaska = fed.alaskaPermanentFundDividendsCents ?? 0;
  const stateRefund = fed.taxableStateTaxRefundCents ?? 0;
  const form2555ExclusionCents = fed.form2555?.netExclusionCents ?? 0;
  const line8zCents = sumSafeCents([
    fed.otherIncomeCents,
    form2555ExclusionCents,
    -gambling,
    -alaska,
    -hsaOtherIncomeCents,
    -excessBusinessLossLine8pCents,
    -unemployment,
    -stateRefund,
  ]);
  const hasPart1Activity = [
    stateRefund,
    fed.scheduleCNetProfitCents,
    fed.form4797OrdinaryLossCents,
    fed.scheduleEOrdinaryIncomeCents,
    fed.scheduleF?.line34NetFarmProfitCents ?? 0,
    unemployment,
    gambling,
    form2555ExclusionCents,
    alaska,
    excessBusinessLossLine8pCents,
    line8zCents,
  ].some((amount) => amount !== 0);
  if (!hasPart1Activity && addlIncome === 0 && fed.adjustmentsCents === 0) return out;

  const form1099QTaxableCents = fed.form1099Q?.totalTaxableEarningsCents ?? 0;
  const hasForm1099QIncome = form1099QTaxableCents > 0;
  const remainingOtherIncomeCents = sumSafeCents([line8zCents, -(hasForm1099QIncome ? form1099QTaxableCents : 0)]);
  const form1099QOnly = hasForm1099QIncome && remainingOtherIncomeCents === 0;
  const miscOtherIncomeCents = sumSafeCents(input.form1099Miscs.map(form1099MiscOtherIncomeCents));
  const hasMiscOtherIncome = miscOtherIncomeCents > 0;
  const hasManualOtherIncome = (input.additionalIncomeCents ?? 0) !== 0;
  const otherIncomeLabel = form1099QOnly
    ? "Other income (Form 1099-Q taxable earnings)"
    : hasForm1099QIncome
      ? "Other income"
      : "Other income (Form 1099-MISC)";
  const otherIncomeSources: string[] = [];
  if (form1099QOnly) {
    otherIncomeSources.push("input.form1099Qs");
  } else {
    if (hasMiscOtherIncome) otherIncomeSources.push("input.form1099Miscs");
    if (hasForm1099QIncome) otherIncomeSources.push("input.form1099Qs");
    if (hasManualOtherIncome) otherIncomeSources.push("input.additionalIncomeCents");
  }
  if (otherIncomeSources.length === 0) otherIncomeSources.push("input.additionalIncomeCents");
  const otherIncomeSource = otherIncomeSources.join(" + ");

  emitPartLine(
    ctx,
    "1",
    "Taxable refunds, credits, or offsets of state and local income taxes",
    stateRefund,
    "input.form1099Gs",
    "Schedule 1 line 1; IRC §111",
    "Taxable state or local income tax refund recovery",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "3",
    "Business income or (loss) (Schedule C)",
    fed.scheduleCNetProfitCents,
    schedCSource,
    "Schedule 1 line 3; Schedule C line 31; IRC §162",
    "Net business profit or (loss) carried from Schedule C",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "4",
    "Other gains or (losses) (Form 4797)",
    fed.form4797OrdinaryLossCents,
    "input.additionalIncomeCents",
    "Schedule 1 line 4; Form 4797; IRC §1231",
    "Ordinary gains or (losses) from Form 4797",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "5",
    "Rental, royalty, partnership, S corporation, or trust income or (loss) (Schedule E)",
    fed.scheduleEOrdinaryIncomeCents,
    schedESource,
    "Schedule 1 line 5; Schedule E line 41; IRC §61",
    "Rental, royalty, partnership, and S corporation income or (loss) from Schedule E",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "6",
    "Farm income or (loss) (Schedule F)",
    fed.scheduleF?.line34NetFarmProfitCents ?? 0,
    "input.additionalIncomeCents",
    "Schedule 1 line 6; Schedule F line 34; IRC §61",
    "Net farm profit or (loss) from Schedule F",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "7",
    "Unemployment compensation",
    unemployment,
    "input.form1099Gs",
    "Schedule 1 line 7; IRC §85",
    "Unemployment compensation reported on Form 1099-G",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "8b",
    "Gambling winnings",
    gambling,
    "input.formW2Gs",
    "Schedule 1 line 8b; IRC §61",
    "Gambling winnings reported on Form W-2G",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "8d",
    "Foreign earned income exclusion (Form 2555)",
    -form2555ExclusionCents,
    "input.foreignEarnedIncome",
    "Schedule 1 line 8d; Form 2555 line 45; IRC §911",
    "Foreign earned income exclusion from Form 2555",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "8g",
    "Alaska Permanent Fund dividends",
    alaska,
    "input.additionalIncomeCents",
    "Schedule 1 line 8g; IRC §61",
    "Alaska Permanent Fund dividends",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "8p",
    "Excess business loss (Form 461)",
    excessBusinessLossLine8pCents,
    schedCSource,
    "Schedule 1 line 8p; Form 461; IRC §461(l)",
    "Excess business loss add-back from Form 461",
    part1Parts,
    out,
  );
  emitPartLine(
    ctx,
    "8z",
    otherIncomeLabel,
    line8zCents,
    otherIncomeSource,
    "Schedule 1 line 8z; IRC §61",
    "Other taxable income not reported elsewhere",
    part1Parts,
    out,
  );

  const t10 = formTrace("sched1", "Schedule 1", "10", "Additional income");
  const from10 =
    part1Parts.length > 0
      ? part1Parts.map((p) => p.id)
      : [t10.assume("no-s1-inc", "No Schedule 1 Part I income -> $0", "No additional income reported", 0)];
  t10.step(
    "addl",
    "schedule-1.10",
    "Schedule 1 line 10; Form 1040 line 8",
    "Total additional income from Schedule 1 Part I",
    from10,
    addlIncome,
  );
  out.push(finish(ctx, t10));

  const part2Parts: { id: string; amountCents: number }[] = [];
  emitPartLine(
    ctx,
    "11",
    "Educator expenses",
    breaks.educatorExpenseDeductionCents,
    "input.educatorExpenses",
    "Schedule 1 line 11; IRC §62(a)(2)(D)",
    "Eligible educator classroom expenses deduction",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "13",
    "Health savings account (HSA) deduction",
    fed.hsa?.deductionCents ?? 0,
    "input.hsa",
    "Schedule 1 line 13; Form 8889 line 13; IRC §223",
    "Health savings account deduction carried from Form 8889",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "15",
    "Deductible part of self-employment tax (Schedule SE)",
    fed.deductibleHalfSeTaxCents,
    schedCSource,
    "Schedule 1 line 15; Schedule SE line 13; IRC §164(f)",
    "Deductible one-half of self-employment tax",
    part2Parts,
    out,
  );
  const seRetSponsor =
    fed.individualBreaks?.seRetirement?.sponsoringBusinessName ?? fed.individualBreaks?.seRetirement?.sponsoringBusinessId;
  emitPartLine(
    ctx,
    "16",
    "Self-employed SEP, SIMPLE, and qualified plans",
    breaks.seRetirementDeductionCents,
    seRetSponsor ? "input.seRetirement + input.scheduleCBusinesses" : "input.seRetirement",
    seRetSponsor ? "Schedule 1 line 16; IRC §404(a)(8); IRC §401(c)(2); IRS Pub. 560" : "Schedule 1 line 16; IRC §404",
    seRetSponsor
      ? `Self-employed retirement plan contribution deduction limited to sponsoring business "${seRetSponsor}" earned income`
      : "Self-employed retirement plan contribution deduction",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "17",
    "Self-employed health insurance deduction",
    breaks.seHealthInsuranceDeductionCents,
    "input.seHealthInsurance",
    "Schedule 1 line 17; Form 7206; IRC §162(l)",
    "Self-employed health insurance premiums deduction",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "18",
    "Penalty on early withdrawal of savings",
    fed.earlyWithdrawalPenaltyCents,
    "input.form1099Ints",
    "Schedule 1 line 18; IRC §62(a)(9)",
    "Early withdrawal of savings penalty from Form 1099-INT box 2",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "20",
    "IRA deduction",
    breaks.iraDeductionCents,
    "input.iraDeduction",
    "Schedule 1 line 20; IRC §219",
    "Traditional IRA contribution deduction",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "21",
    "Student loan interest deduction",
    breaks.studentLoanInterestDeductionCents,
    input.studentLoanInterest ? "input.studentLoanInterest" : "input.form1098Es",
    "Schedule 1 line 21; IRC §221",
    "Qualified student loan interest deduction",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "24f",
    "Contributions to section 501(c)(18)(D) pension plans",
    fed.section501c18dCents,
    "input.w2s",
    "Schedule 1 line 24f; IRC §501(c)(18)(D); IRC §219(b)(3)",
    "W-2 Box 12 code H contributions to a section 501(c)(18)(D) plan, limited to the lesser of $7,000 or 25% of compensation",
    part2Parts,
    out,
  );
  emitPartLine(
    ctx,
    "24z",
    "Other adjustments to income",
    fed.otherAdjustmentsCents,
    "input.adjustmentsToIncomeCents",
    "Schedule 1 line 24z; IRC §62",
    "Other Schedule 1 Part II adjustments to income",
    part2Parts,
    out,
  );

  const t26 = formTrace("sched1", "Schedule 1", "26", "Adjustments to income");
  const from26 =
    part2Parts.length > 0
      ? part2Parts.map((p) => p.id)
      : fed.adjustmentsCents === 0
        ? [t26.assume("no-s1-adj", "No Schedule 1 Part II adjustments -> $0", "No adjustments to income reported", 0)]
        : [t26.fact("s1-adj", "Schedule 1 Part II adjustments", "input.adjustmentsToIncomeCents", fed.adjustmentsCents)];
  t26.step(
    "adj",
    "schedule-1.26",
    "Schedule 1 line 26; Form 1040 line 10; IRC §62",
    "Total adjustments to income from Schedule 1 Part II",
    from26,
    fed.adjustmentsCents,
  );
  out.push(finish(ctx, t26));
  return out;
}

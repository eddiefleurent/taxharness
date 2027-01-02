import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { taxParamsFor } from "../core/params.js";
import type { FilingStatus, TaxReturnInputDraft } from "../core/schemas.js";
import { countTaxpayersAtLeastAge, federalStandardDeductionFor } from "../core/standard-deduction.js";
import type { Federal1040Result } from "../results.js";
import { type Ctx, finish, formTrace, trace } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

export type StatusedInput = TaxReturnInputDraft & { filingStatus: FilingStatus };

const returnParams = (input: StatusedInput) => taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);

export const DISASTER_LOSS_LABEL = "Net qualified disaster loss added to the standard deduction";

export function standardDeductionBreakdown(input: StatusedInput, fed: Federal1040Result) {
  if (fed.deductionUsed !== "standard") return undefined;
  const params = returnParams(input);
  const agedBoxes = countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages);
  const blindBoxes = (input.primaryBlind ? 1 : 0) + (params.includesSpouseWages && input.spouseBlind ? 1 : 0);
  const boxes = agedBoxes + blindBoxes;
  const perBoxCents = params.federal.agedAdditionalStandardDeductionCents[params.filingStatus];
  const additionalCents = boxes * perBoxCents;
  const disasterLossCents = fed.qualifiedDisasterLossCents ?? 0;
  if (
    (boxes === 0 && disasterLossCents === 0) ||
    sumSafeCents([federalStandardDeductionFor(input, params), disasterLossCents]) !== fed.deductionCents
  )
    return undefined;
  return {
    baseCents: sumSafeCents([fed.deductionCents, -additionalCents, -disasterLossCents]),
    disasterLossCents,
    boxes,
    additionalCents,
    additionalLabel: `Additional amount for age 65+ or blindness (${boxes} x $${perBoxCents / 100}: ${agedBoxes} aged, ${blindBoxes} blind)`,
    includesSpouse: params.includesSpouseWages,
  };
}

export function standardDeductionSteps(t: LineTrace, input: StatusedInput, fed: Federal1040Result): string[] {
  const breakdown = standardDeductionBreakdown(input, fed);
  if (!breakdown) return [];
  const facts: string[] = [];
  const ages = [
    ["primaryAge", "Primary taxpayer age", input.primaryAge],
    ["spouseAge", "Spouse age", breakdown.includesSpouse ? input.spouseAge : undefined],
  ] as const;
  for (const [key, label, age] of ages) {
    if (breakdown.boxes > 0 && age !== undefined) facts.push(t.fact(key, label, `input.${key}`, undefined, `age ${age}`));
  }
  if (input.primaryBlind) facts.push(t.fact("primaryBlind", "Primary taxpayer is blind", "input.primaryBlind", undefined, "blind"));
  if (breakdown.includesSpouse && input.spouseBlind)
    facts.push(t.fact("spouseBlind", "Spouse is blind", "input.spouseBlind", undefined, "blind"));
  return [
    t.step("std-base", "1040.12.standard.base", "IRC §63(c)(2)", "Base standard deduction", [], breakdown.baseCents),
    ...(breakdown.boxes > 0
      ? [t.step("std-additional", "1040.12.standard.additional", "IRC §63(f)", breakdown.additionalLabel, facts, breakdown.additionalCents)]
      : []),
    ...(breakdown.disasterLossCents > 0
      ? [t.step("std-disaster", "1040.12.standard.disaster", "Form 4684", DISASTER_LOSS_LABEL, [], breakdown.disasterLossCents)]
      : []),
  ];
}

export function nonItemizerCharitableWorksheet(input: StatusedInput, fed: Federal1040Result) {
  const deductionCents = fed.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0;
  if (deductionCents <= 0) return undefined;
  const params = returnParams(input);
  const charityCapCents = params.federal.obbbDeductions?.[params.filingStatus]?.charityCap ?? 0;
  const { line, applyRationalRate } = makeLineMath(fed.roundingMode);
  const agiLimitCents = applyRationalRate(Math.max(0, fed.agiCents), 3n, 5n);
  const enteredCashCents = line(input.obbbDeductions?.nonItemizerCharitableCashCents || (input.scheduleA?.charitableCashCents ?? 0));
  const cashCharityCents = enteredCashCents > 0 ? enteredCashCents : deductionCents;
  return { cashCharityCents, charityCapCents, agiLimitCents, deductionCents };
}

export function seniorWorksheet(input: StatusedInput, fed: Federal1040Result) {
  const params = returnParams(input);
  const cfg = params.federal.obbbDeductions?.[params.filingStatus]?.senior;
  const result = fed.obbbDeductions;
  if (!cfg?.ok || !result) return undefined;
  const eligible = Math.min(countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages), cfg.maxN);
  if (eligible === 0) return undefined;
  const capCents = eligible * cfg.per;
  return {
    eligible,
    perCents: cfg.per,
    capCents,
    magiCents: result.magiCents,
    thresholdCents: cfg.at,
    ratePercent: cfg.rate * 100,
    reductionCents: sumSafeCents([capCents, -result.seniorDeductionCents]),
    deductionCents: result.seniorDeductionCents,
  };
}

export function seniorSteps(sheet: NonNullable<ReturnType<typeof seniorWorksheet>>) {
  return [
    {
      key: "cap",
      label: `Statutory cap: ${sheet.eligible} eligible taxpayer(s) age 65+ x $${sheet.perCents / 100}`,
      amountCents: sheet.capCents,
    },
    { key: "magi", label: "Modified AGI tested for phase-out", amountCents: sheet.magiCents },
    { key: "threshold", label: "Phase-out begins at this MAGI", amountCents: sheet.thresholdCents },
    {
      key: "reduction",
      label: `Phase-out reduction (${sheet.ratePercent}% of MAGI above the threshold, per eligible taxpayer)`,
      amountCents: sheet.reductionCents,
    },
    { key: "deduction", label: "Senior deduction allowed", amountCents: sheet.deductionCents },
  ];
}

export function seniorDeductionLine(ctx: Ctx): LineProvenance | undefined {
  const sheet = seniorWorksheet(ctx.input, ctx.fed);
  if (!sheet) return undefined;
  const t = formTrace("sched1A", "Schedule 1-A", "Part V", "Senior deduction (age 65+)");
  const facts = [t.fact("obbb", "Age 65+ eligibility", "input.primaryAge / input.spouseAge", undefined, `${sheet.eligible} eligible`)];
  for (const step of seniorSteps(sheet)) {
    t.step(step.key, `schedule-1a.part-v.${step.key}`, "Schedule 1-A Part V; IRC §151(d)(5)", step.label, facts, step.amountCents);
  }
  return finish(ctx, t);
}

export function socialSecuritySteps(fed: Federal1040Result) {
  const sheet = fed.socialSecurityWorksheet;
  if (!sheet) return undefined;
  const { provisionalIncomeCents, baseCents, adjustedBaseCents } = sheet;
  const band =
    provisionalIncomeCents <= baseCents
      ? "provisional income does not exceed the base amount, so none is taxable"
      : provisionalIncomeCents <= adjustedBaseCents
        ? "provisional income is between the base and adjusted base amounts, so up to 50% is taxable"
        : "provisional income exceeds the adjusted base amount, so up to 85% is taxable";
  return [
    { key: "gross", label: "Gross SSA-1099 net benefits (Box 5)", amountCents: fed.socialSecurityGrossCents ?? 0 },
    {
      key: "provisional",
      label: "Provisional income (other MAGI, tax-exempt interest, half of benefits)",
      amountCents: provisionalIncomeCents,
    },
    { key: "base", label: "Base amount for the filing status", amountCents: baseCents },
    { key: "adjusted-base", label: "Adjusted base amount for the filing status", amountCents: adjustedBaseCents },
    { key: "taxable", label: `Taxable benefits: ${band}`, amountCents: fed.socialSecurityTaxableCents ?? 0 },
  ];
}

export function socialSecurityLine(ctx: Ctx): LineProvenance[] {
  const steps = socialSecuritySteps(ctx.fed);
  if (!steps) return [];
  const t = trace("6b", "Taxable social security benefits");
  const facts = [t.fact("ssa", "SSA-1099 benefits", "input.ssa1099s", ctx.fed.socialSecurityGrossCents ?? 0)];
  for (const step of steps) {
    t.step(step.key, `1040.6b.${step.key}`, "Form 1040 line 6b; IRC §86", step.label, facts, step.amountCents);
  }
  return [finish(ctx, t)];
}

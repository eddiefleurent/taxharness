import { makeLineMath } from "../core/line-math.js";
import { formatUsd, sumSafeCents } from "../core/money.js";
import { taxParamsFor } from "../core/params.js";
import type { Form8582Result, PassiveActivityResult } from "../form-8582.js";
import { lastStepId, singleFactLine } from "./line-provenance-forms.js";
import { type Ctx, finish, formTrace } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

const SCOPE = "f8582";
const FORM = "Form 8582";
const LINE11_LABEL = "Passive activity losses allowed (Form 8582 / Schedule E)";
const CARRY_LABEL = "Disallowed passive activity loss carryforward";

interface Form8582PassivePortion {
  currentCents: number;
  priorCents: number;
  releasedOutsideCents: number;
}

function form8582PassivePortion(activity: PassiveActivityResult): Form8582PassivePortion {
  const { currentIncomeOrLossCents: current, priorSuspendedLossCents: prior, treatedAsNonPassive, disposedInFull } = activity;
  const currentLoss = Math.max(0, -current);
  if (treatedAsNonPassive) {
    const priorUsed = Math.min(prior, Math.max(0, current));
    const priorCents = disposedInFull ? 0 : sumSafeCents([prior, -priorUsed]);
    return { currentCents: 0, priorCents, releasedOutsideCents: sumSafeCents([currentLoss, prior, -priorCents]) };
  }
  if (disposedInFull && sumSafeCents([current, -prior]) < 0) {
    return { currentCents: 0, priorCents: 0, releasedOutsideCents: sumSafeCents([currentLoss, prior]) };
  }
  return { currentCents: current, priorCents: prior, releasedOutsideCents: 0 };
}

interface FormActivity {
  activity: PassiveActivityResult;
  index: number;
  label: string;
  portion: Form8582PassivePortion;
}

interface FormTotals {
  activities: FormActivity[];
  incomeCents: number;
  priorCents: number;
  lossCents: number;
  allowedCents: number;
  releasedCents: number;
}

const netOf = (p: Form8582PassivePortion): number => sumSafeCents([p.currentCents, -p.priorCents]);

function formTotals(f8582: Form8582Result): FormTotals {
  const activities = f8582.activities.map((activity, index) => ({
    activity,
    index,
    label: activity.name ?? activity.id ?? `Passive activity ${index + 1}`,
    portion: form8582PassivePortion(activity),
  }));
  const incomeCents = sumSafeCents(activities.map((a) => Math.max(0, a.portion.currentCents)));
  const priorCents = sumSafeCents(activities.map((a) => a.portion.priorCents));
  const lossCents = sumSafeCents([priorCents, ...activities.map((a) => Math.max(0, -a.portion.currentCents))]);
  const allowedCents = sumSafeCents([lossCents, -f8582.passiveLossDisallowedCents]);
  const releasedCents = sumSafeCents([f8582.passiveLossAllowedCents, -allowedCents]);
  return { activities, incomeCents, priorCents, lossCents, allowedCents, releasedCents };
}

function activitySteps(t: LineTrace, ctx: Ctx, { activity, index, label, portion }: FormActivity): string {
  const key = `activity.${index + 1}`;
  const current = activity.currentIncomeOrLossCents;
  const prop =
    activity.sourceKind === "schedule_e_property" && activity.sourceIndex !== undefined
      ? ctx.input.scheduleEProperties?.[activity.sourceIndex]
      : undefined;
  const from: string[] = [];
  if (prop) {
    const source = `input.scheduleEProperties[${activity.sourceIndex}]`;
    const expenses = sumSafeCents([prop.rentsReceivedCents, -current]);
    from.push(t.fact(`${key}.rents`, `${label} rents received`, `${source}.rentsReceivedCents`, prop.rentsReceivedCents));
    from.push(t.fact(`${key}.expenses`, `${label} expenses including depreciation`, source, expenses));
  } else {
    from.push(t.fact(`${key}.current`, `${label} current year income or loss`, "federal.form8582.activities", current));
  }
  if (activity.priorSuspendedLossCents > 0) {
    from.push(t.fact(`${key}.prior`, `${label} prior suspended loss`, "federal.form8582.activities", activity.priorSuspendedLossCents));
  }
  const statement = activity.treatedAsNonPassive
    ? `${label}: nonpassive this year; prior suspended loss still subject to the passive limitation = ${formatUsd(netOf(portion))}`
    : `${label}: rents or income minus expenses, less prior suspended loss = ${formatUsd(netOf(portion))}`;
  return t.step(key, "8582.activity-net", "Form 8582 Parts IV-V", statement, from, netOf(portion));
}

function allowanceSteps(t: LineTrace, ctx: Ctx, f8582: Form8582Result, netStep: string): string {
  const { input } = ctx;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const { maximumCents, zeroAtMagiCents, requiresLivingApart } = params.federal.passiveRentalAllowance;
  const startCents = sumSafeCents([zeroAtMagiCents, -maximumCents, -maximumCents]);
  const eligible = !requiresLivingApart || input.scheduleEMfsLivedApartAllYear;
  const { applyRationalRate } = makeLineMath(ctx.fed.roundingMode);
  const reducedCents = eligible
    ? Math.min(maximumCents, applyRationalRate(Math.max(0, sumSafeCents([zeroAtMagiCents, -f8582.magiCents])), 1n, 2n))
    : 0;
  const magi = t.fact("magi", "Modified adjusted gross income (Form 8582 line 6)", "federal.form8582.magiCents", f8582.magiCents);
  const limit = t.step(
    "allowance-limit",
    "8582.phaseout",
    "Form 8582 lines 5-8; IRC §469(i)(3)",
    eligible
      ? `§469(i) active participation special allowance of up to ${formatUsd(maximumCents)}, reduced by 50% of MAGI over ${formatUsd(startCents)} and eliminated at ${formatUsd(zeroAtMagiCents)}; MAGI ${formatUsd(f8582.magiCents)} leaves ${formatUsd(reducedCents)}`
      : "Married filing separately without living apart all year: no §469(i) special allowance",
    [magi],
    reducedCents,
  );
  return t.step(
    "allowance-used",
    "8582.9",
    "Form 8582 line 9; IRC §469(i)",
    "Special allowance used: limited to the net loss from active participation rental activities",
    [netStep, limit],
    f8582.specialAllowanceCents,
  );
}

function allowedStatement(f8582: Form8582Result, totals: FormTotals, netCents: number): string {
  const { incomeCents, priorCents, lossCents, allowedCents, releasedCents } = totals;
  const losses = `${formatUsd(lossCents)} of Form 8582 losses (including ${formatUsd(priorCents)} prior suspended)`;
  const form =
    netCents < 0
      ? `passive income ${formatUsd(incomeCents)} plus special allowance ${formatUsd(f8582.specialAllowanceCents)} allows ${formatUsd(allowedCents)} of ${losses}`
      : `passive income ${formatUsd(incomeCents)} covers all ${losses}`;
  const outside =
    releasedCents > 0
      ? `; plus ${formatUsd(releasedCents)} released outside the Form 8582 limitation (full disposition or nonpassive treatment) = ${formatUsd(f8582.passiveLossAllowedCents)} allowed`
      : "";
  return `Losses allowed this year: ${form}${outside}`;
}

function line11(ctx: Ctx, f8582: Form8582Result, totals: FormTotals): LineProvenance {
  const t = formTrace(SCOPE, FORM, "11", LINE11_LABEL);
  const included = totals.activities.filter((a) => a.portion.currentCents !== 0 || a.portion.priorCents !== 0);
  const activitySum = included.map((a) => ({ id: activitySteps(t, ctx, a), amountCents: netOf(a.portion) }));
  const netCents = sumSafeCents(activitySum.map((a) => a.amountCents));
  const netStep = t.total(
    "net-passive",
    "8582.3",
    "Form 8582 line 3; IRC §469(d)(1)",
    "Net passive activity income or loss before the Form 8582 limitation",
    activitySum,
  );
  const from = [
    netStep,
    t.step(
      "passive-income",
      "8582.10",
      "Form 8582 lines 1a, 2a and 10",
      "Passive income available to offset losses",
      [t.fact("income", "Passive activity income", "federal.form8582.activities", totals.incomeCents)],
      totals.incomeCents,
    ),
    t.step(
      "form-losses",
      "8582.losses",
      "Form 8582 lines 1b-1c and 2b-2c",
      `Current year and prior suspended losses, of which ${formatUsd(totals.priorCents)} is prior suspended`,
      [t.fact("losses", "Passive activity losses", "federal.form8582.activities", totals.lossCents)],
      totals.lossCents,
    ),
    allowanceSteps(t, ctx, f8582, netStep),
  ];
  const released = totals.activities.filter((a) => a.portion.releasedOutsideCents > 0);
  if (released.length > 0) {
    const parts = released.map((a) => ({
      id: t.fact(
        `released.${a.index + 1}`,
        `${a.label} loss released outside Form 8582`,
        "federal.form8582.activities",
        a.portion.releasedOutsideCents,
      ),
      amountCents: a.portion.releasedOutsideCents,
    }));
    from.push(t.total("released", "8582.release", "IRC §469(g)(1), (c)(7)", "Losses released outside the limitation", parts));
  }
  t.step(
    "allowed",
    "8582.11",
    "Form 8582 line 11; IRC §469",
    allowedStatement(f8582, totals, netCents),
    from,
    f8582.passiveLossAllowedCents,
  );
  return finish(ctx, t);
}

function carryforward(ctx: Ctx, f8582: Form8582Result, totals: FormTotals, allowed: LineProvenance): LineProvenance {
  const t = formTrace(SCOPE, FORM, "Carryfwd", CARRY_LABEL);
  const total = t.step(
    "total-losses",
    "8582.losses",
    "Form 8582 lines 1b-1c and 2b-2c",
    "Total current year and prior suspended activity losses",
    [t.fact("activities", "Passive activity losses", "federal.form8582.activities", totals.lossCents)],
    totals.lossCents,
  );
  const released =
    totals.releasedCents > 0 ? `; ${formatUsd(totals.releasedCents)} released outside Form 8582 is excluded from both amounts` : "";
  t.step(
    "carryforward",
    "8582.carryfwd",
    "Form 8582 Part VII; IRC §469(b)",
    `Total losses ${formatUsd(totals.lossCents)} less allowed ${formatUsd(totals.allowedCents)} are suspended and carried forward${released}`,
    [total, lastStepId(allowed)],
    f8582.passiveLossDisallowedCents,
  );
  return finish(ctx, t);
}

export function buildForm8582(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const f8582 = fed.form8582;
  if (fed.passiveLossDisallowedCents <= 0 && !f8582) return [];
  const src = input.scheduleEProperties?.length ? "input.scheduleEProperties" : "input.scheduleEOrdinaryIncomeCents";
  const fallback = (line: string, label: string, ruleId: string, citation: string, cents: number) =>
    singleFactLine(ctx, SCOPE, FORM, line, label, ruleId, citation, label, src, cents);
  const out: LineProvenance[] = [];
  if (f8582 && f8582.specialAllowanceCents > 0) {
    out.push(
      fallback(
        "9",
        "Special allowance for active rental real estate",
        "8582.9",
        "Form 8582 line 9; IRC §469(i)",
        f8582.specialAllowanceCents,
      ),
    );
  }
  const totals = f8582 ? formTotals(f8582) : undefined;
  const allowed =
    f8582 && totals
      ? line11(ctx, f8582, totals)
      : fallback("11", LINE11_LABEL, "8582.11", "Form 8582 line 11; IRC §469", fed.passiveLossAllowedCents);
  out.push(allowed);
  if (fed.passiveLossDisallowedCents > 0) {
    out.push(
      f8582 && totals
        ? carryforward(ctx, f8582, totals, allowed)
        : fallback("Carryfwd", CARRY_LABEL, "8582.carryfwd", "Form 8582; IRC §469(b)", fed.passiveLossDisallowedCents),
    );
  }
  return out;
}

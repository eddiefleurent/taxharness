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

const netOf = (a: PassiveActivityResult): number => sumSafeCents([a.currentIncomeOrLossCents, -a.priorSuspendedLossCents]);

const isLimited = (a: PassiveActivityResult): boolean => !a.treatedAsNonPassive && !(a.disposedInFull && netOf(a) < 0);

function activitySteps(t: LineTrace, ctx: Ctx, activity: PassiveActivityResult, index: number): string {
  const key = `activity.${index + 1}`;
  const label = activity.name ?? activity.id ?? `Passive activity ${index + 1}`;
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
  return t.step(
    key,
    "8582.activity-net",
    "Form 8582 Parts IV-V",
    `${label}: rents or income minus expenses, less prior suspended loss = ${formatUsd(netOf(activity))}`,
    from,
    netOf(activity),
  );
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

function line11(ctx: Ctx, f8582: Form8582Result): LineProvenance {
  const t = formTrace(SCOPE, FORM, "11", LINE11_LABEL);
  const activitySum = f8582.activities.flatMap((activity, index) =>
    isLimited(activity) ? [{ id: activitySteps(t, ctx, activity, index), amountCents: netOf(activity) }] : [],
  );
  const netStep = t.total(
    "net-passive",
    "8582.3",
    "Form 8582 line 3; IRC §469(d)(1)",
    "Net passive activity income or loss before the Form 8582 limitation",
    activitySum,
  );
  const used = allowanceSteps(t, ctx, f8582, netStep);
  t.step(
    "allowed",
    "8582.11",
    "Form 8582 line 11; IRC §469",
    "Losses allowed this year: passive income offsets, plus the special allowance, plus losses released outside the limitation",
    [netStep, used],
    f8582.passiveLossAllowedCents,
  );
  return finish(ctx, t);
}

function carryforward(ctx: Ctx, f8582: Form8582Result, allowed: LineProvenance): LineProvenance {
  const t = formTrace(SCOPE, FORM, "Carryfwd", CARRY_LABEL);
  const totalLossCents = sumSafeCents([f8582.passiveLossAllowedCents, f8582.passiveLossDisallowedCents]);
  const total = t.step(
    "total-losses",
    "8582.losses",
    "Form 8582 lines 1b-1c and 2b-2c",
    "Total current year and prior suspended activity losses",
    [t.fact("activities", "Passive activity losses", "federal.form8582.activities", totalLossCents)],
    totalLossCents,
  );
  t.step(
    "carryforward",
    "8582.carryfwd",
    "Form 8582 Part VII; IRC §469(b)",
    `Total losses ${formatUsd(totalLossCents)} less allowed ${formatUsd(f8582.passiveLossAllowedCents)} are suspended and carried forward`,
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
  const allowed = f8582
    ? line11(ctx, f8582)
    : fallback("11", LINE11_LABEL, "8582.11", "Form 8582 line 11; IRC §469", fed.passiveLossAllowedCents);
  out.push(allowed);
  if (fed.passiveLossDisallowedCents > 0) {
    out.push(
      f8582
        ? carryforward(ctx, f8582, allowed)
        : fallback("Carryfwd", CARRY_LABEL, "8582.carryfwd", "Form 8582; IRC §469(b)", fed.passiveLossDisallowedCents),
    );
  }
  return out;
}

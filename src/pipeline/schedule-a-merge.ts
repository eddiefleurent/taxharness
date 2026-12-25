import type { Form1098Record } from "../ai/index.js";
import { sumSafeCents } from "../tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft } from "../tax/core/schemas.js";
import { type ScheduleAStateWithholdingSources, stateWithholdingCentsForScheduleA } from "../tax/index.js";
import { hasNonSaltScheduleA, mergeScheduleA } from "./return-merge-schedule-a.js";

function sumForm1098Amounts(records: readonly Form1098Record[]): {
  mortgageInterestCents: number;
  mortgageAverageBalanceCents: number;
  mortgageInsurancePremiumsCents: number;
  realEstateTaxesCents: number;
} {
  return records.reduce(
    (acc, record) => ({
      mortgageInterestCents: sumSafeCents([acc.mortgageInterestCents, record.box1MortgageInterestCents, record.box6PointsPaidCents]),
      mortgageAverageBalanceCents: sumSafeCents([acc.mortgageAverageBalanceCents, record.box2OutstandingPrincipalCents ?? 0]),
      mortgageInsurancePremiumsCents: sumSafeCents([acc.mortgageInsurancePremiumsCents, record.box5MortgageInsurancePremiumsCents ?? 0]),
      realEstateTaxesCents: sumSafeCents([acc.realEstateTaxesCents, record.box10PropertyTaxesCents]),
    }),
    { mortgageInterestCents: 0, mortgageAverageBalanceCents: 0, mortgageInsurancePremiumsCents: 0, realEstateTaxesCents: 0 },
  );
}

export function mergeForm1098ScheduleA(
  base: TaxReturnInputDraft["scheduleA"],
  form1098s: readonly Form1098Record[],
  stateTaxWithheldCents = 0,
): TaxReturnInputDraft["scheduleA"] {
  const t = sumForm1098Amounts(form1098s);
  if (Object.values(t).every((v) => v === 0) && (stateTaxWithheldCents === 0 || base?.stateAndLocalTaxesCents !== undefined)) return base;
  const opt = (cur: number | undefined, add: number) => (add > 0 || cur !== undefined ? sumSafeCents([cur ?? 0, add]) : undefined);
  const mortgageAverageBalanceCents = opt(base?.mortgageAverageBalanceCents, t.mortgageAverageBalanceCents);
  const mortgageInsurancePremiumsCents = opt(base?.mortgageInsurancePremiumsCents, t.mortgageInsurancePremiumsCents);
  const realEstateTaxesCents = opt(base?.realEstateTaxesCents, t.realEstateTaxesCents);
  return {
    ...base,
    mortgageInterestCents: sumSafeCents([base?.mortgageInterestCents ?? 0, t.mortgageInterestCents]),
    stateAndLocalTaxesCents: base?.stateAndLocalTaxesCents ?? stateTaxWithheldCents,
    ...(mortgageAverageBalanceCents !== undefined ? { mortgageAverageBalanceCents } : {}),
    ...(mortgageInsurancePremiumsCents !== undefined ? { mortgageInsurancePremiumsCents } : {}),
    ...(realEstateTaxesCents !== undefined ? { realEstateTaxesCents } : {}),
  };
}

export function excludeForm1098Contributions(
  scheduleA: TaxReturnInputDraft["scheduleA"],
  excluded: readonly Form1098Record[] | undefined,
): TaxReturnInputDraft["scheduleA"] {
  if (!scheduleA || !excluded || excluded.length === 0) return scheduleA;
  const totals = sumForm1098Amounts(excluded);
  const next = {
    ...scheduleA,
    mortgageInterestCents: Math.max(0, sumSafeCents([scheduleA.mortgageInterestCents ?? 0, -totals.mortgageInterestCents])),
  };
  const reduceOptional = (
    field: "mortgageAverageBalanceCents" | "mortgageInsurancePremiumsCents" | "realEstateTaxesCents",
    duplicateCents: number,
  ): void => {
    const current = next[field];
    if (current === undefined) return;
    const remaining = Math.max(0, sumSafeCents([current, -duplicateCents]));
    if (remaining === 0 && duplicateCents > 0) delete next[field];
    else next[field] = remaining;
  };
  reduceOptional("mortgageAverageBalanceCents", totals.mortgageAverageBalanceCents);
  reduceOptional("mortgageInsurancePremiumsCents", totals.mortgageInsurancePremiumsCents);
  reduceOptional("realEstateTaxesCents", totals.realEstateTaxesCents);
  return next;
}

type WithholdingInput = Partial<
  Pick<
    TaxReturnInputDraft,
    | "w2s"
    | "form1099Rs"
    | "form1099Necs"
    | "form1099Miscs"
    | "form1099Ints"
    | "form1099Divs"
    | "form1099Gs"
    | "form1099Ks"
    | "formW2Gs"
    | "capitalLots"
    | "filingStatus"
    | "scheduleCOwner"
  >
>;

export function scheduleAWithholdingSources(input: WithholdingInput): ScheduleAStateWithholdingSources {
  return {
    w2s: input.w2s ?? [],
    form1099Rs: input.form1099Rs ?? [],
    form1099Necs: input.form1099Necs ?? [],
    form1099Miscs: input.form1099Miscs ?? [],
    form1099Ints: input.form1099Ints ?? [],
    form1099Divs: input.form1099Divs ?? [],
    form1099Gs: input.form1099Gs ?? [],
    form1099Ks: input.form1099Ks ?? [],
    formW2Gs: input.formW2Gs ?? [],
    capitalLots: input.capitalLots ?? [],
  };
}

export function scheduleAWithholdingCents(
  input: WithholdingInput,
  filingStatus?: FilingStatus,
  scheduleCOwner?: "primary" | "spouse",
): number {
  return stateWithholdingCentsForScheduleA(
    scheduleAWithholdingSources(input),
    filingStatus ?? input.filingStatus ?? "mfj",
    scheduleCOwner ?? input.scheduleCOwner ?? "primary",
  );
}

export function mergeScheduleAWithSeeding(args: {
  base: TaxReturnInputDraft["scheduleA"];
  incoming: TaxReturnInputDraft["scheduleA"];
  baseWithheldCents: number;
  incomingWithheldCents: number;
  mergedWithheldCents: number;
  skippedWithheldCents: number;
  lumpSumItemizedCents?: number | undefined;
}): TaxReturnInputDraft["scheduleA"] {
  const incomingSaltCents = args.incoming?.stateAndLocalTaxesCents ?? 0;
  const incomingExplicit = args.incoming !== undefined && incomingSaltCents !== args.incomingWithheldCents;
  if (args.base === undefined) {
    if (args.incoming === undefined) return undefined;
    if (incomingExplicit) return args.incoming;
    if ((args.lumpSumItemizedCents ?? 0) > 0 && !hasNonSaltScheduleA(args.incoming)) return undefined;
    return { ...args.incoming, stateAndLocalTaxesCents: args.mergedWithheldCents };
  }
  const baseSaltCents = args.base.stateAndLocalTaxesCents ?? 0;
  const baseAuto = baseSaltCents === args.baseWithheldCents;
  if (!baseAuto) {
    if (args.incoming === undefined) return args.base;
    const explicitIncoming = incomingExplicit ? Math.max(0, sumSafeCents([incomingSaltCents, -args.skippedWithheldCents])) : 0;
    return mergeScheduleA(args.base, { ...args.incoming, stateAndLocalTaxesCents: explicitIncoming });
  }
  if (args.incoming === undefined) {
    if (baseSaltCents === args.mergedWithheldCents) return args.base;
    return { ...args.base, stateAndLocalTaxesCents: args.mergedWithheldCents };
  }
  if (incomingExplicit) {
    const explicitIncoming = Math.max(0, sumSafeCents([incomingSaltCents, -args.skippedWithheldCents]));
    return mergeScheduleA(args.base, { ...args.incoming, stateAndLocalTaxesCents: explicitIncoming });
  }
  const merged = mergeScheduleA(args.base, { ...args.incoming, stateAndLocalTaxesCents: 0 });
  if (!merged || (merged.stateAndLocalTaxesCents ?? 0) === args.mergedWithheldCents) return merged;
  return { ...merged, stateAndLocalTaxesCents: args.mergedWithheldCents };
}

function hasForm1098ScheduleAFields(scheduleA: TaxReturnInputDraft["scheduleA"]): boolean {
  if (!scheduleA) return false;
  return (
    (scheduleA.mortgageInterestCents ?? 0) > 0 ||
    (scheduleA.realEstateTaxesCents ?? 0) > 0 ||
    (scheduleA.mortgageAverageBalanceCents ?? 0) > 0 ||
    (scheduleA.mortgageInsurancePremiumsCents ?? 0) > 0
  );
}

export function mergeBatchScheduleA(args: {
  base: TaxReturnInputDraft;
  incoming: TaxReturnInputDraft;
  merged: TaxReturnInputDraft;
  skippedSources: ScheduleAStateWithholdingSources;
  recordsAdded: number;
  duplicatesSkipped: number;
  allowMerge: boolean;
  hasCarriedStateWithholding?: boolean;
  hasSupersededScheduleARecord?: boolean;
  duplicateForm1098s?: readonly Form1098Record[];
  supersededBaseForm1098s?: readonly Form1098Record[];
  supersededIncomingForm1098s?: readonly Form1098Record[];
  keptIncomingForm1098s?: readonly Form1098Record[];
}): TaxReturnInputDraft["scheduleA"] {
  const excludedIncoming = [...new Set([...(args.duplicateForm1098s ?? []), ...(args.supersededIncomingForm1098s ?? [])])];
  const baseScheduleA = excludeForm1098Contributions(args.base.scheduleA, args.supersededBaseForm1098s);
  const rawIncoming = excludeForm1098Contributions(args.incoming.scheduleA, excludedIncoming);
  const incoming =
    rawIncoming === undefined && (args.supersededBaseForm1098s?.length ?? 0) > 0 && (args.keptIncomingForm1098s?.length ?? 0) > 0
      ? mergeForm1098ScheduleA(undefined, args.keptIncomingForm1098s ?? [], 0)
      : rawIncoming;
  const hasSupersededBase = (args.supersededBaseForm1098s?.length ?? 0) > 0 || Boolean(args.hasSupersededScheduleARecord);
  const skipDuplicateOnly =
    !hasSupersededBase &&
    !args.hasCarriedStateWithholding &&
    args.duplicatesSkipped > 0 &&
    args.recordsAdded === 0 &&
    !hasNonSaltScheduleA(incoming);
  if (!args.allowMerge || skipDuplicateOnly) return undefined;
  const filingStatus = args.incoming.filingStatus ?? args.base.filingStatus ?? "mfj";
  const scheduleCOwner = args.incoming.scheduleCOwner ?? args.base.scheduleCOwner ?? "primary";
  const baseWithheldCents = scheduleAWithholdingCents(args.base, filingStatus, scheduleCOwner);
  const supersededBaseSet = new Set<Form1098Record>(args.supersededBaseForm1098s ?? []);
  const survivingBaseForm1098s = (args.base.form1098s ?? []).filter((record) => !supersededBaseSet.has(record));
  const seededBaseScheduleA =
    !hasForm1098ScheduleAFields(baseScheduleA) && hasForm1098ScheduleAFields(incoming) && survivingBaseForm1098s.length > 0
      ? mergeForm1098ScheduleA(baseScheduleA, survivingBaseForm1098s, baseWithheldCents)
      : baseScheduleA;
  return mergeScheduleAWithSeeding({
    base: seededBaseScheduleA,
    incoming,
    baseWithheldCents,
    incomingWithheldCents: scheduleAWithholdingCents(args.incoming, filingStatus, scheduleCOwner),
    mergedWithheldCents: scheduleAWithholdingCents(args.merged, filingStatus, scheduleCOwner),
    skippedWithheldCents: stateWithholdingCentsForScheduleA(args.skippedSources, filingStatus, scheduleCOwner),
    lumpSumItemizedCents: args.merged.itemizedDeductionsCents,
  });
}

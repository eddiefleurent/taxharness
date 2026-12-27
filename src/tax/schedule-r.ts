import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { disabilityPensionEarnedIncomeCents } from "./disability-retirement.js";

const ELDERLY_AGE = 65;

export interface ScheduleRResult {
  qualifyingFilers: number;
  initialAmountCents: number;
  reductionCents: number;
  creditBaseCents: number;
  tentativeCreditCents: number;
  creditCents: number;
  statutoryInitialCents?: number;
  disabilityCapCents?: number;
  nontaxableSocialSecurityCents?: number;
  agiLimitCents?: number;
  taxLimitCents?: number;
}

export function calculateScheduleR(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  ctx: { agiCents: number; nontaxableSocialSecurityCents: number; taxLimitCents: number },
): ScheduleRResult | undefined {
  const form = input.scheduleR;
  if (!form) return undefined;
  const rules = params.federal.scheduleR;
  if (rules.requiresLivingApart && !form.livedApartAllYear) return undefined;
  const joint = params.includesSpouseWages;
  const members = [
    { owner: "primary" as const, age: input.primaryAge, disabled: form.primaryDisabled },
    ...(joint ? [{ owner: "spouse" as const, age: input.spouseAge, disabled: form.spouseDisabled }] : []),
  ];
  const qualifying = members.filter((m) => (m.age ?? 0) >= ELDERLY_AGE || m.disabled);
  if (qualifying.length === 0) return undefined;
  const initialCents = rules.initialCents;
  const statutoryCents = qualifying.length === 2 ? rules.bothInitialCents : initialCents;
  const capCents = sumSafeCents(
    qualifying.map((m) => ((m.age ?? 0) >= ELDERLY_AGE ? initialCents : disabilityPensionEarnedIncomeCents(input, params, math, m.owner))),
  );
  const initialAmountCents = Math.min(statutoryCents, capCents);
  const agiExcessCents = Math.max(0, sumSafeCents([ctx.agiCents, -rules.agiLimitCents]));
  const reductionCents = sumSafeCents([
    ctx.nontaxableSocialSecurityCents,
    math.line(form.nontaxablePensionAndDisabilityCents),
    math.applyRationalRate(agiExcessCents, 1n, 2n),
  ]);
  const creditBaseCents = Math.max(0, sumSafeCents([initialAmountCents, -reductionCents]));
  const tentativeCreditCents = math.applyRationalRate(creditBaseCents, 15n, 100n);
  return {
    qualifyingFilers: qualifying.length,
    initialAmountCents,
    reductionCents,
    creditBaseCents,
    tentativeCreditCents,
    creditCents: Math.min(tentativeCreditCents, Math.max(0, ctx.taxLimitCents)),
    statutoryInitialCents: statutoryCents,
    disabilityCapCents: capCents,
    nontaxableSocialSecurityCents: ctx.nontaxableSocialSecurityCents,
    agiLimitCents: rules.agiLimitCents,
    taxLimitCents: Math.max(0, ctx.taxLimitCents),
  };
}

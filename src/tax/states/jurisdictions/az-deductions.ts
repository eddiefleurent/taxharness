import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput, TaxYear } from "../../core/schemas.js";
import type { StateFederalScheduleAContext } from "../../core/state-types.js";
import {
  federalBasicStandardDeductionCents,
  federalSaltCapCents,
  isQss,
  resolveStateDeduction,
  resolveStateScheduleAComponents,
  stateItemizedDeductionCents,
} from "../brackets.js";
import type { StateFederalContext } from "../types.js";

const AZ_CHARITABLE_INCREASE_PERCENT: Partial<Record<TaxYear, bigint>> = { 2022: 27n, 2023: 31n, 2024: 33n, 2025: 34n };
const AZ_2026_STATE_LOCAL_TAX_LIMIT_CENTS = d(10_000);
const AZ_2026_MFS_STATE_LOCAL_TAX_LIMIT_CENTS = d(5_000);

interface AzDeductionFacts {
  agiCents: number;
  federal?: StateFederalContext;
  scheduleA?: StateFederalScheduleAContext;
}

function azStateAndLocalTaxesCents(input: TaxReturnInput, agiCents: number, math: LineMath): number {
  const schedule = input.scheduleA;
  if (!schedule) return 0;
  const paidCents = sumSafeCents([
    Math.max(math.line(schedule.stateAndLocalTaxesCents), math.line(schedule.stateAndLocalGeneralSalesTaxCents ?? 0)),
    math.line(schedule.realEstateTaxesCents ?? 0),
    math.line(schedule.personalPropertyTaxesCents ?? 0),
  ]);
  const limitCents =
    input.taxYear >= 2026
      ? input.filingStatus === "mfs"
        ? AZ_2026_MFS_STATE_LOCAL_TAX_LIMIT_CENTS
        : AZ_2026_STATE_LOCAL_TAX_LIMIT_CENTS
      : federalSaltCapCents(input, agiCents, math);
  return Math.min(paidCents, limitCents);
}

export function azDeductionOutcome(input: TaxReturnInput, facts: AzDeductionFacts, math: LineMath) {
  const status = isQss(input) ? "hoh" : input.filingStatus;
  const components = facts.scheduleA ?? resolveStateScheduleAComponents(input, facts.agiCents, math, facts.federal);
  const basicStandardCents = federalBasicStandardDeductionCents({ taxYear: input.taxYear, filingStatus: status });
  const giftsCents = sumSafeCents([
    Math.max(0, components?.charitableCashCents ?? 0, input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0),
    Math.max(0, components?.charitableNonCashCents ?? 0),
  ]);
  const percent = AZ_CHARITABLE_INCREASE_PERCENT[input.taxYear];
  const charitableIncreaseCents =
    percent === undefined
      ? Math.min(giftsCents, d(status === "mfj" ? 2_000 : 1_000))
      : math.applyRationalRate(math.line(giftsCents), percent, 100n);
  const itemizedCents = sumSafeCents([
    stateItemizedDeductionCents(input, facts.agiCents, {
      federal: facts.federal,
      scheduleA: components,
      math,
      medicalFloorPercent: 0,
      mortgageUseBeforeMcc: true,
      includeCasualtyAndTheftLosses: true,
      includeRealEstateTaxes: false,
      includePersonalPropertyTaxes: false,
    }),
    azStateAndLocalTaxesCents(input, facts.agiCents, math),
  ]);
  const premiumsCents = Math.max(0, components?.ltcQualifiedEnteredCents ?? 0);
  const { usedItemized } = resolveStateDeduction(
    input,
    sumSafeCents([basicStandardCents, charitableIncreaseCents, premiumsCents]),
    itemizedCents,
  );
  return {
    basicStandardCents,
    charitableIncreaseCents,
    itemizedCents,
    usedItemized,
    deductionCents: usedItemized ? itemizedCents : sumSafeCents([basicStandardCents, charitableIncreaseCents]),
    longTermCareSubtractionCents: usedItemized ? 0 : premiumsCents,
  };
}

import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import type { StateFederalContext } from "../types.js";

const FEDERAL_QUALIFIED_LOSS_FLOOR_CENTS = d(500);
const WI_EVENT_FLOOR_CENTS = d(100);

export function wiDependentCareExclusionLimitCents(input: TaxReturnInput): number {
  if (input.taxYear < 2026) return Number.POSITIVE_INFINITY;
  return input.filingStatus === "mfs" && !input.dependentCareMfsException ? d(2_500) : d(5_000);
}

export function wiDependentCareAdditionCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const excludedCents = Math.max(0, math.line(federal.form2441ExcludedEmployerBenefitsCents ?? 0));
  return sumSafeCents([excludedCents, -Math.min(excludedCents, wiDependentCareExclusionLimitCents(input))]);
}

function lossAboveEventFloorCents(input: TaxReturnInput, federal: StateFederalContext, math: LineMath): number {
  const { form4684 } = federal;
  if (!form4684 || (form4684.sectionAEvents.length === 0 && form4684.sectionBEvents.length === 0)) {
    const netLossCents = math.line(input.qualifiedDisasterLossCents ?? 0);
    return netLossCents > 0 ? sumSafeCents([netLossCents, FEDERAL_QUALIFIED_LOSS_FLOOR_CENTS, -WI_EVENT_FLOOR_CENTS]) : 0;
  }
  const lossesCents = (federallyDeclared: boolean) =>
    sumSafeCents(
      form4684.sectionAEvents
        .filter((event) => !event.electPriorYear165i && event.federallyDeclaredDisaster === federallyDeclared)
        .map((event) => Math.max(0, sumSafeCents([event.line10TotalLossCents, -WI_EVENT_FLOOR_CENTS]))),
    );
  const gainsCents = form4684.line13TotalPersonalGainsCents;
  return sumSafeCents([lossesCents(true), Math.min(lossesCents(false), gainsCents), -gainsCents]);
}

export function wiDisasterLossCents(input: TaxReturnInput, federal: StateFederalContext, agiCents: number, math: LineMath): number {
  if (input.taxYear < 2026) return math.line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  return Math.max(0, sumSafeCents([lossAboveEventFloorCents(input, federal, math), -math.applyRationalRate(agiCents, 1n, 10n)]));
}

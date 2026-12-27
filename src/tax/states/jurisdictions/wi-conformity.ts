import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import { taxParamsFor } from "../../core/params.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { calculateForm4684 } from "../../form-4684.js";
import { isQss } from "../brackets.js";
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

export function wiDisasterLossCents(input: TaxReturnInput, federal: StateFederalContext, agiCents: number, math: LineMath): number {
  if (input.taxYear < 2026) return math.line(federal.casualtyAndDisasterLossCents ?? input.qualifiedDisasterLossCents ?? 0);
  const form4684 = input.form4684;
  if (form4684 && (form4684.sectionAEvents.length > 0 || form4684.sectionBEvents.length > 0)) {
    const sectionAEvents = form4684.sectionAEvents
      .filter((event) => event.federallyDeclaredDisaster)
      .map((event) => ({ ...event, stateDeclaredDisaster: false, isQualifiedDisasterLoss: false }));
    const params = taxParamsFor(input.taxYear, input.filingStatus, isQss(input));
    return calculateForm4684({ ...form4684, sectionAEvents }, agiCents, params, math)?.result.scheduleALine15CasualtyLossCents ?? 0;
  }
  const netLossCents = math.line(input.qualifiedDisasterLossCents ?? 0);
  if (netLossCents <= 0) return 0;
  const aboveEventFloorCents = sumSafeCents([netLossCents, FEDERAL_QUALIFIED_LOSS_FLOOR_CENTS, -WI_EVENT_FLOOR_CENTS]);
  return Math.max(0, sumSafeCents([aboveEventFloorCents, -math.applyRationalRate(agiCents, 1n, 10n)]));
}

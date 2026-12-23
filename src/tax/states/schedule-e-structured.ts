import type { LineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { computeScheduleEPropertyNetCents, type TaxReturnInput } from "../core/schemas.js";

interface StructuredScheduleEStateAmounts {
  k1PartnershipCents: number;
  k1SCorpCents: number;
  rentalNetCents: number;
}

export function structuredScheduleEStateAmounts(input: TaxReturnInput, math: LineMath): StructuredScheduleEStateAmounts {
  const { line } = math;
  const k1NetCents = (k1: NonNullable<TaxReturnInput["k1s"]>[number]) =>
    sumSafeCents([
      line(k1.nonpassiveIncomeCents),
      -line(k1.nonpassiveLossCents),
      -line(k1.section179Cents),
      line(k1.passiveIncomeCents),
      -line(k1.passiveLossCents),
    ]);
  const k1s = input.k1s ?? [];
  const k1PartnershipCents = sumSafeCents(k1s.filter((k1) => k1.entityType === "P").map(k1NetCents));
  const k1SCorpCents = sumSafeCents(k1s.filter((k1) => k1.entityType === "S").map(k1NetCents));
  const rentalNetCents = sumSafeCents(
    (input.scheduleEProperties ?? []).map((property) => computeScheduleEPropertyNetCents(property, line)),
  );
  return { k1PartnershipCents, k1SCorpCents, rentalNetCents };
}

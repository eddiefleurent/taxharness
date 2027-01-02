import type { ObbbProfile } from "./obbb-profiles.js";

export type ObbbField = "fiitax" | "eitc" | "additionalMedicareTax";

export interface ObbbDifference {
  profile: ObbbProfile;
  year: number;
  field: ObbbField;
  delta: number;
}

type DivergenceKey = `${number}:${ObbbProfile}:${ObbbField}`;
const knownDivergences: Partial<Record<DivergenceKey, { delta: number; tolerance: number; citation: string }>> = {};

export function obbbDivergenceReason({ profile, year, field, delta }: ObbbDifference): string | undefined {
  const known = knownDivergences[`${year}:${profile}:${field}`];
  if (known && Math.abs(delta - known.delta) <= known.tolerance) return known.citation;
  return undefined;
}

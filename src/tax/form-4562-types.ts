import type { Form4562VehicleCategory } from "./core/schemas.js";
import type { Form4562Convention, Form4562Method, Form4562RecoveryPeriod } from "./core/schemas-individual-breaks.js";

export interface Form4562AssetResult {
  description?: string;
  activity: "scheduleC" | "scheduleE";
  activityIndex?: number;
  owner: "primary" | "spouse";
  vehicleCategory?: Form4562VehicleCategory;
  irc280fCapAppliedCents?: number;
  costSegComponent?: "5yr" | "7yr" | "15yr" | "building";
  costBasisCents: number;
  businessUsePercent: number;
  depreciableBasisCents: number;
  placedInServiceYear: number;
  recoveryPeriodYears: Form4562RecoveryPeriod;
  convention: Form4562Convention;
  method: Form4562Method;
  section179ElectedCents: number;
  section179TentativeCents: number;
  section179AllowedCents: number;
  bonusRatePercent: number;
  bonusDepreciationCents: number;
  macrsBasisCents: number;
  macrsDepreciationCents: number;
  totalDepreciationCents: number;
  priorDepreciationCents: number;
  remainingBasisCents: number;
}

export interface Form4562Result {
  section179DollarLimitCents: number;
  section179PhaseoutThresholdCents: number;
  section179TotalPropertyCostCents: number;
  section179PhaseoutReductionCents: number;
  section179ReducedDollarLimitCents: number;
  section179PriorCarryforwardInCents: number;
  section179TentativeCents: number;
  section179BusinessIncomeLimitCents: number;
  section179AllowedCents: number;
  section179CarryforwardOutCents: number;
  bonusDepreciationCents: number;
  macrsDepreciationCents: number;
  totalDepreciationCents: number;
  scheduleCDepreciationCents: number;
  primaryScheduleCDepreciationCents: number;
  spouseScheduleCDepreciationCents: number;
  scheduleEDepreciationCents: number;
  scheduleEDepreciationByActivityCents: Record<number, number>;
  k1Section179RequestedCents?: number;
  k1Section179TentativeCents?: number;
  k1Section179AllowedCents?: number;
  k1Section179DollarCapDisallowedCents?: number;
  k1Section179AllowedByIndexCents?: number[];
  assets: Form4562AssetResult[];
}

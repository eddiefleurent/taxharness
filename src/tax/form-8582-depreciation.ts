import type { EngineWarning } from "./core/engine-warning.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import {
  isScheduleERoyaltyProperty,
  isScheduleESection280aApplicable,
  isScheduleEUnderMastersExclusion,
  type PassiveActivityInput,
  type TaxReturnInput,
} from "./core/schemas.js";
import type { Form4562Result } from "./form-4562-types.js";
import { isShortTermRentalNonPassive } from "./rental-safe-harbors.js";

export interface ApplyScheduleEDepreciationResult {
  passiveInput: TaxReturnInput;
  additionalRentalCents: number;
  warnings: EngineWarning[];
}

export function applyScheduleEDepreciation(
  input: TaxReturnInput,
  form4562: Form4562Result | undefined,
  miscRentsCents: number,
): ApplyScheduleEDepreciationResult {
  const warnings: EngineWarning[] = [];
  if (!form4562 || form4562.scheduleEDepreciationCents <= 0) {
    return { passiveInput: input, additionalRentalCents: miscRentsCents, warnings };
  }
  const props = input.scheduleEProperties ?? [];
  const hasPassive = (input.passiveActivities?.length ?? 0) > 0;
  const linkedByProp = new Map<number, number>();
  const linkedByPassive = new Map<number, number>();
  let unlinkedCents = 0;
  for (const asset of form4562.assets.filter((a) => a.activity === "scheduleE")) {
    const cents = Math.max(0, asset.totalDepreciationCents);
    if (cents === 0) continue;
    if (asset.activityIndex !== undefined && props.length === 0) {
      linkedByPassive.set(asset.activityIndex, sumSafeCents([linkedByPassive.get(asset.activityIndex) ?? 0, cents]));
    } else if (asset.activityIndex !== undefined) {
      linkedByProp.set(asset.activityIndex, sumSafeCents([linkedByProp.get(asset.activityIndex) ?? 0, cents]));
    } else {
      unlinkedCents = sumSafeCents([unlinkedCents, cents]);
    }
  }
  if (linkedByProp.size === 0 && linkedByPassive.size === 0 && unlinkedCents === 0) unlinkedCents = form4562.scheduleEDepreciationCents;
  let additionalRentalCents = miscRentsCents;
  let passiveActivities = input.passiveActivities;
  const targets = new Map<number, number>();
  const routedByIndex = new Map<number, number>();
  let poolCents = unlinkedCents;
  for (const [index, cents] of linkedByProp) {
    const prop = props[index];
    if (!prop) {
      warnings.push({
        code: "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION",
        message: `Form 4562 Schedule E depreciation (${formatUsd(cents)}) references out-of-bounds activityIndex ${index} (${props.length} Schedule E properties); it is redirected to the unlinked Schedule E depreciation pool. Set activityIndex to a valid rental property index.`,
      });
      poolCents = sumSafeCents([poolCents, cents]);
      continue;
    }
    if (isScheduleERoyaltyProperty(prop)) {
      poolCents = sumSafeCents([poolCents, cents]);
      continue;
    }
    routedByIndex.set(index, cents);
    targets.set(index, Math.max(prop.depreciationCents, cents));
  }
  for (const [index, cents] of linkedByPassive) {
    const activity = passiveActivities?.[index];
    if (!activity) {
      warnings.push({
        code: "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION",
        message: `Form 4562 Schedule E depreciation (${formatUsd(cents)}) references out-of-bounds passive activityIndex ${index} (${passiveActivities?.length ?? 0} passive activities); it is redirected to additional rental activity. Set activityIndex to a valid passive activity index.`,
      });
      additionalRentalCents = sumSafeCents([additionalRentalCents, -cents]);
    } else {
      passiveActivities = (passiveActivities ?? []).map((a, i) =>
        i === index ? { ...a, currentIncomeOrLossCents: sumSafeCents([a.currentIncomeOrLossCents, -cents]) } : a,
      );
    }
  }
  if (poolCents > 0) {
    const nonRoyalty = props.map((p, i) => (isScheduleERoyaltyProperty(p) ? -1 : i)).filter((i) => i >= 0);
    const propAt = (i: number) => {
      const prop = props[i];
      if (prop === undefined) throw new Error("Schedule E property index is missing");
      return prop;
    };
    const applyPoolToProperty = (index: number) => {
      targets.set(index, Math.max(propAt(index).depreciationCents, sumSafeCents([routedByIndex.get(index) ?? 0, poolCents])));
    };
    if (nonRoyalty.length === 1) {
      const index = nonRoyalty[0];
      if (index === undefined) throw new Error("Schedule E property index is missing");
      applyPoolToProperty(index);
    } else if (props.length > 0 && nonRoyalty.length === 0) {
      warnings.push({
        code: "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION",
        message: `Form 4562 Schedule E depreciation (${formatUsd(poolCents)}) is not linked to a Schedule E rental property and every Schedule E property is a royalty property, so it is attributed as additional rental activity instead of reducing royalty income. To attribute it to a rental property instead, link the asset (activityIndex) to a rental property or add a rental property; there is no rental property index among the current properties.`,
      });
      additionalRentalCents = sumSafeCents([additionalRentalCents, -poolCents]);
    } else if (props.length > 0) {
      warnings.push({
        code: "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION",
        message: `Form 4562 Schedule E depreciation (${formatUsd(poolCents)}) is not linked to a specific Schedule E property (activityIndex); it is assigned to one rental, preferring an eligible property without depreciation. The larger of manual and combined Form 4562 depreciation applies. Set the asset activityIndex to the property index to attribute it directly.`,
      });
      const eligible = (i: number) => !isScheduleEUnderMastersExclusion(propAt(i)) && !isScheduleESection280aApplicable(propAt(i));
      const index =
        nonRoyalty.find((i) => eligible(i) && propAt(i).depreciationCents === 0 && (routedByIndex.get(i) ?? 0) === 0) ??
        nonRoyalty.find((i) => eligible(i) && propAt(i).depreciationCents === 0) ??
        nonRoyalty.find(eligible) ??
        nonRoyalty[0];
      if (index === undefined) throw new Error("Schedule E property index is missing");
      applyPoolToProperty(index);
    } else if (hasPassive && passiveActivities?.[0]) {
      passiveActivities = (passiveActivities ?? []).map((a, i) =>
        i === 0 ? { ...a, currentIncomeOrLossCents: sumSafeCents([a.currentIncomeOrLossCents, -poolCents]) } : a,
      );
    } else {
      additionalRentalCents = sumSafeCents([additionalRentalCents, -poolCents]);
    }
  }
  const scheduleEProperties =
    props.length > 0
      ? props.map((p, i) => {
          const cents = targets.get(i);
          return cents === undefined ? p : { ...p, depreciationCents: cents };
        })
      : input.scheduleEProperties;
  const passiveInput: TaxReturnInput = {
    ...input,
    ...(scheduleEProperties !== undefined && { scheduleEProperties }),
    ...(passiveActivities !== undefined && { passiveActivities }),
  };
  return { passiveInput, additionalRentalCents, warnings };
}

export function eicScheduleEForActivities(
  activities: readonly { activity: PassiveActivityInput }[],
  results: readonly { treatedAsNonPassive: boolean; netScheduleECents: number }[],
  isRePro: boolean,
  eicBaseCents: number,
): number {
  const rent = [eicBaseCents];
  const other: number[] = [];
  activities.forEach(({ activity: a }, i) => {
    const r = results[i];
    if (!r) return;
    if (a.activityKind === "k1_partnership" || a.activityKind === "k1_scorp") {
      if (!r.treatedAsNonPassive) other.push(r.netScheduleECents);
      return;
    }
    const biz =
      (isRePro && a.materialParticipation) || isShortTermRentalNonPassive(a) || (r.treatedAsNonPassive && a.section162RentalBusiness);
    if (!biz) rent.push(r.netScheduleECents);
  });
  return sumSafeCents([Math.max(0, sumSafeCents(rent)), Math.max(0, sumSafeCents(other))]);
}

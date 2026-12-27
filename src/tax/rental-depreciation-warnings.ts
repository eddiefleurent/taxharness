import type { EngineWarning } from "./core/engine-warning.js";
import { isScheduleERoyaltyProperty, isScheduleEUnderMastersExclusion, type TaxReturnInput } from "./core/schemas.js";

const NO_DEPRECIATION_PROPERTY_TYPES: ReadonlySet<string> = new Set(["5", "6"]);

export function missingDepreciationWarnings(input: TaxReturnInput): EngineWarning[] {
  return (input.scheduleEProperties ?? []).flatMap((property, index): EngineWarning[] => {
    const missing =
      property.rentsReceivedCents > 0 &&
      property.depreciationCents === 0 &&
      property.expensesCents === 0 &&
      !isScheduleERoyaltyProperty(property) &&
      !isScheduleEUnderMastersExclusion(property) &&
      !NO_DEPRECIATION_PROPERTY_TYPES.has(property.propertyType);
    if (!missing) return [];
    return [
      {
        code: "RENTAL_DEPRECIATION_NOT_ENTERED",
        message: `Rental property #${index + 1} has rent but no depreciation. Add the building and any appliances or improvements to form4562.assets with activity "scheduleE" and activityIndex ${index} (residential buildings use 27.5 years, land is not depreciated), or enter depreciationCents. Set bonusEligible to true on an asset to take bonus depreciation.`,
      },
    ];
  });
}

import type { EngineWarning } from "./core/engine-warning.js";
import { isScheduleERoyaltyProperty, isScheduleEUnderMastersExclusion, type TaxReturnInput } from "./core/schemas.js";
import { parsePlacedDate } from "./form-4562-vehicles-costseg.js";

const NO_DEPRECIATION_PROPERTY_TYPES: ReadonlySet<string> = new Set(["5", "6"]);

export function missingDepreciationWarnings(input: TaxReturnInput): EngineWarning[] {
  const inServiceIndexes = new Set(
    (input.form4562?.assets ?? [])
      .filter((asset) => asset.activity === "scheduleE" && parsePlacedDate(asset, input.taxYear).year <= input.taxYear)
      .map((asset) => asset.activityIndex),
  );
  return (input.scheduleEProperties ?? []).flatMap((property, index): EngineWarning[] => {
    const missing =
      property.rentsReceivedCents > 0 &&
      property.depreciationCents === 0 &&
      !inServiceIndexes.has(index) &&
      !isScheduleERoyaltyProperty(property) &&
      !isScheduleEUnderMastersExclusion(property) &&
      !NO_DEPRECIATION_PROPERTY_TYPES.has(property.propertyType);
    if (!missing) return [];
    return [
      {
        code: "RENTAL_DEPRECIATION_NOT_ENTERED",
        message: `Rental property #${index + 1} has rent but no depreciation. Add the building and any appliances or improvements to form4562.assets with activity "scheduleE" and activityIndex ${index} (residential buildings use 27.5 years, land is not depreciated), or enter depreciationCents. If the building is fully depreciated, list it in form4562.assets with its original date and activityIndex ${index} to clear this reminder. Set bonusEligible to true on an asset to take bonus depreciation.`,
      },
    ];
  });
}

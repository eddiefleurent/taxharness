import { sumSafeCents } from "./money.js";
import type { TaxReturnInputDraft } from "./schemas.js";

type W2WithholdingSource = NonNullable<TaxReturnInputDraft["w2s"]>[number];

const NYC_LOCALITY_NAMES = new Set(["nyc", "new york", "new york city"]);
const YONKERS_LOCALITY_NAMES = new Set(["yonkers", "yon"]);

function normalizeLocality(name: string | undefined): string {
  return (name ?? "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

interface NyLocalWithholdingConflict {
  localityLabel: "NYC" | "Yonkers";
  dedicatedField: "box19NycWithheldCents" | "box19YonkersWithheldCents";
  dedicatedCents: number;
  genericCents: number;
  appliedCents: number;
}

interface W2NyLocalWithholding {
  nycCents: number;
  yonkersCents: number;
  otherBox19LocalCents: number;
  conflicts: NyLocalWithholdingConflict[];
}

export function resolveW2NyLocalWithholding(w2: W2WithholdingSource): W2NyLocalWithholding {
  const conflicts: NyLocalWithholdingConflict[] = [];
  const isNy = (w2.state ?? "").trim().toUpperCase() === "NY";
  const locality = normalizeLocality(w2.box20LocalityName);
  const genericRaw = w2.box19LocalWithheldCents ?? 0;

  const resolve = (
    localityLabel: "NYC" | "Yonkers",
    names: ReadonlySet<string>,
    dedicatedField: "box19NycWithheldCents" | "box19YonkersWithheldCents",
  ): { cents: number; consumedGeneric: boolean } => {
    const dedicated = w2[dedicatedField] ?? 0;
    const genericMatches = isNy && names.has(locality);
    const generic = genericMatches ? genericRaw : 0;
    if (dedicated > 0 && generic > 0) {
      const applied = Math.min(dedicated, generic);
      if (dedicated !== generic) {
        conflicts.push({ localityLabel, dedicatedField, dedicatedCents: dedicated, genericCents: generic, appliedCents: applied });
      }
      return { cents: applied, consumedGeneric: true };
    }
    return { cents: dedicated > 0 ? dedicated : generic, consumedGeneric: genericMatches };
  };

  const nyc = resolve("NYC", NYC_LOCALITY_NAMES, "box19NycWithheldCents");
  const yonkers = resolve("Yonkers", YONKERS_LOCALITY_NAMES, "box19YonkersWithheldCents");
  return {
    nycCents: nyc.cents,
    yonkersCents: yonkers.cents,
    otherBox19LocalCents: nyc.consumedGeneric || yonkers.consumedGeneric ? 0 : genericRaw,
    conflicts,
  };
}

export function w2LocalWithholdingAmounts(w2: W2WithholdingSource): number[] {
  if (!w2.localWithholdingRows?.length) {
    const { nycCents, yonkersCents, otherBox19LocalCents } = resolveW2NyLocalWithholding(w2);
    return [otherBox19LocalCents, nycCents, yonkersCents];
  }
  const nyc = w2.box19NycWithheldCents ?? 0;
  const yonkers = w2.box19YonkersWithheldCents ?? 0;
  const otherRows = w2.localWithholdingRows.filter((row) => {
    if (row.state.trim().toUpperCase() !== "NY") return true;
    const locality = normalizeLocality(row.locality);
    return !(nyc > 0 && NYC_LOCALITY_NAMES.has(locality)) && !(yonkers > 0 && YONKERS_LOCALITY_NAMES.has(locality));
  });
  return [...otherRows.map((row) => row.withheldCents), nyc, yonkers];
}

export function w2TotalLocalWithheldCents(w2: W2WithholdingSource): number {
  return sumSafeCents(w2LocalWithholdingAmounts(w2));
}

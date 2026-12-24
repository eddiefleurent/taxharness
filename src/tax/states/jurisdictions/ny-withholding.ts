import type { EngineWarning } from "../../core/engine-warning.js";
import type { LineMath } from "../../core/line-math.js";
import { formatUsd, sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";

const NYC_LOCALITY_NAMES = new Set(["nyc", "new york", "new york city"]);
const YONKERS_LOCALITY_NAMES = new Set(["yonkers", "yon"]);

function normalizeLocality(name: string | undefined): string {
  return (name ?? "").trim().toLowerCase().replace(/[_-]+/g, " ").replace(/\s+/g, " ");
}

interface NyLocalWithholdingResult {
  nycCents: number;
  yonkersCents: number;
  warnings: EngineWarning[];
}

export function nyLocalWithholdingSummary(input: TaxReturnInput, math: LineMath): NyLocalWithholdingResult {
  const warnings: EngineWarning[] = [];
  const nycAmounts: number[] = [];
  const yonkersAmounts: number[] = [];
  const joint = isJointSpouseReturn(input);

  const resolveLocality = (
    w: TaxReturnInput["w2s"][number],
    index: number,
    localityLabel: "NYC" | "Yonkers",
    names: ReadonlySet<string>,
    dedicatedField: "box19NycWithheldCents" | "box19YonkersWithheldCents",
  ): number => {
    const dedicated = w[dedicatedField] ?? 0;
    const genericMatches = w.state.trim().toUpperCase() === "NY" && names.has(normalizeLocality(w.box20LocalityName));
    const generic = genericMatches ? (w.box19LocalWithheldCents ?? 0) : 0;
    if (dedicated > 0 && generic > 0) {
      if (dedicated !== generic) {
        const applied = Math.min(dedicated, generic);
        warnings.push({
          code: "NY_W2_LOCAL_WITHHOLDING_CONFLICT",
          message: `W-2 #${index + 1} reports conflicting ${localityLabel} withholding in ${dedicatedField} (${formatUsd(dedicated)}) and box19LocalWithheldCents (${formatUsd(generic)}). Applied the lower amount (${formatUsd(applied)}) to avoid overstating payments; verify W-2 Box 19 and remove the duplicate entry.`,
          target: { group: "w2s", index, field: dedicatedField },
        });
        return applied;
      }
      return dedicated;
    }
    return dedicated > 0 ? dedicated : generic;
  };

  for (const [index, w] of input.w2s.entries()) {
    if (!joint && w.owner === "spouse") continue;
    nycAmounts.push(resolveLocality(w, index, "NYC", NYC_LOCALITY_NAMES, "box19NycWithheldCents"));
    yonkersAmounts.push(resolveLocality(w, index, "Yonkers", YONKERS_LOCALITY_NAMES, "box19YonkersWithheldCents"));
  }

  return { nycCents: math.line(sumSafeCents(nycAmounts)), yonkersCents: math.line(sumSafeCents(yonkersAmounts)), warnings };
}

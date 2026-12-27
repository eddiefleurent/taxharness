import type { EngineWarning } from "../../core/engine-warning.js";
import { resolveW2NyLocalWithholding } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { formatUsd, sumSafeCents } from "../../core/money.js";
import { originalW2Index } from "../../core/params.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { isJointSpouseReturn } from "../brackets.js";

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

  for (const [position, w] of input.w2s.entries()) {
    if (!joint && w.owner === "spouse") continue;
    const index = originalW2Index(input, position);
    const resolved = resolveW2NyLocalWithholding(w);
    nycAmounts.push(resolved.nycCents);
    yonkersAmounts.push(resolved.yonkersCents);
    for (const conflict of resolved.conflicts) {
      warnings.push({
        code: "NY_W2_LOCAL_WITHHOLDING_CONFLICT",
        message: `W-2 #${index + 1} reports conflicting ${conflict.localityLabel} withholding in ${conflict.dedicatedField} (${formatUsd(conflict.dedicatedCents)}) and box19LocalWithheldCents (${formatUsd(conflict.genericCents)}). Applied the lower amount (${formatUsd(conflict.appliedCents)}) to avoid overstating payments; verify W-2 Box 19 and remove the duplicate entry.`,
        target: { group: "w2s", index, field: conflict.dedicatedField },
      });
    }
  }

  return { nycCents: math.line(sumSafeCents(nycAmounts)), yonkersCents: math.line(sumSafeCents(yonkersAmounts)), warnings };
}

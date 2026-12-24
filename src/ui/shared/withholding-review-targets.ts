import type { LineProvenance } from "../../tax/index.js";

const targetsByGroup: Readonly<Record<string, { anchor: string; label: string }>> = {
  w2s: { anchor: "review-group-w2s", label: "Review W-2 withholding" },
  form1099Ints: { anchor: "review-group-form1099Ints", label: "Review 1099-INT withholding" },
  form1099Divs: { anchor: "review-group-form1099Divs", label: "Review 1099-DIV withholding" },
  form1099Rs: { anchor: "review-section-tech", label: "Review 1099-R, NEC or MISC withholding" },
  form1099Necs: { anchor: "review-section-tech", label: "Review 1099-R, NEC or MISC withholding" },
  form1099Miscs: { anchor: "review-section-tech", label: "Review 1099-R, NEC or MISC withholding" },
  form1099Gs: { anchor: "review-group-form1099Gs", label: "Review 1099-G withholding" },
  form1099Ks: { anchor: "review-group-form1099Ks", label: "Review 1099-K withholding" },
  formW2Gs: { anchor: "review-group-formW2Gs", label: "Review W-2G withholding" },
  capitalLots: { anchor: "review-group-capitalLots", label: "Review 1099-B or 1099-DA withholding" },
  ssa1099s: { anchor: "review-group-ssa1099s", label: "Review SSA-1099 withholding" },
};

export function withholdingReviewTargets(lines: readonly LineProvenance[]) {
  const targets = new Map<string, { anchor: string; label: string }>();
  for (const line of lines) {
    if (line.amountCents <= 0 || !["25a", "25b", "25c"].includes(line.line)) continue;
    for (const fact of line.given) {
      if ((fact.amountCents ?? 0) <= 0) continue;
      const key = /^input\.(\w+)\[\d+\]$/.exec(fact.source)?.[1];
      const target = key ? targetsByGroup[key] : undefined;
      if (target) targets.set(target.anchor, target);
    }
  }
  return [...targets.values()];
}

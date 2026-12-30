import { type TaxReturnInput, TaxReturnInputSchema } from "../../../src/tax/core/schemas.js";
import { sumSafeCents } from "../../../src/tax/engine.js";
import { applyHsaDistributions } from "./hsa.js";
import { mergedScheduleA } from "./itemized.js";
import { applyRetirementHints, type RetirementHints } from "./retirement.js";

export function mergeExtractedInput(
  base: TaxReturnInput,
  extracted: TaxReturnInput,
  hints?: RetirementHints,
  saltElection?: "G" | "L",
): TaxReturnInput {
  const withheld = sumSafeCents(
    extracted.w2s.filter((w) => w.owner === "primary" || base.filingStatus === "mfj").map((w) => w.box17StateWithheldCents),
  );
  const man = base.studentLoanInterest;
  const primaryECents = sumSafeCents(extracted.form1098Es.filter((f) => f.owner !== "spouse").map((f) => f.box1StudentLoanInterestCents));
  const spouseECents = sumSafeCents(extracted.form1098Es.filter((f) => f.owner === "spouse").map((f) => f.box1StudentLoanInterestCents));
  const primaryRecCents = man ? Math.max(0, sumSafeCents([man.interestPaidCents, -primaryECents])) : 0;
  const spouseRecCents = man ? Math.max(0, sumSafeCents([man.spouseInterestPaidCents ?? 0, -spouseECents])) : 0;
  const studentLoanInterest =
    man && (sumSafeCents([primaryRecCents, spouseRecCents]) > 0 || man.disqualified)
      ? { ...man, interestPaidCents: primaryRecCents, spouseInterestPaidCents: spouseRecCents }
      : undefined;
  const scheduleA = mergedScheduleA(base, extracted, withheld, saltElection);
  return TaxReturnInputSchema.parse({
    ...base,
    w2s: extracted.w2s,
    form1099Ints: [...extracted.form1099Ints, ...base.form1099Ints],
    form1099Divs: extracted.form1099Divs,
    form1099Rs: applyRetirementHints(extracted.form1099Rs, hints),
    form1099Necs: extracted.form1099Necs,
    form1099Miscs: extracted.form1099Miscs,
    form1099Gs: extracted.form1099Gs,
    form1099Ks: extracted.form1099Ks,
    formW2Gs: extracted.formW2Gs,
    form1098Es: extracted.form1098Es,
    form1099SAs: applyHsaDistributions(extracted.form1099SAs, hints?.hsaDistributions),
    studentLoanInterest,
    capitalLots: extracted.capitalLots,
    scheduleA,
    isoBargainElementCents: base.isoBargainElementCents || extracted.isoBargainElementCents,
    unreadPages: extracted.unreadPages,
  });
}

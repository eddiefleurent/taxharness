import type { EngineWarning } from "./core/engine-warning.js";
import type { TaxReturnInput } from "./core/schemas.js";
import { calculateForm6198, type Form6198Result } from "./form-6198.js";
import { calculateForm7203, calculatePartnershipBasis, type Form7203Result, type PartnershipBasisResult } from "./form-7203.js";

interface PassThroughBasisResults {
  form7203s?: Form7203Result[];
  partnershipBases?: PartnershipBasisResult[];
  form6198s?: Form6198Result[];
}

export function evaluatePassThroughBasis(
  input: Pick<TaxReturnInput, "sCorpBases" | "partnershipBases" | "atRiskActivities">,
): PassThroughBasisResults {
  const form7203s = (input.sCorpBases ?? []).map(calculateForm7203);
  const partnershipBases = (input.partnershipBases ?? []).map(calculatePartnershipBasis);
  const form6198s = (input.atRiskActivities ?? []).map(calculateForm6198);
  return {
    ...(form7203s.length && { form7203s }),
    ...(partnershipBases.length && { partnershipBases }),
    ...(form6198s.length && { form6198s }),
  };
}

export function passThroughBasisWarnings(results: PassThroughBasisResults): EngineWarning[] {
  const sCorps = results.form7203s ?? [];
  const partnerships = results.partnershipBases ?? [];
  const atRisk = results.form6198s ?? [];
  const warnings = [...sCorps, ...atRisk].flatMap((r) => r.warnings);
  if (partnerships.some((r) => r.section731GainCents > 0))
    warnings.push({
      code: "PASS_THROUGH_SECTION_751_REVIEW",
      message:
        "A partnership distribution exceeds basis, so the excess is reported as capital gain under IRC section 731(a). Confirm that the partnership holds no unrealized receivables or inventory items (IRC section 751(b)).",
    });
  if ([...sCorps, ...partnerships].some((r) => r.suspendedLossCents > 0))
    warnings.push({
      code: "PASS_THROUGH_BASIS_LOSS_SUSPENDED",
      message:
        "Basis limits suspend part of a K-1 loss. Enter only the allowed K-1 loss elsewhere on this return; the suspended part carries forward.",
    });
  if (atRisk.some((r) => r.line21DeductibleLossCents < Math.max(0, -r.line5ProfitLossCents)))
    warnings.push({
      code: "AT_RISK_LOSS_LIMITED",
      message:
        "At-risk limits (Form 6198) disallow part of an activity loss. Enter only the deductible loss elsewhere on this return; the rest carries forward.",
    });
  return warnings;
}

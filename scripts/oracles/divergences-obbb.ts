import type { ObbbField } from "./obbb-fields.js";
import type { ObbbProfile } from "./obbb-profiles.js";

export interface ObbbDifference {
  profile: ObbbProfile;
  year: number;
  field: ObbbField;
  delta: number;
}

type DivergenceKey = `${number}:${ObbbProfile}:${ObbbField}`;
const aptc2025 = "26 U.S.C. § 36B(f)(2)(A)–(B) (2025); 2025 Form 8962 lines 27–29: PolicyEngine omits capped excess APTC repayment";
const aptc2026 =
  "26 U.S.C. § 36B(f)(2)(A); Pub. L. 119-21 § 71305 (repeal of repayment limits); 2026 Form 8962 line 27: PolicyEngine omits full excess APTC repayment";
const passiveAllowance =
  "26 U.S.C. § 469(a)(1), (b), (i)(1)–(3); Form 8582 Part II: PolicyEngine does not limit the rental loss to the special allowance";
const passiveSuspension =
  "26 U.S.C. § 469(a)(1), (b), (i)(3); Form 8582 Part II: PolicyEngine deducts the rental loss although the allowance has fully phased out";
const passiveNiit =
  "26 U.S.C. §§ 469(a)(1), 469(i)(3), 1411(c)(1)(B); 26 C.F.R. § 1.1411-4(f)(2)(iv): PolicyEngine offsets net investment income with a suspended loss";

const knownDivergences: Partial<Record<DivergenceKey, { delta: number; citation: string }>> = {
  "2025:marketplace_aptc_repayment:fiitax": { delta: -975, citation: aptc2025 },
  "2026:marketplace_aptc_repayment:fiitax": { delta: -5802, citation: aptc2026 },
  "2026:marketplace_aptc_repayment:ptc": {
    delta: -2.16,
    citation:
      "26 U.S.C. § 36B(b)(3)(A), (d)(3)(B); Rev. Proc. 2025-25 § 3.01; 2026 Form 8962 lines 5, 7–8a: PolicyEngine uses the unrounded interpolated rate instead of the four-decimal applicable figure",
  },
  "2025:rental_loss_allowance_full:fiitax": { delta: -437.5, citation: passiveAllowance },
  "2025:rental_loss_allowance_full:scheduleE": { delta: -3000, citation: passiveAllowance },
  "2025:rental_loss_allowance_phaseout:fiitax": { delta: -2090, citation: passiveAllowance },
  "2025:rental_loss_allowance_phaseout:scheduleE": { delta: -9500, citation: passiveAllowance },
  "2025:rental_loss_suspended_with_niit:fiitax": { delta: -6406, citation: passiveSuspension },
  "2025:rental_loss_suspended_with_niit:scheduleE": { delta: -22000, citation: passiveSuspension },
  "2025:rental_loss_suspended_with_niit:niit": { delta: -570, citation: passiveNiit },
  "2026:rental_loss_allowance_full:fiitax": { delta: -360, citation: passiveAllowance },
  "2026:rental_loss_allowance_full:scheduleE": { delta: -3000, citation: passiveAllowance },
  "2026:rental_loss_allowance_phaseout:fiitax": { delta: -2090, citation: passiveAllowance },
  "2026:rental_loss_allowance_phaseout:scheduleE": { delta: -9500, citation: passiveAllowance },
  "2026:rental_loss_suspended_with_niit:fiitax": { delta: -6020, citation: passiveSuspension },
  "2026:rental_loss_suspended_with_niit:scheduleE": { delta: -22000, citation: passiveSuspension },
  "2026:rental_loss_suspended_with_niit:niit": { delta: -570, citation: passiveNiit },
};

export function obbbDivergenceReason({ profile, year, field, delta }: ObbbDifference): string | undefined {
  const known = knownDivergences[`${year}:${profile}:${field}`];
  if (known?.delta === delta) return known.citation;
  return undefined;
}

import { sumSafeCents } from "./core/money.js";
import type { FederalYearConstants } from "./core/params.js";
import type { W2 } from "./core/schemas.js";

export * from "./foreign-tax-credit.js";
export * from "./form-1116-baskets.js";

interface SocialSecurityParams {
  federal: Pick<FederalYearConstants, "maxSocialSecurityTaxCents">;
}

type SocialSecurityOwner = W2["owner"];

const SOCIAL_SECURITY_OWNERS: readonly SocialSecurityOwner[] = ["primary", "spouse"];

interface OwnerSocialSecurityWithholding {
  owner: SocialSecurityOwner;
  employerCount: number;
  withheldCents: number;
  excessCents: number;
  refundableCents: number;
  employerMustRefundCents: number;
  employerOvercollectionCents: number;
  suppressedCents: number;
  hasUnconfirmedOwnership: boolean;
}

export function socialSecurityWithholdingByOwner(w2s: readonly W2[], params: SocialSecurityParams): OwnerSocialSecurityWithholding[] {
  const maxTaxCents = params.federal.maxSocialSecurityTaxCents;
  return SOCIAL_SECURITY_OWNERS.map((owner) => {
    const ownerW2s = w2s.filter((w) => w.owner === owner);
    const byEmployer = new Map<string, number>();
    for (const w2 of ownerW2s) {
      const employer = w2.employer.trim().toLowerCase().replace(/\s+/g, " ");
      byEmployer.set(employer, sumSafeCents([byEmployer.get(employer) ?? 0, w2.socialSecurityTaxWithheldCents]));
    }
    const employerWithholding = [...byEmployer.values()];
    const withheldCents = sumSafeCents(employerWithholding);
    const excessCents = Math.max(0, withheldCents - maxTaxCents);
    const creditableWithholdingCents = sumSafeCents(employerWithholding.map((amount) => Math.min(amount, maxTaxCents)));
    const hasUnconfirmedOwnership = ownerW2s.some((w) => w.ownerUncertain);
    const wouldBeRefundableCents = Math.max(0, creditableWithholdingCents - maxTaxCents);
    const employerOvercollectionCents = sumSafeCents([withheldCents, -creditableWithholdingCents]);
    return {
      owner,
      employerCount: byEmployer.size,
      withheldCents,
      excessCents,
      refundableCents: hasUnconfirmedOwnership ? 0 : wouldBeRefundableCents,
      employerMustRefundCents: byEmployer.size === 1 ? employerOvercollectionCents : 0,
      employerOvercollectionCents,
      suppressedCents: hasUnconfirmedOwnership ? wouldBeRefundableCents : 0,
      hasUnconfirmedOwnership,
    };
  });
}

export function excessSocialSecurityCredit(
  w2s: readonly W2[],
  params: SocialSecurityParams,
): { creditCents: number; owners: OwnerSocialSecurityWithholding[] } {
  const owners = socialSecurityWithholdingByOwner(w2s, params);
  return { creditCents: sumSafeCents(owners.map((o) => o.refundableCents)), owners };
}

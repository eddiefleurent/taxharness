import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge, type taxParamsFor } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { dependentCount } from "../brackets.js";
import type { CaliforniaYear } from "./ca-parameters.js";

interface CaExemptionBreakdown {
  personalCount: number;
  blindCount: number;
  seniorCount: number;
  dependents: number;
  lines: Array<{ line: string; label: string; amountCents: number }>;
}

export function caExemptionBreakdown(
  input: TaxReturnInput,
  fedParams: ReturnType<typeof taxParamsFor>,
  year: CaliforniaYear,
): CaExemptionBreakdown {
  const primaryOk = !input.primaryClaimable;
  const spouseOk = fedParams.isQualifyingSurvivingSpouse ? primaryOk : fedParams.includesSpouseWages && !input.spouseClaimable;
  const spouseFull = spouseOk && !fedParams.isQualifyingSurvivingSpouse;
  const personalCount = Number(primaryOk) + Number(spouseOk);
  const blindCount = (primaryOk && input.primaryBlind ? 1 : 0) + (spouseFull && input.spouseBlind ? 1 : 0);
  const seniorCount = (primaryOk && isPrimaryAtLeastAge(input, 65) ? 1 : 0) + (spouseFull && isSpouseAtLeastAge(input, 65) ? 1 : 0);
  const dependents = dependentCount(input);
  const each = d(year.personalCredit);
  const amounts = [personalCount * each, blindCount * each, seniorCount * each, dependents * d(year.dependentCredit)];
  return {
    personalCount,
    blindCount,
    seniorCount,
    dependents,
    lines: [
      { line: "7", label: "Personal exemption", amountCents: amounts[0] ?? 0 },
      { line: "8", label: "Blind exemption", amountCents: amounts[1] ?? 0 },
      { line: "9", label: "Senior exemption", amountCents: amounts[2] ?? 0 },
      { line: "10", label: "Dependent exemptions", amountCents: amounts[3] ?? 0 },
      { line: "11", label: "Exemption amount", amountCents: sumSafeCents(amounts) },
    ],
  };
}

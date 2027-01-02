import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  preObbbaDependentCareAdditionCents,
  preObbbaDependentCareExclusionLimitCents,
  preObbbaForm2441EligibleExpensesCents,
} from "../../src/tax/states/pre-obbba-dependent-care.ts";

export function evalStatePreObbbaDependentCareRow(vector) {
  const dependents =
    vector.dependents === null
      ? undefined
      : vector.dependents.map((dep, index) => ({
          id: `dep-${index}`,
          name: `Dep ${index}`,
          isDisabled: dep.isDisabled,
          ...(dep.age !== null ? { age: dep.age } : {}),
          ...(dep.eicDisabled || dep.birthYear !== null
            ? {
                eicDetails: {
                  ...(dep.eicDisabled ? { disabled: true } : {}),
                  ...(dep.birthYear !== null ? { birthYear: dep.birthYear } : {}),
                },
              }
            : {}),
        }));
  const input = TaxReturnInputSchema.parse({
    taxYear: vector.year,
    filingStatus: vector.status,
    roundingMode: vector.mode,
    dependentCareMfsException: vector.mfsException ?? false,
    qualifyingSurvivingSpouse: vector.qss ?? false,
    spouseIncapableOfSelfCare: vector.spouseIncapable ?? false,
    dependentCareExpensesCents: vector.depExpenses,
    ...(vector.explicitQp !== null ? { dependentCareQualifyingPersons: vector.explicitQp } : {}),
    ...(dependents !== undefined ? { federalDependentCredits: { dependents } } : {}),
  });
  const federal = {
    ...(vector.fedExcluded !== null ? { form2441ExcludedEmployerBenefitsCents: vector.fedExcluded } : {}),
    ...(vector.fedEligible !== null ? { form2441EligibleExpensesCents: vector.fedEligible } : {}),
    ...(vector.earnedLimit !== null ? { form2441EarnedIncomeLimitCents: vector.earnedLimit } : {}),
  };
  const math = makeLineMath(vector.mode);
  const limit = preObbbaDependentCareExclusionLimitCents(input);
  return {
    limitCents: Number.isFinite(limit) ? limit : null,
    additionCents: preObbbaDependentCareAdditionCents(input, federal, math),
    eligibleExpensesCents: preObbbaForm2441EligibleExpensesCents(input, federal, math),
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStatePreObbbaDependentCareRow(vector))));
}

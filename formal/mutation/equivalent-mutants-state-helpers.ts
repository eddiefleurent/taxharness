import { type EquivalenceEntry, mathEntry } from "./equivalent-mutants-ast.ts";

const R = "src/tax/states/reciprocity.ts";
const N = "src/tax/states/northeast-helpers.ts";
const WAGE_GUARD = `${R}|matchesRoundedWageRatio|if (wagesCents <= 0 || worldwideIncomeCents <= 0 || rawRatio.num <= 0n || rawRatio.num >= rawRatio.den) return false;`;
const WAGE_SCALE = `${R}|matchesRoundedWageRatio|const scale = rawRatio.den < 1_000n ? 1_000n : rawRatio.den;`;

export const EQUIVALENT_MUTANTS_STATE_HELPERS: Readonly<Record<string, EquivalenceEntry>> = {
  [`${WAGE_GUARD}|<=-><#1`]: mathEntry("mixed reciprocity calls this only after it has strictly positive line-rounded work wages, which also requires positive raw wages"),
  [`${WAGE_GUARD}|||->&&#1`]: mathEntry("the wage and worldwide-income terms are both false: the outer caller rejects nonpositive work wages and the source helper handles nonpositive worldwide income first"),
  [`${WAGE_GUARD}|<=-><#2`]: mathEntry("resolveMixedSourceCents handles worldwide income at or below zero before testing the wage ratio"),
  [`${WAGE_GUARD}|0->1#2`]: mathEntry("worldwide income of one cent can prorate to at most one cent, no more than the strictly positive line-rounded work wages; this check is never reached for that income"),
  [`${WAGE_GUARD}|||->&&#2`]: mathEntry("the worldwide-income and ratio-numerator terms are both false: resolveMixedSourceCents reaches the comparison only with positive worldwide income and a positive explicit rate"),
  [`${WAGE_GUARD}|<=-><#3`]: mathEntry("the caller has already returned for a nonpositive rate, and rateToRational preserves the sign with a positive denominator"),
  [`${R}|matchesRoundedWageRatio|if (rawRatio.den > 1_000_000n) return false;|1_000_000n->1000001n#1`]:
    mathEntry("rateToRational produces a power-of-ten denominator; 1,000,001 is not a power of ten"),
  [`${WAGE_SCALE}|<-><=#1`]: mathEntry("at a denominator of 1,000 both branches use 1,000"),
  [`${WAGE_SCALE}|1_000n->999n#1`]: mathEntry("no power-of-ten denominator is at least 999 and less than 1,000"),
  [`${WAGE_SCALE}|1_000n->1001n#1`]: mathEntry("the only newly selected denominator is 1,000, at which both scale expressions return 1,000"),
  [`${R}|resolveMixedSourceCents|if (sourceCents <= workWages) return sourceCents;|<=-><#1`]:
    mathEntry("when line-rounded source and work wages are equal, either snap returns that identical work-wage amount, and the final return is also identical"),
  [`${R}|resolveMixedSourceCents|if (math.wholeDollar && sumSafeCents([sourceCents, -workWages]) <= 100) {|100->101#1`]:
    mathEntry("both amounts are whole dollars in this mode, so their difference is a multiple of 100 and cannot be 101"),
  [`${R}|resolveWageReciprocity|if (workWages <= 0) return none;|<=-><#1`]:
    mathEntry("at zero work wages the ensuing exclusion is at most zero and the function still returns none"),
  [`${R}|resolveWageReciprocity|if (sourceCents === undefined || sourceCents <= 0) return none;|<=-><#1`]:
    mathEntry("at zero source income the exclusion is zero and the function still returns none"),
  [`${R}|resolveWageReciprocity|if (exclusionCents <= 0) return none;|<=-><#1`]:
    mathEntry("the exclusion is the minimum of strictly positive source cents and work wages, hence never equals zero here"),
  [`${N}|ceilDiv|if (numerator <= 0) return 0;|<=-><#1`]:
    mathEntry("the only caller rejects an amount at or below the start before passing their difference to ceilDiv"),
  [`${N}|ceilDiv|if (numerator <= 0) return 0;|0->1#2`]:
    mathEntry("the only caller passes a strictly positive numerator, so the return value on the guarded branch is not observable"),
  [`${N}|percentCreditCents|if (taxCents <= 0) return 0;|<=-><#1`]:
    mathEntry("zero tax yields zero under either the no-band exit or any applicable integer rate"),
  [`${N}|percentCreditCents|if (percent <= 0) return 0;|<=-><#1`]:
    mathEntry("when the rate is zero, either rounding mode yields a zero credit on the strictly positive tax base"),
};

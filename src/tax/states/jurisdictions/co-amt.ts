import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { stateMuniAmtOverlapCents } from "../muni-interest.js";
import type { StateFederalContext } from "../types.js";

interface CoAmtInput {
  federalAmtTaxableExcessCents: number;
  coAdditionsCents: number;
  coSubtractionsCents: number;
  regularTaxCents: number;
}

interface CoAmtResult {
  coAmtiCents: number;
  tentativeCoAmtCents: number;
  amtCents: number;
}

export function coMuniAmtOverlap(input: TaxReturnInput, federalPabCents: number, math: LineMath): number {
  return stateMuniAmtOverlapCents(input, "CO", federalPabCents, math);
}

export function calculateCoAmt(input: CoAmtInput, math: LineMath): CoAmtResult {
  const coAmtiCents = Math.max(0, sumSafeCents([input.federalAmtTaxableExcessCents, input.coAdditionsCents, -input.coSubtractionsCents]));
  const tentativeCoAmtCents = math.applyRationalRate(coAmtiCents, 347n, 10_000n);
  const amtCents = Math.max(0, sumSafeCents([tentativeCoAmtCents, -input.regularTaxCents]));
  return { coAmtiCents, tentativeCoAmtCents, amtCents };
}

export function evaluateCoAmt(
  federal: StateFederalContext,
  coAdditionsCents: number,
  coSubtractionsCents: number,
  regularTaxCents: number,
  math: LineMath,
) {
  const amti = federal.form6251?.amtiCents ?? 0;
  const modifiedAmti = sumSafeCents([amti, coAdditionsCents, -coSubtractionsCents]);
  const result = calculateCoAmt(
    {
      federalAmtTaxableExcessCents: sumSafeCents([amti, -(federal.form6251?.exemptionCents ?? 0)]),
      coAdditionsCents,
      coSubtractionsCents,
      regularTaxCents,
    },
    math,
  );

  return {
    ...result,
    apportioned(worksheetSource: number | undefined, regular: number, coAgi: number) {
      const wagesOnly =
        federal.agiCents === federal.wagesCents &&
        amti === federal.agiCents &&
        coAdditionsCents === 0 &&
        coSubtractionsCents === 0 &&
        !federal.form6251?.isoBargainElementCents &&
        !federal.form6251?.privateActivityBondInterestCents &&
        !federal.form6251?.otherAmtPreferencesCents;
      const source = worksheetSource ?? (wagesOnly ? coAgi : undefined);
      if (modifiedAmti <= 0 || result.tentativeCoAmtCents === 0) return { amount: 0 };
      if (source === undefined)
        return {
          amount: 0,
          warnings: [
            {
              code: "CO_AMT_SOURCE_REQUIRED" as const,
              message: "Enter Colorado modified AMTI from DR 0104AMT worksheet line 9. Apportioned AMT is pending.",
            },
          ],
        };
      const tentative = math.applyRationalRate(result.tentativeCoAmtCents, BigInt(Math.max(0, source)), BigInt(modifiedAmti));
      return { amount: Math.max(0, sumSafeCents([tentative, -regular])) };
    },
  };
}

export function coRefundAlreadyOutsideAmtiCents(input: TaxReturnInput, refundCents: number, math: LineMath): number {
  return Math.min(refundCents, Math.max(0, math.line(input.amtPreferences?.taxRefundAdjustmentCents ?? 0)));
}

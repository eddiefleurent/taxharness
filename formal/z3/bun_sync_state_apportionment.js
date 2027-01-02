import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateApportionedStateReturns, roundRatioToFourDecimals, summarizeMultiStateReturns } from "../../src/tax/states/apportionment.ts";
import { computeOutOfStatePtetAddback } from "../../src/tax/states/ptet-out-of-state.ts";

export function evalStateApportionmentRow(v) {
  const math = makeLineMath(v.mode);
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: v.primary,
    roundingMode: v.mode,
    ...v.input,
  });
  const calls = [];
  const postCalls = [];
  const resolve = (code) => {
    const spec = v.modules[code];
    if (!spec) return undefined;
    let pass = 0;
    return {
      code,
      calculate(scoped, federal, rounding) {
        const addback = computeOutOfStatePtetAddback(scoped, code, rounding).outOfStateAddbackCents;
        calls.push([code, scoped.state, federal.agiCents, addback]);
        const current = { ...spec, ...spec.passes?.[pass++] };
        const { statutory, worldwide, sourced, nc, state, base } = current;
        return {
          ...base,
          state: {
            code, name: code, status: "calculated", formName: `${code} FORM`,
            taxableIncomeCents: 10_000, totalTaxCents: 1_000, withholdingCents: 100,
            estimatedPaymentsCents: 200, refundCents: 0, amountOwedCents: 0, warnings: [], lines: [],
            ...state,
          },
          nc: nc ?? null,
          ...((worldwide !== undefined || sourced !== undefined || statutory) && {
            apportionment: {
              worldwideIncomeCents: () => worldwide,
              ...(sourced !== undefined && { sourcedIncomeCents: () => sourced }),
              calculate: () => statutory && {
                formName: `${code} STAT`,
                taxableIncomeCents: 4_000, totalTaxCents: 600, lines: [],
                paymentLines: { withholding: "W", estimated: "E", refund: "R", owed: "O" },
                ...statutory,
              },
            },
          }),
        };
      },
      ...(spec.post && { adjustAfterOtherStateCredit: ({ otherStateTaxCreditCents }) => {
        postCalls.push([code, otherStateTaxCreditCents]);
        return spec.post;
      } }),
      ...(spec.custom && { formatOtherStateCreditPresentation: () => spec.custom }),
      ...(spec.format && { formatFullYearOtherStateCreditLines: () => spec.format }),
    };
  };
  const result = calculateApportionedStateReturns(
    input,
    v.entries,
    { agiCents: v.agi, wagesCents: v.wages ?? 0, ...(v.hsaDeduction !== undefined && { hsaDeductionCents: v.hsaDeduction }) },
    math,
    resolve,
  );
  const project = ({ otherStateTaxCredits, name: _name, ...row }) => ({
    ...row,
    ...(otherStateTaxCredits && { otherStateTaxCredits: otherStateTaxCredits.map(
      ({ otherState, creditCents, entityLevelPtetPaidCents }) => ({ otherState, creditCents, entityLevelPtetPaidCents }),
    ) }),
  });
  const ratio = roundRatioToFourDecimals({ num: BigInt(v.agi), den: 137_500n });
  return { ...result, state: project(result.state), stateReturns: result.stateReturns.map(project), calls, postCalls,
    roundedRatio: [Number(ratio.num), Number(ratio.den)], summarizedReturns: summarizeMultiStateReturns(result.stateReturns) };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateApportionmentRow(vector))));
}

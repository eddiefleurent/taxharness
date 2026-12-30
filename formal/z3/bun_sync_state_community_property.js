import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  communityPropertyMfsStateLines,
  reconcileStateCommunityEstimatedPayments,
  reconcileStateCommunityWithholding,
} from "../../src/tax/states/community-property.ts";

export function evalStateCommunityPropertyRow(vector) {
  const allocation = !vector.hasAllocation
    ? undefined
    : vector.useOwnership
      ? {
          ownershipItems: [
            ...(vector.tpSep > 0 ? [{ ownership: "taxpayer", amountCents: vector.tpSep }] : []),
            ...(vector.spSep > 0 ? [{ ownership: "spouse", amountCents: vector.spSep }] : []),
            { ownership: "community", amountCents: vector.comm },
          ],
        }
      : {
          totalCents: vector.expTot,
          taxpayerCents: vector.expTp,
          spouseCents: vector.expSp,
        };

  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: vector.status ?? "mfs",
    state: vector.home ?? vector.state,
    roundingMode: vector.mode,
    w2s: [
      {
        id: "w-z3",
        employer: "Z3 CP",
        owner: "primary",
        state: vector.state,
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: vector.reported,
      },
    ],
    stateEstimatedPaymentsCents: vector.reported ? { [vector.state]: vector.reported } : undefined,
    ...(allocation
      ? {
          form8958: {
            spouseAllocationConfirmed: vector.federalComplete,
            stateWithholding: { [vector.state]: allocation },
            stateEstimatedPayments: { [vector.state]: allocation },
          },
        }
      : {}),
  });

  const federal = {
    form8958: {
      applies: true,
      isComplete: vector.federalComplete,
      spouseAllocationConfirmed: vector.federalComplete,
      allRowsBalanced: vector.federalComplete,
      coversReportedIncome: vector.federalComplete,
      missingCategories: [],
      totalAmountCents: 0,
      totalTaxpayerAllocatedCents: 0,
      totalSpouseAllocatedCents: 0,
      lines: [],
    },
  };

  const recWh = reconcileStateCommunityWithholding(input, vector.state, federal);
  const recEst = reconcileStateCommunityEstimatedPayments(input, vector.state, federal);
  const lines = communityPropertyMfsStateLines(input, vector.state, federal, vector.useOwnership ? undefined : makeLineMath(vector.mode));
  const fields = (result) => Object.fromEntries(Object.entries(result).map(([key, value]) => [key, Number(value)]));
  return {
    withholding: fields(recWh),
    estimated: fields(recEst),
    line: [Number(lines.length === 1 && lines[0]?.line === "CP"), lines[0]?.amountCents ?? 0],
  };
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(({ vector }) => evalStateCommunityPropertyRow(vector))));
}

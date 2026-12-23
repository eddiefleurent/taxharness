import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  communityPropertyMfsStateLines,
  reconcileStateCommunityEstimatedPayments,
  reconcileStateCommunityWithholding,
} from "../../src/tax/states/community-property.ts";

const { rows } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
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
    filingStatus: "mfs",
    state: vector.state,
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
    stateEstimatedPaymentsCents: { [vector.state]: vector.reported },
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
  const lines = communityPropertyMfsStateLines(input, vector.state, federal, makeLineMath(vector.mode));
  const actual = {
    hasAllocation: recWh.hasAllocation ? 1 : 0,
    totalCents: recWh.totalCents,
    taxpayerCents: recWh.taxpayerCents,
    spouseCents: recWh.spouseCents,
    allocatedSumCents: recWh.allocatedSumCents,
    discrepancyCents: recWh.discrepancyCents,
    balanced: recWh.balanced ? 1 : 0,
    nonNegative: recWh.nonNegative ? 1 : 0,
    coversReported: recWh.coversReported ? 1 : 0,
    isComplete: recWh.isComplete ? 1 : 0,
    cpLineEmitted: lines.length === 1 && lines[0]?.line === "CP" ? 1 : 0,
    cpLineCents: lines[0]?.amountCents ?? 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State CP ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  if (recEst.isComplete !== recWh.isComplete || recEst.taxpayerCents !== recWh.taxpayerCents || recEst.spouseCents !== recWh.spouseCents) {
    throw new Error(`State CP estimated mismatch for ${JSON.stringify(vector)}`);
  }
  checked++;
}

console.log(checked);

import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  oilGasDeferralAmtPreferenceCents,
  reconcilePassiveOilGasAmt,
  resolveFederalIncomeAndDeductions,
} from "../../src/tax/oil-gas-fixed-point.ts";

const cases = JSON.parse(await Bun.stdin.text());

function assertEq(idx, kind, key, got, exp) {
  if (got !== exp) {
    throw new RangeError(`oil-gas fixed-point case #${idx} (${kind}) ${key}: got ${got}, expected ${exp}`);
  }
}

for (let i = 0; i < cases.length; i += 1) {
  const c = cases[i];
  const math = makeLineMath(c.mode);
  const params = taxParamsFor(2025, "single");
  const v = c.values;
  const e = c.expected;

  if (c.kind === "fixedPoint") {
    const [wages, gross, opex, idc, costDep, priorCarry, overrideBase, useOverride] = v;
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: c.mode,
      state: "none",
      w2s: [
        {
          id: "w1",
          employer: "Synthetic",
          owner: "primary",
          box1WagesCents: wages,
          box2FedWithheldCents: 0,
        },
      ],
      oilGasBreaks: {
        ...(useOverride ? { taxableIncomeBeforeDepletionOverrideCents: overrideBase } : {}),
        properties: [
          {
            id: "well-1",
            propertyName: "Well 1",
            isWorkingInterest: false,
            limitedLiability: false,
            isIndependentProducer: true,
            grossIncomeCents: gross,
            operatingExpensesCents: opex,
            intangibleDrillingCostsCents: idc,
            costDepletionCents: costDep,
            priorDepletionCarryforwardCents: priorCarry,
          },
        ],
      },
    });
    const pass = resolveFederalIncomeAndDeductions(input, params, math);
    const og = pass.sources.oilGasBreaks;
    if (!og) throw new RangeError(`case #${i}: missing oilGasBreaks result`);
    const prop = og.properties[0];
    assertEq(i, c.kind, "taxableIncome65PercentCapCents", og.taxableIncome65PercentCapCents, e.taxableIncome65PercentCapCents);
    assertEq(i, c.kind, "allowedPercentageDepletionCents", prop.allowedPercentageDepletionCents, e.allowedPercentageDepletionCents);
    assertEq(i, c.kind, "allowedDepletionCents", prop.allowedDepletionCents, e.allowedDepletionCents);
    assertEq(i, c.kind, "taxableIncomeBeforeFloorCents", pass.taxableIncomeBeforeFloorCents, e.taxableIncomeBeforeFloorCents);
    assertEq(i, c.kind, "depletionCarryforwardOutCents", og.depletionCarryforwardOutCents, e.depletionCarryforwardOutCents);
  } else if (c.kind === "reconcilePassiveAmt") {
    const [pg, po, pi, pd, pBasis, pIndep, ng, no, ni, nd, npBasis, npIndep, otherPassiveIncome] = v;
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: c.mode,
      state: "none",
      w2s: [
        {
          id: "w1",
          employer: "Synthetic",
          owner: "primary",
          box1WagesCents: 50_000_000,
          box2FedWithheldCents: 0,
        },
      ],
      ...(otherPassiveIncome > 0
        ? {
            passiveActivities: [
              {
                name: "Passive Income",
                activityKind: "k1_partnership",
                currentIncomeOrLossCents: otherPassiveIncome,
                priorSuspendedLossCents: 0,
                activeRentalParticipation: false,
              },
            ],
          }
        : {}),
      oilGasBreaks: {
        taxableIncomeBeforeDepletionOverrideCents: 50_000_000,
        properties: [
          {
            id: "passive-well",
            propertyName: "Passive Well",
            isWorkingInterest: true,
            limitedLiability: true,
            isIndependentProducer: pIndep,
            grossIncomeCents: pg,
            operatingExpensesCents: po,
            intangibleDrillingCostsCents: pi,
            costDepletionCents: pd,
            adjustedBasisBeforeDepletionCents: pBasis,
          },
          {
            id: "active-well",
            propertyName: "Active Well",
            isWorkingInterest: true,
            limitedLiability: false,
            isIndependentProducer: npIndep,
            grossIncomeCents: ng,
            operatingExpensesCents: no,
            intangibleDrillingCostsCents: ni,
            costDepletionCents: nd,
            adjustedBasisBeforeDepletionCents: npBasis,
          },
        ],
      },
    });
    const pass = resolveFederalIncomeAndDeductions(input, params, math);
    const warnings = [];
    const reconciled = reconcilePassiveOilGasAmt(pass.sources, pass.adj, warnings);
    if (!reconciled) throw new RangeError(`case #${i}: missing reconciled oilGasBreaks`);
    assertEq(
      i,
      c.kind,
      "nonIndependentIdcAmtPreferenceCents",
      reconciled.nonIndependentIdcAmtPreferenceCents,
      e.nonIndependentIdcAmtPreferenceCents,
    );
    assertEq(
      i,
      c.kind,
      "independentProducerExcessIdcCents",
      reconciled.independentProducerExcessIdcCents,
      e.independentProducerExcessIdcCents,
    );
    assertEq(
      i,
      c.kind,
      "totalExcessDepletionAmtPreferenceCents",
      reconciled.totalExcessDepletionAmtPreferenceCents,
      e.totalExcessDepletionAmtPreferenceCents,
    );
    assertEq(i, c.kind, "passiveAmtAdjustmentCents", reconciled.passiveAmtAdjustmentCents ?? 0, e.passiveAmtAdjustmentCents);
    assertEq(
      i,
      c.kind,
      "passiveDepletionAmtAdjustmentCents",
      reconciled.passiveDepletionAmtAdjustmentCents ?? 0,
      e.passiveDepletionAmtAdjustmentCents,
    );
    assertEq(i, c.kind, "totalAmtPreferenceCents", reconciled.totalAmtPreferenceCents, e.totalAmtPreferenceCents);
    assertEq(
      i,
      c.kind,
      "deferralAmtPreferenceCents",
      oilGasDeferralAmtPreferenceCents(reconciled),
      e.deferralAmtPreferenceCents,
    );
  } else {
    throw new Error(`unknown oil-gas fixed-point case kind: ${c.kind}`);
  }
}

console.log(cases.length);

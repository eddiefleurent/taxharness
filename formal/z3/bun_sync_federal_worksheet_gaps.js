import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { resolveForeignTaxCredit } from "../../src/tax/form-1116-baskets.ts";
import { calculateTentativeForm6251, privateActivityBondInterestCentsFor } from "../../src/tax/form-6251.ts";
import { limitPassiveRentalLoss } from "../../src/tax/form-8582.ts";
import { calculateQbiDeduction } from "../../src/tax/form-8995a.ts";

function actual({ kind, values, year, mode }) {
  const params = taxParamsFor(year, "single");
  const math = makeLineMath(mode);
  const base = { taxYear: year, filingStatus: "single", roundingMode: mode };
  if (kind === "_general") {
    const [foreignGeneralTaxPaidCents, priorForeignGeneralTaxCreditCarryforwardCents, limit, priorExcessLimitationCents] = values;
    const input = TaxReturnInputSchema.parse({
      ...base,
      foreignGeneralTaxPaidCents,
      priorForeignGeneralTaxCreditCarryforwardCents,
      foreignGeneralIncomeCents: 10000000,
      foreignGeneralCarryback: { priorTaxYear: year - 1, eligible: true, priorExcessLimitationCents },
    });
    const result = resolveForeignTaxCredit(
      input,
      {
        foreignTaxPaidCents: 0,
        totalIncomeCents: 10000000,
        deductionCents: 0,
        taxableIncomeBeforeFloorCents: 10000000,
        seniorDeductionCents: 0,
        netCapitalGainCents: 0,
        incomeTaxCents: math.line(limit),
      },
      math,
      params,
    );
    return { ...result.form1116General, ...result.form1116General.generalCarryback, carryforwardOutCents: result.carryforwardOutCents };
  }
  if (kind === "_qbi") {
    const [
      scheduleCNetProfitCents,
      deductibleHalfSeTaxCents,
      seRetirementDeductionCents,
      seHealthInsuranceDeductionCents,
      priorQbiLossCarryforwardCents,
      priorQbiSstbLossCarryforwardCents,
    ] = values.map(math.line);
    const input = TaxReturnInputSchema.parse({
      ...base,
      priorQbiLossCarryforwardCents,
      priorQbiSstbLossCarryforwardCents,
      qbiIsSstb: values[6] === 1,
    });
    return calculateQbiDeduction(
      input,
      params,
      {
        scheduleCNetProfitCents,
        deductibleHalfSeTaxCents,
        seRetirementDeductionCents,
        seHealthInsuranceDeductionCents,
        taxableIncomeBeforeQbiCents: 10000000,
        section199aDividendsCents: 0,
        netCapitalGainCents: 0,
      },
      math,
    );
  }
  if (kind === "_rental") {
    const [income, adj, half, royalties, rent, nonpassiveIncomeCents, section179Cents, loss] = values.map(math.line);
    const input = {
      ...base,
      passiveActivities: [
        {
          name: "Rental",
          activityKind: "rental",
          currentIncomeOrLossCents: -loss,
          priorSuspendedLossCents: 0,
          activeRentalParticipation: true,
        },
      ],
      k1s: [
        {
          nonpassiveIncomeCents,
          nonpassiveLossCents: 0,
          section179Cents,
          passiveIncomeCents: 0,
          passiveLossCents: 0,
          priorSuspendedLossCents: 0,
        },
      ],
    };
    const result = limitPassiveRentalLoss(input, params, income, adj, math, rent, royalties, half);
    return { ...result, ...result.form8582 };
  }
  if (kind === "_preferences") {
    const [direct, interest, dividends, qsbsAmtPreferenceCents, salt, taxes, reduction, senior] = values;
    const privateActivityBondInterestCents = privateActivityBondInterestCentsFor({
      privateActivityBondInterestCents: direct,
      form1099Ints: [{ box9PrivateActivityBondInterestCents: interest }],
      form1099Divs: [{ box13SpecifiedPrivateActivityBondInterestCents: dividends }],
    });
    return calculateTentativeForm6251(
      {
        privateActivityBondInterestCents,
        qsbsAmtPreferenceCents,
        isoBargainElementCents: 0,
        priorYearAmtCreditCents: 0,
        taxableIncomeBeforeFloorCents: 12000000,
        taxableIncomeCents: 12000000,
        netCapitalGainCents: 0,
        deductionUsed: "itemized",
        deductionCents: 3000000,
        saltCappedCents: math.line(salt),
        otherTaxesCents: math.line(taxes),
        section68ReductionCents: math.line(reduction),
        seniorDeductionCents: math.line(senior),
        taxAfterForeignCreditCents: 0,
        appliedForeignTaxCreditCents: 0,
      },
      params,
      mode,
      math,
    );
  }
  throw new Error(kind);
}

const cases = await Bun.stdin.json();
for (const row of cases) {
  const result = actual(row);
  for (const [key, expected] of Object.entries(row.expected)) {
    if (result[key] !== expected) throw new Error(`${JSON.stringify(row)}: ${key} got ${result[key]}`);
  }
}
console.log(cases.length);

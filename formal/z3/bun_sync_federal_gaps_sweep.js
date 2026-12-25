import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { ScheduleAInputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { applyForm8801Credit, calculateTentativeForm6251 } from "../../src/tax/form-6251.ts";
import { limitPassiveRentalLoss } from "../../src/tax/form-8582.ts";
import { calculateQbiDeduction } from "../../src/tax/form-8995a.ts";
import { calculateScheduleA } from "../../src/tax/schedule-a.ts";

function paramsFor(year, status) {
  return status === "qss" ? taxParamsFor(year, "mfj", true) : taxParamsFor(year, status);
}

function actual({ kind, values, year, status, mode }) {
  const params = paramsFor(year, status);
  const math = makeLineMath(mode);
  const filingStatus = status === "qss" ? "mfj" : status;
  const base = { taxYear: year, filingStatus, roundingMode: mode, ...(status === "qss" && { qualifyingSurvivingSpouse: true }) };
  if (kind === "_salt") {
    const [agi, foreignEarnedIncomeExclusionCents, foreignHousingExclusionCents, foreignHousingDeductionCents, possessionIncomeExclusionCents, paid] =
      values;
    const input = ScheduleAInputSchema.parse({
      stateAndLocalTaxesCents: paid,
      foreignEarnedIncomeExclusionCents,
      foreignHousingExclusionCents,
      foreignHousingDeductionCents,
      possessionIncomeExclusionCents,
    });
    return calculateScheduleA(input, agi, params, math);
  }
  if (kind === "_passive") {
    const [income, adj, half, royalties, loss] = [values[0], values[1], values[2], values[3], values[6]].map(math.line);
    const input = {
      ...base,
      scheduleEMfsLivedApartAllYear: true,
      iraDeduction: { excludedEmployerAdoptionBenefitsCents: values[4] },
      form8815: { excludedEmployerAdoptionBenefitsCents: values[5] },
      passiveActivities: [
        { name: "Rental", activityKind: "rental", currentIncomeOrLossCents: -loss, priorSuspendedLossCents: 0, activeRentalParticipation: true },
      ],
    };
    const result = limitPassiveRentalLoss(input, params, income, adj, math, 0, royalties, half);
    return { ...result, ...result.form8582 };
  }
  if (kind === "_qbi_shared") {
    const [deductibleHalfSeTaxCents, seRetirementDeductionCents, seHealthInsuranceDeductionCents] = values.slice(0, 3).map(math.line);
    const retTarget = values[11] ?? 0;
    const seRetirementBusinessId = retTarget === 1 ? "src0" : retTarget === 2 ? "t1" : retTarget === 3 ? "missing" : undefined;
    const input = TaxReturnInputSchema.parse({
      ...base,
      qbiTrades: values.slice(3, 6).map((qbiCents, index) => {
        const kind = values[6 + index];
        return {
          id: `t${index}`,
          ...(retTarget > 0 && { sourceId: `src${index}` }),
          qbiCents,
          ...(kind > 0 && { sharesSeDeductions: true }),
          ...(kind > 1 && { sharesHalfSeTax: false, seOwner: kind === 2 ? "primary" : "spouse" }),
        };
      }),
    });
    const result = calculateQbiDeduction(
      input,
      params,
      {
        scheduleCNetProfitCents: 0,
        deductibleHalfSeTaxCents,
        ...(seRetirementDeductionCents !== 0 && { seRetirementDeductionCents }),
        ...(seRetirementBusinessId !== undefined && { seRetirementBusinessId }),
        seRetirementOwner: values[9] === 0 ? "primary" : "spouse",
        ...(seHealthInsuranceDeductionCents !== 0 && { seHealthInsuranceDeductionCents }),
        seHealthInsuranceOwner: values[10] === 0 ? "primary" : "spouse",
        taxableIncomeBeforeQbiCents: 10000000,
        section199aDividendsCents: 0,
        netCapitalGainCents: 0,
      },
      math,
    );
    const out = {};
    let sharedTotal = 0;
    result.tradeResults.forEach((trade, index) => {
      out[`share${index}`] = trade.sharedSeDeductionCents ?? 0;
      out[`adjusted${index}`] = trade.scaledQbiCents;
      sharedTotal += trade.sharedSeDeductionCents ?? 0;
    });
    return { ...out, sharedTotal };
  }
  if (kind === "_amt") {
    const [ti, isoBargainElementCents, privateActivityBondInterestCents, qsbsAmtPreferenceCents, salt, taxes, reduction, senior, credit, net] =
      values;
    const form = calculateTentativeForm6251(
      {
        isoBargainElementCents,
        privateActivityBondInterestCents,
        qsbsAmtPreferenceCents,
        priorYearAmtCreditCents: credit,
        taxableIncomeBeforeFloorCents: ti,
        taxableIncomeCents: ti,
        netCapitalGainCents: 0,
        deductionUsed: "itemized",
        deductionCents: 3000000,
        saltCappedCents: salt,
        otherTaxesCents: taxes,
        section68ReductionCents: reduction,
        seniorDeductionCents: senior,
        taxAfterForeignCreditCents: 0,
        appliedForeignTaxCreditCents: 0,
      },
      params,
      mode,
      math,
    );
    return applyForm8801Credit(form, net);
  }
  throw new Error(kind);
}

export function runGapSweepCases(cases) {
  for (const row of cases) {
    const result = actual(row);
    for (const [key, expected] of Object.entries(row.expected)) {
      if (result[key] !== expected) throw new Error(`${JSON.stringify(row)}: ${key} got ${result[key]} expected ${expected}`);
    }
  }
  return cases.length;
}

if (import.meta.main) {
  const cases = await Bun.stdin.json();
  console.log(runGapSweepCases(cases));
}

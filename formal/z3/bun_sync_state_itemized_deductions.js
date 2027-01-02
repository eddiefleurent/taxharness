import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { ScheduleAInputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateScheduleA } from "../../src/tax/schedule-a.ts";
import { cappedCharitableDeductionCents, itemizableScheduleA, optionalScheduleA,
  pre2018MortgageInterestDetail, primaryOnlyFederalMortgageInterestCents, resolveStateScheduleAComponents, stateItemizedDeductionCents } from "../../src/tax/states/itemized-deductions.ts";

function charity(vector) {
  const math = makeLineMath(vector.mode);
  const params = taxParamsFor(2026, "single");
  const sch = ScheduleAInputSchema.parse({
    charitableCashCents: vector.cash,
    charitableNonCashCents: vector.nc30,
    ...(vector.nc50 > 0
      ? { museumArtGift: { fairMarketValueCents: vector.nc50, adjustedBasisCents: vector.nc50, relatedUseCertified: false } }
      : {}),
    ...(vector.cons > 0 || (vector.consCarry ?? 0) > 0
      ? {
          conservationEasement: {
            fairMarketValueCents: vector.cons,
            priorYearCarryforwardCents: vector.consCarry ?? 0,
            qualifiedFarmerOrRancher: vector.farmer,
          },
        }
      : {}),
  });
  const floor = math.applyRate(Math.max(0, vector.agi), params.federal.charitableAgiFloorRate ?? 0);
  const state = cappedCharitableDeductionCents(sch, vector.agi, floor, params, math);
  const federal = calculateScheduleA(sch, vector.agi, params, math);
  const federalTotal =
    federal.charitableCashDeductibleCents +
    federal.charitableNonCashDeductibleCents +
    (federal.charitableConservationDeductibleCents ?? 0);
  return [state.charitableDeductibleCents, federalTotal];
}

function itemized(vector) {
  const { values: v, flags, federal, caps } = vector;
  const input = TaxReturnInputSchema.parse({
    taxYear: 2026,
    filingStatus: "single",
    roundingMode: vector.mode,
    ...(flags.hasScheduleA
      ? {
          scheduleA: {
            realEstateTaxesCents: v.realEstate,
            personalPropertyTaxesCents: v.personal,
            stateAndLocalTaxesCents: v.salt,
            charitableCashCents: v.scheduleACash,
          },
        }
      : {}),
  });
  const actual = stateItemizedDeductionCents(input, vector.agi, {
    scheduleA: {
      grossMedicalCents: v.gross,
      ltcAllowedCents: v.ltc,
      mortgageInterestCents: v.mortgage,
      mortgageInterestBeforeMccCents: v.beforeMcc,
      investmentInterestCents: v.interest,
      otherTaxesCents: v.otherTaxes,
      charitableDeductibleCents: v.charity,
      gamblingLossesCents: v.gambling,
      gamblingLossesUncappedBy90PctCents: v.gamblingUncapped,
      otherItemizedCents: v.other,
      casualtyAndTheftLossCents: v.casualty,
      ...(vector.enteredCharitableCash !== undefined ? { enteredCharitableCashCents: vector.enteredCharitableCash } : {}),
    },
    federal: {
      ...(federal.federalAgi !== undefined ? { agiCents: federal.federalAgi } : {}),
      ...(federal.federalInterest !== undefined ? { investmentInterestCents: federal.federalInterest } : {}),
      ...(federal.federalCharity !== undefined ? { charitableDeductionCents: federal.federalCharity } : {}),
    },
    medicalFloorPercent: vector.floorBps / 100,
    includeLtcInMedical: flags.includeLtc,
    includeRealEstateTaxes: flags.includeRealEstate,
    includePersonalPropertyTaxes: flags.includePersonal,
    includeInvestmentInterest: flags.includeInterest,
    includeOtherTaxes: flags.includeOtherTaxes,
    includeStateAndLocalTaxes: flags.includeSalt,
    includeCharitable: flags.includeCharitable,
    charitableMode: flags.noFloorCharity ? "noFloor" : "federal",
    includeGamblingLosses: flags.includeGambling,
    includeOtherItemized: flags.includeOther,
    includeCasualtyAndTheftLosses: flags.includeCasualty,
    mortgageUseBeforeMcc: flags.useBeforeMcc,
    gamblingMode: flags.uncapped90 ? "uncapped90" : "federal",
    mortgageCapCents: caps.mortgage,
    realEstateTaxCapCents: caps.realEstate,
    mortgageAndPropertyCapCents: caps.mortgageAndProperty,
    saltCapCents: caps.salt,
    totalCapCents: caps.total,
  });
  return actual;
}

function loan(v, math) {
  const scheduleA = ScheduleAInputSchema.parse({
    mortgageInterestCents: v.interest,
    mortgageAverageBalanceCents: v.average,
    mortgagePreDec2017Grandfathered: v.legacy,
    mortgagePreDec2017AverageBalanceCents: v.pre,
    mortgagePostDec2017AverageBalanceCents: v.post,
    secondHomeBoatOrRv: v.boat,
  });
  const input = { taxYear: 2025, filingStatus: v.status, roundingMode: v.mode, formW2Gs: [], scheduleA };
  const c = resolveStateScheduleAComponents(input, 0);
  const components = { ...c, mortgageInterestCreditReductionCents: v.mcc };
  return {
    qualified: c.secondHomeBoatOrRvQualified, boatInterest: c.secondHomeBoatOrRvQualifiedInterestCents,
    boatBalance: c.secondHomeBoatOrRvAverageBalanceCents, federal: c.mortgageInterestCents,
    only: primaryOnlyFederalMortgageInterestCents(input, components, math),
    net: pre2018MortgageInterestDetail(input, components, math, true),
    gross: pre2018MortgageInterestDetail(input, components, math, false),
    preTotal: stateItemizedDeductionCents(input, 0, { scheduleA: components, mortgageMode: "pre2018", mortgageUseBeforeMcc: false }),
  };
}

function fallback(v) {
  const input = {
    taxYear: v.year, filingStatus: "mfj", primaryAge: 72, spouseAge: 55, roundingMode: v.mode,
    gamblingWinningsCents: v.winnings, formW2Gs: [{ box1GrossWinningsCents: 1000 }], qualifiedDisasterLossCents: v.disaster,
    scheduleA: {
      longTermCarePremiums: v.premiums, medicalHomeImprovements: v.improvements, medicalExpensesCents: v.medical ?? 0,
      charitableCashCents: v.cash ?? 0, charitableNonCashCents: 0, gamblingLossesCents: v.gambling,
      otherItemizedCents: 0, stateAndLocalTaxesCents: 0, personalPropertyTaxesCents: v.property, otherTaxesCents: v.other,
      investmentInterest: v.investment ? { expensesCents: v.investment } : undefined, mortgageInterestCents: 0,
    },
  };
  const c = resolveStateScheduleAComponents(input, v.agi);
  const keys = ["ltcAllowedCents", "ltcQualifiedEnteredCents", "homeImprovementsAllowedCents", "grossMedicalCents",
    "medicalDeductibleCents", "gamblingLossesCents", "gamblingLossesUncappedBy90PctCents", "investmentInterestCents",
    "otherTaxesCents", "qualifiedDisasterLossCents", "casualtyAndTheftLossCents", "mortgageInterestCreditReductionCents",
    "charitableDeductibleCents"];
  return {
    ...Object.fromEntries(keys.map((key) => [key, c[key]])),
    total: stateItemizedDeductionCents(input, v.agi, {
      includeLtcInMedical: !v.excludeLtc, includeStateAndLocalTaxes: true, includeCasualtyAndTheftLosses: false,
      medicalFloorPercent: v.floor === undefined ? undefined : v.floor / 100,
    }),
  };
}

function availability(v, math) {
  const input = { itemizedDeductionsCents: v.itemized, roundingMode: v.mode };
  const scheduleA = v.source ? {
    grossMedicalCents: 0, mortgageInterestCents: 0, investmentInterestCents: 0, otherTaxesCents: 0,
    charitableDeductibleCents: 0, gamblingLossesCents: 0, otherItemizedCents: 0, [v.source]: 1,
  } : undefined;
  const federal = { scheduleA };
  return {
    available: Boolean(optionalScheduleA(input, federal)),
    itemizable: Boolean(itemizableScheduleA(input, federal)),
    resolved: Boolean(resolveStateScheduleAComponents(input, 0, math, federal)),
    total: stateItemizedDeductionCents(input, 0, { federal, includeCasualtyAndTheftLosses: true }),
    primary: primaryOnlyFederalMortgageInterestCents(input, scheduleA, math),
    detail: pre2018MortgageInterestDetail(input, scheduleA, math, true),
  };
}

export function evalStateItemizedDeductionsRow(vector) {
  const math = makeLineMath(vector.mode);
  switch (vector.kind) {
    case "loan": return loan(vector, math);
    case "fallback": return fallback(vector);
    case "availability": return availability(vector, math);
    case "extra": return cappedCharitableDeductionCents(undefined, vector.agi, 0, taxParamsFor(2025, "single"), math, vector.cash);
    case "charity": return { charity: charity(vector) };
    case "sum": return { total: itemized(vector) };
  }
}

if (import.meta.main) {
  const { rows } = await Bun.stdin.json();
  console.log(JSON.stringify(rows.map(evalStateItemizedDeductionsRow)));
}

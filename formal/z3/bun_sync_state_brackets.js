import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { ScheduleAInputSchema, TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateScheduleA } from "../../src/tax/schedule-a.ts";
import {
  applyMillionths,
  computeBracketTaxCents,
  computeFlatTaxCents,
  computeScheduledTaxCents,
  federalSaltCapCents,
  scaledBrackets,
} from "../../src/tax/states/brackets.ts";
import { cappedCharitableDeductionCents, stateItemizedDeductionCents } from "../../src/tax/states/itemized-deductions.ts";

const { rows, charityRows = [], itemizedRows = [] } = await Bun.stdin.json();
let checked = 0;

for (const { vector, expected } of rows) {
  const brackets = [
    { upToCents: vector.e1, rateMillionths: vector.r1 },
    { upToCents: vector.e2, rateMillionths: vector.r2 },
    { upToCents: Number.POSITIVE_INFINITY, rateMillionths: vector.r3 },
  ];
  const bands = [
    { upToCents: vector.e1, rateMillionths: vector.r1, baseTaxCents: vector.b1 },
    { upToCents: vector.e2, rateMillionths: vector.r2, baseTaxCents: vector.b2 },
    { upToCents: Number.POSITIVE_INFINITY, rateMillionths: vector.r3, baseTaxCents: vector.b3 },
  ];
  const scaled = scaledBrackets(brackets, vector.scaleNum, vector.scaleDen);
  const actual = {
    bracketTaxCents: computeBracketTaxCents(vector.income, brackets, vector.mode),
    scheduledTaxCents: computeScheduledTaxCents(vector.income, bands),
    scaledEdge1: scaled[0]?.upToCents,
    scaledEdge2: scaled[1]?.upToCents,
  };
  if (vector.mode === "cents" || vector.mode === "wholeDollar") {
    actual.flatTaxCents = computeFlatTaxCents(vector.income, vector.r1, vector.mode);
    actual.appliedMillionths = applyMillionths(vector.income, vector.r1, makeLineMath(vector.mode));
  }
  if (scaled[2]?.upToCents !== Number.POSITIVE_INFINITY) {
    throw new Error(`State brackets scaled top edge not Infinity for ${JSON.stringify(vector)}`);
  }
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) {
      throw new Error(`State brackets ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
    }
  }
  checked++;
}

const saltCapParsed = TaxReturnInputSchema.parse({
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "cents",
  federalDependentCredits: { dependents: [], puertoRicoExcludedIncomeCents: 5_000_000 },
  scheduleA: { stateAndLocalTaxesCents: 4_000_000 },
});
const saltCapActual = federalSaltCapCents(saltCapParsed, 50_000_000, makeLineMath("cents"));
if (saltCapActual !== 2_500_000) {
  throw new Error(`federalSaltCapCents territory MAGI mismatch: got ${saltCapActual}, expected 2500000`);
}

function assertCents(label, vector, actual, expected) {
  if (actual !== expected) throw new Error(`${label} ${JSON.stringify(vector)}: got ${actual}, expected ${expected}`);
}

for (const { vector, expected } of charityRows) {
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
  assertCents("State charity cap", vector, state.charitableDeductibleCents, expected);
  const federal = calculateScheduleA(sch, vector.agi, params, math);
  const federalTotal =
    federal.charitableCashDeductibleCents +
    federal.charitableNonCashDeductibleCents +
    (federal.charitableConservationDeductibleCents ?? 0);
  assertCents("Federal Schedule A charity parity", vector, federalTotal, expected);
  checked++;
}

for (const { vector, expected } of itemizedRows) {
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
    },
    federal: {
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
  assertCents("State itemized sum", vector, actual, expected);
  checked++;
}

console.log(checked);

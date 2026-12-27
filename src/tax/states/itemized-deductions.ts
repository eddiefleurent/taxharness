import { calculateSpecializedCharitableGifts } from "../core/charitable-gifts.js";
import { capLtcPremiumsCents, d, makeLineMath, taxParamsFor } from "../core/index.js";
import type { LineMath } from "../core/line-math.js";
import { rateToRational, roundRationalHalfUpToCents, sumSafeCents } from "../core/money.js";
import type { ReturnTaxParams } from "../core/params.js";
import { type ScheduleAInput, ScheduleAInputSchema, type TaxReturnInput } from "../core/schemas.js";
import type { SecondHomeBoatOrRvInput } from "../core/schemas-individual-breaks.js";
import type { StateFederalScheduleAContext } from "../core/state-types.js";
import type { StateFederalContext } from "./types.js";

export interface StateItemizedOptions {
  federal?: StateFederalContext;
  scheduleA?: StateFederalScheduleAContext;
  math?: LineMath;
  medicalFloorPercent?: number;
  includeLtcInMedical?: boolean;
  includeStateAndLocalTaxes?: boolean;
  includeRealEstateTaxes?: boolean;
  includePersonalPropertyTaxes?: boolean;
  includeOtherTaxes?: boolean;
  realEstateTaxCapCents?: number;
  mortgageMode?: "federal" | "pre2018";
  mortgageUseBeforeMcc?: boolean;
  mortgageAndPropertyCapCents?: number;
  mortgageCapCents?: number;
  includeInvestmentInterest?: boolean;
  saltCapCents?: number;
  includeCharitable?: boolean;
  includeGamblingLosses?: boolean;
  gamblingMode?: "federal" | "uncapped90";
  includeOtherItemized?: boolean;
  includeCasualtyAndTheftLosses?: boolean;
  totalCapCents?: number;
}

export interface Pre2018MortgageInterestDetail {
  allowedCents: number;
  uncappedCents: number;
  totalDebtCents: number;
  limitCents: number;
  hasUnverifiedPre1987Debt: boolean;
}

function isQualifiedBoatOrRv(boatOrRv: SecondHomeBoatOrRvInput | undefined): boolean {
  if (!boatOrRv) return false;
  if (!boatOrRv.hasSleepingSpace || !boatOrRv.hasCookingFacilities || !boatOrRv.hasToiletFacilities) return false;
  const rented = boatOrRv.rentedDuringYear || boatOrRv.rentalDays > 0;
  if (!rented) return true;
  return boatOrRv.personalUseDays > 14 && boatOrRv.personalUseDays * 10 > boatOrRv.rentalDays;
}

function federalCappedMortgageCents(
  input: TaxReturnInput,
  sch: ScheduleAInput,
  math: LineMath,
  includeBoatOrRv: boolean,
  mccReductionCents: number,
): number {
  const { line, applyRationalRate } = math;
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const boat = includeBoatOrRv && isQualifiedBoatOrRv(sch.secondHomeBoatOrRv) ? sch.secondHomeBoatOrRv : undefined;
  const boatInterestCents = boat ? line(boat.interestCents) : 0;
  const boatBalanceCents = boat ? line(boat.averageBalanceCents) : 0;
  const rawInterestCents = sumSafeCents([line(sch.mortgageInterestCents), boatInterestCents]);
  const { mortgageDebtLimitCents: post2017Limit, mortgageGrandfatheredDebtLimitCents } = params.federal;
  const boatPre2017Cents = boat?.preDec2017Grandfathered ? boatBalanceCents : 0;
  const boatPost2017Cents = boat && !boat.preDec2017Grandfathered ? boatBalanceCents : 0;
  const primaryIsPre2017 = sch.mortgagePreDec2017AverageBalanceCents !== undefined || Boolean(sch.mortgagePreDec2017Grandfathered);
  const primaryPre2017Cents = primaryIsPre2017
    ? line(sch.mortgagePreDec2017AverageBalanceCents ?? sch.mortgageAverageBalanceCents ?? 0)
    : 0;
  const primaryPost2017Cents = primaryIsPre2017
    ? line(sch.mortgagePostDec2017AverageBalanceCents ?? 0)
    : sumSafeCents([line(sch.mortgageAverageBalanceCents ?? 0), line(sch.mortgagePostDec2017AverageBalanceCents ?? 0)]);
  const isGrandfathered = primaryIsPre2017 || boatPre2017Cents > 0;
  let limitCents = isGrandfathered ? mortgageGrandfatheredDebtLimitCents : post2017Limit;
  let totalDebtCents = sumSafeCents([primaryPre2017Cents, boatPre2017Cents]);
  const post2017Debt = sumSafeCents([primaryPost2017Cents, boatPost2017Cents]);
  if (post2017Debt > 0) {
    const post2017DebtCents = line(post2017Debt);
    if (isGrandfathered) {
      const qualPre = Math.min(totalDebtCents, mortgageGrandfatheredDebtLimitCents);
      const qualPost = Math.min(post2017DebtCents, Math.max(0, post2017Limit - qualPre));
      limitCents = sumSafeCents([qualPre, qualPost]);
    }
    totalDebtCents = sumSafeCents([totalDebtCents, post2017DebtCents]);
  }
  const afterLimitCents =
    totalDebtCents > limitCents && rawInterestCents > 0
      ? Math.min(
          rawInterestCents,
          applyRationalRate(
            rawInterestCents,
            (2n * BigInt(limitCents) * 1000n + BigInt(totalDebtCents)) / (2n * BigInt(totalDebtCents)),
            1000n,
          ),
        )
      : rawInterestCents;
  return sumSafeCents([afterLimitCents, -Math.min(afterLimitCents, Math.max(0, line(mccReductionCents)))]);
}

export function cappedCharitableDeductionCents(
  sch: ScheduleAInput | undefined,
  agiCents: number,
  floorCents: number,
  params: ReturnTaxParams,
  math: LineMath,
  extraCashCents = 0,
): {
  charitableCashCents: number;
  charitableNonCashCents: number;
  charitableVolunteerMileageCents: number;
  charitableDeductibleCents: number;
} {
  const { line, applyRationalRate } = math;
  const positiveAgiCents = Math.max(0, agiCents);
  const specialized = sch ? calculateSpecializedCharitableGifts(sch, params, math) : undefined;
  const charitableCashCents = sumSafeCents([
    sch ? line(sch.charitableCashCents) : 0,
    specialized?.additionalCash60Cents ?? 0,
    Math.max(0, extraCashCents),
  ]);
  const nonCash30Cents = sumSafeCents([sch ? line(sch.charitableNonCashCents) : 0, specialized?.additionalNonCash30Cents ?? 0]);
  const nonCash50Cents = specialized?.additionalNonCash50Cents ?? 0;
  const charitableNonCashCents = sumSafeCents([nonCash30Cents, nonCash50Cents]);
  const conservationPoolCents = specialized?.conservationPoolCents ?? 0;
  const effectiveFloorCents = Math.max(0, floorCents);
  const nonCash30AfterFloorCents = Math.max(0, sumSafeCents([nonCash30Cents, -effectiveFloorCents]));
  const floorAfterNonCash30Cents = Math.max(0, sumSafeCents([effectiveFloorCents, -nonCash30Cents]));
  const conservationAfterFloorCents = Math.max(0, sumSafeCents([conservationPoolCents, -floorAfterNonCash30Cents]));
  const floorAfterConservationCents = Math.max(0, sumSafeCents([floorAfterNonCash30Cents, -conservationPoolCents]));
  const nonCash50AfterFloorCents = Math.max(0, sumSafeCents([nonCash50Cents, -floorAfterConservationCents]));
  const floorBeforeCashCents = Math.max(0, sumSafeCents([floorAfterConservationCents, -nonCash50Cents]));
  const cashAfterFloorCents = Math.max(0, sumSafeCents([charitableCashCents, -floorBeforeCashCents]));
  const cashDeductibleCents = Math.min(cashAfterFloorCents, applyRationalRate(positiveAgiCents, 3n, 5n));
  const remaining50RoomCents = Math.max(0, sumSafeCents([applyRationalRate(positiveAgiCents, 1n, 2n), -cashDeductibleCents]));
  const nonCash50DeductibleCents = Math.min(nonCash50AfterFloorCents, remaining50RoomCents);
  const nonCash30DeductibleCents = Math.min(
    nonCash30AfterFloorCents,
    applyRationalRate(positiveAgiCents, 3n, 10n),
    Math.max(0, sumSafeCents([remaining50RoomCents, -nonCash50DeductibleCents])),
  );
  const nonCashDeductibleCents = sumSafeCents([nonCash50DeductibleCents, nonCash30DeductibleCents]);
  const conservationCeilingCents = specialized?.conservationIs100Pct ? positiveAgiCents : applyRationalRate(positiveAgiCents, 1n, 2n);
  const conservationDeductibleCents = Math.min(
    conservationAfterFloorCents,
    Math.max(0, sumSafeCents([conservationCeilingCents, -cashDeductibleCents, -nonCashDeductibleCents])),
  );
  return {
    charitableCashCents,
    charitableNonCashCents,
    charitableVolunteerMileageCents: specialized?.volunteerMileageCents ?? 0,
    charitableDeductibleCents: sumSafeCents([cashDeductibleCents, nonCashDeductibleCents, conservationDeductibleCents]),
  };
}

function fallbackScheduleAComponents(
  input: TaxReturnInput,
  agiCents: number,
  math: LineMath,
  federal?: StateFederalContext,
): StateFederalScheduleAContext | undefined {
  const sch = input.scheduleA;
  if (!sch) return undefined;
  const { line, applyRationalRate } = math;
  let ltcAllowedCents = 0;
  let ltcQualifiedEnteredCents = 0;
  let usedPrimary = 0;
  let usedSpouse = 0;
  const usedDep = new Map<string, number>();
  for (const item of sch.longTermCarePremiums ?? []) {
    const paid = line(item.premiumsPaidCents);
    if (item.qualifiedContract) ltcQualifiedEnteredCents = sumSafeCents([ltcQualifiedEnteredCents, paid]);
    const age = item.insuredAge ?? (item.owner === "primary" ? input.primaryAge : item.owner === "spouse" ? input.spouseAge : undefined);
    const depKey = item.insuredId !== undefined ? `id:${item.insuredId}` : `age:${age ?? "unknown"}`;
    const prior = item.owner === "primary" ? usedPrimary : item.owner === "spouse" ? usedSpouse : (usedDep.get(depKey) ?? 0);
    const capped = capLtcPremiumsCents(paid, age, input.taxYear, item.qualifiedContract, prior);
    ltcAllowedCents = sumSafeCents([ltcAllowedCents, capped.allowedCents]);
    if (item.owner === "primary") usedPrimary = sumSafeCents([usedPrimary, capped.allowedCents]);
    else if (item.owner === "spouse") usedSpouse = sumSafeCents([usedSpouse, capped.allowedCents]);
    else usedDep.set(depKey, sumSafeCents([prior, capped.allowedCents]));
  }
  const homeImprovementsAllowedCents = sumSafeCents(
    (sch.medicalHomeImprovements ?? []).map((item) =>
      Math.max(0, sumSafeCents([line(item.costCents), -(item.disabilityAccessibility ? 0 : line(item.homeValueIncreaseCents))])),
    ),
  );
  const grossMedicalCents = sumSafeCents([line(sch.medicalExpensesCents), ltcAllowedCents, homeImprovementsAllowedCents]);
  const medicalDeductibleCents = Math.max(0, sumSafeCents([grossMedicalCents, -applyRationalRate(Math.max(0, agiCents), 3n, 40n)]));
  const boatQualified = isQualifiedBoatOrRv(sch.secondHomeBoatOrRv);
  const mortgageInterestCents = federalCappedMortgageCents(input, sch, math, true, 0);
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const charitableFloorCents = math.applyRate(Math.max(0, agiCents), params.federal.charitableAgiFloorRate ?? 0);
  const { charitableCashCents, charitableNonCashCents, charitableVolunteerMileageCents, charitableDeductibleCents } =
    cappedCharitableDeductionCents(sch, agiCents, charitableFloorCents, params, math);
  const winningsCents =
    federal?.gamblingWinningsCents ??
    sumSafeCents([input.gamblingWinningsCents ?? 0, sumSafeCents(input.formW2Gs.map((f) => f.box1GrossWinningsCents))]);
  const gamblingEnteredCents = line(sch.gamblingLossesCents ?? 0);
  const gamblingUncappedCents = Math.min(gamblingEnteredCents, line(winningsCents));
  const gamblingLossesCents =
    input.taxYear >= 2026 ? Math.min(gamblingUncappedCents, applyRationalRate(gamblingEnteredCents, 9n, 10n)) : gamblingUncappedCents;
  return {
    grossMedicalCents,
    ltcAllowedCents,
    ltcQualifiedEnteredCents,
    homeImprovementsAllowedCents,
    medicalDeductibleCents,
    mortgageInterestCents,
    mortgageInterestBeforeMccCents: mortgageInterestCents,
    mortgageInterestCreditReductionCents: 0,
    secondHomeBoatOrRvQualified: boatQualified,
    secondHomeBoatOrRvQualifiedInterestCents: boatQualified ? line(sch.secondHomeBoatOrRv?.interestCents ?? 0) : 0,
    secondHomeBoatOrRvAverageBalanceCents: boatQualified ? line(sch.secondHomeBoatOrRv?.averageBalanceCents ?? 0) : 0,
    investmentInterestCents: line(federal?.investmentInterestCents ?? sch.investmentInterest?.expensesCents ?? 0),
    charitableCashCents,
    charitableNonCashCents,
    charitableVolunteerMileageCents,
    charitableDeductibleCents,
    otherTaxesCents: line(sch.otherTaxesCents ?? 0),
    gamblingLossesCents,
    gamblingLossesUncappedBy90PctCents: gamblingUncappedCents,
    otherItemizedCents: line(sch.otherItemizedCents),
    qualifiedDisasterLossCents: line(input.qualifiedDisasterLossCents ?? 0),
    casualtyAndTheftLossCents: line(input.qualifiedDisasterLossCents ?? 0),
  };
}

export function optionalScheduleA(
  input: TaxReturnInput,
  federal?: { scheduleA?: StateFederalScheduleAContext },
): ScheduleAInput | undefined {
  if (input.scheduleA) return input.scheduleA;
  const { investmentInterestCents = 0, casualtyAndTheftLossCents = 0, casualtyLossBeforeFloorCents = 0 } = federal?.scheduleA ?? {};
  return investmentInterestCents > 0 || casualtyAndTheftLossCents > 0 || casualtyLossBeforeFloorCents > 0
    ? ScheduleAInputSchema.parse({})
    : undefined;
}

export function itemizableScheduleA(
  input: TaxReturnInput,
  federal?: { scheduleA?: StateFederalScheduleAContext },
): ScheduleAInput | undefined {
  const hasUnknownBreakdown = !input.scheduleA && input.itemizedDeductionsCents > 0;
  return hasUnknownBreakdown ? undefined : optionalScheduleA(input, federal);
}

export function resolveStateScheduleAComponents(
  input: TaxReturnInput,
  agiCents: number,
  math?: LineMath,
  federal?: StateFederalContext,
): StateFederalScheduleAContext | undefined {
  if (!optionalScheduleA(input, federal)) return undefined;
  if (federal?.scheduleA) return federal.scheduleA;
  return fallbackScheduleAComponents(input, agiCents, math ?? makeLineMath(input.roundingMode), federal);
}

export function pre2018MortgageInterestDetail(
  input: TaxReturnInput,
  components: StateFederalScheduleAContext,
  math: LineMath,
  deductMcc: boolean,
): Pre2018MortgageInterestDetail {
  const sch = input.scheduleA;
  if (!sch) {
    return { allowedCents: 0, uncappedCents: 0, totalDebtCents: 0, limitCents: 0, hasUnverifiedPre1987Debt: false };
  }
  const { line, applyRationalRate } = math;
  const rawInterestCents = sumSafeCents([line(sch.mortgageInterestCents), components.secondHomeBoatOrRvQualifiedInterestCents]);
  const primaryIsPre2017 = sch.mortgagePreDec2017AverageBalanceCents !== undefined || Boolean(sch.mortgagePreDec2017Grandfathered);
  const primaryPre2017Cents = primaryIsPre2017
    ? line(sch.mortgagePreDec2017AverageBalanceCents ?? sch.mortgageAverageBalanceCents ?? 0)
    : 0;
  const primaryPost2017Cents = primaryIsPre2017
    ? line(sch.mortgagePostDec2017AverageBalanceCents ?? 0)
    : sumSafeCents([line(sch.mortgageAverageBalanceCents ?? 0), line(sch.mortgagePostDec2017AverageBalanceCents ?? 0)]);
  const totalDebtCents = sumSafeCents([primaryPre2017Cents, primaryPost2017Cents, components.secondHomeBoatOrRvAverageBalanceCents]);
  const limitCents = d(input.filingStatus === "mfs" ? 500_000 : 1_000_000);
  const afterDebtLimitCents =
    totalDebtCents > limitCents && rawInterestCents > 0
      ? Math.min(rawInterestCents, applyRationalRate(rawInterestCents, BigInt(limitCents), BigInt(totalDebtCents)))
      : rawInterestCents;
  const mccReductionCents = deductMcc ? Math.min(afterDebtLimitCents, components.mortgageInterestCreditReductionCents) : 0;
  const uncappedMccCents = deductMcc ? Math.min(rawInterestCents, components.mortgageInterestCreditReductionCents) : 0;
  const hasUnverifiedPre1987Debt =
    totalDebtCents > limitCents &&
    rawInterestCents > 0 &&
    (primaryIsPre2017 ||
      line(sch.mortgageAverageBalanceCents ?? 0) > 0 ||
      (components.secondHomeBoatOrRvQualified && Boolean(sch.secondHomeBoatOrRv?.preDec2017Grandfathered)));
  return {
    allowedCents: sumSafeCents([afterDebtLimitCents, -mccReductionCents]),
    uncappedCents: sumSafeCents([rawInterestCents, -uncappedMccCents]),
    totalDebtCents,
    limitCents,
    hasUnverifiedPre1987Debt,
  };
}

export function primaryOnlyFederalMortgageInterestCents(
  input: TaxReturnInput,
  components: StateFederalScheduleAContext,
  math: LineMath,
): number {
  const sch = input.scheduleA;
  if (!sch) return 0;
  if (!components.secondHomeBoatOrRvQualified || components.secondHomeBoatOrRvQualifiedInterestCents <= 0) {
    return components.mortgageInterestCents;
  }
  return federalCappedMortgageCents(input, sch, math, false, components.mortgageInterestCreditReductionCents);
}

export function stateItemizedDeductionCents(input: TaxReturnInput, agiCents: number, opts?: StateItemizedOptions): number {
  const sch = optionalScheduleA(input, { scheduleA: opts?.scheduleA ?? opts?.federal?.scheduleA });
  if (!sch) return 0;
  const resolvedMath = opts?.math ?? makeLineMath(input.roundingMode);
  const components =
    opts?.scheduleA ?? resolveStateScheduleAComponents(input, opts?.federal?.agiCents ?? agiCents, resolvedMath, opts?.federal);
  if (!components) return 0;
  const positiveAgiCents = Math.max(0, agiCents);
  const floorRate = rateToRational(opts?.medicalFloorPercent ?? 7.5);
  const floorBps = roundRationalHalfUpToCents(floorRate.num * 100n, floorRate.den);
  const medicalFloorCents = floorBps > 0 ? resolvedMath.applyRationalRate(positiveAgiCents, BigInt(floorBps), 10_000n) : 0;
  const grossMedicalCents =
    opts?.includeLtcInMedical === false
      ? Math.max(0, sumSafeCents([components.grossMedicalCents, -components.ltcAllowedCents]))
      : components.grossMedicalCents;
  const medicalCents = Math.max(0, sumSafeCents([grossMedicalCents, -medicalFloorCents]));
  const cap = (v: number, lim?: number) => (lim !== undefined ? Math.min(v, lim) : v);
  const rawMortgageCents =
    opts?.mortgageMode === "pre2018"
      ? pre2018MortgageInterestDetail(input, components, resolvedMath, opts?.mortgageUseBeforeMcc !== true).allowedCents
      : opts?.mortgageUseBeforeMcc === true
        ? components.mortgageInterestBeforeMccCents
        : components.mortgageInterestCents;
  const mortgageCents = cap(Math.max(0, rawMortgageCents), opts?.mortgageCapCents);
  const includeRealEstate = opts?.includeRealEstateTaxes !== false;
  const includePersonalProperty = opts?.includePersonalPropertyTaxes ?? includeRealEstate;
  const propertyTaxesCents = cap(
    sumSafeCents([
      includeRealEstate ? Math.max(0, resolvedMath.line(sch.realEstateTaxesCents ?? 0)) : 0,
      includePersonalProperty ? Math.max(0, resolvedMath.line(sch.personalPropertyTaxesCents ?? 0)) : 0,
    ]),
    opts?.realEstateTaxCapCents,
  );
  const mortgageAndPropertyCents = cap(sumSafeCents([mortgageCents, propertyTaxesCents]), opts?.mortgageAndPropertyCapCents);
  const investmentInterestCents =
    opts?.includeInvestmentInterest === false
      ? 0
      : Math.max(0, opts?.federal?.investmentInterestCents ?? components.investmentInterestCents);
  const otherTaxesCents = opts?.includeOtherTaxes === false ? 0 : Math.max(0, components.otherTaxesCents);
  const saltCents = cap(
    opts?.includeStateAndLocalTaxes ? Math.max(0, resolvedMath.line(sch.stateAndLocalTaxesCents)) : 0,
    opts?.saltCapCents,
  );
  const charityCents =
    opts?.includeCharitable === false ? 0 : Math.max(0, opts?.federal?.charitableDeductionCents ?? components.charitableDeductibleCents);
  const gamblingCents =
    opts?.includeGamblingLosses === false
      ? 0
      : opts?.gamblingMode === "uncapped90"
        ? components.gamblingLossesUncappedBy90PctCents
        : components.gamblingLossesCents;
  const otherCents = opts?.includeOtherItemized === false ? 0 : Math.max(0, components.otherItemizedCents);
  const casualtyCents = opts?.includeCasualtyAndTheftLosses === true ? Math.max(0, components.casualtyAndTheftLossCents ?? 0) : 0;
  return cap(
    sumSafeCents([
      medicalCents,
      mortgageAndPropertyCents,
      investmentInterestCents,
      otherTaxesCents,
      saltCents,
      charityCents,
      gamblingCents,
      otherCents,
      casualtyCents,
    ]),
    opts?.totalCapCents,
  );
}

import type { LineMath } from "./core/line-math.js";
import { allocateProportionally, sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import {
  computeScheduleEPropertyNetCents,
  isScheduleERoyaltyProperty,
  type PassiveActivityInput,
  type TaxReturnInput,
} from "./core/schemas.js";
import { eicScheduleEForActivities } from "./form-8582-depreciation.js";
import type { OilGasPropertyResult } from "./oil-gas-breaks.js";
import { isShortTermRentalActivity, isShortTermRentalNonPassive } from "./rental-safe-harbors.js";

export { type ApplyScheduleEDepreciationResult, applyScheduleEDepreciation } from "./form-8582-depreciation.js";

export interface PassiveActivityResult {
  id?: string;
  name?: string;
  sourceKind?: "passive_activity" | "schedule_e_property" | "k1" | "oil_gas_working_interest";
  sourceIndex?: number;
  currentIncomeOrLossCents: number;
  priorSuspendedLossCents: number;
  allowedLossCents: number;
  disallowedCarryforwardOutCents: number;
  netScheduleECents: number;
  treatedAsNonPassive: boolean;
  disposedInFull: boolean;
}

export interface Form8582Result {
  specialAllowanceCents: number;
  passiveLossAllowedCents: number;
  passiveLossDisallowedCents: number;
  magiCents: number;
  activities: PassiveActivityResult[];
}

export interface PassiveLossOutcome {
  scheduleEOrdinaryIncomeCents: number;
  scheduleEBusinessNetCents: number;
  passiveLossAllowedCents: number;
  passiveLossDisallowedCents: number;
  eicScheduleEInvestmentIncomeCents: number;
  form8582?: Form8582Result;
}

export function form8582AddsBackHalfSeTax(taxYear: number): boolean {
  return taxYear <= 2025;
}

export function form8582ExclusionAddBackCents(
  input: Pick<TaxReturnInput, "iraDeduction" | "form8815" | "scheduleA" | "form8582MagiAdjustments">,
  { line }: Pick<LineMath, "line">,
): number {
  const extra = input.form8582MagiAdjustments;
  const adoptionCents = Math.max(
    line(input.iraDeduction?.excludedEmployerAdoptionBenefitsCents ?? 0),
    line(input.form8815?.excludedEmployerAdoptionBenefitsCents ?? 0),
    line(extra?.excludedEmployerAdoptionBenefitsCents ?? 0),
  );
  const savingsBondCents = line(extra?.excludedSavingsBondInterestCents ?? 0);
  return sumSafeCents([adoptionCents, savingsBondCents, line(extra?.otherMagiAddBackCents ?? 0)]);
}

interface Form8582MagiInput {
  taxYear: number;
  incomeBeforeScheduleECents: number;
  portfolioRoyaltiesCents: number;
  magiScheduleECents: number;
  adjustmentsCents: number;
  deductibleHalfSeTaxCents: number;
  input: Pick<TaxReturnInput, "iraDeduction" | "form8815" | "scheduleA" | "form8582MagiAdjustments">;
  math: Pick<LineMath, "line">;
}

export function computeForm8582MagiCents(args: Form8582MagiInput): number {
  const halfSeAddBackCents = form8582AddsBackHalfSeTax(args.taxYear) ? args.deductibleHalfSeTaxCents : 0;
  return Math.max(
    0,
    sumSafeCents([
      args.incomeBeforeScheduleECents,
      args.portfolioRoyaltiesCents,
      args.magiScheduleECents,
      -args.adjustmentsCents,
      halfSeAddBackCents,
      form8582ExclusionAddBackCents(args.input, args.math),
    ]),
  );
}

interface IndexedPassiveActivity {
  activity: PassiveActivityInput;
  sourceKind?: "passive_activity" | "schedule_e_property" | "k1" | "oil_gas_working_interest";
  sourceIndex?: number;
}

const floorZeroCents = (cents: number): number => Math.max(0, cents);

function limitPassiveActivities(
  activities: readonly IndexedPassiveActivity[],
  input: TaxReturnInput,
  params: ReturnTaxParams,
  incomeBeforeScheduleECents: number,
  adjustmentsCents: number,
  math: LineMath,
  additionalRentalCents: number,
  portfolioRoyaltiesCents: number,
  deductibleHalfSeTaxCents: number,
  eicBaseCents: number,
): PassiveLossOutcome {
  const { line, roundRational, applyRationalRate } = math;
  const isRePro = input.realEstateProfessional === true;
  const prepared = activities.map(({ activity, sourceKind, sourceIndex }) => {
    const cur = line(activity.currentIncomeOrLossCents);
    const prior = line(activity.priorSuspendedLossCents);
    const net = sumSafeCents([cur, -prior]);
    const totalLoss = sumSafeCents([Math.max(0, -cur), prior]);
    const materiallyParticipates = activity.materialParticipation === true;
    const shortTermNonPassive = isShortTermRentalNonPassive(activity);
    const reProNonPassive = isRePro && materiallyParticipates && !shortTermNonPassive;
    const selfRentalRecharacterized = !reProNonPassive && !shortTermNonPassive && activity.selfRentalRecharacterization === true && net > 0;
    const treatedAsNonPassive = reProNonPassive || shortTermNonPassive || selfRentalRecharacterized;
    const disposedInFull = activity.disposedInFull || input.disposedAllPassiveActivities;
    const edpaLossRelease = !treatedAsNonPassive && disposedInFull && net < 0;
    const reProPriorUsed = treatedAsNonPassive ? Math.min(prior, Math.max(0, cur)) : 0;
    const reProRemainingPrior = treatedAsNonPassive && !disposedInFull ? sumSafeCents([prior, -reProPriorUsed]) : 0;
    const nonPassiveNet = treatedAsNonPassive ? sumSafeCents([cur, -reProPriorUsed]) : 0;
    const releasedPriorOnDisposition = treatedAsNonPassive && disposedInFull ? sumSafeCents([prior, -reProPriorUsed]) : 0;
    const passiveCur = treatedAsNonPassive || edpaLossRelease ? 0 : cur;
    const passivePrior = treatedAsNonPassive ? reProRemainingPrior : edpaLossRelease ? 0 : prior;
    const passiveNet = sumSafeCents([passiveCur, -passivePrior]);
    const passiveActiveRental =
      !treatedAsNonPassive && !edpaLossRelease && activity.activeRentalParticipation && !isShortTermRentalActivity(activity);
    return {
      activity,
      sourceKind,
      sourceIndex,
      cur,
      prior,
      net,
      totalLoss,
      reProNonPassive,
      shortTermNonPassive,
      selfRentalRecharacterized,
      treatedAsNonPassive,
      disposedInFull,
      edpaLossRelease,
      nonPassiveNet,
      releasedPriorOnDisposition,
      passiveNet,
      passiveActiveRental,
    };
  });
  const reProNetCents = sumSafeCents(prepared.map((p) => (p.reProNonPassive ? p.nonPassiveNet : 0)));
  const otherNonPassiveScheduleECents = sumSafeCents(
    prepared.map((p) => (p.shortTermNonPassive || p.selfRentalRecharacterized ? p.nonPassiveNet : 0)),
  );
  const dispositionLossReleaseCents = sumSafeCents(prepared.map((p) => (p.edpaLossRelease ? p.net : -p.releasedPriorOnDisposition)));
  const activeNetCents = sumSafeCents(prepared.map((p) => (p.passiveActiveRental ? p.passiveNet : 0)));
  const otherNetCents = sumSafeCents(prepared.map((p) => (!p.passiveActiveRental ? p.passiveNet : 0)));
  const line4NetCents = sumSafeCents([activeNetCents, otherNetCents]);
  const magiScheduleECents = sumSafeCents([
    additionalRentalCents,
    Math.max(0, reProNetCents),
    otherNonPassiveScheduleECents,
    dispositionLossReleaseCents,
    Math.max(0, line4NetCents),
  ]);
  const magiCents = computeForm8582MagiCents({
    taxYear: params.taxYear,
    incomeBeforeScheduleECents,
    portfolioRoyaltiesCents,
    magiScheduleECents,
    adjustmentsCents,
    deductibleHalfSeTaxCents,
    input,
    math,
  });
  let specialAllowanceCents = 0;
  let disallowedByIndex = prepared.map(() => 0);
  if (line4NetCents < 0) {
    const netPassiveLossCents = -line4NetCents;
    const activeRentalLossForAllowance = Math.min(Math.max(0, -activeNetCents), netPassiveLossCents);
    const { maximumCents, zeroAtMagiCents, requiresLivingApart } = params.federal.passiveRentalAllowance;
    const maxAllowanceCents =
      !requiresLivingApart || input.scheduleEMfsLivedApartAllYear
        ? Math.min(maximumCents, applyRationalRate(Math.max(0, zeroAtMagiCents - magiCents), 1n, 2n))
        : 0;
    specialAllowanceCents = Math.min(activeRentalLossForAllowance, maxAllowanceCents);
    const totalDisallowedCents = sumSafeCents([netPassiveLossCents, -specialAllowanceCents]);
    const activeLossWeights = prepared.map((p) => (p.passiveActiveRental && p.passiveNet < 0 ? -p.passiveNet : 0));
    const specialAlloc = allocateProportionally(specialAllowanceCents, activeLossWeights, roundRational);
    const remainingLossWeights = prepared.map((p, idx) =>
      p.passiveNet < 0 ? sumSafeCents([-p.passiveNet, -(specialAlloc[idx] ?? 0)]) : 0,
    );
    disallowedByIndex = allocateProportionally(totalDisallowedCents, remainingLossWeights, roundRational);
  }
  const results: PassiveActivityResult[] = prepared.map((p, idx) => {
    const disallowedCarryforwardOutCents = disallowedByIndex[idx] ?? 0;
    const allowedLossCents = sumSafeCents([p.totalLoss, -disallowedCarryforwardOutCents]);
    const netScheduleECents = sumSafeCents([p.cur, -p.prior, disallowedCarryforwardOutCents]);
    return {
      ...(p.activity.id !== undefined && { id: p.activity.id }),
      ...(p.activity.name !== undefined && { name: p.activity.name }),
      ...(p.sourceKind !== undefined && { sourceKind: p.sourceKind }),
      ...(p.sourceIndex !== undefined && { sourceIndex: p.sourceIndex }),
      currentIncomeOrLossCents: p.cur,
      priorSuspendedLossCents: p.prior,
      allowedLossCents,
      disallowedCarryforwardOutCents,
      netScheduleECents,
      treatedAsNonPassive: p.treatedAsNonPassive,
      disposedInFull: p.disposedInFull,
    };
  });
  const passiveLossAllowedCents = sumSafeCents(results.map((r) => r.allowedLossCents));
  const passiveLossDisallowedCents = sumSafeCents(results.map((r) => r.disallowedCarryforwardOutCents));
  const net = results.map((r) => r.netScheduleECents);
  const business = net.filter((_, i) => activities[i]?.activity.section162RentalBusiness !== false);
  const scheduleEBusinessNetCents = sumSafeCents([...business, additionalRentalCents]);
  const scheduleEOrdinaryIncomeCents = sumSafeCents([...net, additionalRentalCents, portfolioRoyaltiesCents]);
  return {
    scheduleEOrdinaryIncomeCents,
    scheduleEBusinessNetCents,
    passiveLossAllowedCents,
    passiveLossDisallowedCents,
    eicScheduleEInvestmentIncomeCents: eicScheduleEForActivities(activities, results, isRePro, eicBaseCents),
    form8582: { specialAllowanceCents, passiveLossAllowedCents, passiveLossDisallowedCents, magiCents, activities: results },
  };
}

export function limitPassiveRentalLoss(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  incomeBeforeScheduleECents: number,
  adjustmentsCents: number,
  math: LineMath,
  additionalRentalCents = 0,
  portfolioRoyaltiesCents = 0,
  deductibleHalfSeTaxCents = 0,
  passiveOilGasWorkingInterests: readonly OilGasPropertyResult[] = [],
): PassiveLossOutcome {
  const { line, applyRationalRate } = math;
  const props = input.scheduleEProperties ?? [];
  const k1s = input.k1s ?? [];
  const hasStructuredScheduleE = props.length > 0 || k1s.length > 0 || passiveOilGasWorkingInterests.length > 0;
  if ((input.passiveActivities && input.passiveActivities.length > 0) || hasStructuredScheduleE) {
    const combined: IndexedPassiveActivity[] = (input.passiveActivities ?? []).map((activity, index) => ({
      activity,
      ...(hasStructuredScheduleE ? { sourceKind: "passive_activity" as const, sourceIndex: index } : {}),
    }));
    let propRoyaltiesCents = 0;
    props.forEach((prop, index) => {
      const netCents = computeScheduleEPropertyNetCents(prop, line);
      if (isScheduleERoyaltyProperty(prop)) {
        propRoyaltiesCents = sumSafeCents([propRoyaltiesCents, netCents]);
        return;
      }
      combined.push({
        sourceKind: "schedule_e_property",
        sourceIndex: index,
        activity: {
          ...(prop.id !== undefined && { id: prop.id }),
          name: prop.address ?? prop.name ?? `Rental property ${index + 1}`,
          activityKind: "rental",
          currentIncomeOrLossCents: netCents,
          priorSuspendedLossCents: prop.priorSuspendedLossCents,
          activeRentalParticipation: prop.activeRentalParticipation,
          ...(prop.materialParticipation !== undefined && { materialParticipation: prop.materialParticipation }),
          ...(prop.selfRentalRecharacterization !== undefined && { selfRentalRecharacterization: prop.selfRentalRecharacterization }),
          ...(prop.section162RentalBusiness !== undefined && { section162RentalBusiness: prop.section162RentalBusiness }),
          ...(prop.niitRealEstateSafeHarbor !== undefined && { niitRealEstateSafeHarbor: prop.niitRealEstateSafeHarbor }),
          ...(prop.averageGuestStayDays !== undefined && { averageGuestStayDays: prop.averageGuestStayDays }),
          disposedInFull: prop.disposedInFull,
        },
      });
    });
    let nonPassiveK1NetCents = 0;
    k1s.forEach((k1, index) => {
      nonPassiveK1NetCents = sumSafeCents([
        nonPassiveK1NetCents,
        line(k1.nonpassiveIncomeCents),
        -line(k1.nonpassiveLossCents),
        -line(k1.section179Cents),
      ]);
      const passiveCurCents = sumSafeCents([line(k1.passiveIncomeCents), -line(k1.passiveLossCents)]);
      if (line(k1.passiveIncomeCents) !== 0 || line(k1.passiveLossCents) !== 0 || line(k1.priorSuspendedLossCents) > 0) {
        combined.push({
          sourceKind: "k1",
          sourceIndex: index,
          activity: {
            ...(k1.id !== undefined && { id: k1.id }),
            name: k1.entityName,
            activityKind: k1.entityType === "S" ? "k1_scorp" : "k1_partnership",
            ...(k1.ein !== undefined && { ein: k1.ein }),
            currentIncomeOrLossCents: passiveCurCents,
            priorSuspendedLossCents: k1.priorSuspendedLossCents,
            activeRentalParticipation: false,
            disposedInFull: k1.disposedInFull,
          },
        });
      }
    });
    passiveOilGasWorkingInterests.forEach((prop, index) => {
      combined.push({
        sourceKind: "oil_gas_working_interest",
        sourceIndex: index,
        activity: {
          ...(prop.id !== undefined && { id: prop.id }),
          name: prop.propertyName || `Oil & Gas Working Interest ${index + 1}`,
          currentIncomeOrLossCents: prop.netOilGasIncomeCents,
          priorSuspendedLossCents: 0,
          activeRentalParticipation: false,
          disposedInFull: false,
        },
      });
    });
    const scalarScheduleECents = (input.passiveActivities?.length ?? 0) === 0 ? line(input.scheduleEOrdinaryIncomeCents) : 0;
    const totalAdditionalNonPassiveCents = sumSafeCents([additionalRentalCents, nonPassiveK1NetCents, scalarScheduleECents]);
    const totalRoyaltiesCents = sumSafeCents([portfolioRoyaltiesCents, propRoyaltiesCents]);
    const eicBaseCents = sumSafeCents([additionalRentalCents, scalarScheduleECents, totalRoyaltiesCents]);
    if (combined.length > 0)
      return limitPassiveActivities(
        combined,
        input,
        params,
        incomeBeforeScheduleECents,
        adjustmentsCents,
        math,
        totalAdditionalNonPassiveCents,
        totalRoyaltiesCents,
        deductibleHalfSeTaxCents,
        eicBaseCents,
      );
    return {
      scheduleEOrdinaryIncomeCents: sumSafeCents([totalAdditionalNonPassiveCents, totalRoyaltiesCents]),
      scheduleEBusinessNetCents: totalAdditionalNonPassiveCents,
      passiveLossAllowedCents: 0,
      passiveLossDisallowedCents: 0,
      eicScheduleEInvestmentIncomeCents: floorZeroCents(eicBaseCents),
    };
  }
  const rentalCents = line(sumSafeCents([input.scheduleEOrdinaryIncomeCents, additionalRentalCents]));
  const priorActiveRawCents = line(input.priorYearSuspendedPassiveLossCents);
  const priorNonActiveRawCents = line(input.priorYearNonActivePassiveLossCents);
  const eligiblePriorCents = input.priorYearActiveRentalParticipation ? priorActiveRawCents : 0;
  const ineligiblePriorCents = sumSafeCents([priorNonActiveRawCents, input.priorYearActiveRentalParticipation ? 0 : priorActiveRawCents]);
  const priorSuspendedCents = sumSafeCents([eligiblePriorCents, ineligiblePriorCents]);
  const passiveIncomeCents = Math.max(0, rentalCents);
  const netPassiveCents = sumSafeCents([rentalCents, -priorSuspendedCents]);
  const scalarOutcome = (scheduleEBusinessNetCents: number, passiveLossAllowedCents: number): PassiveLossOutcome => {
    const scheduleEOrdinaryIncomeCents = sumSafeCents([scheduleEBusinessNetCents, portfolioRoyaltiesCents]);
    return {
      scheduleEOrdinaryIncomeCents,
      scheduleEBusinessNetCents,
      passiveLossAllowedCents,
      passiveLossDisallowedCents: 0,
      eicScheduleEInvestmentIncomeCents: floorZeroCents(scheduleEOrdinaryIncomeCents),
    };
  };
  if (netPassiveCents >= 0) {
    return scalarOutcome(netPassiveCents, priorSuspendedCents);
  }
  const netPassiveLossCents = -netPassiveCents;
  if (input.disposedAllPassiveActivities) {
    return scalarOutcome(netPassiveCents, sumSafeCents([passiveIncomeCents, netPassiveLossCents]));
  }
  const { maximumCents, zeroAtMagiCents, requiresLivingApart } = params.federal.passiveRentalAllowance;
  const magiCents = computeForm8582MagiCents({
    taxYear: params.taxYear,
    incomeBeforeScheduleECents,
    portfolioRoyaltiesCents,
    magiScheduleECents: 0,
    adjustmentsCents,
    deductibleHalfSeTaxCents,
    input,
    math,
  });
  const allowanceCents =
    input.scheduleEActiveRentalParticipation && (!requiresLivingApart || input.scheduleEMfsLivedApartAllYear)
      ? Math.min(maximumCents, applyRationalRate(Math.max(0, zeroAtMagiCents - magiCents), 1n, 2n))
      : 0;
  const eligibleActiveLossCents = Math.max(0, -sumSafeCents([rentalCents, -eligiblePriorCents]));
  const allowedNetLossCents = Math.min(netPassiveLossCents, eligibleActiveLossCents, allowanceCents);
  const scheduleEBusinessNetCents = sumSafeCents([0, -allowedNetLossCents]);
  const scheduleEOrdinaryIncomeCents = sumSafeCents([scheduleEBusinessNetCents, portfolioRoyaltiesCents]);
  return {
    scheduleEOrdinaryIncomeCents,
    scheduleEBusinessNetCents,
    passiveLossAllowedCents: sumSafeCents([passiveIncomeCents, allowedNetLossCents]),
    passiveLossDisallowedCents: sumSafeCents([netPassiveLossCents, -allowedNetLossCents]),
    eicScheduleEInvestmentIncomeCents: floorZeroCents(scheduleEOrdinaryIncomeCents),
  };
}

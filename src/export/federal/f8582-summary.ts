import { sumSafeCents } from "../../tax/core/money.js";
import { miscOwner } from "../../tax/core/params.js";
import {
  computeScheduleEPropertyNetCents,
  isScheduleERoyaltyProperty,
  type PassiveActivityInput,
  type TaxReturnInput,
} from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import {
  applyScheduleEDepreciation,
  computeForm8582MagiCents,
  individualBreakAmounts,
  isShortTermRentalActivity,
  isShortTermRentalNonPassive,
  makeLineMath,
} from "../../tax/index.js";
import type { Form8582ActivityRow } from "./f8582-table.js";
import { minus, positive, returnParams } from "./supporting-kit.js";

interface Form8582Summary {
  activeRows: Form8582ActivityRow[];
  otherRows: Form8582ActivityRow[];
  line1a: number;
  line1b: number;
  line1c: number;
  line1d: number;
  line2a: number;
  line2b: number;
  line2c: number;
  line2d: number;
  line3: number;
  allowsPartTwo: boolean;
  magiCents: number;
  zeroAtMagiCents: number;
  maximumCents: number;
  releasedOutsideFormCents: number;
}

function makeRow(name: string, cur: number, priorLoss: number, reportedOn = "Sch E", order = 0): Form8582ActivityRow {
  const net = minus(cur, priorLoss);
  return {
    name,
    reportedOn,
    order,
    income: positive(cur),
    loss: positive(-cur),
    priorLoss,
    overallGain: positive(net),
    overallLoss: positive(-net),
  };
}

export function summarizeForm8582(input: TaxReturnInput, result: TaxCalculationResult): Form8582Summary {
  const { federal } = result;
  const params = returnParams(input);
  const math = makeLineMath(federal.roundingMode);
  const { line } = math;
  const passiveMiscs = (
    params.includesSpouseWages ? input.form1099Miscs : input.form1099Miscs.filter((f) => miscOwner(f, input) !== "spouse")
  ).filter((f) => !f.subjectToSeTax);
  const miscRentsCents = line(sumSafeCents(passiveMiscs.map((f) => f.box1RentsCents)));
  const miscRoyaltiesCents = line(sumSafeCents(passiveMiscs.map((f) => f.box2RoyaltiesCents)));
  const { maximumCents, zeroAtMagiCents, requiresLivingApart } = params.federal.passiveRentalAllowance;

  const activeRows: Form8582ActivityRow[] = [];
  const otherRows: Form8582ActivityRow[] = [];
  let releasedOutsideFormCents = 0;
  let allowsPartTwo = !requiresLivingApart || input.scheduleEMfsLivedApartAllYear;

  const applied = applyScheduleEDepreciation(input, federal.form4562, miscRentsCents);
  const passiveInput = applied.passiveInput;
  const props = passiveInput.scheduleEProperties ?? [];
  const k1s = params.includesSpouseWages ? (input.k1s ?? []) : (input.k1s ?? []).filter((k1) => k1.owner !== "spouse");
  const oilGasWorking = (federal.oilGasBreaks?.properties ?? []).filter(
    (p) => p.source === "standalone" && p.isWorkingInterest && !p.nonpassiveWorkingInterest,
  );
  const hasStructuredScheduleE = props.length > 0 || k1s.length > 0 || oilGasWorking.length > 0;
  let extraRoyaltiesCents = 0;

  if ((input.passiveActivities && input.passiveActivities.length > 0) || hasStructuredScheduleE) {
    const isRePro = input.realEstateProfessional === true;
    const combined: PassiveActivityInput[] = [...(passiveInput.passiveActivities ?? [])];
    props.forEach((prop, index) => {
      const netCents = computeScheduleEPropertyNetCents(prop, line);
      if (isScheduleERoyaltyProperty(prop)) {
        extraRoyaltiesCents = sumSafeCents([extraRoyaltiesCents, netCents]);
        return;
      }
      combined.push({
        ...(prop.id !== undefined && { id: prop.id }),
        name: prop.address ?? prop.name ?? `Rental property ${index + 1}`,
        activityKind: "rental",
        currentIncomeOrLossCents: netCents,
        priorSuspendedLossCents: prop.priorSuspendedLossCents,
        activeRentalParticipation: prop.activeRentalParticipation,
        ...(prop.materialParticipation !== undefined && { materialParticipation: prop.materialParticipation }),
        ...(prop.selfRentalRecharacterization !== undefined && { selfRentalRecharacterization: prop.selfRentalRecharacterization }),
        ...(prop.averageGuestStayDays !== undefined && { averageGuestStayDays: prop.averageGuestStayDays }),
        disposedInFull: prop.disposedInFull,
      });
    });
    k1s.forEach((k1) => {
      const passiveCurCents = sumSafeCents([line(k1.passiveIncomeCents), -line(k1.passiveLossCents)]);
      if (line(k1.passiveIncomeCents) !== 0 || line(k1.passiveLossCents) !== 0 || line(k1.priorSuspendedLossCents) > 0) {
        combined.push({
          ...(k1.id !== undefined && { id: k1.id }),
          name: k1.entityName,
          activityKind: "k1_partnership",
          currentIncomeOrLossCents: passiveCurCents,
          priorSuspendedLossCents: k1.priorSuspendedLossCents,
          activeRentalParticipation: false,
          disposedInFull: k1.disposedInFull,
        });
      }
    });
    oilGasWorking.forEach((prop, index) => {
      combined.push({
        ...(prop.id !== undefined && { id: prop.id }),
        name: prop.propertyName || `Oil & Gas Working Interest ${index + 1}`,
        currentIncomeOrLossCents: prop.netOilGasIncomeCents,
        priorSuspendedLossCents: 0,
        activeRentalParticipation: false,
        disposedInFull: false,
      });
    });
    for (const [i, act] of combined.entries()) {
      const cur = line(act.currentIncomeOrLossCents);
      const prior = line(act.priorSuspendedLossCents);
      const net = minus(cur, prior);
      const shortTermNonPassive = isShortTermRentalNonPassive(act);
      const treatedAsNonPassive =
        (isRePro && act.materialParticipation === true) || shortTermNonPassive || (act.selfRentalRecharacterization === true && net > 0);
      const disposedInFull = act.disposedInFull || input.disposedAllPassiveActivities;
      const edpaLossRelease = !treatedAsNonPassive && disposedInFull && net < 0;
      const reProPriorUsed = treatedAsNonPassive ? Math.min(prior, positive(cur)) : 0;
      const reProRemainingPrior = treatedAsNonPassive && !disposedInFull ? minus(prior, reProPriorUsed) : 0;
      if (treatedAsNonPassive) {
        releasedOutsideFormCents = sumSafeCents([releasedOutsideFormCents, positive(-cur), disposedInFull ? prior : reProPriorUsed]);
      } else if (edpaLossRelease) {
        releasedOutsideFormCents = sumSafeCents([releasedOutsideFormCents, positive(-cur), prior]);
      }
      const passiveCur = treatedAsNonPassive || edpaLossRelease ? 0 : cur;
      const passivePrior = treatedAsNonPassive ? reProRemainingPrior : edpaLossRelease ? 0 : prior;
      if (passiveCur === 0 && passivePrior === 0) continue;
      const isRental = act.activityKind === "rental" || act.activeRentalParticipation;
      const reportedOn = act.activityKind?.startsWith("k1_") ? "Sch E, line 28" : isRental ? "Sch E, line 22" : undefined;
      const row = makeRow(act.name ?? act.id ?? `Passive activity ${i + 1}`, passiveCur, passivePrior, reportedOn, i);
      (!treatedAsNonPassive && !edpaLossRelease && act.activeRentalParticipation && !isShortTermRentalActivity(act)
        ? activeRows
        : otherRows
      ).push(row);
    }
  } else {
    const rentalCents = line(sumSafeCents([input.scheduleEOrdinaryIncomeCents, applied.additionalRentalCents]));
    const priorActiveRaw = line(input.priorYearSuspendedPassiveLossCents);
    const priorNonActiveRaw = line(input.priorYearNonActivePassiveLossCents);
    const eligiblePrior = input.priorYearActiveRentalParticipation ? priorActiveRaw : 0;
    const ineligiblePrior = sumSafeCents([priorNonActiveRaw, input.priorYearActiveRentalParticipation ? 0 : priorActiveRaw]);
    const netAll = minus(rentalCents, sumSafeCents([eligiblePrior, ineligiblePrior]));
    if (input.disposedAllPassiveActivities && netAll < 0) {
      releasedOutsideFormCents = sumSafeCents([positive(rentalCents), positive(-netAll)]);
    } else {
      if (input.scheduleEActiveRentalParticipation) {
        if (rentalCents !== 0 || eligiblePrior > 0) activeRows.push(makeRow("Active rental real estate", rentalCents, eligiblePrior));
        if (ineligiblePrior > 0) otherRows.push(makeRow("Prior-year non-active passive loss", 0, ineligiblePrior));
      } else {
        allowsPartTwo = false;
        if (eligiblePrior > 0) activeRows.push(makeRow("Prior-year active rental loss", 0, eligiblePrior));
        if (rentalCents !== 0 || ineligiblePrior > 0) otherRows.push(makeRow("Other passive activity", rentalCents, ineligiblePrior));
      }
    }
  }

  const line1a = sumSafeCents(activeRows.map((r) => r.income));
  const line1b = sumSafeCents(activeRows.map((r) => r.loss));
  const line1c = sumSafeCents(activeRows.map((r) => r.priorLoss));
  const line1d = sumSafeCents([line1a, -line1b, -line1c]);
  const line2a = sumSafeCents(otherRows.map((r) => r.income));
  const line2b = sumSafeCents(otherRows.map((r) => r.loss));
  const line2c = sumSafeCents(otherRows.map((r) => r.priorLoss));
  const line2d = sumSafeCents([line2a, -line2b, -line2c]);
  const line3 = sumSafeCents([line1d, line2d]);
  const breaks = individualBreakAmounts(federal.individualBreaks);
  const magiCents =
    federal.form8582?.magiCents ??
    computeForm8582MagiCents({
      taxYear: params.taxYear,
      incomeBeforeScheduleECents: sumSafeCents([
        federal.totalIncomeCents,
        -federal.scheduleEOrdinaryIncomeCents,
        -(federal.socialSecurityTaxableCents ?? 0),
        federal.form8815?.excludableInterestCents ?? 0,
      ]),
      portfolioRoyaltiesCents: sumSafeCents([miscRoyaltiesCents, extraRoyaltiesCents]),
      magiScheduleECents: 0,
      adjustmentsCents: sumSafeCents([federal.adjustmentsCents, -breaks.studentLoanInterestDeductionCents, -breaks.iraDeductionCents]),
      deductibleHalfSeTaxCents: federal.deductibleHalfSeTaxCents,
      input,
      math,
    });

  return {
    activeRows,
    otherRows,
    line1a,
    line1b,
    line1c,
    line1d,
    line2a,
    line2b,
    line2c,
    line2d,
    line3,
    allowsPartTwo,
    magiCents,
    zeroAtMagiCents,
    maximumCents,
    releasedOutsideFormCents,
  };
}

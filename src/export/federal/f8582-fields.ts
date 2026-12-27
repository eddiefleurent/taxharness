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
import { type Form8582ActivityRow, writeForm8582TableRows } from "./f8582-table.js";
import { divergence, minus, positive, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const FORM_8582_FIELDS = {
  line1aActiveIncome: p1("f1_03[0]"),
  line1bActiveLoss: p1("f1_04[0]"),
  line1cActivePriorLoss: p1("f1_05[0]"),
  line1dActiveNet: p1("f1_06[0]"),
  line2aOtherIncome: p1("f1_07[0]"),
  line2bOtherLoss: p1("f1_08[0]"),
  line2cOtherPriorLoss: p1("f1_09[0]"),
  line2dOtherNet: p1("f1_10[0]"),
  line3CombinedNet: p1("f1_11[0]"),
  line4SmallerLoss: p1("f1_12[0]"),
  line5MagiLimit: p1("f1_13[0]"),
  line6Magi: p1("f1_14[0]"),
  line7MagiExcess: p1("f1_15[0]"),
  line8HalfMagiExcess: p1("f1_16[0]"),
  line9SpecialAllowance: p1("f1_17[0]"),
  line10TotalIncome: p1("f1_18[0]"),
  line11TotalLossesAllowed: p1("f1_19[0]"),
  partFourTotalIncome: p1("Table_Part4[0].Row6[0].f1_50[0]"),
  partFourTotalLoss: p1("Table_Part4[0].Row6[0].f1_51[0]"),
  partFourTotalPriorLoss: p1("Table_Part4[0].Row6[0].f1_52[0]"),
  partFourTotalGain: p1("Table_Part4[0].Row6[0].f1_53[0]"),
  partFourTotalOverallLoss: p1("Table_Part4[0].Row6[0].f1_54[0]"),
  partFiveTotalIncome: p2("Table_Part5[0].Total[0].f2_31[0]"),
  partFiveTotalLoss: p2("Table_Part5[0].Total[0].f2_32[0]"),
  partFiveTotalPriorLoss: p2("Table_Part5[0].Total[0].f2_33[0]"),
  partFiveTotalGain: p2("Table_Part5[0].Total[0].f2_34[0]"),
  partFiveTotalOverallLoss: p2("Table_Part5[0].Total[0].f2_35[0]"),
} as const;

const FORM_8582_FIELDS_2026 = {
  ...FORM_8582_FIELDS,
  line1aActiveIncome: p1("f1_3[0]"),
  line1bActiveLoss: p1("f1_4[0]"),
  line1cActivePriorLoss: p1("f1_5[0]"),
  line1dActiveNet: p1("f1_6[0]"),
  line2aOtherIncome: p1("f1_7[0]"),
  line2bOtherLoss: p1("f1_8[0]"),
  line2cOtherPriorLoss: p1("f1_9[0]"),
  partFourTotalIncome: p1("Table_PartIV[0].Row6[0].f1_50[0]"),
  partFourTotalLoss: p1("Table_PartIV[0].Row6[0].f1_51[0]"),
  partFourTotalPriorLoss: p1("Table_PartIV[0].Row6[0].f1_52[0]"),
  partFourTotalGain: p1("Table_PartIV[0].Row6[0].f1_53[0]"),
  partFourTotalOverallLoss: p1("Table_PartIV[0].Row6[0].f1_54[0]"),
  partFiveTotalIncome: p2("Table_PartV[0].Total[0].f2_31[0]"),
  partFiveTotalLoss: p2("Table_PartV[0].Total[0].f2_32[0]"),
  partFiveTotalPriorLoss: p2("Table_PartV[0].Total[0].f2_33[0]"),
  partFiveTotalGain: p2("Table_PartV[0].Total[0].f2_34[0]"),
  partFiveTotalOverallLoss: p2("Table_PartV[0].Total[0].f2_35[0]"),
} as const;

export const form8582FieldsForYear = (taxYear: number) => (taxYear >= 2026 ? FORM_8582_FIELDS_2026 : FORM_8582_FIELDS);
export const FORM_8582_MAX_TABLE_ROWS = 5;

export function form8582PartFourRow(index: number, taxYear = 2025) {
  const row = index + 1;
  const base = 20 + index * 6;
  const table = taxYear >= 2026 ? "Table_PartIV[0]" : "Table_Part4[0]";
  const cell = (offset: number) => p1(`${table}.Row${row}[0].f1_${base + offset}[0]`);
  return { name: cell(0), netIncome: cell(1), netLoss: cell(2), priorLoss: cell(3), gain: cell(4), loss: cell(5) };
}

export function form8582PartFiveRow(index: number, taxYear = 2025) {
  const row = index + 1;
  const base = 1 + index * 6;
  const table = taxYear >= 2026 ? "Table_PartV[0]" : "Table_Part5[0]";
  const fmt = (n: number) => (taxYear >= 2026 ? String(n) : String(n).padStart(2, "0"));
  const cell = (offset: number) => p2(`${table}.Row${row}[0].f2_${fmt(base + offset)}[0]`);
  return { name: cell(0), netIncome: cell(1), netLoss: cell(2), priorLoss: cell(3), gain: cell(4), loss: cell(5) };
}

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

function makeRow(name: string, cur: number, priorLoss: number): Form8582ActivityRow {
  const net = minus(cur, priorLoss);
  return { name, income: positive(cur), loss: positive(-cur), priorLoss, overallGain: positive(net), overallLoss: positive(-net) };
}

function summarizeForm8582(input: TaxReturnInput, result: TaxCalculationResult): Form8582Summary {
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
      const row = makeRow(act.name ?? act.id ?? `Passive activity ${i + 1}`, passiveCur, passivePrior);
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

export function form8582Triggered(input: TaxReturnInput, result: TaxCalculationResult): boolean {
  const { federal } = result;
  if (federal.passiveLossDisallowedCents > 0) return true;
  const s = summarizeForm8582(input, result);
  const totalFormLosses = sumSafeCents([s.line1b, s.line1c, s.line2b, s.line2c]);
  if (totalFormLosses === 0) return false;
  const phaseoutStartCents = minus(s.zeroAtMagiCents, s.maximumCents * 2);
  return s.line1c > 0 || s.line2b > 0 || s.line2c > 0 || (s.line3 < 0 && s.magiCents > phaseoutStartCents);
}

export function mapForm8582Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const math = makeLineMath(federal.roundingMode);
  const F = federal.taxYear >= 2026 ? FORM_8582_FIELDS_2026 : FORM_8582_FIELDS;
  const s = summarizeForm8582(input, result);
  const totalFormLosses = sumSafeCents([s.line1b, s.line1c, s.line2b, s.line2c]);
  if (totalFormLosses === 0 && federal.passiveLossDisallowedCents === 0) return out.done();

  writeForm8582TableRows({
    out,
    rows: s.activeRows,
    maxRows: FORM_8582_MAX_TABLE_ROWS,
    rowFields: (index) => form8582PartFourRow(index, federal.taxYear),
    totals: {
      income: F.partFourTotalIncome,
      loss: F.partFourTotalLoss,
      priorLoss: F.partFourTotalPriorLoss,
      gain: F.partFourTotalGain,
      overallLoss: F.partFourTotalOverallLoss,
    },
    taxYear: federal.taxYear,
    roundingMode: federal.roundingMode,
    partLabel: "Part IV - Activities With Active Participation in Rental Real Estate",
    row5Label: "Form 8582, Part IV, Row 5",
  });
  writeForm8582TableRows({
    out,
    rows: s.otherRows,
    maxRows: FORM_8582_MAX_TABLE_ROWS,
    rowFields: (index) => form8582PartFiveRow(index, federal.taxYear),
    totals: {
      income: F.partFiveTotalIncome,
      loss: F.partFiveTotalLoss,
      priorLoss: F.partFiveTotalPriorLoss,
      gain: F.partFiveTotalGain,
      overallLoss: F.partFiveTotalOverallLoss,
    },
    taxYear: federal.taxYear,
    roundingMode: federal.roundingMode,
    partLabel: "Part V - Other Passive Activities",
    row5Label: "Form 8582, Part V, Row 5",
  });

  if (s.activeRows.length > 0) {
    out.nonZero(F.line1aActiveIncome, s.line1a);
    out.nonZero(F.line1bActiveLoss, s.line1b);
    out.nonZero(F.line1cActivePriorLoss, s.line1c);
    out.amount(F.line1dActiveNet, s.line1d);
  }
  if (s.otherRows.length > 0) {
    out.nonZero(F.line2aOtherIncome, s.line2a);
    out.nonZero(F.line2bOtherLoss, s.line2b);
    out.nonZero(F.line2cOtherPriorLoss, s.line2c);
    out.amount(F.line2dOtherNet, s.line2d);
  }
  out.amount(F.line3CombinedNet, s.line3);

  let line9 = 0;
  let line11 = totalFormLosses;
  if (s.line3 < 0) {
    if (s.line1d < 0 && s.allowsPartTwo) {
      const line4 = Math.min(-s.line1d, -s.line3);
      const line5 = s.zeroAtMagiCents;
      const line6 = s.magiCents;
      out.amount(F.line4SmallerLoss, line4);
      out.amount(F.line5MagiLimit, line5);
      out.amount(F.line6Magi, line6);
      if (line6 >= line5) {
        line9 = 0;
      } else {
        const line7 = minus(line5, line6);
        const line8 = Math.min(s.maximumCents, math.applyRationalRate(line7, 1n, 2n));
        line9 = Math.min(line4, line8);
        out.amount(F.line7MagiExcess, line7);
        out.amount(F.line8HalfMagiExcess, line8);
      }
      out.amount(F.line9SpecialAllowance, line9);
    }
    const line10 = sumSafeCents([s.line1a, s.line2a]);
    line11 = sumSafeCents([line9, line10]);
    out.amount(F.line10TotalIncome, line10);
    out.amount(F.line11TotalLossesAllowed, line11);
  }

  const expectedDisallowed = s.line3 < 0 ? minus(totalFormLosses, line11) : 0;
  const expectedAllowed = sumSafeCents([line11, s.releasedOutsideFormCents]);
  const allowanceMatches = !federal.form8582 || federal.form8582.specialAllowanceCents === line9;
  if (
    expectedDisallowed !== federal.passiveLossDisallowedCents ||
    expectedAllowed !== federal.passiveLossAllowedCents ||
    !allowanceMatches
  ) {
    out.diverge(
      divergence(
        "FORM_8582_RECONCILIATION_MISMATCH",
        "Form 8582",
        "its passive activity loss allowance does not reconcile with Schedule E.",
      ),
    );
  }

  return out.done();
}

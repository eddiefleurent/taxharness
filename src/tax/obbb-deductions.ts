import {
  countTaxpayersAtLeastAge,
  form1040LineLabels,
  isPrimaryAtLeastAge,
  linearPhaseoutCents,
  resolvedObbbOvertimeCents,
  resolveForm2555MagiContext,
  resolveTerritoryExclusionMagiContext,
  steppedPhaseoutCents,
  taperRoundingFor,
} from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { rateToRational, sumSafeCents } from "./core/money.js";
import type { ObbbStepPhaseoutCap, ReturnTaxParams } from "./core/params.js";
import type { TaxReturnInput } from "./core/schemas.js";
import type { EngineWarning } from "./guards.js";

export interface ObbbDeductionsResult {
  magiCents: number;
  form2555ExclusionAddBackCents: number;
  form2555HousingDeductionAddBackCents: number;
  section911AddBackCents: number;
  puertoRicoExclusionAddBackCents: number;
  form4563ExclusionAddBackCents: number;
  totalMagiAddBackCents: number;
  tipsDeductionCents: number;
  overtimeDeductionCents: number;
  seniorDeductionCents: number;
  autoLoanInterestDeductionCents: number;
  nonItemizerCharitableCashCents: number;
  nonItemizerCharitableDeductionCents: number;
  totalDeductionCents: number;
}

export function nonItemizerCharitableDeductionCents(federal: { obbbDeductions?: ObbbDeductionsResult }): number {
  return federal.obbbDeductions?.nonItemizerCharitableDeductionCents ?? 0;
}

export function scheduleOneADeductionsCents(federal: { obbbDeductions?: ObbbDeductionsResult; obbbDeductionsCents: number }): number {
  if (!federal.obbbDeductions) return federal.obbbDeductionsCents;
  return sumSafeCents([
    federal.obbbDeductions.tipsDeductionCents,
    federal.obbbDeductions.overtimeDeductionCents,
    federal.obbbDeductions.autoLoanInterestDeductionCents,
    federal.obbbDeductions.seniorDeductionCents,
  ]);
}

interface Form1040DeductionLine {
  kind: "nonItemizerCharitable" | "scheduleOneA" | "qbi";
  line: string;
  cents: number;
}

export function form1040DeductionLines(federal: {
  taxYear: number;
  obbbDeductions?: ObbbDeductionsResult;
  obbbDeductionsCents: number;
  qbiDeductionCents: number;
}): Form1040DeductionLine[] {
  const labels = form1040LineLabels(federal.taxYear);
  const charitableLine = labels.nonItemizerCharitable;
  const rows: Form1040DeductionLine[] = [
    ...(charitableLine
      ? [{ kind: "nonItemizerCharitable" as const, line: charitableLine, cents: nonItemizerCharitableDeductionCents(federal) }]
      : []),
    {
      kind: "scheduleOneA",
      line: labels.scheduleOneA,
      cents: charitableLine ? scheduleOneADeductionsCents(federal) : federal.obbbDeductionsCents,
    },
    { kind: "qbi", line: labels.qbi, cents: federal.qbiDeductionCents },
  ];
  return rows.sort((a, b) => a.line.localeCompare(b.line));
}

function applyStepPhaseout(claimedCents: number, agiCents: number, cap: ObbbStepPhaseoutCap, roundUp = false): number {
  if (!cap.ok || claimedCents <= 0 || cap.max <= 0) return 0;
  return steppedPhaseoutCents({
    maxCents: Math.min(claimedCents, cap.max),
    floorCents: 0,
    incomeCents: agiCents,
    startCents: cap.at,
    stepCents: cap.step,
    dropPerStepCents: cap.drop,
    stepMode: roundUp ? "ceil" : "floor",
  });
}

export function calculateObbbDeductions(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  agiCents: number,
  deductionUsed: "standard" | "itemized",
  math: LineMath,
  unmergedK1CharitableCashCents = 0,
): { result?: ObbbDeductionsResult; warnings: EngineWarning[] } {
  const { line, applyRationalRate } = math;
  const obbb = input.obbbDeductions;
  const cfg = params.federal.obbbDeductions?.[params.filingStatus];
  const hasSeniorAge = countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages) > 0;
  const fallbackCharitableCashCents = sumSafeCents([input.scheduleA?.charitableCashCents ?? 0, unmergedK1CharitableCashCents]);
  if (!obbb && !(cfg && hasSeniorAge) && !(params.taxYear >= 2026 && fallbackCharitableCashCents > 0)) {
    return { warnings: [] };
  }
  const warnings: EngineWarning[] = [];
  const form2555Magi = resolveForm2555MagiContext(input, math);
  const territoryMagi = resolveTerritoryExclusionMagiContext(input, math);
  const totalMagiAddBackCents = sumSafeCents([form2555Magi.totalSection911AddBackCents, territoryMagi.totalTerritoryAddBackCents]);
  const magiCents = sumSafeCents([agiCents, totalMagiAddBackCents]);
  let tipsDeductionCents = 0;
  let overtimeDeductionCents = 0;
  let seniorDeductionCents = 0;
  let autoLoanInterestDeductionCents = 0;
  let nonItemizerCharitableCashCents = 0;
  let nonItemizerCharitableDeductionCents = 0;

  if (cfg) {
    const tips = line(obbb?.qualifiedTipsCents ?? 0);
    const ot = line(resolvedObbbOvertimeCents(obbb, params.includesSpouseWages));
    if ((!cfg.tips.ok && tips > 0) || (!cfg.overtime.ok && ot > 0) || (!cfg.senior.ok && isPrimaryAtLeastAge(input, 65))) {
      warnings.push({ code: "OBBB_MFS_INELIGIBLE", message: "MFS is ineligible for OBBB tips, overtime, and senior deductions." });
    }
    tipsDeductionCents = applyStepPhaseout(tips, magiCents, cfg.tips);
    overtimeDeductionCents = applyStepPhaseout(ot, magiCents, cfg.overtime);
    if (cfg.senior.ok) {
      const n = Math.min(countTaxpayersAtLeastAge(input, 65, params.includesSpouseWages), cfg.senior.maxN);
      const { num: rateNum, den: rateDen } = rateToRational(cfg.senior.rate);
      seniorDeductionCents =
        n *
        linearPhaseoutCents({
          maxCents: cfg.senior.per,
          floorCents: 0,
          incomeCents: magiCents,
          startCents: cfg.senior.at,
          rateNum,
          rateDen,
          rounding: taperRoundingFor(math),
        });
    }
    autoLoanInterestDeductionCents = applyStepPhaseout(line(obbb?.qualifiedAutoLoanInterestCents ?? 0), magiCents, cfg.auto, true);
    if (deductionUsed === "standard" && cfg.charityCap > 0) {
      nonItemizerCharitableCashCents = line(obbb?.nonItemizerCharitableCashCents || fallbackCharitableCashCents);
      nonItemizerCharitableDeductionCents = Math.min(
        nonItemizerCharitableCashCents,
        cfg.charityCap,
        applyRationalRate(Math.max(0, agiCents), 3n, 5n),
      );
    }
  }

  return {
    result: {
      magiCents,
      form2555ExclusionAddBackCents: form2555Magi.netExclusionCents,
      form2555HousingDeductionAddBackCents: form2555Magi.housingDeductionCents,
      section911AddBackCents: form2555Magi.totalSection911AddBackCents,
      puertoRicoExclusionAddBackCents: territoryMagi.puertoRicoExcludedIncomeCents,
      form4563ExclusionAddBackCents: territoryMagi.form4563ExclusionCents,
      totalMagiAddBackCents,
      tipsDeductionCents,
      overtimeDeductionCents,
      seniorDeductionCents,
      autoLoanInterestDeductionCents,
      nonItemizerCharitableCashCents,
      nonItemizerCharitableDeductionCents,
      totalDeductionCents: sumSafeCents([
        tipsDeductionCents,
        overtimeDeductionCents,
        seniorDeductionCents,
        autoLoanInterestDeductionCents,
        nonItemizerCharitableDeductionCents,
      ]),
    },
    warnings,
  };
}

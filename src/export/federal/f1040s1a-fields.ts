import { isPrimaryAtLeastAge, isSpouseAtLeastAge, resolvedObbbOvertimeCents } from "../../tax/core/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { ObbbStepPhaseoutCap } from "../../tax/index.js";
import { makeLineMath, scheduleOneADeductionsCents } from "../../tax/index.js";
import { lineRound } from "../field-format.js";
import {
  divergence,
  minus,
  positive,
  returnParams,
  type SupportingFieldWriter,
  type SupportingFormFields,
  supportingFieldWriter,
} from "./supporting-kit.js";

const p1 = (n: string) => `form1[0].Page1[0].f1_${n}[0]`;
const p2 = (n: string) => `form1[0].Page2[0].f2_${n}[0]`;

export const SCHEDULE_1A_FIELDS = {
  line1Agi: p1("03"),
  line2aPuertoRicoExclusion: p1("04"),
  line2bForm2555Exclusion: p1("05"),
  line2cForm2555HousingDeduction: p1("06"),
  line2dForm4563Exclusion: p1("07"),
  line2eTotalAdjustments: p1("08"),
  line3Magi: p1("09"),
  tips: {
    claimed: p1("12"),
    total: p1("14"),
    capped: p1("15"),
    magi: p1("16"),
    threshold: p1("17"),
    excess: p1("18"),
    steps: p1("19"),
    reduction: p1("20"),
    deduction: p1("21"),
  },
  overtime: {
    claimed: p1("24"),
    capped: p1("25"),
    magi: p1("26"),
    threshold: p1("27"),
    excess: p1("28"),
    steps: p1("29"),
    reduction: p1("30"),
    deduction: p1("31"),
  },
  autoLoan: {
    claimed: "form1[0].Page2[0].Table_Line22[0].Line22a[0].f2_03[0]",
    total: p2("07"),
    capped: p2("08"),
    magi: p2("09"),
    threshold: p2("10"),
    excess: p2("11"),
    steps: p2("12"),
    reduction: p2("13"),
    deduction: p2("14"),
  },
  senior: {
    magi: p2("15"),
    threshold: p2("16"),
    excess: p2("17"),
    reduction: p2("18"),
    perPerson: p2("19"),
    primary: p2("20"),
    spouse: p2("21"),
    total: p2("22"),
  },
  line38Total: p2("23"),
} as const;

interface Schedule1AStepFields {
  claimed: string;
  total?: string;
  capped: string;
  magi: string;
  threshold: string;
  excess: string;
  steps: string;
  reduction: string;
  deduction: string;
}

interface Schedule1AFieldMap {
  line1Agi: string;
  line2aPuertoRicoExclusion: string;
  line2bForm2555Exclusion: string;
  line2cForm2555HousingDeduction: string;
  line2dForm4563Exclusion: string;
  line2eTotalAdjustments: string;
  line3Magi: string;
  tips: Schedule1AStepFields;
  overtime: Schedule1AStepFields;
  autoLoan: Schedule1AStepFields;
  senior: {
    magi: string;
    threshold: string;
    excess: string;
    reduction: string;
    perPerson: string;
    primary: string;
    spouse: string;
    total: string;
  };
  totalLine: string;
}

interface Schedule1ALineConfig {
  tipsLabel: string;
  overtimeLabel: string;
  autoLoanLabel: string;
  seniorLabel: string;
  totalLabel: string;
  form1040Line: string;
  expectedTotalCents: (federal: TaxCalculationResult["federal"]) => number;
  tipsStep?: { code: string; message: string };
  overtimeStep?: { code: string; message: string };
  autoLoanStep: { code: string; message: string };
}

function stepPart(
  out: SupportingFieldWriter,
  fields: Schedule1AStepFields,
  claimedCents: number,
  magiCents: number,
  cap: ObbbStepPhaseoutCap,
  roundUp: boolean,
): number {
  const cappedCents = Math.min(claimedCents, cap.max);
  const excessCents = positive(minus(magiCents, cap.at));
  const stepBig = BigInt(cap.step);
  const steps = excessCents > 0 ? Number((BigInt(excessCents) + (roundUp ? stepBig - 1n : 0n)) / stepBig) : 0;
  const reductionCents = steps * cap.drop;
  const deductionCents = excessCents > 0 ? positive(minus(cappedCents, reductionCents)) : cappedCents;
  out.amount(fields.claimed, claimedCents);
  if (fields.total) out.amount(fields.total, claimedCents);
  out.amount(fields.capped, cappedCents);
  out.amount(fields.magi, magiCents);
  out.amount(fields.threshold, cap.at);
  out.amount(fields.excess, excessCents);
  if (excessCents > 0) {
    out.note(fields.steps, String(steps));
    out.amount(fields.reduction, reductionCents);
  }
  out.amount(fields.deduction, deductionCents);
  return deductionCents;
}

export function scheduleOneATriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return scheduleOneADeductionsCents(result.federal) > 0;
}

export function mapSchedule1AWithFields(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  F: Schedule1AFieldMap,
  cfgLines: Schedule1ALineConfig,
): SupportingFormFields {
  const { federal } = result;
  const mode = federal.roundingMode;
  const out = supportingFieldWriter(mode);
  const params = returnParams(input);
  const cfg = params.federal.obbbDeductions?.[input.filingStatus];
  const engine = federal.obbbDeductions;
  const obbb = input.obbbDeductions;
  if (!cfg || !engine) {
    out.diverge(divergence("SCHEDULE_1A_UNSUPPORTED_YEAR", "Schedule 1-A", "its deductions are not modeled for this tax year."));
    return out.done();
  }
  const magiCents = engine.magiCents;
  out.amount(F.line1Agi, federal.agiCents);
  out.nonZero(F.line2aPuertoRicoExclusion, engine.puertoRicoExclusionAddBackCents);
  out.nonZero(F.line2bForm2555Exclusion, engine.form2555ExclusionAddBackCents);
  out.nonZero(F.line2cForm2555HousingDeduction, engine.form2555HousingDeductionAddBackCents);
  out.nonZero(F.line2dForm4563Exclusion, engine.form4563ExclusionAddBackCents);
  out.nonZero(F.line2eTotalAdjustments, engine.totalMagiAddBackCents);
  out.amount(F.line3Magi, magiCents);

  const tipsCents = lineRound(obbb?.qualifiedTipsCents ?? 0, mode);
  const overtimeCents = lineRound(resolvedObbbOvertimeCents(obbb, params.includesSpouseWages), mode);
  const autoLoanCents = lineRound(obbb?.qualifiedAutoLoanInterestCents ?? 0, mode);
  const tips = cfg.tips.ok && tipsCents > 0 ? stepPart(out, F.tips, tipsCents, magiCents, cfg.tips, false) : 0;
  if (tips > 0 && cfgLines.tipsStep) out.step(cfgLines.tipsStep);
  const overtime = cfg.overtime.ok && overtimeCents > 0 ? stepPart(out, F.overtime, overtimeCents, magiCents, cfg.overtime, false) : 0;
  if (overtime > 0 && cfgLines.overtimeStep) out.step(cfgLines.overtimeStep);
  const autoLoan = cfg.auto.ok && autoLoanCents > 0 ? stepPart(out, F.autoLoan, autoLoanCents, magiCents, cfg.auto, true) : 0;
  if (autoLoan > 0) out.step(cfgLines.autoLoanStep);

  let senior = 0;
  const primarySenior = isPrimaryAtLeastAge(input, 65);
  const spouseSenior = params.includesSpouseWages && isSpouseAtLeastAge(input, 65);
  if (cfg.senior.ok && (primarySenior || spouseSenior)) {
    const excessCents = positive(minus(magiCents, cfg.senior.at));
    const reductionCents = excessCents > 0 ? makeLineMath(mode).applyRate(excessCents, cfg.senior.rate) : 0;
    const perPersonCents = positive(minus(cfg.senior.per, reductionCents));
    out.amount(F.senior.magi, magiCents);
    out.amount(F.senior.threshold, cfg.senior.at);
    out.amount(F.senior.excess, excessCents);
    out.amount(F.senior.reduction, reductionCents);
    out.amount(F.senior.perPerson, perPersonCents);
    if (primarySenior) out.amount(F.senior.primary, perPersonCents);
    if (spouseSenior) out.amount(F.senior.spouse, perPersonCents);
    senior = sumSafeCents([primarySenior ? perPersonCents : 0, spouseSenior ? perPersonCents : 0]);
    out.amount(F.senior.total, senior);
  }

  const totalCents = sumSafeCents([tips, overtime, autoLoan, senior]);
  out.amount(F.totalLine, totalCents);
  const mismatched = [
    tips !== engine.tipsDeductionCents ? cfgLines.tipsLabel : "",
    overtime !== engine.overtimeDeductionCents ? cfgLines.overtimeLabel : "",
    autoLoan !== engine.autoLoanInterestDeductionCents ? cfgLines.autoLoanLabel : "",
    senior !== engine.seniorDeductionCents ? cfgLines.seniorLabel : "",
    totalCents !== cfgLines.expectedTotalCents(federal) ? cfgLines.totalLabel : "",
  ].filter(Boolean);
  if (mismatched.length > 0) {
    out.diverge(
      divergence(
        "SCHEDULE_1A_PHASEOUT_REVIEW",
        "Schedule 1-A",
        `the IRS line-by-line phase-out on ${mismatched.join(", ")} differs from the deduction included on Form 1040, ${cfgLines.form1040Line}.`,
      ),
    );
  }
  return out.done();
}

export function mapSchedule1AFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  return mapSchedule1AWithFields(
    input,
    result,
    { ...SCHEDULE_1A_FIELDS, totalLine: SCHEDULE_1A_FIELDS.line38Total },
    {
      tipsLabel: "line 13 (tips)",
      overtimeLabel: "line 21 (overtime)",
      autoLoanLabel: "line 30 (car loan interest)",
      seniorLabel: "line 37 (seniors)",
      totalLabel: "line 38 (total)",
      form1040Line: "line 13b",
      expectedTotalCents: (federal) => federal.obbbDeductionsCents,
      autoLoanStep: {
        code: "SCHEDULE_1A_VEHICLE_VIN",
        message:
          "Schedule 1-A, line 22: enter the vehicle identification number for each qualifying vehicle loan, splitting the interest between lines 22a and 22b if there are two vehicles.",
      },
    },
  );
}

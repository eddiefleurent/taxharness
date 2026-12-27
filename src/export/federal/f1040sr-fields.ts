import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { makeLineMath } from "../../tax/index.js";
import { divergence, returnParams, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const p1 = (path: string) => `topmostSubform[0].Page1[0].${path}`;
const p2 = (path: string) => `topmostSubform[0].Page2[0].${path}`;

export const SCHEDULE_R_FIELDS = {
  box1Single65Plus: p1("c1_1[0]"),
  box2SingleDisabled: p1("c1_1[1]"),
  box3MfjBoth65Plus: p1("Married[0].c1_1[0]"),
  box4MfjOneDisabled: p1("Married[0].c1_1[1]"),
  box5MfjBothDisabled: p1("Married[0].c1_1[2]"),
  box6MfjOne65OneDisabled: p1("Married[0].c1_1[3]"),
  box7MfjOne65Only: p1("Married[0].c1_1[4]"),
  box8Mfs65PlusApart: p1("MarriedSeparate[0].c1_1[0]"),
  box9MfsDisabledApart: p1("MarriedSeparate[0].c1_1[1]"),
  part2PhysicianStatement: p1("c1_2[0]"),
  line10InitialAmount: p2("f2_1[0]"),
  line11TaxableDisabilityIncome: p2("f2_2[0]"),
  line12SmallerOf10Or11: p2("f2_3[0]"),
  line13aNontaxableSocialSecurity: p2("f2_4[0]"),
  line13bNontaxablePensions: p2("f2_5[0]"),
  line13cTotalNontaxable: p2("f2_6[0]"),
  line14Agi: p2("f2_7[0]"),
  line15AgiLimit: p2("f2_8[0]"),
  line16AgiExcess: p2("f2_9[0]"),
  line17HalfAgiExcess: p2("f2_10[0]"),
  line18TotalReduction: p2("f2_11[0]"),
  line19CreditBase: p2("f2_12[0]"),
  line20TentativeCredit: p2("f2_13[0]"),
  line21TaxLimit: p2("f2_14[0]"),
  line22Credit: p2("f2_15[0]"),
} as const;

const ELDERLY_AGE = 65;

function partOneBox(input: TaxReturnInput, joint: boolean): { field: string; needsLine11: boolean } | undefined {
  const form = input.scheduleR;
  if (!form) return undefined;
  const p65 = (input.primaryAge ?? 0) >= ELDERLY_AGE;
  const pDis = form.primaryDisabled;
  const F = SCHEDULE_R_FIELDS;
  if (joint) {
    const s65 = (input.spouseAge ?? 0) >= ELDERLY_AGE;
    const sDis = form.spouseDisabled;
    if (p65 && s65) return { field: F.box3MfjBoth65Plus, needsLine11: false };
    if ((p65 && sDis) || (s65 && pDis)) return { field: F.box6MfjOne65OneDisabled, needsLine11: true };
    if (p65 || s65) return { field: F.box7MfjOne65Only, needsLine11: false };
    if (pDis && sDis) return { field: F.box5MfjBothDisabled, needsLine11: true };
    if (pDis || sDis) return { field: F.box4MfjOneDisabled, needsLine11: true };
    return undefined;
  }
  if (input.filingStatus === "mfs") {
    if (!form.livedApartAllYear) return undefined;
    if (p65) return { field: F.box8Mfs65PlusApart, needsLine11: false };
    if (pDis) return { field: F.box9MfsDisabledApart, needsLine11: true };
    return undefined;
  }
  if (p65) return { field: F.box1Single65Plus, needsLine11: false };
  if (pDis) return { field: F.box2SingleDisabled, needsLine11: true };
  return undefined;
}

export function scheduleRTriggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return (result.federal.scheduleRCreditCents ?? 0) > 0;
}

export function mapScheduleRFields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  const sr = federal.scheduleR;
  if (!scheduleRTriggered(input, result) || !sr || !input.scheduleR) return out.done();

  const params = returnParams(input);
  const math = makeLineMath(federal.roundingMode);
  const box = partOneBox(input, params.includesSpouseWages);
  if (!box) return out.done();

  const F = SCHEDULE_R_FIELDS;
  out.check(box.field);

  const line10Cents = sr.statutoryInitialCents ?? sr.initialAmountCents;
  const line12Cents = sr.initialAmountCents;
  const line13aCents = sr.nontaxableSocialSecurityCents ?? 0;
  const line13bCents = math.line(input.scheduleR.nontaxablePensionAndDisabilityCents);
  const line13cCents = sumSafeCents([line13aCents, line13bCents]);
  const line14Cents = federal.agiCents;
  const line15Cents = sr.agiLimitCents ?? params.federal.scheduleR.agiLimitCents;
  const line16Cents = Math.max(0, sumSafeCents([line14Cents, -line15Cents]));
  const line17Cents = math.applyRationalRate(line16Cents, 1n, 2n);
  const line18Cents = sr.reductionCents;
  const line19Cents = sr.creditBaseCents;
  const line20Cents = sr.tentativeCreditCents;
  const line21Cents = sr.taxLimitCents ?? sr.creditCents;
  const line22Cents = sr.creditCents;

  out.amount(F.line10InitialAmount, line10Cents);
  if (box.needsLine11 && sr.disabilityCapCents !== undefined) {
    out.amount(F.line11TaxableDisabilityIncome, sr.disabilityCapCents);
  }
  out.amount(F.line12SmallerOf10Or11, line12Cents);
  out.nonZero(F.line13aNontaxableSocialSecurity, line13aCents);
  out.nonZero(F.line13bNontaxablePensions, line13bCents);
  out.amount(F.line13cTotalNontaxable, line13cCents);
  out.amount(F.line14Agi, line14Cents);
  out.amount(F.line15AgiLimit, line15Cents);
  out.amount(F.line16AgiExcess, line16Cents);
  out.amount(F.line17HalfAgiExcess, line17Cents);
  out.amount(F.line18TotalReduction, line18Cents);
  out.amount(F.line19CreditBase, line19Cents);
  out.amount(F.line20TentativeCredit, line20Cents);
  out.amount(F.line21TaxLimit, line21Cents);
  out.amount(F.line22Credit, line22Cents);

  if (box.needsLine11) {
    out.step({
      code: "SCHEDULE_R_PHYSICIAN_STATEMENT",
      message: "Schedule R Part II: confirm physician statement requirements for permanent and total disability before filing.",
    });
  }

  if (line22Cents !== (federal.scheduleRCreditCents ?? 0)) {
    out.diverge(
      divergence("SCHEDULE_R_MISMATCH", "Schedule R", "line 22 does not equal the elderly or disabled credit on Schedule 3, line 6d."),
    );
  }
  return out.done();
}

import type { EngineWarning } from "./core/engine-warning.js";
import { resolveForm2555MagiContext, resolveTerritoryExclusionMagiContext } from "./core/index.js";
import type { LineMath } from "./core/line-math.js";
import { sumSafeCents } from "./core/money.js";
import type { ReturnTaxParams } from "./core/params.js";
import type { FederalDependent, TaxReturnInput } from "./core/schemas.js";
import { hasPositiveW2Box12Code, sumW2Box12CodeByOwner } from "./core/w2-box12-evidence.js";
import { missingDependentFactsMessage, missingTaxpayerTinMessage } from "./credit-readiness.js";
import {
  schedule8812Exclusions,
  schedule8812UncollectedFicaAndRrtaCents,
  UNCOLLECTED_FICA_BOX12_CODES,
} from "./dependent-credits-special.js";

export type DependentCreditClass = "ctc" | "odc" | "none";

export type DependentCreditFinding =
  | { kind: "missing"; code: "dependent_roster" | "taxpayer_tin" | "dependent_facts" | "special_situations"; message: string }
  | { kind: "unsupported"; code: "tax_year" | "special_situations" | "payroll_alternative" | "medicaid_waiver"; message: string };

export interface Schedule8812 {
  lines: {
    1: number;
    "2a": number;
    "2b": number;
    "2c": number;
    "2d": number;
    3: number;
    4: number;
    5: number;
    6: number;
    7: number;
    8: number;
    9: number;
    10: number;
    11: number;
    12?: number;
    13?: number;
    14?: number;
    "16a"?: number;
    "16b"?: number;
    17?: number;
    "18a"?: number;
    "18b"?: number;
    19?: number;
    20?: number;
    21?: number;
    22?: number;
    23?: number;
    24?: number;
    25?: number;
    26?: number;
    27?: number;
  };
}

export interface DependentCreditsResult {
  childTaxCreditAndOdcCents: number;
  additionalChildTaxCreditCents: number;
  dependentClasses: DependentCreditClass[];
  schedule8812?: Schedule8812;
  finding?: DependentCreditFinding;
  warnings?: EngineWarning[];
}

const zeroCredits = (): DependentCreditsResult => ({
  childTaxCreditAndOdcCents: 0,
  additionalChildTaxCreditCents: 0,
  dependentClasses: [],
});

function classifyDependent(dependent: FederalDependent, filerHasWorkSsn: boolean): DependentCreditClass | undefined {
  const { meetsCitizenshipRequirement, tin, qualifyingChildUnder17 } = dependent;
  if (tin === "none" || meetsCitizenshipRequirement === false) return "none";
  if (tin === undefined || meetsCitizenshipRequirement === undefined) return undefined;
  if (tin !== "work_ssn" || !filerHasWorkSsn) return "odc";
  if (qualifyingChildUnder17 === undefined) return undefined;
  return qualifyingChildUnder17 ? "ctc" : "odc";
}

export function calculateDependentCredits(
  input: TaxReturnInput,
  params: ReturnTaxParams,
  math: LineMath,
  amounts: {
    agiCents: number;
    taxAfterForeignCreditCents: number;
    foreignTaxCreditRequiresForm1116: boolean;
    wagesCents: number;
    scheduleCNetProfitCents: number;
    scheduleFNetProfitCents?: number;
    disabilityPensionEarnedIncomeCents?: number;
    deductibleHalfSeTaxCents: number;
    earnedIncomeCreditCents?: number;
    excessSocialSecurityCreditCents?: number;
    additionalMedicareWageTaxCents?: number;
    additionalMedicareSeTaxCents?: number;
    additionalMedicareWithheldCents?: number;
    creditLimitWorksheetBCents?: number;
  },
): DependentCreditsResult {
  const result = zeroCredits();
  const facts = input.federalDependentCredits;
  const dependents = facts?.dependents;
  const law = params.federal.dependentCredits;
  if (dependents?.length === 0) return result;
  const claimableDependent = input.primaryClaimable === true || (params.includesSpouseWages && input.spouseClaimable === true);
  if (claimableDependent) {
    return {
      ...zeroCredits(),
      warnings: [
        {
          code: "DEPENDENT_CREDITS_CLAIMABLE_DEPENDENT",
          message:
            "A taxpayer who can be claimed as a dependent cannot claim the child tax credit or credit for other dependents under IRC section 152(b)(1). No dependent credit is claimed.",
        },
      ],
    };
  }
  if (!facts || !dependents) {
    result.finding = {
      kind: "missing",
      code: "dependent_roster",
      message:
        "Add federalDependentCredits.dependents (or { dependents: [] } to confirm none). If you have dependents, also set federalDependentCredits.specialSituations (false if none of these Schedule 8812 Part I lines 2a-2c exclusions apply: excluded Puerto Rico income [puertoRicoExcludedIncomeCents], Form 2555 lines 45 and 50 foreign earned income/housing exclusions [form2555ExclusionCents], or Form 4563 line 15 American Samoa exclusion [form4563ExclusionCents]). Child tax credit and credit for other dependents are withheld ($0) until answered.",
    };
    return result;
  }
  if (input.includeMedicaidWaiverInEarnedIncome === undefined && hasPositiveW2Box12Code(input.w2s, input, "II")) {
    result.finding = {
      kind: "unsupported",
      code: "medicaid_waiver",
      message: "W-2 Box 12 code II reports Medicaid waiver payments. Review their treatment on your federal return and Schedule 8812.",
    };
    return result;
  }
  if (amounts.foreignTaxCreditRequiresForm1116) {
    result.finding = {
      kind: "unsupported",
      code: "special_situations",
      message: "A foreign tax credit above the direct-credit limit requires manual review of Schedule 8812.",
    };
    return result;
  }
  const form2555Magi = resolveForm2555MagiContext(input, math);
  const territoryMagi = resolveTerritoryExclusionMagiContext(input, math);
  const exclusions = schedule8812Exclusions(
    facts,
    math,
    form2555Magi.totalSection911AddBackCents,
    territoryMagi.totalTerritoryAddBackCents,
  );
  if (facts.specialSituations === true && !exclusions.hasStructuredInputs) {
    result.finding = {
      kind: "unsupported",
      code: "special_situations",
      message:
        "A Schedule 8812 special tax situation requires manual review: (1) excluded Puerto Rico income (Schedule 8812 line 2a, puertoRicoExcludedIncomeCents), (2) Form 2555 lines 45 and 50 foreign earned income/housing exclusions (line 2b, form2555ExclusionCents), or (3) Form 4563 line 15 American Samoa exclusion (line 2c, form4563ExclusionCents). Enter the matching field(s) or set federalDependentCredits.specialSituations: false if none apply. Child tax credit and credit for other dependents are withheld ($0) until resolved.",
    };
    return result;
  }
  if (facts.specialSituations === undefined && !exclusions.hasStructuredInputs) {
    result.finding = {
      kind: "missing",
      code: "special_situations",
      message:
        "Set federalDependentCredits.specialSituations (false if none apply, or true / enter the Schedule 8812 Part I lines 2a-2c exclusion fields): (1) excluded Puerto Rico income (line 2a, puertoRicoExcludedIncomeCents), (2) Form 2555 lines 45 and 50 foreign earned income/housing exclusions (line 2b, form2555ExclusionCents), or (3) Form 4563 line 15 American Samoa exclusion (line 2c, form4563ExclusionCents). Child tax credit and credit for other dependents are withheld ($0) until answered.",
    };
    return result;
  }
  const { primaryTin } = facts;
  const spouseTin = params.includesSpouseWages ? facts.spouseTin : undefined;
  if (primaryTin === "none" || spouseTin === "none") return result;
  if (primaryTin === undefined || (params.includesSpouseWages && spouseTin === undefined)) {
    result.finding = {
      kind: "missing",
      code: "taxpayer_tin",
      message: missingTaxpayerTinMessage(primaryTin, spouseTin, params.includesSpouseWages),
    };
    return result;
  }
  const filerHasWorkSsn = !law.filerWorkSsnRequired || primaryTin === "work_ssn" || spouseTin === "work_ssn";
  for (const dependent of dependents) {
    const creditClass = classifyDependent(dependent, filerHasWorkSsn);
    if (creditClass === undefined) {
      const message = missingDependentFactsMessage(dependents, filerHasWorkSsn);
      return { ...zeroCredits(), finding: { kind: "missing", code: "dependent_facts", message } };
    }
    result.dependentClasses.push(creditClass);
  }
  const childCount = result.dependentClasses.filter((creditClass) => creditClass === "ctc").length;
  const odcCount = result.dependentClasses.filter((creditClass) => creditClass === "odc").length;
  if (childCount === 0 && odcCount === 0) return result;

  const { agiCents, taxAfterForeignCreditCents, wagesCents, scheduleCNetProfitCents, scheduleFNetProfitCents, deductibleHalfSeTaxCents } =
    amounts;
  const magiCents = sumSafeCents([agiCents, exclusions.line2dCents]);
  const phaseoutThresholdCents = params.federal.dependentCreditsPhaseoutThresholdCents;
  const excessMagi = Math.max(0, sumSafeCents([magiCents, -phaseoutThresholdCents]));
  const step = BigInt(law.phaseoutStepCents);
  const phaseoutSteps = (BigInt(excessMagi) + step - 1n) / step;
  const phaseoutReductionCents = Number(phaseoutSteps * BigInt(law.phaseoutReductionCents));
  const childCreditCents = childCount * law.childCreditCents;
  const otherCreditCents = odcCount * law.otherDependentCreditCents;
  const totalBeforePhaseout = sumSafeCents([childCreditCents, otherCreditCents]);
  const creditAfterPhaseout = Math.max(0, sumSafeCents([totalBeforePhaseout, -phaseoutReductionCents]));
  const lines: Schedule8812["lines"] = {
    1: agiCents,
    "2a": exclusions.line2aCents,
    "2b": exclusions.line2bCents,
    "2c": exclusions.line2cCents,
    "2d": exclusions.line2dCents,
    3: magiCents,
    4: childCount,
    5: childCreditCents,
    6: odcCount,
    7: otherCreditCents,
    8: totalBeforePhaseout,
    9: phaseoutThresholdCents,
    10: Number(phaseoutSteps * step),
    11: phaseoutReductionCents,
  };
  result.schedule8812 = { lines };
  if (creditAfterPhaseout === 0) return result;

  const line13TaxLimitCents = amounts.creditLimitWorksheetBCents ?? taxAfterForeignCreditCents;
  const nonrefundable = Math.min(creditAfterPhaseout, line13TaxLimitCents);
  lines[12] = creditAfterPhaseout;
  lines[13] = line13TaxLimitCents;
  lines[14] = nonrefundable;
  result.childTaxCreditAndOdcCents = nonrefundable;

  const unusedCredit = sumSafeCents([creditAfterPhaseout, -nonrefundable]);
  if (unusedCredit === 0) return result;
  if (exclusions.line2bCents > 0 || form2555Magi.hasSection911Benefit) {
    result.warnings = [
      ...(result.warnings ?? []),
      {
        code: "ACTC_FORM_2555",
        message:
          "A return that claims the foreign earned income exclusion, foreign housing exclusion, or foreign housing deduction on Form 2555 cannot claim the refundable Additional Child Tax Credit under IRC section 24(d)(1). ACTC is $0.",
      },
    ];
    return result;
  }
  lines["16a"] = unusedCredit;
  const perChildCap = childCount * law.maxRefundablePerChildCents;
  lines["16b"] = perChildCap;
  if (perChildCap === 0) return result;

  const includedW2s = params.includesSpouseWages ? input.w2s : input.w2s.filter((w) => w.owner !== "spouse");
  const rawCombatPayCents = math.line(
    sumSafeCents(includedW2s.flatMap((w2) => (w2.box12 ?? []).filter((entry) => entry.code === "Q").map((entry) => entry.amountCents))),
  );
  if (
    (rawCombatPayCents > 0 && input.includeCombatPayInEarnedIncome === undefined) ||
    (!params.includesSpouseWages && input.scheduleCOwner === "spouse" && scheduleCNetProfitCents !== 0)
  ) {
    return {
      ...result,
      additionalChildTaxCreditCents: 0,
      finding: {
        kind: "unsupported",
        code: "special_situations",
        message: "Combat pay or a non-joint return with spouse business income requires manual review of Schedule 8812.",
      },
    };
  }
  const combatPayCents = input.includeCombatPayInEarnedIncome === true ? rawCombatPayCents : 0;
  const medicaidWaiverCents =
    input.includeMedicaidWaiverInEarnedIncome === true
      ? math.line(
          sumSafeCents([
            sumW2Box12CodeByOwner(input.w2s, "primary", "II"),
            params.includesSpouseWages ? sumW2Box12CodeByOwner(input.w2s, "spouse", "II") : 0,
          ]),
        )
      : 0;
  const earnedIncome = Math.max(
    0,
    sumSafeCents([
      wagesCents,
      scheduleCNetProfitCents,
      scheduleFNetProfitCents ?? 0,
      amounts.disabilityPensionEarnedIncomeCents ?? 0,
      medicaidWaiverCents,
      combatPayCents,
      -deductibleHalfSeTaxCents,
    ]),
  );
  const incomeAboveFloor = Math.max(0, sumSafeCents([earnedIncome, -law.earnedIncomeFloorCents]));
  const earnedIncomeLimit = math.applyRate(incomeAboveFloor, law.earnedIncomeRate);
  const refundableLimit = Math.min(unusedCredit, perChildCap);
  lines[17] = refundableLimit;
  lines["18a"] = earnedIncome;
  lines["18b"] = combatPayCents;
  if (incomeAboveFloor > 0) lines[19] = incomeAboveFloor;
  lines[20] = earnedIncomeLimit;
  if (childCount >= law.payrollAlternativeMinimumChildren && earnedIncomeLimit < refundableLimit) {
    const w2SsWithheldCents = math.line(sumSafeCents(includedW2s.map((w) => w.socialSecurityTaxWithheldCents)));
    const w2MedicareWithheldCents = math.line(sumSafeCents(includedW2s.map((w) => w.box6MedicareWithheldCents)));
    const halfAdditionalMedicareSeTaxCents = math.applyRationalRate(amounts.additionalMedicareSeTaxCents ?? 0, 1n, 2n);
    const { uncollectedFicaCents, rrtaTier1TaxCents } = schedule8812UncollectedFicaAndRrtaCents(includedW2s, math);
    const line21 = Math.max(
      0,
      sumSafeCents([
        w2SsWithheldCents,
        w2MedicareWithheldCents,
        rrtaTier1TaxCents,
        -(amounts.additionalMedicareWithheldCents ?? 0),
        amounts.additionalMedicareWageTaxCents ?? 0,
        halfAdditionalMedicareSeTaxCents,
      ]),
    );
    const line22 = sumSafeCents([deductibleHalfSeTaxCents, uncollectedFicaCents]);
    const line23 = sumSafeCents([line21, line22]);
    const line24 = sumSafeCents([amounts.earnedIncomeCreditCents ?? 0, amounts.excessSocialSecurityCreditCents ?? 0]);
    const line25 = Math.max(0, sumSafeCents([line23, -line24]));
    const line26 = Math.max(earnedIncomeLimit, line25);
    const line27 = Math.min(refundableLimit, line26);
    lines[21] = line21;
    lines[22] = line22;
    lines[23] = line23;
    lines[24] = line24;
    lines[25] = line25;
    lines[26] = line26;
    lines[27] = line27;
    result.additionalChildTaxCreditCents = line27;
    if (uncollectedFicaCents > 0 || UNCOLLECTED_FICA_BOX12_CODES.some((code) => hasPositiveW2Box12Code(includedW2s, input, code))) {
      result.warnings = [
        {
          code: "SCHEDULE_8812_UNCOLLECTED_FICA",
          message:
            "W-2 Box 12 codes A, B, M, or N uncollected social security or Medicare tax were included on Schedule 8812, line 22 and Schedule 2, line 13.",
        },
      ];
    }
    return result;
  }
  lines[27] = Math.min(refundableLimit, earnedIncomeLimit);
  result.additionalChildTaxCreditCents = lines[27];
  return result;
}

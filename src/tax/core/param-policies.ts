import { amend, frozen, indexed, OBBBA_2025, OBBBA_2026, SECONDARY_FEDERAL_PARAM_POLICIES } from "./param-policies-secondary.js";
import type { ParamIndexingPolicy } from "./param-policy-types.js";

const statusValue = (path: string, mfsVal: number, stdVal: number, mfjVal = stdVal): number =>
  path.includes(".mfs.") || path.endsWith(".mfs") ? mfsVal : path.includes(".mfj.") || path.endsWith(".mfj") ? mfjVal : stdVal;

const obbbEntries = (section: string, statute: string, fields: readonly string[], note: string): Array<[string, ParamIndexingPolicy]> =>
  fields.map((f) => [
    `obbbDeductions.*.${section}.${f}`,
    frozen(statute, undefined, { 2025: amend(`${OBBBA_2025} enacted ${note}`, "added") }),
  ]);

export const FEDERAL_PARAM_POLICIES: Record<string, ParamIndexingPolicy> = {
  oasdiWageBaseCents: indexed("42 U.S.C. § 430 (SSA National Average Wage Index)"),
  maxSocialSecurityTaxCents: indexed("IRC § 3101(a) & 42 U.S.C. § 430"),
  amtPhaseoutRate: frozen("IRC § 55(d)(2)", 2022, {
    2026: amend(`${OBBBA_2026} raised AMT phaseout rate from 25% to 50%`, (from, to) => from === 0.25 && to === 0.5),
  }),
  kiddieTaxAmtExemptionAddonCents: indexed("IRC § 59(j)(2)"),
  niitRate: frozen("IRC § 1411(a)(1)", 2013),
  employeeOasdiRate: frozen("IRC § 3101(a)", 2013),
  employeeMedicareRate: frozen("IRC § 3101(b)(1)", 2013),
  additionalMedicareRate: frozen("IRC § 3101(b)(2)", 2013),
  additionalMedicareWithholdingThresholdCents: frozen("IRC § 3102(f)", 2013),
  charitableAgiFloorRate: frozen("IRC § 170(b)(1)(I)", undefined, {
    2026: amend(`${OBBBA_2026} enacted 0.5% AGI floor on itemized charitable deductions`, (from, to) => from === undefined && to === 0.005),
  }),
  ...Object.fromEntries(["hsa.self", "hsa.family"].map((k) => [k, indexed("IRC § 223(g)")])),
  "hsa.catchUpCents": frozen("IRC § 223(b)(3)(B)", 2009),
  "minimumQbi.deductionCents": frozen(
    "IRC § 199A(i)(3)",
    undefined,
    { 2026: amend(`${OBBBA_2026} enacted $400 minimum QBI deduction`, (from, to) => from === undefined && to === 40_000) },
    2026,
  ),
  "minimumQbi.activeQbiThresholdCents": frozen(
    "IRC § 199A(i)(3)",
    undefined,
    { 2026: amend(`${OBBBA_2026} enacted $1,000 active QBI threshold`, (from, to) => from === undefined && to === 100_000) },
    2026,
  ),
  "dependentCredits.childCreditCents": frozen(
    "IRC § 24(h)(2) & § 24(i)(2)",
    2018,
    {
      2025: amend(`${OBBBA_2025} raised Child Tax Credit from $2,000 to $2,200`, (from, to) => from === 200_000 && to === 220_000),
      2026: amend("Rev. Proc. 2025-32 rounded $100-increment IRC § 24(i)(2) CTC unchanged at $2,200", 220_000),
    },
    2025,
  ),
  "dependentCredits.otherDependentCreditCents": frozen("IRC § 24(h)(4)", 2018),
  "dependentCredits.maxRefundablePerChildCents": indexed("IRC § 24(h)(5)", {
    2025: amend("Rev. Proc. 2024-40 rounded $100-increment ACTC cap unchanged at $1,700", 170_000),
    2026: amend("Rev. Proc. 2025-32 rounded $100-increment ACTC cap unchanged at $1,700", 170_000),
  }),
  "dependentCredits.phaseoutStepCents": frozen("IRC § 24(b)(1)", 1998),
  "dependentCredits.phaseoutReductionCents": frozen("IRC § 24(b)(1)", 1998),
  "dependentCredits.earnedIncomeFloorCents": frozen("IRC § 24(h)(6)", 2018),
  "dependentCredits.earnedIncomeRate": frozen("IRC § 24(d)(1)(B)(i)", 2009),
  "dependentCredits.payrollAlternativeMinimumChildren": frozen("IRC § 24(d)(1)(B)(ii)", 1998),
  "agedAdditionalStandardDeductionCents.*": indexed("IRC § 63(f) & § 63(c)(4)"),
  "excessBusinessLossThresholdCentsByStatus.*": indexed("IRC § 461(l)(3)(A)(ii)(II)", {
    2026: amend(
      `${OBBBA_2026} reset the IRC § 461(l) threshold to $512,000 joint / $256,000 other`,
      (from, to, p) =>
        from === statusValue(p, 31_300_000, 31_300_000, 62_600_000) && to === statusValue(p, 25_600_000, 25_600_000, 51_200_000),
    ),
  }),
  excessBusinessLossThresholdCents: indexed("IRC § 461(l)(3)(A)(ii)(II)"),
  "dependentStandardDeduction.minimumCents": indexed("IRC §63(c)(5)", { 2026: amend("RP2025-32 $1,350", 135_000) }),
  "dependentStandardDeduction.earnedAddonCents": frozen("IRC §63(c)(5)", undefined, { 2024: amend("RP2023-34 $450", 45_000) }),
  "salt.*.capCents": frozen("IRC § 164(b)(6)", 2018, {
    2025: amend(`${OBBBA_2025} raised SALT cap to $40,000 ($20,000 MFS)`, (_from, to, p) => to === statusValue(p, 2_000_000, 4_000_000)),
    2026: amend(
      `${OBBBA_2026} scheduled 1% annual SALT cap adjustment to $40,400 ($20,200 MFS)`,
      (_from, to, p) => to === statusValue(p, 2_020_000, 4_040_000),
    ),
  }),
  "salt.*.floorCents": frozen("IRC § 164(b)(6)", 2018),
  "salt.*.phaseDown.thresholdCents": frozen("IRC § 164(b)(6)", undefined, {
    2025: amend(
      `${OBBBA_2025} introduced $500,000 ($250,000 MFS) SALT phase-down threshold`,
      (from, to, p) => from === undefined && to === statusValue(p, 25_000_000, 50_000_000),
    ),
    2026: amend(
      `${OBBBA_2026} scheduled 1% annual threshold adjustment to $505,000 ($252,500 MFS)`,
      (_from, to, p) => to === statusValue(p, 25_250_000, 50_500_000),
    ),
  }),
  "salt.*.phaseDown.rate": frozen("IRC § 164(b)(7)", undefined, {
    2025: amend(
      `${OBBBA_2025} introduced 30% SALT phase-down rate`,
      (from, to, p) => from === undefined && to === statusValue(p, 0.3, 0.3),
    ),
  }),
  "form2441.*.oneLimit": frozen("IRC § 21(c)(1)", 2003),
  "form2441.*.twoLimit": frozen("IRC § 21(c)(2)", 2003),
  "form2441.*.exclLimit": frozen("IRC § 129(a)(2)", 1986, {
    2026: amend(
      `${OBBBA_2026} raised dependent care exclusion limit to $7,500 ($3,750 MFS)`,
      (_from, to, p) => to === statusValue(p, 375_000, 750_000),
    ),
  }),
  "form2441.*.deemedOne": frozen("IRC § 21(d)(2)(A)", 2003),
  "form2441.*.deemedTwo": frozen("IRC § 21(d)(2)(B)", 2003),
  "form2441.*.maxRate": frozen("IRC § 21(a)(2)", 2003, {
    2026: amend(`${OBBBA_2026} raised Form 2441 maximum credit rate from 35% to 50%`, (from, to) => from === 35 && to === 50),
  }),
  "form2441.*.stages.*.at": frozen("IRC § 21(a)(2)", 2003, {
    2026: amend(`${OBBBA_2026} enacted two-stage Form 2441 phase-down schedule`, (from, to, p) =>
      p.endsWith(".stages.0.at")
        ? from === 1_500_000 && to === 1_500_000
        : p.endsWith(".stages.1.at") && from === undefined && to === statusValue(p, 7_500_000, 7_500_000, 15_000_000),
    ),
  }),
  "form2441.*.stages.*.step": frozen("IRC § 21(a)(2)", 2003, {
    2026: amend(`${OBBBA_2026} enacted two-stage Form 2441 phase-down schedule`, (from, to, p) =>
      p.endsWith(".stages.0.step")
        ? from === 200_000 && to === 200_000
        : p.endsWith(".stages.1.step") && from === undefined && to === statusValue(p, 200_000, 200_000, 400_000),
    ),
  }),
  "form2441.*.stages.*.floor": frozen("IRC § 21(a)(2)", 2003, {
    2026: amend(`${OBBBA_2026} raised stage-1 Form 2441 floor rate to 35% and added stage-2 floor 20%`, (from, to, p) =>
      p.endsWith(".stages.0.floor") ? from === 20 && to === 35 : p.endsWith(".stages.1.floor") && from === undefined && to === 20,
    ),
  }),
  "form5329.firstTimeHomebuyerLifetimeCapCents": frozen("IRC § 72(t)(2)(F) $10,000 lifetime limit"),
  "form5329.birthOrAdoptionPerChildCapCents": frozen("IRC § 72(t)(2)(H) $5,000 per child"),
  "form5329.disasterPerEventCapCents": frozen("IRC § 72(t)(11)(B)(i) $22,000 per qualified disaster"),
  "form5329.domesticAbuseCapCents": frozen(
    "IRC § 72(t)(2)(K)(ii) & (vii)",
    undefined,
    {
      2024: amend("SECURE 2.0 § 314 $10,000 cap for distributions after December 31, 2023", (from, to) => from === 0 && to === 1_000_000),
      2025: amend("IRC § 72(t)(2)(K)(vii) inflation adjustment to $10,300 for 2025", 1_030_000),
      2026: amend("IRC § 72(t)(2)(K)(vii) inflation adjustment to $10,500 for 2026", 1_050_000),
    },
    2024,
  ),
  "form5329.emergencyPersonalExpenseCapCents": frozen("IRC § 72(t)(2)(I)(iii) $1,000 annual limit", undefined, {
    2024: amend("SECURE 2.0 § 115 applies to distributions after December 31, 2023", (from, to) => from === 0 && to === 100_000),
  }),
  "form5329.longTermCareAnnualCapCents": frozen(
    "IRC § 401(a)(39)(B)(ii)",
    undefined,
    {
      2025: amend("SECURE 2.0 § 334 $2,500 limit for distributions after December 29, 2025", (from, to) => from === 0 && to === 250_000),
      2026: amend("Notice 2026-33 inflation-adjusted $2,600 limit for 2026", 260_000),
    },
    2025,
  ),
  "form5329.publicSafety25YearAfterYmd": frozen("IRC § 72(t)(10)(A) & SECURE 2.0 § 329(b)", undefined, {
    2023: amend("SECURE 2.0 § 329(b) post-December 29, 2022 cutoff applies only in 2022", "removed"),
  }),
  "form5329.terminalIllnessAfterYmd": frozen("IRC § 72(t)(2)(L) & SECURE 2.0 § 326(b)", undefined, {
    2023: amend("SECURE 2.0 § 326(b) post-December 29, 2022 cutoff applies only in 2022", "removed"),
  }),
  "form5329.longTermCareAfterYmd": frozen("IRC § 72(t)(2)(N) & SECURE 2.0 § 334(e)", undefined, {
    2025: amend("SECURE 2.0 § 334(e) post-December 29, 2025 cutoff applies in 2025", (from, to) => from === undefined && to === 20251229),
    2026: amend("SECURE 2.0 § 334(e) post-December 29, 2025 cutoff applies only in 2025", "removed"),
  }),
  "form5329.rmdAge": frozen("IRC § 401(a)(9)(C)(v) as amended by SECURE 2.0 § 107", undefined, {
    2023: amend("SECURE 2.0 § 107 raised the RMD age from 72 to 73", (from, to) => from === 72 && to === 73),
  }),
  ...Object.fromEntries([
    ...obbbEntries("tips", "IRC § 224", ["max", "at", "step", "drop"], "qualified tips deduction"),
    ...obbbEntries("overtime", "IRC § 225", ["max", "at", "step", "drop"], "qualified overtime deduction"),
    ...obbbEntries("senior", "IRC § 151(d)(5)(C)", ["per", "maxN", "at", "rate"], "senior deduction"),
    ...obbbEntries("auto", "IRC § 163(h)(4)", ["max", "at", "step", "drop"], "auto loan interest deduction"),
  ]),
  "obbbDeductions.*.charityCap": frozen("IRC § 170(p)", undefined, {
    2025: amend(`${OBBBA_2025} placeholder (effective 2026)`, (from, to) => from === undefined && to === 0),
    2026: amend(
      `${OBBBA_2026} enacted $1,000 ($2,000 MFJ) above-the-line charitable deduction`,
      (_from, to, p) => to === statusValue(p, 100_000, 100_000, 200_000),
    ),
  }),
  "byStatus.*.standardDeductionCents": indexed("IRC § 63(c)(4)"),
  "byStatus.*.ordinaryBrackets.indexed.upToCents": indexed("IRC § 1(j)(3)"),
  "byStatus.*.ordinaryBrackets.top.upToCents": frozen("IRC § 1(j)(2) unbounded top bracket"),
  "byStatus.*.ordinaryBrackets.*.rate": frozen("IRC § 1(j)(2)", 2018),
  "byStatus.*.ltcgBrackets.indexed.upToCents": indexed("IRC § 1(j)(5)(C)"),
  "byStatus.*.ltcgBrackets.top.upToCents": frozen("IRC § 1(h)(1) unbounded top bracket"),
  "byStatus.*.ltcgBrackets.*.rate": frozen("IRC § 1(h)(1)", 2013),
  "byStatus.*.qbiThresholdCents": indexed("IRC § 199A(e)(2)(B)"),
  "byStatus.*.qbiPhaseInRangeCents": frozen("IRC § 199A(b)(3)(B)", 2018, {
    2026: amend(
      `${OBBBA_2026} expanded QBI phase-in range to $75,000 ($150,000 MFJ)`,
      (_from, to, p) => to === statusValue(p, 7_500_000, 7_500_000, 15_000_000),
    ),
  }),
  ...Object.fromEntries(["exemption", "phaseoutThreshold"].map((k) => [`byStatus.*.amt.${k}Cents`, indexed("IRC § 55(d)(4)")])),
  "byStatus.*.amt.rate28ThresholdCents": indexed("IRC § 55(b)(1)(B)"),
  "byStatus.*.capitalLossDeductionLimitCents": frozen("IRC § 1211(b)(1)", 1978),
  "byStatus.*.niitThresholdCents": frozen("IRC § 1411(b)", 2013),
  "byStatus.*.additionalMedicareThresholdCents": frozen("IRC § 3101(b)(2)", 2013),
  "byStatus.*.directForeignTaxCreditCapCents": frozen("IRC § 904(j)(2)(B)", 1998),
  "byStatus.*.dependentCreditsPhaseoutThresholdCents": frozen("IRC § 24(h)(3)", 2018),
  "byStatus.*.form2210HighIncomeAgiThresholdCents": frozen("IRC § 6654(d)(1)(C)", 1994),
  "byStatus.*.mortgageDebtLimitCents": frozen("IRC § 163(h)(3)(F)", 2018),
  "byStatus.*.mortgageGrandfatheredDebtLimitCents": frozen("IRC § 163(h)(3)(B)", 1987),
  "byStatus.*.passiveRentalAllowance.maximumCents": frozen("IRC § 469(i)(2)", 1986),
  "byStatus.*.passiveRentalAllowance.zeroAtMagiCents": frozen("IRC § 469(i)(3)", 1986),
  ...Object.fromEntries(["initial", "bothInitial", "agiLimit"].map((k) => [`byStatus.*.scheduleR.${k}Cents`, frozen("IRC § 22", 1983)])),
  ...Object.fromEntries(
    ["Max", "SingleCap", "JointCap"].map((k) => [`byStatus.*.homeSaleExclusion${k}Cents`, frozen("IRC § 121(b)", 1997)]),
  ),
  "byStatus.*.form8396HighRateCapCents": frozen("IRC § 25(a)(2)(B)", 1984),
  ...SECONDARY_FEDERAL_PARAM_POLICIES,
};

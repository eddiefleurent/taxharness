import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateIraDeduction } from "../../src/tax/ira-deduction.ts";
function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}
export function iraDeductionChecks() {
  const math = makeLineMath("cents");
  const p25s = taxParamsFor(2025, "single");
  const p25mfj = taxParamsFor(2025, "mfj");
  const p25mfs = taxParamsFor(2025, "mfs");
  const p25qss = taxParamsFor(2025, "mfj", true);
  const baseIn = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none" });
  const baseComp = {
    primaryWagesCents: 10_000_000,
    spouseWagesCents: 0,
    primarySeProfitCents: 0,
    spouseSeProfitCents: 0,
    primaryDeductibleHalfSeTaxCents: 0,
    spouseDeductibleHalfSeTaxCents: 0,
  };
  const emptyIra = {
    foreignEarnedIncomeExclusionCents: 0,
    foreignHousingExclusionOrDeductionCents: 0,
    excludedSavingsBondInterestCents: 0,
    excludedEmployerAdoptionBenefitsCents: 0,
  };
  assertEq(calculateIraDeduction(baseIn, p25s, 5_000_000, baseComp, math), undefined, "ira undef when absent");
  const prior5329Only = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      form5329: { spouseRothIraExcess: { priorYearExcessCents: 100_000, distributionsCents: 0 } },
    },
    p25mfj,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(prior5329Only?.result.spouse?.traditionalContributionCents, 0, "ira 5329 spouseCarry triggers spouse");
  assertEq(prior5329Only?.result.primary.deductionCents, 0, "ira 5329 only ded=0");
  const priorPrimaryTrad = calculateIraDeduction(
    { ...baseIn, form5329: { primaryTraditionalIraExcess: { priorYearExcessCents: 10_000, distributionsCents: 0 } } },
    p25s,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(priorPrimaryTrad !== undefined, true, "ira 5329 primaryTrad triggers");
  const priorPrimaryRoth = calculateIraDeduction(
    { ...baseIn, form5329: { primaryRothIraExcess: { priorYearExcessCents: 10_000, distributionsCents: 0 } } },
    p25s,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(priorPrimaryRoth !== undefined, true, "ira 5329 primaryRoth triggers");
  const phaseoutMid = calculateIraDeduction(
    {
      ...baseIn,
      primaryAge: 50,
      iraDeduction: {
        ...emptyIra,
        primary: {
          traditionalContributionCents: 800_000,
          rothContributionCents: 0,
          coveredByWorkplacePlan: true,
        },
      },
    },
    p25s,
    8_899_999,
    baseComp,
    math,
  );
  assertEq(phaseoutMid?.result.primary.age50OrOlder, true, "ira age 50");
  assertEq(phaseoutMid?.result.primary.statutoryLimitCents, 800_000, "ira statutory 8k");
  assertEq(phaseoutMid?.result.primary.phaseoutDeductionLimitCents, 20_000, "ira min partial deduction $200");
  assertEq(phaseoutMid?.result.primary.deductionCents, 20_000, "ira ded $200");
  assertEq(phaseoutMid?.result.primary.nondeductibleContributionCents, 780_000, "ira nondeductible 7800");
  assertEq(phaseoutMid?.warnings.some((w) => w.code === "IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED"), true, "ira 8606 warning");
  const phaseoutExactStart = calculateIraDeduction(
    {
      ...baseIn,
      primaryAge: 49,
      iraDeduction: {
        ...emptyIra,
        primary: {
          traditionalContributionCents: 700_000,
          rothContributionCents: 0,
          coveredByWorkplacePlan: true,
        },
      },
    },
    p25s,
    7_900_000,
    baseComp,
    math,
  );
  assertEq(phaseoutExactStart?.result.primary.age50OrOlder, false, "ira age 49");
  assertEq(phaseoutExactStart?.result.primary.phaseoutDeductionLimitCents, 700_000, "ira at start full limit");
  assertEq(phaseoutExactStart?.result.primary.deductionCents, 700_000, "ira at start full ded");
  assertEq(phaseoutExactStart?.warnings.length, 0, "ira full ded 0 warnings");
  const phaseoutExactEnd = calculateIraDeduction(
    {
      ...baseIn,
      iraDeduction: {
        ...emptyIra,
        primary: {
          traditionalContributionCents: 700_000,
          rothContributionCents: 0,
          coveredByWorkplacePlan: true,
          age50OrOlder: false,
          age: 60,
        },
      },
    },
    p25s,
    8_900_000,
    baseComp,
    math,
  );
  assertEq(phaseoutExactEnd?.result.primary.age50OrOlder, false, "ira explicit age50OrOlder=false overrides age");
  assertEq(phaseoutExactEnd?.result.primary.phaseoutDeductionLimitCents, 0, "ira at end limit=0");
  const phaseoutRoundUp = calculateIraDeduction(
    {
      ...baseIn,
      iraDeduction: {
        ...emptyIra,
        primary: {
          traditionalContributionCents: 700_000,
          rothContributionCents: 0,
          coveredByWorkplacePlan: true,
        },
      },
    },
    p25s,
    8_400_001,
    baseComp,
    math,
  );
  assertEq(phaseoutRoundUp?.result.primary.phaseoutDeductionLimitCents, 350_000, "ira round up to next $10");
  const mfsLivedApart = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfs",
      mfsLivedApartAllYear: true,
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 500_000, rothContributionCents: 0, coveredByWorkplacePlan: true },
        spouse: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
      },
    },
    p25mfs,
    7_500_000,
    baseComp,
    math,
  );
  assertEq(mfsLivedApart?.result.mfsLivedApartApplied, true, "ira mfs lived apart uses single");
  assertEq(mfsLivedApart?.result.primary.deductionCents, 500_000, "ira mfs lived apart full ded at 75k");
  assertEq(mfsLivedApart?.warnings.some((w) => w.code === "IRA_SPOUSE_IGNORED_NON_JOINT"), true, "ira mfs spouse ignored warning");
  const mfsTogether = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfs",
      mfsLivedApartAllYear: false,
      iraDeduction: {
        ...emptyIra,
        spouseCoveredByWorkplacePlan: true,
        primary: { traditionalContributionCents: 500_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
      },
    },
    p25mfs,
    500_000,
    baseComp,
    math,
  );
  assertEq(mfsTogether?.result.mfsLivedApartApplied, false, "ira mfs together");
  assertEq(mfsTogether?.result.primary.phaseoutStartCents, 0, "ira mfs spouse covered phaseout start 0");
  assertEq(mfsTogether?.result.primary.phaseoutEndCents, 1_000_000, "ira mfs spouse covered phaseout end 10k");
  const qssNotSpouseCovered = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      iraDeduction: {
        ...emptyIra,
        spouseCoveredByWorkplacePlan: true,
        primary: { traditionalContributionCents: 500_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
      },
    },
    p25qss,
    25_000_000,
    baseComp,
    math,
  );
  assertEq(qssNotSpouseCovered?.result.primary.phaseoutStartCents, null, "ira qss ignores spouseCovered");
  assertEq(qssNotSpouseCovered?.result.primary.deductionCents, 500_000, "ira qss full ded");
  const mfjSpousalComp = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      w2s: [
        { id: "w1", owner: "primary", employer: "A", box1WagesCents: 1_000_000, box2FedWithheldCents: 0, box13: { statutoryEmployee: false, retirementPlan: true, thirdPartySickPay: false } },
        { id: "w2", owner: "spouse", employer: "B", box1WagesCents: 100_000, box2FedWithheldCents: 0, box13: { statutoryEmployee: false, retirementPlan: true, thirdPartySickPay: false } },
      ],
      form8815: {
        interestRedeemedCents: 100_000,
        totalProceedsCents: 80_000,
        qualifiedExpensesCents: 80_000,
        excludedEmployerAdoptionBenefitsCents: 30_000,
      },
      form8582MagiAdjustments: { excludedEmployerAdoptionBenefitsCents: 50_000 },
      iraDeduction: {
        ...emptyIra,
        excludedSavingsBondInterestCents: 120_000,
        excludedEmployerAdoptionBenefitsCents: 20_000,
        primary: {
          traditionalContributionCents: 400_000,
          rothContributionCents: 500_000,
          coveredByWorkplacePlan: false,
          seRetirementDeductionCents: 10_000,
        },
        spouse: {
          traditionalContributionCents: 600_000,
          rothContributionCents: 200_000,
          coveredByWorkplacePlan: false,
        },
      },
    },
    p25mfj,
    10_000_000,
    {
      primaryWagesCents: 1_000_000,
      spouseWagesCents: 100_000,
      primarySeProfitCents: 50_000,
      spouseSeProfitCents: 20_000,
      primaryDeductibleHalfSeTaxCents: 5_000,
      spouseDeductibleHalfSeTaxCents: 2_000,
      primarySeRetirementDeductionCents: 5_000,
      spouseSeRetirementDeductionCents: 0,
      primaryExcludedForeignEarnedIncomeCents: 10_000,
      spouseExcludedForeignEarnedIncomeCents: 5_000,
      taxableRothConversionCents: 200_000,
    },
    math,
  );
  assertEq(mfjSpousalComp?.result.magiCents, 10_090_000, "ira magi adds 40k bond + 50k adoption");
  assertEq(mfjSpousalComp?.result.rothMagiCents, 9_890_000, "ira rothMagi subtracts roth conversion");
  assertEq(mfjSpousalComp?.result.primary.coveredByWorkplacePlan, true, "ira primary w2 box13 conflict");
  assertEq(mfjSpousalComp?.result.spouse?.coveredByWorkplacePlan, true, "ira spouse w2 box13 conflict");
  assertEq(mfjSpousalComp?.warnings.filter((w) => w.code === "IRA_WORKPLACE_PLAN_CONFLICT").length, 2, "ira 2 box13 conflict warnings");
  assertEq(mfjSpousalComp?.result.primary.compensationCapCents, 1_025_000, "ira primary comp cap");
  assertEq(mfjSpousalComp?.result.spouse?.compensationCapCents, 438_000, "ira spouse spousal comp cap");
  assertEq(mfjSpousalComp?.result.excessContributionCents, 562_000, "ira excess 200k primary + 362k spouse");
  assertEq(mfjSpousalComp?.warnings.some((w) => w.code === "IRA_EXCESS_CONTRIBUTION"), true, "ira excess warning");
  const primaryLowerComp = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 500_000, rothContributionCents: 0, coveredByWorkplacePlan: false, taxableCompensationOverrideCents: 100_000 },
        spouse: { traditionalContributionCents: 600_000, rothContributionCents: 0, coveredByWorkplacePlan: false, taxableCompensationOverrideCents: 1_000_000 },
      },
    },
    p25mfj,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(primaryLowerComp?.result.primary.compensationCapCents, 500_000, "ira primary lower comp uses spousal pool");
  assertEq(primaryLowerComp?.result.primary.deductionCents, 500_000, "ira primary lower comp full ded");
  const zeroCompCap = calculateIraDeduction(
    {
      ...baseIn,
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 100_000, rothContributionCents: 50_000, coveredByWorkplacePlan: false },
      },
    },
    p25s,
    5_000_000,
    { ...baseComp, primaryWagesCents: 0 },
    math,
  );
  assertEq(zeroCompCap?.result.primary.contributionCapCents, 0, "ira zero comp cap=0");
  assertEq(zeroCompCap?.result.primary.rothPhaseoutLimitCents, 0, "ira zero comp rothPhaseoutLimit=0");
  assertEq(zeroCompCap?.result.excessContributionCents, 150_000, "ira zero comp all excess");
  assertEq(prior5329Only?.result.magiCents, 5_000_000, "ira 5329 only magi=5M");
  assertEq(prior5329Only?.result.rothMagiCents, 5_000_000, "ira 5329 only rothMagi=5M");
  assertEq(prior5329Only?.result.primary.rothContributionCents, 0, "ira 5329 only primary roth=0");
  assertEq(prior5329Only?.result.primary.phaseoutEndCents, null, "ira 5329 only phaseoutEnd=null");
  assertEq(prior5329Only?.result.deductionCents, 0, "ira 5329 only total ded=0");
  assertEq(phaseoutExactStart?.result.deductionCents, 700_000, "ira single total ded=700k");
  assertEq(phaseoutExactStart?.result.combinedCompensationCents, 10_000_000, "ira single combinedComp=10M");
  const phaseoutExactHalf = calculateIraDeduction(
    { ...baseIn, iraDeduction: { ...emptyIra, primary: { traditionalContributionCents: 700_000, rothContributionCents: 0, coveredByWorkplacePlan: true } } },
    p25s,
    8_400_000,
    baseComp,
    math,
  );
  assertEq(phaseoutExactHalf?.result.primary.phaseoutDeductionLimitCents, 350_000, "ira exact $10 multiple no extra $10");
  const oneCentComp = calculateIraDeduction(
    { ...baseIn, iraDeduction: { ...emptyIra, primary: { traditionalContributionCents: 0, rothContributionCents: 1, coveredByWorkplacePlan: false } } },
    p25s,
    5_000_000,
    { ...baseComp, primaryWagesCents: 1 },
    math,
  );
  assertEq(oneCentComp?.result.primary.rothPhaseoutLimitCents, 1, "ira 1c comp cap rothPhaseoutLimit=1");
  const qssSpouseIgnored = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 0, rothContributionCents: 1, coveredByWorkplacePlan: false },
      },
    },
    p25qss,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(qssSpouseIgnored?.result.spouse, undefined, "ira qss does not allow spousal ira");
  assertEq(qssSpouseIgnored?.warnings.some((w) => w.code === "IRA_SPOUSE_IGNORED_NON_JOINT"), true, "ira qss spouse roth=1 warns");
  const mfsSpouseZero = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfs",
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 0, rothContributionCents: 0, coveredByWorkplacePlan: false },
      },
    },
    p25mfs,
    500_000,
    baseComp,
    math,
  );
  assertEq(mfsSpouseZero?.warnings.some((w) => w.code === "IRA_SPOUSE_IGNORED_NON_JOINT"), false, "ira mfs spouse 0 contrib no warning");
  const mfsSpouseTrad1 = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfs",
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 0, rothContributionCents: 0, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 1, rothContributionCents: 0, coveredByWorkplacePlan: false },
      },
    },
    p25mfs,
    500_000,
    baseComp,
    math,
  );
  assertEq(mfsSpouseTrad1?.warnings.some((w) => w.code === "IRA_SPOUSE_IGNORED_NON_JOINT"), true, "ira mfs spouse trad=1 warns");
  const equalCompMfj = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      spouseAge: 50,
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 0, rothContributionCents: 0, coveredByWorkplacePlan: false, taxableCompensationOverrideCents: 500_000 },
        spouse: { traditionalContributionCents: 800_000, rothContributionCents: 0, coveredByWorkplacePlan: false, taxableCompensationOverrideCents: 500_000 },
      },
    },
    p25mfj,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(equalCompMfj?.result.primary.compensationCapCents, 500_000, "ira equal comp primary uses own");
  assertEq(equalCompMfj?.result.spouse?.compensationCapCents, 500_000, "ira equal comp spouse uses own");
  assertEq(equalCompMfj?.result.spouse?.statutoryLimitCents, 800_000, "ira spouse age 50 statutory=800k");
  const spouseLowerComp50 = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      spouseAge: 50,
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false, taxableCompensationOverrideCents: 100_000 },
        spouse: { traditionalContributionCents: 800_000, rothContributionCents: 0, coveredByWorkplacePlan: false, taxableCompensationOverrideCents: 1_000_000 },
      },
    },
    p25mfj,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(spouseLowerComp50?.result.primary.compensationCapCents, 300_000, "ira primary lower comp subtracts spouse 800k");
  const w2CoverageAndSeRet = calculateIraDeduction(
    {
      ...baseIn,
      w2s: undefined,
      iraDeduction: { ...emptyIra, primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false } },
    },
    p25s,
    5_000_000,
    { ...baseComp, primarySeRetirementDeductionCents: 1 },
    math,
  );
  assertEq(w2CoverageAndSeRet?.result.primary.coveredByWorkplacePlan, true, "ira primarySeRet=1 covers");
  assertEq(w2CoverageAndSeRet?.warnings.length, 0, "ira no w2 no conflict");
  const seRetInputPrimary = calculateIraDeduction(
    {
      ...baseIn,
      w2s: [{ id: "w1", owner: "spouse", employer: "A", box1WagesCents: 100_000, box2FedWithheldCents: 0, box13: { statutoryEmployee: false, retirementPlan: true, thirdPartySickPay: false } }],
      iraDeduction: { ...emptyIra, primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false, seRetirementDeductionCents: 1 } },
    },
    p25s,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(seRetInputPrimary?.result.primary.coveredByWorkplacePlan, true, "ira input primarySeRet=1 covers");
  assertEq(seRetInputPrimary?.warnings.length, 0, "ira single ignores spouse w2 box13");
  const spouseSeRetComp = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      w2s: [{ id: "w1", owner: "spouse", employer: "A", box1WagesCents: 100_000, box2FedWithheldCents: 0, box13: { statutoryEmployee: false, retirementPlan: true, thirdPartySickPay: false } }],
      iraDeduction: { ...emptyIra, spouseCoveredByWorkplacePlan: false, primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false } },
    },
    p25mfj,
    5_000_000,
    { ...baseComp, spouseSeRetirementDeductionCents: 1 },
    math,
  );
  assertEq(spouseSeRetComp?.warnings.some((w) => w.code === "IRA_WORKPLACE_PLAN_CONFLICT"), true, "ira spouseCoveredByWorkplacePlan=false conflict");
  const spouseSeRetInput = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      w2s: [{ id: "w1", owner: "spouse", employer: "A", box1WagesCents: 100_000, box2FedWithheldCents: 0, box13: { statutoryEmployee: false, retirementPlan: true, thirdPartySickPay: false } }],
      iraDeduction: {
        ...emptyIra,
        spouseCoveredByWorkplacePlan: true,
        primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false, seRetirementDeductionCents: 1 },
      },
    },
    p25mfj,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(spouseSeRetInput?.warnings.some((w) => w.code === "IRA_WORKPLACE_PLAN_CONFLICT"), false, "ira spouseCoveredByWorkplacePlan=true suppresses conflict");
  const spouseSeRetOnly = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false, seRetirementDeductionCents: 1 },
      },
    },
    p25mfj,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(spouseSeRetOnly?.result.spouse?.coveredByWorkplacePlan, true, "ira input spouseSeRet=1 covers");
  const spouseSeRetCompOnly = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false },
      },
    },
    p25mfj,
    5_000_000,
    { ...baseComp, spouseSeRetirementDeductionCents: 1 },
    math,
  );
  assertEq(spouseSeRetCompOnly?.result.spouse?.coveredByWorkplacePlan, true, "ira comp spouseSeRet=1 covers");
  const allFourExcess = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      iraDeduction: {
        ...emptyIra,
        primary: { traditionalContributionCents: 800_000, rothContributionCents: 200_000, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 900_000, rothContributionCents: 300_000, coveredByWorkplacePlan: false },
      },
    },
    p25mfj,
    5_000_000,
    { ...baseComp, spouseWagesCents: 10_000_000 },
    math,
  );
  const excMsg = allFourExcess?.warnings.find((w) => w.code === "IRA_EXCESS_CONTRIBUTION")?.message ?? "";
  assertEq(excMsg.includes("$480.00"), true, "ira 6% excise on all 4 excess components = $480");
  const oneCentExcess = calculateIraDeduction(
    { ...baseIn, iraDeduction: { ...emptyIra, primary: { traditionalContributionCents: 700_001, rothContributionCents: 0, coveredByWorkplacePlan: false } } },
    p25s,
    5_000_000,
    baseComp,
    math,
  );
  assertEq(oneCentExcess?.warnings.some((w) => w.code === "IRA_EXCESS_CONTRIBUTION"), true, "ira 1c excess warns");
  const oneCentNonded = calculateIraDeduction(
    { ...baseIn, iraDeduction: { ...emptyIra, primary: { traditionalContributionCents: 1, rothContributionCents: 0, coveredByWorkplacePlan: true } } },
    p25s,
    9_000_000,
    baseComp,
    math,
  );
  assertEq(oneCentNonded?.warnings.some((w) => w.code === "IRA_NONDEDUCTIBLE_FORM_8606_REQUIRED"), true, "ira 1c nondeductible warns");
  const seCompNoRet = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      iraDeduction: {
        ...emptyIra,
        excludedSavingsBondInterestCents: 100,
        primary: { traditionalContributionCents: 0, rothContributionCents: 0, coveredByWorkplacePlan: false },
        spouse: { traditionalContributionCents: 0, rothContributionCents: 0, coveredByWorkplacePlan: false },
      },
    },
    p25mfj,
    5_000_000,
    {
      primaryWagesCents: 0,
      spouseWagesCents: 0,
      primarySeProfitCents: 100_000,
      spouseSeProfitCents: 100_000,
      primaryDeductibleHalfSeTaxCents: 0,
      spouseDeductibleHalfSeTaxCents: 0,
    },
    math,
  );
  assertEq(seCompNoRet?.result.magiCents, 5_000_100, "ira no form8815 bond addback exact");
  assertEq(seCompNoRet?.result.primary.compensationCapCents, 100_000, "ira equal comp 0 contrib primary=100k");
  assertEq(seCompNoRet?.result.spouse?.compensationCapCents, 100_000, "ira equal comp 0 contrib spouse=100k");
  const spousePoolPrimaryUndef = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      iraDeduction: { ...emptyIra, spouse: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false } },
    },
    p25mfj,
    5_000_000,
    { ...baseComp, primaryWagesCents: 500_000, spouseWagesCents: 100_000 },
    math,
  );
  assertEq(spousePoolPrimaryUndef?.result.spouse?.compensationCapCents, 600_000, "ira undef primary contrib doesn't subtract from spouse pool");
  const primaryPoolSpouseUndef = calculateIraDeduction(
    {
      ...baseIn,
      filingStatus: "mfj",
      iraDeduction: { ...emptyIra, primary: { traditionalContributionCents: 100_000, rothContributionCents: 0, coveredByWorkplacePlan: false } },
    },
    p25mfj,
    5_000_000,
    { ...baseComp, primaryWagesCents: 100_000, spouseWagesCents: 500_000 },
    math,
  );
  assertEq(primaryPoolSpouseUndef?.result.primary.compensationCapCents, 600_000, "ira undef spouse contrib doesn't subtract from primary pool");
}

import type { EngineWarning } from "./core/engine-warning.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import type { Form5329YearParams } from "./core/params.js";
import type { Form1099R, Form5329Input, Form8606Input } from "./core/schemas.js";
import { emptyPartFour, emptyPartThree, evaluateOwnerPartFour, evaluateOwnerPartThree } from "./form-5329-ira-excess.js";
import { evaluateOwnerPartOne } from "./form-5329-part1.js";
import { emptyPartNine, evaluateOwnerPartNine } from "./form-5329-part9.js";
import type { Form5329IncomeExclusions, Form5329OwnerResult, Form5329PartOneOwnerResult, Form5329Result } from "./form-5329-types.js";
import {
  calculateRetirementDistributions,
  type Form8606Result,
  type RetirementDistributionsResult,
  taxableAmountFor1099R,
} from "./form-8606.js";
import { formatIraExcessWarningMessage, type IraDeductionResult } from "./ira-deduction.js";
import { calculatePublicSafety402l } from "./occupation-rules.js";

function emptyPartOne(): Form5329PartOneOwnerResult {
  return {
    line1EarlyDistributionsCents: 0,
    line2ExcludedAmountCents: 0,
    line3SubjectToTaxCents: 0,
    line4AdditionalTaxCents: 0,
    tenPercentBaseCents: 0,
    twentyFivePercentBaseCents: 0,
    hasActivity: false,
    hasUncodedException: false,
    disasterDeferredIncomeCents: 0,
    disasterDeferredIraIncomeCents: 0,
    disasterDistributionCents: 0,
    byFormId: {},
    disasterLines: [],
  };
}

interface RetirementWithForm5329Result extends RetirementDistributionsResult {
  form5329?: Form5329Result;
}

export interface Form5329CalculationOutput {
  result: Form5329Result;
  warnings: EngineWarning[];
}

export function calculateForm5329(options: {
  primaryForms: readonly Form1099R[];
  spouseForms: readonly Form1099R[];
  primaryForm8606?: Form8606Result;
  spouseForm8606?: Form8606Result;
  form5329Input?: Form5329Input;
  yearParams: Form5329YearParams;
  math: LineMath;
  includesSpouseWages: boolean;
  primaryAge?: number;
  spouseAge?: number;
  primaryExclusions?: Form5329IncomeExclusions;
  spouseExclusions?: Form5329IncomeExclusions;
}): Form5329CalculationOutput {
  const warnings: EngineWarning[] = [];
  const primaryPartOne = evaluateOwnerPartOne(
    "primary",
    options.primaryForms,
    options.primaryForm8606,
    options.yearParams,
    options.math,
    options.primaryAge,
    warnings,
    options.primaryExclusions,
  );
  const primaryPartNine = evaluateOwnerPartNine(
    "primary",
    options.form5329Input?.primaryRmd,
    options.yearParams,
    options.math,
    options.primaryAge,
    warnings,
  );
  const primaryTotal = sumSafeCents([primaryPartOne.line4AdditionalTaxCents, primaryPartNine.line55AdditionalTaxCents]);
  const primary: Form5329OwnerResult = {
    owner: "primary",
    partOne: primaryPartOne,
    partThree: emptyPartThree(),
    partFour: emptyPartFour(),
    partNine: primaryPartNine,
    totalTaxCents: primaryTotal,
    hasActivity: primaryPartOne.hasActivity || primaryPartNine.hasActivity,
  };

  let spouse: Form5329OwnerResult | undefined;
  let spouseDisasterDistributionCents = 0;
  if (options.includesSpouseWages) {
    const spousePartOne = evaluateOwnerPartOne(
      "spouse",
      options.spouseForms,
      options.spouseForm8606,
      options.yearParams,
      options.math,
      options.spouseAge,
      warnings,
      options.spouseExclusions,
    );
    spouseDisasterDistributionCents = spousePartOne.disasterDistributionCents;
    const spousePartNine = evaluateOwnerPartNine(
      "spouse",
      options.form5329Input?.spouseRmd,
      options.yearParams,
      options.math,
      options.spouseAge,
      warnings,
    );
    const spouseTotal = sumSafeCents([spousePartOne.line4AdditionalTaxCents, spousePartNine.line55AdditionalTaxCents]);
    const spouseHasDisaster = spousePartOne.disasterDistributionCents > 0;
    if (spousePartOne.hasActivity || spousePartNine.hasActivity || spouseHasDisaster) {
      spouse = {
        owner: "spouse",
        partOne: spousePartOne,
        partThree: emptyPartThree(),
        partFour: emptyPartFour(),
        partNine: spousePartNine,
        totalTaxCents: spouseTotal,
        hasActivity: spousePartOne.hasActivity || spousePartNine.hasActivity,
      };
    }
  } else if (options.form5329Input?.spouseRmd && options.form5329Input.spouseRmd.requiredMinimumDistributionCents > 0) {
    warnings.push({
      code: "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN",
      message: "Spouse Form 5329 missed RMD entries apply only to a joint return and were excluded.",
    });
  }

  const totalPartOneTaxCents = sumSafeCents([primary.partOne.line4AdditionalTaxCents, spouse?.partOne.line4AdditionalTaxCents ?? 0]);
  const totalPartNineTaxCents = sumSafeCents([primary.partNine.line55AdditionalTaxCents, spouse?.partNine.line55AdditionalTaxCents ?? 0]);
  const totalAdditionalTaxCents = sumSafeCents([totalPartOneTaxCents, totalPartNineTaxCents]);
  const totalDisasterDeferredIncomeCents = sumSafeCents([
    primary.partOne.disasterDeferredIncomeCents,
    spouse?.partOne.disasterDeferredIncomeCents ?? 0,
  ]);
  const totalDisasterDistributionCents = sumSafeCents([primary.partOne.disasterDistributionCents, spouseDisasterDistributionCents]);
  const primaryDisasterDeferredIraCents = primary.partOne.disasterDeferredIraIncomeCents;
  const spouseDisasterDeferredIraCents = spouse?.partOne.disasterDeferredIraIncomeCents ?? 0;

  return {
    result: {
      primary,
      ...(spouse && { spouse }),
      totalPartOneTaxCents,
      totalPartThreeTaxCents: 0,
      totalPartFourTaxCents: 0,
      totalPartNineTaxCents,
      totalAdditionalTaxCents,
      totalDisasterDeferredIncomeCents,
      totalDisasterDistributionCents,
      primaryDisasterDeferredIraCents,
      spouseDisasterDeferredIraCents,
    },
    warnings,
  };
}

export function calculateRetirementWithForm5329(
  form1099Rs: readonly Form1099R[],
  form8606Input: Form8606Input | undefined,
  math: LineMath,
  options: {
    includesSpouseWages: boolean;
    spouseForm8606?: Form8606Input | undefined;
    primaryQcdExcludedCents?: number;
    spouseQcdExcludedCents?: number;
    primaryAge?: number | undefined;
    spouseAge?: number | undefined;
    form5329Input?: Form5329Input | undefined;
    yearParams: Form5329YearParams;
  },
): RetirementWithForm5329Result {
  const ret = calculateRetirementDistributions(form1099Rs, form8606Input, math, options);
  const primaryForms = form1099Rs.filter((form) => form.owner !== "spouse");
  const spouseForms = options.includesSpouseWages ? form1099Rs.filter((form) => form.owner === "spouse") : [];
  const officerExclusions = calculatePublicSafety402l(
    form1099Rs.map((form, index) => ({ ...form, id: String(index) })),
    options.includesSpouseWages,
    math,
    taxableAmountFor1099R,
  ).result?.excludedByFormId;
  const excludedByForm = new Map(form1099Rs.map((form, index) => [form, officerExclusions?.[String(index)]]));
  const incomeExclusions = (qcdExcludedCents: number | undefined, taxableIraCents: number): Form5329IncomeExclusions => ({
    excludedByForm,
    iraIncomeAfterQcdCents: qcdExcludedCents ? taxableIraCents : undefined,
  });
  const f5329Out = calculateForm5329({
    primaryForms,
    spouseForms,
    primaryForm8606: ret.form8606,
    spouseForm8606: ret.spouseForm8606,
    form5329Input: options.form5329Input,
    yearParams: options.yearParams,
    math,
    includesSpouseWages: options.includesSpouseWages,
    primaryAge: options.primaryAge,
    spouseAge: options.spouseAge,
    primaryExclusions: incomeExclusions(options.primaryQcdExcludedCents, ret.primaryTaxableIraDistributionCents),
    spouseExclusions: incomeExclusions(options.spouseQcdExcludedCents, ret.spouseTaxableIraDistributionCents),
  });
  const f5329 = f5329Out.result;
  const earlyDistribution10PctBaseCents = sumSafeCents([
    f5329.primary.partOne.tenPercentBaseCents,
    f5329.spouse?.partOne.tenPercentBaseCents ?? 0,
  ]);
  const earlyDistribution25PctBaseCents = sumSafeCents([
    f5329.primary.partOne.twentyFivePercentBaseCents,
    f5329.spouse?.partOne.twentyFivePercentBaseCents ?? 0,
  ]);
  const earlyDistributionTaxableCents = sumSafeCents([earlyDistribution10PctBaseCents, earlyDistribution25PctBaseCents]);
  const earlyDistributionPenaltyCents = f5329.totalPartOneTaxCents;
  const warnings = ret.warnings.filter((w) => w.code !== "FORM_1099R_EARLY_DISTRIBUTION_PENALTY");
  if (earlyDistributionPenaltyCents > 0) {
    warnings.push({
      code: "FORM_1099R_EARLY_DISTRIBUTION_PENALTY",
      message: `Early retirement distribution without a reported exception triggered additional tax of ${formatUsd(earlyDistributionPenaltyCents)} (Form 5329 / Schedule 2 Line 8).`,
    });
  }
  warnings.push(...f5329Out.warnings);
  const hasAny5329 =
    f5329.primary.hasActivity ||
    Boolean(f5329.spouse?.hasActivity) ||
    f5329.totalDisasterDeferredIncomeCents > 0 ||
    f5329.totalDisasterDistributionCents > 0;
  return {
    ...ret,
    ...(hasAny5329 && { form5329: f5329 }),
    primaryTaxableIraDistributionCents: sumSafeCents([ret.primaryTaxableIraDistributionCents, -f5329.primaryDisasterDeferredIraCents]),
    spouseTaxableIraDistributionCents: sumSafeCents([ret.spouseTaxableIraDistributionCents, -f5329.spouseDisasterDeferredIraCents]),
    taxableIraAndPensionCents: sumSafeCents([ret.taxableIraAndPensionCents, -f5329.totalDisasterDeferredIncomeCents]),
    earlyDistributionTaxableCents,
    earlyDistributionPenaltyCents,
    earlyDistribution10PctBaseCents,
    earlyDistribution25PctBaseCents,
    warnings,
  };
}

function hasExcessInput(input: { priorYearExcessCents: number; currentYearExcessOverrideCents?: number | undefined } | undefined): boolean {
  return Boolean(input && (input.priorYearExcessCents > 0 || (input.currentYearExcessOverrideCents ?? 0) > 0));
}

export function applyForm5329IraExcessParts(
  existing: Form5329Result | undefined,
  options: {
    iraDeduction?: IraDeductionResult | undefined;
    iraWarnings?: readonly EngineWarning[] | undefined;
    form5329Input?: Form5329Input | undefined;
    includesSpouseWages: boolean;
    math: LineMath;
  },
): { form5329?: Form5329Result; warnings: EngineWarning[] } {
  const warnings: EngineWarning[] = [];
  const { iraDeduction, iraWarnings = [], form5329Input, includesSpouseWages, math } = options;

  const primaryPartThree = evaluateOwnerPartThree(iraDeduction?.primary, form5329Input?.primaryTraditionalIraExcess, math);
  const primaryPartFour = evaluateOwnerPartFour(iraDeduction?.primary, form5329Input?.primaryRothIraExcess, math);

  let spousePartThree = emptyPartThree();
  let spousePartFour = emptyPartFour();
  if (includesSpouseWages) {
    spousePartThree = evaluateOwnerPartThree(iraDeduction?.spouse, form5329Input?.spouseTraditionalIraExcess, math);
    spousePartFour = evaluateOwnerPartFour(iraDeduction?.spouse, form5329Input?.spouseRothIraExcess, math);
  } else if (hasExcessInput(form5329Input?.spouseTraditionalIraExcess) || hasExcessInput(form5329Input?.spouseRothIraExcess)) {
    warnings.push({
      code: "SPOUSE_FORM_5329_ON_NON_JOINT_RETURN",
      message: "Spouse Form 5329 IRA excess contribution entries apply only to a joint return and were excluded.",
    });
  }

  const anyIraExcessActivity =
    primaryPartThree.hasActivity || primaryPartFour.hasActivity || spousePartThree.hasActivity || spousePartFour.hasActivity;
  const formatWarnings = (exciseTaxCents: number): EngineWarning[] => [
    ...iraWarnings.map((w) =>
      w.code === "IRA_EXCESS_CONTRIBUTION" && iraDeduction
        ? { ...w, message: formatIraExcessWarningMessage(iraDeduction, exciseTaxCents) }
        : w,
    ),
    ...warnings,
  ];
  if (!existing && !anyIraExcessActivity) {
    return { warnings: formatWarnings(0) };
  }

  const basePrimary = existing?.primary ?? {
    owner: "primary" as const,
    partOne: emptyPartOne(),
    partThree: emptyPartThree(),
    partFour: emptyPartFour(),
    partNine: emptyPartNine(),
    totalTaxCents: 0,
    hasActivity: false,
  };
  const primary: Form5329OwnerResult = {
    ...basePrimary,
    partThree: primaryPartThree,
    partFour: primaryPartFour,
    totalTaxCents: sumSafeCents([
      basePrimary.partOne.line4AdditionalTaxCents,
      primaryPartThree.line17AdditionalTaxCents,
      primaryPartFour.line25AdditionalTaxCents,
      basePrimary.partNine.line55AdditionalTaxCents,
    ]),
    hasActivity:
      basePrimary.partOne.hasActivity || primaryPartThree.hasActivity || primaryPartFour.hasActivity || basePrimary.partNine.hasActivity,
  };

  let spouse: Form5329OwnerResult | undefined = existing?.spouse;
  if (includesSpouseWages && (spouse || spousePartThree.hasActivity || spousePartFour.hasActivity)) {
    const baseSpouse = spouse ?? {
      owner: "spouse" as const,
      partOne: emptyPartOne(),
      partThree: emptyPartThree(),
      partFour: emptyPartFour(),
      partNine: emptyPartNine(),
      totalTaxCents: 0,
      hasActivity: false,
    };
    spouse = {
      ...baseSpouse,
      partThree: spousePartThree,
      partFour: spousePartFour,
      totalTaxCents: sumSafeCents([
        baseSpouse.partOne.line4AdditionalTaxCents,
        spousePartThree.line17AdditionalTaxCents,
        spousePartFour.line25AdditionalTaxCents,
        baseSpouse.partNine.line55AdditionalTaxCents,
      ]),
      hasActivity:
        baseSpouse.partOne.hasActivity || spousePartThree.hasActivity || spousePartFour.hasActivity || baseSpouse.partNine.hasActivity,
    };
  }

  const totalPartOneTaxCents = sumSafeCents([primary.partOne.line4AdditionalTaxCents, spouse?.partOne.line4AdditionalTaxCents ?? 0]);
  const totalPartThreeTaxCents = sumSafeCents([
    primary.partThree.line17AdditionalTaxCents,
    spouse?.partThree.line17AdditionalTaxCents ?? 0,
  ]);
  const totalPartFourTaxCents = sumSafeCents([primary.partFour.line25AdditionalTaxCents, spouse?.partFour.line25AdditionalTaxCents ?? 0]);
  const totalPartNineTaxCents = sumSafeCents([primary.partNine.line55AdditionalTaxCents, spouse?.partNine.line55AdditionalTaxCents ?? 0]);
  const totalAdditionalTaxCents = sumSafeCents([
    totalPartOneTaxCents,
    totalPartThreeTaxCents,
    totalPartFourTaxCents,
    totalPartNineTaxCents,
  ]);

  return {
    form5329: {
      primary,
      ...(spouse && { spouse }),
      totalPartOneTaxCents,
      totalPartThreeTaxCents,
      totalPartFourTaxCents,
      totalPartNineTaxCents,
      totalAdditionalTaxCents,
      totalDisasterDeferredIncomeCents: existing?.totalDisasterDeferredIncomeCents ?? 0,
      totalDisasterDistributionCents: existing?.totalDisasterDistributionCents ?? 0,
      primaryDisasterDeferredIraCents: existing?.primaryDisasterDeferredIraCents ?? 0,
      spouseDisasterDeferredIraCents: existing?.spouseDisasterDeferredIraCents ?? 0,
    },
    warnings: formatWarnings(sumSafeCents([totalPartThreeTaxCents, totalPartFourTaxCents])),
  };
}

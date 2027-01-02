import type { EngineWarning } from "./core/engine-warning.js";
import {
  isEarlyDistribution,
  isIraDistribution,
  isIraOrRothExcessReturn,
  isRothIraDistribution,
  isSimpleIraDistribution,
  isSubjectToEarlyDistributionPenalty,
  nonRollover1099RGrossCents,
  parseBox7DistributionCodes,
  taxableAmountFor1099R,
} from "./core/form-1099r-helpers.js";
import type { LineMath } from "./core/line-math.js";
import { formatUsd, sumSafeCents } from "./core/money.js";
import { type Form1099R, type Form8606Input, Form8606InputSchema } from "./core/schemas.js";
import { calculatePublicSafety402l, type PublicSafety402lResult } from "./occupation-rules.js";

const NON_TRADITIONAL_CODES = new Set(["4", "8", "G", "H", "J", "N", "P", "Q", "R", "T"]);
const ROTH_BASIS_REQUIRED_CODES = new Set(["J", "T"]);

export { isEarlyDistribution, isIraDistribution, isSubjectToEarlyDistributionPenalty, taxableAmountFor1099R };

export function isCoveredTraditionalDistribution(form: Form1099R): boolean {
  return (
    isIraDistribution(form) &&
    !form.isRothConversion &&
    !parseBox7DistributionCodes(form.box7DistributionCode).some((code) => NON_TRADITIONAL_CODES.has(code))
  );
}

export interface Form8606Result {
  nondeductibleBasisCents: number;
  priorBasisCents: number;
  totalBasisCents: number;
  yearEndTraditionalIraValueCents: number;
  traditionalIraDistributionsCents: number;
  rothConversionCents: number;
  totalIraValueCents: number;
  proRataNontaxableRatio: number;
  nontaxableConversionCents: number;
  taxableConversionCents: number;
  nontaxableDistributionCents: number;
  taxableTraditionalIraDistributionsCents: number;
  remainingBasisCarryforwardCents: number;
}

export interface RetirementDistributionsResult {
  form8606?: Form8606Result;
  spouseForm8606?: Form8606Result;
  publicSafety402l?: PublicSafety402lResult;
  grossDistributions1099RCents: number;
  grossIraDistributionsCents: number;
  primaryTaxableIraDistributionCents: number;
  spouseTaxableIraDistributionCents: number;
  primaryQcdEligibleIraCents: number;
  spouseQcdEligibleIraCents: number;
  taxableIraAndPensionCents: number;
  earlyDistributionTaxableCents: number;
  earlyDistributionPenaltyCents: number;
  earlyDistribution10PctBaseCents: number;
  earlyDistribution25PctBaseCents: number;
  fedWithheld1099RCents: number;
  warnings: EngineWarning[];
}

export function calculateForm8606(
  input: Form8606Input,
  reportedConversion1099RCents: number,
  { line, applyRationalRate }: LineMath,
  qcdExcludedCents = 0,
): Form8606Result {
  const nondeductibleBasisCents = line(input.nondeductibleBasisCents);
  const priorBasisCents = line(input.priorBasisCents);
  const totalBasisCents = sumSafeCents([nondeductibleBasisCents, priorBasisCents]);
  const yearEndTraditionalIraValueCents = line(input.yearEndTraditionalIraValueCents);
  const traditionalIraDistributionsCents = Math.max(
    0,
    sumSafeCents([line(input.traditionalIraDistributionsCents), -line(qcdExcludedCents)]),
  );
  const explicitConversionCents = line(input.rothConversionCents);
  const rothConversionCents = explicitConversionCents > 0 ? explicitConversionCents : reportedConversion1099RCents;
  const totalIraValueCents = sumSafeCents([yearEndTraditionalIraValueCents, traditionalIraDistributionsCents, rothConversionCents]);

  let nontaxableConversionCents = 0;
  let nontaxableDistributionCents = 0;
  if (totalIraValueCents > 0 && totalBasisCents > 0) {
    const ratioNum = BigInt(Math.min(totalBasisCents, totalIraValueCents));
    const ratioDen = BigInt(totalIraValueCents);
    nontaxableConversionCents = Math.min(rothConversionCents, totalBasisCents, applyRationalRate(rothConversionCents, ratioNum, ratioDen));
    const remainingBasisForDist = sumSafeCents([totalBasisCents, -nontaxableConversionCents]);
    nontaxableDistributionCents = Math.min(
      traditionalIraDistributionsCents,
      remainingBasisForDist,
      applyRationalRate(traditionalIraDistributionsCents, ratioNum, ratioDen),
    );
  }

  const taxableConversionCents = sumSafeCents([rothConversionCents, -nontaxableConversionCents]);
  const taxableTraditionalIraDistributionsCents = sumSafeCents([traditionalIraDistributionsCents, -nontaxableDistributionCents]);
  const totalNontaxableCents = sumSafeCents([nontaxableConversionCents, nontaxableDistributionCents]);
  const remainingBasisCarryforwardCents = sumSafeCents([totalBasisCents, -totalNontaxableCents]);
  const proRataNontaxableRatio = totalIraValueCents > 0 ? Math.min(1, totalBasisCents / totalIraValueCents) : 0;

  return {
    nondeductibleBasisCents,
    priorBasisCents,
    totalBasisCents,
    yearEndTraditionalIraValueCents,
    traditionalIraDistributionsCents,
    rothConversionCents,
    totalIraValueCents,
    proRataNontaxableRatio,
    nontaxableConversionCents,
    taxableConversionCents,
    nontaxableDistributionCents,
    taxableTraditionalIraDistributionsCents,
    remainingBasisCarryforwardCents,
  };
}

function evaluateOwnerDistributions(
  form1099Rs: readonly Form1099R[],
  form8606Input: Form8606Input | undefined,
  math: LineMath,
  qcdExcludedCents: number,
  recipientAge: number | undefined,
  ownerLabel: "Primary" | "Spouse",
) {
  const { line, applyRationalRate } = math;
  const warnings: EngineWarning[] = [];
  const reportedConversion1099RCents = line(
    sumSafeCents(form1099Rs.filter((f) => f.isRothConversion).map((f) => f.box1GrossDistributionCents)),
  );

  const covered = form8606Input ? form1099Rs.filter(isCoveredTraditionalDistribution) : [];
  const coveredGrossCents = sumSafeCents(covered.map(nonRollover1099RGrossCents));
  let form8606QcdCapCents = 0;
  let form8606QcdExcludedCents = 0;
  if (form8606Input) {
    const grossDistCents = line(Math.max(form8606Input.traditionalIraDistributionsCents, coveredGrossCents));
    const totalBasisCents = sumSafeCents([line(form8606Input.nondeductibleBasisCents), line(form8606Input.priorBasisCents)]);
    const explicitConversionCents = line(form8606Input.rothConversionCents);
    const rothConversionCents = explicitConversionCents > 0 ? explicitConversionCents : reportedConversion1099RCents;
    const preQcdTotalIraCents = sumSafeCents([line(form8606Input.yearEndTraditionalIraValueCents), grossDistCents, rothConversionCents]);
    const otherwiseTaxablePoolCents = Math.max(0, sumSafeCents([preQcdTotalIraCents, -totalBasisCents]));
    form8606QcdCapCents = Math.min(grossDistCents, otherwiseTaxablePoolCents);
    form8606QcdExcludedCents = Math.min(line(qcdExcludedCents), form8606QcdCapCents);
    const overriddenBox2a = covered.filter((form) => {
      const netGross = nonRollover1099RGrossCents(form);
      return (
        netGross > 0 &&
        form.box2aTaxableAmountCents !== undefined &&
        form.box2aTaxableAmountCents < netGross &&
        !form.box2bTaxableAmountNotDetermined
      );
    });
    if (overriddenBox2a.length > 0) {
      warnings.push({
        code: "FORM_8606_OVERRIDES_1099R_BOX2A",
        message: `${ownerLabel} Form 8606 computes taxable traditional IRA distributions from Box 1 gross less rolloverCents (${formatUsd(coveredGrossCents)}), overriding a lower Form 1099-R Box 2a. If any portion was a 60-day indirect rollover, enter it in rolloverCents (or use box7DistributionCode G for a direct rollover).`,
      });
    }
    if (coveredGrossCents > form8606Input.traditionalIraDistributionsCents && explicitConversionCents > reportedConversion1099RCents) {
      warnings.push({
        code: "FORM_8606_POTENTIAL_CONVERSION_DOUBLE_COUNT",
        message: `${ownerLabel} non-conversion IRA 1099-R gross distributions (${formatUsd(coveredGrossCents)}) exceeded form8606.traditionalIraDistributionsCents (${formatUsd(form8606Input.traditionalIraDistributionsCents)}) while rothConversionCents (${formatUsd(explicitConversionCents)}) exceeded 1099-Rs marked isRothConversion (${formatUsd(reportedConversion1099RCents)}). If a 1099-R was fully or partly converted to Roth, mark it isRothConversion: true or split it into separate distribution and conversion records to avoid double-counting in Form 8606 Lines 7 and 8.`,
      });
    }
  }
  const form8606 = form8606Input
    ? calculateForm8606(
        { ...form8606Input, traditionalIraDistributionsCents: Math.max(form8606Input.traditionalIraDistributionsCents, coveredGrossCents) },
        reportedConversion1099RCents,
        math,
        form8606QcdExcludedCents,
      )
    : undefined;

  const separateIra: number[] = [];
  const separateNonConversionIra: number[] = [];
  const separateQcdEligibleIra: number[] = [];
  const pensions: number[] = [];
  const earlyTaxableParts: number[] = [];
  const simpleEarlyTaxableParts: number[] = [];
  const coveredEarlyGrossParts: number[] = [];
  const coveredSimpleEarlyGrossParts: number[] = [];
  for (const form of form1099Rs) {
    if (form.isRothConversion && form8606) continue;
    const isSimpleEarly = isSimpleIraDistribution(form);
    if (form8606 && isCoveredTraditionalDistribution(form)) {
      const nonRollover = nonRollover1099RGrossCents(form);
      if (nonRollover > 0 && isSubjectToEarlyDistributionPenalty(form, recipientAge)) {
        (isSimpleEarly ? coveredSimpleEarlyGrossParts : coveredEarlyGrossParts).push(nonRollover);
      }
      continue;
    }
    if (form.box1GrossDistributionCents > 0 && form.box2aTaxableAmountCents === undefined) {
      if (isIraOrRothExcessReturn(form)) {
        const isPriorYearExcess = parseBox7DistributionCodes(form.box7DistributionCode).includes("P");
        warnings.push({
          code: "FORM_1099R_EXCESS_RETURN_MISSING_BOX2A",
          message: isPriorYearExcess
            ? `${ownerLabel} Form 1099-R (${form.payer}) has prior-year excess contribution return code ${form.box7DistributionCode} with omitted Box 2a; taxable amount defaults to $0 instead of Box 1 gross (${formatUsd(form.box1GrossDistributionCents)}). Code P is taxable in the year before the year printed on the form: enter taxable net income in Box 2a only on that prior-year return; on a same-year return, leave Box 2a at $0 (or confirm $0) and report any earnings on the prior-year return or Form 1040-X.`
            : `${ownerLabel} Form 1099-R (${form.payer}) has excess contribution return code ${form.box7DistributionCode} with omitted Box 2a; taxable amount defaults to $0 instead of Box 1 gross (${formatUsd(form.box1GrossDistributionCents)}). Enter only the taxable net income in Box 2a (0 if no earnings).`,
        });
      } else if (parseBox7DistributionCodes(form.box7DistributionCode).some((code) => ROTH_BASIS_REQUIRED_CODES.has(code))) {
        warnings.push({
          code: "FORM_8606_PART_III_ROTH_BASIS_REQUIRED",
          message: `${ownerLabel} Form 1099-R (${form.payer}) has nonqualified Roth IRA distribution code ${form.box7DistributionCode} with omitted Box 2a; gross distribution (${formatUsd(form.box1GrossDistributionCents)}) requires Form 8606 Part III basis ordering. Compute Form 8606 Part III and enter the taxable earnings in Box 2a (0 if covered by Roth basis).`,
        });
      }
    }
    const taxable = taxableAmountFor1099R(form);
    if (isIraDistribution(form)) {
      separateIra.push(taxable);
      if (!form.isRothConversion) {
        separateNonConversionIra.push(taxable);
        if (!isRothIraDistribution(form)) separateQcdEligibleIra.push(taxable);
      }
    } else {
      pensions.push(taxable);
    }
    if (isSubjectToEarlyDistributionPenalty(form, recipientAge)) {
      (isSimpleEarly ? simpleEarlyTaxableParts : earlyTaxableParts).push(taxable);
    }
  }

  if (form8606 && form8606.traditionalIraDistributionsCents > 0) {
    const gross = BigInt(form8606.traditionalIraDistributionsCents);
    const taxable = form8606.taxableTraditionalIraDistributionsCents;
    const earlyGross = sumSafeCents(coveredEarlyGrossParts);
    const simpleGross = sumSafeCents(coveredSimpleEarlyGrossParts);
    const totalEarlyGross = BigInt(Math.min(Number(gross), sumSafeCents([earlyGross, simpleGross])));
    const simpleTaxable = applyRationalRate(taxable, BigInt(Math.min(simpleGross, Number(gross))), gross);
    simpleEarlyTaxableParts.push(simpleTaxable);
    earlyTaxableParts.push(sumSafeCents([applyRationalRate(taxable, totalEarlyGross, gross), -simpleTaxable]));
  }
  const separateQcdEligibleCents = line(sumSafeCents(separateQcdEligibleIra));
  const separateIraQcdExcludedCents = Math.min(
    Math.max(0, sumSafeCents([line(qcdExcludedCents), -form8606QcdExcludedCents])),
    separateQcdEligibleCents,
  );
  const qcdEligibleIraCents = sumSafeCents([form8606QcdCapCents, separateQcdEligibleCents]);
  return {
    form8606,
    separateIra,
    separateNonConversionIra,
    separateIraQcdExcludedCents,
    qcdEligibleIraCents,
    pensions,
    earlyTaxableParts,
    simpleEarlyTaxableParts,
    warnings,
  };
}

export function calculateRetirementDistributions(
  form1099Rs: readonly Form1099R[],
  form8606Input: Form8606Input | undefined,
  math: LineMath,
  {
    includesSpouseWages = false,
    spouseForm8606: spouseInput,
    primaryQcdExcludedCents = 0,
    spouseQcdExcludedCents = 0,
    primaryAge,
    spouseAge,
  }: {
    includesSpouseWages?: boolean;
    spouseForm8606?: Form8606Input | undefined;
    primaryQcdExcludedCents?: number;
    spouseQcdExcludedCents?: number;
    primaryAge?: number | undefined;
    spouseAge?: number | undefined;
  } = {},
): RetirementDistributionsResult {
  const { line, applyRationalRate } = math;
  const warnings: EngineWarning[] = [];
  const primaryForms = form1099Rs.filter((form) => form.owner !== "spouse");
  const spouseForms = includesSpouseWages ? form1099Rs.filter((form) => form.owner === "spouse") : [];
  const activeForms = includesSpouseWages ? form1099Rs : primaryForms;
  const grossDistributions1099RCents = line(sumSafeCents(activeForms.map((form) => form.box1GrossDistributionCents)));
  const grossIraDistributionsCents = line(
    sumSafeCents(
      activeForms.filter((form) => isIraDistribution(form) && !form.isRothConversion).map((form) => form.box1GrossDistributionCents),
    ),
  );
  const fedWithheld1099RCents = sumSafeCents(activeForms.map((form) => form.box4FedWithheldCents));
  const spouseNeedsForm = includesSpouseWages && (spouseInput || spouseForms.some((form) => form.isRothConversion));
  const primary = evaluateOwnerDistributions(primaryForms, form8606Input, math, primaryQcdExcludedCents, primaryAge, "Primary");
  const spouse = evaluateOwnerDistributions(
    spouseForms,
    spouseNeedsForm ? (spouseInput ?? Form8606InputSchema.parse({})) : undefined,
    math,
    includesSpouseWages ? spouseQcdExcludedCents : 0,
    spouseAge,
    "Spouse",
  );
  warnings.push(...primary.warnings, ...spouse.warnings);
  const { form8606 } = primary;
  const { form8606: spouseForm8606 } = spouse;
  const earlyAtTenPercentCents = line(sumSafeCents([...primary.earlyTaxableParts, ...spouse.earlyTaxableParts]));
  const earlyAtTwentyFivePercentCents = line(sumSafeCents([...primary.simpleEarlyTaxableParts, ...spouse.simpleEarlyTaxableParts]));
  const earlyDistributionTaxableCents = sumSafeCents([earlyAtTenPercentCents, earlyAtTwentyFivePercentCents]);
  const earlyDistributionPenaltyCents = sumSafeCents([
    applyRationalRate(earlyAtTenPercentCents, 1n, 10n),
    applyRationalRate(earlyAtTwentyFivePercentCents, 1n, 4n),
  ]);
  const primaryTaxableIraDistributionCents = sumSafeCents([
    form8606?.taxableTraditionalIraDistributionsCents ?? 0,
    line(sumSafeCents(primary.separateNonConversionIra)),
    -primary.separateIraQcdExcludedCents,
  ]);
  const spouseTaxableIraDistributionCents = sumSafeCents([
    spouseForm8606?.taxableTraditionalIraDistributionsCents ?? 0,
    line(sumSafeCents(spouse.separateNonConversionIra)),
    -spouse.separateIraQcdExcludedCents,
  ]);
  const publicSafety402lEval = calculatePublicSafety402l(activeForms, includesSpouseWages, math, taxableAmountFor1099R);
  warnings.push(...publicSafety402lEval.warnings);
  const taxableIraAndPensionCents = Math.max(
    0,
    sumSafeCents([
      form8606?.taxableConversionCents ?? 0,
      form8606?.taxableTraditionalIraDistributionsCents ?? 0,
      spouseForm8606?.taxableConversionCents ?? 0,
      spouseForm8606?.taxableTraditionalIraDistributionsCents ?? 0,
      line(sumSafeCents([...primary.separateIra, ...spouse.separateIra])),
      -primary.separateIraQcdExcludedCents,
      -spouse.separateIraQcdExcludedCents,
      line(sumSafeCents([...primary.pensions, ...spouse.pensions])),
      -(publicSafety402lEval.result?.totalExcludedCents ?? 0),
    ]),
  );

  if (form8606 && form8606.taxableConversionCents > 0 && form8606.yearEndTraditionalIraValueCents > 0) {
    warnings.push({
      code: "FORM_8606_PRO_RATA_TAXABLE_CONVERSION",
      message: `Form 8606 pro-rata rule made ${formatUsd(form8606.taxableConversionCents)} of the Roth conversion taxable due to year-end traditional IRA balance (${formatUsd(form8606.yearEndTraditionalIraValueCents)}). Carry forward ${formatUsd(form8606.remainingBasisCarryforwardCents)} of nondeductible basis.`,
    });
  }
  if (spouseForm8606 && spouseForm8606.taxableConversionCents > 0 && spouseForm8606.yearEndTraditionalIraValueCents > 0) {
    warnings.push({
      code: "SPOUSE_FORM_8606_PRO_RATA_TAXABLE_CONVERSION",
      message: `Spouse Form 8606 pro-rata rule made ${formatUsd(spouseForm8606.taxableConversionCents)} of the Roth conversion taxable due to year-end traditional IRA balance (${formatUsd(spouseForm8606.yearEndTraditionalIraValueCents)}). Carry forward ${formatUsd(spouseForm8606.remainingBasisCarryforwardCents)} of nondeductible basis.`,
    });
  }
  if (!includesSpouseWages && spouseInput) {
    warnings.push({
      code: "SPOUSE_FORM_8606_ON_NON_JOINT_RETURN",
      message: "Spouse Form 8606 applies only to a joint return. It was excluded from this calculation.",
    });
  }
  if (activeForms.length < form1099Rs.length) {
    warnings.push({
      code: "SPOUSE_FORM_1099R_ON_NON_JOINT_RETURN",
      message: "Spouse Form 1099-R records were excluded from this non-joint return. Check the recipients in Review & Fix.",
    });
  }
  if (earlyDistributionPenaltyCents > 0) {
    warnings.push({
      code: "FORM_1099R_EARLY_DISTRIBUTION_PENALTY",
      message: `Early retirement distribution without a reported exception triggered additional tax of ${formatUsd(earlyDistributionPenaltyCents)} (Form 5329 / Schedule 2 Line 8).`,
    });
  }

  return {
    ...(form8606 && { form8606 }),
    ...(spouseForm8606 && { spouseForm8606 }),
    ...(publicSafety402lEval.result && { publicSafety402l: publicSafety402lEval.result }),
    grossDistributions1099RCents,
    grossIraDistributionsCents,
    primaryTaxableIraDistributionCents,
    spouseTaxableIraDistributionCents,
    primaryQcdEligibleIraCents: primary.qcdEligibleIraCents,
    spouseQcdEligibleIraCents: spouse.qcdEligibleIraCents,
    taxableIraAndPensionCents,
    earlyDistributionTaxableCents,
    earlyDistributionPenaltyCents,
    earlyDistribution10PctBaseCents: earlyAtTenPercentCents,
    earlyDistribution25PctBaseCents: earlyAtTwentyFivePercentCents,
    fedWithheld1099RCents,
    warnings,
  };
}

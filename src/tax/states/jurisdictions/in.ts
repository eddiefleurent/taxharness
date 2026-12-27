import type { EngineWarning } from "../../core/engine-warning.js";
import { d } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FederalDependent, FilingStatus, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  exemptionCount,
  federalObligationCents,
  isJointSpouseReturn,
  seniorCount,
  stateLines,
  taxableAfter,
  w2LocalWithholdingForState,
} from "../brackets.js";
import { inElderlyCreditWarnings } from "../credit-advisory-warnings.js";
import { everyStateRefundSubtraction } from "../own-state-refund.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateModule } from "../types.js";
import { inCountyRateMillionths, inCountyTaxCents } from "./in-county-rates.js";

const IN_RATE: Record<TaxYear, number> = { 2022: 32_300, 2023: 31_500, 2024: 30_500, 2025: 30_000, 2026: 29_500 };

const IN_COUNTY_WARNING: EngineWarning = {
  code: "IN_COUNTY_INCOME_TAX_NOT_INCLUDED",
  message: 'Indiana county income tax is not included. Set inCounty (e.g. "Marion", "Hamilton") to calculate Form IT-40 line 9 county tax.',
};

const IN_DEPENDENT_CHILD_WARNING: EngineWarning = {
  code: "IN_ADDITIONAL_DEPENDENT_CHILD_EXEMPTION_NOT_INCLUDED",
  message:
    "Review Schedule IN-DEP for an additional exemption if an older dependent with incomplete relationship or student information is a qualifying child.",
};

const IN_CHILD_RELATIONSHIPS = new Set([
  "child",
  "son",
  "daughter",
  "stepchild",
  "stepson",
  "stepdaughter",
  "adoptedchild",
  "adoptedson",
  "adopteddaughter",
  "fosterchild",
  "fosterson",
  "fosterdaughter",
  "ward",
  "legalward",
]);

function inChildRelationshipEligible(dependent: FederalDependent): boolean {
  const details = dependent.eicDetails;
  const relationship = details?.relationship?.toLowerCase().replace(/[\s-]/g, "");
  if (relationship && !IN_CHILD_RELATIONSHIPS.has(relationship)) return false;
  if (relationship?.startsWith("foster") && details?.monthsInUs !== 12) return false;
  return true;
}

function inDependentAge(dependent: FederalDependent, taxYear: TaxYear): number | undefined {
  const birthYear = dependent.eicDetails?.birthYear;
  return dependent.age ?? (birthYear === undefined ? undefined : taxYear - birthYear);
}

function inChildExemption(dependent: FederalDependent, taxYear: TaxYear): boolean {
  if (!inChildRelationshipEligible(dependent)) return false;
  const age = inDependentAge(dependent, taxYear);
  if (age === undefined) return true;
  return age >= 0 && (age < 19 || (age < 24 && dependent.eicDetails?.studentUnder24 === true));
}

function inChildExemptionCents(dependent: FederalDependent, taxYear: TaxYear): number {
  if (!inChildExemption(dependent, taxYear)) return 0;
  const bornInTaxYear = taxYear >= 2023 && inDependentAge(dependent, taxYear) === 0;
  const adopted = dependent.adoptedInTaxYear === true || /^adopted/i.test(dependent.eicDetails?.relationship?.trim() ?? "");
  return sumSafeCents([bornInTaxYear ? d(3_000) : d(1_500), adopted ? d(3_000) : 0]);
}

function inHasUnresolvedStudent(dependent: FederalDependent, taxYear: TaxYear): boolean {
  if (dependent.eicDetails?.studentUnder24 !== undefined) return false;
  if (!inChildRelationshipEligible(dependent)) return false;
  const age = inDependentAge(dependent, taxYear);
  return age !== undefined && age >= 19 && age < 24;
}

const IN_SENIOR_LOW_INCOME_LIMIT: Record<FilingStatus, number> = { single: d(40_000), mfj: d(40_000), hoh: d(40_000), mfs: d(20_000) };

const IN_PROP_TAX_CAP: Record<FilingStatus, number> = { single: d(2_500), mfj: d(2_500), hoh: d(2_500), mfs: d(1_250) };

const IN_RENTER_DEDUCTION_CAP: Record<FilingStatus, number> = { single: d(3_000), mfj: d(3_000), hoh: d(3_000), mfs: d(1_500) };

const IN_PROP_TAX_WARNING: EngineWarning = {
  code: "IN_PROP_TAX_PRINCIPAL_RESIDENCE_CHECK",
  message:
    "Indiana homeowner property tax deduction used the federal Schedule A real-estate tax total; only taxes paid on an eligible Indiana principal residence qualify.",
};

export const IN_STATE_MODULE: StateModule<"IN"> = {
  code: "IN",
  calculate: (input, federal, math) => {
    const treasuryCents = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const ssSubtractionCents = math.line(federal.socialSecurityTaxableCents ?? 0);
    const obbbTipsOvertimeCents =
      input.taxYear === 2026 ? math.line(sumSafeCents([federal.tipDeductionCents ?? 0, federal.overtimeDeductionCents ?? 0])) : 0;
    const ptetAddbackCents = ptetAddbackForStateCents(input, "IN", math);
    const refund = everyStateRefundSubtraction(federal, math);
    const totalBaseCents = taxableAfter(
      sumSafeCents([federal.agiCents, ptetAddbackCents]),
      sumSafeCents([treasuryCents, refund.cents, ssSubtractionCents, obbbTipsOvertimeCents]),
    );
    const propertyTaxDeductionCents = math.line(
      Math.min(IN_PROP_TAX_CAP[input.filingStatus], Math.max(0, input.scheduleA?.realEstateTaxesCents ?? 0)),
    );
    const renterDeductionCents = math.line(Math.min(IN_RENTER_DEDUCTION_CAP[input.filingStatus], Math.max(0, input.inRentPaidCents ?? 0)));
    const seniors = seniorCount(input);
    const deps = input.federalDependentCredits?.dependents ?? [];
    const childExemptionCents = sumSafeCents(deps.map((dep) => inChildExemptionCents(dep, input.taxYear)));
    const lowIncomeSeniorCents = federal.agiCents < IN_SENIOR_LOW_INCOME_LIMIT[input.filingStatus] ? d(500) * seniors : 0;
    const blindCount = (input.primaryBlind === true ? 1 : 0) + (isJointSpouseReturn(input) && input.spouseBlind === true ? 1 : 0);
    const allowance = sumSafeCents([
      d(1_000) * exemptionCount(input),
      childExemptionCents,
      d(1_000) * (seniors + blindCount),
      lowIncomeSeniorCents,
    ]);
    const subtraction = math.line(
      sumSafeCents([
        treasuryCents,
        refund.cents,
        ssSubtractionCents,
        obbbTipsOvertimeCents,
        propertyTaxDeductionCents,
        renterDeductionCents,
        allowance,
      ]),
    );
    const taxableIncomeCents = taxableAfter(sumSafeCents([federal.agiCents, ptetAddbackCents]), subtraction);
    const rate = IN_RATE[input.taxYear];
    const grossTaxCents = computeFlatTaxCents(taxableIncomeCents, rate, input.roundingMode);
    const countyRate = input.inCounty ? inCountyRateMillionths(input.inCounty, input.taxYear) : undefined;
    const localTaxCents = input.inCounty
      ? inCountyTaxCents(input.inCounty, input.taxYear, taxableIncomeCents, input.roundingMode)
      : undefined;
    const grossCombinedCents = sumSafeCents([grossTaxCents, localTaxCents ?? 0]);
    const inEitcCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, 10n, 100n);
    const totalTaxCents = Math.max(0, sumSafeCents([grossCombinedCents, -inEitcCents]));
    const refundableCreditsCents = Math.max(0, sumSafeCents([inEitcCents, -grossCombinedCents]));
    const absorbedRefundableCreditsCents = Math.min(grossCombinedCents, inEitcCents);
    const rateLabel = `Indiana income tax (${(rate / 10_000).toFixed(2)}%)`;
    const countyLabel =
      input.inCounty && countyRate !== undefined
        ? `Indiana county tax (${input.inCounty}, ${(countyRate / 10_000).toFixed(4)}%)`
        : undefined;
    const hasUnresolvedStudent = deps.some((dep) => inHasUnresolvedStudent(dep, input.taxYear));
    const warnings: EngineWarning[] = input.inCounty ? [] : [IN_COUNTY_WARNING];
    if (hasUnresolvedStudent) warnings.push(IN_DEPENDENT_CHILD_WARNING);
    if (propertyTaxDeductionCents > 0) warnings.push(IN_PROP_TAX_WARNING);
    warnings.push(...inElderlyCreditWarnings(input, federal));
    const inLocalWhCents = w2LocalWithholdingForState(input, "IN", math);
    const resident = buildCalculatedStateResult(input, math, {
      code: "IN",
      formName: "IT-40",
      taxableIncomeCents,
      totalTaxCents,
      ...(localTaxCents !== undefined ? { localTaxCents } : {}),
      ...(localTaxCents !== undefined && inLocalWhCents > 0 ? { localWithholdingCents: inLocalWhCents } : {}),
      refundableCreditsCents,
      absorbedRefundableCreditsCents,
      warnings,
      lines: stateLines([
        ["1", "Federal AGI", federal.agiCents],
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Indiana PTET federal deduction add-back", ptetAddbackCents] as const] : []),
        ...(renterDeductionCents > 0 ? ([["Sch 2 1", "Renter's deduction", renterDeductionCents]] as const) : []),
        ...refund.rows,
        ["2", "Personal exemption and U.S. obligation subtraction", subtraction],
        ["3", "Indiana taxable income", taxableIncomeCents],
        ["4", rateLabel, localTaxCents !== undefined ? grossTaxCents : totalTaxCents],
        ...(localTaxCents !== undefined && countyLabel ? ([["9", countyLabel, localTaxCents]] as const) : []),
      ]),
    });
    return {
      ...resident,
      ostcEligibleTaxCents: math.line(grossTaxCents),
      ostcIncomeBaseCents: math.line(totalBaseCents),
      apportionment: {
        worldwideIncomeCents: () => totalBaseCents,
        ratioScale: 1_000n,
        calculate(entry, ratio, reciprocity) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const stateExempt = reciprocity?.exempt === true;
          const inSourceCents = stateExempt
            ? 0
            : entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.max(0, math.line(entry.stateSourceIncomeCents))
              : prorate(totalBaseCents);
          const inPropertyTaxDeductionCents = entry.residency === "part_year" ? propertyTaxDeductionCents : 0;
          const inRenterDeductionCents = entry.residency === "part_year" ? renterDeductionCents : 0;
          const proratedExemptionCents = stateExempt ? 0 : prorate(allowance);
          const inTaxableCents = stateExempt
            ? 0
            : taxableAfter(inSourceCents, sumSafeCents([inPropertyTaxDeductionCents, inRenterDeductionCents, proratedExemptionCents]));
          const inGrossTaxCents = stateExempt ? 0 : computeFlatTaxCents(inTaxableCents, rate, input.roundingMode);
          const effectiveCounty =
            entry.residency === "nonresident" ? input.inNonresidentWorkCounty : (input.inCounty ?? input.inNonresidentWorkCounty);
          const effectiveCountyRate = effectiveCounty ? inCountyRateMillionths(effectiveCounty, input.taxYear) : undefined;
          const hasStateOnlyReciprocity =
            entry.residency === "nonresident" &&
            reciprocity !== undefined &&
            !reciprocity.localExempt &&
            (reciprocity.exempt || reciprocity.exclusionCents > 0);
          const reciprocalLocalWagesCents = hasStateOnlyReciprocity ? Math.max(0, math.line(reciprocity.exclusionCents)) : 0;
          const inLocalTaxableCents = hasStateOnlyReciprocity ? sumSafeCents([inTaxableCents, reciprocalLocalWagesCents]) : inTaxableCents;
          const inLocalCents = effectiveCounty
            ? inCountyTaxCents(effectiveCounty, input.taxYear, inLocalTaxableCents, input.roundingMode)
            : 0;
          const effectiveCountyLabel =
            effectiveCounty && effectiveCountyRate !== undefined
              ? `Indiana county tax (${effectiveCounty}, ${(effectiveCountyRate / 10_000).toFixed(4)}%)`
              : undefined;
          const inCombinedCents = sumSafeCents([inGrossTaxCents, inLocalCents]);
          const inApportionedEitcCents = stateExempt ? 0 : prorate(inEitcCents);
          const inTaxCents = Math.max(0, sumSafeCents([inCombinedCents, -inApportionedEitcCents]));
          const inRefundableCreditsCents = Math.max(0, sumSafeCents([inApportionedEitcCents, -inCombinedCents]));
          const inAbsorbedRefundableCents = Math.min(inCombinedCents, inApportionedEitcCents);
          const excludeResidentWarningCodes = effectiveCounty ? (["IN_COUNTY_INCOME_TAX_NOT_INCLUDED"] as const) : undefined;
          if (stateExempt && effectiveCounty) {
            return {
              formName: "Form IT-40RNR",
              preservesReciprocityLines: true,
              taxableIncomeCents: 0,
              totalTaxCents: inTaxCents,
              ostcEligibleTaxCents: 0,
              ostcIncomeBaseCents: 0,
              localTaxCents: inLocalCents,
              ...(inLocalWhCents > 0 ? { localWithholdingCents: inLocalWhCents } : {}),
              ...(excludeResidentWarningCodes ? { excludeResidentWarningCodes } : {}),
              paymentLines: { withholding: "7", estimated: "Est", refund: "10", owed: "11" },
              lines: stateLines([
                ["1", "Gross income from Indiana principal place of employment", reciprocalLocalWagesCents],
                ["3", "Indiana county taxable income", inLocalTaxableCents],
                ["6", effectiveCountyLabel ?? "Indiana county tax", inLocalCents],
                ...(inLocalWhCents > 0 ? ([["8", "Indiana county tax withheld", inLocalWhCents]] as const) : []),
              ]),
            };
          }
          return {
            formName: "Form IT-40PNR (Schedule A)",
            taxableIncomeCents: inTaxableCents,
            totalTaxCents: inTaxCents,
            ostcEligibleTaxCents: inGrossTaxCents,
            ostcIncomeBaseCents: inSourceCents,
            localTaxCents: inLocalCents,
            ...(effectiveCounty && inLocalWhCents > 0 ? { localWithholdingCents: inLocalWhCents } : {}),
            ...(inRefundableCreditsCents > 0 ? { refundableCreditsCents: inRefundableCreditsCents } : {}),
            ...(inAbsorbedRefundableCents > 0 ? { absorbedRefundableCreditsCents: inAbsorbedRefundableCents } : {}),
            ...(excludeResidentWarningCodes ? { excludeResidentWarningCodes } : {}),
            paymentLines: { withholding: "14", estimated: "16", refund: "25", owed: "28" },
            lines: stateLines([
              ["Sch A 37A", "Total income (Column A)", totalBaseCents],
              ["Sch A 37B", "Indiana-source income (Column B)", inSourceCents],
              ...(inRenterDeductionCents > 0 ? ([["Sch C 1", "Renter's deduction", inRenterDeductionCents]] as const) : []),
              ...(inPropertyTaxDeductionCents > 0
                ? ([["Sch C 2", "Homeowner's residential property tax deduction", inPropertyTaxDeductionCents]] as const)
                : []),
              [
                "Sch D 4",
                `Prorated personal exemptions (ratio ${(Number(ratio.num) / Number(ratio.den)).toFixed(3)})`,
                proratedExemptionCents,
              ],
              ["7", "Indiana taxable income", inTaxableCents],
              ["8", rateLabel, effectiveCounty ? inGrossTaxCents : inTaxCents],
              ...(effectiveCounty && effectiveCountyLabel ? ([["9", effectiveCountyLabel, inLocalCents]] as const) : []),
            ]),
          };
        },
      },
    };
  },
};

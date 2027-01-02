import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { FilingStatus, StateResidency, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import { ONE, roundRatioToFourDecimals } from "../apportionment-ratio.js";
import {
  buildCalculatedStateResult,
  federalStandardDeductionCents,
  filerCount,
  isMfsMandatoryItemized,
  itemizableScheduleA,
  seniorCount,
  splitRefundableCredits,
  taxableAfter,
} from "../brackets.js";
import { daysInTaxYear, resolvePartYearResidentDays } from "../move-dates.js";
import { jointSpouseAgiPortionsCents, stateAgiCents, treasuryInterestCents } from "../northeast-helpers.js";
import { GENERIC_PAYMENT_LINES, proratedDeductionApportionment } from "../part-year-methods.js";
import { provisional2026WarningsIf } from "../provisional-params.js";
import { computeOutOfStatePtetAddback } from "../ptet-out-of-state.js";
import type { StateFederalContext, StateModule, StatutoryStateApportionment } from "../types.js";
import { dcEarnedIncomeCredit } from "./dc-eitc.js";
import { dcItemizedDeductionCents } from "./dc-itemized.js";
import { DC_BRACKET_TOPS, DC_TABLE_BAND_CENTS, dcTaxCents } from "./dc-tax-table.js";

const DC_BASIC_STANDARD: Record<FilingStatus, number> = { single: d(15_000), mfs: d(15_000), hoh: d(22_500), mfj: d(30_000) };

const DC_SENIOR_TIER: Record<FilingStatus, "unmarried" | "married"> = {
  single: "unmarried",
  hoh: "unmarried",
  mfj: "married",
  mfs: "married",
};

const DC_OWN_SENIOR_ADDITIONAL: Partial<Record<TaxYear, Record<"unmarried" | "married", number>>> = {
  2025: { married: d(1_600), unmarried: d(2_000) },
  2026: { married: d(1_650), unmarried: d(2_050) },
};

export const DC_FORM_NAME = "Form D-40";

function dcStandardDeductionCents(input: TaxReturnInput, federal: StateFederalContext): number {
  const seniorAdditional = DC_OWN_SENIOR_ADDITIONAL[input.taxYear];
  if (!seniorAdditional) return federalStandardDeductionCents(input, federal);
  const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
  return sumSafeCents([
    DC_BASIC_STANDARD[input.filingStatus],
    (seniorCount(input) + blindCount) * seniorAdditional[DC_SENIOR_TIER[input.filingStatus]],
  ]);
}

function dcResidentDayShare(input: TaxReturnInput, entry: StateResidency, ratio: Rational): Rational {
  const residentDays = resolvePartYearResidentDays(entry, input.taxYear);
  if (residentDays === undefined) return ratio;
  const allDays = daysInTaxYear(input.taxYear);
  return roundRatioToFourDecimals({ num: BigInt(Math.min(allDays, residentDays)), den: BigInt(allDays) });
}

function calculateDc(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const obbbSubtractionCents = input.taxYear >= 2026 ? Math.max(0, federal.obbbTotalDeductionCents ?? 0) : 0;
  const stateRefundCents = federal.taxableStateTaxRefundCents ?? 0;
  const unemploymentCents = federal.unemploymentCompensationCents ?? 0;
  const ptetOutOfState = computeOutOfStatePtetAddback(input, "DC", math);
  const ptetAddbackCents = ptetOutOfState.outOfStateAddbackCents;
  const spousePtetAddbackCents = ptetOutOfState.spouseOutOfStateAddbackCents;
  const baseAgiCents = Math.max(
    0,
    sumSafeCents([
      stateAgiCents(federal, math),
      -stateRefundCents,
      -(federal.socialSecurityTaxableCents ?? 0),
      -unemploymentCents,
      -obbbSubtractionCents,
    ]),
  );
  const agiCents = Math.max(
    0,
    sumSafeCents([
      stateAgiCents(federal, math),
      ptetAddbackCents,
      -stateRefundCents,
      -(federal.socialSecurityTaxableCents ?? 0),
      -unemploymentCents,
      -obbbSubtractionCents,
    ]),
  );
  const usingItemized =
    isMfsMandatoryItemized(input) || (federal.usedItemizedDeduction === true && Boolean(itemizableScheduleA(input, federal)));
  const deductionCents = usingItemized
    ? dcItemizedDeductionCents(input, agiCents, federal, math)
    : dcStandardDeductionCents(input, federal);
  const taxableCents = Math.max(0, sumSafeCents([agiCents, -deductionCents]));
  const taxOn = (amount: number) => dcTaxCents(amount, input.roundingMode);
  const portions = jointSpouseAgiPortionsCents(
    input,
    federal,
    agiCents,
    sumSafeCents([federal.spouseSocialSecurityTaxableCents ?? 0, -spousePtetAddbackCents]),
  );
  const taxBeforeCredits = (incomeCents: number, share: Rational) => {
    const scale = (cents: number) => math.applyRationalRate(cents, share.num, share.den);
    const jointCents = taxOn(taxableAfter(incomeCents, scale(deductionCents)));
    if (!portions || incomeCents <= 0 || agiCents <= 0) return jointCents;
    const pAgi = math.applyRationalRate(portions.primaryCents, BigInt(incomeCents), BigInt(agiCents));
    const sAgi = sumSafeCents([incomeCents, -pAgi]);
    const totalDeductionCents = scale(deductionCents);
    const clampDeduction = (cents: number) => Math.max(0, Math.min(totalDeductionCents, cents));
    const candidates = new Set<number>([
      0,
      totalDeductionCents,
      clampDeduction(pAgi),
      clampDeduction(sumSafeCents([totalDeductionCents, -sAgi])),
    ]);
    for (const topDollars of DC_BRACKET_TOPS) {
      const edgeCents = d(topDollars);
      candidates.add(clampDeduction(sumSafeCents([pAgi, -edgeCents])));
      candidates.add(clampDeduction(sumSafeCents([totalDeductionCents, -sAgi, edgeCents])));
    }
    const usefulDeduction = (cents: number) => clampDeduction(Math.min(pAgi, Math.max(sumSafeCents([totalDeductionCents, -sAgi]), cents)));
    for (const primaryDeductionCents of [...candidates]) {
      const primaryBandCents = taxableAfter(pAgi, primaryDeductionCents) % DC_TABLE_BAND_CENTS;
      const spouseBandCents = taxableAfter(sAgi, sumSafeCents([totalDeductionCents, -primaryDeductionCents])) % DC_TABLE_BAND_CENTS;
      candidates.add(usefulDeduction(sumSafeCents([primaryDeductionCents, primaryBandCents, d(1)])));
      candidates.add(usefulDeduction(sumSafeCents([primaryDeductionCents, -spouseBandCents, -d(1)])));
    }
    let splitCents = Number.POSITIVE_INFINITY;
    for (const primaryDeductionCents of candidates) {
      const combinedCents = sumSafeCents([
        taxOn(taxableAfter(pAgi, primaryDeductionCents)),
        taxOn(taxableAfter(sAgi, sumSafeCents([totalDeductionCents, -primaryDeductionCents]))),
      ]);
      splitCents = Math.min(splitCents, combinedCents);
    }
    return Math.min(jointCents, splitCents);
  };
  const beforeCreditCents = taxBeforeCredits(agiCents, ONE);
  const cdccBaseCents = federal.childAndDependentCareTentativeCreditCents ?? federal.childAndDependentCareCreditCents ?? 0;
  const uncappedCdccCents = math.applyRationalRate(cdccBaseCents, 32n, 100n);
  const cdccCents = Math.min(beforeCreditCents, uncappedCdccCents);
  const afterCdccCents = Math.max(0, sumSafeCents([beforeCreditCents, -cdccCents]));
  const eitc = dcEarnedIncomeCredit(input, federal, math);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(afterCdccCents, eitc.cents);
  const resident = buildCalculatedStateResult(input, math, {
    code: "DC",
    formName: DC_FORM_NAME,
    taxableIncomeCents: taxableCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    warnings: [...provisional2026WarningsIf(input.taxYear, !usingItemized, "DC_STANDARD_DEDUCTION_2026_ESTIMATE"), ...eitc.warnings],
    lines: [
      { line: "1", label: "District of Columbia AGI", amountCents: agiCents },
      ...(ptetAddbackCents > 0
        ? [
            {
              line: "PTET-OOS-ADD",
              label: "District of Columbia out-of-state PTET federal deduction add-back",
              amountCents: ptetAddbackCents,
            },
          ]
        : []),
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryInterestCents(federal, math) },
      ...(stateRefundCents > 0
        ? [{ line: "9", label: "Taxable state income tax refunds subtraction", amountCents: stateRefundCents }]
        : []),
      ...(unemploymentCents > 0
        ? [{ line: "13", label: "Unemployment insurance benefits subtraction", amountCents: unemploymentCents }]
        : []),
      ...(obbbSubtractionCents > 0
        ? [
            {
              line: "1a",
              label: "Federal Schedule 1-A deductions subtraction (D.C. Code §47-1803.04(e))",
              amountCents: obbbSubtractionCents,
            },
          ]
        : []),
      {
        line: "2",
        label: usingItemized ? "District of Columbia itemized deduction" : "District of Columbia standard deduction",
        amountCents: deductionCents,
      },
      { line: "3", label: "District of Columbia taxable income", amountCents: taxableCents },
      { line: "22", label: "DC child and dependent care credit (32%)", amountCents: cdccCents },
      { line: "27", label: eitc.label, amountCents: eitc.cents },
      { line: "4", label: "District of Columbia income tax", amountCents: taxCents },
    ],
  });
  const partYear = proratedDeductionApportionment(
    {
      code: "DC",
      formName: "Form D-40 (Part-Year)",
      totalIncomeCents: agiCents,
      deductionCents,
      deductionShare: (entry, ratio) => dcResidentDayShare(input, entry, ratio),
      creditShare: (entry, ratio) => dcResidentDayShare(input, entry, ratio),
      creditBasis: "the share of days in DC, while Form D-2441 uses the care expenses paid while a DC resident",
      taxBeforeCredits: (_taxable, _prorate, incomeCents, share) => taxBeforeCredits(incomeCents, share),
      credits: { nonrefundableCents: uncappedCdccCents, refundableCents: eitc.cents },
      lines: { income: "Line 8", deduction: "Deductions", taxable: "Taxable", tax: "Tax" },
    },
    math,
  );
  const dcSourcedIncomeCents = (entry: StateResidency): number | undefined => {
    if (entry.residency !== "part_year" || entry.stateSourceIncomeCents === undefined) return undefined;
    return ptetAddbackCents > 0 ? sumSafeCents([math.line(entry.stateSourceIncomeCents), ptetAddbackCents]) : entry.stateSourceIncomeCents;
  };
  return {
    ...resident,
    apportionment: {
      ...partYear,
      sourcedIncomeCents: dcSourcedIncomeCents,
      calculate: (entry: StateResidency, ratio: Rational): StatutoryStateApportionment => {
        if (entry.residency === "nonresident") return dcNonresidentReturn();
        const enteredSource = entry.apportionmentRatio === undefined ? entry.stateSourceIncomeCents : undefined;
        const adjustedEntry =
          enteredSource !== undefined && ptetAddbackCents > 0
            ? { ...entry, stateSourceIncomeCents: sumSafeCents([math.line(enteredSource), ptetAddbackCents]) }
            : entry;
        const calculated = partYear.calculate(adjustedEntry, ratio);
        if (ptetAddbackCents <= 0) return calculated;
        const incomeCents = calculated.lines.find((row) => row.line === "Line 8")?.amountCents ?? 0;
        const baseIncomeCents =
          enteredSource !== undefined ? Math.max(0, math.line(enteredSource)) : math.applyRationalRate(baseAgiCents, ratio.num, ratio.den);
        const includedAddbackCents = Math.min(ptetAddbackCents, Math.max(0, sumSafeCents([incomeCents, -baseIncomeCents])));
        const line8Idx = calculated.lines.findIndex((row) => row.line === "Line 8");
        const ptetLine =
          includedAddbackCents > 0
            ? [
                {
                  line: "PTET-OOS-ADD",
                  label: "District of Columbia out-of-state PTET federal deduction add-back",
                  amountCents: includedAddbackCents,
                },
              ]
            : [];
        const lines =
          line8Idx >= 0
            ? [...calculated.lines.slice(0, line8Idx + 1), ...ptetLine, ...calculated.lines.slice(line8Idx + 1)]
            : [...ptetLine, ...calculated.lines];
        return {
          ...calculated,
          ...(enteredSource !== undefined ? { ostcIncomeBaseCents: incomeCents } : {}),
          ptetAddbackCents: includedAddbackCents,
          lines,
        };
      },
    },
  };
}

function dcNonresidentReturn(): StatutoryStateApportionment {
  return {
    formName: "Form D-40B (Nonresident Refund Request)",
    taxableIncomeCents: 0,
    totalTaxCents: 0,
    paymentLines: GENERIC_PAYMENT_LINES,
    warnings: [
      {
        code: "DC_NONRESIDENT_NOT_TAXABLE",
        message: "DC does not tax nonresidents' income; request a refund of any DC withholding on Form D-40B.",
      },
    ],
    excludeResidentWarningCodes: ["DC_CHILDLESS_EITC_2026_ESTIMATE"],
    lines: [],
  };
}

export const DC_STATE_MODULE: StateModule<"DC"> = { code: "DC", calculate: calculateDc };

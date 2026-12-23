import { d, includedSsa1099s, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput, TaxYear } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeFlatTaxCents,
  federalObligationCents,
  federalSaltCapCents,
  federalStandardDeductionCents,
  isJointSpouseReturn,
  stateLines,
  taxableAfter,
} from "../brackets.js";
import { isQss } from "../joint-spouse.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { ptetAddbackForStateCents } from "../ptet-settlement.js";
import type { StateFederalContext, StateModule } from "../types.js";
import { coMuniAmtOverlap, evaluateCoAmt } from "./co-amt.js";
import {
  coChildCounts,
  coChildCredits2025Cents,
  coFamilyAffordabilityCreditCents,
  coRegularChildCredit2022To2024Cents,
} from "./co-child-credits.js";

const CO_RATE: Record<TaxYear, number> = { 2022: 44_000, 2023: 44_000, 2024: 42_500, 2025: 44_000, 2026: 44_000 };

const CO_EITC_PERCENT: Record<TaxYear, bigint> = { 2022: 20n, 2023: 50n, 2024: 50n, 2025: 50n, 2026: 25n };

const CO_DEDUCTION_LIMIT: Record<FilingStatus, readonly [number, number, number]> = {
  single: [30_000, 12_000, 1_000],
  hoh: [30_000, 12_000, 1_000],
  mfs: [30_000, 12_000, 1_000],
  mfj: [60_000, 16_000, 2_000],
};

function coRegularChildCredit2026Cents(agiCents: number, filingStatus: FilingStatus, under6Count: number): number {
  if (under6Count <= 0) return 0;
  const agiDollars = Math.floor((agiCents + 50) / 100);
  const bands: readonly (readonly [number, number])[] =
    filingStatus === "mfj"
      ? [
          [37_000, 1_200],
          [62_000, 600],
          [89_000, 200],
        ]
      : [
          [27_000, 1_200],
          [52_000, 600],
          [79_000, 200],
        ];
  return d((bands.find(([maxDollars]) => agiDollars <= maxDollars)?.[1] ?? 0) * under6Count);
}

function coSpouseSsExclusionCents(taxableCents: number, is65Plus: boolean, is55Plus: boolean, unlimited55To64: boolean): number {
  if (taxableCents <= 0) return 0;
  if (is65Plus) return taxableCents;
  if (is55Plus) return unlimited55To64 ? taxableCents : Math.min(taxableCents, d(20_000));
  return 0;
}

const CO_TABOR_BANDS: Partial<Record<TaxYear, readonly (readonly [maxModifiedAgiDollars: number, perPersonDollars: number])[]>> = {
  2022: [
    [48_000, 153],
    [95_000, 208],
    [151_000, 234],
    [209_000, 285],
    [268_000, 300],
    [Number.POSITIVE_INFINITY, 486],
  ],
  2024: [
    [53_000, 177],
    [105_000, 240],
    [166_000, 277],
    [233_000, 323],
    [302_000, 350],
    [Number.POSITIVE_INFINITY, 565],
  ],
  2025: [
    [52_000, 19],
    [105_000, 25],
    [168_000, 29],
    [233_000, 35],
    [299_000, 37],
    [Number.POSITIVE_INFINITY, 59],
  ],
};

const CO_TABOR_FLAT_2023_CENTS = d(800);

function coTaborPersonEligible(age: number | undefined, hasEmploymentIncome: boolean, hasTaxLiability: boolean): boolean {
  const ageEligible = age !== undefined && age >= 19;
  return ageEligible || hasEmploymentIncome || hasTaxLiability;
}

function coTaborRefundCents(
  input: TaxReturnInput,
  federalAgiCents: number,
  grossSsBenefitsCents: number,
  ssTaxableCents: number,
  grossTaxCents: number,
): number {
  const bands = CO_TABOR_BANDS[input.taxYear];
  const flatCents = input.taxYear === 2023 ? CO_TABOR_FLAT_2023_CENTS : 0;
  if (!bands && !flatCents) return 0;
  const excludedSsCents = Math.max(0, sumSafeCents([grossSsBenefitsCents, -ssTaxableCents]));
  const modifiedAgiDollars = Math.floor(sumSafeCents([federalAgiCents, excludedSsCents]) / 100 + 0.5);
  const perPersonCents = flatCents > 0 ? flatCents : d(bands?.find(([maxDollars]) => modifiedAgiDollars <= maxDollars)?.[1] ?? 0);
  if (perPersonCents <= 0) return 0;
  const hasTaxLiability = grossTaxCents > 0;
  const primaryEmployed =
    input.w2s.some((w2) => w2.owner === "primary" && w2.box1WagesCents > 0) ||
    ((input.scheduleCOwner ?? "primary") === "primary" && (input.scheduleCNetProfitCents ?? 0) > 0);
  const spouseEmployed =
    input.w2s.some((w2) => w2.owner === "spouse" && w2.box1WagesCents > 0) ||
    (input.scheduleCOwner === "spouse" && (input.scheduleCNetProfitCents ?? 0) > 0);
  const primaryEligible = coTaborPersonEligible(input.primaryAge, primaryEmployed, hasTaxLiability);
  const spouseEligible = isJointSpouseReturn(input) && coTaborPersonEligible(input.spouseAge, spouseEmployed, hasTaxLiability);
  const eligibleCount = (primaryEligible ? 1 : 0) + (spouseEligible ? 1 : 0);
  return eligibleCount * perPersonCents;
}

function coSocialSecuritySubtractionCents(
  input: TaxReturnInput,
  ssTaxableCents: number,
  federalAgiCents: number,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
): readonly [number, number] {
  if (ssTaxableCents <= 0) return [0, 0] as const;
  const isJoint = isJointSpouseReturn(input);
  const agiLimitCents = isJoint ? d(95_000) : d(75_000);
  const unlimited55To64 = input.taxYear >= 2025 && federalAgiCents <= agiLimitCents;
  const ssa1099s = includedSsa1099s(input.ssa1099s, isJoint);
  const primaryGross = Math.max(
    0,
    sumSafeCents(ssa1099s.filter((s) => (s.recipient ?? "primary") === "primary").map((s) => s.box5NetBenefitsCents)),
  );
  const spouseGross = Math.max(0, sumSafeCents(ssa1099s.filter((s) => s.recipient === "spouse").map((s) => s.box5NetBenefitsCents)));
  const totalGross = isJoint ? sumSafeCents([primaryGross, spouseGross]) : primaryGross;
  const primaryTaxable = totalGross > 0 ? applyRationalRate(ssTaxableCents, BigInt(primaryGross), BigInt(totalGross)) : ssTaxableCents;
  const spouseTaxable = totalGross > 0 ? sumSafeCents([ssTaxableCents, -primaryTaxable]) : 0;
  const primaryExempt = coSpouseSsExclusionCents(
    primaryTaxable,
    isPrimaryAtLeastAge(input, 65),
    isPrimaryAtLeastAge(input, 55),
    unlimited55To64,
  );
  const spouseExempt = isJoint
    ? coSpouseSsExclusionCents(spouseTaxable, isSpouseAtLeastAge(input, 65), isSpouseAtLeastAge(input, 55), unlimited55To64)
    : 0;
  const cappedPrimary = Math.min(primaryTaxable, primaryExempt);
  const cappedSpouse = Math.min(spouseTaxable, spouseExempt);
  return [cappedPrimary, cappedSpouse] as const;
}

function coPensionSubtractionForOwner(
  qualifyingIncomeCents: number,
  ssSubtractionCents: number,
  is65Plus: boolean,
  is55Plus: boolean,
): number {
  if (qualifyingIncomeCents <= 0) return 0;
  const capCents = is65Plus ? d(24_000) : is55Plus ? d(20_000) : 0;
  if (capCents <= 0) return 0;
  return Math.min(qualifyingIncomeCents, Math.max(0, sumSafeCents([capCents, -ssSubtractionCents])));
}

function coCdccCreditCents(
  input: TaxReturnInput,
  federal: StateFederalContext,
  applyRationalRate: (baseCents: number, num: bigint, den: bigint) => number,
): number {
  if (input.filingStatus === "mfs") return 0;
  const claimedCents = federal.childAndDependentCareCreditCents ?? 0;
  if (input.taxYear >= 2026) {
    if (federal.agiCents > d(60_000)) return 0;
    return applyRationalRate(federal.childAndDependentCareTentativeCreditCents ?? claimedCents, 70n, 100n);
  }
  if (claimedCents > 0) {
    return federal.agiCents <= d(60_000) ? applyRationalRate(claimedCents, 50n, 100n) : 0;
  }
  if (federal.agiCents > d(25_000)) return 0;
  const dependents = input.federalDependentCredits?.dependents ?? [];
  const kidsUnder13 = dependents.filter((dep) => {
    const age = dep.age ?? (dep.eicDetails?.birthYear === undefined ? undefined : input.taxYear - dep.eicDetails.birthYear);
    return age !== undefined && age < 13;
  }).length;
  const qualifyingCount = dependents.length > 0 ? kidsUnder13 : (input.dependentCareQualifyingPersons ?? 0);
  if (qualifyingCount <= 0) return 0;
  const earnedByOwner = (["primary", "spouse"] as const).map((owner) =>
    sumSafeCents(input.w2s.filter((w2) => w2.owner === owner).map((w2) => w2.box1WagesCents)),
  );
  const earnedLimitCents = isJointSpouseReturn(input) ? Math.min(earnedByOwner[0] ?? 0, earnedByOwner[1] ?? 0) : (earnedByOwner[0] ?? 0);
  const baseCents = Math.min(input.dependentCareExpensesCents ?? 0, Math.max(0, earnedLimitCents));
  const tentativeCents = applyRationalRate(baseCents, 25n, 100n);
  return Math.min(tentativeCents, d(qualifyingCount >= 2 ? 1_000 : 500));
}

export const CO_STATE_MODULE: StateModule<"CO"> = {
  code: "CO",
  calculate: (input, federal, math) => {
    const subtraction = math.line(federalObligationCents(input, federal.usTreasuryDividendCents, math));
    const [primarySsSubtractionCents, spouseSsSubtractionCents] = coSocialSecuritySubtractionCents(
      input,
      federal.socialSecurityTaxableCents ?? 0,
      federal.agiCents,
      math.applyRationalRate,
    );
    const ssSubtractionCents = math.line(sumSafeCents([primarySsSubtractionCents, spouseSsSubtractionCents]));
    const primaryPensionIncomeCents = sumSafeCents([
      federal.primaryTaxableNonIraPensionCents ?? 0,
      federal.primaryTaxableIraDistributionCents ?? 0,
    ]);
    const spousePensionIncomeCents = sumSafeCents([
      federal.spouseTaxableNonIraPensionCents ?? 0,
      federal.spouseTaxableIraDistributionCents ?? 0,
    ]);
    const pensionSubtractionCents = math.line(
      sumSafeCents([
        coPensionSubtractionForOwner(
          primaryPensionIncomeCents,
          primarySsSubtractionCents,
          isPrimaryAtLeastAge(input, 65),
          isPrimaryAtLeastAge(input, 55),
        ),
        isJointSpouseReturn(input)
          ? coPensionSubtractionForOwner(
              spousePensionIncomeCents,
              spouseSsSubtractionCents,
              isSpouseAtLeastAge(input, 65),
              isSpouseAtLeastAge(input, 55),
            )
          : 0,
      ]),
    );
    const totalSubtractionCents = sumSafeCents([subtraction, ssSubtractionCents, pensionSubtractionCents]);
    const muni = stateMuniInterestSummary(input, "CO", math);
    const ptetAddbackCents = ptetAddbackForStateCents(input, "CO", math);
    const modifiedFederalAgiCents = taxableAfter(
      sumSafeCents([federal.agiCents, ptetAddbackCents, muni.outOfStateMuniInterestCents]),
      totalSubtractionCents,
    );
    const overtimeAddbackCents = input.taxYear >= 2026 ? (federal.overtimeDeductionCents ?? 0) : 0;
    const stateIncomeTaxAddbackCents =
      federal.usedItemizedDeduction === true && input.scheduleA
        ? (() => {
            const incomeTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalTaxesCents));
            const salesTaxCents = math.line(Math.max(0, input.scheduleA.stateAndLocalGeneralSalesTaxCents ?? 0));
            if (salesTaxCents > incomeTaxCents || incomeTaxCents <= 0) return 0;
            const realEstateCents = math.line(Math.max(0, input.scheduleA.realEstateTaxesCents ?? 0));
            const personalPropertyCents = math.line(Math.max(0, input.scheduleA.personalPropertyTaxesCents ?? 0));
            const totalSaltCents = sumSafeCents([incomeTaxCents, realEstateCents, personalPropertyCents]);
            const cappedSaltCents = Math.min(totalSaltCents, federalSaltCapCents(input, federal.agiCents, math));
            const statePortionCents = Math.max(0, sumSafeCents([cappedSaltCents, -realEstateCents, -personalPropertyCents]));
            const standardCents = federalStandardDeductionCents(input, federal);
            const excessOverStandardCents = Math.max(0, sumSafeCents([federal.deductionCents, -standardCents]));
            return Math.min(statePortionCents, excessOverStandardCents);
          })()
        : 0;
    const deductionLimit =
      CO_DEDUCTION_LIMIT[isQss(input) ? "single" : input.filingStatus][input.taxYear === 2022 ? 0 : input.taxYear < 2026 ? 1 : 2];
    const deductionAddbackCents =
      federal.agiCents >= d(input.taxYear === 2022 ? 400_000 : 300_000) && (input.taxYear !== 2022 || federal.usedItemizedDeduction)
        ? Math.max(0, sumSafeCents([federal.deductionCents, -d(deductionLimit), -stateIncomeTaxAddbackCents]))
        : 0;
    const federalBaseCents =
      overtimeAddbackCents > 0 ||
      deductionAddbackCents > 0 ||
      stateIncomeTaxAddbackCents > 0 ||
      ptetAddbackCents > 0 ||
      muni.outOfStateMuniInterestCents > 0
        ? (federal.taxableIncomeBeforeFloorCents ?? federal.taxableIncomeCents)
        : federal.taxableIncomeCents;
    const taxableIncomeCents = taxableAfter(
      sumSafeCents([
        federalBaseCents,
        overtimeAddbackCents,
        deductionAddbackCents,
        stateIncomeTaxAddbackCents,
        ptetAddbackCents,
        muni.outOfStateMuniInterestCents,
      ]),
      totalSubtractionCents,
    );
    const rate = CO_RATE[input.taxYear];
    const grossTaxCents = computeFlatTaxCents(taxableIncomeCents, rate, input.roundingMode);
    const muniAmtOverlapCents = coMuniAmtOverlap(input, federal.form6251?.privateActivityBondInterestCents ?? 0, math);
    const coAmtAdditionsCents = sumSafeCents([
      overtimeAddbackCents,
      ptetAddbackCents,
      muni.outOfStateMuniInterestCents,
      -Math.min(muniAmtOverlapCents, muni.outOfStateMuniInterestCents),
    ]);
    const coAmt = evaluateCoAmt(federal, coAmtAdditionsCents, totalSubtractionCents, grossTaxCents, math);
    const totalGrossTaxCents = sumSafeCents([grossTaxCents, coAmt.amtCents]);
    const coEitcCents = math.applyRationalRate(federal.earnedIncomeCreditCents ?? 0, CO_EITC_PERCENT[input.taxYear], 100n);
    const ctcFilingStatus = isQss(input) ? "single" : input.filingStatus;
    const childCounts = coChildCounts(input);
    const table2025 = input.taxYear === 2025 ? coChildCredits2025Cents(federal.agiCents, ctcFilingStatus, childCounts) : undefined;
    const coCtcCents =
      table2025?.regularCents ??
      (input.taxYear === 2026
        ? coRegularChildCredit2026Cents(federal.agiCents, ctcFilingStatus, childCounts.under6)
        : coRegularChildCredit2022To2024Cents(input, federal, ctcFilingStatus, childCounts, math));
    const coFatcCents =
      table2025?.familyAffordabilityCents ??
      math.line(coFamilyAffordabilityCreditCents(federal.agiCents, input.taxYear, ctcFilingStatus, childCounts));
    const grossSsBenefitsCents = sumSafeCents(
      includedSsa1099s(input.ssa1099s, isJointSpouseReturn(input)).map((ssa) => ssa.box5NetBenefitsCents),
    );
    const taborRefundCents = coTaborRefundCents(
      input,
      federal.agiCents,
      grossSsBenefitsCents,
      federal.socialSecurityTaxableCents ?? 0,
      totalGrossTaxCents,
    );
    const coCdccCents = coCdccCreditCents(input, federal, math.applyRationalRate);
    const refundableCreditsCents = sumSafeCents([coEitcCents, coCtcCents, coFatcCents, taborRefundCents, coCdccCents]);
    const resident = buildCalculatedStateResult(input, math, {
      code: "CO",
      formName: "DR 0104",
      taxableIncomeCents,
      totalTaxCents: totalGrossTaxCents,
      refundableCreditsCents,
      ...(muni.muniInterestWarnings.length > 0 ? { warnings: muni.muniInterestWarnings } : {}),
      lines: stateLines([
        ["1", "Federal taxable income", federal.taxableIncomeCents],
        ...(muni.outOfStateMuniInterestCents > 0
          ? [["MUNI-ADD", "Colorado taxable out-of-state municipal bond interest", muni.outOfStateMuniInterestCents] as const]
          : []),
        ["2", "U.S. obligation interest subtraction", subtraction],
        ...(ssSubtractionCents > 0 ? [["2a", "Colorado Social Security subtraction", ssSubtractionCents] as const] : []),
        ...(pensionSubtractionCents > 0
          ? [["DR 0104AD 4/6", "Colorado pension and annuity subtraction", pensionSubtractionCents] as const]
          : []),
        ...(stateIncomeTaxAddbackCents > 0
          ? [["DR 0104AD-SIT", "Colorado state income tax addback", stateIncomeTaxAddbackCents] as const]
          : []),
        ...(overtimeAddbackCents > 0 ? [["DR 0104AD", "Overtime deduction addback", overtimeAddbackCents] as const] : []),
        ...(deductionAddbackCents > 0 ? [["DR 0104AD-DED", "Federal deduction addback", deductionAddbackCents] as const] : []),
        ...(ptetAddbackCents > 0 ? [["PTET-ADD", "Colorado PTET federal deduction add-back", ptetAddbackCents] as const] : []),
        ["3", "Colorado taxable income", taxableIncomeCents],
        ...(coAmt.amtCents > 0 ? [["DR 0104AMT", "Colorado alternative minimum tax", coAmt.amtCents] as const] : []),
        ...(coEitcCents > 0 ? [["31", "Colorado earned income tax credit", coEitcCents] as const] : []),
        ...(coCtcCents > 0 ? [["CN 4", "Colorado child tax credit (regular)", coCtcCents] as const] : []),
        ...(coFatcCents > 0 ? [["32", "Colorado family affordability tax credit", coFatcCents] as const] : []),
        ...(taborRefundCents > 0 ? [["32b", "Colorado TABOR state sales tax refund", taborRefundCents] as const] : []),
        ...(coCdccCents > 0 ? [["DR 0347", "Colorado child and dependent care expenses credit", coCdccCents] as const] : []),
        ["4", `Colorado income tax (${(rate / 10_000).toFixed(2)}%)`, Math.max(0, totalGrossTaxCents - refundableCreditsCents)],
      ]),
    });
    return {
      ...resident,
      apportionment: {
        worldwideIncomeCents: () => modifiedFederalAgiCents,
        ratioScale: 10_000n,
        calculate(entry, ratio) {
          const prorate = (amount: number) => math.applyRationalRate(amount, ratio.num, ratio.den);
          const coAgi =
            entry.apportionmentRatio === undefined && entry.stateSourceIncomeCents !== undefined
              ? Math.min(modifiedFederalAgiCents, Math.max(0, math.line(entry.stateSourceIncomeCents)))
              : prorate(modifiedFederalAgiCents);
          const apportionedTaxableCents = prorate(taxableIncomeCents);
          const normalTax = prorate(grossTaxCents);
          const { amount: amt, warnings } = coAmt.apportioned(entry.coSourceModifiedAmtiCents, normalTax, coAgi);
          const apportionedTotalTaxCents = sumSafeCents([normalTax, amt]);
          const isNonresident = entry.residency === "nonresident";
          const apportionedEitcCents = isNonresident ? 0 : math.line(math.applyRationalRate(coEitcCents, ratio.num, ratio.den));
          const apportionedChildCents = isNonresident
            ? 0
            : math.line(math.applyRationalRate(sumSafeCents([coCtcCents, coFatcCents, coCdccCents]), ratio.num, ratio.den));
          const apportionedRefundableCents = sumSafeCents([apportionedEitcCents, apportionedChildCents]);
          return {
            formName: "Form DR 0104PN",
            warnings,
            taxableIncomeCents: apportionedTaxableCents,
            totalTaxCents: apportionedTotalTaxCents,
            ...(apportionedRefundableCents > 0 ? { refundableCreditsCents: apportionedRefundableCents } : {}),
            paymentLines: { withholding: "11", estimated: "12", refund: "24", owed: "23" },
            lines: stateLines([
              ["PN 11", "Colorado subtractions from adjusted gross income", totalSubtractionCents],
              ["PN 12", "Full-year Colorado taxable income", taxableIncomeCents],
              ["PN 32", "Modified federal adjusted gross income", modifiedFederalAgiCents],
              ["PN 33", "Modified Colorado adjusted gross income", coAgi],
              ["PN 35", "Colorado tax on total taxable income", grossTaxCents],
              ["PN 36", `Apportioned Colorado tax (${((Number(ratio.num) * 100) / Number(ratio.den)).toFixed(2)}%)`, normalTax],
              ...(amt > 0 ? [["DR 0104AMT", "Apportioned Colorado alternative minimum tax", amt] as const] : []),
              ...(apportionedEitcCents > 0 ? [["DR 0104CR 6", "Colorado earned income tax credit", apportionedEitcCents] as const] : []),
              ...(apportionedChildCents > 0 ? [["DR 0104CN 13", "Colorado child tax credits", apportionedChildCents] as const] : []),
            ]),
          };
        },
      },
    };
  },
};

import type { EngineWarning } from "../../core/engine-warning.js";
import { isIraDistribution, taxableAmountFor1099R } from "../../core/form-1099r-helpers.js";
import { d, isPrimaryAtLeastAge, isSpouseAtLeastAge } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { FilingStatus, TaxReturnInput } from "../../core/schemas.js";
import {
  buildCalculatedStateResult,
  computeProgressiveTaxCents,
  federalSaltCapCents,
  filerCount,
  isQss,
  optionalScheduleA,
  resolveStateDeduction,
  seniorCount,
  splitRefundableCredits,
  stateItemizedDeductionCents,
  stateLines,
} from "../brackets.js";
import { stateMuniInterestSummary } from "../muni-interest.js";
import { dependentCount, exemptionCount, jointSpouseAgiPortionsCents, stateAgiCents, treasuryInterestCents } from "../northeast-helpers.js";
import { ownStateRefundCents, stateRefundSubtraction } from "../own-state-refund.js";
import { proratedDeductionApportionment } from "../part-year-methods.js";
import type { StateFederalContext, StateModule } from "../types.js";

const DE_RATES = [0, 22_000, 39_000, 48_000, 52_000, 55_500, 66_000];
const DE_TOPS = [2_000, 5_000, 10_000, 20_000, 25_000, 60_000];

const DE_STANDARD: Record<FilingStatus, number> = { single: 325_000, hoh: 325_000, mfs: 325_000, mfj: 650_000 };

export const DE_PERSONAL_CREDIT_CENTS = 11_000;
export const DE_FORM_NAME = "Form PIT-RES";

const DE_LOCAL_INCOME_TAX_WARNING: EngineWarning = {
  code: "DE_LOCAL_INCOME_TAX",
  message:
    "Delaware local wage taxes (such as the City of Wilmington earned income tax) are not included. Review any applicable local return separately.",
};

const DE_PYNR_SEPARATE_TAX_WARNING: EngineWarning = {
  code: "DE_PYNR_SEPARATE_TAX_ELECTION",
  message:
    "Delaware tax uses separate computation for spouses who file a joint federal return. Form PIT-NON has no combined status: file two Filing Status 3 returns. The estimate applies one household proration decimal; recompute each spouse's own decimal before filing.",
};

function allocatePart(total: number, part: number, whole: number, math: LineMath) {
  return part === 0 || whole <= 0 ? 0 : part === whole ? total : math.roundRational(BigInt(total) * BigInt(part), BigInt(whole));
}

function splitOwnerRetirement(
  fedTotalCents: number,
  ownedNonCode1Raw: number,
  unownedNonCode1Raw: number,
  code1Raw: number,
  math: LineMath,
) {
  if (fedTotalCents <= 0) return { owned: 0, unowned: 0, code1: 0 };
  const rawTotal = sumSafeCents([ownedNonCode1Raw, unownedNonCode1Raw, code1Raw]);
  if (rawTotal <= 0) return { owned: fedTotalCents, unowned: 0, code1: 0 };
  if (fedTotalCents >= rawTotal) {
    const code1 = Math.min(fedTotalCents, code1Raw);
    const afterCode1 = sumSafeCents([fedTotalCents, -code1]);
    const unowned = Math.min(afterCode1, unownedNonCode1Raw);
    return { owned: sumSafeCents([afterCode1, -unowned]), unowned, code1 };
  }
  const code1 = allocatePart(fedTotalCents, code1Raw, rawTotal, math);
  const afterCode1 = Math.max(0, sumSafeCents([fedTotalCents, -code1]));
  const nonCode1Raw = sumSafeCents([ownedNonCode1Raw, unownedNonCode1Raw]);
  if (nonCode1Raw <= 0) return { owned: 0, unowned: 0, code1 };
  const owned = allocatePart(afterCode1, ownedNonCode1Raw, nonCode1Raw, math);
  return { owned, unowned: sumSafeCents([afterCode1, -owned]), code1 };
}

function deTaxableRetirementByOwner(input: TaxReturnInput, federal: StateFederalContext, joint: boolean, math: LineMath) {
  const activeForms = joint ? input.form1099Rs : input.form1099Rs.filter((r) => r.owner !== "spouse");
  const sumRaw = (pred: (r: TaxReturnInput["form1099Rs"][number]) => boolean) =>
    sumSafeCents(activeForms.filter(pred).map((r) => taxableAmountFor1099R(r)));
  const totalRetFed = Math.max(0, federal.taxableIraAndPensionCents ?? 0);
  let pNonIraFed = Math.max(0, federal.primaryTaxableNonIraPensionCents ?? 0);
  let sNonIraFed = joint ? Math.max(0, federal.spouseTaxableNonIraPensionCents ?? 0) : 0;
  let pIraFed = Math.max(0, federal.primaryTaxableIraDistributionCents ?? 0);
  let sIraFed = joint ? Math.max(0, federal.spouseTaxableIraDistributionCents ?? 0) : 0;
  const pAndUConvFed = Math.max(0, federal.primaryTaxableRothConversionCents ?? 0);
  const sConvFed = joint ? Math.max(0, federal.spouseTaxableRothConversionCents ?? 0) : 0;
  const nonConvSum = sumSafeCents([pNonIraFed, sNonIraFed, pIraFed, sIraFed]);
  const nonConvTarget = Math.max(0, sumSafeCents([totalRetFed, -pAndUConvFed, -sConvFed]));
  if (nonConvTarget < nonConvSum && nonConvSum > 0) {
    const scalePair = (a: number, b: number, target: number) => {
      const bScaled = allocatePart(target, b, sumSafeCents([a, b]), math);
      return [sumSafeCents([target, -bScaled]), bScaled] as const;
    };
    const nonIraTarget = Math.min(sumSafeCents([pNonIraFed, sNonIraFed]), Math.max(0, sumSafeCents([nonConvTarget, -pIraFed, -sIraFed])));
    [pNonIraFed, sNonIraFed] = scalePair(pNonIraFed, sNonIraFed, nonIraTarget);
    const iraTarget = Math.max(0, sumSafeCents([nonConvTarget, -pNonIraFed, -sNonIraFed]));
    if (iraTarget < sumSafeCents([pIraFed, sIraFed])) [pIraFed, sIraFed] = scalePair(pIraFed, sIraFed, iraTarget);
  }
  const pConvOwnedRaw = Math.max(
    sumRaw((r) => r.owner === "primary" && r.isRothConversion),
    input.form8606?.rothConversionCents ?? 0,
  );
  const uConvRaw = sumRaw((r) => r.owner === undefined && r.isRothConversion);
  const pConvFed =
    pAndUConvFed <= 0
      ? 0
      : uConvRaw === 0
        ? pAndUConvFed
        : allocatePart(pAndUConvFed, pConvOwnedRaw, sumSafeCents([pConvOwnedRaw, uConvRaw]), math);
  const uConvFed = sumSafeCents([pAndUConvFed, -pConvFed]);
  const splitBucket = (fedTotal: number, isSpouse: boolean, iraBucket: boolean) =>
    splitOwnerRetirement(
      fedTotal,
      sumRaw(
        (r) =>
          (isSpouse ? r.owner === "spouse" : r.owner === "primary") &&
          !r.isRothConversion &&
          isIraDistribution(r) === iraBucket &&
          r.box7DistributionCode !== "1",
      ),
      isSpouse
        ? 0
        : sumRaw(
            (r) => r.owner === undefined && !r.isRothConversion && isIraDistribution(r) === iraBucket && r.box7DistributionCode !== "1",
          ),
      sumRaw(
        (r) =>
          (isSpouse ? r.owner === "spouse" : r.owner !== "spouse") &&
          !r.isRothConversion &&
          isIraDistribution(r) === iraBucket &&
          r.box7DistributionCode === "1",
      ),
      math,
    );
  const pNonIra = splitBucket(pNonIraFed, false, false);
  const pIra = splitBucket(pIraFed, false, true);
  const sNonIra = joint ? splitBucket(sNonIraFed, true, false) : { owned: 0, unowned: 0, code1: 0 };
  const sIra = joint ? splitBucket(sIraFed, true, true) : { owned: 0, unowned: 0, code1: 0 };
  return {
    pOwnedPensionCents: sumSafeCents([pNonIra.owned, pIra.owned, pConvFed]),
    sOwnedPensionCents: sumSafeCents([sNonIra.owned, sIra.owned, sConvFed]),
    uOwnedPensionCents: sumSafeCents([pNonIra.unowned, pIra.unowned, uConvFed]),
    code1Cents: sumSafeCents([pNonIra.code1, pIra.code1, sNonIra.code1, sIra.code1]),
  };
}

function deInvestmentByOwnerCents(input: TaxReturnInput, math: LineMath) {
  let primary = 0;
  let spouse = 0;
  const add = (owner: "primary" | "spouse" | "joint" | undefined, cents: number) => {
    if (cents <= 0) return;
    if (owner === "primary") primary = sumSafeCents([primary, cents]);
    else if (owner === "spouse") spouse = sumSafeCents([spouse, cents]);
    else if (owner === "joint") {
      const half = math.applyRationalRate(cents, 1n, 2n);
      primary = sumSafeCents([primary, half]);
      spouse = sumSafeCents([spouse, sumSafeCents([cents, -half])]);
    }
  };
  for (const f of input.form1099Ints) add(f.owner, Math.max(0, f.box1InterestCents));
  for (const f of input.form1099Divs)
    add(f.owner, Math.max(0, sumSafeCents([f.box1aOrdinaryDividendsCents, -(f.usTreasuryDividendCents ?? 0)])));
  return { primary, spouse };
}

function computeDePensionExclusion(
  input: TaxReturnInput,
  federal: StateFederalContext,
  eligibleCents: number,
  pAge60: boolean,
  sAge60: boolean,
  math: LineMath,
) {
  const joint = filerCount(input) === 2;
  const retirement = deTaxableRetirementByOwner(input, federal, joint, math);
  const eligiblePoolCents = Math.max(0, sumSafeCents([eligibleCents, -retirement.code1Cents]));
  const pOwnedPensionCents = retirement.pOwnedPensionCents;
  const sOwnedPensionCents = retirement.sOwnedPensionCents;
  const nonPensionPoolCents = Math.max(
    0,
    sumSafeCents([eligiblePoolCents, -pOwnedPensionCents, -sOwnedPensionCents, -retirement.uOwnedPensionCents]),
  );
  const invOwned = joint ? deInvestmentByOwnerCents(input, math) : { primary: 0, spouse: 0 };
  const pOwnedInvCents = Math.min(nonPensionPoolCents, invOwned.primary);
  const sOwnedInvCents = Math.min(Math.max(0, sumSafeCents([nonPensionPoolCents, -pOwnedInvCents])), invOwned.spouse);
  const pOwnedCents = sumSafeCents([pOwnedPensionCents, pOwnedInvCents]);
  const sOwnedCents = sumSafeCents([sOwnedPensionCents, sOwnedInvCents]);
  let unattributedPoolCents = Math.max(0, sumSafeCents([eligiblePoolCents, -pOwnedCents, -sOwnedCents]));
  let unattributedPensionCents = Math.min(unattributedPoolCents, retirement.uOwnedPensionCents);
  let pExclusion = 0;
  let sExclusion = 0;
  const applyUnder60 = (ownedCents: number, isAge60: boolean) => {
    if (isAge60) return 0;
    const exclusionCents = Math.min(d(2_000), sumSafeCents([ownedCents, unattributedPensionCents]));
    const fromUnattributedCents = Math.max(0, sumSafeCents([exclusionCents, -ownedCents]));
    unattributedPensionCents = Math.max(0, sumSafeCents([unattributedPensionCents, -fromUnattributedCents]));
    unattributedPoolCents = Math.max(0, sumSafeCents([unattributedPoolCents, -fromUnattributedCents]));
    return exclusionCents;
  };
  pExclusion = sumSafeCents([pExclusion, applyUnder60(pOwnedPensionCents, pAge60)]);
  if (joint) sExclusion = sumSafeCents([sExclusion, applyUnder60(sOwnedPensionCents, sAge60)]);
  const seniors60 = (pAge60 ? 1 : 0) + (joint && sAge60 ? 1 : 0);
  let unattributedWarning = false;
  if (seniors60 === 1) {
    if (pAge60) pExclusion = sumSafeCents([pExclusion, Math.min(d(12_500), sumSafeCents([pOwnedCents, unattributedPoolCents]))]);
    if (joint && sAge60) sExclusion = sumSafeCents([sExclusion, Math.min(d(12_500), sumSafeCents([sOwnedCents, unattributedPoolCents]))]);
  } else if (seniors60 === 2) {
    const pCapOwn = Math.min(d(12_500), pOwnedCents);
    const sCapOwn = Math.min(d(12_500), sOwnedCents);
    const pRoom = Math.max(0, d(12_500) - pCapOwn);
    const sRoom = Math.max(0, d(12_500) - sCapOwn);
    const unattributedAllowed = Math.min(unattributedPoolCents, sumSafeCents([pRoom, sRoom]));
    const pHalf = Math.min(pRoom, math.applyRationalRate(unattributedAllowed, 1n, 2n));
    const sUnattr = Math.min(sRoom, sumSafeCents([unattributedAllowed, -pHalf]));
    const pUnattr = sumSafeCents([pHalf, Math.min(Math.max(0, pRoom - pHalf), sumSafeCents([unattributedAllowed, -pHalf, -sUnattr]))]);
    pExclusion = sumSafeCents([pExclusion, pCapOwn, pUnattr]);
    sExclusion = sumSafeCents([sExclusion, sCapOwn, sUnattr]);
    unattributedWarning = unattributedAllowed > 0;
  }
  return { total: sumSafeCents([pExclusion, sExclusion]), pExclusion, sExclusion, unattributedWarning };
}

function calculateDe(input: TaxReturnInput, federal: StateFederalContext, math: LineMath) {
  const muni = stateMuniInterestSummary(input, "DE", math);
  const refund = stateRefundSubtraction(ownStateRefundCents(input, federal, "DE", math));
  const baseAgiCents = Math.max(
    0,
    sumSafeCents([
      stateAgiCents(federal, math),
      muni.outOfStateMuniInterestCents,
      -(federal.socialSecurityTaxableCents ?? 0),
      -refund.cents,
    ]),
  );
  const pSenior = isPrimaryAtLeastAge(input, 65) ? 1 : 0;
  const sSenior = filerCount(input) === 2 && isSpouseAtLeastAge(input, 65) ? 1 : 0;
  const seniors = seniorCount(input);
  const eligibleRetirementInvestmentCents = Math.max(
    0,
    sumSafeCents([
      federal.taxableIraAndPensionCents ?? 0,
      federal.taxableInterestCents,
      federal.ordinaryDividendsCents,
      Math.max(0, federal.combinedCapitalGainLossCents),
      Math.max(0, federal.scheduleEOrdinaryIncomeCents ?? 0),
      -treasuryInterestCents(federal, math),
    ]),
  );
  const pAge60 = isPrimaryAtLeastAge(input, 60) || isPrimaryAtLeastAge(input, 65);
  const sAge60 = filerCount(input) === 2 && (isSpouseAtLeastAge(input, 60) || isSpouseAtLeastAge(input, 65));
  const pensionExclusion = computeDePensionExclusion(input, federal, eligibleRetirementInvestmentCents, pAge60, sAge60, math);
  const agiCents = Math.max(0, sumSafeCents([baseAgiCents, -pensionExclusion.total]));
  const blindCount = Number(input.primaryBlind === true) + Number(filerCount(input) === 2 && input.spouseBlind === true);
  const standardWithSeniorCents = sumSafeCents([
    DE_STANDARD[isQss(input) ? "single" : input.filingStatus],
    d(2_500) * (seniors + blindCount),
  ]);
  const deVolunteerMileageAddOnCents = input.scheduleA ? math.line(Math.max(0, input.scheduleA.charitableVolunteerMiles ?? 0) * 26) : 0;
  const itemizedCents = optionalScheduleA(input, federal)
    ? sumSafeCents([
        stateItemizedDeductionCents(input, agiCents, {
          federal,
          math,
          realEstateTaxCapCents: federalSaltCapCents(input, federal.agiCents, math),
          includeCasualtyAndTheftLosses: true,
        }),
        deVolunteerMileageAddOnCents,
      ])
    : 0;
  const { deductionCents, usedItemized: itemizing } = resolveStateDeduction(input, standardWithSeniorCents, itemizedCents);
  const taxableCents = Math.max(0, sumSafeCents([agiCents, -deductionCents]));
  const taxOn = (amount: number) => computeProgressiveTaxCents(amount, DE_TOPS, DE_RATES, input.roundingMode);
  let beforeCreditCents = taxOn(taxableCents);
  let separateElected = false;
  const deResidency = input.partYearStates?.find((entry) => entry.state === "DE")?.residency ?? "full_year";
  const deNonresident = deResidency === "nonresident";
  const fullYear = deResidency === "full_year";
  const creditCents = DE_PERSONAL_CREDIT_CENTS * (exemptionCount(input) + (pAge60 ? 1 : 0) + (sAge60 ? 1 : 0));
  let effectiveCreditCents = creditCents;
  if (agiCents > 0) {
    const portions = jointSpouseAgiPortionsCents(input, federal, baseAgiCents, federal.spouseSocialSecurityTaxableCents ?? 0);
    if (portions) {
      const pAgi = Math.max(0, sumSafeCents([portions.primaryCents, -pensionExclusion.pExclusion]));
      const sAgi = Math.max(0, sumSafeCents([portions.spouseCents, -pensionExclusion.sExclusion]));
      const pDed = itemizing
        ? math.applyRationalRate(itemizedCents, 1n, 2n)
        : sumSafeCents([DE_STANDARD.single, d(2_500) * (pSenior + Number(input.primaryBlind === true))]);
      const sDed = itemizing
        ? sumSafeCents([itemizedCents, -pDed])
        : sumSafeCents([DE_STANDARD.single, d(2_500) * (sSenior + Number(input.spouseBlind === true))]);
      const pTax = taxOn(Math.max(0, sumSafeCents([pAgi, -pDed])));
      const sTax = taxOn(Math.max(0, sumSafeCents([sAgi, -sDed])));
      const combinedTax = sumSafeCents([pTax, sTax]);
      const pCap = Math.min(pTax, DE_PERSONAL_CREDIT_CENTS * (1 + (pAge60 ? 1 : 0)));
      const sCap = Math.min(sTax, DE_PERSONAL_CREDIT_CENTS * (1 + (sAge60 ? 1 : 0)));
      const sepCredit = fullYear ? creditCents : sumSafeCents([pCap, sCap, DE_PERSONAL_CREDIT_CENTS * dependentCount(input)]);
      const sepWins = fullYear
        ? combinedTax < beforeCreditCents
        : Math.max(0, combinedTax - sepCredit) < Math.max(0, beforeCreditCents - creditCents);
      if (sepWins) {
        beforeCreditCents = combinedTax;
        effectiveCreditCents = sepCredit;
        separateElected = !fullYear;
      }
    }
  }
  const appliedPersonalCreditCents = Math.min(beforeCreditCents, effectiveCreditCents);
  const afterPersonalCreditCents = beforeCreditCents - appliedPersonalCreditCents;
  const fullCdccPotentialCents = math.applyRationalRate(federal.childAndDependentCareCreditCents ?? 0, 50n, 100n);
  const cdccPotentialCents = deNonresident ? 0 : fullCdccPotentialCents;
  const cdccCents = Math.min(afterPersonalCreditCents, cdccPotentialCents);
  const afterCdccCents = afterPersonalCreditCents - cdccCents;
  const federalEicCents = federal.earnedIncomeCreditCents ?? 0;
  const fullNonrefEitcPotentialCents = math.applyRationalRate(federalEicCents, 20n, 100n);
  const nonrefEitcPotentialCents = deNonresident ? 0 : fullNonrefEitcPotentialCents;
  const nonrefEitcCents = Math.min(afterCdccCents, nonrefEitcPotentialCents);
  const fullRefEitcCents = math.applyRationalRate(federalEicCents, 45n, 1_000n);
  const refEitcCents = deNonresident ? 0 : fullRefEitcCents;
  const eitcCents = Math.max(nonrefEitcCents, refEitcCents);
  const {
    totalTaxCents: taxCents,
    refundableCreditsCents,
    ostcEligibleTaxCents,
    absorbedRefundableCreditsCents,
  } = splitRefundableCredits(afterCdccCents, eitcCents);
  const resident = buildCalculatedStateResult(input, math, {
    code: "DE",
    formName: DE_FORM_NAME,
    taxableIncomeCents: taxableCents,
    totalTaxCents: taxCents,
    ostcEligibleTaxCents,
    refundableCreditsCents,
    absorbedRefundableCreditsCents,
    appliedCreditsCents: sumSafeCents([appliedPersonalCreditCents, cdccCents, eitcCents]),
    withholdingLine: "withholding",
    refundLine: "refund",
    amountOwedLine: "owed",
    warnings: [
      DE_LOCAL_INCOME_TAX_WARNING,
      ...muni.muniInterestWarnings,
      ...(pensionExclusion.unattributedWarning
        ? [
            {
              code: "DE_PENSION_EXCLUSION_UNATTRIBUTED_OWNER" as const,
              message:
                "Delaware age-60+ pension and investment exclusion is capped at $12,500 per qualifying spouse; unattributed retirement/investment income was split across qualifying spouses up to $12,500 each.",
            },
          ]
        : []),
    ],
    lines: [
      { line: "1", label: "Delaware AGI", amountCents: agiCents },
      ...(muni.outOfStateMuniInterestCents > 0
        ? [
            {
              line: "MUNI-ADD",
              label: "Delaware taxable out-of-state municipal bond interest",
              amountCents: muni.outOfStateMuniInterestCents,
            },
          ]
        : []),
      { line: "1t", label: "U.S. Treasury interest subtraction", amountCents: treasuryInterestCents(federal, math) },
      ...stateLines(refund.rows),
      { line: "20", label: itemizing ? "Delaware itemized deduction" : "Delaware standard deduction", amountCents: deductionCents },
      { line: "21", label: "Delaware taxable income", amountCents: taxableCents },
      { line: "27", label: "Personal credit", amountCents: appliedPersonalCreditCents },
      { line: "29", label: "Delaware child and dependent care credit (50%)", amountCents: cdccCents },
      { line: "30", label: "Delaware earned income tax credit", amountCents: eitcCents },
      { line: "28", label: "Delaware income tax", amountCents: taxCents },
    ],
  });
  return {
    ...resident,
    apportionment: proratedDeductionApportionment(
      {
        code: "DE",
        formName: "Form 200-02",
        totalIncomeCents: agiCents,
        deductionCents,
        ratioScale: 10_000n,
        taxBeforeCredits: (_sourceTaxableCents, prorate) => prorate(beforeCreditCents),
        ...(separateElected && { warnings: [DE_PYNR_SEPARATE_TAX_WARNING] }),
        credits: (taxBeforeCreditsCents, prorate, entry) => {
          if (entry.residency === "nonresident") return { nonrefundableCents: effectiveCreditCents, refundableCents: 0 };
          const baseNonrefCents = sumSafeCents([effectiveCreditCents, fullCdccPotentialCents]);
          const afterBaseNonrefCents = Math.max(0, taxBeforeCreditsCents - Math.min(taxBeforeCreditsCents, prorate(baseNonrefCents)));
          const partYearNonrefEitcCents = Math.min(afterBaseNonrefCents, prorate(fullNonrefEitcPotentialCents));
          const partYearRefEitcCents = prorate(fullRefEitcCents);
          const electRefundable = partYearRefEitcCents > partYearNonrefEitcCents;
          return {
            nonrefundableCents: sumSafeCents([baseNonrefCents, electRefundable ? 0 : fullNonrefEitcPotentialCents]),
            refundableCents: electRefundable ? fullRefEitcCents : 0,
          };
        },
        lines: { income: "1", deduction: "20", taxable: "21", tax: "28" },
      },
      math,
    ),
  };
}

export const DE_STATE_MODULE: StateModule<"DE"> = { code: "DE", calculate: calculateDe };

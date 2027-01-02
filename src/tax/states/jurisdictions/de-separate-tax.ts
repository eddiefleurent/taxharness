import { isIraDistribution, taxableAmountFor1099R } from "../../core/form-1099r-helpers.js";
import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { StateResidency, TaxReturnInput } from "../../core/schemas.js";
import { filerCount } from "../brackets.js";
import { dependentCount, jointSpouseAgiPortionsCents } from "../northeast-helpers.js";
import type { StateApportionment } from "../part-year-methods.js";
import type { StateFederalContext } from "../types.js";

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

export function computeDePensionExclusion(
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

interface DeSeparateTaxResult {
  combinedTaxCents: number;
  personalCreditCents: number;
  age60CreditCents: number;
  creditCents: number;
}

export function computeDeSeparateSpouseTax(params: {
  input: TaxReturnInput;
  federal: StateFederalContext;
  agiCents: number;
  baseAgiCents: number;
  pExclusion: number;
  sExclusion: number;
  itemizing: boolean;
  itemizedCents: number;
  singleStandardCents: number;
  pSenior: number;
  sSenior: number;
  pAge60: boolean;
  sAge60: boolean;
  personalCreditCents: number;
  taxOn: (amount: number) => number;
  math: LineMath;
}): DeSeparateTaxResult | undefined {
  const {
    input,
    federal,
    agiCents,
    baseAgiCents,
    pExclusion,
    sExclusion,
    itemizing,
    itemizedCents,
    singleStandardCents,
    pSenior,
    sSenior,
    pAge60,
    sAge60,
    personalCreditCents: unitCreditCents,
    taxOn,
    math,
  } = params;
  if (agiCents <= 0) return undefined;
  const portions = jointSpouseAgiPortionsCents(input, federal, baseAgiCents, federal.spouseSocialSecurityTaxableCents ?? 0);
  if (!portions) return undefined;
  const pAgi = Math.max(0, sumSafeCents([portions.primaryCents, -pExclusion]));
  const sAgi = Math.max(0, sumSafeCents([portions.spouseCents, -sExclusion]));
  const pDed = itemizing
    ? math.applyRationalRate(itemizedCents, 1n, 2n)
    : sumSafeCents([singleStandardCents, d(2_500) * (pSenior + Number(input.primaryBlind === true))]);
  const sDed = itemizing
    ? sumSafeCents([itemizedCents, -pDed])
    : sumSafeCents([singleStandardCents, d(2_500) * (sSenior + Number(input.spouseBlind === true))]);
  const pTax = taxOn(Math.max(0, sumSafeCents([pAgi, -pDed])));
  const sTax = taxOn(Math.max(0, sumSafeCents([sAgi, -sDed])));
  const combinedTaxCents = sumSafeCents([pTax, sTax]);
  const pPersonal = Math.min(pTax, unitCreditCents);
  const sPersonal = Math.min(sTax, unitCreditCents);
  const pAge60Credit = pAge60 ? Math.min(Math.max(0, pTax - pPersonal), unitCreditCents) : 0;
  const sAge60Credit = sAge60 ? Math.min(Math.max(0, sTax - sPersonal), unitCreditCents) : 0;
  const personalCreditCents = sumSafeCents([pPersonal, sPersonal, unitCreditCents * dependentCount(input)]);
  const age60CreditCents = sumSafeCents([pAge60Credit, sAge60Credit]);
  return { combinedTaxCents, personalCreditCents, age60CreditCents, creditCents: sumSafeCents([personalCreditCents, age60CreditCents]) };
}

export function buildDeApportionment(params: {
  agiCents: number;
  jointBeforeCreditCents: number;
  jointCreditCents: number;
  sep: DeSeparateTaxResult | undefined;
  math: LineMath;
  makeApportionment: (taxCentsBase: number, creditsCentsBase: number, useSeparate: boolean) => StateApportionment;
}): StateApportionment {
  const { agiCents, jointBeforeCreditCents, jointCreditCents, sep, math, makeApportionment } = params;
  return {
    worldwideIncomeCents: () => agiCents,
    ratioScale: 10_000n,
    calculate(entry: StateResidency, ratio: Rational) {
      const prorate = (cents: number) => math.applyRationalRate(cents, ratio.num, ratio.den);
      const jointAfterPersonal = Math.max(0, prorate(jointBeforeCreditCents) - prorate(jointCreditCents));
      const useSeparate = sep !== undefined && Math.max(0, prorate(sep.combinedTaxCents) - prorate(sep.creditCents)) < jointAfterPersonal;
      const statutory = makeApportionment(
        useSeparate ? sep.combinedTaxCents : jointBeforeCreditCents,
        useSeparate ? sep.creditCents : jointCreditCents,
        useSeparate,
      ).calculate(entry, ratio);
      if (!useSeparate) return statutory;
      const settledCredits = statutory.lines.find((row) => row.line === "Credits")?.amountCents ?? 0;
      const personal = Math.min(settledCredits, prorate(sep.personalCreditCents));
      const age60 = Math.min(Math.max(0, sumSafeCents([settledCredits, -personal])), prorate(sep.age60CreditCents));
      return {
        ...statutory,
        lines: [
          ...statutory.lines,
          { line: "PersonalCredits", label: "Prorated DE separate personal credits", amountCents: personal },
          { line: "Age60Credits", label: "Prorated DE separate age-60 credits", amountCents: age60 },
        ],
      };
    },
  };
}

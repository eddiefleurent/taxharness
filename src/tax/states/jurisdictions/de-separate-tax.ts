import { d } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { type Rational, sumSafeCents } from "../../core/money.js";
import type { StateResidency, TaxReturnInput } from "../../core/schemas.js";
import { dependentCount, jointSpouseAgiPortionsCents } from "../northeast-helpers.js";
import type { StateApportionment } from "../part-year-methods.js";
import type { StateFederalContext } from "../types.js";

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

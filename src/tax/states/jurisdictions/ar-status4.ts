import { form8949AdjustmentCents } from "../../core/capital-adjustments.js";
import { miscOwner } from "../../core/index.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import { scheduleCProfitForOwner } from "../../core/self-employment.js";
import { filerCount, taxableAfter } from "../brackets.js";
import { taxBeforeCreditCents } from "./ar-regular-tax.js";
import { arAdditionalCreditPerPersonCents } from "./ar-tables.js";

function ownedOrHalfJointCents(
  owner: "primary" | "spouse" | "joint" | undefined,
  target: "primary" | "spouse",
  amountCents: number,
  applyRate: ApplyRate,
): number {
  if (amountCents <= 0) return 0;
  if (owner === "joint") {
    const primaryHalf = applyRate(amountCents, 1n, 2n);
    return target === "primary" ? primaryHalf : sumSafeCents([amountCents, -primaryHalf]);
  }
  return owner === target ? amountCents : 0;
}

function arSpouseEarnedCents(input: TaxReturnInput, owner: "primary" | "spouse", applyRate: ApplyRate): number {
  const w2 = input.w2s.filter((w) => w.owner === owner).map((w) => w.box1WagesCents);
  const se = scheduleCProfitForOwner(input, owner, filerCount(input) === 2);
  const misc = input.form1099Miscs
    .filter((f) => miscOwner(f, input) === owner)
    .map((f) =>
      sumSafeCents([
        ...(f.subjectToSeTax ? [] : [f.box1RentsCents, f.box2RoyaltiesCents, f.box3OtherIncomeCents]),
        f.box6SubjectToSeTax === false ? f.box6MedicalHealthCarePaymentsCents : 0,
      ]),
    );
  const interest = input.form1099Ints.map((f) => ownedOrHalfJointCents(f.owner, owner, Math.max(0, f.box1InterestCents), applyRate));
  const dividends = input.form1099Divs.map((f) =>
    ownedOrHalfJointCents(
      f.owner,
      owner,
      Math.max(0, sumSafeCents([f.box1aOrdinaryDividendsCents, -(f.usTreasuryDividendCents ?? 0)])),
      applyRate,
    ),
  );
  return sumSafeCents([...w2, se, ...misc, ...interest, ...dividends]);
}

function arSpouseLtcgWeights(input: TaxReturnInput, applyRate: ApplyRate): readonly [number, number] {
  const lotGain = (lot: TaxReturnInput["capitalLots"][number]) =>
    sumSafeCents([lot.proceedsCents, -lot.costBasisCents, form8949AdjustmentCents(lot)]);
  const longFor = (owner: "primary" | "spouse" | "joint") =>
    sumSafeCents([
      ...input.capitalLots.filter((lot) => lot.term === "long" && lot.owner === owner).map(lotGain),
      ...input.form1099Divs.filter((f) => f.owner === owner).map((f) => Math.max(0, f.box2aCapitalGainDistCents)),
    ]);
  const jointLong = longFor("joint");
  const jointPrimary = applyRate(jointLong, 1n, 2n);
  const jointSpouse = sumSafeCents([jointLong, -jointPrimary]);
  return [Math.max(0, sumSafeCents([longFor("primary"), jointPrimary])), Math.max(0, sumSafeCents([longFor("spouse"), jointSpouse]))];
}

function arProrationPercent(primaryAgiCents: number, totalAgiCents: number): number {
  if (totalAgiCents <= 0) return 50;
  const clamped = Math.min(totalAgiCents, Math.max(0, primaryAgiCents));
  return Math.floor((clamped * 200 + totalAgiCents) / (2 * totalAgiCents));
}

type ApplyRate = (cents: number, num: bigint, den: bigint) => number;

interface Status4Split {
  taxCents: number;
  additionalCreditCents: number;
  primaryTaxableCents: number;
  spouseTaxableCents: number;
  taxWithoutCents: (primaryCents: number, spouseCents: number) => number;
  primaryAgiCents: number;
}

function arSpouseDependentCareAddbackCents(
  input: TaxReturnInput,
  dependentCareAddbackCents: number,
  applyRate: ApplyRate,
): readonly [number, number] {
  if (dependentCareAddbackCents <= 0) return [0, 0];
  const netBox10For = (owner: "primary" | "spouse") =>
    sumSafeCents(
      input.w2s
        .filter((w) => w.owner === owner)
        .map((w) =>
          Math.max(0, sumSafeCents([w.box10DependentCareBenefitsCents ?? 0, -(w.dependentCareBenefitsIncludedInBox1Cents ?? 0)])),
        ),
    );
  const primaryBox10 = netBox10For("primary");
  const spouseBox10 = netBox10For("spouse");
  const w2Box10 = sumSafeCents([primaryBox10, spouseBox10]);
  if (w2Box10 <= 0) return [0, 0];
  const unattributed = Math.max(0, input.employerDependentCareBenefitsCents);
  const totalBenefits = sumSafeCents([w2Box10, unattributed]);
  const attributedPool =
    unattributed > 0 ? applyRate(dependentCareAddbackCents, BigInt(w2Box10), BigInt(totalBenefits)) : dependentCareAddbackCents;
  const primaryAddback = applyRate(attributedPool, BigInt(primaryBox10), BigInt(w2Box10));
  return [primaryAddback, sumSafeCents([attributedPool, -primaryAddback])];
}

export function status4SplitTaxCents(
  input: TaxReturnInput,
  netAgiCents: number,
  stdDedPerFilerCents: number,
  itemizedDeductionCents: number | undefined,
  applyRate: ApplyRate,
  primaryRetirementAfterExemptionCents: number,
  spouseRetirementAfterExemptionCents: number,
  primaryCapitalGainLossCents = 0,
  spouseCapitalGainLossCents = 0,
  ltcgExemptionCents = 0,
  dependentCareAddbackCents = 0,
): Status4Split | null {
  if (filerCount(input) !== 2) return null;
  const posPrimaryCap = Math.max(0, primaryCapitalGainLossCents);
  const posSpouseCap = Math.max(0, spouseCapitalGainLossCents);
  const posCapSum = sumSafeCents([posPrimaryCap, posSpouseCap]);
  const [ltcgPrimary, ltcgSpouse] = arSpouseLtcgWeights(input, applyRate);
  const ltcgSum = sumSafeCents([ltcgPrimary, ltcgSpouse]);
  const [wPrimary, wSum] = ltcgSum > 0 ? [ltcgPrimary, ltcgSum] : [posPrimaryCap, posCapSum];
  const basePrimaryExcl =
    ltcgExemptionCents > 0 && wSum > 0 ? Math.min(posPrimaryCap, applyRate(ltcgExemptionCents, BigInt(wPrimary), BigInt(wSum))) : 0;
  const spouseCapExcl = Math.min(posSpouseCap, Math.max(0, sumSafeCents([ltcgExemptionCents, -basePrimaryExcl])));
  const primaryCapExcl = Math.min(posPrimaryCap, Math.max(0, sumSafeCents([ltcgExemptionCents, -spouseCapExcl])));
  const [primaryDependentCareAddbackCents, spouseDependentCareAddbackCents] = arSpouseDependentCareAddbackCents(
    input,
    dependentCareAddbackCents,
    applyRate,
  );
  const primaryAttributed = sumSafeCents([
    arSpouseEarnedCents(input, "primary", applyRate),
    primaryDependentCareAddbackCents,
    primaryRetirementAfterExemptionCents,
    primaryCapitalGainLossCents,
    -primaryCapExcl,
  ]);
  const spouseAttributed = sumSafeCents([
    arSpouseEarnedCents(input, "spouse", applyRate),
    spouseDependentCareAddbackCents,
    spouseRetirementAfterExemptionCents,
    spouseCapitalGainLossCents,
    -spouseCapExcl,
  ]);
  if (netAgiCents < 0 || primaryAttributed < 0 || spouseAttributed < 0) return null;
  const totalAttributed = sumSafeCents([primaryAttributed, spouseAttributed]);
  if (totalAttributed <= 0) return null;
  const unearned = sumSafeCents([netAgiCents, -totalAttributed]);
  if ((primaryAttributed === 0 || spouseAttributed === 0) && unearned > 0) return null;
  const primaryAgi =
    primaryAttributed === 0
      ? 0
      : spouseAttributed === 0
        ? netAgiCents
        : unearned >= 0
          ? sumSafeCents([primaryAttributed, Math.floor(unearned / 2)])
          : applyRate(netAgiCents, BigInt(primaryAttributed), BigInt(totalAttributed));
  const spouseAgi = sumSafeCents([netAgiCents, -primaryAgi]);
  const taxableIncomes = (primary: number, spouse: number): readonly [number, number] => {
    if (itemizedDeductionCents === undefined) {
      return [taxableAfter(primary, stdDedPerFilerCents), taxableAfter(spouse, stdDedPerFilerCents)];
    }
    const percent = BigInt(arProrationPercent(primary, sumSafeCents([primary, spouse])));
    const primaryDeductionCents = applyRate(itemizedDeductionCents, percent, 100n);
    return [
      taxableAfter(primary, primaryDeductionCents),
      taxableAfter(spouse, sumSafeCents([itemizedDeductionCents, -primaryDeductionCents])),
    ];
  };
  const taxOn = (taxable: readonly number[]) => sumSafeCents(taxable.map((cents) => taxBeforeCreditCents(cents, input.taxYear)));
  const [primaryTaxable, spouseTaxable] = taxableIncomes(primaryAgi, spouseAgi);
  return {
    taxCents: taxOn([primaryTaxable, spouseTaxable]),
    taxWithoutCents: (primaryCents, spouseCents) =>
      taxOn(taxableIncomes(taxableAfter(primaryAgi, primaryCents), taxableAfter(spouseAgi, spouseCents))),
    primaryAgiCents: primaryAgi,
    additionalCreditCents: sumSafeCents([
      arAdditionalCreditPerPersonCents(input.taxYear, primaryTaxable),
      arAdditionalCreditPerPersonCents(input.taxYear, spouseTaxable),
    ]),
    primaryTaxableCents: primaryTaxable,
    spouseTaxableCents: spouseTaxable,
  };
}

export function arPrimaryShareOfOtherIncomeCents(
  input: TaxReturnInput,
  otherState: string,
  incomeCents: number,
  primaryAgiCents: number,
  netAgiCents: number,
  applyRate: ApplyRate,
): number {
  const isThere = (state: string) => state.trim().toUpperCase() === otherState;
  const w2WagesThere = (w: TaxReturnInput["w2s"][number]) =>
    sumSafeCents([
      isThere(w.state) ? w.box16StateWagesCents || w.box1WagesCents : 0,
      ...(w.additionalStates ?? []).filter((row) => isThere(row.state)).map((row) => row.incomeCents ?? 0),
    ]);
  const wagesThere = (owner: "primary" | "spouse") => sumSafeCents(input.w2s.filter((w) => w.owner === owner).map(w2WagesThere));
  const primaryWages = wagesThere("primary");
  const allWages = sumSafeCents([primaryWages, wagesThere("spouse")]);
  const [part, whole] = allWages > 0 ? [primaryWages, allWages] : [Math.min(primaryAgiCents, netAgiCents), netAgiCents];
  return whole > 0 ? applyRate(incomeCents, BigInt(Math.max(0, part)), BigInt(whole)) : 0;
}

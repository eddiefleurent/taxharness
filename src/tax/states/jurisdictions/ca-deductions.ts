import { calculateSpecializedCharitableGifts } from "../../core/charitable-gifts.js";
import { d, type EngineWarning, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import type { TaxReturnInput } from "../../core/schemas.js";
import type { StateFederalScheduleAContext } from "../../core/state-types.js";
import { pre2018CasualtyLosses, withScheduleAForLosses } from "../casualty-loss.js";
import { itemizableScheduleA, pre2018MortgageInterestDetail, resolveStateScheduleAComponents } from "../itemized-deductions.js";
import { isMfsMandatoryItemized, resolveStateDeduction } from "../mfs-deduction.js";
import type { StateFederalContext } from "../types.js";

function caItemizedTotalCents(
  subjectBaseCents: number,
  mortgageCents: number,
  agi: number,
  threshold: number,
  medical: number,
  investmentInterest: number,
  gamblingAndCasualty: number,
  rate: LineMath["applyRationalRate"],
): { total: number; reduction: number } {
  const subject = sumSafeCents([subjectBaseCents, mortgageCents]);
  const reduction = Math.min(rate(subject, 4n, 5n), rate(Math.max(0, sumSafeCents([agi, -threshold])), 6n, 100n));
  return { total: sumSafeCents([subject, -reduction, medical, investmentInterest, gamblingAndCasualty]), reduction };
}

function caCharitableCents(input: TaxReturnInput, components: StateFederalScheduleAContext, agi: number, math: LineMath): number {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const halfLimitPropertyCents = input.scheduleA
    ? calculateSpecializedCharitableGifts(input.scheduleA, params, math).additionalNonCash50Cents
    : 0;
  const appreciatedPropertyCents = Math.max(0, sumSafeCents([components.charitableNonCashCents, -halfLimitPropertyCents]));
  const halfLimitCents = math.applyRationalRate(agi, 1n, 2n);
  const firstCents = Math.min(halfLimitCents, sumSafeCents([components.charitableCashCents, halfLimitPropertyCents]));
  const propertyCents = Math.min(
    appreciatedPropertyCents,
    math.applyRationalRate(agi, 3n, 10n),
    Math.max(0, sumSafeCents([halfLimitCents, -firstCents])),
  );
  return sumSafeCents([firstCents, propertyCents]);
}

export function californiaDeduction(
  entered: TaxReturnInput,
  federal: StateFederalContext,
  math: LineMath,
  standard: number,
  threshold: number,
) {
  const losses = pre2018CasualtyLosses(entered, federal, federal.agiCents, math);
  const input = withScheduleAForLosses(entered, losses.totalCents);
  const a = itemizableScheduleA(input, federal);
  const forced = isMfsMandatoryItemized(input);
  const warnings: EngineWarning[] = [];
  if (!forced && !a)
    return {
      deductionCents: standard,
      itemized: false,
      medicalCents: 0,
      propertyTaxesCents: 0,
      otherTaxesCents: 0,
      reductionCents: 0,
      warnings,
    };
  const { line, applyRationalRate: rate } = math;
  const agi = Math.max(0, line(federal.agiCents));
  const components = resolveStateScheduleAComponents(input, agi, math, federal);
  const medical = components ? Math.max(0, sumSafeCents([components.grossMedicalCents, -rate(agi, 3n, 40n)])) : 0;
  const charity = components ? caCharitableCents(input, components, agi, math) : 0;
  const mortgageDetail = components ? pre2018MortgageInterestDetail(input, components, math, false) : undefined;
  const mortgage = mortgageDetail?.allowedCents ?? 0;
  const otherTaxesCents = components?.otherTaxesCents ?? 0;
  const subjectBase = sumSafeCents([
    line(a?.realEstateTaxesCents ?? 0),
    line(a?.personalPropertyTaxesCents ?? 0),
    charity,
    otherTaxesCents,
    components?.otherItemizedCents ?? 0,
    losses.incomeProducingCents,
  ]);
  const exemptLosses = sumSafeCents([components?.gamblingLossesUncappedBy90PctCents ?? 0, losses.personalCents]);
  const invInterest = federal.investmentInterestCents ?? 0;
  const { total, reduction } = caItemizedTotalCents(subjectBase, mortgage, agi, threshold, medical, invInterest, exemptLosses, rate);
  const { deductionCents, usedItemized: itemized } = resolveStateDeduction(input, standard, total);
  if (mortgageDetail?.hasUnverifiedPre1987Debt) {
    const uncapped = caItemizedTotalCents(
      subjectBase,
      mortgageDetail.uncappedCents,
      agi,
      threshold,
      medical,
      invInterest,
      exemptLosses,
      rate,
    );
    const uncappedResolved = resolveStateDeduction(input, standard, uncapped.total);
    if (uncappedResolved.deductionCents !== deductionCents) {
      warnings.push({
        code: "CA_MORTGAGE_ORIGINATION_REVIEW",
        message:
          "California Schedule CA (540) Part II line 8 caps acquisition debt at $1,000,000 ($500,000 MFS) but grandfathers pre-October 13, 1987 debt and up to $100,000 home equity debt; loan origination details were not provided.",
      });
    }
  }
  const propertyTaxesCents = sumSafeCents([line(a?.realEstateTaxesCents ?? 0), line(a?.personalPropertyTaxesCents ?? 0)]);
  return { deductionCents, itemized, medicalCents: medical, propertyTaxesCents, otherTaxesCents, reductionCents: reduction, warnings };
}

export function caTableMidpointCents(taxableIncomeCents: number): number {
  if (taxableIncomeCents <= 0) return 0;
  if (taxableIncomeCents > d(100_000)) return taxableIncomeCents;
  if (taxableIncomeCents < d(51)) return 2_500;
  if (taxableIncomeCents >= d(99_951)) return d(99_975);
  const offsetCents = taxableIncomeCents - d(51);
  return sumSafeCents([d(51), offsetCents - (offsetCents % d(100)), 4_900]);
}

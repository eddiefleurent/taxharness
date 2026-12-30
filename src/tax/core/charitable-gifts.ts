import { form8949AdjustmentCents, form8949GainLossCents } from "./capital-adjustments.js";
import type { EngineWarning } from "./engine-warning.js";
import { healthGivingParamsFor } from "./individual-breaks-params.js";
import type { LineMath } from "./line-math.js";
import { formatUsd, sumSafeCents } from "./money.js";
import type { ReturnTaxParams } from "./params.js";
import type { ScheduleAInput, TaxReturnInput } from "./schemas.js";

const FORM_8283_SECTION_A_THRESHOLD_CENTS = 50_000;
const FORM_8283_APPRAISAL_THRESHOLD_CENTS = 500_000;
export const GIFT_ANNUITY_LOT_PATTERN = /gift\s+annuity|bargain\s+sale|1011\s*\(b\)/i;

interface SpecializedCharitableBreakdown {
  volunteerMileageCents: number;
  giftAnnuityCashCents: number;
  giftAnnuityNonCash30Cents: number;
  giftAnnuityNonCash50Cents: number;
  giftAnnuityBargainSaleGainCents: number;
  residenceRemainder30Cents: number;
  residenceRemainder50Cents: number;
  museumArt30Cents: number;
  museumArt50Cents: number;
  lifeInsurance50Cents: number;
  conservationCurrentCents: number;
  conservationCarryforwardInCents: number;
  conservationPoolCents: number;
  conservationIs100Pct: boolean;
  additionalCash60Cents: number;
  additionalNonCash30Cents: number;
  additionalNonCash50Cents: number;
}

interface GiftAnnuityBargainSaleGain {
  shortTermGainCents: number;
  longTermGainCents: number;
  totalGainCents: number;
}

function computeGiftAnnuityBargainSaleGain(scheduleA: ScheduleAInput | undefined, math: LineMath): GiftAnnuityBargainSaleGain {
  const cga = scheduleA?.charitableGiftAnnuity;
  if (!cga || cga.propertyType === "cash") {
    return { shortTermGainCents: 0, longTermGainCents: 0, totalGainCents: 0 };
  }
  const { line, roundRational } = math;
  const transferFmv = line(cga.transferFmvCents);
  const annuityPv = line(cga.annuityPresentValueCents);
  const basis = line(cga.adjustedBasisCents);
  const cappedAnnuityPv = Math.min(annuityPv, transferFmv);
  const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;
  const totalGainCents = Math.max(0, sumSafeCents([cappedAnnuityPv, -saleBasis]));
  return {
    shortTermGainCents: cga.longTermCapitalGainProperty ? 0 : totalGainCents,
    longTermGainCents: cga.longTermCapitalGainProperty ? totalGainCents : 0,
    totalGainCents,
  };
}

export function resolveGiftAnnuityScheduleDGain(input: TaxReturnInput, math: LineMath): GiftAnnuityBargainSaleGain {
  const raw = computeGiftAnnuityBargainSaleGain(input.scheduleA, math);
  if (raw.totalGainCents <= 0) return raw;
  const reportedOn1099R = input.form1099Rs.some((r) => r.box7DistributionCode.includes("F"));
  const reportedOn8949 = input.capitalLots.some((lot) => {
    if (!GIFT_ANNUITY_LOT_PATTERN.test(lot.description)) return false;
    const lotGain = math.line(form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot)));
    return lotGain === raw.totalGainCents;
  });
  return reportedOn1099R || reportedOn8949 ? { shortTermGainCents: 0, longTermGainCents: 0, totalGainCents: 0 } : raw;
}

export function calculateSpecializedCharitableGifts(
  input: ScheduleAInput,
  params: ReturnTaxParams,
  math: LineMath,
): SpecializedCharitableBreakdown {
  const { line, roundRational } = math;
  const hgParams = healthGivingParamsFor(params.taxYear);
  const miles = Math.max(0, input.charitableVolunteerMiles ?? 0);
  const volunteerMileageCents = line(miles * hgParams.volunteerMileageRateCentsPerMile);

  let giftAnnuityCashCents = 0;
  let giftAnnuityNonCash30Cents = 0;
  let giftAnnuityNonCash50Cents = 0;
  const giftAnnuityBargainSaleGainCents = computeGiftAnnuityBargainSaleGain(input, math).totalGainCents;
  const cga = input.charitableGiftAnnuity;
  if (cga) {
    const transferFmv = line(cga.transferFmvCents);
    const annuityPv = line(cga.annuityPresentValueCents);
    const giftValue = Math.max(0, sumSafeCents([transferFmv, -annuityPv]));
    if (cga.propertyType === "cash") {
      giftAnnuityCashCents = giftValue;
    } else {
      const basis = line(cga.adjustedBasisCents);
      const cappedAnnuityPv = Math.min(annuityPv, transferFmv);
      const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;
      const giftBasis = Math.max(0, sumSafeCents([basis, -saleBasis]));
      if (cga.longTermCapitalGainProperty) {
        giftAnnuityNonCash30Cents = giftValue;
      } else {
        giftAnnuityNonCash50Cents = Math.min(giftValue, giftBasis);
      }
    }
  }

  let residenceRemainder30Cents = 0;
  let residenceRemainder50Cents = 0;
  const rr = input.residenceRemainder;
  if (rr) {
    const certVal = line(rr.certifiedRemainderValueCents);
    const propFmv = line(rr.propertyFmvCents);
    const effectiveVal = propFmv > 0 ? Math.min(certVal, propFmv) : certVal;
    const candidate = rr.heldLongTerm ? effectiveVal : Math.min(effectiveVal, line(rr.adjustedBasisCents));
    if (rr.qualifiedAppraisalObtained || candidate <= FORM_8283_APPRAISAL_THRESHOLD_CENTS) {
      if (rr.heldLongTerm) {
        residenceRemainder30Cents = candidate;
      } else {
        residenceRemainder50Cents = candidate;
      }
    }
  }

  let museumArt30Cents = 0;
  let museumArt50Cents = 0;
  const art = input.museumArtGift;
  if (art) {
    const fmv = line(art.fairMarketValueCents);
    const basis = line(art.adjustedBasisCents);
    if (art.relatedUseCertified && art.heldLongTerm) {
      museumArt30Cents = fmv;
    } else {
      museumArt50Cents = Math.min(fmv, basis);
    }
  }

  let lifeInsurance50Cents = 0;
  const life = input.lifeInsuranceGift;
  if (life?.charityIsOwnerAndBeneficiary) {
    lifeInsurance50Cents = Math.min(line(life.fairMarketValueCents), line(life.costBasisCents));
  }

  const ce = input.conservationEasement;
  const conservationCurrentCents = ce ? line(ce.fairMarketValueCents) : 0;
  const conservationCarryforwardInCents = ce ? line(ce.priorYearCarryforwardCents) : 0;
  const conservationPoolCents = sumSafeCents([conservationCurrentCents, conservationCarryforwardInCents]);
  const conservationIs100Pct = Boolean(ce?.qualifiedFarmerOrRancher);

  return {
    volunteerMileageCents,
    giftAnnuityCashCents,
    giftAnnuityNonCash30Cents,
    giftAnnuityNonCash50Cents,
    giftAnnuityBargainSaleGainCents,
    residenceRemainder30Cents,
    residenceRemainder50Cents,
    museumArt30Cents,
    museumArt50Cents,
    lifeInsurance50Cents,
    conservationCurrentCents,
    conservationCarryforwardInCents,
    conservationPoolCents,
    conservationIs100Pct,
    additionalCash60Cents: sumSafeCents([volunteerMileageCents, giftAnnuityCashCents]),
    additionalNonCash30Cents: sumSafeCents([giftAnnuityNonCash30Cents, residenceRemainder30Cents, museumArt30Cents]),
    additionalNonCash50Cents: sumSafeCents([giftAnnuityNonCash50Cents, residenceRemainder50Cents, museumArt50Cents, lifeInsurance50Cents]),
  };
}

type ConservationInput = Pick<
  SpecializedCharitableBreakdown,
  "conservationCurrentCents" | "conservationCarryforwardInCents" | "conservationIs100Pct"
>;

export function applyCharitableFloorToCurrentGifts(
  floorCents: number,
  nonCash30Cents: number,
  nonCash50Cents: number,
  cashCents: number,
  conservation: ConservationInput,
) {
  const { conservationCurrentCents, conservationIs100Pct } = conservation;
  const nonCash30AfterFloorCents = Math.max(0, sumSafeCents([nonCash30Cents, -floorCents]));
  let remainingFloorCents = Math.max(0, sumSafeCents([floorCents, -nonCash30Cents]));
  let conservationCurrentAfterFloorCents = conservationCurrentCents;
  if (!conservationIs100Pct) {
    conservationCurrentAfterFloorCents = Math.max(0, sumSafeCents([conservationCurrentCents, -remainingFloorCents]));
    remainingFloorCents = Math.max(0, sumSafeCents([remainingFloorCents, -conservationCurrentCents]));
  }
  const nonCash50AfterFloorCents = Math.max(0, sumSafeCents([nonCash50Cents, -remainingFloorCents]));
  remainingFloorCents = Math.max(0, sumSafeCents([remainingFloorCents, -nonCash50Cents]));
  const cashAfterFloorCents = Math.max(0, sumSafeCents([cashCents, -remainingFloorCents]));
  remainingFloorCents = Math.max(0, sumSafeCents([remainingFloorCents, -cashCents]));
  if (conservationIs100Pct) {
    conservationCurrentAfterFloorCents = Math.max(0, sumSafeCents([conservationCurrentCents, -remainingFloorCents]));
  }
  return { nonCash30AfterFloorCents, nonCash50AfterFloorCents, cashAfterFloorCents, conservationCurrentAfterFloorCents };
}

export function resolveConservationEasementDeduction(
  conservation: ConservationInput,
  currentAfterFloorCents: number,
  remainingRoomCents: number,
) {
  const { conservationCurrentCents: currentCents, conservationCarryforwardInCents: carryforwardInCents } = conservation;
  const currentDeductibleCents = Math.min(currentAfterFloorCents, remainingRoomCents);
  const carryforwardDeductibleCents = Math.min(carryforwardInCents, sumSafeCents([remainingRoomCents, -currentDeductibleCents]));
  const deductibleCents = sumSafeCents([currentDeductibleCents, carryforwardDeductibleCents]);
  const currentCarryoverOutCents =
    currentAfterFloorCents > currentDeductibleCents ? sumSafeCents([currentCents, -currentDeductibleCents]) : 0;
  const carryforwardUnusedCents = sumSafeCents([carryforwardInCents, -carryforwardDeductibleCents]);
  return { deductibleCents, carryoverOutCents: sumSafeCents([currentCarryoverOutCents, carryforwardUnusedCents]) };
}

export function specializedCharitableWarnings(input: ScheduleAInput, math: LineMath): EngineWarning[] {
  const warnings: EngineWarning[] = [];
  const { line, roundRational } = math;
  const cga = input.charitableGiftAnnuity;
  let cgaNonCashDeductionCents = 0;
  if (cga && cga.propertyType !== "cash") {
    const transferFmv = line(cga.transferFmvCents);
    const annuityPv = line(cga.annuityPresentValueCents);
    const giftValue = Math.max(0, sumSafeCents([transferFmv, -annuityPv]));
    if (cga.longTermCapitalGainProperty) {
      cgaNonCashDeductionCents = giftValue;
    } else {
      const basis = line(cga.adjustedBasisCents);
      const cappedAnnuityPv = Math.min(annuityPv, transferFmv);
      const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;
      const giftBasis = Math.max(0, sumSafeCents([basis, -saleBasis]));
      cgaNonCashDeductionCents = Math.min(giftValue, giftBasis);
    }
  }
  const generalNonCashCents = line(input.charitableNonCashCents);
  const conservationDeductionCents = line(input.conservationEasement?.fairMarketValueCents ?? 0);
  const rr = input.residenceRemainder;
  let residenceRemainderDeductionCents = 0;
  if (rr) {
    const certVal = line(rr.certifiedRemainderValueCents);
    const propFmv = line(rr.propertyFmvCents);
    const effectiveVal = propFmv > 0 ? Math.min(certVal, propFmv) : certVal;
    const rawRemainderCents = rr.heldLongTerm ? effectiveVal : Math.min(effectiveVal, line(rr.adjustedBasisCents));
    if (!rr.qualifiedAppraisalObtained && rawRemainderCents > FORM_8283_APPRAISAL_THRESHOLD_CENTS) {
      warnings.push({
        code: "RESIDENCE_REMAINDER_APPRAISAL_REQUIRED",
        message: `Remainder interest charitable deduction of ${formatUsd(rawRemainderCents)} exceeds $5,000 and is disallowed under IRC section 170(f)(11)(C) without a qualified appraisal and Form 8283 Section B.`,
      });
    } else {
      residenceRemainderDeductionCents = rawRemainderCents;
    }
  }
  const art = input.museumArtGift;
  const museumArtDeductionCents = art
    ? art.relatedUseCertified && art.heldLongTerm
      ? line(art.fairMarketValueCents)
      : Math.min(line(art.fairMarketValueCents), line(art.adjustedBasisCents))
    : 0;
  const life = input.lifeInsuranceGift;
  const lifeInsuranceDeductionCents = life?.charityIsOwnerAndBeneficiary
    ? Math.min(line(life.fairMarketValueCents), line(life.costBasisCents))
    : 0;
  const totalNonCashDeductionCents = sumSafeCents([
    generalNonCashCents,
    cgaNonCashDeductionCents,
    conservationDeductionCents,
    residenceRemainderDeductionCents,
    museumArtDeductionCents,
    lifeInsuranceDeductionCents,
  ]);
  const needsAppraisal =
    generalNonCashCents > FORM_8283_APPRAISAL_THRESHOLD_CENTS ||
    cgaNonCashDeductionCents > FORM_8283_APPRAISAL_THRESHOLD_CENTS ||
    conservationDeductionCents > FORM_8283_APPRAISAL_THRESHOLD_CENTS ||
    residenceRemainderDeductionCents > FORM_8283_APPRAISAL_THRESHOLD_CENTS ||
    museumArtDeductionCents > FORM_8283_APPRAISAL_THRESHOLD_CENTS ||
    lifeInsuranceDeductionCents > FORM_8283_APPRAISAL_THRESHOLD_CENTS;
  if (needsAppraisal) {
    warnings.push({
      code: "CHARITABLE_FORM_8283_APPRAISAL_REVIEW",
      message:
        "Non-cash charitable gifts exceeding $5,000 require a qualified appraisal and Form 8283 Section B (and Form 8282 tracking for related-use tangible property).",
    });
  } else if (totalNonCashDeductionCents > FORM_8283_SECTION_A_THRESHOLD_CENTS) {
    warnings.push({
      code: "CHARITABLE_FORM_8283_SECTION_A_REVIEW",
      message: `Non-cash charitable gifts totaling ${formatUsd(totalNonCashDeductionCents)} exceed $500 and require Form 8283 Section A.`,
    });
  }
  if (cga && line(cga.transferFmvCents) > 0 && line(cga.annuityPresentValueCents) > 0) {
    warnings.push({
      code: "CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW",
      message: `Charitable gift annuity (${formatUsd(line(cga.transferFmvCents))} transferred) requires reporting annual annuity payouts and any IRC section 1011(b) bargain-sale capital gain from Form 1099-R under IRC section 72.`,
    });
  }
  return warnings;
}

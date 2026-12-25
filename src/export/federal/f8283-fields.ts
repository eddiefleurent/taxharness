import { makeLineMath } from "../../tax/core/line-math.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { divergence, type SupportingFieldWriter, type SupportingFormFields, supportingFieldWriter } from "./supporting-kit.js";

const FORM_8283_SECTION_A_THRESHOLD_CENTS = 50_000;
const FORM_8283_SECTION_B_THRESHOLD_CENTS = 500_000;
const ART_20K_THRESHOLD_CENTS = 2_000_000;

const p1 = (path: string) => `Form8283[0].Page1[0].${path}`;
const p2 = (path: string) => `Form8283[0].Page2[0].${path}`;

export const FORM_8283_SECTION_A_ROWS = [
  {
    donee: p1("Table_Line1_ColsA-C[0].Row1A[0].f1_5[0]"),
    vehicle: p1("Table_Line1_ColsA-C[0].Row1A[0].ColB[0].c1_2[0]"),
    vin: p1("Table_Line1_ColsA-C[0].Row1A[0].ColB[0].f1_6[0]"),
    description: p1("Table_Line1_ColsA-C[0].Row1A[0].f1_7[0]"),
    dateContributed: p1("Table_Line1_ColsD-I[0].Row1A[0].f1_17[0]"),
    dateAcquired: p1("Table_Line1_ColsD-I[0].Row1A[0].f1_18[0]"),
    howAcquired: p1("Table_Line1_ColsD-I[0].Row1A[0].f1_19[0]"),
    basis: p1("Table_Line1_ColsD-I[0].Row1A[0].f1_20[0]"),
    fmv: p1("Table_Line1_ColsD-I[0].Row1A[0].f1_21[0]"),
    method: p1("Table_Line1_ColsD-I[0].Row1A[0].f1_22[0]"),
  },
  {
    donee: p1("Table_Line1_ColsA-C[0].Row1B[0].f1_8[0]"),
    vehicle: p1("Table_Line1_ColsA-C[0].Row1B[0].ColB[0].c1_3[0]"),
    vin: p1("Table_Line1_ColsA-C[0].Row1B[0].ColB[0].f1_9[0]"),
    description: p1("Table_Line1_ColsA-C[0].Row1B[0].f1_10[0]"),
    dateContributed: p1("Table_Line1_ColsD-I[0].Row1B[0].f1_23[0]"),
    dateAcquired: p1("Table_Line1_ColsD-I[0].Row1B[0].f1_24[0]"),
    howAcquired: p1("Table_Line1_ColsD-I[0].Row1B[0].f1_25[0]"),
    basis: p1("Table_Line1_ColsD-I[0].Row1B[0].f1_26[0]"),
    fmv: p1("Table_Line1_ColsD-I[0].Row1B[0].f1_27[0]"),
    method: p1("Table_Line1_ColsD-I[0].Row1B[0].f1_28[0]"),
  },
  {
    donee: p1("Table_Line1_ColsA-C[0].Row1C[0].f1_11[0]"),
    vehicle: p1("Table_Line1_ColsA-C[0].Row1C[0].ColB[0].c1_4[0]"),
    vin: p1("Table_Line1_ColsA-C[0].Row1C[0].ColB[0].f1_12[0]"),
    description: p1("Table_Line1_ColsA-C[0].Row1C[0].f1_13[0]"),
    dateContributed: p1("Table_Line1_ColsD-I[0].Row1C[0].f1_29[0]"),
    dateAcquired: p1("Table_Line1_ColsD-I[0].Row1C[0].f1_30[0]"),
    howAcquired: p1("Table_Line1_ColsD-I[0].Row1C[0].f1_31[0]"),
    basis: p1("Table_Line1_ColsD-I[0].Row1C[0].f1_32[0]"),
    fmv: p1("Table_Line1_ColsD-I[0].Row1C[0].f1_33[0]"),
    method: p1("Table_Line1_ColsD-I[0].Row1C[0].f1_34[0]"),
  },
  {
    donee: p1("Table_Line1_ColsA-C[0].Row1D[0].f1_14[0]"),
    vehicle: p1("Table_Line1_ColsA-C[0].Row1D[0].ColB[0].c1_5[0]"),
    vin: p1("Table_Line1_ColsA-C[0].Row1D[0].ColB[0].f1_15[0]"),
    description: p1("Table_Line1_ColsA-C[0].Row1D[0].f1_16[0]"),
    dateContributed: p1("Table_Line1_ColsD-I[0].Row1D[0].f1_35[0]"),
    dateAcquired: p1("Table_Line1_ColsD-I[0].Row1D[0].f1_36[0]"),
    howAcquired: p1("Table_Line1_ColsD-I[0].Row1D[0].f1_37[0]"),
    basis: p1("Table_Line1_ColsD-I[0].Row1D[0].f1_38[0]"),
    fmv: p1("Table_Line1_ColsD-I[0].Row1D[0].f1_39[0]"),
    method: p1("Table_Line1_ColsD-I[0].Row1D[0].f1_40[0]"),
  },
] as const;

export const FORM_8283_SECTION_B_ROWS = [
  {
    description: p1("Table_Line3_ColsA-C[0].Row3A[0].f1_42[0]"),
    condition: p1("Table_Line3_ColsA-C[0].Row3A[0].f1_43[0]"),
    appraisedFmv: p1("Table_Line3_ColsA-C[0].Row3A[0].f1_44[0]"),
    dateAcquired: p1("Table_Line3_ColsD-I[0].Row3A[0].f1_51[0]"),
    howAcquired: p1("Table_Line3_ColsD-I[0].Row3A[0].f1_52[0]"),
    basis: p1("Table_Line3_ColsD-I[0].Row3A[0].f1_53[0]"),
    bargainSaleReceived: p1("Table_Line3_ColsD-I[0].Row3A[0].f1_54[0]"),
    conservationBasis: p1("Table_Line3_ColsD-I[0].Row3A[0].f1_55[0]"),
    deductionClaimed: p1("Table_Line3_ColsD-I[0].Row3A[0].f1_56[0]"),
  },
  {
    description: p1("Table_Line3_ColsA-C[0].Line3B[0].f1_45[0]"),
    condition: p1("Table_Line3_ColsA-C[0].Line3B[0].f1_46[0]"),
    appraisedFmv: p1("Table_Line3_ColsA-C[0].Line3B[0].f1_47[0]"),
    dateAcquired: p1("Table_Line3_ColsD-I[0].Row3B[0].f1_57[0]"),
    howAcquired: p1("Table_Line3_ColsD-I[0].Row3B[0].f1_58[0]"),
    basis: p1("Table_Line3_ColsD-I[0].Row3B[0].f1_59[0]"),
    bargainSaleReceived: p1("Table_Line3_ColsD-I[0].Row3B[0].f1_60[0]"),
    conservationBasis: p1("Table_Line3_ColsD-I[0].Row3B[0].f1_61[0]"),
    deductionClaimed: p1("Table_Line3_ColsD-I[0].Row3B[0].f1_62[0]"),
  },
  {
    description: p1("Table_Line3_ColsA-C[0].Line3C[0].f1_48[0]"),
    condition: p1("Table_Line3_ColsA-C[0].Line3C[0].f1_49[0]"),
    appraisedFmv: p1("Table_Line3_ColsA-C[0].Line3C[0].f1_50[0]"),
    dateAcquired: p1("Table_Line3_ColsD-I[0].Row3C[0].f1_63[0]"),
    howAcquired: p1("Table_Line3_ColsD-I[0].Row3C[0].f1_64[0]"),
    basis: p1("Table_Line3_ColsD-I[0].Row3C[0].f1_65[0]"),
    bargainSaleReceived: p1("Table_Line3_ColsD-I[0].Row3C[0].f1_66[0]"),
    conservationBasis: p1("Table_Line3_ColsD-I[0].Row3C[0].f1_67[0]"),
    deductionClaimed: p1("Table_Line3_ColsD-I[0].Row3C[0].f1_68[0]"),
  },
] as const;

export const FORM_8283_FIELDS = {
  name: p1("f1_1[0]"),
  ssn: p1("f1_2[0]"),
  page2Name: p2("f2_1[0]"),
  page2Ssn: p2("f2_2[0]"),
  line2aArt20kPlus: p1("Lines2a-c[0].c1_6[0]"),
  line2bConservation: p1("Lines2a-c[0].c1_6[1]"),
  line2b1Historic: p1("Lines2a-c[0].c1_7[0]"),
  line2cArtUnder20k: p1("Lines2a-c[0].c1_6[2]"),
  line2dRealEstate: p1("Lines2d-h[0].c1_6[0]"),
  line2eEquipment: p1("Lines2d-h[0].c1_6[1]"),
  line2fSecurities: p1("Lines2d-h[0].c1_6[2]"),
  line2gCollectibles: p1("Lines2d-h[0].c1_6[3]"),
  line2hIntellectualProperty: p1("Lines2d-h[0].c1_6[4]"),
  line2iVehicles: p1("Lines2i-l[0].c1_6[0]"),
  line2jClothingHousehold: p1("Lines2i-l[0].c1_6[1]"),
  line2kDigitalAssets: p1("Lines2i-l[0].c1_6[2]"),
  line2lOther: p1("Lines2i-l[0].c1_6[3]"),
} as const;

type PropertyCategory = "art_20k_plus" | "art_under_20k" | "conservation" | "real_estate" | "other";

interface DonatedPropertyEntry {
  description: string;
  fmvCents: number;
  basisCents: number;
  bargainSaleReceivedCents: number;
  deductionCents: number;
  method: string;
  category: PropertyCategory;
}

function scheduleATotalNonCashCents(result: TaxCalculationResult): number {
  const scheduleA = result.federal.scheduleA;
  if (result.federal.deductionUsed !== "itemized" || !scheduleA) return 0;
  return sumSafeCents([
    scheduleA.charitableNonCashDeductibleCents,
    scheduleA.charitableNonCashCarryoverOutCents,
    scheduleA.charitableConservationDeductibleCents,
    scheduleA.charitableConservationCarryoverOutCents,
  ]);
}

function collectDonatedProperties(input: TaxReturnInput, result: TaxCalculationResult): DonatedPropertyEntry[] {
  const sa = input.scheduleA;
  const math = makeLineMath(result.federal.roundingMode);
  const { line, roundRational } = math;
  const items: DonatedPropertyEntry[] = [];

  if (sa) {
    const generalNonCashCents = line(sa.charitableNonCashCents);
    if (generalNonCashCents > 0) {
      items.push({
        description: "Noncash charitable contributions (Schedule A, line 12)",
        fmvCents: generalNonCashCents,
        basisCents: 0,
        bargainSaleReceivedCents: 0,
        deductionCents: generalNonCashCents,
        method: generalNonCashCents > FORM_8283_SECTION_B_THRESHOLD_CENTS ? "Qualified appraisal" : "Thrift shop / FMV",
        category: "other",
      });
    }

    const cga = sa.charitableGiftAnnuity;
    if (cga && cga.propertyType !== "cash") {
      const transferFmv = line(cga.transferFmvCents);
      const annuityPv = line(cga.annuityPresentValueCents);
      const giftValue = Math.max(0, sumSafeCents([transferFmv, -annuityPv]));
      if (giftValue > 0) {
        const basis = line(cga.adjustedBasisCents);
        const cappedAnnuityPv = Math.min(annuityPv, transferFmv);
        const saleBasis = transferFmv > 0 ? roundRational(BigInt(basis) * BigInt(cappedAnnuityPv), BigInt(transferFmv)) : 0;
        const giftBasis = Math.max(0, sumSafeCents([basis, -saleBasis]));
        const deduction = cga.longTermCapitalGainProperty ? giftValue : Math.min(giftValue, giftBasis);
        items.push({
          description: "Appreciated property — charitable gift annuity",
          fmvCents: transferFmv,
          basisCents: basis,
          bargainSaleReceivedCents: cappedAnnuityPv,
          deductionCents: deduction,
          method: "Actuarial / FMV",
          category: "other",
        });
      }
    }

    const ce = sa.conservationEasement;
    if (ce && line(ce.fairMarketValueCents) > 0) {
      const fmv = line(ce.fairMarketValueCents);
      items.push({
        description: "Qualified conservation contribution",
        fmvCents: fmv,
        basisCents: 0,
        bargainSaleReceivedCents: 0,
        deductionCents: fmv,
        method: "Qualified appraisal",
        category: "conservation",
      });
    }

    const rr = sa.residenceRemainder;
    if (rr && line(rr.certifiedRemainderValueCents) > 0) {
      const certVal = line(rr.certifiedRemainderValueCents);
      const propFmv = line(rr.propertyFmvCents);
      const effectiveVal = propFmv > 0 ? Math.min(certVal, propFmv) : certVal;
      const basis = line(rr.adjustedBasisCents);
      const deduction = rr.heldLongTerm ? effectiveVal : Math.min(effectiveVal, basis);
      if (rr.qualifiedAppraisalObtained || deduction <= FORM_8283_SECTION_B_THRESHOLD_CENTS) {
        items.push({
          description: "Remainder interest in personal residence or farm",
          fmvCents: effectiveVal,
          basisCents: basis,
          bargainSaleReceivedCents: 0,
          deductionCents: deduction,
          method: rr.qualifiedAppraisalObtained ? "Qualified appraisal" : "Actuarial / FMV",
          category: "real_estate",
        });
      }
    }

    const art = sa.museumArtGift;
    if (art && line(art.fairMarketValueCents) > 0) {
      const fmv = line(art.fairMarketValueCents);
      const basis = line(art.adjustedBasisCents);
      const deduction = art.relatedUseCertified && art.heldLongTerm ? fmv : Math.min(fmv, basis);
      items.push({
        description: "Art / museum contribution",
        fmvCents: fmv,
        basisCents: basis,
        bargainSaleReceivedCents: 0,
        deductionCents: deduction,
        method: "Qualified appraisal",
        category: deduction >= ART_20K_THRESHOLD_CENTS ? "art_20k_plus" : "art_under_20k",
      });
    }

    const life = sa.lifeInsuranceGift;
    if (life?.charityIsOwnerAndBeneficiary && line(life.fairMarketValueCents) > 0) {
      const fmv = line(life.fairMarketValueCents);
      const basis = line(life.costBasisCents);
      items.push({
        description: "Life insurance policy contribution",
        fmvCents: fmv,
        basisCents: basis,
        bargainSaleReceivedCents: 0,
        deductionCents: Math.min(fmv, basis),
        method: "Interpolated terminal reserve / FMV",
        category: "other",
      });
    }
  }

  if (items.length === 0) {
    const total = scheduleATotalNonCashCents(result);
    if (total > FORM_8283_SECTION_A_THRESHOLD_CENTS) {
      items.push({
        description: "Noncash charitable contribution carryover (Schedule A)",
        fmvCents: total,
        basisCents: 0,
        bargainSaleReceivedCents: 0,
        deductionCents: total,
        method: total > FORM_8283_SECTION_B_THRESHOLD_CENTS ? "Qualified appraisal" : "Thrift shop / FMV",
        category: "other",
      });
    }
  }

  return items;
}

function sectionBCategoryCheckbox(category: PropertyCategory): string {
  switch (category) {
    case "art_20k_plus":
      return FORM_8283_FIELDS.line2aArt20kPlus;
    case "art_under_20k":
      return FORM_8283_FIELDS.line2cArtUnder20k;
    case "conservation":
      return FORM_8283_FIELDS.line2bConservation;
    case "real_estate":
      return FORM_8283_FIELDS.line2dRealEstate;
    case "other":
      return FORM_8283_FIELDS.line2lOther;
  }
}

function sectionBCategoryLabel(category: PropertyCategory): string {
  switch (category) {
    case "art_20k_plus":
      return "Art ($20,000 or more)";
    case "art_under_20k":
      return "Art (less than $20,000)";
    case "conservation":
      return "Qualified Conservation Contribution";
    case "real_estate":
      return "Real Estate";
    case "other":
      return "Other Property";
  }
}

function writeSectionBGroup(writer: SupportingFieldWriter, category: PropertyCategory, items: readonly DonatedPropertyEntry[]): void {
  writer.check(sectionBCategoryCheckbox(category));
  for (let index = 0; index < Math.min(items.length, FORM_8283_SECTION_B_ROWS.length); index += 1) {
    const item = items[index];
    const row = FORM_8283_SECTION_B_ROWS[index];
    if (!item || !row) continue;
    writer.note(row.description, item.description);
    writer.amount(row.appraisedFmv, item.fmvCents);
    writer.nonZero(row.basis, item.basisCents);
    writer.nonZero(row.bargainSaleReceived, item.bargainSaleReceivedCents);
    writer.amount(row.deductionClaimed, item.deductionCents);
  }
}

export function form8283Triggered(_input: TaxReturnInput, result: TaxCalculationResult): boolean {
  return scheduleATotalNonCashCents(result) > FORM_8283_SECTION_A_THRESHOLD_CENTS;
}

export function mapForm8283Fields(input: TaxReturnInput, result: TaxCalculationResult): SupportingFormFields {
  const { federal } = result;
  const out = supportingFieldWriter(federal.roundingMode);
  if (!form8283Triggered(input, result)) return out.done();

  const entries = collectDonatedProperties(input, result);
  if (entries.length === 0) {
    out.diverge(
      divergence("FORM_8283_NO_ITEMS", "Form 8283", "Schedule A noncash contributions exceed $500 without itemized gift details."),
    );
    return out.done();
  }

  const sectionAItems = entries.filter((entry) => entry.deductionCents <= FORM_8283_SECTION_B_THRESHOLD_CENTS);
  const sectionBItems = entries.filter((entry) => entry.deductionCents > FORM_8283_SECTION_B_THRESHOLD_CENTS);

  for (let index = 0; index < Math.min(sectionAItems.length, FORM_8283_SECTION_A_ROWS.length); index += 1) {
    const item = sectionAItems[index];
    const row = FORM_8283_SECTION_A_ROWS[index];
    if (!item || !row) continue;
    out.note(row.description, item.description);
    out.note(row.dateContributed, String(federal.taxYear));
    out.nonZero(row.basis, item.basisCents);
    out.amount(row.fmv, item.fmvCents);
    out.note(row.method, item.method);
  }

  if (sectionAItems.length > 0) {
    out.step({
      code: "FORM_8283_SECTION_A_DETAILS",
      message:
        "Form 8283, Section A: enter each donee organization's name and address (column a) and acquisition dates/methods (columns e–f) before filing.",
    });
  }

  const sectionBGroups: { category: PropertyCategory; items: DonatedPropertyEntry[] }[] = [];
  const sectionBByCategory = new Map<PropertyCategory, DonatedPropertyEntry[]>();
  for (const item of sectionBItems) {
    let group = sectionBByCategory.get(item.category);
    if (!group) {
      group = [];
      sectionBByCategory.set(item.category, group);
      sectionBGroups.push({ category: item.category, items: group });
    }
    group.push(item);
  }

  if (sectionBGroups.length > 0) {
    const firstGroup = sectionBGroups[0];
    if (firstGroup) writeSectionBGroup(out, firstGroup.category, firstGroup.items);
    for (const group of sectionBGroups.slice(1)) {
      const copyOut = supportingFieldWriter(federal.roundingMode);
      writeSectionBGroup(copyOut, group.category, group.items);
      out.addCopy({ suffix: group.category, label: `Form 8283 (${sectionBCategoryLabel(group.category)})`, values: copyOut.done() });
    }
    out.step({
      code: "FORM_8283_SECTION_B_APPRAISAL",
      message:
        "Form 8283, Section B: attach the qualified appraisal (when required) and obtain appraiser (Part IV) and donee acknowledgment (Part V) signatures for noncash gifts over $5,000.",
    });
  }

  if (
    sectionAItems.length > FORM_8283_SECTION_A_ROWS.length ||
    sectionBGroups.some((group) => group.items.length > FORM_8283_SECTION_B_ROWS.length)
  ) {
    out.step({
      code: "FORM_8283_CONTINUATION",
      message: "Form 8283: attach a supplemental statement for additional donated property items beyond the form's row limit.",
    });
  }

  return out.done();
}

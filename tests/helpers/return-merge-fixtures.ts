import { sumSafeCents } from "../../src/tax/core/money.js";
import type { ScheduleAInput, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import type { SeededRng } from "./property-harness.js";

export const ALL_CARRYFORWARD_SCALAR_KEYS = [
  "priorShortTermLossCarryforwardCents",
  "priorLongTermLossCarryforwardCents",
  "priorQbiLossCarryforwardCents",
  "priorQbiSstbLossCarryforwardCents",
  "priorYearAmtCreditCents",
] as const;

export const ALL_CARRYFORWARD_KEYS = [
  ...ALL_CARRYFORWARD_SCALAR_KEYS,
  "form2210",
  "form8606",
  "spouseForm8606",
  "nolCarryforward",
  "carryoverLedger",
  "foreignTaxCreditVintages",
] as const;

const REQUIRED_SCHEDULE_A_KEYS = [
  "stateAndLocalTaxesCents",
  "mortgageInterestCents",
  "charitableCashCents",
  "charitableNonCashCents",
  "medicalExpensesCents",
  "otherItemizedCents",
] as const;

const OPTIONAL_SCHEDULE_A_CENT_KEYS = [
  "niitAllocableStateTaxCents",
  "stateAndLocalGeneralSalesTaxCents",
  "personalPropertyTaxesCents",
  "realEstateTaxesCents",
  "mortgageInsurancePremiumsCents",
  "mortgageAverageBalanceCents",
  "mortgagePreDec2017AverageBalanceCents",
  "mortgagePostDec2017AverageBalanceCents",
  "gamblingLossesCents",
  "otherTaxesCents",
  "foreignEarnedIncomeExclusionCents",
  "foreignHousingExclusionCents",
  "foreignHousingDeductionCents",
  "possessionIncomeExclusionCents",
  "charitableVolunteerMiles",
] as const;

export function makeAllScheduleAFields(rng: SeededRng, full = false): ScheduleAInput {
  const maybeCents = (max: number) => (full || rng.bool(0.7) ? rng.cents(0, max) : undefined);
  const opt = <K extends keyof ScheduleAInput>(key: K, val: ScheduleAInput[K]) => (val !== undefined ? { [key]: val } : {});
  const inv =
    full || rng.bool(0.7)
      ? {
          expensesCents: rng.cents(0, 5_000),
          carryforwardCents: rng.cents(0, 3_000),
          electionCents: rng.cents(0, 2_000),
          investmentExpensesCents: rng.cents(0, 1_500),
        }
      : undefined;
  return {
    stateAndLocalTaxesCents: rng.cents(0, 12_000),
    ...opt("niitAllocableStateTaxCents", maybeCents(4_000)),
    ...opt("stateAndLocalGeneralSalesTaxCents", maybeCents(3_000)),
    ...opt("personalPropertyTaxesCents", maybeCents(2_000)),
    ...opt("realEstateTaxesCents", maybeCents(8_000)),
    ...opt("investmentInterest", inv),
    mortgageInterestCents: rng.cents(0, 20_000),
    ...opt("mortgageInsurancePremiumsCents", maybeCents(2_500)),
    ...opt("mortgageAverageBalanceCents", maybeCents(900_000)),
    ...opt("mortgagePreDec2017AverageBalanceCents", maybeCents(500_000)),
    ...opt("mortgagePostDec2017AverageBalanceCents", maybeCents(500_000)),
    ...opt("mortgagePreDec2017Grandfathered", full || rng.bool(0.7) ? rng.bool(0.5) : undefined),
    ...opt(
      "secondHomeBoatOrRv",
      full || rng.bool(0.5)
        ? {
            interestCents: rng.cents(0, 5_000),
            averageBalanceCents: rng.cents(0, 200_000),
            preDec2017Grandfathered: false,
            hasSleepingSpace: true,
            hasCookingFacilities: true,
            hasToiletFacilities: true,
            rentedDuringYear: false,
            personalUseDays: 0,
            rentalDays: 0,
          }
        : undefined,
    ),
    charitableCashCents: rng.cents(0, 4_000),
    charitableNonCashCents: rng.cents(0, 2_000),
    medicalExpensesCents: rng.cents(0, 3_000),
    ...opt("gamblingLossesCents", maybeCents(2_000)),
    otherItemizedCents: rng.cents(0, 1_000),
    ...opt("otherTaxesCents", maybeCents(1_500)),
    ...opt("foreignEarnedIncomeExclusionCents", maybeCents(10_000)),
    ...opt("foreignHousingExclusionCents", maybeCents(3_000)),
    ...opt("foreignHousingDeductionCents", maybeCents(2_000)),
    ...opt("possessionIncomeExclusionCents", maybeCents(4_000)),
    ...opt("charitableVolunteerMiles", full || rng.bool(0.7) ? rng.int(0, 500) : undefined),
    ...opt(
      "longTermCarePremiums",
      full || rng.bool(0.5)
        ? [{ owner: "primary" as const, insuredAge: rng.int(40, 75), premiumsPaidCents: rng.cents(500, 4_000), qualifiedContract: true }]
        : undefined,
    ),
    ...opt(
      "medicalHomeImprovements",
      full || rng.bool(0.5)
        ? [{ costCents: rng.cents(1_000, 10_000), homeValueIncreaseCents: rng.cents(0, 3_000), disabilityAccessibility: false }]
        : undefined,
    ),
    ...opt(
      "conservationEasement",
      full || rng.bool(0.5)
        ? { fairMarketValueCents: rng.cents(5_000, 20_000), priorYearCarryforwardCents: 0, qualifiedFarmerOrRancher: rng.bool(0.5) }
        : undefined,
    ),
    ...opt(
      "charitableGiftAnnuity",
      full || rng.bool(0.5)
        ? {
            propertyType: "cash" as const,
            transferFmvCents: rng.cents(10_000, 30_000),
            adjustedBasisCents: rng.cents(5_000, 10_000),
            annuityPresentValueCents: rng.cents(2_000, 5_000),
            longTermCapitalGainProperty: true,
          }
        : undefined,
    ),
    ...opt(
      "residenceRemainder",
      full || rng.bool(0.5)
        ? {
            certifiedRemainderValueCents: rng.cents(10_000, 30_000),
            propertyFmvCents: rng.cents(50_000, 100_000),
            adjustedBasisCents: rng.cents(20_000, 40_000),
            heldLongTerm: true,
            qualifiedAppraisalObtained: true,
          }
        : undefined,
    ),
    ...opt(
      "museumArtGift",
      full || rng.bool(0.5)
        ? {
            fairMarketValueCents: rng.cents(5_000, 15_000),
            adjustedBasisCents: rng.cents(1_000, 5_000),
            relatedUseCertified: rng.bool(0.5),
            heldLongTerm: true,
          }
        : undefined,
    ),
    ...opt(
      "lifeInsuranceGift",
      full || rng.bool(0.5)
        ? { fairMarketValueCents: rng.cents(2_000, 10_000), costBasisCents: rng.cents(1_000, 5_000), charityIsOwnerAndBeneficiary: true }
        : undefined,
    ),
  };
}

export function makeAllCarryforwardFields(rng: SeededRng, full = false): Partial<TaxReturnInputDraft> {
  const pick = (prob = 0.6) => full || rng.bool(prob);
  return {
    ...(pick() ? { priorShortTermLossCarryforwardCents: rng.cents(0, 15_000) } : {}),
    ...(pick() ? { priorLongTermLossCarryforwardCents: rng.cents(0, 20_000) } : {}),
    ...(pick() ? { priorQbiLossCarryforwardCents: rng.cents(0, 10_000) } : {}),
    ...(pick() ? { priorQbiSstbLossCarryforwardCents: rng.cents(0, 8_000) } : {}),
    ...(pick() ? { priorYearAmtCreditCents: rng.cents(0, 6_000) } : {}),
    ...(pick() ? { form2210: { priorYearTaxCents: rng.cents(100, 30_000) } } : {}),
    ...(pick() ? { form8606: { priorBasisCents: rng.cents(0, 12_000) } } : {}),
    ...(pick() ? { spouseForm8606: { priorBasisCents: rng.cents(0, 12_000) } } : {}),
    ...(pick()
      ? { nolCarryforward: { post2017CarryforwardCents: rng.cents(0, 25_000), pre2018CarryforwardCents: rng.cents(0, 15_000) } }
      : {}),
    ...(pick()
      ? {
          carryoverLedger: {
            version: 1 as const,
            sourceYear: 2024,
            provenance: "calculated" as const,
            entries: [
              { kind: "shortTerm" as const, amountCents: rng.cents(100, 10_000), originYear: 2024, provenance: "calculated" as const },
            ],
            expectedDocuments: [],
            warnings: [],
          },
        }
      : {}),
    ...(pick()
      ? {
          foreignTaxCreditVintages: [
            {
              taxYear: rng.int(2020, 2024),
              amountCents: rng.cents(100, 8_000),
              basket: rng.pick(["passive", "general", "foreign_branch"]),
            },
          ],
        }
      : {}),
  };
}

function hasIncomingScheduleA(b: NonNullable<TaxReturnInputDraft["scheduleA"]>): boolean {
  if (REQUIRED_SCHEDULE_A_KEYS.some((k) => (b[k] ?? 0) > 0)) return true;
  if (OPTIONAL_SCHEDULE_A_CENT_KEYS.some((k) => (b[k] ?? 0) > 0)) return true;
  if (
    b.investmentInterest &&
    ((b.investmentInterest.expensesCents ?? 0) > 0 ||
      (b.investmentInterest.carryforwardCents ?? 0) > 0 ||
      (b.investmentInterest.electionCents ?? 0) > 0 ||
      (b.investmentInterest.investmentExpensesCents ?? 0) > 0)
  ) {
    return true;
  }
  return (
    b.secondHomeBoatOrRv !== undefined ||
    b.mortgagePreDec2017Grandfathered !== undefined ||
    (b.longTermCarePremiums?.length ?? 0) > 0 ||
    (b.medicalHomeImprovements?.length ?? 0) > 0 ||
    b.conservationEasement !== undefined ||
    b.charitableGiftAnnuity !== undefined ||
    b.residenceRemainder !== undefined ||
    b.museumArtGift !== undefined ||
    b.lifeInsuranceGift !== undefined
  );
}

export function oracleMergeScheduleA(existing: TaxReturnInputDraft, batch: TaxReturnInputDraft): TaxReturnInputDraft["scheduleA"] {
  const a = existing.scheduleA;
  const b = batch.scheduleA;
  if (!b) return a;
  const fs = batch.filingStatus ?? existing.filingStatus ?? "mfj";
  const skippedW2 = (batch.w2s ?? []).filter((w) => w.id.startsWith("again-") && (fs === "mfj" || w.owner !== "spouse"));
  const adjustedSalt = Math.max(0, (b.stateAndLocalTaxesCents ?? 0) - sumSafeCents(skippedW2.map((w) => w.box17StateWithheldCents ?? 0)));
  const incoming = { ...b, stateAndLocalTaxesCents: adjustedSalt };
  if (!a) return incoming;
  if (!hasIncomingScheduleA(incoming)) return a;
  const merged: NonNullable<TaxReturnInputDraft["scheduleA"]> = {};
  for (const k of REQUIRED_SCHEDULE_A_KEYS) merged[k] = sumSafeCents([a[k] ?? 0, incoming[k] ?? 0]);
  for (const k of OPTIONAL_SCHEDULE_A_CENT_KEYS) {
    if (a[k] !== undefined || incoming[k] !== undefined) merged[k] = sumSafeCents([a[k] ?? 0, incoming[k] ?? 0]);
  }
  if (a.investmentInterest !== undefined || incoming.investmentInterest !== undefined) {
    merged.investmentInterest = {
      expensesCents: sumSafeCents([a.investmentInterest?.expensesCents ?? 0, incoming.investmentInterest?.expensesCents ?? 0]),
      carryforwardCents: sumSafeCents([a.investmentInterest?.carryforwardCents ?? 0, incoming.investmentInterest?.carryforwardCents ?? 0]),
      electionCents: sumSafeCents([a.investmentInterest?.electionCents ?? 0, incoming.investmentInterest?.electionCents ?? 0]),
      investmentExpensesCents: sumSafeCents([
        a.investmentInterest?.investmentExpensesCents ?? 0,
        incoming.investmentInterest?.investmentExpensesCents ?? 0,
      ]),
    };
  }
  if (a.mortgagePreDec2017Grandfathered !== undefined || incoming.mortgagePreDec2017Grandfathered !== undefined) {
    merged.mortgagePreDec2017Grandfathered = Boolean(a.mortgagePreDec2017Grandfathered || incoming.mortgagePreDec2017Grandfathered);
  }
  const secondHomeBoatOrRv = a.secondHomeBoatOrRv ?? incoming.secondHomeBoatOrRv;
  if (secondHomeBoatOrRv !== undefined) merged.secondHomeBoatOrRv = secondHomeBoatOrRv;
  const ltc = [...(a.longTermCarePremiums ?? []), ...(incoming.longTermCarePremiums ?? [])];
  if (ltc.length > 0) merged.longTermCarePremiums = ltc;
  const homeImp = [...(a.medicalHomeImprovements ?? []), ...(incoming.medicalHomeImprovements ?? [])];
  if (homeImp.length > 0) merged.medicalHomeImprovements = homeImp;
  if (a.conservationEasement ?? incoming.conservationEasement)
    merged.conservationEasement = a.conservationEasement ?? incoming.conservationEasement;
  if (a.charitableGiftAnnuity ?? incoming.charitableGiftAnnuity)
    merged.charitableGiftAnnuity = a.charitableGiftAnnuity ?? incoming.charitableGiftAnnuity;
  if (a.residenceRemainder ?? incoming.residenceRemainder) merged.residenceRemainder = a.residenceRemainder ?? incoming.residenceRemainder;
  if (a.museumArtGift ?? incoming.museumArtGift) merged.museumArtGift = a.museumArtGift ?? incoming.museumArtGift;
  if (a.lifeInsuranceGift ?? incoming.lifeInsuranceGift) merged.lifeInsuranceGift = a.lifeInsuranceGift ?? incoming.lifeInsuranceGift;
  return merged;
}

export function oracleApplyCarryforwards(
  target: TaxReturnInputDraft,
  existing: Partial<TaxReturnInputDraft>,
  incoming: Partial<TaxReturnInputDraft>,
): void {
  for (const field of ALL_CARRYFORWARD_SCALAR_KEYS) {
    const prev = existing[field] ?? 0;
    const next = incoming[field] ?? 0;
    const value = prev > 0 ? prev : next;
    if (value > 0) target[field] = value;
  }
  if (incoming.form2210 !== undefined) {
    target.form2210 = existing.form2210 === undefined ? incoming.form2210 : { ...incoming.form2210, ...existing.form2210 };
  }
  for (const key of ["form8606", "spouseForm8606"] as const) {
    if (existing[key] === undefined && incoming[key] !== undefined) target[key] = incoming[key];
    else if ((existing[key]?.priorBasisCents ?? 0) === 0 && (incoming[key]?.priorBasisCents ?? 0) > 0) {
      target[key] = { ...existing[key], priorBasisCents: incoming[key]?.priorBasisCents ?? 0 };
    }
  }
  const inPost = incoming.nolCarryforward?.post2017CarryforwardCents ?? 0;
  const inPre = incoming.nolCarryforward?.pre2018CarryforwardCents ?? 0;
  if (incoming.nolCarryforward && (inPost > 0 || inPre > 0)) {
    const exPost = existing.nolCarryforward?.post2017CarryforwardCents ?? 0;
    const exPre = existing.nolCarryforward?.pre2018CarryforwardCents ?? 0;
    target.nolCarryforward = {
      post2017CarryforwardCents: exPost > 0 ? exPost : inPost,
      pre2018CarryforwardCents: exPre > 0 ? exPre : inPre,
    };
  }
  const hasLedger = (l: TaxReturnInputDraft["carryoverLedger"]) =>
    l !== undefined && (l.entries.length > 0 || l.expectedDocuments.length > 0 || l.warnings.length > 0);
  const retainedSt = target.priorShortTermLossCarryforwardCents ?? existing.priorShortTermLossCarryforwardCents ?? 0;
  const filterIncomingSt = (entries: NonNullable<TaxReturnInputDraft["carryoverLedger"]>["entries"]) => {
    if (retainedSt <= 0) return entries;
    const stRows = entries.filter((e) => e.kind === "shortTerm");
    if (stRows.length === 0) return entries;
    const total = sumSafeCents(stRows.map((e) => e.amountCents));
    return total === retainedSt ? entries : entries.filter((e) => e.kind !== "shortTerm");
  };
  if (!hasLedger(existing.carryoverLedger) && hasLedger(incoming.carryoverLedger) && incoming.carryoverLedger !== undefined) {
    const filtered = filterIncomingSt(incoming.carryoverLedger.entries);
    if (filtered.length > 0 || incoming.carryoverLedger.expectedDocuments.length > 0) {
      target.carryoverLedger = { ...incoming.carryoverLedger, entries: filtered };
    }
  } else if (
    hasLedger(existing.carryoverLedger) &&
    hasLedger(incoming.carryoverLedger) &&
    existing.carryoverLedger !== undefined &&
    incoming.carryoverLedger !== undefined &&
    existing.carryoverLedger.sourceYear === incoming.carryoverLedger.sourceYear
  ) {
    const rowKey = (e: NonNullable<TaxReturnInputDraft["carryoverLedger"]>["entries"][number]) =>
      `${e.kind}|${e.originYear}|${e.source ?? ""}|${e.lossCategory ?? ""}|${e.wash?.acquisitionId ?? ""}|${e.wash?.lossLotId ?? ""}`;
    const existingKeys = new Set(existing.carryoverLedger.entries.map(rowKey));
    const entries = [...existing.carryoverLedger.entries];
    const incomingEntries = existing.carryoverLedger.entries.some((e) => e.kind === "shortTerm")
      ? incoming.carryoverLedger.entries
      : filterIncomingSt(incoming.carryoverLedger.entries);
    for (const entry of incomingEntries) {
      if (!existingKeys.has(rowKey(entry))) entries.push(entry);
    }
    const docKeys = new Set(existing.carryoverLedger.expectedDocuments.map((d) => `${d.form}|${d.issuer.trim()}`));
    const expectedDocuments = [...existing.carryoverLedger.expectedDocuments];
    for (const doc of incoming.carryoverLedger.expectedDocuments) {
      const k = `${doc.form}|${doc.issuer.trim()}`;
      if (!docKeys.has(k)) {
        docKeys.add(k);
        expectedDocuments.push(doc);
      }
    }
    const warningSet = new Set(existing.carryoverLedger.warnings);
    const warnings = [...existing.carryoverLedger.warnings];
    for (const w of incoming.carryoverLedger.warnings) {
      if (!warningSet.has(w)) {
        warningSet.add(w);
        warnings.push(w);
      }
    }
    target.carryoverLedger = { ...existing.carryoverLedger, entries, expectedDocuments, warnings };
  }
  const existingVintages = existing.foreignTaxCreditVintages ?? [];
  const incomingVintages = (incoming.foreignTaxCreditVintages ?? []).filter((v) => {
    if (v.basket === "passive") return (existing.priorForeignTaxCreditCarryforwardCents ?? 0) === 0;
    if (v.basket === "general") return (existing.priorForeignGeneralTaxCreditCarryforwardCents ?? 0) === 0;
    return (existing.priorForeignBranchTaxCreditCarryforwardCents ?? 0) === 0;
  });
  if (incomingVintages.length > 0) {
    if (existingVintages.length === 0) {
      target.foreignTaxCreditVintages = [...incomingVintages];
    } else {
      const vintageKeys = new Set(existingVintages.map((v) => `${v.basket}|${v.taxYear}`));
      const mergedVintages = [...existingVintages];
      for (const v of incomingVintages) {
        if (!vintageKeys.has(`${v.basket}|${v.taxYear}`)) mergedVintages.push(v);
      }
      target.foreignTaxCreditVintages = mergedVintages;
    }
  }
}

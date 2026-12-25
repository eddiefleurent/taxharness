import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import {
  FORM_8283_SECTION_A_ROWS,
  FORM_8283_SECTION_B_ROWS,
  form8283Triggered,
  mapForm8283Fields,
} from "../../src/export/federal/f8283-fields.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];

const ORACLE_LTC_CAPS: Record<TaxYear, readonly [number, number, number, number, number]> = {
  2022: [45_000, 85_000, 169_000, 451_000, 564_000],
  2023: [48_000, 89_000, 179_000, 477_000, 596_000],
  2024: [47_000, 88_000, 176_000, 471_000, 588_000],
  2025: [48_000, 90_000, 180_000, 481_000, 602_000],
  2026: [50_000, 93_000, 186_000, 496_000, 620_000],
};

const ORACLE_PER_DIEM_CENTS: Record<TaxYear, number> = { 2022: 39_000, 2023: 42_000, 2024: 41_000, 2025: 42_000, 2026: 43_000 };

const ORACLE_SPLIT_QCD_CAP_CENTS: Record<TaxYear, number> = { 2022: 0, 2023: 5_000_000, 2024: 5_300_000, 2025: 5_400_000, 2026: 5_500_000 };

const ORACLE_ANNUAL_QCD_CAP_CENTS: Record<TaxYear, number> = {
  2022: 10_000_000,
  2023: 10_000_000,
  2024: 10_500_000,
  2025: 10_800_000,
  2026: 11_100_000,
};

const ORACLE_ABLE_BASE_CENTS: Record<TaxYear, number> = {
  2022: 1_600_000,
  2023: 1_700_000,
  2024: 1_800_000,
  2025: 1_900_000,
  2026: 1_900_000,
};

const ORACLE_ABLE_POVERTY_CENTS: Record<TaxYear, { contiguous: number; alaska: number; hawaii: number }> = {
  2022: { contiguous: 1_288_000, alaska: 1_609_000, hawaii: 1_482_000 },
  2023: { contiguous: 1_359_000, alaska: 1_699_000, hawaii: 1_563_000 },
  2024: { contiguous: 1_458_000, alaska: 1_821_000, hawaii: 1_677_000 },
  2025: { contiguous: 1_506_000, alaska: 1_881_000, hawaii: 1_731_000 },
  2026: { contiguous: 1_565_000, alaska: 1_955_000, hawaii: 1_799_000 },
};

function baseReturn(taxYear: TaxYear, filingStatus: FilingStatus, wagesCents = 10_000_000): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 1_000_000 }],
    electItemized: true,
    federalDependentCredits: { dependents: [] },
  };
}

function oracleLtcCap(year: TaxYear, age: number): number {
  const tiers = ORACLE_LTC_CAPS[year];
  if (age <= 40) return tiers[0];
  if (age <= 50) return tiers[1];
  if (age <= 60) return tiers[2];
  if (age <= 70) return tiers[3];
  return tiers[4];
}

describe("Health and Giving engine modules (2022-2026 independent oracles)", () => {
  it("enforces IRC 213(d)(10) age-tiered LTC caps on Schedule A and SE health without double-counting", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.constantFrom(...STATUSES),
        fc.integer({ min: 25, max: 85 }),
        fc.integer({ min: 100_000, max: 1_000_000 }),
        (year, status, age, paidCents) => {
          const expectedCap = oracleLtcCap(year, age);
          const res = calculateReturn({
            ...baseReturn(year, status, 10_000_000),
            primaryAge: age,
            scheduleA: {
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: 0,
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              medicalExpensesCents: 1_000_000,
              otherItemizedCents: 0,
              longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: paidCents, insuredAge: age, qualifiedContract: true }],
            },
          });
          expect(res.invariants).toStrictEqual([]);
          const allowed = Math.min(paidCents, expectedCap);
          expect(res.federal.scheduleA?.medicalAdditions.ltcAllowedCents).toBe(allowed);
          const expectedMedical = Math.max(0, 1_000_000 + allowed - 750_000);
          expect(res.federal.scheduleA?.medicalDeductibleCents).toBe(expectedMedical);
        },
      ),
      { numRuns: 50 },
    );

    const sePlusScheduleA = calculateReturn({
      ...baseReturn(2025, "single", 0),
      primaryAge: 65,
      scheduleCNetProfitCents: 10_000_000,
      seHealthInsurance: { owner: "primary", premiumsPaidCents: 0, ltcPremiumsPaidCents: 600_000, ltcInsuredAge: 65 },
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
        longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: 600_000, insuredAge: 65, qualifiedContract: true }],
      },
    });
    expect(sePlusScheduleA.invariants).toStrictEqual([]);
    expect(sePlusScheduleA.federal.individualBreaks?.seHealthInsurance?.deductionCents).toBe(481_000);
    expect(sePlusScheduleA.federal.scheduleA?.medicalAdditions.ltcAllowedCents).toBe(0);
  });

  it("applies Reg. 1.213-1(e)(1)(iii) medical home improvement FMV offsets before the 7.5% AGI floor", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.integer({ min: 0, max: 3_000_000 }),
        (year, costCents, valueIncreaseCents) => {
          const res = calculateReturn({
            ...baseReturn(year, "single", 10_000_000),
            scheduleA: {
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: 0,
              charitableCashCents: 0,
              charitableNonCashCents: 0,
              medicalExpensesCents: 500_000,
              otherItemizedCents: 0,
              medicalHomeImprovements: [
                { description: "Wheelchair lift", costCents, homeValueIncreaseCents: valueIncreaseCents, disabilityAccessibility: false },
              ],
            },
          });
          expect(res.invariants).toStrictEqual([]);
          const netImprovement = Math.max(0, costCents - valueIncreaseCents);
          expect(res.federal.scheduleA?.medicalAdditions.homeImprovementsAllowedCents).toBe(netImprovement);
          expect(res.federal.scheduleA?.medicalDeductibleCents).toBe(Math.max(0, 500_000 + netImprovement - 750_000));
        },
      ),
      { numRuns: 40 },
    );
  });

  it("validates IRC 529A(b)(2)(B)(ii) ABLE to Work caps and includes eligible ABLE contributions in Form 8880 Saver's Credit", () => {
    for (const year of YEARS) {
      for (const region of ["contiguous", "alaska", "hawaii"] as const) {
        const povertyCap = ORACLE_ABLE_POVERTY_CENTS[year][region];
        const expectedTotalCap = ORACLE_ABLE_BASE_CENTS[year] + povertyCap;
        const res = calculateReturn({
          ...baseReturn(year, "single", 2_000_000),
          electItemized: false,
          saversCredit: {
            primary: {
              contributionsCents: 0,
              distributionsCents: 0,
              ineligible: false,
              ableContributionsCents: expectedTotalCap + 50_000,
              ableDesignatedBeneficiary: true,
              ableToWorkEarnedIncomeCents: povertyCap + 100_000,
              ableEmployerPlanParticipant: false,
              ableJurisdiction: region,
            },
          },
        });
        expect(res.invariants).toStrictEqual([]);
        const savers = res.federal.individualBreaks?.saversCredit;
        expect(savers?.primaryAbleCapCents).toBe(expectedTotalCap);
        expect(savers?.primaryAbleEligibleCents).toBe(expectedTotalCap);
        expect(savers?.primaryAbleExcessCents).toBe(50_000);
        expect(savers?.primaryContributionBaseCents).toBe(200_000);
        expect(res.warnings.some((w) => w.code === "SAVERS_ABLE_EXCESS_CONTRIBUTION")).toBe(true);
      }
    }

    const employerPlanParticipant = calculateReturn({
      ...baseReturn(2026, "single", 2_000_000),
      electItemized: false,
      saversCredit: {
        primary: {
          contributionsCents: 0,
          distributionsCents: 0,
          ineligible: false,
          ableContributionsCents: 2_500_000,
          ableDesignatedBeneficiary: true,
          ableToWorkEarnedIncomeCents: 1_500_000,
          ableEmployerPlanParticipant: true,
          ableJurisdiction: "contiguous",
        },
      },
    });
    expect(employerPlanParticipant.federal.individualBreaks?.saversCredit?.primaryAbleCapCents).toBe(1_900_000);
    expect(employerPlanParticipant.federal.individualBreaks?.saversCredit?.primaryAbleExcessCents).toBe(600_000);
  });

  it("computes IRC 101(g) accelerated death benefit exclusions and routes taxable excess to Other Income", () => {
    for (const year of YEARS) {
      const termRes = calculateReturn({
        ...baseReturn(year, "single", 5_000_000),
        acceleratedDeathBenefits: {
          grossBenefitsReceivedCents: 15_000_000,
          illnessStatus: "terminally_ill",
          qualifiedLongTermCareCostsCents: 0,
          reimbursementsCents: 0,
          certifiedDays: 0,
          isPerDiem: true,
          viaticalSettlementProviderLicensed: true,
          form1099LtcReceived: true,
        },
      });
      expect(termRes.invariants).toStrictEqual([]);
      expect(termRes.federal.individualBreaks?.acceleratedDeathBenefits?.excludedCents).toBe(15_000_000);
      expect(termRes.federal.individualBreaks?.acceleratedDeathBenefits?.taxableExcessCents).toBe(0);
      expect(termRes.federal.otherIncomeCents).toBe(0);
      expect(termRes.warnings.some((w) => w.code === "FORM_1099_LTC_RECONCILIATION")).toBe(true);

      const days = 100;
      const perDiemLimit = days * ORACLE_PER_DIEM_CENTS[year];
      const gross = perDiemLimit + 250_000;
      const chronicRes = calculateReturn({
        ...baseReturn(year, "single", 5_000_000),
        acceleratedDeathBenefits: {
          grossBenefitsReceivedCents: gross,
          illnessStatus: "chronically_ill",
          qualifiedLongTermCareCostsCents: 1_000_000,
          reimbursementsCents: 50_000,
          certifiedDays: days,
          isPerDiem: true,
          viaticalSettlementProviderLicensed: true,
          form1099LtcReceived: true,
        },
      });
      expect(chronicRes.invariants).toStrictEqual([]);
      const expectedExcluded = perDiemLimit - 50_000;
      const expectedTaxable = gross - expectedExcluded;
      expect(chronicRes.federal.individualBreaks?.acceleratedDeathBenefits?.excludedCents).toBe(expectedExcluded);
      expect(chronicRes.federal.individualBreaks?.acceleratedDeathBenefits?.taxableExcessCents).toBe(expectedTaxable);
      expect(chronicRes.federal.otherIncomeCents).toBe(expectedTaxable);
    }
  });

  it("enforces IRC 408(d)(8)(F) one-time split-interest QCD caps within the annual QCD limit", () => {
    for (const year of YEARS) {
      const splitCap = ORACLE_SPLIT_QCD_CAP_CENTS[year];
      const annualCap = ORACLE_ANNUAL_QCD_CAP_CENTS[year];
      const res = calculateReturn({
        ...baseReturn(year, "single", 0),
        primaryAge: 73,
        form1099Rs: [
          {
            id: "r1",
            payer: "IRA Custodian",
            owner: "primary",
            box1GrossDistributionCents: 15_000_000,
            box2aTaxableAmountCents: 15_000_000,
            box4FedWithheldCents: 0,
            box7DistributionCode: "7",
            iraSepSimple: true,
          },
        ],
        qcd: {
          primary: {
            distributionCents: 7_000_000,
            age70HalfOrOlder: true,
            postAge70HalfDeductibleIraCents: 0,
            priorReducedQcdCents: 0,
            splitInterestDistributionCents: 6_000_000,
            splitInterestElection: true,
            priorSplitInterestElectionUsed: false,
          },
        },
      });
      expect(res.invariants).toStrictEqual([]);
      const qcd = res.federal.individualBreaks?.qcd;
      expect(qcd?.splitInterestCapPerTaxpayerCents).toBe(splitCap);
      expect(qcd?.primary.splitInterestAllowedCents).toBe(Math.min(6_000_000, splitCap));
      const expectedExcluded = Math.min(7_000_000 + Math.min(6_000_000, splitCap), annualCap);
      expect(qcd?.excludedQcdCents).toBe(expectedExcluded);
    }
  });

  it("computes volunteer mileage, conservation easements (50%/100% AGI & 15-yr carryover), and specialized non-cash gifts", () => {
    fc.assert(
      fc.property(fc.constantFrom(...YEARS), fc.integer({ min: 1, max: 10_000 }), (year, miles) => {
        const res = calculateReturn({
          ...baseReturn(year, "single", 10_000_000),
          scheduleA: {
            stateAndLocalTaxesCents: 0,
            mortgageInterestCents: 0,
            charitableCashCents: 0,
            charitableNonCashCents: 0,
            medicalExpensesCents: 0,
            otherItemizedCents: 0,
            charitableVolunteerMiles: miles,
          },
        });
        expect(res.invariants).toStrictEqual([]);
        const expectedMileage = miles * 14;
        expect(res.federal.scheduleA?.specializedCharity.volunteerMileageCents).toBe(expectedMileage);
        const floor = year === 2026 ? 50_000 : 0;
        expect(res.federal.scheduleA?.charitableCashDeductibleCents).toBe(Math.max(0, expectedMileage - floor));
      }),
      { numRuns: 30 },
    );

    const easementNonFarmer = calculateReturn({
      ...baseReturn(2025, "single", 10_000_000),
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 1_000_000,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
        conservationEasement: { fairMarketValueCents: 8_000_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
      },
    });
    expect(easementNonFarmer.invariants).toStrictEqual([]);
    expect(easementNonFarmer.federal.scheduleA?.charitableConservationDeductibleCents).toBe(4_000_000);
    expect(easementNonFarmer.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(4_000_000);
    expect(easementNonFarmer.warnings.some((w) => w.code === "CHARITABLE_FORM_8283_APPRAISAL_REVIEW")).toBe(true);

    const easementFarmer = calculateReturn({
      ...baseReturn(2025, "single", 10_000_000),
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 1_000_000,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
        conservationEasement: { fairMarketValueCents: 9_500_000, qualifiedFarmerOrRancher: true, priorYearCarryforwardCents: 0 },
      },
    });
    expect(easementFarmer.federal.scheduleA?.charitableConservationDeductibleCents).toBe(9_000_000);
    expect(easementFarmer.federal.scheduleA?.charitableConservationCarryoverOutCents).toBe(500_000);

    const specializedRes = calculateReturn({
      ...baseReturn(2025, "mfj", 50_000_000),
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
        charitableGiftAnnuity: {
          propertyType: "appreciated_property",
          transferFmvCents: 10_000_000,
          adjustedBasisCents: 4_000_000,
          annuityPresentValueCents: 6_000_000,
          longTermCapitalGainProperty: true,
        },
        residenceRemainder: {
          certifiedRemainderValueCents: 3_000_000,
          propertyFmvCents: 20_000_000,
          adjustedBasisCents: 8_000_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: true,
        },
        museumArtGift: { fairMarketValueCents: 2_000_000, adjustedBasisCents: 500_000, relatedUseCertified: false, heldLongTerm: true },
        lifeInsuranceGift: { fairMarketValueCents: 1_500_000, costBasisCents: 900_000, charityIsOwnerAndBeneficiary: true },
      },
    });
    expect(specializedRes.invariants).toStrictEqual([]);
    const spec = specializedRes.federal.scheduleA?.specializedCharity;
    expect(spec?.giftAnnuityNonCash30Cents).toBe(4_000_000);
    expect(spec?.giftAnnuityBargainSaleGainCents).toBe(3_600_000);
    expect(spec?.residenceRemainder30Cents).toBe(3_000_000);
    expect(spec?.museumArt50Cents).toBe(500_000);
    expect(spec?.lifeInsurance50Cents).toBe(900_000);
    expect(specializedRes.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(8_400_000);
    expect(specializedRes.warnings.some((w) => w.code === "CHARITABLE_GIFT_ANNUITY_FORM_1099R_REVIEW")).toBe(true);
  });

  it("preserves charityConservation carryovers for 15 years while expiring ordinary charity after 5 years", () => {
    const input = TaxReturnInputSchema.parse({
      ...baseReturn(2025, "single", 10_000_000),
      scheduleA: {
        stateAndLocalTaxesCents: 0,
        mortgageInterestCents: 0,
        charitableCashCents: 0,
        charitableNonCashCents: 0,
        medicalExpensesCents: 0,
        otherItemizedCents: 0,
        conservationEasement: { fairMarketValueCents: 7_000_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
      },
      carryoverLedger: {
        version: 1,
        reviewed: true,
        sourceYear: 2024,
        provenance: "user_attested",
        entries: [
          { kind: "charityCash", amountCents: 100_000, originYear: 2020, provenance: "user_attested" },
          { kind: "charityNonCash", amountCents: 200_000, originYear: 2021, provenance: "user_attested" },
          { kind: "charityConservation", amountCents: 300_000, originYear: 2011, provenance: "user_attested" },
          { kind: "charityConservation", amountCents: 400_000, originYear: 2010, provenance: "user_attested" },
        ],
        expectedDocuments: [],
        warnings: ["Prior attested carryovers"],
      },
    });
    const res = calculateReturn(input);
    const rolled = rollForward(res, input);
    const entries = rolled.carryoverLedger.entries;
    expect(entries.some((e) => e.kind === "charityCash" && e.originYear === 2020)).toBe(false);
    expect(entries.some((e) => e.kind === "charityNonCash" && e.originYear === 2021)).toBe(true);
    expect(entries.some((e) => e.kind === "charityConservation" && e.originYear === 2011)).toBe(true);
    expect(entries.some((e) => e.kind === "charityConservation" && e.originYear === 2010)).toBe(false);
    expect(entries.some((e) => e.kind === "charityConservation" && e.originYear === 2025 && e.amountCents === 2_000_000)).toBe(true);
  });

  it("allows 100% of Rev. Rul. 87-106 disability accessibility home improvements regardless of home value increase", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 500_000, max: 3_000_000 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        (costCents, valueIncreaseCents) => {
          const input = TaxReturnInputSchema.parse({
            ...baseReturn(2025, "single", 5_000_000),
            scheduleA: {
              medicalExpensesCents: 0,
              medicalHomeImprovements: [
                { description: "Entrance ramp", costCents, homeValueIncreaseCents: valueIncreaseCents, disabilityAccessibility: true },
              ],
            },
          });
          const res = calculateReturn(input);
          expect(res.invariants).toStrictEqual([]);
          const ma = res.federal.scheduleA?.medicalAdditions;
          expect(ma?.homeImprovementsAllowedCents).toBe(costCents);
          expect(ma?.homeImprovementsValueOffsetCents).toBe(0);
        },
      ),
      { numRuns: 20 },
    );
  });

  it("maps Schedule A PDF lines cleanly for LTC premiums, medical home improvements, and conservation easements", () => {
    const input = TaxReturnInputSchema.parse({
      ...baseReturn(2025, "single", 10_000_000),
      primaryAge: 65,
      scheduleA: {
        medicalExpensesCents: 500_000,
        longTermCarePremiums: [{ owner: "primary", premiumsPaidCents: 400_000, insuredAge: 65, qualifiedContract: true }],
        medicalHomeImprovements: [
          { description: "Ramp", costCents: 300_000, homeValueIncreaseCents: 100_000, disabilityAccessibility: true },
        ],
        charitableCashCents: 200_000,
        conservationEasement: { fairMarketValueCents: 2_000_000, qualifiedFarmerOrRancher: false, priorYearCarryforwardCents: 0 },
      },
    });
    const res = calculateReturn(input);
    expect(res.invariants).toStrictEqual([]);
    const mapped = mapScheduleAFields(input, res);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_A_FIELDS.line1Medical]).toBe("12,000.00");
    expect(mapped.text[SCHEDULE_A_FIELDS.line4MedicalDeduction]).toBe("4,500.00");
    expect(mapped.text[SCHEDULE_A_FIELDS.line11CharityCash]).toBe("2,000.00");
    expect(mapped.text[SCHEDULE_A_FIELDS.line12CharityNonCash]).toBe("20,000.00");
    expect(mapped.text[SCHEDULE_A_FIELDS.line14Charity]).toBe("22,000.00");
    expect(mapped.text[SCHEDULE_A_FIELDS.line17Total]).toBe("26,500.00");
  });

  it("property: direct schema parse defaults unverified death benefits and insolvency elections to false", () => {
    for (const taxYear of YEARS) {
      for (const filingStatus of STATUSES) {
        const parsed = TaxReturnInputSchema.parse({ ...baseReturn(taxYear, filingStatus), acceleratedDeathBenefits: {}, form982: {} });
        expect(parsed.acceleratedDeathBenefits?.isPerDiem).toBe(false);
        expect(parsed.acceleratedDeathBenefits?.viaticalSettlementProviderLicensed).toBe(false);
        expect(parsed.form982?.insolvency).toBe(false);
      }
    }
  });

  it("property: IRC 170(f)(11)(C) disallows unappraised residence remainders over $5,000, blocks readiness, and aligns Form 8283", () => {
    const amountArb = fc.oneof(
      fc.integer({ min: 1_000, max: 4_999 }).map((d) => d * 100),
      fc.constant(500_000),
      fc.integer({ min: 5_001, max: 40_000 }).map((d) => d * 100),
    );
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        amountArb,
        amountArb,
        fc.integer({ min: 1_000, max: 50_000 }).map((d) => d * 100),
        (qualifiedAppraisalObtained, heldLongTerm, certifiedRemainderValueCents, adjustedBasisCents, propertyFmvCents) => {
          const cappedVal = propertyFmvCents > 0 ? Math.min(certifiedRemainderValueCents, propertyFmvCents) : certifiedRemainderValueCents;
          const unadjustedDeduction = heldLongTerm ? cappedVal : Math.min(cappedVal, adjustedBasisCents);
          const isDisallowed = !qualifiedAppraisalObtained && unadjustedDeduction > 500_000;
          const expectedDeduction = isDisallowed ? 0 : unadjustedDeduction;

          const input = TaxReturnInputSchema.parse({
            ...baseReturn(2025, "single", 30_000_000),
            roundingMode: "wholeDollar",
            w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: 30_000_000, box2FedWithheldCents: 10_000_000 }],
            scheduleA: {
              stateAndLocalTaxesCents: 1_000_000,
              mortgageInterestCents: 2_000_000,
              residenceRemainder: {
                certifiedRemainderValueCents,
                propertyFmvCents,
                adjustedBasisCents,
                heldLongTerm,
                qualifiedAppraisalObtained,
              },
            },
          });
          const res = calculateReturn(input);
          expect(res.invariants).toStrictEqual([]);

          const spec = res.federal.scheduleA?.specializedCharity;
          expect(spec?.residenceRemainder30Cents).toBe(heldLongTerm ? expectedDeduction : 0);
          expect(spec?.residenceRemainder50Cents).toBe(heldLongTerm ? 0 : expectedDeduction);
          expect(res.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(expectedDeduction);

          const hasBlockingWarning = res.warnings.some((w) => w.code === "RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");
          expect(hasBlockingWarning).toBe(isDisallowed);

          const readiness = filingReadiness(input, res);
          expect(readiness.status).toBe(isDisallowed ? "draft" : "ready");
          expect(readiness.reasons.some((r) => r.code === "RESIDENCE_REMAINDER_APPRAISAL_REQUIRED")).toBe(isDisallowed);

          const mapped = mapForm8283Fields(input, res);
          if (isDisallowed) {
            expect(form8283Triggered(input, res)).toBe(false);
            expect(Object.keys(mapped.text)).toStrictEqual([]);
          } else if (expectedDeduction > 50_000) {
            expect(form8283Triggered(input, res)).toBe(true);
            if (expectedDeduction <= 500_000) {
              expect(mapped.text[FORM_8283_SECTION_A_ROWS[0].method]).toBe(
                qualifiedAppraisalObtained ? "Qualified appraisal" : "Actuarial / FMV",
              );
              expect(mapped.text[FORM_8283_SECTION_B_ROWS[0].deductionClaimed]).toBeUndefined();
            } else {
              expect(mapped.text[FORM_8283_SECTION_B_ROWS[0].deductionClaimed]).toBeDefined();
            }
          }
        },
      ),
      { numRuns: 60 },
    );

    const exactCentOver = TaxReturnInputSchema.parse({
      ...baseReturn(2025, "single", 30_000_000),
      scheduleA: {
        stateAndLocalTaxesCents: 1_000_000,
        mortgageInterestCents: 2_000_000,
        residenceRemainder: {
          certifiedRemainderValueCents: 500_001,
          propertyFmvCents: 10_000_000,
          adjustedBasisCents: 5_000_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: false,
        },
      },
    });
    const exactCentOverRes = calculateReturn(exactCentOver);
    expect(exactCentOverRes.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(exactCentOverRes.warnings.some((w) => w.code === "RESIDENCE_REMAINDER_APPRAISAL_REQUIRED")).toBe(true);

    const combinedInput = TaxReturnInputSchema.parse({
      ...baseReturn(2025, "single", 30_000_000),
      scheduleA: {
        stateAndLocalTaxesCents: 1_000_000,
        mortgageInterestCents: 2_000_000,
        charitableNonCashCents: 100_000,
        residenceRemainder: {
          certifiedRemainderValueCents: 1_500_000,
          propertyFmvCents: 10_000_000,
          adjustedBasisCents: 5_000_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: false,
        },
      },
    });
    const combinedRes = calculateReturn(combinedInput);
    expect(combinedRes.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(100_000);
    const combinedMapped = mapForm8283Fields(combinedInput, combinedRes);
    expect(combinedMapped.text[FORM_8283_SECTION_A_ROWS[0].description]).toContain("Noncash charitable contributions");
    expect(combinedMapped.text[FORM_8283_SECTION_A_ROWS[1].description]).toBeUndefined();
    expect(combinedMapped.text[FORM_8283_SECTION_B_ROWS[0].description]).toBeUndefined();
  });
});

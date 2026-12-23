import { describe, expect, it } from "vitest";
import { TAX_YEARS, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function baseReturn(taxYear: TaxYear, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Tech Co", box1WagesCents: d(300_000), box2FedWithheldCents: d(50_000) }],
    ...overrides,
  };
}

describe("Rental safe harbors and Rev. Proc. 2005-14 combined 121/1031 properties (2022-2026)", () => {
  it("property: Form 8582 treats materially participating short-term rentals (avg stay <= 7 days) as non-passive without REPS", () => {
    runProperty({
      name: "form-8582-short-term-rental-loophole",
      runs: 40,
      baseSeed: 0x469a_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        avgStay: rng.int(1, 14),
        materialParticipation: rng.bool(),
        rentsCents: rng.cents(15_000, 40_000, false),
        expensesCents: rng.cents(45_000, 90_000, false),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            realEstateProfessional: false,
            scheduleEProperties: [
              {
                address: "Mountain Cabin",
                propertyType: "3",
                rentsReceivedCents: g.rentsCents,
                depreciationCents: g.expensesCents,
                averageGuestStayDays: g.avgStay,
                materialParticipation: g.materialParticipation,
                activeRentalParticipation: true,
              },
            ],
          }),
        );
        const netLoss = g.expensesCents - g.rentsCents;
        const activity = res.federal.form8582?.activities[0];
        const qualifiesStr = g.avgStay <= 7 && g.materialParticipation;
        expect(res.invariants).toEqual([]);
        expect(activity?.treatedAsNonPassive).toBe(qualifiesStr);
        if (qualifiesStr) {
          expect(res.federal.passiveLossDisallowedCents).toBe(0);
          expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(-netLoss);
        } else {
          expect(res.federal.passiveLossDisallowedCents).toBe(netLoss);
          expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(0);
        }
        if (g.avgStay <= 7 && !g.materialParticipation) {
          expect(res.warnings.some((w) => w.code === "SCHEDULE_E_STR_MATERIAL_PARTICIPATION_REQUIRED")).toBe(true);
        }
      },
    });
  });

  it("property: short-term rentals (avg stay <= 7 days) without material participation never receive the $25,000 special allowance", () => {
    runProperty({
      name: "form-8582-short-term-rental-no-special-allowance",
      runs: 40,
      baseSeed: 0x469b_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        avgStay: rng.int(1, 14),
        rentsCents: rng.cents(10_000, 20_000, false),
        lossCents: rng.cents(2_000, 20_000, false),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            w2s: [{ id: "w1", owner: "primary", employer: "Tech Co", box1WagesCents: d(60_000), box2FedWithheldCents: d(5_000) }],
            scheduleEProperties: [
              {
                address: "Beach Cottage",
                propertyType: "3",
                rentsReceivedCents: g.rentsCents,
                depreciationCents: g.rentsCents + g.lossCents,
                averageGuestStayDays: g.avgStay,
                materialParticipation: false,
                activeRentalParticipation: true,
              },
            ],
          }),
        );
        expect(res.invariants).toEqual([]);
        if (g.avgStay <= 7) {
          expect(res.federal.passiveLossDisallowedCents).toBe(g.lossCents);
          expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(0);
        } else {
          expect(res.federal.passiveLossDisallowedCents).toBe(0);
          expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(-g.lossCents);
        }
      },
    });
  });

  it("property: small landlord safe harbor enforces $1M basis, $10M receipts, and min(2% basis, $10k) annual cap", () => {
    runProperty({
      name: "schedule-e-small-landlord-safe-harbor",
      runs: 40,
      baseSeed: 0x263b_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        buildingBasisCents: rng.pick([d(200_000), d(400_000), d(600_000), d(900_000), d(1_200_000)]),
        grossReceiptsCents: rng.pick([d(100_000), d(5_000_000), d(12_000_000)]),
        baseRepairsCents: rng.cents(0, 2_000, false),
        qualifyingCents: rng.cents(1_000, 12_000, false),
      }),
      check: (g) => {
        const res = calculateReturn(
          baseReturn(g.taxYear, {
            scheduleEProperties: [
              {
                address: "Duplex",
                rentsReceivedCents: d(50_000),
                repairsCents: g.baseRepairsCents,
                materialParticipation: true,
                averageGuestStayDays: 4,
                smallLandlordSafeHarbor: {
                  electSafeHarbor: true,
                  unadjustedBuildingBasisCents: g.buildingBasisCents,
                  averageAnnualGrossReceiptsCents: g.grossReceiptsCents,
                  qualifyingMaintenanceAndImprovementsCents: g.qualifyingCents,
                },
              },
            ],
          }),
        );
        const eligible = g.buildingBasisCents <= d(1_000_000) && g.grossReceiptsCents <= d(10_000_000);
        const cap = Math.min(Math.round(g.buildingBasisCents * 0.02), d(10_000));
        const withinCap = eligible && g.baseRepairsCents + g.qualifyingCents <= cap;
        const oracleExpensed = withinCap ? g.qualifyingCents : 0;
        expect(res.invariants).toEqual([]);
        expect(res.federal.scheduleEOrdinaryIncomeCents).toBe(d(50_000) - g.baseRepairsCents - oracleExpensed);
        if (!eligible) {
          expect(res.warnings.some((w) => w.code === "SCHEDULE_E_SMALL_LANDLORD_INELIGIBLE")).toBe(true);
        } else if (!withinCap) {
          expect(res.warnings.some((w) => w.code === "SCHEDULE_E_SMALL_LANDLORD_CAP_EXCEEDED")).toBe(true);
        } else {
          expect(res.warnings.some((w) => w.code === "SCHEDULE_E_SMALL_LANDLORD_ELECTION_STATEMENT")).toBe(true);
        }
      },
    });
  });

  it("property: Rev. Proc. 2005-14 applies IRC 121 before 1031, limits boot above exclusion, and conserves replacement basis", () => {
    runProperty({
      name: "form-8824-rev-proc-2005-14-oracle",
      runs: 45,
      baseSeed: 0x2005_1426,
      generate: (rng) => {
        const filingStatus = rng.pick(["single", "mfj"] as const);
        const basisCents = rng.cents(150_000, 350_000, false);
        const cashBootCents = rng.cents(0, 350_000, false);
        const fmvReceivedCents = rng.cents(400_000, 900_000, false);
        const sec1250Cents = rng.cents(0, 80_000, false);
        return { taxYear: rng.pick(TAX_YEARS), filingStatus, basisCents, cashBootCents, fmvReceivedCents, sec1250Cents };
      },
      check: (g) => {
        const res = calculateReturn({
          taxYear: g.taxYear,
          filingStatus: g.filingStatus,
          state: "none",
          roundingMode: "cents",
          w2s: [],
          homeSale: {
            salePriceCents: g.fmvReceivedCents + g.cashBootCents,
            adjustedBasisCents: g.basisCents,
            unrecapturedSection1250GainCents: g.sec1250Cents,
            ownershipMonths: 36,
            useMonths: 36,
            spouseOwnershipMonths: g.filingStatus === "mfj" ? 36 : undefined,
            spouseUseMonths: g.filingStatus === "mfj" ? 36 : undefined,
          },
          form8824: {
            relinquishedBasisCents: g.basisCents,
            likeKindFmvReceivedCents: g.fmvReceivedCents,
            cashBootReceivedCents: g.cashBootCents,
            unrecapturedSection1250GainCents: g.sec1250Cents,
            isRealProperty: true,
            combinedSection121Exclusion: true,
          },
        });
        const f8824 = res.federal.form8824;
        const cap = g.filingStatus === "mfj" ? d(500_000) : d(250_000);
        const realized = g.fmvReceivedCents + g.cashBootCents - g.basisCents;
        const nonDepGain = Math.max(0, realized - Math.min(realized, g.sec1250Cents));
        const oracle121 = Math.min(nonDepGain, cap);
        const remGain = Math.max(0, realized - oracle121);
        const oracleRecognized = Math.min(remGain, Math.max(0, g.cashBootCents - oracle121));
        const oracleDeferred = remGain - oracleRecognized;
        const oracleNewBasis = g.fmvReceivedCents - oracleDeferred;
        expect(res.invariants).toEqual([]);
        expect(f8824?.section121ExcludedGainCents).toBe(oracle121);
        expect(f8824?.recognizedGainCents).toBe(oracleRecognized);
        expect(f8824?.deferredGainCents).toBe(oracleDeferred);
        expect(f8824?.newBasisCents).toBe(oracleNewBasis);
        expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(oracleRecognized);
        expect(res.warnings.some((w) => w.code === "FORM_8824_SECTION_121_COMBINED_EXCHANGE")).toBe(true);
      },
    });
  });
});

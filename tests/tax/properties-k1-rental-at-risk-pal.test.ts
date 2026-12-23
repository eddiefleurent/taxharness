import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollars = (n: number) => n * 100;
const TAX_YEARS = [2022, 2023, 2024, 2025, 2026] as const;
const WAGES_ABOVE_PAL_PHASEOUT = dollars(250_000);

function wages(cents: number) {
  return [{ id: "w1", employer: "Employer", owner: "primary" as const, box1WagesCents: cents, box2FedWithheldCents: 0 }];
}

interface OracleParams {
  wagesCents: number;
  currentOrdinaryCents: number;
  currentRentalCents: number;
  priorAtRiskCarryoverCents: number;
  materialParticipation: boolean;
  realEstateProfessional: boolean;
  otherPassiveIncomeCents: number;
}

function independentAtRiskPalOracle(p: OracleParams) {
  const tradeWeight = Math.abs(p.currentOrdinaryCents);
  const rentalWeight = Math.abs(p.currentRentalCents);
  let priorTrade = p.priorAtRiskCarryoverCents;
  let priorRental = 0;
  if (tradeWeight === 0 && rentalWeight > 0) {
    priorTrade = 0;
    priorRental = p.priorAtRiskCarryoverCents;
  } else if (tradeWeight > 0 && rentalWeight > 0) {
    const whole = BigInt(tradeWeight) + BigInt(rentalWeight);
    priorTrade = Number((BigInt(p.priorAtRiskCarryoverCents) * BigInt(tradeWeight) * 2n + whole) / (whole * 2n));
    priorRental = p.priorAtRiskCarryoverCents - priorTrade;
  }
  const tradeNet = p.currentOrdinaryCents - priorTrade;
  const rentalNet = p.currentRentalCents - priorRental;
  const tradePassive = !p.materialParticipation;
  const rentalPassive = !(p.realEstateProfessional && p.materialParticipation);
  const passiveNet = (tradePassive ? tradeNet : 0) + (rentalPassive ? rentalNet : 0);
  const nonpassiveNet = (tradePassive ? 0 : tradeNet) + (rentalPassive ? 0 : rentalNet);
  const passiveLoss = Math.max(0, -passiveNet);
  const passiveAllowed = Math.min(passiveLoss, p.otherPassiveIncomeCents);
  const passiveSuspended = passiveLoss - passiveAllowed;
  const agiCents = p.wagesCents + p.otherPassiveIncomeCents + nonpassiveNet + (passiveNet >= 0 ? passiveNet : -passiveAllowed);
  const expectsMixedWarning = p.priorAtRiskCarryoverCents > 0 && tradeWeight > 0 && rentalWeight > 0 && tradePassive !== rentalPassive;
  return { passiveNet, nonpassiveNet, passiveAllowed, passiveSuspended, agiCents, expectsMixedWarning };
}

describe("K-1 rental at-risk carryover routing through Form 8582", () => {
  it("suspends released prior-year at-risk losses on Form 8582 for a non-REP rental K-1 across 2022 through 2026", () => {
    for (const taxYear of TAX_YEARS) {
      const baseline = calculateReturn(
        TaxReturnInputSchema.parse({ taxYear, filingStatus: "single", w2s: wages(WAGES_ABOVE_PAL_PHASEOUT) }),
      );
      const withRentalK1 = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          realEstateProfessional: false,
          w2s: wages(WAGES_ABOVE_PAL_PHASEOUT),
          partnershipBases: [{ id: "b1", entityName: "Oak Rental LP", k1Id: "k1", beginningBasisCents: dollars(100_000) }],
          atRiskActivities: [
            {
              id: "a1",
              activityName: "Oak Rental LP",
              k1Id: "k1",
              beginningAtRiskCents: dollars(100_000),
              priorYearNondeductibleCents: dollars(30_000),
            },
          ],
          scheduleK1s: [
            { id: "k1", entityName: "Oak Rental LP", form: "1065", materialParticipation: true, netRentalRealEstateCents: -dollars(1_000) },
          ],
        }),
      );
      const row = withRentalK1.federal.scheduleK1Waterfall?.rows[0];
      expect(row?.priorAtRiskUsedCents).toBe(dollars(30_000));
      expect(row?.passiveNetCents).toBe(-dollars(31_000));
      expect(row?.nonpassiveNetCents).toBe(0);
      expect(row?.passiveSuspendedCents).toBe(dollars(31_000));
      expect(withRentalK1.federal.agiCents).toBe(baseline.federal.agiCents);
      expect(withRentalK1.federal.totalTaxCents).toBe(baseline.federal.totalTaxCents);
      expect(withRentalK1.invariants).toEqual([]);
      expect(withRentalK1.warnings.map((w) => w.code)).not.toContain("PASS_THROUGH_K1_MIXED_AT_RISK_CARRYOVER_SPLIT");
    }
  });

  it("keeps released prior-year at-risk losses nonpassive for REP rental K-1s and material trade K-1s", () => {
    for (const taxYear of TAX_YEARS) {
      const repRental = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          realEstateProfessional: true,
          w2s: wages(WAGES_ABOVE_PAL_PHASEOUT),
          partnershipBases: [{ id: "b1", entityName: "Oak Rental LP", k1Id: "k1", beginningBasisCents: dollars(100_000) }],
          atRiskActivities: [
            {
              id: "a1",
              activityName: "Oak Rental LP",
              k1Id: "k1",
              beginningAtRiskCents: dollars(100_000),
              priorYearNondeductibleCents: dollars(30_000),
            },
          ],
          scheduleK1s: [
            { id: "k1", entityName: "Oak Rental LP", form: "1065", materialParticipation: true, netRentalRealEstateCents: -dollars(1_000) },
          ],
        }),
      );
      const repRow = repRental.federal.scheduleK1Waterfall?.rows[0];
      expect(repRow?.nonpassiveNetCents).toBe(-dollars(31_000));
      expect(repRow?.passiveNetCents).toBe(0);
      expect(repRow?.passiveSuspendedCents).toBe(0);
      expect(repRental.federal.agiCents).toBe(WAGES_ABOVE_PAL_PHASEOUT - dollars(31_000));

      const materialTrade = calculateReturn(
        TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          realEstateProfessional: false,
          w2s: wages(WAGES_ABOVE_PAL_PHASEOUT),
          partnershipBases: [{ id: "b1", entityName: "Ops LP", k1Id: "k1", beginningBasisCents: dollars(100_000) }],
          atRiskActivities: [
            {
              id: "a1",
              activityName: "Ops LP",
              k1Id: "k1",
              beginningAtRiskCents: dollars(100_000),
              priorYearNondeductibleCents: dollars(30_000),
            },
          ],
          scheduleK1s: [
            { id: "k1", entityName: "Ops LP", form: "1065", materialParticipation: true, ordinaryBusinessCents: -dollars(1_000) },
          ],
        }),
      );
      const tradeRow = materialTrade.federal.scheduleK1Waterfall?.rows[0];
      expect(tradeRow?.nonpassiveNetCents).toBe(-dollars(31_000));
      expect(tradeRow?.passiveNetCents).toBe(0);
      expect(tradeRow?.passiveSuspendedCents).toBe(0);
      expect(materialTrade.federal.agiCents).toBe(WAGES_ABOVE_PAL_PHASEOUT - dollars(31_000));
    }
  });

  it("matches the independent Form 6198 and Form 8582 oracle for pure rental, pure trade, and mixed K-1s across 2022 through 2026", () => {
    const nonZeroCents = fc.oneof(fc.integer({ min: -5_000_000, max: -100 }), fc.integer({ min: 100, max: 5_000_000 }));
    const kinds = ["rentalOnly", "otherRentalOnly", "tradeOnly", "mixed"] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...TAX_YEARS),
        fc.constantFrom(...kinds),
        nonZeroCents,
        nonZeroCents,
        fc.integer({ min: 0, max: 6_000_000 }),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 0, max: 3_000_000 }),
        (taxYear, kind, ordinaryAmt, rentalAmt, priorCarryover, materialParticipation, realEstateProfessional, otherPassiveIncome) => {
          const currentOrdinaryCents = kind === "tradeOnly" || kind === "mixed" ? ordinaryAmt : 0;
          const currentRentalCents = kind === "rentalOnly" || kind === "otherRentalOnly" || kind === "mixed" ? rentalAmt : 0;
          const basisAndAtRisk = 20_000_000;
          const input = TaxReturnInputSchema.parse({
            taxYear,
            filingStatus: "single",
            realEstateProfessional,
            w2s: wages(WAGES_ABOVE_PAL_PHASEOUT),
            partnershipBases: [{ id: "b1", entityName: "Entity LP", k1Id: "k1", beginningBasisCents: basisAndAtRisk }],
            atRiskActivities: [
              {
                id: "a1",
                activityName: "Entity LP",
                k1Id: "k1",
                beginningAtRiskCents: basisAndAtRisk,
                priorYearNondeductibleCents: priorCarryover,
              },
            ],
            scheduleK1s: [
              {
                id: "k1",
                entityName: "Entity LP",
                form: "1065",
                materialParticipation,
                ordinaryBusinessCents: currentOrdinaryCents,
                netRentalRealEstateCents: kind === "otherRentalOnly" ? 0 : currentRentalCents,
                otherNetRentalCents: kind === "otherRentalOnly" ? currentRentalCents : 0,
              },
              ...(otherPassiveIncome > 0
                ? [
                    {
                      id: "k2",
                      entityName: "Passive Income LP",
                      form: "1065" as const,
                      materialParticipation: false,
                      ordinaryBusinessCents: otherPassiveIncome,
                    },
                  ]
                : []),
            ],
          });
          const result = calculateReturn(input);
          const expected = independentAtRiskPalOracle({
            wagesCents: WAGES_ABOVE_PAL_PHASEOUT,
            currentOrdinaryCents,
            currentRentalCents,
            priorAtRiskCarryoverCents: priorCarryover,
            materialParticipation,
            realEstateProfessional,
            otherPassiveIncomeCents: otherPassiveIncome,
          });
          const row = result.federal.scheduleK1Waterfall?.rows[0];
          expect(row?.priorAtRiskUsedCents).toBe(priorCarryover);
          expect(row?.passiveNetCents).toBe(expected.passiveNet);
          expect(row?.nonpassiveNetCents).toBe(expected.nonpassiveNet);
          expect(row?.passiveSuspendedCents).toBe(expected.passiveSuspended);
          expect(result.federal.agiCents).toBe(expected.agiCents);
          expect(result.invariants).toEqual([]);
          const hasMixedWarning = result.warnings.some((w) => w.code === "PASS_THROUGH_K1_MIXED_AT_RISK_CARRYOVER_SPLIT");
          expect(hasMixedWarning).toBe(expected.expectsMixedWarning);
        },
      ),
      { numRuns: 100 },
    );
  });
});

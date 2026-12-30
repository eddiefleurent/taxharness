import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { AtRiskActivityInputSchema } from "../../src/tax/core/schemas-pass-through.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm6198 } from "../../src/tax/form-6198.js";

const dollars = (n: number) => n * 100;

function activity(extra: Record<string, unknown>) {
  return AtRiskActivityInputSchema.parse({ id: "a1", activityName: "Equipment leasing", ...extra });
}

function carryByItem(r: ReturnType<typeof calculateForm6198>) {
  return Object.fromEntries(r.items.map((row) => [row.item, row.carryoverOutCents]));
}

describe("Form 6198 worked examples (IRC 465(a), (b), (e); Form 6198 Parts I, II and IV)", () => {
  it("limits a loss to the amount at risk after increases and decreases and carries the rest forward", () => {
    const r = calculateForm6198(
      activity({
        ordinaryIncomeCents: -dollars(10_000),
        beginningAtRiskCents: dollars(6_000),
        increasesCents: dollars(1_000),
        decreasesCents: dollars(2_000),
        priorLossesAllowedCents: dollars(4_000),
      }),
    );
    expect(r).toMatchObject({
      line5ProfitLossCents: -dollars(10_000),
      line10aAtRiskCents: dollars(5_000),
      line21DeductibleLossCents: dollars(5_000),
      carryoverOutCents: dollars(5_000),
      nextBeginningAtRiskCents: 0,
      lossesAllowedToDateCents: dollars(9_000),
      recaptureCents: 0,
    });
  });

  it("lets current income absorb last year's disallowed loss with nothing at risk", () => {
    const r = calculateForm6198(activity({ ordinaryIncomeCents: dollars(4_000), priorYearNondeductibleCents: dollars(3_000) }));
    expect([r.line5ProfitLossCents, r.line21DeductibleLossCents, r.carryoverOutCents]).toEqual([dollars(1_000), 0, 0]);
  });

  it("recaptures earlier deductions when the amount at risk falls below zero, limited to losses not yet recaptured", () => {
    const r = calculateForm6198(
      activity({
        ordinaryIncomeCents: -dollars(1_000),
        beginningAtRiskCents: dollars(2_000),
        decreasesCents: dollars(5_000),
        priorLossesAllowedCents: dollars(10_000),
        priorRecaptureCents: dollars(8_000),
      }),
    );
    expect(r).toMatchObject({
      line10aAtRiskCents: -dollars(3_000),
      line21DeductibleLossCents: 0,
      recaptureCents: dollars(2_000),
      carryoverOutCents: dollars(3_000),
      nextBeginningAtRiskCents: 0,
      recaptureToDateCents: dollars(10_000),
    });
    expect(r.warnings.map((w) => w.code)).toEqual(["FORM_6198_RECAPTURE"]);
  });

  it("allocates allowed losses in strict four-tier priority order (capital before section 1231 before ordinary before tax preference)", () => {
    const r = calculateForm6198(
      activity({
        ordinaryIncomeCents: -dollars(6_000),
        dispositionGainLossCents: -dollars(2_000),
        otherIncomeCents: dollars(2_000),
        beginningAtRiskCents: dollars(3_000),
      }),
    );
    expect(r.line21DeductibleLossCents).toBe(dollars(3_000));
    expect(carryByItem(r)).toEqual({ capital: 0, section1231: 0, ordinary: dollars(3_000), taxPreference: 0 });
    expect(r.carryoverOutByTier).toEqual({ capitalCents: 0, section1231Cents: 0, ordinaryCents: dollars(3_000), taxPreferenceCents: 0 });
  });

  it("preserves character across all four tiers and remains backward compatible with legacy priorYearNondeductibleCents", () => {
    const r = calculateForm6198(
      activity({
        dispositionGainLossCents: -dollars(10_000),
        section1231LossCents: dollars(10_000),
        ordinaryIncomeCents: -dollars(20_000),
        taxPreferenceDeductionsCents: dollars(5_000),
        beginningAtRiskCents: dollars(15_000),
      }),
    );
    expect(r.line21DeductibleLossCents).toBe(dollars(15_000));
    expect(r.currentUsedByTier).toEqual({
      capitalCents: dollars(10_000),
      section1231Cents: dollars(5_000),
      ordinaryCents: 0,
      taxPreferenceCents: 0,
    });
    expect(r.carryoverOutByTier).toEqual({
      capitalCents: 0,
      section1231Cents: dollars(5_000),
      ordinaryCents: dollars(20_000),
      taxPreferenceCents: dollars(5_000),
    });
    const legacy = calculateForm6198(
      activity({ ordinaryIncomeCents: dollars(2_000), priorYearNondeductibleCents: dollars(5_000), beginningAtRiskCents: dollars(1_000) }),
    );
    expect(legacy.priorUsedByTier).toEqual({ capitalCents: 0, section1231Cents: 0, ordinaryCents: dollars(3_000), taxPreferenceCents: 0 });
    expect(legacy.carryoverOutByTier).toEqual({
      capitalCents: 0,
      section1231Cents: 0,
      ordinaryCents: dollars(2_000),
      taxPreferenceCents: 0,
    });
  });
});

const signed = fc.integer({ min: -5_000_000, max: 5_000_000 });
const amount = fc.nat({ max: 5_000_000 });

describe("Form 6198 properties against independent formulas", () => {
  it("enforces four-tier monotonicity, within-tier conservation, carryover character, and 465(e) recapture bounds", () => {
    fc.assert(
      fc.property(
        fc.record({
          ordinaryIncomeCents: signed,
          dispositionGainLossCents: signed,
          section1231LossCents: amount,
          otherIncomeCents: amount,
          otherDeductionsCents: amount,
          taxPreferenceDeductionsCents: amount,
          priorCap: amount,
          prior1231: amount,
          priorOrd: amount,
          priorPref: amount,
          legacyExtra: amount,
          beginningAtRiskCents: amount,
          increasesCents: amount,
          decreasesCents: amount,
          priorLossesAllowedCents: amount,
          priorRecaptureCents: amount,
        }),
        (raw) => {
          const priorBreakdownSum = raw.priorCap + raw.prior1231 + raw.priorOrd + raw.priorPref;
          const r = calculateForm6198(
            activity({
              ordinaryIncomeCents: raw.ordinaryIncomeCents,
              dispositionGainLossCents: raw.dispositionGainLossCents,
              section1231LossCents: raw.section1231LossCents,
              otherIncomeCents: raw.otherIncomeCents,
              otherDeductionsCents: raw.otherDeductionsCents,
              taxPreferenceDeductionsCents: raw.taxPreferenceDeductionsCents,
              priorYearNondeductibleCents: priorBreakdownSum + raw.legacyExtra,
              priorYearCarryovers: {
                capitalCents: raw.priorCap,
                section1231Cents: raw.prior1231,
                ordinaryCents: raw.priorOrd,
                taxPreferenceCents: raw.priorPref,
              },
              beginningAtRiskCents: raw.beginningAtRiskCents,
              increasesCents: raw.increasesCents,
              decreasesCents: raw.decreasesCents,
              priorLossesAllowedCents: raw.priorLossesAllowedCents,
              priorRecaptureCents: raw.priorRecaptureCents,
            }),
          );
          const totalPrior = priorBreakdownSum + raw.legacyExtra;
          const net =
            raw.ordinaryIncomeCents +
            raw.dispositionGainLossCents -
            raw.section1231LossCents +
            raw.otherIncomeCents -
            raw.otherDeductionsCents -
            raw.taxPreferenceDeductionsCents -
            totalPrior;
          const atRisk = raw.beginningAtRiskCents + raw.increasesCents - raw.decreasesCents;
          const loss = Math.max(0, -net);
          const deductible = Math.min(loss, Math.max(0, atRisk));
          const room = Math.max(0, raw.priorLossesAllowedCents - raw.priorRecaptureCents);
          const recapture = atRisk < 0 ? Math.min(-atRisk, room) : 0;
          expect(r.line21DeductibleLossCents).toBe(deductible);
          expect(r.recaptureCents).toBe(recapture);
          expect(r.carryoverOutCents).toBe(loss - deductible + recapture);
          expect(r.nextBeginningAtRiskCents).toBe(Math.max(0, atRisk - deductible + recapture));
          const tierAmounts = [
            Math.max(0, -raw.dispositionGainLossCents) + raw.priorCap,
            raw.section1231LossCents + raw.prior1231,
            Math.max(0, -raw.ordinaryIncomeCents) + raw.otherDeductionsCents + raw.priorOrd + raw.legacyExtra,
            raw.taxPreferenceDeductionsCents + raw.priorPref,
          ];
          let rem = Math.max(0, raw.ordinaryIncomeCents) + Math.max(0, raw.dispositionGainLossCents) + raw.otherIncomeCents + deductible;
          for (let i = 0; i < 4; i++) {
            const row = r.items[i];
            const amt = tierAmounts[i] ?? 0;
            const expUsed = Math.min(rem, amt);
            rem -= expUsed;
            expect(row?.amountCents).toBe(amt);
            expect(row?.usedCents).toBe(expUsed);
            expect(row?.carryoverOutCents).toBe(amt - expUsed);
            for (let j = i + 1; j < 4; j++) {
              if ((row?.carryoverOutCents ?? 0) > 0) expect(r.items[j]?.usedCents).toBe(0);
            }
          }
          expect(
            r.carryoverOutByTier.capitalCents +
              r.carryoverOutByTier.section1231Cents +
              r.carryoverOutByTier.ordinaryCents +
              r.carryoverOutByTier.taxPreferenceCents,
          ).toBe(r.carryoverOutCents);
        },
      ),
      { numRuns: 400 },
    );
  });

  it("never recaptures more than it has allowed and conserves characterized carryovers across a run of years", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(signed, signed, amount, amount, amount), { minLength: 1, maxLength: 6 }), (years) => {
        let state = {
          priorYearNondeductibleCents: 0,
          priorYearCarryovers: { capitalCents: 0, section1231Cents: 0, ordinaryCents: 0, taxPreferenceCents: 0 },
          beginningAtRiskCents: 0,
          priorLossesAllowedCents: 0,
          priorRecaptureCents: 0,
        };
        for (const [ordinary, disposition, s1231, increases, decreases] of years) {
          const r = calculateForm6198(
            activity({
              ...state,
              ordinaryIncomeCents: ordinary,
              dispositionGainLossCents: disposition,
              section1231LossCents: s1231,
              increasesCents: increases,
              decreasesCents: decreases,
            }),
          );
          expect(r.recaptureToDateCents).toBeLessThanOrEqual(r.lossesAllowedToDateCents);
          state = {
            priorYearNondeductibleCents: r.carryoverOutCents,
            priorYearCarryovers: r.carryoverOutByTier,
            beginningAtRiskCents: r.nextBeginningAtRiskCents,
            priorLossesAllowedCents: r.lossesAllowedToDateCents,
            priorRecaptureCents: r.recaptureToDateCents,
          };
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("Form 6198 carryovers and warnings on the full return", () => {
  it("raises coded warnings, writes characterized at_risk ledger rows and seeds next year's activity", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      atRiskActivities: [
        { id: "lease", activityName: "Equipment leasing", ordinaryIncomeCents: -dollars(8_000), beginningAtRiskCents: dollars(3_000) },
      ],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.warnings.map((w) => w.code)).toContain("AT_RISK_LOSS_LIMITED");
    const rolled = rollForward(result, input);
    expect(
      rolled.carryoverLedger.entries.filter((e) => e.kind === "at_risk").map((e) => [e.source, e.lossCategory, e.amountCents]),
    ).toEqual([["atrisk:lease", "ordinaryBusiness", dollars(5_000)]]);
    expect(rolled.atRiskActivities?.[0]).toMatchObject({
      priorYearNondeductibleCents: dollars(5_000),
      priorYearCarryovers: { capitalCents: 0, section1231Cents: 0, ordinaryCents: dollars(5_000), taxPreferenceCents: 0 },
      beginningAtRiskCents: 0,
      priorLossesAllowedCents: dollars(3_000),
      priorRecaptureCents: 0,
    });
  });
});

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

  it("spreads income and the deductible loss across ordinary and disposition losses in proportion", () => {
    const r = calculateForm6198(
      activity({
        ordinaryIncomeCents: -dollars(6_000),
        dispositionGainLossCents: -dollars(2_000),
        otherIncomeCents: dollars(2_000),
        beginningAtRiskCents: dollars(3_000),
      }),
    );
    expect(r.line21DeductibleLossCents).toBe(dollars(3_000));
    expect(carryByItem(r)).toEqual({ ordinary: dollars(2_250), disposition: dollars(750), otherDeductions: 0 });
  });
});

const signed = fc.integer({ min: -5_000_000, max: 5_000_000 });
const amount = fc.nat({ max: 5_000_000 });

describe("Form 6198 properties against independent formulas", () => {
  it("deducts min(loss, positive amount at risk), conserves disallowed loss and recaptures only when at risk is negative", () => {
    fc.assert(
      fc.property(
        fc.record({
          ordinaryIncomeCents: signed,
          dispositionGainLossCents: signed,
          otherIncomeCents: amount,
          otherDeductionsCents: amount,
          priorYearNondeductibleCents: amount,
          beginningAtRiskCents: amount,
          increasesCents: amount,
          decreasesCents: amount,
          priorLossesAllowedCents: amount,
          priorRecaptureCents: amount,
        }),
        (raw) => {
          const r = calculateForm6198(activity(raw));
          const net =
            raw.ordinaryIncomeCents +
            raw.dispositionGainLossCents +
            raw.otherIncomeCents -
            raw.otherDeductionsCents -
            raw.priorYearNondeductibleCents;
          const atRisk = raw.beginningAtRiskCents + raw.increasesCents - raw.decreasesCents;
          const loss = Math.max(0, -net);
          const deductible = Math.min(loss, Math.max(0, atRisk));
          const room = Math.max(0, raw.priorLossesAllowedCents - raw.priorRecaptureCents);
          const recapture = atRisk < 0 ? Math.min(-atRisk, room) : 0;
          expect(r.line21DeductibleLossCents).toBe(deductible);
          expect(r.recaptureCents).toBe(recapture);
          expect(r.carryoverOutCents).toBe(loss - deductible + recapture);
          expect(r.nextBeginningAtRiskCents).toBe(Math.max(0, atRisk - deductible + recapture));
          const whole = r.items.reduce((sum, row) => sum + row.amountCents, 0);
          const absorbed = Math.min(whole, whole - loss + deductible);
          for (const row of r.items) {
            expect(row.usedCents + row.carryoverOutCents).toBe(row.amountCents);
            if (whole > 0) expect(Math.abs(row.usedCents * whole - absorbed * row.amountCents)).toBeLessThanOrEqual(whole);
          }
        },
      ),
      { numRuns: 400 },
    );
  });

  it("never recaptures more than it has allowed across a run of years", () => {
    fc.assert(
      fc.property(fc.array(fc.tuple(signed, amount, amount), { minLength: 1, maxLength: 8 }), (years) => {
        let state = { priorYearNondeductibleCents: 0, beginningAtRiskCents: 0, priorLossesAllowedCents: 0, priorRecaptureCents: 0 };
        for (const [ordinary, increases, decreases] of years) {
          const r = calculateForm6198(
            activity({ ...state, ordinaryIncomeCents: ordinary, increasesCents: increases, decreasesCents: decreases }),
          );
          expect(r.recaptureToDateCents).toBeLessThanOrEqual(r.lossesAllowedToDateCents);
          state = {
            priorYearNondeductibleCents: r.carryoverOutCents,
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
  it("raises coded warnings, writes an at_risk ledger row and seeds next year's activity", () => {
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
    expect(rolled.carryoverLedger.entries.filter((e) => e.kind === "at_risk").map((e) => [e.source, e.amountCents])).toEqual([
      ["atrisk:lease", dollars(5_000)],
    ]);
    expect(rolled.atRiskActivities?.[0]).toMatchObject({
      priorYearNondeductibleCents: dollars(5_000),
      beginningAtRiskCents: 0,
      priorLossesAllowedCents: dollars(3_000),
      priorRecaptureCents: 0,
    });
  });
});

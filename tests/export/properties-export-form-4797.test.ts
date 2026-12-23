import { describe, expect, it } from "vitest";
import {
  FORM_4797_FIELDS,
  FORM_4797_PART2_LINE10_ROWS,
  mapForm4797Fields,
  mapSchedule1Fields,
  planSupportingForms,
  SCHEDULE_1_FIELDS,
  triggeredSupportingForms,
} from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";
import { parseDollars } from "../helpers/qof-export-oracles.js";

describe("Form 4797 Part II reconciliation and Schedule 1 guard properties", () => {
  it("reconciles Part II lines 10, 15, and 16 to line 17 across Section 1244, MTM, recapture, and Section 1231 combinations", () => {
    runProperty({
      name: "Form 4797 Part II reconciliation and Schedule 1 FORM_4797_REQUIRED guard",
      runs: 40,
      baseSeed: 0x4797_0001,
      generate: (rng) => ({
        hasMtm: rng.bool(0.5),
        mtmProceedsCents: rng.int(1_000, 30_000) * 100,
        mtmBasisCents: rng.int(1_000, 30_000) * 100,
        hasSection1244: rng.bool(0.6),
        section1244LossCents: rng.int(1_000, 70_000) * 100,
        recapture6252Cents: rng.bool(0.4) ? rng.int(500, 8_000) * 100 : 0,
        recapture8824Cents: rng.bool(0.4) ? rng.int(500, 8_000) * 100 : 0,
        section1231LossCents: rng.bool(0.35) ? -rng.int(500, 10_000) * 100 : 0,
      }),
      check: (g) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "wholeDollar",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 200_000_00, box2FedWithheldCents: 35_000_00 }],
          ...(g.hasMtm && {
            capitalLots: [
              {
                id: "mtm-1",
                source: "1099-b",
                broker: "IBKR",
                description: "SPY",
                term: "short",
                covered: true,
                dateAcquired: "2025-01-10",
                dateSold: "2025-06-15",
                proceedsCents: g.mtmProceedsCents,
                costBasisCents: g.mtmBasisCents,
                isMarkToMarket: true,
              },
            ],
            traderMtm: { hasSection475Election: true, electionDate: "2025-01-01", adjustments: [] },
          }),
          ...(g.hasSection1244 && {
            section1244: {
              losses: [{ description: "Startup Stock", costBasisCents: g.section1244LossCents, proceedsCents: 0, term: "long" }],
            },
          }),
          ...(g.recapture6252Cents > 0 && {
            form6252: {
              description: "Installment Asset",
              sellingPriceCents: 100_000_00,
              mortgagesAssumedCents: 0,
              adjustedBasisCents: 30_000_00,
              sellingExpensesCents: 0,
              depreciationRecaptureCents: g.recapture6252Cents,
              paymentsReceivedCurrentYearCents: 10_000_00,
              isYearOfSale: true,
              term: "long",
            },
          }),
          ...(g.recapture8824Cents > 0 && {
            form8824: {
              relinquishedBasisCents: 50_000_00,
              likeKindFmvReceivedCents: 90_000_00,
              cashBootReceivedCents: 15_000_00,
              bootPaidCents: 0,
              liabilitiesRelievedCents: 0,
              liabilitiesAssumedCents: 0,
              exchangeExpensesCents: 0,
              depreciationRecaptureCents: g.recapture8824Cents,
              unrecapturedSection1250GainCents: 0,
              isRealProperty: true,
            },
          }),
          ...(g.section1231LossCents < 0 && { form4797Section1231GainCents: g.section1231LossCents }),
        };

        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const expectedMtm = g.hasMtm ? g.mtmProceedsCents - g.mtmBasisCents : 0;
        const expected1244Ordinary = g.hasSection1244 ? Math.min(g.section1244LossCents, 50_000_00) : 0;
        const expectedTotalOrdinary =
          expectedMtm - expected1244Ordinary + g.recapture6252Cents + g.recapture8824Cents + g.section1231LossCents;
        const expectedTriggered = g.hasMtm || expected1244Ordinary > 0;

        expect(result.federal.form4797OrdinaryLossCents).toBe(expectedTotalOrdinary);
        expect(triggeredSupportingForms(input, result).includes("f4797")).toBe(expectedTriggered);

        const s1 = mapSchedule1Fields(input, result);
        expect(parseDollars(s1.text[SCHEDULE_1_FIELDS.line4OtherGainsLosses])).toBe(expectedTotalOrdinary);
        const s1Requires4797 = s1.manualSteps.some((step) => step.code === "FORM_4797_REQUIRED");
        expect(s1Requires4797).toBe(expectedTotalOrdinary !== 0 && !expectedTriggered);

        if (expectedTriggered) {
          const f4797 = mapForm4797Fields(input, result);
          const printedLine10Sum = FORM_4797_PART2_LINE10_ROWS.reduce((sum, row) => sum + parseDollars(f4797.text[row.gainLoss]), 0);
          const printedLine15 = parseDollars(f4797.text[FORM_4797_FIELDS.line15]);
          const printedLine16 = parseDollars(f4797.text[FORM_4797_FIELDS.line16]);
          const printedLine17 = parseDollars(f4797.text[FORM_4797_FIELDS.line17]);
          const printedLine18b = parseDollars(f4797.text[FORM_4797_FIELDS.line18b]);

          expect(printedLine15).toBe(g.recapture6252Cents);
          expect(printedLine16).toBe(g.recapture8824Cents);
          expect(printedLine17).toBe(expectedTotalOrdinary);
          expect(printedLine18b).toBe(expectedTotalOrdinary);

          const hasUnmapped1231 = g.section1231LossCents < 0;
          if (hasUnmapped1231) {
            expect(f4797.divergence?.code).toBe("FORM_4797_PART_II_MISMATCH");
            const plan = planSupportingForms(input, result, { f1040s1: new Uint8Array([1]), f4797: new Uint8Array([1]) });
            expect(plan.attached.has("f4797")).toBe(false);
            expect(plan.manualSteps.some((step) => step.code === "FORM_4797_PART_II_MISMATCH")).toBe(true);
            expect(plan.manualSteps.some((step) => step.code === "FORM_4797_REQUIRED")).toBe(false);
          } else {
            expect(f4797.divergence).toBeUndefined();
            expect(printedLine10Sum + printedLine15 + printedLine16).toBe(printedLine17);
            const missingPlan = planSupportingForms(input, result, { f1040s1: new Uint8Array([1]) });
            expect(missingPlan.manualSteps.some((step) => step.code === "FORM_4797_REQUIRED")).toBe(true);
          }
        }
      },
    });
  });
});

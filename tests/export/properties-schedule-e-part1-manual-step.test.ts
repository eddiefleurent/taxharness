import { describe, expect, it } from "vitest";
import { mapScheduleEFields } from "../../src/export/federal/f1040se-fields.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

function steps(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({ filingStatus: "single", state: "none", ...draft });
  return mapScheduleEFields(input, calculateReturn(input)).manualSteps;
}

function stepCodes(draft: Partial<TaxReturnInputDraft>): string[] {
  return steps(draft).map((step) => step.code);
}

function generate(rng: SeededRng) {
  return {
    taxYear: rng.pick(TAX_YEARS),
    roundingMode: rng.pick(ROUNDING_MODES),
    incomeCents: rng.cents(100, 40_000),
    entityType: rng.pick(["P", "S"] as const),
    passive: rng.bool(),
  };
}

function k1({ incomeCents, entityType, passive }: ReturnType<typeof generate>) {
  return {
    entityName: "Holdings LP",
    entityType,
    passiveIncomeCents: passive ? incomeCents : 0,
    nonpassiveIncomeCents: passive ? 0 : incomeCents,
  };
}

describe("Schedule E Part I property-details manual step", () => {
  it("property: K-1-only returns emit no property-details step", () => {
    runProperty({
      name: "no property step for K-1-only returns",
      runs: 40,
      baseSeed: 20261230,
      generate,
      check: (c) => {
        const base = { taxYear: c.taxYear, roundingMode: c.roundingMode };
        expect(stepCodes({ ...base, k1s: [k1(c)] })).not.toContain("SCHEDULE_E_PROPERTY_DETAILS");
        expect(
          stepCodes({
            ...base,
            passiveActivities: [
              {
                name: "Holdings LP",
                activityKind: c.entityType === "S" ? "k1_scorp" : "k1_partnership",
                currentIncomeOrLossCents: c.incomeCents,
              },
            ],
          }),
        ).not.toContain("SCHEDULE_E_PROPERTY_DETAILS");
      },
    });
  });

  it("property: royalty-only Part I asks only for lines A-B checkboxes", () => {
    runProperty({
      name: "royalty-only Part I gets 1099-only reminder",
      runs: 40,
      baseSeed: 20261231,
      generate,
      check: (c) => {
        const base = { taxYear: c.taxYear, roundingMode: c.roundingMode };
        const royaltyOnly = steps({ ...base, passiveActivities: [{ activityKind: "royalty", currentIncomeOrLossCents: c.incomeCents }] });
        expect(royaltyOnly.map((s) => s.code)).toEqual(["SCHEDULE_E_PROPERTY_DETAILS"]);
        const message = royaltyOnly[0]?.message ?? "";
        expect(message).toBe("Schedule E: complete the Form 1099 checkboxes (lines A–B).");
        expect(message).not.toMatch(/address|fair rental|personal use/i);
      },
    });
  });

  it("property: any Part I rental asks for full property details, with or without a K-1", () => {
    runProperty({
      name: "rental property step with a Part I rental",
      runs: 40,
      baseSeed: 20261232,
      generate: (rng) => ({ ...generate(rng), withK1: rng.bool() }),
      check: (c) => {
        const base = { taxYear: c.taxYear, roundingMode: c.roundingMode, k1s: c.withK1 ? [k1(c)] : [] };
        const rentals: Partial<TaxReturnInputDraft>[] = [
          { scheduleEProperties: [{ address: "1 Elm St", rentsReceivedCents: c.incomeCents }] },
          { passiveActivities: [{ activityKind: "rental", currentIncomeOrLossCents: c.incomeCents }] },
          { scheduleEOrdinaryIncomeCents: c.incomeCents },
        ];
        for (const rental of rentals) {
          const found = steps({ ...base, ...rental });
          expect(found.map((s) => s.code)).toContain("SCHEDULE_E_PROPERTY_DETAILS");
          const message = found.find((s) => s.code === "SCHEDULE_E_PROPERTY_DETAILS")?.message ?? "";
          expect(message).toBe(
            "Schedule E: enter physical property addresses (line 1a), fair rental/personal use days (line 2), and 1099 checkboxes (lines A–B).",
          );
        }
      },
    });
  });
});

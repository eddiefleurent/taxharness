import { describe, expect, it } from "vitest";
import { type StateResidency, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  addResidencyEntry,
  multiStateSummaryRows,
  type OstcMoneyField,
  otherStateCreditValue,
  residencyEntries,
  setOtherStateCredit,
  setResidencyMoney,
  validateResidencies,
} from "../../src/ui/review/multi-state-edits.js";
import { runProperty } from "../helpers/property-harness.js";

const FIELDS: readonly OstcMoneyField[] = ["doubleTaxedIncomeCents", "actualOtherStateTaxPaidCents"];

function baseReturn(wagesCents: number, vaSourceCents: number, partYear: boolean): TaxReturnInputDraft {
  const draft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        state: "NC",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.12),
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: Math.round(wagesCents * 0.04),
      },
    ],
  };
  if (partYear) {
    return {
      ...draft,
      partYearStates: [
        { state: "NC", residency: "part_year", stateSourceIncomeCents: Math.max(vaSourceCents, Math.round(wagesCents * 0.7)) },
        { state: "VA", residency: "part_year", stateSourceIncomeCents: vaSourceCents },
      ],
    };
  }
  const added = addResidencyEntry(draft, "VA", "nonresident");
  return setResidencyMoney(added, 1, "stateSourceIncomeCents", vaSourceCents);
}

function withLegacyFields(
  clean: TaxReturnInputDraft,
  doubleTaxedIncomeCents: number | undefined,
  actualOtherStateTaxPaidCents: number | undefined,
  entityLevelPtetPaidCents: number | undefined,
): TaxReturnInputDraft {
  const entries = residencyEntries(clean);
  const first = entries[0];
  const second = entries[1];
  if (!first || !second) throw new Error("expected two state entries");
  const patched: StateResidency = {
    ...first,
    ...(doubleTaxedIncomeCents !== undefined ? { doubleTaxedIncomeCents } : {}),
    ...(actualOtherStateTaxPaidCents !== undefined ? { actualOtherStateTaxPaidCents } : {}),
    ...(entityLevelPtetPaidCents !== undefined ? { otherStateCredits: [{ otherState: "VA", entityLevelPtetPaidCents }] } : {}),
  };
  return { ...clean, partYearStates: [patched, second] };
}

describe("Property: clearing and editing legacy two-state OSTC fields", () => {
  it("migrates untouched legacy fields and matches a clean return when all explicit fields are cleared", () => {
    runProperty({
      name: "legacy two-state ostc edit and clear sequences",
      runs: 60,
      baseSeed: 0x057c_2025,
      generate: (rng) => {
        const wagesCents = rng.int(40_000, 180_000) * 100;
        const vaSourceCents = rng.int(10_000, Math.floor(wagesCents / 200)) * 100;
        const partYear = rng.bool(0.35);
        const startIncome = rng.bool(0.85) ? rng.int(100, 25_000) * 100 : undefined;
        const startTax = rng.bool(0.85) ? rng.int(10, 4_000) * 100 : undefined;
        const ptetCents = rng.bool(0.25) ? rng.int(100, 2_000) * 100 : undefined;
        const steps = Array.from({ length: rng.int(1, 6) }, () => ({
          field: rng.pick(FIELDS),
          cents: rng.bool(0.55) ? undefined : rng.int(0, 30_000) * 100,
        }));
        return { wagesCents, vaSourceCents, partYear, startIncome, startTax, ptetCents, steps };
      },
      check: ({ wagesCents, vaSourceCents, partYear, startIncome, startTax, ptetCents, steps }) => {
        const clean = baseReturn(wagesCents, vaSourceCents, partYear);
        const cleanWithPtet = withLegacyFields(clean, undefined, undefined, ptetCents);
        const cleanSummary = multiStateSummaryRows(calculateReturn(cleanWithPtet));

        let current = withLegacyFields(clean, startIncome, startTax, ptetCents);
        const expected: Record<OstcMoneyField, number | undefined> = {
          doubleTaxedIncomeCents: startIncome,
          actualOtherStateTaxPaidCents: startTax,
        };

        for (const step of steps) {
          current = setOtherStateCredit(current, 0, "VA", step.field, step.cents);
          expected[step.field] = step.cents;
          const entry = residencyEntries(current)[0];
          expect(entry?.doubleTaxedIncomeCents).toBeUndefined();
          expect(entry?.actualOtherStateTaxPaidCents).toBeUndefined();
          expect(otherStateCreditValue(current, 0, "VA", "doubleTaxedIncomeCents")).toBe(expected.doubleTaxedIncomeCents);
          expect(otherStateCreditValue(current, 0, "VA", "actualOtherStateTaxPaidCents")).toBe(expected.actualOtherStateTaxPaidCents);
          expect(entry?.otherStateCredits?.[0]?.entityLevelPtetPaidCents).toBe(ptetCents);
          expect(TaxReturnInputSchema.safeParse(current).success).toBe(true);
          expect(validateResidencies(current)).toEqual([]);
        }

        const clearedAll = setOtherStateCredit(
          setOtherStateCredit(current, 0, "VA", "doubleTaxedIncomeCents", undefined),
          0,
          "VA",
          "actualOtherStateTaxPaidCents",
          undefined,
        );
        const clearedEntry = residencyEntries(clearedAll)[0];
        expect(clearedEntry?.doubleTaxedIncomeCents).toBeUndefined();
        expect(clearedEntry?.actualOtherStateTaxPaidCents).toBeUndefined();
        expect(otherStateCreditValue(clearedAll, 0, "VA", "doubleTaxedIncomeCents")).toBeUndefined();
        expect(otherStateCreditValue(clearedAll, 0, "VA", "actualOtherStateTaxPaidCents")).toBeUndefined();
        if (ptetCents === undefined) {
          expect(clearedEntry?.otherStateCredits).toBeUndefined();
        } else {
          expect(clearedEntry?.otherStateCredits).toEqual([{ otherState: "VA", entityLevelPtetPaidCents: ptetCents }]);
        }
        expect(multiStateSummaryRows(calculateReturn(clearedAll))).toEqual(cleanSummary);
      },
    });
  });
});

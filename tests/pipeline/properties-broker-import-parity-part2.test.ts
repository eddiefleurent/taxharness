import { describe, expect, it } from "vitest";
import {
  buildCarryforwardFromReturn,
  CARRYFORWARD_SCHEMA_VERSION,
  CarryforwardImportError,
  mergeCarryforwardIntoTaxInput,
  type PriorYearCarryforward,
  parsePriorYearCarryforward,
  totalCapitalLossCarryforwardCents,
} from "../../src/parsers/index.js";
import { mulRateHalfUp, sumSafeCents } from "../../src/tax/core/money.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeRandomReturn, runProperty } from "../helpers/property-harness.js";

describe("Prior-year carryforward import properties", () => {
  it("Property: round-trips prior-year returns and manual carryforward JSON with exact safe-harbor and total cents", () => {
    runProperty({
      name: "carryforward round-trip and safe harbor",
      runs: 100,
      baseSeed: 98_000,
      generate: (rng) => ({
        input: makeRandomReturn(rng),
        filingStatus: rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]),
        amtCreditCarryforwardCents: rng.bool(0.4) ? rng.cents(0, 15_000) : 0,
        passiveOverride: rng.bool(0.3) ? rng.cents(0, 20_000) : undefined,
        charitableContributionCarryoverCents: rng.bool(0.4) ? rng.cents(0, 10_000) : 0,
      }),
      check: ({ input, filingStatus, amtCreditCarryforwardCents, passiveOverride, charitableContributionCarryoverCents }) => {
        const result = calculateReturn({ ...input, filingStatus });
        const built = buildCarryforwardFromReturn(result, {
          amtCreditCarryforwardCents,
          ...(passiveOverride !== undefined ? { passiveActivityLossCarryforwardCents: passiveOverride } : {}),
          charitableContributionCarryoverCents,
        });
        const reparsed = parsePriorYearCarryforward(JSON.stringify(built));
        expect(reparsed.carryforward).toEqual(built);
        expect(totalCapitalLossCarryforwardCents(reparsed.carryforward)).toBe(
          sumSafeCents([built.shortTermLossCarryforwardCents, built.longTermLossCarryforwardCents]),
        );

        const threshold = filingStatus === "mfs" ? 7_500_000 : 15_000_000;
        const highIncome = built.priorYearAgiCents > threshold;
        expect(reparsed.safeHarbor.highIncomeThresholdCents).toBe(threshold);
        expect(reparsed.safeHarbor.highIncomeThresholdApplies).toBe(highIncome);
        expect(reparsed.safeHarbor.requiredAnnualPaymentCents).toBe(
          highIncome ? mulRateHalfUp(built.priorYearFederalTaxCents, 110, 100) : built.priorYearFederalTaxCents,
        );
        expect(reparsed.warnings.some((w) => w.includes("Form 8801"))).toBe(amtCreditCarryforwardCents > 0);
        expect(reparsed.warnings.some((w) => w.includes("Form 8582"))).toBe(built.passiveActivityLossCarryforwardCents > 0);
        expect(reparsed.warnings.some((w) => w.includes("Schedule A"))).toBe(charitableContributionCarryoverCents > 0);

        if (result.federal.agiCents >= 0) {
          const fromExport = parsePriorYearCarryforward(
            JSON.stringify({
              schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
              result,
              amtCreditCarryforwardCents,
              charitableContributionCarryoverCents,
              ...(passiveOverride !== undefined ? { passiveActivityLossCarryforwardCents: passiveOverride } : {}),
            }),
          );
          expect(fromExport.carryforward).toEqual(built);
        }
      },
    });
  });

  it("Property: rejects negative cents, floats, unsafe integers, bad schema versions, and malformed payloads", () => {
    const centFields = [
      "shortTermLossCarryforwardCents",
      "longTermLossCarryforwardCents",
      "priorYearFederalTaxCents",
      "priorYearAgiCents",
      "amtCreditCarryforwardCents",
      "passiveActivityLossCarryforwardCents",
      "charitableContributionCarryoverCents",
      "qbiLossCarryforwardCents",
    ] as const;

    runProperty({
      name: "carryforward negative and malformed rejection",
      runs: 80,
      baseSeed: 99_000,
      generate: (rng) => ({
        field: rng.pick(centFields),
        negativeValue: -rng.int(1, 500_000),
        floatValue: rng.int(1, 10_000) + 0.5,
        badVersion: rng.pick([0, 2, -1, 99, "1", null, true]),
      }),
      check: ({ field, negativeValue, floatValue, badVersion }) => {
        if (field === "priorYearAgiCents") {
          expect(parsePriorYearCarryforward({ schemaVersion: 1, [field]: negativeValue }).carryforward.priorYearAgiCents).toBe(
            negativeValue,
          );
        } else {
          expect(() => parsePriorYearCarryforward({ schemaVersion: 1, [field]: negativeValue })).toThrow(CarryforwardImportError);
        }
        expect(() => parsePriorYearCarryforward({ schemaVersion: 1, [field]: floatValue })).toThrow(CarryforwardImportError);
        expect(() => parsePriorYearCarryforward({ schemaVersion: 1, [field]: Number.MAX_SAFE_INTEGER + 1 })).toThrow(
          CarryforwardImportError,
        );
        expect(() => parsePriorYearCarryforward({ schemaVersion: 1, [field]: "100" })).toThrow(CarryforwardImportError);
        expect(() => parsePriorYearCarryforward({ schemaVersion: badVersion })).toThrow(CarryforwardImportError);
      },
    });

    expect(() => parsePriorYearCarryforward("{not valid json")).toThrow(CarryforwardImportError);
    expect(() => parsePriorYearCarryforward("[]")).toThrow(CarryforwardImportError);
    expect(() => parsePriorYearCarryforward({})).toThrow(CarryforwardImportError);
    expect(() => parsePriorYearCarryforward({ schemaVersion: 1, unknownField: 123 })).toThrow(CarryforwardImportError);
    expect(() =>
      parsePriorYearCarryforward({ schemaVersion: 1, shortTermLossCarryforwardCents: 1000, priorShortTermLossCarryforwardCents: 2000 }),
    ).toThrow(CarryforwardImportError);
    expect(() =>
      parsePriorYearCarryforward({
        schemaVersion: 1,
        shortTermLossCarryforwardCents: Number.MAX_SAFE_INTEGER,
        longTermLossCarryforwardCents: 1,
      }),
    ).toThrow(CarryforwardImportError);
  });

  it("Property: merges carryforwards idempotently without mutating or clobbering existing tax-input fields", () => {
    runProperty({
      name: "carryforward idempotent non-clobbering merge",
      runs: 100,
      baseSeed: 100_500,
      generate: (rng) => ({
        existing: makeRandomReturn(rng),
        clearSt: rng.bool(0.4),
        clearLt: rng.bool(0.4),
        clearQbi: rng.bool(0.4),
        carryforward: {
          schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
          priorTaxYear: 2024,
          filingStatus: rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]),
          shortTermLossCarryforwardCents: rng.bool(0.7) ? rng.cents(1, 25_000) : 0,
          longTermLossCarryforwardCents: rng.bool(0.7) ? rng.cents(1, 25_000) : 0,
          priorYearFederalTaxCents: rng.cents(0, 60_000),
          priorYearAgiCents: rng.cents(0, 250_000),
          amtCreditCarryforwardCents: rng.cents(0, 5_000),
          passiveActivityLossCarryforwardCents: rng.cents(0, 10_000),
          charitableContributionCarryoverCents: rng.cents(0, 5_000),
          qbiLossCarryforwardCents: rng.bool(0.7) ? rng.cents(1, 15_000) : 0,
        } satisfies PriorYearCarryforward,
      }),
      check: ({ existing, clearSt, clearLt, clearQbi, carryforward }) => {
        const baseDraft: Partial<TaxReturnInputDraft> = {
          ...existing,
          ...(clearSt ? { priorShortTermLossCarryforwardCents: undefined } : {}),
          ...(clearLt ? { priorLongTermLossCarryforwardCents: undefined } : {}),
          ...(clearQbi ? { priorQbiLossCarryforwardCents: undefined } : {}),
        };
        const snapshot = structuredClone(baseDraft);

        const once = mergeCarryforwardIntoTaxInput(baseDraft, carryforward);
        const twice = mergeCarryforwardIntoTaxInput(once, carryforward);

        expect(baseDraft).toEqual(snapshot);
        expect(twice).toEqual(once);
        expect(once.taxYear).toBe(baseDraft.taxYear);
        expect(once.filingStatus).toBe(baseDraft.filingStatus);
        expect(once.state).toBe(baseDraft.state);
        expect(once.w2s).toEqual(baseDraft.w2s);
        expect(once.capitalLots).toEqual(baseDraft.capitalLots);
        expect(once.fedEstimatedPaymentsCents).toBe(baseDraft.fedEstimatedPaymentsCents);

        if ((baseDraft.priorShortTermLossCarryforwardCents ?? 0) > 0) {
          expect(once.priorShortTermLossCarryforwardCents).toBe(baseDraft.priorShortTermLossCarryforwardCents);
        } else if (carryforward.shortTermLossCarryforwardCents > 0) {
          expect(once.priorShortTermLossCarryforwardCents).toBe(carryforward.shortTermLossCarryforwardCents);
        }

        if ((baseDraft.priorLongTermLossCarryforwardCents ?? 0) > 0) {
          expect(once.priorLongTermLossCarryforwardCents).toBe(baseDraft.priorLongTermLossCarryforwardCents);
        } else if (carryforward.longTermLossCarryforwardCents > 0) {
          expect(once.priorLongTermLossCarryforwardCents).toBe(carryforward.longTermLossCarryforwardCents);
        }

        if ((baseDraft.priorQbiLossCarryforwardCents ?? 0) > 0) {
          expect(once.priorQbiLossCarryforwardCents).toBe(baseDraft.priorQbiLossCarryforwardCents);
        } else if (carryforward.qbiLossCarryforwardCents > 0) {
          expect(once.priorQbiLossCarryforwardCents).toBe(carryforward.qbiLossCarryforwardCents);
        }

        const overwrittenOnce = mergeCarryforwardIntoTaxInput(baseDraft, carryforward, { overwriteNonZero: true });
        const overwrittenTwice = mergeCarryforwardIntoTaxInput(overwrittenOnce, carryforward, { overwriteNonZero: true });
        expect(overwrittenTwice).toEqual(overwrittenOnce);
        expect(overwrittenOnce.priorShortTermLossCarryforwardCents).toBe(carryforward.shortTermLossCarryforwardCents);
        expect(overwrittenOnce.priorLongTermLossCarryforwardCents).toBe(carryforward.longTermLossCarryforwardCents);
        expect(overwrittenOnce.priorQbiLossCarryforwardCents).toBe(carryforward.qbiLossCarryforwardCents);
      },
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  buildCarryforwardFromReturn,
  CARRYFORWARD_SCHEMA_VERSION,
  CarryforwardImportError,
  carryforwardConflictFields,
  mergeCarryforwardIntoTaxInput,
  type PriorYearCarryforward,
  parsePriorYearCarryforward,
  totalCapitalLossCarryforwardCents,
} from "../../src/parsers/index.js";
import { carryforwardWarnings } from "../../src/pipeline/structured-digest.js";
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
        const highIncome = (built.priorYearAgiCents ?? Number.NaN) > threshold;
        expect(reparsed.safeHarbor.highIncomeThresholdCents).toBe(threshold);
        expect(reparsed.safeHarbor.highIncomeThresholdApplies).toBe(highIncome);
        expect(reparsed.safeHarbor.requiredAnnualPaymentCents).toBe(
          highIncome ? mulRateHalfUp(built.priorYearFederalTaxCents ?? Number.NaN, 110, 100) : built.priorYearFederalTaxCents,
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

  it("Property: preserves washSaleRollover lots and basis on result and federal snapshot imports and strips originYear", () => {
    runProperty({
      name: "carryforward wash-sale rollover snapshot parity",
      runs: 60,
      baseSeed: 101_500,
      generate: (rng) => {
        const makeLot = (prefix: string, idx: number, includeOrigin: boolean, includeReplacement: boolean) => {
          const basisAdjustmentCents = rng.bool(0.15) ? 0 : rng.cents(1, 50_000);
          return {
            acquisitionId: `${prefix}-acq-${idx}`,
            lossLotId: `${prefix}-loss-${idx}`,
            securityKey: rng.pick(["AAPL", "MSFT", "VTI", "QQQ"]),
            microShares: rng.int(1, 50) * 1_000_000,
            basisAdjustmentCents,
            tackedAcquiredDate: "2023-06-15",
            ...(includeReplacement ? { replacementAcquiredDate: "2024-12-20" } : {}),
            ...(includeOrigin ? { originYear: rng.int(1980, 2024) } : {}),
          };
        };
        const chainCount = rng.int(0, 3);
        const rolloverCount = rng.int(1, 3);
        const chainLots = Array.from({ length: chainCount }, (_, i) => makeLot("chain", i, false, true));
        const rolloverLots = Array.from({ length: rolloverCount }, (_, i) => makeLot("roll", i, rng.bool(0.7), rng.bool(0.8)));
        return {
          filingStatus: rng.pick<FilingStatus>(["single", "mfj", "hoh", "mfs"]),
          chainLots,
          rolloverLots,
          includeRolloverTotal: rng.bool(0.6),
        };
      },
      check: ({ filingStatus, chainLots, rolloverLots, includeRolloverTotal }) => {
        const chainBasis = sumSafeCents(chainLots.map((l) => l.basisAdjustmentCents));
        const rolloverBasis = sumSafeCents(rolloverLots.map((l) => l.basisAdjustmentCents));
        const expectedBasis = sumSafeCents([chainBasis, rolloverBasis]);
        const expectedLots = [...chainLots, ...rolloverLots.map(({ originYear: _year, ...lot }) => lot)].filter(
          (l) => l.basisAdjustmentCents > 0,
        );
        const federal = {
          taxYear: 2025,
          agiCents: 12_000_000,
          totalTaxCents: 1_800_000,
          scheduleD: {
            shortTermCapitalLossCarryforwardCents: 0,
            longTermCapitalLossCarryforwardCents: 0,
            ...(chainLots.length > 0 ? { washSaleChains: { deferredBasisCarryforwardCents: chainBasis, deferred: chainLots } } : {}),
            washSaleRollover: {
              applied: [],
              held: [],
              appliedBasisAdjustmentCents: 0,
              heldBasisCents: 0,
              ...(includeRolloverTotal ? { remainingDeferredBasisCents: rolloverBasis } : {}),
              remaining: rolloverLots,
            },
          },
        };

        const fromResult = parsePriorYearCarryforward({ schemaVersion: CARRYFORWARD_SCHEMA_VERSION, result: { filingStatus, federal } });
        const fromFederal = parsePriorYearCarryforward({ schemaVersion: CARRYFORWARD_SCHEMA_VERSION, federal });

        for (const parsed of [fromResult, fromFederal]) {
          expect(parsed.carryforward.deferredWashSaleLots).toEqual(expectedLots.length > 0 ? expectedLots : undefined);
          expect(parsed.carryforward.deferredWashSaleBasisCents).toBe(expectedBasis > 0 ? expectedBasis : undefined);
          const washWarnings = parsed.warnings.filter((w) => w.includes("deferred wash-sale basis"));
          expect(washWarnings.length > 0).toBe(expectedBasis > 0);
          for (const warning of washWarnings) {
            expect(warning).not.toMatch(/AAPL|MSFT|VTI|QQQ|roll-acq|chain-acq|\$\d/);
          }
          const reparsed = parsePriorYearCarryforward(JSON.stringify(parsed.carryforward));
          expect(reparsed.carryforward).toEqual(parsed.carryforward);
        }
      },
    });
  });

  it("handles basis-only wash-sale summaries, legacy snapshots, top-level overrides, end-to-end rollover export, and validation bounds", () => {
    const withScheduleD = (scheduleD: Record<string, unknown>, topLevel: Record<string, unknown> = {}) => ({
      schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
      ...topLevel,
      federal: {
        taxYear: 2025,
        agiCents: 9_000_000,
        totalTaxCents: 1_100_000,
        scheduleD: { shortTermCapitalLossCarryforwardCents: 0, longTermCapitalLossCarryforwardCents: 0, ...scheduleD },
      },
    });
    const expectedRolloverLot = {
      acquisitionId: "acq-roll-1",
      lossLotId: "loss-roll-1",
      securityKey: "NVDA",
      microShares: 10_000_000,
      basisAdjustmentCents: 50_000,
      tackedAcquiredDate: "2023-11-10",
      replacementAcquiredDate: "2024-12-28",
    };
    const rolloverLot = { ...expectedRolloverLot, originYear: 1995 };

    const legacyWithoutRollover = parsePriorYearCarryforward(withScheduleD({ washSaleChains: { deferredBasisCarryforwardCents: 30_000 } }));
    expect(legacyWithoutRollover.carryforward.deferredWashSaleBasisCents).toBe(30_000);
    expect(legacyWithoutRollover.carryforward.deferredWashSaleLots).toBeUndefined();

    const legacyCombined = parsePriorYearCarryforward(
      withScheduleD({ washSaleChains: { deferredBasisCarryforwardCents: 30_000 }, washSaleRollover: { remaining: [rolloverLot] } }),
    );
    expect(legacyCombined.carryforward.deferredWashSaleBasisCents).toBe(80_000);
    expect(legacyCombined.carryforward.deferredWashSaleLots).toEqual([expectedRolloverLot]);

    const basisOnlyRollover = parsePriorYearCarryforward(withScheduleD({ washSaleRollover: { remainingDeferredBasisCents: 45_000 } }));
    expect(basisOnlyRollover.carryforward.deferredWashSaleBasisCents).toBe(45_000);
    expect(basisOnlyRollover.carryforward.deferredWashSaleLots).toBeUndefined();

    const explicitOverrideLot = {
      acquisitionId: "override-acq",
      lossLotId: "override-loss",
      securityKey: "SPY",
      microShares: 2_000_000,
      basisAdjustmentCents: 12_000,
      tackedAcquiredDate: "2024-02-01",
    };
    const rolloverScheduleD = { washSaleRollover: { remainingDeferredBasisCents: 50_000, remaining: [rolloverLot] } };
    const overriddenBoth = parsePriorYearCarryforward(
      withScheduleD(rolloverScheduleD, { deferredWashSaleLots: [explicitOverrideLot], deferredWashSaleBasisCents: 12_000 }),
    );
    expect(overriddenBoth.carryforward.deferredWashSaleLots).toEqual([explicitOverrideLot]);
    expect(overriddenBoth.carryforward.deferredWashSaleBasisCents).toBe(12_000);

    const overriddenLotsOnly = parsePriorYearCarryforward(
      withScheduleD(rolloverScheduleD, { deferredWashSaleLots: [explicitOverrideLot] }),
    );
    expect(overriddenLotsOnly.carryforward.deferredWashSaleLots).toEqual([explicitOverrideLot]);
    expect(overriddenLotsOnly.carryforward.deferredWashSaleBasisCents).toBe(12_000);

    const emptyLotsFederal = parsePriorYearCarryforward(
      withScheduleD({ washSaleChains: { deferredBasisCarryforwardCents: 30_000 } }, { deferredWashSaleLots: [] }),
    );
    const emptyLotsResult = parsePriorYearCarryforward({
      schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
      deferredWashSaleLots: [],
      result: {
        filingStatus: "single",
        federal: {
          taxYear: 2025,
          agiCents: 9_000_000,
          totalTaxCents: 1_100_000,
          scheduleD: {
            shortTermCapitalLossCarryforwardCents: 0,
            longTermCapitalLossCarryforwardCents: 0,
            washSaleChains: { deferredBasisCarryforwardCents: 30_000 },
          },
        },
      },
    });
    for (const parsed of [emptyLotsFederal, emptyLotsResult]) {
      expect(parsed.carryforward.deferredWashSaleBasisCents).toBe(30_000);
      expect(parsed.carryforward.deferredWashSaleLots).toBeUndefined();
      expect(parsed.warnings.some((w) => w.includes("deferred wash-sale basis"))).toBe(true);
    }

    const emptyLotsRollover = parsePriorYearCarryforward(withScheduleD(rolloverScheduleD, { deferredWashSaleLots: [] }));
    expect(emptyLotsRollover.carryforward.deferredWashSaleBasisCents).toBe(50_000);
    expect(emptyLotsRollover.carryforward.deferredWashSaleLots).toEqual([expectedRolloverLot]);
    const clearedRollover = parsePriorYearCarryforward(
      withScheduleD(rolloverScheduleD, { deferredWashSaleLots: [], deferredWashSaleBasisCents: 0 }),
    );
    expect(clearedRollover.carryforward.deferredWashSaleBasisCents).toBeUndefined();
    expect(clearedRollover.carryforward.deferredWashSaleLots).toBeUndefined();

    const rolloverReturn = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 8_000_000, box2FedWithheldCents: 1_000_000 }],
      carryoverLedger: {
        version: 1,
        sourceYear: 2024,
        provenance: "calculated",
        expectedDocuments: [],
        warnings: [],
        entries: [
          {
            kind: "wash",
            originYear: 1995,
            amountCents: 50_000,
            provenance: "calculated",
            wash: {
              acquisitionId: "acq-roll-1",
              lossLotId: "loss-roll-1",
              securityKey: "NVDA",
              microShares: 10_000_000,
              tackedAcquiredDate: "2023-11-10",
              replacementAcquiredDate: "2024-12-28",
            },
          },
        ],
      },
    });
    const builtFromReturn = buildCarryforwardFromReturn(rolloverReturn);
    const importedFromReturn = parsePriorYearCarryforward({
      schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
      result: rolloverReturn,
    }).carryforward;
    expect(importedFromReturn).toEqual(builtFromReturn);
    expect(importedFromReturn.deferredWashSaleBasisCents).toBe(50_000);
    expect(importedFromReturn.deferredWashSaleLots).toEqual([expectedRolloverLot]);

    const invalidScheduleDs: Record<string, unknown>[] = [
      { washSaleRollover: { remaining: [{ ...rolloverLot, originYear: 1979 }] } },
      { washSaleRollover: { remaining: [{ ...rolloverLot, originYear: 2101 }] } },
      { washSaleRollover: { remainingDeferredBasisCents: -1 } },
      { washSaleRollover: { remaining: [{ ...rolloverLot, unexpectedField: 1 }] } },
      { washSaleChains: { deferredBasisCarryforwardCents: Number.MAX_SAFE_INTEGER }, washSaleRollover: { remainingDeferredBasisCents: 1 } },
      {
        washSaleChains: {
          deferredBasisCarryforwardCents: 260_000,
          deferred: Array.from({ length: 260 }, (_, i) => ({
            ...expectedRolloverLot,
            acquisitionId: `c-${i}`,
            basisAdjustmentCents: 1_000,
          })),
        },
        washSaleRollover: {
          remainingDeferredBasisCents: 250_000,
          remaining: Array.from({ length: 250 }, (_, i) => ({ ...rolloverLot, acquisitionId: `r-${i}`, basisAdjustmentCents: 1_000 })),
        },
      },
    ];
    for (const scheduleD of invalidScheduleDs) {
      expect(() => parsePriorYearCarryforward(withScheduleD(scheduleD))).toThrow(CarryforwardImportError);
    }
  });

  it("Property: carryforwardConflictFields detects SSTB QBI loss, filingStatus, and wash-sale lot conflicts without silent overwrite or PII leaks", () => {
    const baseCarryforward = (overrides: Partial<PriorYearCarryforward> = {}): PriorYearCarryforward => ({
      schemaVersion: CARRYFORWARD_SCHEMA_VERSION,
      priorTaxYear: 2024,
      filingStatus: "single",
      shortTermLossCarryforwardCents: 0,
      longTermLossCarryforwardCents: 0,
      priorYearFederalTaxCents: 500_000,
      priorYearAgiCents: 10_000_000,
      amtCreditCarryforwardCents: 0,
      passiveActivityLossCarryforwardCents: 0,
      charitableContributionCarryoverCents: 0,
      qbiLossCarryforwardCents: 0,
      ...overrides,
    });

    runProperty({
      name: "carryforward SSTB QBI loss and filingStatus conflict detection",
      runs: 80,
      baseSeed: 102_500,
      generate: (rng) => {
        const pickVal = () => rng.pick([undefined, 0, rng.cents(1, 50_000), 25_000]);
        const pickStatus = () => rng.pick<FilingStatus | undefined>([undefined, "single", "mfj", "hoh", "mfs"]);
        return { firstVal: pickVal(), secondVal: pickVal(), firstStatus: pickStatus(), secondStatus: pickStatus() };
      },
      check: ({ firstVal, secondVal, firstStatus, secondStatus }) => {
        const first = baseCarryforward({
          ...(firstVal !== undefined ? { qbiSstbLossCarryforwardCents: firstVal } : {}),
          filingStatus: firstStatus,
        });
        const second = baseCarryforward({
          ...(secondVal !== undefined ? { qbiSstbLossCarryforwardCents: secondVal } : {}),
          filingStatus: secondStatus,
        });
        const conflicts = carryforwardConflictFields(first, second);
        const a = firstVal ?? 0;
        const b = secondVal ?? 0;
        const expected: string[] = [];
        if (a !== 0 && b !== 0 && a !== b) expected.push("qbiSstbLossCarryforwardCents");
        if (firstStatus !== undefined && secondStatus !== undefined && firstStatus !== secondStatus) expected.push("filingStatus");
        expect(conflicts).toEqual(expected);

        const warnings = carryforwardWarnings(second, first, 2025);
        expect(warnings.some((w) => w.includes("conflicts with the first"))).toBe(expected.length > 0);
        for (const warning of warnings) {
          expect(warning).not.toMatch(/\$\d/);
          for (const field of expected) expect(warning).toContain(field);
        }

        if (a !== 0 && b !== 0 && a !== b) {
          const afterFirst = mergeCarryforwardIntoTaxInput({}, first);
          const afterSecond = mergeCarryforwardIntoTaxInput(afterFirst, second);
          expect(afterSecond.priorQbiSstbLossCarryforwardCents).toBe(a);
        }
      },
    });

    const lotA = {
      acquisitionId: "acq-a",
      lossLotId: "loss-a",
      securityKey: "AAPL",
      microShares: 1_000_000,
      basisAdjustmentCents: 20_000,
      tackedAcquiredDate: "2024-01-10",
    };
    const lotB = {
      acquisitionId: "acq-b",
      lossLotId: "loss-b",
      securityKey: "MSFT",
      microShares: 2_000_000,
      basisAdjustmentCents: 30_000,
      tackedAcquiredDate: "2024-02-15",
      replacementAcquiredDate: "2024-12-20",
    };
    const lotC = { ...lotB, acquisitionId: "acq-c", securityKey: "GOOG" };

    expect(
      carryforwardConflictFields(
        baseCarryforward({ deferredWashSaleBasisCents: 50_000, deferredWashSaleLots: [lotA, lotB] }),
        baseCarryforward({ deferredWashSaleBasisCents: 50_000, deferredWashSaleLots: [lotB, lotA] }),
      ),
    ).toEqual([]);
    expect(
      carryforwardConflictFields(
        baseCarryforward({ deferredWashSaleBasisCents: 50_000, deferredWashSaleLots: [lotA, lotB] }),
        baseCarryforward({ deferredWashSaleBasisCents: 50_000 }),
      ),
    ).toEqual([]);
    expect(
      carryforwardConflictFields(
        baseCarryforward({ deferredWashSaleBasisCents: 50_000, deferredWashSaleLots: [lotA, lotB] }),
        baseCarryforward({ deferredWashSaleBasisCents: 50_000, deferredWashSaleLots: [lotA, lotC] }),
      ),
    ).toEqual(["deferredWashSaleLots"]);
  });
});

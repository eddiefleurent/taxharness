import { describe, expect, it } from "vitest";
import { applyForm1098ScheduleAAssembly } from "../../src/mcp/submit/form1098-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { Form1098Schema, type TaxReturnInputDraft, TaxReturnInputSchema, W2Schema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function draftOf(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "NC", ...overrides });
}

function batchOf(taxInput: TaxReturnInputDraft, fileKeys: string[]) {
  return {
    taxInput,
    audit: [],
    recordSources: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
    importWarnings: [] as Array<{ filename: string; message: string }>,
    uploadCount: fileKeys.length,
    totalCostUsd: 0,
    pagesNeedingReview: 0,
    telemetry: [],
    disagreements: [],
    fileKeys,
  };
}

function makeW2(id: string, stateWithheldCents: number, corrected = false) {
  return W2Schema.parse({
    id,
    owner: "primary",
    employer: "Acme Corp",
    box1WagesCents: 15_000_000,
    box2FedWithheldCents: 2_500_000,
    box17StateWithheldCents: stateWithheldCents,
    corrected,
    accountLast4: "4321",
  });
}

function make1098(id: string, mortgageInterestCents: number, propertyTaxCents: number) {
  return Form1098Schema.parse({
    id,
    lender: "First Mortgage",
    box1MortgageInterestCents: mortgageInterestCents,
    box2OutstandingPrincipalCents: 40_000_000,
    box6PointsPaidCents: 0,
    box10PropertyTaxesCents: propertyTaxCents,
    accountLast4: "9876",
  });
}

describe("property: auto-seeded Schedule A SALT stays synced to merged withholding on downward corrections", () => {
  it("matches a fresh single-batch return across random downward W-2 withholding corrections in mergeDraftBatch", () => {
    runProperty({
      name: "schedule-a-salt-downward-withholding-sync",
      runs: 40,
      baseSeed: 0x5a17_2025,
      generate: (rng) => {
        const initialWithheld = rng.cents(5_000, 18_000);
        const reducedWithheld = rng.bool(0.25) ? 0 : rng.cents(0, Math.floor(initialWithheld / 100) - 1);
        const mortgageInterest = rng.cents(12_000, 28_000);
        const propertyTax = rng.cents(0, 4_000);
        return { initialWithheld, reducedWithheld, mortgageInterest, propertyTax };
      },
      check: ({ initialWithheld, reducedWithheld, mortgageInterest, propertyTax }) => {
        const origW2 = makeW2("w2-orig", initialWithheld, false);
        const corrW2 = makeW2("w2-corr", reducedWithheld, true);
        const f1098 = make1098("m-1", mortgageInterest, propertyTax);
        const baseDraft = draftOf({
          w2s: [origW2],
          form1098s: [f1098],
          scheduleA: {
            stateAndLocalTaxesCents: initialWithheld,
            mortgageInterestCents: mortgageInterest,
            realEstateTaxesCents: propertyTax,
            mortgageAverageBalanceCents: 40_000_000,
          },
        });
        const incomingDraft = draftOf({ w2s: [corrW2], scheduleA: { stateAndLocalTaxesCents: reducedWithheld } });
        const merged = mergeDraftBatch(batchOf(baseDraft, ["batch-1.pdf"]), { taxInput: incomingDraft, fileKeys: ["batch-2.pdf"] });
        const freshOracle = draftOf({
          w2s: [corrW2],
          form1098s: [f1098],
          scheduleA: {
            stateAndLocalTaxesCents: reducedWithheld,
            mortgageInterestCents: mortgageInterest,
            realEstateTaxesCents: propertyTax,
            mortgageAverageBalanceCents: 40_000_000,
          },
        });
        expect(merged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(reducedWithheld);
        expect(merged.taxInput.scheduleA?.mortgageInterestCents).toBe(mortgageInterest);
        const mergedCalc = calculateReturn(TaxReturnInputSchema.parse(merged.taxInput));
        const oracleCalc = calculateReturn(TaxReturnInputSchema.parse(freshOracle));
        expect(mergedCalc.invariants).toEqual([]);
        expect(oracleCalc.invariants).toEqual([]);
        expect(mergedCalc.federal.totalTaxCents).toBe(oracleCalc.federal.totalTaxCents);
        expect(mergedCalc.federal.deductionCents).toBe(oracleCalc.federal.deductionCents);
      },
    });
  });

  it("lowers auto-seeded Schedule A SALT when a corrected W-2 reduces state withholding", () => {
    const origW2 = makeW2("w2-orig", 1_000_000, false);
    const corrW2 = makeW2("w2-corr", 600_000, true);
    const baseDraft = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 1_800_000 } });
    const merged = mergeDraftBatch(batchOf(baseDraft, ["w2-orig.pdf"]), {
      taxInput: draftOf({ w2s: [corrW2], scheduleA: { stateAndLocalTaxesCents: 600_000 } }),
      fileKeys: ["w2-corr.pdf"],
    });
    expect(merged.taxInput.w2s).toHaveLength(1);
    expect(merged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(600_000);
    expect(merged.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);
  });

  it("handles corrected W-2 reducing withholding to zero without negative SALT", () => {
    const origW2 = makeW2("w2-orig", 1_000_000, false);
    const zeroW2 = makeW2("w2-zero", 0, true);
    const baseDraft = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 1_800_000 } });
    const withZeroIncomingScheduleA = mergeDraftBatch(batchOf(baseDraft, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [zeroW2], scheduleA: { stateAndLocalTaxesCents: 0 } }),
      fileKeys: ["corr-zero.pdf"],
    });
    expect(withZeroIncomingScheduleA.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(0);
    expect(withZeroIncomingScheduleA.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);

    const withUndefinedIncomingScheduleA = mergeDraftBatch(batchOf(baseDraft, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [zeroW2] }),
      fileKeys: ["corr-zero-undef.pdf"],
    });
    expect(withUndefinedIncomingScheduleA.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(0);
    expect(withUndefinedIncomingScheduleA.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);
  });

  it("preserves explicit non-auto Schedule A SALT when a corrected W-2 lowers withholding", () => {
    const origW2 = makeW2("w2-orig", 1_000_000, false);
    const corrW2 = makeW2("w2-corr", 600_000, true);
    const baseDraft = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_250_000, mortgageInterestCents: 1_800_000 } });
    const merged = mergeDraftBatch(batchOf(baseDraft, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [corrW2], scheduleA: { stateAndLocalTaxesCents: 600_000 } }),
      fileKeys: ["corr.pdf"],
    });
    expect(merged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(1_250_000);
    expect(merged.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);
  });

  it("syncs SALT in applyForm1098ScheduleAAssembly on Form 1098 plus corrected W-2 and keeps reference equality when unchanged", () => {
    const origW2 = makeW2("w2-orig", 1_000_000, false);
    const corrW2 = makeW2("w2-corr", 600_000, true);
    const f1098 = make1098("m-new", 1_800_000, 200_000);
    const draft = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 0 } });
    const mergedRecords = {
      w2s: [corrW2],
      form1099Rs: [],
      form1099Necs: [],
      form1099Miscs: [],
      form1099Ints: [],
      form1099Divs: [],
      form1099Gs: [],
      form1099Ks: [],
      formW2Gs: [],
      capitalLots: [],
    };
    const docFindings: unknown[] = [];
    const pushDocFinding = (_docIndex: number, finding: unknown): void => {
      docFindings.push(finding);
    };
    const assembled = applyForm1098ScheduleAAssembly({
      draft,
      filingStatus: "single",
      scheduleCOwner: "primary",
      mergedRecords,
      activeForm1098s: [f1098],
      scheduleAPopulated: false,
      hasWorkspace: true,
      docStates: [],
      form1098StatusByDoc: [],
      excluded: new Set<object>(),
      warningsList: [],
      pushDocFinding,
    });
    expect(assembled.scheduleAApplied).toBe(true);
    expect(assembled.scheduleA?.stateAndLocalTaxesCents).toBe(600_000);
    expect(assembled.scheduleA?.mortgageInterestCents).toBe(1_800_000);
    expect(assembled.scheduleA?.realEstateTaxesCents).toBe(200_000);

    const unchanged = applyForm1098ScheduleAAssembly({
      draft,
      filingStatus: "single",
      scheduleCOwner: "primary",
      mergedRecords: { ...mergedRecords, w2s: [origW2] },
      activeForm1098s: [],
      scheduleAPopulated: false,
      hasWorkspace: true,
      docStates: [],
      form1098StatusByDoc: [],
      excluded: new Set<object>(),
      warningsList: [],
      pushDocFinding,
    });
    expect(unchanged.scheduleAApplied).toBe(false);
    expect(unchanged.scheduleA).toBeUndefined();

    const explicitBase = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_250_000, mortgageInterestCents: 0 } });
    const preserved = applyForm1098ScheduleAAssembly({
      draft: explicitBase,
      filingStatus: "single",
      scheduleCOwner: "primary",
      mergedRecords,
      activeForm1098s: [f1098],
      scheduleAPopulated: false,
      hasWorkspace: true,
      docStates: [],
      form1098StatusByDoc: [],
      excluded: new Set<object>(),
      warningsList: [],
      pushDocFinding,
    });
    expect(preserved.scheduleAApplied).toBe(true);
    expect(preserved.scheduleA?.stateAndLocalTaxesCents).toBe(1_250_000);
    expect(preserved.scheduleA?.mortgageInterestCents).toBe(1_800_000);
    expect(docFindings).toEqual([]);
  });
});

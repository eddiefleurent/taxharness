import { describe, expect, it } from "vitest";
import { applyForm1098ScheduleAAssembly } from "../../src/mcp/submit/form1098-assembly.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import {
  CapitalLotSchema,
  Form1098Schema,
  Form1099DivSchema,
  Form1099IntSchema,
  Form1099RSchema,
  FormW2GSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/index.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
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
    state: "NC",
    box16StateWagesCents: 15_000_000,
    box17StateWithheldCents: stateWithheldCents,
    corrected,
    accountLast4: "4321",
  });
}

function make1099R(id: string, stateWithheldCents: number, corrected = false) {
  return Form1099RSchema.parse({
    id,
    owner: "primary",
    payer: "Summit Retirement",
    box1GrossDistributionCents: 4_000_000,
    box2aTaxableAmountCents: 4_000_000,
    box4FedWithheldCents: 400_000,
    box7DistributionCode: "7",
    state: "NC",
    stateWithheldCents,
    corrected,
    accountLast4: "7788",
  });
}

function make1099Int(id: string, stateWithheldCents: number, corrected = false) {
  return Form1099IntSchema.parse({
    id,
    owner: "primary",
    payer: "Harbor Bank",
    box1InterestCents: 300_000,
    box17StateWithholdingCents: stateWithheldCents,
    state: "NC",
    corrected,
    accountLast4: "1122",
  });
}

function make1099Div(id: string, stateWithheldCents: number, corrected = false) {
  return Form1099DivSchema.parse({
    id,
    owner: "primary",
    payer: "Cedar Funds",
    box1aOrdinaryDividendsCents: 500_000,
    box1bQualifiedDividendsCents: 300_000,
    box16StateWithholdingCents: stateWithheldCents,
    state: "NC",
    corrected,
    accountLast4: "3344",
  });
}

function makeW2G(id: string, stateWithheldCents: number, corrected = false) {
  return FormW2GSchema.parse({
    id,
    owner: "primary",
    payerName: "State Lottery",
    box1GrossWinningsCents: 2_000_000,
    box4FederalWithheldCents: 480_000,
    box15StateWithholdingCents: stateWithheldCents,
    state: "NC",
    corrected,
    accountLast4: "5566",
  });
}

function make1099BLot(id: string, stateWithheldCents: number, corrected = false) {
  return CapitalLotSchema.parse({
    id,
    source: "1099-b",
    owner: "primary",
    broker: "Apex Brokerage",
    description: "100 sh ACME",
    dateAcquired: "2023-01-10",
    dateSold: "2025-06-15",
    proceedsCents: 2_500_000,
    costBasisCents: 1_500_000,
    term: "long",
    form8949Category: "D",
    state: "NC",
    box16StateWithholdingCents: stateWithheldCents,
    corrected,
    accountLast4: "9900",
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

function emptyMergedRecords() {
  return {
    w2s: [] as ReturnType<typeof makeW2>[],
    form1099Rs: [] as ReturnType<typeof make1099R>[],
    form1099Necs: [],
    form1099Miscs: [],
    form1099Ints: [],
    form1099Divs: [],
    form1099Gs: [],
    form1099Ks: [],
    formW2Gs: [],
    capitalLots: [],
  };
}

describe("property: auto-seeded Schedule A SALT stays synced across downward and upward withholding corrections", () => {
  it("matches a fresh single-batch return for federal and state tax across random downward W-2 corrections in mergeDraftBatch and mergeIngestBatch", () => {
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
        const draftMerged = mergeDraftBatch(batchOf(baseDraft, ["batch-1.pdf"]), { taxInput: incomingDraft, fileKeys: ["batch-2.pdf"] });
        const draftEmptyKeys = mergeDraftBatch(batchOf(baseDraft, ["batch-1.pdf"]), { taxInput: incomingDraft, fileKeys: [], audit: [] });
        const uiMerged = mergeIngestBatch(
          { taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
          { taxInput: incomingDraft },
        );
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
        const oracleCalc = calculateReturnWithState(TaxReturnInputSchema.parse(freshOracle));
        expect(oracleCalc.invariants).toEqual([]);
        for (const outcome of [draftMerged, draftEmptyKeys, uiMerged]) {
          expect(outcome.taxInput.w2s).toHaveLength(1);
          expect(outcome.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(reducedWithheld);
          expect(outcome.taxInput.scheduleA?.mortgageInterestCents).toBe(mortgageInterest);
          const calc = calculateReturnWithState(TaxReturnInputSchema.parse(outcome.taxInput));
          expect(calc.invariants).toEqual([]);
          expect(calc.federal.totalTaxCents).toBe(oracleCalc.federal.totalTaxCents);
          expect(calc.federal.deductionCents).toBe(oracleCalc.federal.deductionCents);
          expect(calc.state?.totalTaxCents).toBe(oracleCalc.state?.totalTaxCents);
          expect(calc.state?.withholdingCents).toBe(oracleCalc.state?.withholdingCents);
          expect(calc.state?.refundCents).toBe(oracleCalc.state?.refundCents);
          expect(calc.state?.amountOwedCents).toBe(oracleCalc.state?.amountOwedCents);
        }
      },
    });
  });

  it("matches a fresh single-batch return across random upward W-2 withholding corrections", () => {
    runProperty({
      name: "schedule-a-salt-upward-withholding-sync",
      runs: 30,
      baseSeed: 0x5a17_2026,
      generate: (rng) => {
        const initialWithheld = rng.cents(1_000, 6_000);
        const increasedWithheld = rng.cents(Math.floor(initialWithheld / 100) + 1, 14_000);
        const mortgageInterest = rng.cents(14_000, 26_000);
        return { initialWithheld, increasedWithheld, mortgageInterest };
      },
      check: ({ initialWithheld, increasedWithheld, mortgageInterest }) => {
        const origW2 = makeW2("w2-orig", initialWithheld, false);
        const corrW2 = makeW2("w2-corr", increasedWithheld, true);
        const baseDraft = draftOf({
          w2s: [origW2],
          scheduleA: { stateAndLocalTaxesCents: initialWithheld, mortgageInterestCents: mortgageInterest },
        });
        const merged = mergeDraftBatch(batchOf(baseDraft, ["orig.pdf"]), {
          taxInput: draftOf({ w2s: [corrW2], scheduleA: { stateAndLocalTaxesCents: increasedWithheld } }),
          fileKeys: ["corr.pdf"],
        });
        const oracle = draftOf({
          w2s: [corrW2],
          scheduleA: { stateAndLocalTaxesCents: increasedWithheld, mortgageInterestCents: mortgageInterest },
        });
        expect(merged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(increasedWithheld);
        const mergedCalc = calculateReturnWithState(TaxReturnInputSchema.parse(merged.taxInput));
        const oracleCalc = calculateReturnWithState(TaxReturnInputSchema.parse(oracle));
        expect(mergedCalc.invariants).toEqual([]);
        expect(mergedCalc.federal.totalTaxCents).toBe(oracleCalc.federal.totalTaxCents);
        expect(mergedCalc.state?.withholdingCents).toBe(oracleCalc.state?.withholdingCents);
        expect(mergedCalc.state?.refundCents).toBe(oracleCalc.state?.refundCents);
        expect(mergedCalc.state?.amountOwedCents).toBe(oracleCalc.state?.amountOwedCents);
      },
    });
  });

  it("syncs auto-seeded SALT downward for corrected 1099-R, 1099-INT, 1099-DIV, W-2G, and 1099-B across sequential batches", () => {
    const cases: Array<{
      label: string;
      base: Partial<TaxReturnInputDraft>;
      incoming: Partial<TaxReturnInputDraft>;
      initialSalt: number;
      expectedSalt: number;
    }> = [
      {
        label: "1099-R",
        base: { form1099Rs: [make1099R("r-orig", 500_000, false)] },
        incoming: { form1099Rs: [make1099R("r-corr", 220_000, true)] },
        initialSalt: 500_000,
        expectedSalt: 220_000,
      },
      {
        label: "1099-INT",
        base: { form1099Ints: [make1099Int("i-orig", 90_000, false)] },
        incoming: { form1099Ints: [make1099Int("i-corr", 35_000, true)] },
        initialSalt: 90_000,
        expectedSalt: 35_000,
      },
      {
        label: "1099-DIV",
        base: { form1099Divs: [make1099Div("d-orig", 110_000, false)] },
        incoming: { form1099Divs: [make1099Div("d-corr", 40_000, true)] },
        initialSalt: 110_000,
        expectedSalt: 40_000,
      },
      {
        label: "W-2G",
        base: { formW2Gs: [makeW2G("g-orig", 300_000, false)] },
        incoming: { formW2Gs: [makeW2G("g-corr", 125_000, true)] },
        initialSalt: 300_000,
        expectedSalt: 125_000,
      },
      {
        label: "1099-B",
        base: { capitalLots: [make1099BLot("b-orig", 180_000, false)] },
        incoming: { capitalLots: [make1099BLot("b-corr", 70_000, true)] },
        initialSalt: 180_000,
        expectedSalt: 70_000,
      },
    ];

    for (const c of cases) {
      const baseDraft = draftOf({ ...c.base, scheduleA: { stateAndLocalTaxesCents: c.initialSalt, mortgageInterestCents: 1_800_000 } });
      const withIncomingScheduleA = mergeDraftBatch(batchOf(baseDraft, [`${c.label}-orig.pdf`]), {
        taxInput: draftOf({ ...c.incoming, scheduleA: { stateAndLocalTaxesCents: c.expectedSalt } }),
        fileKeys: [`${c.label}-corr.pdf`],
      });
      expect(withIncomingScheduleA.taxInput.scheduleA?.stateAndLocalTaxesCents, c.label).toBe(c.expectedSalt);
      expect(withIncomingScheduleA.taxInput.scheduleA?.mortgageInterestCents, c.label).toBe(1_800_000);

      const withoutIncomingScheduleA = mergeDraftBatch(batchOf(baseDraft, [`${c.label}-orig.pdf`]), {
        taxInput: draftOf(c.incoming),
        fileKeys: [],
        audit: [],
      });
      expect(withoutIncomingScheduleA.taxInput.scheduleA?.stateAndLocalTaxesCents, `${c.label}-undef`).toBe(c.expectedSalt);
      expect(withoutIncomingScheduleA.taxInput.scheduleA?.mortgageInterestCents, `${c.label}-undef`).toBe(1_800_000);
    }
  });

  it("handles corrected W-2 reducing withholding to zero without negative SALT and preserves manual SALT overrides", () => {
    const origW2 = makeW2("w2-orig", 1_000_000, false);
    const zeroW2 = makeW2("w2-zero", 0, true);
    const autoBase = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 1_800_000 } });
    const withZeroIncoming = mergeDraftBatch(batchOf(autoBase, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [zeroW2], scheduleA: { stateAndLocalTaxesCents: 0 } }),
      fileKeys: ["corr-zero.pdf"],
    });
    expect(withZeroIncoming.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(0);
    expect(withZeroIncoming.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);

    const withUndefinedIncoming = mergeDraftBatch(batchOf(autoBase, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [zeroW2] }),
      fileKeys: ["corr-zero-undef.pdf"],
    });
    expect(withUndefinedIncoming.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(0);

    const manualHigherBase = draftOf({
      w2s: [origW2],
      scheduleA: { stateAndLocalTaxesCents: 1_250_000, mortgageInterestCents: 1_800_000 },
    });
    const afterCorrectedW2 = mergeDraftBatch(batchOf(manualHigherBase, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [makeW2("w2-corr", 600_000, true)], scheduleA: { stateAndLocalTaxesCents: 600_000 } }),
      fileKeys: ["corr.pdf"],
    });
    expect(afterCorrectedW2.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(1_250_000);
    expect(afterCorrectedW2.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);

    const afterUnrelated1099Int = mergeDraftBatch(batchOf(manualHigherBase, ["orig.pdf"]), {
      taxInput: draftOf({ form1099Ints: [make1099Int("i-1", 0, false)] }),
      fileKeys: ["1099-int.pdf"],
    });
    expect(afterUnrelated1099Int.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(1_250_000);

    const manualLowerBase = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 400_000, mortgageInterestCents: 1_800_000 } });
    const afterLowerManualCorr = mergeDraftBatch(batchOf(manualLowerBase, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [makeW2("w2-corr", 600_000, true)], scheduleA: { stateAndLocalTaxesCents: 600_000 } }),
      fileKeys: ["corr-low.pdf"],
    });
    expect(afterLowerManualCorr.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(400_000);
  });

  it("syncs SALT in applyForm1098ScheduleAAssembly on Form 1098 plus corrected W-2, keeps reference equality, and refreshes SALT even when Form 1098 is blocked", () => {
    const origW2 = makeW2("w2-orig", 1_000_000, false);
    const corrW2 = makeW2("w2-corr", 600_000, true);
    const f1098 = make1098("m-new", 1_800_000, 200_000);
    const draft = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 0 } });
    const mergedRecords = { ...emptyMergedRecords(), w2s: [corrW2] };
    const docFindings: Array<{ code: string }> = [];
    const pushDocFinding = (_docIndex: number, finding: { code: string }): void => {
      docFindings.push(finding);
    };

    const runAssembly = (overrides: {
      draft?: TaxReturnInputDraft;
      mergedRecords?: ReturnType<typeof emptyMergedRecords>;
      activeForm1098s?: ReturnType<typeof make1098>[];
      scheduleAPopulated?: boolean;
      hasWorkspace?: boolean;
      docStates?: Array<{ pathDigest: null; extracted: object[]; counts: { form1098s: number }; findings: [] }>;
      form1098StatusByDoc?: Array<"new" | "replay" | "conflict" | null>;
      excluded?: Set<object>;
    }) =>
      applyForm1098ScheduleAAssembly({
        draft: overrides.draft ?? draft,
        filingStatus: "single",
        scheduleCOwner: "primary",
        mergedRecords: overrides.mergedRecords ?? mergedRecords,
        activeForm1098s: overrides.activeForm1098s ?? [],
        scheduleAPopulated: overrides.scheduleAPopulated ?? false,
        hasWorkspace: overrides.hasWorkspace ?? true,
        docStates: overrides.docStates ?? [],
        form1098StatusByDoc: overrides.form1098StatusByDoc ?? [],
        excluded: overrides.excluded ?? new Set<object>(),
        warningsList: [],
        pushDocFinding,
      });

    const assembled = runAssembly({ activeForm1098s: [f1098] });
    expect(assembled.scheduleAApplied).toBe(true);
    expect(assembled.scheduleA?.stateAndLocalTaxesCents).toBe(600_000);
    expect(assembled.scheduleA?.mortgageInterestCents).toBe(1_800_000);
    expect(assembled.scheduleA?.realEstateTaxesCents).toBe(200_000);

    const unchanged = runAssembly({ mergedRecords: { ...emptyMergedRecords(), w2s: [origW2] } });
    expect(unchanged.scheduleAApplied).toBe(false);
    expect(unchanged.scheduleA).toBeUndefined();

    const explicitBase = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 1_250_000, mortgageInterestCents: 0 } });
    const preserved = runAssembly({ draft: explicitBase, activeForm1098s: [f1098] });
    expect(preserved.scheduleAApplied).toBe(true);
    expect(preserved.scheduleA?.stateAndLocalTaxesCents).toBe(1_250_000);
    expect(preserved.scheduleA?.mortgageInterestCents).toBe(1_800_000);
    expect(docFindings).toEqual([]);

    const populatedAutoDraft = draftOf({
      w2s: [origW2],
      scheduleA: { stateAndLocalTaxesCents: 1_000_000, mortgageInterestCents: 1_500_000 },
    });
    const blockedExcluded = new Set<object>();
    const blockedOpts = {
      activeForm1098s: [f1098],
      scheduleAPopulated: true,
      hasWorkspace: false,
      docStates: [{ pathDigest: null, extracted: [f1098], counts: { form1098s: 1 }, findings: [] as [] }],
      form1098StatusByDoc: ["new" as const],
    };
    const blocked = runAssembly({ ...blockedOpts, draft: populatedAutoDraft, excluded: blockedExcluded });
    expect(blocked.form1098Applied).toBe(false);
    expect(blocked.scheduleAApplied).toBe(true);
    expect(blocked.scheduleA?.stateAndLocalTaxesCents).toBe(600_000);
    expect(blocked.scheduleA?.mortgageInterestCents).toBe(1_500_000);
    expect(blockedExcluded.has(f1098)).toBe(true);
    expect(docFindings.map((f) => f.code)).toEqual(["schedule_a_already_populated"]);

    const explicitDraft = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 400_000, mortgageInterestCents: 1_500_000 } });
    const extraW2 = W2Schema.parse({ ...makeW2("w2-extra", 200_000, false), employer: "Beta LLC", accountLast4: "8899" });
    const increasedRecords = { ...emptyMergedRecords(), w2s: [origW2, extraW2] };
    const refreshedExplicit = runAssembly({ draft: explicitDraft, mergedRecords: increasedRecords, scheduleAPopulated: true });
    expect(refreshedExplicit.scheduleAApplied).toBe(false);
    expect(refreshedExplicit.scheduleA).toBeUndefined();

    const blockedExplicit = runAssembly({ ...blockedOpts, draft: explicitDraft, mergedRecords: increasedRecords });
    expect(blockedExplicit.form1098Applied).toBe(false);
    expect(blockedExplicit.scheduleAApplied).toBe(false);
    expect(blockedExplicit.scheduleA).toBeUndefined();

    const blockedExplicitDownward = runAssembly({ ...blockedOpts, draft: explicitDraft });
    expect(blockedExplicitDownward.scheduleAApplied).toBe(false);
    expect(blockedExplicitDownward.scheduleA).toBeUndefined();
  });

  it("strips superseded base withholding when merging auto-seeded base with explicit incoming SALT against a single-batch oracle", () => {
    runProperty({
      name: "schedule-a-salt-superseded-base-explicit-incoming",
      runs: 30,
      baseSeed: 0x5a17_2027,
      generate: (rng) => ({
        supersededWithheld: rng.cents(3_000, 10_000),
        survivingWithheld: rng.bool(0.5) ? 0 : rng.cents(500, 5_000),
        corrWithheld: rng.bool(0.2) ? 0 : rng.cents(500, 6_000),
        extraIncomingSalt: rng.cents(500, 4_000),
        mortgageInterest: rng.cents(14_000, 24_000),
      }),
      check: ({ supersededWithheld, survivingWithheld, corrWithheld, extraIncomingSalt, mortgageInterest }) => {
        const origW2 = makeW2("w2-orig", supersededWithheld, false);
        const corrW2 = makeW2("w2-corr", corrWithheld, true);
        const secondW2 =
          survivingWithheld > 0
            ? W2Schema.parse({ ...makeW2("w2-beta", survivingWithheld, false), employer: "Beta LLC", accountLast4: "8899" })
            : undefined;
        const baseW2s = secondW2 ? [origW2, secondW2] : [origW2];
        const baseDraft = draftOf({
          w2s: baseW2s,
          scheduleA: { stateAndLocalTaxesCents: supersededWithheld + survivingWithheld, mortgageInterestCents: mortgageInterest },
        });
        const incomingDraft = draftOf({ w2s: [corrW2], scheduleA: { stateAndLocalTaxesCents: corrWithheld + extraIncomingSalt } });
        const expectedSalt = survivingWithheld + corrWithheld + extraIncomingSalt;
        const oracle = draftOf({
          w2s: secondW2 ? [secondW2, corrW2] : [corrW2],
          scheduleA: { stateAndLocalTaxesCents: expectedSalt, mortgageInterestCents: mortgageInterest },
        });
        const oracleCalc = calculateReturnWithState(TaxReturnInputSchema.parse(oracle));
        expect(oracleCalc.invariants).toEqual([]);
        const draftMerged = mergeDraftBatch(batchOf(baseDraft, ["b1.pdf"]), { taxInput: incomingDraft, fileKeys: ["b2.pdf"] });
        const uiMerged = mergeIngestBatch(
          { taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 },
          { taxInput: incomingDraft },
        );
        for (const outcome of [draftMerged, uiMerged]) {
          expect(outcome.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(expectedSalt);
          const calc = calculateReturnWithState(TaxReturnInputSchema.parse(outcome.taxInput));
          expect(calc.invariants).toEqual([]);
          expect(calc.federal.totalTaxCents).toBe(oracleCalc.federal.totalTaxCents);
          expect(calc.federal.deductionCents).toBe(oracleCalc.federal.deductionCents);
          expect(calc.state?.withholdingCents).toBe(oracleCalc.state?.withholdingCents);
        }
      },
    });
  });

  it("preserves explicit base SALT when new withholding arrives and handles duplicate-skip and carried capital-lot withholding", () => {
    runProperty({
      name: "schedule-a-salt-explicit-base-new-withholding",
      runs: 30,
      baseSeed: 0x5a17_2028,
      generate: (rng) => ({
        explicitBaseSalt: rng.cents(2_000, 8_000),
        addedWithheld: rng.cents(500, 5_000),
        mortgageInterest: rng.cents(14_000, 24_000),
      }),
      check: ({ explicitBaseSalt, addedWithheld, mortgageInterest }) => {
        const newW2 = makeW2("w2-new", addedWithheld, false);
        const baseDraft = draftOf({ scheduleA: { stateAndLocalTaxesCents: explicitBaseSalt, mortgageInterestCents: mortgageInterest } });
        const incomingUndef = draftOf({ w2s: [newW2] });
        const incomingAuto = draftOf({ w2s: [newW2], scheduleA: { stateAndLocalTaxesCents: addedWithheld } });
        const expectedSalt = explicitBaseSalt;
        const oracleCalc = calculateReturnWithState(
          TaxReturnInputSchema.parse(
            draftOf({ w2s: [newW2], scheduleA: { stateAndLocalTaxesCents: expectedSalt, mortgageInterestCents: mortgageInterest } }),
          ),
        );
        expect(oracleCalc.invariants).toEqual([]);
        const outcomes = [
          mergeDraftBatch(batchOf(baseDraft, ["b1.pdf"]), { taxInput: incomingUndef, fileKeys: ["b2.pdf"] }),
          mergeDraftBatch(batchOf(baseDraft, ["b1.pdf"]), { taxInput: incomingAuto, fileKeys: ["b2.pdf"] }),
          mergeIngestBatch({ taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 }, { taxInput: incomingUndef }),
          mergeIngestBatch({ taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 }, { taxInput: incomingAuto }),
        ];
        for (const outcome of outcomes) {
          expect(outcome.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(expectedSalt);
          const calc = calculateReturnWithState(TaxReturnInputSchema.parse(outcome.taxInput));
          expect(calc.invariants).toEqual([]);
          expect(calc.federal.totalTaxCents).toBe(oracleCalc.federal.totalTaxCents);
          expect(calc.federal.deductionCents).toBe(oracleCalc.federal.deductionCents);
          expect(calc.state?.withholdingCents).toBe(oracleCalc.state?.withholdingCents);
        }
      },
    });

    const dupW2 = makeW2("w2-dup", 500_000, false);
    const dupMerged = mergeDraftBatch(
      batchOf(draftOf({ w2s: [dupW2], scheduleA: { stateAndLocalTaxesCents: 500_000, mortgageInterestCents: 1_500_000 } }), ["a.pdf"]),
      {
        taxInput: draftOf({
          w2s: [dupW2],
          form1099Ints: [make1099Int("i-dup", 0, false)],
          scheduleA: { stateAndLocalTaxesCents: 700_000 },
        }),
        fileKeys: ["b.pdf"],
      },
    );
    expect(dupMerged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(700_000);

    const lotBase = make1099BLot("lot-1", 0, false);
    const lotWithState = make1099BLot("lot-2", 150_000, false);
    const carriedMerged = mergeDraftBatch(
      batchOf(draftOf({ capitalLots: [lotBase], scheduleA: { stateAndLocalTaxesCents: 400_000, mortgageInterestCents: 1_500_000 } }), [
        "l1.pdf",
      ]),
      { taxInput: draftOf({ capitalLots: [lotWithState] }), fileKeys: ["l2.pdf"] },
    );
    expect(carriedMerged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(400_000);
  });

  it("keeps replacement withholding when a mortgage-interest-only Schedule A omits SALT alongside a corrected W-2", () => {
    const origW2 = makeW2("w2-orig", 500_000, false);
    const corrW2 = makeW2("w2-corr", 220_000, true);
    const baseDraft = draftOf({ w2s: [origW2], scheduleA: { stateAndLocalTaxesCents: 500_000, mortgageInterestCents: 1_500_000 } });
    const incomingDraft: TaxReturnInputDraft = { ...draftOf({ w2s: [corrW2] }), scheduleA: { mortgageInterestCents: 300_000 } };
    const draftMerged = mergeDraftBatch(batchOf(baseDraft, ["orig.pdf"]), { taxInput: incomingDraft, fileKeys: ["corr-1098.pdf"] });
    const uiMerged = mergeIngestBatch({ taxInput: baseDraft, audit: [], importWarnings: [], totalCostUsd: 0 }, { taxInput: incomingDraft });
    for (const outcome of [draftMerged, uiMerged]) {
      expect(outcome.taxInput.w2s).toHaveLength(1);
      expect(outcome.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(220_000);
      expect(outcome.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);
    }
    const explicitZeroMerged = mergeDraftBatch(batchOf(baseDraft, ["orig.pdf"]), {
      taxInput: draftOf({ w2s: [corrW2], scheduleA: { stateAndLocalTaxesCents: 0, mortgageInterestCents: 300_000 } }),
      fileKeys: ["corr-explicit-zero.pdf"],
    });
    expect(explicitZeroMerged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(0);
    expect(explicitZeroMerged.taxInput.scheduleA?.mortgageInterestCents).toBe(1_800_000);
  });
});

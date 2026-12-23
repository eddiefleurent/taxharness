import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { type DraftMergeBase, type DraftMergeOutcome, mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const SubmitResponseSchema = z.object({
  draft: TaxReturnInputSchema,
  needs_review: z.array(z.object({ code: z.string(), message: z.string() })),
});

function parseSubmit(result: McpToolCallResult) {
  expect(result.isError).toBeUndefined();
  return SubmitResponseSchema.parse(JSON.parse(result.content[0]?.text ?? "{}"));
}

function baseDraft(taxYear: TaxYear): TaxReturnInputDraft {
  return { taxYear, filingStatus: "mfj", state: "NC", roundingMode: "cents" };
}

function emptyBase(taxYear: TaxYear): DraftMergeBase {
  return { taxInput: baseDraft(taxYear), audit: [], fileKeys: [], importWarnings: [], totalCostUsd: 0 };
}

function nextBase(outcome: DraftMergeOutcome): DraftMergeBase {
  return {
    taxInput: outcome.taxInput,
    audit: outcome.audit,
    fileKeys: outcome.fileKeys,
    importWarnings: outcome.importWarnings,
    totalCostUsd: outcome.totalCostUsd,
  };
}

function w2Batch(taxYear: TaxYear, wagesCents: number, fedWithheldCents: number, stateWithheldCents: number): TaxReturnInputDraft {
  return {
    ...baseDraft(taxYear),
    w2s: [
      {
        id: "w2-primary",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: fedWithheldCents,
        box3SsWagesCents: Math.min(wagesCents, 17_610_000),
        socialSecurityTaxWithheldCents: 0,
        box5MedicareWagesCents: wagesCents,
        box6MedicareWithheldCents: 0,
        state: "NC",
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: stateWithheldCents,
      },
    ],
  };
}

function scheduleAFor(saltCents: number, mortgageInterestCents: number, realEstateTaxesCents: number) {
  return {
    stateAndLocalTaxesCents: saltCents,
    mortgageInterestCents,
    realEstateTaxesCents,
    mortgageAverageBalanceCents: 0,
    charitableCashCents: 0,
    charitableNonCashCents: 0,
    medicalExpensesCents: 0,
    otherItemizedCents: 0,
  };
}

function lenderBatch(taxYear: TaxYear, mortgageInterestCents: number, realEstateTaxesCents: number): TaxReturnInputDraft {
  return { ...baseDraft(taxYear), scheduleA: scheduleAFor(0, mortgageInterestCents, realEstateTaxesCents) };
}

function combinedBatch(
  taxYear: TaxYear,
  wagesCents: number,
  fedWithheldCents: number,
  stateWithheldCents: number,
  mortgageInterestCents: number,
  realEstateTaxesCents: number,
): TaxReturnInputDraft {
  return {
    ...w2Batch(taxYear, wagesCents, fedWithheldCents, stateWithheldCents),
    scheduleA: scheduleAFor(stateWithheldCents, mortgageInterestCents, realEstateTaxesCents),
  };
}

function federalTotalTax(input: TaxReturnInputDraft): number {
  const parsed = TaxReturnInputSchema.parse(input);
  const calc = calculateReturn(parsed);
  expect(calc.invariants).toEqual([]);
  return calc.federal.totalTaxCents;
}

function usd(cents: number): string {
  return (cents / 100).toFixed(2);
}

function w2Doc(employer: string, wagesCents: number, fedWithheldCents: number, stateWithheldCents: number) {
  return {
    sourcePath: `/docs/${employer}.pdf`,
    w2s: [
      {
        payerOrEmployerName: employer,
        box1Wages: usd(wagesCents),
        box2FedWithheld: usd(fedWithheldCents),
        states: [{ box15State: "NC", box16StateWages: usd(wagesCents), box17StateWithheld: usd(stateWithheldCents) }],
      },
    ],
  };
}

function lenderDoc(lender: string, mortgageInterestCents: number, realEstateTaxesCents: number) {
  return {
    sourcePath: `/docs/${lender}.pdf`,
    form1098s: [{ payerOrEmployerName: lender, box1MortgageInterest: usd(mortgageInterestCents), propertyTax: usd(realEstateTaxesCents) }],
  };
}

describe("property: incremental Schedule A SALT seeding is batch-order invariant", () => {
  it("matches separate 1098/W-2 batches in either order to a single combined batch for Schedule A SALT and federal tax", () => {
    runProperty({
      name: "pipeline-incremental-schedule-a-salt-order-invariance",
      runs: 40,
      baseSeed: 0x5a17_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        wages: rng.cents(160_000, 320_000),
        fed: rng.cents(10_000, 60_000),
        stateWithheld: rng.cents(500, 4_000),
        mortgage: rng.cents(30_000, 60_000),
        propertyTax: rng.cents(2_000, 4_000),
        secondWages: rng.cents(40_000, 80_000),
        secondFed: rng.cents(2_000, 12_000),
        secondStateWithheld: rng.cents(200, 2_000),
        secondMortgage: rng.cents(4_000, 12_000),
        secondPropertyTax: rng.cents(500, 2_000),
      }),
      check: (c) => {
        const w2 = w2Batch(c.taxYear, c.wages, c.fed, c.stateWithheld);
        const lender = lenderBatch(c.taxYear, c.mortgage, c.propertyTax);
        const combined = combinedBatch(c.taxYear, c.wages, c.fed, c.stateWithheld, c.mortgage, c.propertyTax);

        const together = mergeDraftBatch(emptyBase(c.taxYear), { taxInput: combined, fileKeys: ["both"] });
        const firstLender = mergeDraftBatch(emptyBase(c.taxYear), { taxInput: lender, fileKeys: ["lender"] });
        const lenderThenW2 = mergeDraftBatch(nextBase(firstLender), { taxInput: w2, fileKeys: ["w2"] });
        const firstW2 = mergeDraftBatch(emptyBase(c.taxYear), { taxInput: w2, fileKeys: ["w2"] });
        const w2ThenLender = mergeDraftBatch(nextBase(firstW2), { taxInput: lender, fileKeys: ["lender"] });

        const togetherTax = federalTotalTax(together.taxInput);
        for (const outcome of [together, lenderThenW2, w2ThenLender]) {
          const parsed = TaxReturnInputSchema.parse(outcome.taxInput);
          expect(parsed.scheduleA?.stateAndLocalTaxesCents).toBe(c.stateWithheld);
          expect(parsed.scheduleA?.mortgageInterestCents).toBe(c.mortgage);
          expect(parsed.scheduleA?.realEstateTaxesCents).toBe(c.propertyTax);
          expect(federalTotalTax(outcome.taxInput)).toBe(togetherTax);
        }

        const duplicateW2 = mergeDraftBatch(nextBase(lenderThenW2), { taxInput: w2, fileKeys: ["w2-copy"] });
        expect(duplicateW2.stats.duplicatesSkipped).toBe(1);
        expect(TaxReturnInputSchema.parse(duplicateW2.taxInput).scheduleA?.stateAndLocalTaxesCents).toBe(c.stateWithheld);

        const duplicateW2PlusLender = mergeDraftBatch(nextBase(lenderThenW2), {
          taxInput: { ...w2, scheduleA: scheduleAFor(c.stateWithheld, c.secondMortgage, c.secondPropertyTax) },
          fileKeys: ["w2-and-lender"],
        });
        const parsedDuplicatePlusLender = TaxReturnInputSchema.parse(duplicateW2PlusLender.taxInput);
        expect(parsedDuplicatePlusLender.scheduleA?.stateAndLocalTaxesCents).toBe(c.stateWithheld);
        expect(parsedDuplicatePlusLender.scheduleA?.mortgageInterestCents).toBe(c.mortgage + c.secondMortgage);
        expect(parsedDuplicatePlusLender.scheduleA?.realEstateTaxesCents).toBe(c.propertyTax + c.secondPropertyTax);

        const secondW2 = w2Batch(c.taxYear, c.wages + c.secondWages, c.fed + c.secondFed, c.secondStateWithheld);
        const subsequentW2 = mergeDraftBatch(nextBase(lenderThenW2), { taxInput: secondW2, fileKeys: ["w2-second"] });
        const parsedSubsequent = TaxReturnInputSchema.parse(subsequentW2.taxInput);
        expect(parsedSubsequent.scheduleA?.stateAndLocalTaxesCents).toBe(c.stateWithheld + c.secondStateWithheld);
      },
    });
  });

  it("matches sequential MCP submissions in either order to a single combined submission and ignores duplicate W-2 replays", async () => {
    await runAsyncProperty({
      name: "mcp-incremental-schedule-a-salt-order-invariance",
      runs: 12,
      baseSeed: 0x5a17_0002,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        wages: rng.cents(160_000, 320_000),
        fed: rng.cents(10_000, 60_000),
        stateWithheld: rng.cents(500, 4_000),
        mortgage: rng.cents(30_000, 60_000),
        propertyTax: rng.cents(2_000, 4_000),
        secondWages: rng.cents(40_000, 80_000),
        secondFed: rng.cents(2_000, 12_000),
        secondStateWithheld: rng.cents(200, 2_000),
      }),
      check: async (c) => {
        const w2 = w2Doc("Acme Corp", c.wages, c.fed, c.stateWithheld);
        const lender = lenderDoc("First Lender", c.mortgage, c.propertyTax);
        const together = parseSubmit(await dispatchLocalSubmitExtraction({ documents: [w2, lender] }));
        const lenderFirst = parseSubmit(await dispatchLocalSubmitExtraction({ documents: [lender] }));
        const lenderThenW2 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: lenderFirst.draft, documents: [w2] }));
        const w2First = parseSubmit(await dispatchLocalSubmitExtraction({ documents: [w2] }));
        const w2ThenLender = parseSubmit(await dispatchLocalSubmitExtraction({ draft: w2First.draft, documents: [lender] }));

        const togetherTax = federalTotalTax(together.draft);
        for (const response of [together, lenderThenW2, w2ThenLender]) {
          expect(response.draft.scheduleA?.stateAndLocalTaxesCents).toBe(c.stateWithheld);
          expect(response.draft.scheduleA?.mortgageInterestCents).toBe(c.mortgage);
          expect(response.draft.scheduleA?.realEstateTaxesCents).toBe(c.propertyTax);
          expect(federalTotalTax(response.draft)).toBe(togetherTax);
        }

        const duplicate = parseSubmit(await dispatchLocalSubmitExtraction({ draft: lenderThenW2.draft, documents: [w2] }));
        expect(duplicate.draft.w2s).toHaveLength(1);
        expect(duplicate.draft.scheduleA?.stateAndLocalTaxesCents).toBe(c.stateWithheld);

        const secondW2 = w2Doc("Second Employer", c.wages + c.secondWages, c.fed + c.secondFed, c.secondStateWithheld);
        const subsequent = parseSubmit(await dispatchLocalSubmitExtraction({ draft: duplicate.draft, documents: [secondW2] }));
        expect(subsequent.draft.w2s).toHaveLength(2);
        expect(subsequent.draft.scheduleA?.stateAndLocalTaxesCents).toBe(c.stateWithheld + c.secondStateWithheld);
      },
    });
  });

  it("preserves explicit user-edited SALT across pipeline and MCP incremental merges", async () => {
    runProperty({
      name: "pipeline-explicit-salt-preserved",
      runs: 25,
      baseSeed: 0x5a17_0003,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        wages: rng.cents(160_000, 320_000),
        fed: rng.cents(10_000, 60_000),
        stateWithheld: rng.cents(500, 4_000),
        explicitSalt: rng.cents(15_000, 35_000),
        mortgage: rng.cents(30_000, 60_000),
        propertyTax: rng.cents(2_000, 4_000),
        newStateWithheld: rng.cents(500, 3_000),
        newWages: rng.cents(60_000, 120_000),
      }),
      check: (c) => {
        const explicitDraft: TaxReturnInputDraft = {
          ...w2Batch(c.taxYear, c.wages, c.fed, c.stateWithheld),
          scheduleA: scheduleAFor(c.explicitSalt, 0, 0),
        };
        const base: DraftMergeBase = { taxInput: explicitDraft, audit: [], fileKeys: [], importWarnings: [], totalCostUsd: 0 };
        const afterLender = mergeDraftBatch(base, { taxInput: lenderBatch(c.taxYear, c.mortgage, c.propertyTax), fileKeys: ["lender"] });
        const parsedAfterLender = TaxReturnInputSchema.parse(afterLender.taxInput);
        expect(parsedAfterLender.scheduleA?.stateAndLocalTaxesCents).toBe(c.explicitSalt);
        expect(parsedAfterLender.scheduleA?.mortgageInterestCents).toBe(c.mortgage);

        const newW2 = w2Batch(c.taxYear, c.newWages, c.fed, c.newStateWithheld);
        const afterW2 = mergeDraftBatch(nextBase(afterLender), { taxInput: newW2, fileKeys: ["w2"] });
        expect(TaxReturnInputSchema.parse(afterW2.taxInput).scheduleA?.stateAndLocalTaxesCents).toBe(c.explicitSalt);

        const afterCombined = mergeDraftBatch(base, {
          taxInput: combinedBatch(c.taxYear, c.newWages, c.fed, c.newStateWithheld, c.mortgage, c.propertyTax),
          fileKeys: ["combined"],
        });
        expect(TaxReturnInputSchema.parse(afterCombined.taxInput).scheduleA?.stateAndLocalTaxesCents).toBe(c.explicitSalt);
      },
    });

    const explicitSalt = 246_800;
    const draftWithExplicit: TaxReturnInputDraft = {
      ...baseDraft(2025),
      w2s: w2Batch(2025, 20_000_000, 2_500_000, 500_000).w2s,
      scheduleA: scheduleAFor(explicitSalt, 0, 0),
    };
    const afterLender = parseSubmit(
      await dispatchLocalSubmitExtraction({ draft: draftWithExplicit, documents: [lenderDoc("First Lender", 2_500_000, 500_000)] }),
    );
    expect(afterLender.draft.scheduleA?.stateAndLocalTaxesCents).toBe(explicitSalt);
    expect(afterLender.draft.scheduleA?.mortgageInterestCents).toBe(2_500_000);

    const afterNewW2 = parseSubmit(
      await dispatchLocalSubmitExtraction({
        draft: afterLender.draft,
        documents: [w2Doc("Second Employer", 8_000_000, 1_000_000, 750_000)],
      }),
    );
    expect(afterNewW2.draft.scheduleA?.stateAndLocalTaxesCents).toBe(explicitSalt);

    const auto = parseSubmit(
      await dispatchLocalSubmitExtraction({
        documents: [w2Doc("Acme Corp", 20_000_000, 2_500_000, 500_000), lenderDoc("First Lender", 2_500_000, 500_000)],
      }),
    );
    expect(auto.draft.scheduleA?.stateAndLocalTaxesCents).toBe(500_000);
    if (auto.draft.scheduleA === undefined) throw new Error("expected Schedule A");
    const edited = { ...auto.draft, scheduleA: { ...auto.draft.scheduleA, stateAndLocalTaxesCents: explicitSalt } };
    const editedThenW2 = parseSubmit(
      await dispatchLocalSubmitExtraction({ draft: edited, documents: [w2Doc("Second Employer", 8_000_000, 1_000_000, 750_000)] }),
    );
    expect(editedThenW2.draft.scheduleA?.stateAndLocalTaxesCents).toBe(explicitSalt);
  });
});

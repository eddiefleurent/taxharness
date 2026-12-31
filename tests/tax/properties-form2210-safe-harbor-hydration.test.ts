import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mergeCarryforwardIntoTaxInput, parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { mergeCarryforwardExtras } from "../../src/pipeline/structured-digest.js";
import { hydrateCarryovers } from "../../src/tax/carryover-hydration.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { FiledPacketDraftSchema, rollForwardFromFiledPacket } from "../../src/tax/index.js";
import { applyCarryforwardToInput, importCarryforwardJson } from "../../src/workspace/carryforward.js";

const FILING_STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs", "hoh"];

function makePacketDraft(safeHarbor: { priorYearTaxCents: number; priorYearAgiCents: number; priorYearFilingStatus?: FilingStatus }) {
  return FiledPacketDraftSchema.parse({ taxYear: 2024, confirmed: true, lines: [], warnings: [], carryovers: { safeHarbor } });
}

describe("unified Form 2210 safe harbor carryover hydration", () => {
  it("preserves priorYearFilingStatus across CLI structured import, workspace import, and packet rollover", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: -2_000_000, max: 30_000_000 }),
        fc.constantFrom(...FILING_STATUSES),
        fc.constantFrom(...FILING_STATUSES),
        (priorTax, priorAgi, priorStatus, currentStatus) => {
          const parsed = parsePriorYearCarryforward({
            schemaVersion: 1,
            priorTaxYear: 2024,
            filingStatus: priorStatus,
            priorYearFederalTaxCents: priorTax,
            priorYearAgiCents: priorAgi,
          }).carryforward;

          const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: currentStatus, state: "none" };
          const expected = { priorYearTaxCents: priorTax, priorYearAgiCents: priorAgi, priorYearFilingStatus: priorStatus };

          const cliMerged = mergeCarryforwardExtras(base, parsed, undefined, 2025);
          expect(cliMerged.form2210).toEqual(expected);

          const workspaceMerged = applyCarryforwardToInput(base, parsed);
          expect(workspaceMerged.form2210).toEqual(expected);

          const directMerged = mergeCarryforwardIntoTaxInput(base, parsed);
          expect(directMerged.form2210).toEqual(expected);

          const rollover = rollForwardFromFiledPacket(makePacketDraft(expected), 2025, base);
          expect(rollover.nextInput.form2210).toEqual(expected);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("evaluates MFJ 2025 marital-status-change reproduction with Box E triggered and $9,000 shortfall after carryforward import", () => {
    const carryforward = parsePriorYearCarryforward({
      schemaVersion: 1,
      priorTaxYear: 2024,
      filingStatus: "single",
      priorYearFederalTaxCents: 1_000_000,
      priorYearAgiCents: 10_000_000,
    }).carryforward;

    const baseDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 1_000_000 }],
      form2210: { priorYearSpouseSeparateTaxCents: 900_000 },
    };

    for (const hydrated of [
      mergeCarryforwardExtras(baseDraft, carryforward, undefined, 2025),
      applyCarryforwardToInput(baseDraft, carryforward),
      rollForwardFromFiledPacket(
        makePacketDraft({ priorYearTaxCents: 1_000_000, priorYearAgiCents: 10_000_000, priorYearFilingStatus: "single" }),
        2025,
        baseDraft,
      ).nextInput,
    ]) {
      expect(hydrated.form2210).toEqual({
        priorYearSpouseSeparateTaxCents: 900_000,
        priorYearTaxCents: 1_000_000,
        priorYearAgiCents: 10_000_000,
        priorYearFilingStatus: "single",
      });
      const parsedInput = TaxReturnInputSchema.parse(hydrated);
      const evaluated = calculateReturnWithState(parsedInput);
      expect(evaluated.federal.form2210?.safeHarborMet).toBe(false);
      expect(evaluated.federal.form2210?.shortfallCents).toBe(900_000);
      expect(evaluated.federal.form2210?.boxETriggered).toBe(true);
    }
  });

  it("backfills safe harbor onto partial form2210 with quarterlyEstimatedPaymentsCents without false conflict warnings", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 5_000_000 }),
        fc.integer({ min: -1_000_000, max: 25_000_000 }),
        fc.constantFrom(...FILING_STATUSES),
        fc.tuple(
          fc.integer({ min: 0, max: 500_000 }),
          fc.integer({ min: 0, max: 500_000 }),
          fc.integer({ min: 0, max: 500_000 }),
          fc.integer({ min: 0, max: 500_000 }),
        ),
        (priorTax, priorAgi, priorStatus, quarterly) => {
          const base: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "mfj",
            state: "none",
            form2210: { quarterlyEstimatedPaymentsCents: quarterly },
          };
          const cf = parsePriorYearCarryforward({
            schemaVersion: 1,
            priorTaxYear: 2024,
            filingStatus: priorStatus,
            priorYearFederalTaxCents: priorTax,
            priorYearAgiCents: priorAgi,
          }).carryforward;
          const expectedForm2210 = {
            quarterlyEstimatedPaymentsCents: quarterly,
            priorYearTaxCents: priorTax,
            priorYearAgiCents: priorAgi,
            priorYearFilingStatus: priorStatus,
          };

          const cliWarnings: string[] = [];
          const cliMerged = mergeCarryforwardExtras(base, cf, undefined, 2025, { onWarning: (message) => cliWarnings.push(message) });
          expect(cliMerged.form2210).toEqual(expectedForm2210);
          expect(cliWarnings).toEqual([]);

          const rollover = rollForwardFromFiledPacket(
            makePacketDraft({ priorYearTaxCents: priorTax, priorYearAgiCents: priorAgi, priorYearFilingStatus: priorStatus }),
            2025,
            base,
            { overwrite: false },
          );
          expect(rollover.nextInput.form2210).toEqual(expectedForm2210);
          expect(rollover.warnings.some((w) => w.startsWith("Kept your entered Form 2210"))).toBe(false);

          const workspaceMerged = applyCarryforwardToInput(base, cf);
          expect(workspaceMerged.form2210).toEqual(expectedForm2210);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("hydrates negative-AGI loss returns and zero-tax returns with known filing status across all three paths", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -5_000_000, max: -1 }),
        fc.option(fc.constantFrom(...FILING_STATUSES), { nil: undefined }),
        (negativeAgi, priorStatus) => {
          const cf = parsePriorYearCarryforward({
            schemaVersion: 1,
            priorTaxYear: 2024,
            ...(priorStatus !== undefined ? { filingStatus: priorStatus } : {}),
            priorYearFederalTaxCents: 0,
            priorYearAgiCents: negativeAgi,
          }).carryforward;
          const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none" };
          const expected = {
            priorYearTaxCents: 0,
            priorYearAgiCents: negativeAgi,
            ...(priorStatus !== undefined ? { priorYearFilingStatus: priorStatus } : {}),
          };

          expect(mergeCarryforwardExtras(base, cf, undefined, 2025).form2210).toEqual(expected);
          expect(applyCarryforwardToInput(base, cf).form2210).toEqual(expected);
          expect(rollForwardFromFiledPacket(makePacketDraft(expected), 2025, base).nextInput.form2210).toEqual(expected);
        },
      ),
      { numRuns: 40 },
    );

    const lossReturn = parsePriorYearCarryforward({
      schemaVersion: 1,
      priorTaxYear: 2024,
      priorYearFederalTaxCents: 0,
      priorYearAgiCents: -500_000,
    }).carryforward;
    const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none" };
    expect(mergeCarryforwardExtras(base, lossReturn, undefined, 2025).form2210).toEqual({
      priorYearTaxCents: 0,
      priorYearAgiCents: -500_000,
    });
    expect(applyCarryforwardToInput(base, lossReturn).form2210).toEqual({ priorYearTaxCents: 0, priorYearAgiCents: -500_000 });
    expect(
      rollForwardFromFiledPacket(makePacketDraft({ priorYearTaxCents: 0, priorYearAgiCents: -500_000 }), 2025, base).nextInput.form2210,
    ).toEqual({ priorYearTaxCents: 0, priorYearAgiCents: -500_000 });

    const emptyCarryforward = parsePriorYearCarryforward({
      schemaVersion: 1,
      priorTaxYear: 2024,
      shortTermLossCarryforwardCents: 250_000,
    }).carryforward;
    expect(mergeCarryforwardExtras(base, emptyCarryforward, undefined, 2025).form2210).toBeUndefined();
    expect(applyCarryforwardToInput(base, emptyCarryforward).form2210).toBeUndefined();
  });

  it("keeps conflicting entered safe harbor fields with warnings when overwrite is false, backfills missing filing status, and stays idempotent", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.integer({ min: -1_000_000, max: 20_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.constantFrom(...FILING_STATUSES),
        fc.constantFrom(...FILING_STATUSES),
        (existingTax, existingAgi, delta, existingStatus, incomingStatus) => {
          const existing: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus: "mfj",
            form2210: {
              priorYearTaxCents: existingTax,
              priorYearAgiCents: existingAgi,
              quarterlyEstimatedPaymentsCents: [10_000, 10_000, 10_000, 10_000],
            },
          };

          const matchingBackfill = hydrateCarryovers(
            existing,
            { safeHarbor: { priorYearTaxCents: existingTax, priorYearAgiCents: existingAgi, priorYearFilingStatus: incomingStatus } },
            { overwrite: false },
          );
          expect(matchingBackfill.nextInput.form2210).toEqual({
            priorYearTaxCents: existingTax,
            priorYearAgiCents: existingAgi,
            priorYearFilingStatus: incomingStatus,
            quarterlyEstimatedPaymentsCents: [10_000, 10_000, 10_000, 10_000],
          });
          expect(matchingBackfill.warnings).toEqual([]);

          const idempotent = hydrateCarryovers(
            matchingBackfill.nextInput,
            { safeHarbor: { priorYearTaxCents: existingTax, priorYearAgiCents: existingAgi, priorYearFilingStatus: incomingStatus } },
            { overwrite: false },
          );
          expect(idempotent.nextInput).toEqual(matchingBackfill.nextInput);
          expect(idempotent.warnings).toEqual([]);

          const taxConflict = hydrateCarryovers(
            { ...existing, form2210: { ...existing.form2210, priorYearFilingStatus: existingStatus } },
            {
              safeHarbor: {
                priorYearTaxCents: existingTax + delta,
                priorYearAgiCents: existingAgi + delta,
                priorYearFilingStatus: incomingStatus,
              },
            },
            { overwrite: false },
          );
          expect(taxConflict.nextInput.form2210).toEqual({
            priorYearTaxCents: existingTax,
            priorYearAgiCents: existingAgi,
            priorYearFilingStatus: existingStatus,
            quarterlyEstimatedPaymentsCents: [10_000, 10_000, 10_000, 10_000],
          });
          expect(taxConflict.warnings.some((w) => w.includes("Form 2210 prior-year tax and AGI"))).toBe(true);
          expect(taxConflict.warnings.some((w) => w.includes("Form 2210 prior-year filing status"))).toBe(
            existingStatus !== incomingStatus,
          );
          for (const warning of taxConflict.warnings) expect(warning).not.toMatch(/\$\d/);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("never fabricates or overwrites prior-year tax and AGI from a loss-only carryforward with a filing status", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 500_000 }),
        fc.constantFrom(...FILING_STATUSES),
        fc.integer({ min: 1, max: 3_000_000 }),
        fc.integer({ min: 1, max: 20_000_000 }),
        (loss, status, enteredTax, enteredAgi) => {
          const cf = parsePriorYearCarryforward({
            schemaVersion: 1,
            priorTaxYear: 2024,
            filingStatus: status,
            shortTermLossCarryforwardCents: loss,
          }).carryforward;
          const empty: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none" };
          const entered: TaxReturnInputDraft = { ...empty, form2210: { priorYearTaxCents: enteredTax, priorYearAgiCents: enteredAgi } };
          for (const merge of [
            (input: TaxReturnInputDraft) => mergeCarryforwardExtras(input, cf, undefined, 2025),
            (input: TaxReturnInputDraft) => applyCarryforwardToInput(input, cf),
            (input: TaxReturnInputDraft) => mergeCarryforwardIntoTaxInput(input, cf, { overwriteNonZero: true }),
          ]) {
            expect(merge(empty).form2210).toBeUndefined();
            expect(merge(entered).form2210).toEqual({
              priorYearTaxCents: enteredTax,
              priorYearAgiCents: enteredAgi,
              priorYearFilingStatus: status,
            });
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("saves an AGI-only carryforward import as a valid return that claims no safe harbor", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: -5_000_000, max: 30_000_000 }).filter((agi) => agi !== 0),
        fc.constantFrom(...FILING_STATUSES),
        (agi, status) => {
          const json = JSON.stringify({ schemaVersion: 1, priorTaxYear: 2024, filingStatus: status, priorYearAgiCents: agi });
          const base: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none" };
          const expected = { priorYearAgiCents: agi, priorYearFilingStatus: status };
          const parsed = parsePriorYearCarryforward(json).carryforward;
          const imported = importCarryforwardJson(base, json);
          if (!imported.ok) throw new Error(imported.error);
          expect(imported.summary).toContain("AGI");
          expect(imported.summary).not.toContain("prior tax");
          for (const merged of [
            imported.nextInput,
            mergeCarryforwardExtras(base, parsed, undefined, 2025),
            mergeCarryforwardIntoTaxInput(base, parsed),
          ]) {
            expect(merged.form2210).toEqual(expected);
            const validated = TaxReturnInputSchema.parse({ ...base, ...merged });
            expect(calculateReturnWithState(validated).federal.form2210).toBeUndefined();
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("imports only the reported amounts and names only the entered amounts it kept", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 3_000_000 }),
        fc.integer({ min: 0, max: 20_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        (tax, agi, delta) => {
          const harbor = { safeHarbor: { priorYearTaxCents: tax + delta, priorYearAgiCents: agi + delta } };
          const message = (fields: string) =>
            `Kept your entered Form 2210 prior-year ${fields}. The prior-year return shows a different amount.`;
          const draft = (form2210: TaxReturnInputDraft["form2210"]): TaxReturnInputDraft => ({ taxYear: 2025, form2210 });

          const agiOnly = hydrateCarryovers(draft({ priorYearAgiCents: agi }), harbor);
          expect(agiOnly.nextInput.form2210).toEqual({ priorYearTaxCents: tax + delta, priorYearAgiCents: agi });
          expect(agiOnly.warnings).toEqual([message("AGI")]);

          const taxOnly = hydrateCarryovers(draft({ priorYearTaxCents: tax }), harbor);
          expect(taxOnly.nextInput.form2210).toEqual({ priorYearTaxCents: tax, priorYearAgiCents: agi + delta });
          expect(taxOnly.warnings).toEqual([message("tax")]);

          const both = hydrateCarryovers(draft({ priorYearTaxCents: tax, priorYearAgiCents: agi }), harbor);
          expect(both.warnings).toEqual([message("tax and AGI")]);

          const fresh: TaxReturnInputDraft = { taxYear: 2025 };
          expect(hydrateCarryovers(fresh, { safeHarbor: { priorYearAgiCents: agi } }).nextInput.form2210).toEqual(
            agi === 0 ? undefined : { priorYearAgiCents: agi },
          );
          expect(hydrateCarryovers(fresh, { safeHarbor: { priorYearTaxCents: tax } }).nextInput.form2210).toEqual({
            priorYearTaxCents: tax,
          });
        },
      ),
      { numRuns: 30 },
    );
  });

  it("keeps omitted priorYearAgiCents unset after validation so non-overwrite import applies 110% safe harbor without false conflict", () => {
    const validated = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 25_000_000, box2FedWithheldCents: 2_000_000 }],
      form2210: { priorYearTaxCents: 2_000_000 },
    });
    expect(validated.form2210?.priorYearAgiCents).toBeUndefined();

    const hydrated = hydrateCarryovers(
      validated,
      { safeHarbor: { priorYearTaxCents: 2_000_000, priorYearAgiCents: 20_000_000 } },
      { overwrite: false },
    );
    expect(hydrated.warnings).toEqual([]);
    expect(hydrated.nextInput.form2210).toEqual({ priorYearTaxCents: 2_000_000, priorYearAgiCents: 20_000_000 });

    const evaluated = calculateReturnWithState(TaxReturnInputSchema.parse(hydrated.nextInput));
    expect(evaluated.federal.form2210?.priorYearSafeHarborPercent).toBe(110);
    expect(evaluated.federal.form2210?.priorYearThresholdCents).toBe(2_200_000);

    const parsedCarryforward = parsePriorYearCarryforward({
      schemaVersion: 1,
      priorTaxYear: 2024,
      priorYearFederalTaxCents: 2_000_000,
      priorYearAgiCents: 20_000_000,
    }).carryforward;
    const mergedWarnings: string[] = [];
    const merged = mergeCarryforwardIntoTaxInput(validated, parsedCarryforward, {
      overwriteNonZero: false,
      onWarning: (message) => mergedWarnings.push(message),
    });
    expect(mergedWarnings).toEqual([]);
    expect(merged.form2210).toEqual({ priorYearTaxCents: 2_000_000, priorYearAgiCents: 20_000_000 });

    for (const explicitAgi of [10_000_000, 0]) {
      const explicitValidated = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        form2210: { priorYearTaxCents: 2_000_000, priorYearAgiCents: explicitAgi },
      });
      expect(explicitValidated.form2210?.priorYearAgiCents).toBe(explicitAgi);
      const conflict = hydrateCarryovers(
        explicitValidated,
        { safeHarbor: { priorYearTaxCents: 2_000_000, priorYearAgiCents: 20_000_000 } },
        { overwrite: false },
      );
      expect(conflict.nextInput.form2210?.priorYearAgiCents).toBe(explicitAgi);
      expect(conflict.warnings).toEqual(["Kept your entered Form 2210 prior-year AGI. The prior-year return shows a different amount."]);
    }
  });
});

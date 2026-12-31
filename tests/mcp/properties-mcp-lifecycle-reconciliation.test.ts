import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { form3921RecordKey } from "../../src/pipeline/dedupe.js";
import { type TaxReturnInput, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeSubmittedLotPage as page, sumCapitalLots } from "../helpers/capital-lot-fixtures.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const NOW = () => "2026-03-20T12:00:00.000Z";

interface SubmitPayload {
  draft: TaxReturnInput;
  appliedCount: number;
  deduplicatedCount: number;
  warnings: Array<{ code: string; message: string }>;
  documents: Array<{ status: string }>;
}

function parseSubmit(result: McpToolCallResult): SubmitPayload {
  expect(result.isError, result.content[0]?.text).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}") as SubmitPayload;
}

describe("MCP sequential workspace lifecycle reconciliation", () => {
  it("persists form1098s, deduplicates renamed copies, supersedes corrected 1098s and K-1s without doubling", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-lifecycle-mcp-")));
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        {
          workspace: "lifecycle-ws",
          input: {
            taxYear: 2025,
            filingStatus: "mfj",
            state: "NC",
            scheduleA: {
              stateAndLocalTaxesCents: 0,
              mortgageInterestCents: 0,
              charitableCashCents: 250_000,
              charitableNonCashCents: 0,
              medicalExpensesCents: 0,
            },
          },
        },
        { root, now: NOW },
      );
      expect(opened.isError).toBeUndefined();

      const submit = (documents: unknown[]) =>
        dispatchLocalSubmitExtraction({ workspace: "lifecycle-ws", includeInput: true, documents }, { root, now: NOW }).then(parseSubmit);

      const first1098 = await submit([
        {
          sourcePath: "/docs/1098-original.pdf",
          form1098s: [
            {
              payerOrEmployerName: "First Mortgage",
              accountLast4: "4321",
              box1MortgageInterest: "10,000.00",
              box2OutstandingPrincipal: "400,000.00",
              propertyTax: "2,000.00",
            },
          ],
        },
      ]);
      expect(first1098.draft.form1098s).toHaveLength(1);
      expect(first1098.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
      expect(first1098.draft.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
      expect(first1098.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);
      expect(first1098.draft.scheduleA?.charitableCashCents).toBe(250_000);

      const renamedDup = await submit([
        {
          sourcePath: "/docs/1098-renamed-copy.pdf",
          form1098s: [
            {
              payerOrEmployerName: "First Mortgage",
              accountLast4: "4321",
              box1MortgageInterest: "10,000.00",
              box2OutstandingPrincipal: "400,000.00",
              propertyTax: "2,000.00",
            },
          ],
        },
      ]);
      expect(renamedDup.draft.form1098s).toHaveLength(1);
      expect(renamedDup.draft.scheduleA?.mortgageInterestCents).toBe(1_000_000);
      expect(renamedDup.draft.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
      expect(renamedDup.draft.scheduleA?.realEstateTaxesCents).toBe(200_000);

      const corrected1098 = await submit([
        {
          sourcePath: "/docs/1098-corrected.pdf",
          form1098s: [
            {
              payerOrEmployerName: "First Mortgage",
              accountLast4: "4321",
              corrected: true,
              box1MortgageInterest: "12,000.00",
              box2OutstandingPrincipal: "400,000.00",
              propertyTax: "2,400.00",
            },
          ],
        },
      ]);
      expect(corrected1098.draft.form1098s).toHaveLength(1);
      expect(corrected1098.draft.form1098s?.[0]?.corrected).toBe(true);
      expect(corrected1098.draft.scheduleA?.mortgageInterestCents).toBe(1_200_000);
      expect(corrected1098.draft.scheduleA?.mortgageAverageBalanceCents).toBe(40_000_000);
      expect(corrected1098.draft.scheduleA?.realEstateTaxesCents).toBe(240_000);
      expect(corrected1098.draft.scheduleA?.charitableCashCents).toBe(250_000);
      expect(corrected1098.warnings.some((w) => w.code === "statement_lifecycle")).toBe(true);

      const firstK1 = await submit([
        {
          sourcePath: "/docs/k1-original.pdf",
          scheduleK1s: [{ k1Form: "1065", payerOrEmployerName: "Oak Partners LP", ein: "12-3456789", k1OrdinaryBusiness: "45,000.00" }],
        },
      ]);
      expect(firstK1.draft.scheduleK1s).toHaveLength(1);
      expect(firstK1.draft.scheduleK1s?.[0]?.ordinaryBusinessCents).toBe(4_500_000);

      const correctedK1 = await submit([
        {
          sourcePath: "/docs/k1-corrected.pdf",
          scheduleK1s: [
            {
              k1Form: "1065",
              payerOrEmployerName: "Oak Partners LP",
              ein: "12-3456789",
              corrected: true,
              k1FinalK1: true,
              k1OrdinaryBusiness: "50,000.00",
            },
          ],
        },
      ]);
      expect(correctedK1.draft.scheduleK1s).toHaveLength(1);
      expect(correctedK1.draft.scheduleK1s?.[0]?.ordinaryBusinessCents).toBe(5_000_000);
      expect(correctedK1.draft.scheduleK1s?.[0]?.corrected).toBe(true);
      expect(correctedK1.draft.scheduleK1s?.[0]?.finalK1).toBe(true);
      expect(correctedK1.warnings.some((w) => w.code === "statement_lifecycle")).toBe(true);

      const first3921 = await submit([
        {
          sourcePath: "/docs/3921-original.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "7788",
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "110.00",
              sharesTransferred: "1000",
            },
          ],
        },
      ]);
      expect(first3921.draft.isoExercises).toHaveLength(1);
      expect(first3921.draft.isoBargainElementCents).toBe(10_000_000);

      const replayed3921 = await submit([
        {
          sourcePath: "/docs/3921-original-copy.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "7788",
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "110.00",
              sharesTransferred: "1000",
            },
          ],
        },
      ]);
      expect(replayed3921.appliedCount).toBe(0);
      expect(replayed3921.deduplicatedCount).toBe(1);
      expect(replayed3921.documents[0]?.status).toBe("duplicate");
      expect(replayed3921.draft.isoExercises).toHaveLength(1);
      expect(replayed3921.draft.isoBargainElementCents).toBe(10_000_000);

      const corrected3921 = await submit([
        {
          sourcePath: "/docs/3921-corrected.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "7788",
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "90.00",
              sharesTransferred: "1000",
            },
          ],
        },
      ]);
      expect(corrected3921.draft.isoExercises).toHaveLength(1);
      expect(corrected3921.draft.isoExercises?.[0]?.corrected).toBe(true);
      expect(corrected3921.draft.isoBargainElementCents).toBe(8_000_000);
      expect(corrected3921.warnings.some((w) => w.code === "statement_lifecycle")).toBe(true);
      expect(corrected3921.warnings.some((w) => w.code === "iso_bargain_element_conflict")).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("reconciles workspace-patched Form 3921 records with subsequent distinct and corrected extraction submits", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-lifecycle-3921-patch-")));
    try {
      const opened = await dispatchWorkspaceTool(
        "taxharness_workspace_open",
        {
          workspace: "iso-patch-ws",
          input: {
            taxYear: 2025,
            filingStatus: "single",
            state: "none",
            w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
          },
        },
        { root, now: NOW },
      );
      expect(opened.isError).toBeUndefined();

      const patched = await dispatchWorkspaceTool(
        "taxharness_workspace_patch",
        {
          workspace: "iso-patch-ws",
          operations: [
            {
              op: "add",
              collection: "isoExercises",
              record: {
                id: "iso-patched-1",
                corporation: "Acme Corp",
                dateGranted: "2021-01-15",
                dateExercised: "2025-03-15",
                exercisePricePerShareMicros: 10_000_000,
                fmvPerShareAtExerciseMicros: 110_000_000,
                sharesTransferred: 1000,
                bargainElementCents: 10_000_000,
                accountLast4: "4321",
              },
            },
          ],
        },
        { root, now: NOW },
      );
      expect(patched.isError).toBeUndefined();

      const submit = (documents: unknown[]) =>
        dispatchLocalSubmitExtraction({ workspace: "iso-patch-ws", includeInput: true, documents }, { root, now: NOW }).then(parseSubmit);

      const distinct = await submit([
        {
          sourcePath: "/docs/3921-second-event.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "4321",
              dateGranted: "2022-06-01",
              dateExercised: "2025-09-15",
              exercisePricePerShare: "20.00",
              fmvPerShareAtExercise: "70.00",
              sharesTransferred: "400",
            },
          ],
        },
      ]);
      expect(distinct.appliedCount).toBe(1);
      expect(distinct.draft.isoExercises).toHaveLength(2);
      expect(distinct.draft.isoBargainElementCents).toBe(12_000_000);
      expect(calculateReturn(TaxReturnInputSchema.parse(distinct.draft)).federal.form6251?.isoBargainElementCents).toBe(12_000_000);

      const correctedFirst = await submit([
        {
          sourcePath: "/docs/3921-first-corrected.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "4321",
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "90.00",
              sharesTransferred: "1000",
            },
          ],
        },
      ]);
      expect(correctedFirst.appliedCount).toBe(1);
      expect(correctedFirst.draft.isoExercises).toHaveLength(2);
      expect(correctedFirst.draft.isoBargainElementCents).toBe(10_000_000);
      expect(calculateReturn(TaxReturnInputSchema.parse(correctedFirst.draft)).federal.form6251?.isoBargainElementCents).toBe(10_000_000);
      expect(correctedFirst.warnings.some((w) => w.code === "statement_lifecycle" && /supersed/i.test(w.message))).toBe(true);
      expect(correctedFirst.warnings.some((w) => w.code === "iso_bargain_element_conflict")).toBe(false);

      const replayCorrected = await submit([
        {
          sourcePath: "/docs/3921-first-corrected-replay.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4: "4321",
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: "10.00",
              fmvPerShareAtExercise: "90.00",
              sharesTransferred: "1000",
            },
          ],
        },
      ]);
      expect(replayCorrected.appliedCount).toBe(0);
      expect(replayCorrected.deduplicatedCount).toBe(1);
      expect(replayCorrected.documents[0]?.status).toBe("duplicate");
      expect(replayCorrected.draft.isoExercises).toHaveLength(2);
      expect(replayCorrected.draft.isoBargainElementCents).toBe(10_000_000);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("flags an accountless compatible Form 3921 original alongside an exact-account replacement in both single-batch and cross-batch", async () => {
    const baseDraft = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none" });
    await runAsyncProperty({
      name: "accountless Form 3921 sibling warning alongside account-matched correction",
      runs: 5,
      baseSeed: 0x3921_d001,
      generate: (rng) => {
        const ex = rng.int(5, 25);
        const origFmv = ex + rng.int(20, 80);
        const corrFmv = ex + rng.int(10, 70);
        const finalCorrFmv = corrFmv === origFmv ? corrFmv + 5 : corrFmv;
        const shares = rng.int(50, 300);
        const extraShares = shares + rng.int(10, 100);
        return { ex, origFmv, corrFmv: finalCorrFmv, shares, extraShares, accountLast4: String(rng.int(1000, 9999)) };
      },
      check: async ({ ex, origFmv, corrFmv, shares, extraShares, accountLast4 }) => {
        const withAccountDoc = {
          sourcePath: "/docs/3921-with-acct.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: `${ex}.00`,
              fmvPerShareAtExercise: `${origFmv}.00`,
              sharesTransferred: String(shares),
            },
          ],
        };
        const accountlessDoc = {
          sourcePath: "/docs/3921-no-acct.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: `${ex}.00`,
              fmvPerShareAtExercise: `${origFmv}.00`,
              sharesTransferred: String(extraShares),
            },
          ],
        };
        const correctedDoc = {
          sourcePath: "/docs/3921-corr-acct.pdf",
          form3921s: [
            {
              payerOrEmployerName: "Acme Corp",
              accountLast4,
              corrected: true,
              dateGranted: "2021-01-15",
              dateExercised: "2025-03-15",
              exercisePricePerShare: `${ex}.00`,
              fmvPerShareAtExercise: `${corrFmv}.00`,
              sharesTransferred: String(shares),
            },
          ],
        };
        const expectedBargain = (corrFmv - ex) * 100 * shares + (origFmv - ex) * 100 * extraShares;

        const single = parseSubmit(
          await dispatchLocalSubmitExtraction({ draft: baseDraft, documents: [withAccountDoc, accountlessDoc, correctedDoc] }),
        );
        const batch1 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: baseDraft, documents: [withAccountDoc, accountlessDoc] }));
        const batch2 = parseSubmit(await dispatchLocalSubmitExtraction({ draft: batch1.draft, documents: [correctedDoc] }));

        for (const outcome of [single, batch2]) {
          expect(outcome.draft.isoExercises).toHaveLength(2);
          expect(outcome.draft.isoBargainElementCents).toBe(expectedBargain);
          expect(outcome.warnings.some((w) => w.code === "statement_lifecycle" && /supersed/i.test(w.message))).toBe(true);
          expect(outcome.warnings.some((w) => w.code === "statement_lifecycle" && /no account number/i.test(w.message))).toBe(true);
        }
      },
    });
  });

  it("matches and deduplicates equivalent Form 3921 date formats across workspace patch and extraction submits", async () => {
    const formatVariants = (year: number, month: number, day: number): readonly string[] => {
      const mm = String(month).padStart(2, "0");
      const dd = String(day).padStart(2, "0");
      return [`${mm}/${dd}/${year}`, `${month}/${day}/${year}`, `${year}/${mm}/${dd}`, `${year}-${month}-${day}`];
    };

    await runAsyncProperty({
      name: "Form 3921 non-ISO date format normalization across patch, correction, and replay",
      runs: 6,
      baseSeed: 0x3921_d002,
      generate: (rng) => {
        const grantMonth = rng.int(1, 9);
        const grantDay = rng.int(1, 28);
        const exMonth = rng.int(1, 9);
        const exDay = rng.int(1, 28);
        const variantIdx = rng.int(0, 3);
        const ex = rng.int(5, 25);
        const origFmv = ex + rng.int(30, 90);
        const corrFmv = ex + rng.int(10, 70);
        const finalCorrFmv = corrFmv === origFmv ? corrFmv + 4 : corrFmv;
        const shares = rng.int(100, 500);
        return { grantMonth, grantDay, exMonth, exDay, variantIdx, ex, origFmv, corrFmv: finalCorrFmv, shares };
      },
      check: async ({ grantMonth, grantDay, exMonth, exDay, variantIdx, ex, origFmv, corrFmv, shares }) => {
        const isoGranted = `2021-${String(grantMonth).padStart(2, "0")}-${String(grantDay).padStart(2, "0")}`;
        const isoExercised = `2025-${String(exMonth).padStart(2, "0")}-${String(exDay).padStart(2, "0")}`;
        const patchedGranted = formatVariants(2021, grantMonth, grantDay)[variantIdx] ?? isoGranted;
        const patchedExercised = formatVariants(2025, exMonth, exDay)[variantIdx] ?? isoExercised;
        const origSpread = (origFmv - ex) * 100 * shares;
        const corrSpread = (corrFmv - ex) * 100 * shares;

        const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-3921-datefmt-")));
        try {
          const opened = await dispatchWorkspaceTool(
            "taxharness_workspace_open",
            { workspace: "iso-date-ws", input: { taxYear: 2025, filingStatus: "single", state: "none" } },
            { root, now: NOW },
          );
          expect(opened.isError).toBeUndefined();

          const patched = await dispatchWorkspaceTool(
            "taxharness_workspace_patch",
            {
              workspace: "iso-date-ws",
              operations: [
                {
                  op: "add",
                  collection: "isoExercises",
                  record: {
                    id: "iso-patched-datefmt",
                    corporation: "Acme Corp",
                    dateGranted: patchedGranted,
                    dateExercised: patchedExercised,
                    exercisePricePerShareMicros: ex * 1_000_000,
                    fmvPerShareAtExerciseMicros: origFmv * 1_000_000,
                    sharesTransferred: shares,
                    bargainElementCents: origSpread,
                    accountLast4: "4321",
                  },
                },
              ],
            },
            { root, now: NOW },
          );
          expect(patched.isError).toBeUndefined();

          const submit = (documents: unknown[]) =>
            dispatchLocalSubmitExtraction({ workspace: "iso-date-ws", includeInput: true, documents }, { root, now: NOW }).then(
              parseSubmit,
            );

          const replayIso = await submit([
            {
              sourcePath: "/docs/3921-iso-replay.pdf",
              form3921s: [
                {
                  payerOrEmployerName: "Acme Corp",
                  accountLast4: "4321",
                  dateGranted: isoGranted,
                  dateExercised: isoExercised,
                  exercisePricePerShare: `${ex}.00`,
                  fmvPerShareAtExercise: `${origFmv}.00`,
                  sharesTransferred: String(shares),
                },
              ],
            },
          ]);
          expect(replayIso.appliedCount).toBe(0);
          expect(replayIso.deduplicatedCount).toBe(1);
          expect(replayIso.documents[0]?.status).toBe("duplicate");
          expect(replayIso.draft.isoExercises).toHaveLength(1);
          expect(replayIso.draft.isoBargainElementCents).toBe(origSpread);

          const correctedIso = await submit([
            {
              sourcePath: "/docs/3921-iso-corr.pdf",
              form3921s: [
                {
                  payerOrEmployerName: "Acme Corp",
                  accountLast4: "4321",
                  corrected: true,
                  dateGranted: isoGranted,
                  dateExercised: isoExercised,
                  exercisePricePerShare: `${ex}.00`,
                  fmvPerShareAtExercise: `${corrFmv}.00`,
                  sharesTransferred: String(shares),
                },
              ],
            },
          ]);
          expect(correctedIso.appliedCount).toBe(1);
          expect(correctedIso.draft.isoExercises).toHaveLength(1);
          expect(correctedIso.draft.isoExercises?.[0]?.corrected).toBe(true);
          expect(correctedIso.draft.isoBargainElementCents).toBe(corrSpread);
          expect(calculateReturn(TaxReturnInputSchema.parse(correctedIso.draft)).federal.form6251?.isoBargainElementCents).toBe(corrSpread);
          expect(correctedIso.warnings.some((w) => w.code === "statement_lifecycle" && /supersed/i.test(w.message))).toBe(true);
          expect(correctedIso.warnings.some((w) => w.code === "iso_bargain_element_conflict")).toBe(false);

          const [savedExercise] = correctedIso.draft.isoExercises ?? [];
          expect(savedExercise?.corrected).toBe(true);
          expect(
            savedExercise
              ? form3921RecordKey({
                  id: "a",
                  corporation: "Acme Corp",
                  dateGranted: patchedGranted,
                  dateExercised: patchedExercised,
                  exercisePricePerShareMicros: ex * 1_000_000,
                  fmvPerShareAtExerciseMicros: corrFmv * 1_000_000,
                  sharesTransferred: shares,
                  bargainElementCents: corrSpread,
                  accountLast4: "4321",
                  corrected: true,
                }) === form3921RecordKey(savedExercise)
              : false,
          ).toBe(true);
        } finally {
          rmSync(root, { recursive: true, force: true });
        }
      },
    });
  });

  it("conserves continuation lots, exact proceeds/basis, and corrected flags on multi-page corrected 1099-B and 1099-DA submissions", async () => {
    const base = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", state: "none" });
    const sub = (draft: TaxReturnInput, documents: unknown[]) => dispatchLocalSubmitExtraction({ draft, documents }).then(parseSubmit);
    await runAsyncProperty({
      name: "multi-page corrected 1099-B and 1099-DA MCP submission conservation and supersession",
      runs: 10,
      baseSeed: 0x1099_b001,
      generate: (rng) => ({
        source: rng.pick(["1099-b", "crypto"] as const),
        k2: rng.pick(["continuation", "tax_form"] as const),
        rev: rng.bool(),
        accountLast4: String(rng.int(1000, 9999)),
        o: rng.cents(500, 30_000),
        p1: rng.cents(500, 40_000),
        p2: rng.cents(500, 40_000),
        b1: rng.cents(200, 20_000),
        b2: rng.cents(200, 20_000),
      }),
      check: async ({ source, k2, rev, accountLast4, o, p1, p2, b1, b2 }) => {
        const payer = source === "crypto" ? "Coinbase" : "Schwab";
        const mk = (s: string, n: number, k: string, d: string, proceedsCents: number, basisCents: number, corrected = false, py = payer) =>
          page(s, n, k, { source, payer: py, accountLast4, description: d, proceedsCents, basisCents, corrected });
        const corr = rev
          ? [mk("/docs/c.pdf", 2, k2, "L2", p2, b2), mk("/docs/c.pdf", 1, "tax_form", "L1", p1, b1, true)]
          : [mk("/docs/c.pdf", 1, "tax_form", "L1", p1, b1, true), mk("/docs/c.pdf", 2, k2, "L2", p2, b2)];
        const solo = await sub(base, corr);
        expect(sumCapitalLots(solo.draft.capitalLots)).toEqual([2, p1 + p2, b1 + b2]);
        expect(solo.draft.capitalLots.every((l) => l.corrected === true)).toBe(true);
        expect(solo.warnings.some((w) => /superseded original|was replaced by a corrected statement/i.test(w.message))).toBe(false);
        const r1 = await sub(base, [mk("/docs/o.pdf", 1, "tax_form", "O", o, b1)]);
        const r2 = await sub(r1.draft, corr);
        expect(sumCapitalLots(r2.draft.capitalLots)).toEqual([2, p1 + p2, b1 + b2]);
        expect(r2.draft.capitalLots.every((l) => l.corrected === true)).toBe(true);
        const r3 = await sub(r2.draft, [mk("/docs/v.pdf", 1, "tax_form", "V", 10_000, 5_000, false, "Vanguard")]);
        expect(sumCapitalLots(r3.draft.capitalLots)).toEqual([3, p1 + p2 + 10_000, b1 + b2 + 5_000]);
      },
    });
  });
});

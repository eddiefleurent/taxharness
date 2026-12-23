import { act, createElement } from "react";
import { describe, expect, it, vi } from "vitest";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { createInitialReturnDocument } from "../../src/ui/draft/return-state.js";
import { SAMPLE_2025_INPUT } from "../../src/ui/draft/sample-return.js";
import { useReturnFiles } from "../../src/ui/review/ReturnFileActions.js";
import { mapUnreadPagesForAudit, reconcileCaseAudit } from "../../src/ui/review/review-edits.js";
import { workspaceTransferLines } from "../../src/ui/review/transfer-lines.js";
import { Workspace } from "../../src/ui/workbench/Workspace.js";
import { applyCarryforwardToInput, parseCarryforwardPayload } from "../../src/workspace/carryforward.js";
import { buttonByText, deferred, mountDom } from "../helpers/ui-return-workflows-helpers.js";

describe("multi-state UI with none/no-tax primary state", () => {
  it("emits part-year state transfer sheet lines only when a part-year state is present with primary state none", () => {
    const multiInput: TaxReturnInputDraft = {
      ...SAMPLE_2025_INPUT,
      state: "none",
      partYearStates: [{ state: "NC", residency: "part_year", apportionmentRatio: 0.5 }],
    };
    const multiResult = calculateReturn(multiInput);
    const lines = workspaceTransferLines(multiResult, "none");
    expect(lines.some((line) => line.form === multiResult.state.formName)).toBe(true);

    const fedOnlyResult = calculateReturn({ ...SAMPLE_2025_INPUT, state: "none" });
    const fedLines = workspaceTransferLines(fedOnlyResult, "none");
    expect(fedLines.some((line) => line.form === fedOnlyResult.state.formName)).toBe(false);
  });
});

describe("mergeIngestBatch unreadPages & Form 1098 scheduleA", () => {
  it("remaps unreadPages document indices, maps back for audit ack, and merges scheduleA without dropping 1098 amounts", () => {
    const f1 = new File(["a"], "w2.pdf");
    const f2 = new File(["b"], "1098.pdf");
    const baseDoc = createInitialReturnDocument({
      taxInput: {
        taxYear: 2025,
        w2s: [],
        scheduleA: {
          stateAndLocalTaxesCents: 400_000,
          mortgageInterestCents: 600_000,
          charitableCashCents: 100_000,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      },
      result: null,
      importSources: { files: [f1], records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} } },
      audit: [
        {
          source: { uploadIndex: 0, physicalPage: 1 },
          filename: "w2.pdf",
          pageIndex: 0,
          recordsExtracted: 1,
          totalCostUsd: 0,
          modelUsed: null,
          escalated: false,
          skippedAsNoise: false as const,
          triage: { formType: "", formTypeConfidence: 0, route: "", model: "", costUsd: null },
        },
      ],
    });
    if (baseDoc.kind !== "loaded") throw new Error("expected loaded");

    const batch = {
      taxInput: {
        taxYear: 2025 as const,
        w2s: [],
        scheduleA: {
          stateAndLocalTaxesCents: 250_000,
          mortgageInterestCents: 800_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
        unreadPages: [{ document: 0, page: 3, reason: "timeout" as const }],
      },
      files: [f2],
      audit: [
        {
          source: { uploadIndex: 0, physicalPage: 1 },
          filename: "1098.pdf",
          pageIndex: 0,
          recordsExtracted: 0,
          totalCostUsd: 0,
          modelUsed: null,
          escalated: false,
          skippedAsNoise: false as const,
          triage: { formType: "", formTypeConfidence: 0, route: "", model: "", costUsd: null },
        },
      ],
    };

    const merged = mergeIngestBatch(baseDoc, batch);
    expect(merged.taxInput.unreadPages).toEqual([{ document: 1, page: 3, reason: "timeout" }]);
    expect(merged.importSources?.unreadDocs).toEqual({ "1:3:timeout": 0 });
    expect(merged.taxInput.scheduleA).toEqual({
      stateAndLocalTaxesCents: 650_000,
      mortgageInterestCents: 1_400_000,
      charitableCashCents: 100_000,
      charitableNonCashCents: 0,
      medicalExpensesCents: 0,
      otherItemizedCents: 0,
    });
    expect(mapUnreadPagesForAudit(merged.taxInput.unreadPages ?? [], merged.importSources?.unreadDocs)).toEqual([
      { document: 0, page: 3, reason: "timeout" },
    ]);
    expect(
      reconcileCaseAudit(
        merged.taxInput,
        { unreadPages: [{ document: 0, page: 3, reason: "timeout" }], ownerUnconfirmedW2Ids: [] },
        merged.importSources?.unreadDocs,
      ),
    ).toBe(merged.taxInput);

    const again = mergeIngestBatch({ ...baseDoc, ...merged }, batch);
    expect(again.stats.changed).toBe(false);
    expect(again.taxInput.scheduleA).toEqual(merged.taxInput.scheduleA);
  });

  it("excludes skipped duplicate W-2 state withholding from Schedule A while still merging new Form 1098 amounts", () => {
    const w2 = {
      id: "w2-1",
      owner: "primary" as const,
      employer: "Acme Corp",
      box1WagesCents: 15_000_000,
      box2FedWithheldCents: 2_500_000,
      state: "NC",
      box16StateWagesCents: 15_000_000,
      box17StateWithheldCents: 800_000,
    };
    const f1 = new File(["w2"], "w2-original.pdf", { lastModified: 1000 });
    const f2 = new File(["w2-copy"], "w2-renamed.pdf", { lastModified: 2000 });
    const baseDoc = createInitialReturnDocument({
      taxInput: {
        taxYear: 2025,
        filingStatus: "single",
        w2s: [w2],
        scheduleA: {
          stateAndLocalTaxesCents: 800_000,
          mortgageInterestCents: 0,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      },
      result: null,
      importSources: {
        files: [f1],
        records: { w2s: { 0: { uploadIndex: 0, physicalPage: 1 } }, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
      },
      audit: [],
    });
    if (baseDoc.kind !== "loaded") throw new Error("expected loaded");

    const duplicateOnly = mergeIngestBatch(baseDoc, {
      taxInput: {
        taxYear: 2025,
        filingStatus: "single",
        w2s: [{ ...w2, id: "w2-dup" }],
        scheduleA: {
          stateAndLocalTaxesCents: 800_000,
          mortgageInterestCents: 0,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      },
      files: [f2],
      audit: [],
    });
    expect(duplicateOnly.stats.recordsAdded).toBe(0);
    expect(duplicateOnly.stats.duplicatesSkipped).toBe(1);
    expect(duplicateOnly.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(800_000);

    const f3 = new File(["w2+1098"], "w2-and-1098.pdf", { lastModified: 3000 });
    const dupPlus1098 = mergeIngestBatch(baseDoc, {
      taxInput: {
        taxYear: 2025,
        filingStatus: "single",
        w2s: [{ ...w2, id: "w2-dup-2" }],
        scheduleA: {
          stateAndLocalTaxesCents: 800_000,
          mortgageInterestCents: 950_000,
          realEstateTaxesCents: 300_000,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        },
      },
      files: [f3],
      audit: [],
    });
    expect(dupPlus1098.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(800_000);
    expect(dupPlus1098.taxInput.scheduleA?.mortgageInterestCents).toBe(950_000);
    expect(dupPlus1098.taxInput.scheduleA?.realEstateTaxesCents).toBe(300_000);
  });

  it("merges disjoint Form 1095-A months, preserves metadata, warns on conflicts, and stays idempotent", () => {
    const zero = { enrollmentPremiumsCents: 0, slcspCents: 0, aptcCents: 0 };
    const monthAmount = (e: number, s: number, a: number) => ({ enrollmentPremiumsCents: e, slcspCents: s, aptcCents: a });
    const baseMonths = Array.from({ length: 12 }, (_, i) => (i < 6 ? monthAmount(50_000, 48_000, 30_000) : zero));
    const incomingMonth7 = Array.from({ length: 12 }, (_, i) => (i === 6 ? monthAmount(52_000, 49_000, 31_000) : zero));

    const baseDoc = createInitialReturnDocument({
      taxInput: { taxYear: 2025, w2s: [], form8962: { familySize: 3, region: "alaska", months: baseMonths } },
      result: null,
      importSources: { files: [new File(["1"], "1095a-1.pdf")], records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} } },
      audit: [],
    });
    if (baseDoc.kind !== "loaded") throw new Error("expected loaded");

    const disjointBatch = {
      taxInput: { taxYear: 2025 as const, w2s: [], form8962: { familySize: 1, region: "contiguous" as const, months: incomingMonth7 } },
      files: [new File(["2"], "1095a-2.pdf")],
      audit: [],
    };

    const merged = mergeIngestBatch(baseDoc, disjointBatch);
    expect(merged.taxInput.form8962?.familySize).toBe(3);
    expect(merged.taxInput.form8962?.region).toBe("alaska");
    expect(merged.taxInput.form8962?.months?.[6]).toEqual(monthAmount(52_000, 49_000, 31_000));
    expect(merged.importWarnings).toEqual([]);

    const remerged = mergeIngestBatch({ ...baseDoc, ...merged }, disjointBatch);
    expect(remerged.stats.changed).toBe(false);
    expect(remerged.importWarnings).toEqual([]);

    const conflictBatch = {
      taxInput: {
        taxYear: 2025 as const,
        w2s: [],
        form8962: {
          familySize: 2,
          region: "contiguous" as const,
          months: Array.from({ length: 12 }, (_, i) => (i === 0 ? monthAmount(60_000, 55_000, 35_000) : zero)),
        },
      },
      files: [new File(["3"], "1095a-conflict.pdf")],
      audit: [],
    };
    const conflicted = mergeIngestBatch({ ...baseDoc, ...merged }, conflictBatch);
    expect(conflicted.taxInput.form8962?.months?.[0]).toEqual(monthAmount(110_000, 48_000, 65_000));
    expect(conflicted.importWarnings).toHaveLength(1);
    expect(conflicted.importWarnings[0]?.filename).toBe("Form 1095-A");
    expect(conflicted.importWarnings[0]?.message).toContain("month(s) 1");

    const conflictedAgain = mergeIngestBatch({ ...baseDoc, ...conflicted }, conflictBatch);
    expect(conflictedAgain.stats.changed).toBe(false);
    expect(conflictedAgain.importWarnings).toHaveLength(1);

    const annualBase = createInitialReturnDocument({
      taxInput: {
        taxYear: 2025,
        w2s: [],
        form8962: { familySize: 2, region: "contiguous", annual: monthAmount(600_000, 580_000, 360_000) },
      },
      result: null,
      importSources: {
        files: [new File(["a"], "1095a-annual-1.pdf")],
        records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} },
      },
      audit: [],
    });
    if (annualBase.kind !== "loaded") throw new Error("expected loaded");
    const annualSame = mergeIngestBatch(annualBase, {
      taxInput: { taxYear: 2025, w2s: [], form8962: { familySize: 1, region: "hawaii", annual: monthAmount(600_000, 580_000, 360_000) } },
      files: [new File(["b"], "1095a-annual-2.pdf")],
      audit: [],
    });
    expect(annualSame.taxInput.form8962).toEqual(annualBase.taxInput.form8962);
    expect(annualSame.importWarnings).toEqual([]);

    const annualConflict = mergeIngestBatch(annualBase, {
      taxInput: {
        taxYear: 2025,
        w2s: [],
        form8962: { familySize: 2, region: "contiguous", annual: monthAmount(700_000, 580_000, 360_000) },
      },
      files: [new File(["c"], "1095a-annual-3.pdf")],
      audit: [],
    });
    expect(annualConflict.taxInput.form8962).toEqual(annualBase.taxInput.form8962);
    expect(annualConflict.importWarnings).toHaveLength(1);
    expect(annualConflict.importWarnings[0]?.filename).toBe("Form 1095-A");
    expect(annualConflict.importWarnings[0]?.message).toContain("annual totals");
  });

  it("preserves 1-based unreadPages document indices across 0-based file maps and audit round-trips", () => {
    const f1 = new File(["a"], "doc1.pdf", { lastModified: 100 });
    const f2 = new File(["b"], "doc2.pdf", { lastModified: 200 });
    const baseDoc = createInitialReturnDocument({
      taxInput: { taxYear: 2025, w2s: [] },
      result: null,
      importSources: { files: [f1], records: { w2s: {}, form1099Ints: {}, form1099Divs: {}, capitalLots: {} } },
      audit: [],
    });
    if (baseDoc.kind !== "loaded") throw new Error("expected loaded");

    const mergedOverlap = mergeIngestBatch(baseDoc, {
      taxInput: { taxYear: 2025, w2s: [], unreadPages: [{ document: 2, page: 1, reason: "timeout" }] },
      files: [f1, f2],
      audit: [],
    });
    expect(mergedOverlap.importSources?.files).toHaveLength(2);
    expect(mergedOverlap.taxInput.unreadPages).toEqual([{ document: 2, page: 1, reason: "timeout" }]);

    const mergedAppend = mergeIngestBatch(baseDoc, {
      taxInput: { taxYear: 2025, w2s: [], unreadPages: [{ document: 1, page: 4, reason: "invalid_json" }] },
      files: [f2],
      audit: [],
    });
    expect(mergedAppend.taxInput.unreadPages).toEqual([{ document: 2, page: 4, reason: "invalid_json" }]);
    expect(mergedAppend.importSources?.unreadDocs).toEqual({ "2:4:invalid_json": 1 });
    expect(mapUnreadPagesForAudit(mergedAppend.taxInput.unreadPages ?? [], mergedAppend.importSources?.unreadDocs)).toEqual([
      { document: 1, page: 4, reason: "invalid_json" },
    ]);
  });
});

describe("carryforward form2210 spread & async guards", () => {
  it("spreads existing.form2210 fields inside applyCarryforwardToInput", () => {
    const carry = parseCarryforwardPayload({
      schemaVersion: 1,
      priorYearFederalTaxCents: 500_000,
      priorYearAgiCents: 15_000_000,
    }).carryforward;
    const next = applyCarryforwardToInput(
      {
        taxYear: 2025,
        form2210: {
          priorYearTaxCents: 0,
          priorYearAgiCents: 0,
          quarterlyEstimatedPaymentsCents: [10_000, 10_000, 10_000, 10_000],
          annualizedTaxCents: [100_000, 200_000, 300_000, 400_000],
        },
      },
      carry,
    );
    expect(next.form2210).toEqual({
      quarterlyEstimatedPaymentsCents: [10_000, 10_000, 10_000, 10_000],
      annualizedTaxCents: [100_000, 200_000, 300_000, 400_000],
      priorYearTaxCents: 500_000,
      priorYearAgiCents: 15_000_000,
    });
  });

  it("cancels pending importCarryforwardFiles and loadSnapshot on clear/cancel", async () => {
    let latestFiles!: ReturnType<typeof useReturnFiles>;
    const onRestore = vi.fn();
    function Probe() {
      latestFiles = useReturnFiles({
        options: { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" },
        taxInput: SAMPLE_2025_INPUT,
        result: null,
        confirmations: {},
        importWarnings: [],
        onRestore,
      });
      return createElement("div");
    }
    await mountDom(createElement(Probe));
    const snapTextDeferred = deferred<string>();
    const fakeSnapFile = { name: "test.taxharness.json", size: 100, text: () => snapTextDeferred.promise } as unknown as File;
    act(() => latestFiles.loadSnapshot(fakeSnapFile));
    act(() => latestFiles.cancelSnapshotLoad());
    await act(async () => {
      snapTextDeferred.resolve("{}");
      await Promise.resolve();
    });
    expect(onRestore).not.toHaveBeenCalled();

    const cfDeferred = deferred<string>();
    const fetchMock = vi.fn((_url: string) => Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })));
    vi.stubGlobal("fetch", fetchMock);

    const dom = await mountDom(createElement(Workspace, { startWithSample: true, focusUpload: false, onHome: () => undefined }));
    const cfFile = new dom.win.File(['{"schemaVersion":1,"shortTermLossCarryforwardCents":90000}'], "carry.json", {
      type: "application/json",
    });
    const readCarryforward = vi.fn(() => cfDeferred.promise);
    Object.defineProperty(cfFile, "text", { value: readCarryforward });
    await act(async () => buttonByText(dom.container, "1. Documents").click());
    const fileInput = await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      const input = dom.container.querySelector<HTMLInputElement>('.dropzone input[type="file"][multiple]');
      if (!input) throw new Error("Missing dropzone file input");
      return input;
    });
    Object.defineProperty(fileInput, "files", { configurable: true, value: [cfFile] });
    await act(async () => {
      fileInput.dispatchEvent(new dom.win.Event("change", { bubbles: true }) as unknown as Event);
    });
    expect(readCarryforward).toHaveBeenCalledTimes(1);
    await act(async () => buttonByText(dom.container, "Clear return").click());
    await act(async () => buttonByText(dom.container.querySelector<HTMLElement>('[role="alertdialog"]')!, "Clear return").click());
    await act(async () => {
      cfDeferred.resolve('{"schemaVersion":1,"shortTermLossCarryforwardCents":90000}');
      await Promise.resolve();
    });
    expect(dom.container.textContent).not.toContain("Imported carryforward JSON");
  });
});

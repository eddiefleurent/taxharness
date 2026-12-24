import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import {
  form1099DivDedupKey,
  form1099IntDedupKey,
  form1099MiscDedupKey,
  form1099NecDedupKey,
  form1099RDedupKey,
  structuredLotKey,
  w2DedupKey,
} from "../../src/pipeline/dedupe.js";
import { RECORD_KEYS } from "../../src/pipeline/return-merge.js";
import type { PageAuditRecord, RecordSources } from "../../src/pipeline/types.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import {
  CapitalLotSchema,
  Form1099DivSchema,
  Form1099IntSchema,
  type Form1099Misc,
  Form1099MiscSchema,
  type Form1099Nec,
  Form1099NecSchema,
  type Form1099R,
  Form1099RSchema,
  type TaxReturnInputDraft,
  W2Schema,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type IngestBatch, mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import {
  createInitialReturnDocument,
  type ReturnDocumentState,
  reduceReturnDocument,
  returnDocumentView,
} from "../../src/ui/draft/return-state.js";
import { ReturnFileActions } from "../../src/ui/review/ReturnFileActions.js";
import { type IngestMode, UploadPanel } from "../../src/ui/upload/UploadPanel.js";
import { makeRandomReturn, runProperty, type SeededRng } from "../helpers/property-harness.js";
import {
  ALL_CARRYFORWARD_KEYS,
  makeAllCarryforwardFields,
  makeAllScheduleAFields,
  oracleApplyCarryforwards,
  oracleMergeScheduleA,
} from "../helpers/return-merge-fixtures.js";

type Kind = "w2s" | "form1099Ints" | "form1099Divs" | "form1099Rs" | "form1099Necs" | "form1099Miscs" | "capitalLots";
const KINDS: Kind[] = ["w2s", "form1099Ints", "form1099Divs", "form1099Rs", "form1099Necs", "form1099Miscs", "capitalLots"];

function make1099R(rng: SeededRng, idx: number): Form1099R {
  const gross = rng.cents(0, 40_000);
  return {
    id: `r-${idx}-${rng.digits(4)}`,
    payer: `Custodian ${rng.digits(3)}`,
    box1GrossDistributionCents: gross,
    box2aTaxableAmountCents: rng.int(0, gross),
    box2bTaxableAmountNotDetermined: false,
    box4FedWithheldCents: rng.int(0, Math.round(gross * 0.2)),
    box7DistributionCode: rng.pick(["7", "1", "G"]),
    iraSepSimple: rng.bool(),
    isRothConversion: false,
    earlyDistributionException: false,
  };
}

function make1099Nec(rng: SeededRng, idx: number): Form1099Nec {
  return {
    id: `nec-${idx}-${rng.digits(4)}`,
    payer: `Client ${rng.digits(3)}`,
    owner: rng.pick(["primary", "spouse"]),
    box1NonemployeeCompensationCents: rng.cents(0, 50_000),
    box4FedWithheldCents: 0,
  };
}

function make1099Misc(rng: SeededRng, idx: number): Form1099Misc {
  return {
    id: `misc-${idx}-${rng.digits(4)}`,
    payer: `Payer ${rng.digits(3)}`,
    box1RentsCents: rng.cents(0, 9_000),
    box2RoyaltiesCents: rng.cents(0, 2_000),
    box3OtherIncomeCents: rng.cents(0, 3_000),
    box4FedWithheldCents: 0,
    box5FishingBoatProceedsCents: 0,
    box6MedicalHealthCarePaymentsCents: 0,
    box8SubstitutePaymentsCents: 0,
    subjectToSeTax: false,
  };
}

function makeDocs(rng: SeededRng): TaxReturnInputDraft {
  const base = makeRandomReturn(rng);
  return {
    ...base,
    taxYear: 2025,
    form1099Rs: Array.from({ length: rng.int(0, 2) }, (_, i) => make1099R(rng, i)),
    form1099Necs: Array.from({ length: rng.int(0, 2) }, (_, i) => make1099Nec(rng, i)),
    form1099Miscs: Array.from({ length: rng.int(0, 2) }, (_, i) => make1099Misc(rng, i)),
    isoBargainElementCents: rng.bool(0.3) ? rng.cents(1, 40_000) : 0,
  };
}

function manualEdits(rng: SeededRng): Partial<TaxReturnInputDraft> {
  return {
    filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"]),
    state: rng.pick(["NC", "CA", "NY", "VA"]),
    partYearStates: [
      { state: "NC", residency: "part_year", apportionmentRatio: 0.5 },
      { state: "VA", residency: "part_year", apportionmentRatio: 0.5 },
    ],
    scheduleA: makeAllScheduleAFields(rng),
    ...makeAllCarryforwardFields(rng),
    hsa: {
      coverage: "self",
      directContributionsCents: rng.cents(0, 4_000),
      age55OrOlder: false,
      spouseAge55OrOlder: false,
      spouseDirectContributionsCents: 0,
    },
    obbbDeductions: {
      qualifiedTipsCents: rng.cents(0, 9_000),
      qualifiedOvertimeCents: rng.cents(0, 5_000),
      primaryAge65OrOlder: rng.bool(),
      spouseAge65OrOlder: false,
      qualifiedAutoLoanInterestCents: rng.cents(0, 3_000),
      nonItemizerCharitableCashCents: 0,
    },
    dependentCareExpensesCents: rng.cents(0, 6_000),
    dependentCareQualifyingPersons: rng.int(0, 3),
    employerDependentCareBenefitsCents: rng.cents(0, 2_000),
    fedEstimatedPaymentsCents: rng.cents(0, 10_000),
    ncEstimatedPaymentsCents: rng.cents(0, 4_000),
    federalDependentCredits: { dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }] },
    ncQualifyingChildCount: rng.int(0, 3),
  };
}

const PRESERVED_FIELDS = [
  "filingStatus",
  "state",
  "partYearStates",
  "hsa",
  "obbbDeductions",
  "dependentCareExpensesCents",
  "dependentCareQualifyingPersons",
  "employerDependentCareBenefitsCents",
  "fedEstimatedPaymentsCents",
  "ncEstimatedPaymentsCents",
  "federalDependentCredits",
  "ncQualifyingChildCount",
  "roundingMode",
  "taxYear",
] as const;

const mergedScheduleA = oracleMergeScheduleA;

const file = (name: string, size: number) => new File(["x".repeat(size)], name, { lastModified: 1_700_000_000_000 + size });

function sourcesFor(input: TaxReturnInputDraft, uploads: number): RecordSources {
  const entries = KINDS.map((kind) => [
    kind,
    Object.fromEntries((input[kind] ?? []).map((_, i) => [i, { uploadIndex: i % Math.max(1, uploads), physicalPage: i + 1 }])),
  ]);
  return { w2s: {}, capitalLots: {}, form1099Ints: {}, form1099Divs: {}, ...Object.fromEntries(entries) };
}

function auditFor(files: readonly File[]): PageAuditRecord[] {
  return files.map((f, i) => ({
    source: { uploadIndex: i, physicalPage: 1 },
    filename: f.name,
    pageIndex: 0,
    recordsExtracted: 1,
    totalCostUsd: 0,
    modelUsed: null,
    escalated: false,
    skippedAsNoise: false,
    triage: { formType: "", formTypeConfidence: 0, route: "", model: "", costUsd: null },
  }));
}

const relabel = <T extends { id: string }>(records: readonly T[], tag: string): T[] => records.map((r) => ({ ...r, id: `${tag}-${r.id}` }));

function overlapBatch(rng: SeededRng, existing: TaxReturnInputDraft, fresh: TaxReturnInputDraft): TaxReturnInputDraft {
  const pickSome = (records: readonly unknown[] | undefined) => rng.shuffle(records ?? []).filter(() => rng.bool(0.6));
  const out: TaxReturnInputDraft = {
    ...fresh,
    ...manualEdits(rng),
    unreadPages: [{ document: 0, page: rng.int(1, 4), reason: "timeout" }],
  };
  for (const kind of KINDS) {
    (out as Record<string, unknown>)[kind] = [
      ...relabel(pickSome(existing[kind] as readonly unknown[] | undefined) as { id: string }[], "again"),
      ...((fresh[kind] ?? []) as unknown[]),
    ];
  }
  return out;
}

function loadedDoc(rng: SeededRng): { doc: ReturnDocumentState; existing: TaxReturnInputDraft; files: File[] } {
  const existing = { ...makeDocs(rng), ...manualEdits(rng) };
  const files = [file("w2.pdf", 10), file("1099.pdf", 20)];
  const doc = createInitialReturnDocument({
    taxInput: existing,
    result: null,
    audit: auditFor(files),
    importSources: { files, records: sourcesFor(existing, files.length) },
    confirmations: { "finding-a": "ctx" },
    importWarnings: [{ filename: "w2.pdf", message: "existing warning" }],
  });
  return { doc, existing, files };
}

function makeBatch(rng: SeededRng, existing: TaxReturnInputDraft, files: readonly File[]): IngestBatch {
  const fresh = makeDocs(rng);
  const taxInput = overlapBatch(rng, existing, fresh);
  const batchFiles = rng.bool(0.5) ? [files[0]!, file("new.pdf", 30)] : [file("new.pdf", 30)];
  return {
    taxInput,
    audit: auditFor(batchFiles),
    files: batchFiles,
    records: sourcesFor(taxInput, batchFiles.length),
    importWarnings: [{ filename: "new.pdf", message: "batch warning", sources: [{ uploadIndex: 0 }] }],
    totalCostUsd: 0,
  };
}

const loaded = (doc: ReturnDocumentState) => {
  if (doc.kind !== "loaded") throw new Error("expected a loaded return");
  return doc;
};

describe("append-ingest merge reducer", () => {
  it("Property AI-1: merge is idempotent — re-adding the same batch changes nothing", () => {
    runProperty({
      name: "merge idempotence",
      runs: 60,
      baseSeed: 0xa11e_0001,
      generate: (rng) => {
        const { doc, existing, files } = loadedDoc(rng);
        return { doc, batch: makeBatch(rng, existing, files) };
      },
      check: ({ doc, batch }) => {
        const once = reduceReturnDocument(doc, { type: "merge", batch });
        const twice = reduceReturnDocument(once, { type: "merge", batch });
        expect(twice).toBe(once);
        const self = loaded(doc);
        const selfBatch: IngestBatch = {
          taxInput: self.taxInput,
          audit: self.audit,
          files: self.importSources?.files ?? [],
          records: self.importSources?.records,
          importWarnings: self.importWarnings,
        };
        expect(reduceReturnDocument(doc, { type: "merge", batch: selfBatch })).toBe(doc);
      },
    });
  });

  it("Property AI-2: cross-batch dedupe keeps a multiset union of records with unique ids and no lost cents", () => {
    runProperty({
      name: "cross-batch dedupe",
      runs: 60,
      baseSeed: 0xa11e_0002,
      generate: (rng) => {
        const { doc, existing, files } = loadedDoc(rng);
        return { doc, existing, files, batch: makeBatch(rng, existing, files) };
      },
      check: ({ doc, existing, files, batch }) => {
        const merged = loaded(reduceReturnDocument(doc, { type: "merge", batch }));
        const existingFileKeys = new Set(files.map((f) => `${f.name}:${f.size}:${f.lastModified}`));
        const keptIncomingLots = (batch.taxInput.capitalLots ?? []).filter((lot, index) => {
          if (!lot.id.startsWith("again-")) return true;
          const uploadIndex = batch.records?.capitalLots?.[index]?.uploadIndex;
          const file = uploadIndex !== undefined ? batch.files?.[uploadIndex] : undefined;
          const replayedFile = file !== undefined && existingFileKeys.has(`${file.name}:${file.size}:${file.lastModified}`);
          return !replayedFile && !lot.accountId;
        });
        for (const kind of KINDS) {
          const before = (existing[kind] ?? []) as { id: string }[];
          const after = (merged.taxInput[kind] ?? []) as { id: string }[];
          const added =
            kind === "capitalLots"
              ? keptIncomingLots
              : ((batch.taxInput[kind] ?? []) as { id: string }[]).filter((record) => !record.id.startsWith("again-"));
          expect(after.length).toBe(before.length + added.length);
          expect(after.slice(0, before.length)).toEqual(before);
          expect(new Set(after.map((record) => record.id)).size).toBe(after.length);
        }
        const wages = (input: TaxReturnInputDraft) => sumSafeCents((input.w2s ?? []).map((w) => w.box1WagesCents));
        const freshW2 = (batch.taxInput.w2s ?? []).filter((w) => !w.id.startsWith("again-"));
        expect(wages(merged.taxInput)).toBe(sumSafeCents([wages(existing), ...freshW2.map((w) => w.box1WagesCents)]));
        expect(merged.taxInput.isoBargainElementCents ?? 0).toBe(
          Math.max(existing.isoBargainElementCents ?? 0, batch.taxInput.isoBargainElementCents ?? 0),
        );
        const expected: TaxReturnInputDraft = {
          ...existing,
          isoBargainElementCents: Math.max(existing.isoBargainElementCents ?? 0, batch.taxInput.isoBargainElementCents ?? 0),
          scheduleA: mergedScheduleA(existing, batch.taxInput),
        };
        for (const kind of KINDS) {
          const fresh =
            kind === "capitalLots"
              ? keptIncomingLots
              : ((batch.taxInput[kind] ?? []) as { id: string }[]).filter((record) => !record.id.startsWith("again-"));
          (expected as Record<string, unknown>)[kind] = [...((existing[kind] ?? []) as unknown[]), ...fresh];
        }
        oracleApplyCarryforwards(expected, existing, batch.taxInput);
        for (const field of ALL_CARRYFORWARD_KEYS) {
          expect(merged.taxInput[field]).toEqual(expected[field]);
        }
        const oracle = calculateReturn(expected).federal;
        const actual = calculateReturn(merged.taxInput).federal;
        expect([actual.agiCents, actual.totalTaxCents, actual.refundOrOwedCents]).toEqual([
          oracle.agiCents,
          oracle.totalTaxCents,
          oracle.refundOrOwedCents,
        ]);
      },
    });
  });

  it("Property AI-3: manual taxpayer edits survive a merge while provenance is remapped onto the combined upload list", () => {
    runProperty({
      name: "manual edit preservation and provenance",
      runs: 60,
      baseSeed: 0xa11e_0003,
      generate: (rng) => {
        const { doc, existing, files } = loadedDoc(rng);
        return { doc, existing, files, batch: makeBatch(rng, existing, files) };
      },
      check: ({ doc, existing, files, batch }) => {
        const before = loaded(doc);
        const merged = loaded(reduceReturnDocument(doc, { type: "merge", batch }));
        for (const field of PRESERVED_FIELDS) expect(merged.taxInput[field]).toEqual(existing[field]);
        expect(merged.taxInput.scheduleA).toEqual(mergedScheduleA(existing, batch.taxInput));
        expect(merged.reviewVersion).toBe(before.reviewVersion + 1);
        expect(merged.confirmations).toEqual({});
        expect(merged.result).toBeNull();

        const mergedFiles = merged.importSources?.files ?? [];
        const reused = batch.files!.filter((f) => files.includes(f)).length;
        expect(mergedFiles.length).toBe(files.length + batch.files!.length - reused);
        expect(mergedFiles.slice(0, files.length)).toEqual(files);
        const newFileIndex = mergedFiles.findIndex((f) => f.name === "new.pdf");
        const batchNewIndex = batch.files!.findIndex((f) => f.name === "new.pdf");
        for (const kind of KINDS) {
          const sources = merged.importSources?.records?.[kind] ?? {};
          for (let i = 0; i < (existing[kind]?.length ?? 0); i++) expect(sources[i]).toEqual(before.importSources?.records?.[kind]?.[i]);
          for (const source of Object.values(sources)) expect(source!.uploadIndex).toBeLessThan(mergedFiles.length);
        }
        expect(merged.taxInput.unreadPages?.map((page) => page.document)).toContain(batchNewIndex === 0 ? newFileIndex : 0);
        expect(merged.audit.length).toBe(before.audit.length + 1);
        expect(merged.importWarnings.slice(0, before.importWarnings.length)).toEqual(before.importWarnings);
        expect(merged.importWarnings.find((w) => w.message === "batch warning")?.sources).toEqual([
          { uploadIndex: batchNewIndex === 0 ? newFileIndex : 0 },
        ]);
      },
    });
  });

  it("Property AI-4: merge order is deterministic and merging into an empty return equals a replace", () => {
    runProperty({
      name: "merge determinism",
      runs: 40,
      baseSeed: 0xa11e_0004,
      generate: (rng) => {
        const { doc, existing, files } = loadedDoc(rng);
        return { doc, batch: makeBatch(rng, existing, files) };
      },
      check: ({ doc, batch }) => {
        const view = loaded(doc);
        expect(mergeIngestBatch(view, batch)).toEqual(mergeIngestBatch(view, batch));
        const empty = reduceReturnDocument(doc, { type: "clear" });
        const fromEmpty = reduceReturnDocument(empty, { type: "merge", batch });
        const replaced = reduceReturnDocument(empty, {
          type: "replace",
          taxInput: batch.taxInput,
          result: null,
          audit: batch.audit,
          importSources: { files: batch.files!, records: batch.records! },
          importWarnings: batch.importWarnings,
          totalCostUsd: 0,
        });
        expect(fromEmpty).toEqual(replaced);
      },
    });
  });

  it("Property AI-5: browser record keys match the server pipeline's dedupe keys exactly", () => {
    runProperty({
      name: "record key parity",
      runs: 60,
      baseSeed: 0xa11e_0005,
      generate: makeDocs,
      check: (input) => {
        const pipeline: Record<Kind, (record: unknown) => string> = {
          w2s: (r) => {
            const parsed = W2Schema.parse(r);
            return w2DedupKey(parsed.ownerUncertain ? { ...parsed, owner: "primary" } : parsed);
          },
          form1099Ints: (r) => form1099IntDedupKey(Form1099IntSchema.parse(r)),
          form1099Divs: (r) => form1099DivDedupKey(Form1099DivSchema.parse(r)),
          form1099Rs: (r) => form1099RDedupKey(Form1099RSchema.parse(r)),
          form1099Necs: (r) => form1099NecDedupKey(Form1099NecSchema.parse(r)),
          form1099Miscs: (r) => form1099MiscDedupKey(Form1099MiscSchema.parse(r)),
          capitalLots: (r) => structuredLotKey(CapitalLotSchema.parse(r)),
        };
        for (const kind of KINDS) {
          for (const record of (input[kind] ?? []) as unknown[]) expect(RECORD_KEYS[kind](record)).toBe(pipeline[kind](record));
        }
      },
    });
  });

  it("treats owner-uncertain reassignment and default-less drafts as the same document while keeping distinct spouse W-2s", () => {
    const w2 = {
      id: "w2-a",
      owner: "primary" as const,
      ownerUncertain: true,
      employer: "Acme",
      box1WagesCents: 100_00,
      box2FedWithheldCents: 10_00,
    };
    const base = createInitialReturnDocument({ taxInput: { taxYear: 2025, w2s: [{ ...w2, owner: "spouse" }] }, result: null });
    const batch: IngestBatch = {
      taxInput: {
        taxYear: 2025,
        w2s: [
          {
            ...w2,
            id: "w2-1",
            box3SsWagesCents: 0,
            socialSecurityTaxWithheldCents: 0,
            box6MedicareWithheldCents: 0,
            state: "",
            box16StateWagesCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
      },
    };
    expect(reduceReturnDocument(base, { type: "merge", batch })).toBe(base);
    const costly = reduceReturnDocument(base, { type: "merge", batch: { ...batch, totalCostUsd: 0.25 } });
    expect(loaded(costly).totalCostUsd).toBe(0.25);
    expect(loaded(costly).taxInput).toBe(loaded(base).taxInput);
    const confirmedPrimary = createInitialReturnDocument({
      taxInput: { taxYear: 2025, w2s: [{ ...w2, owner: "primary", ownerUncertain: false }] },
      result: null,
    });
    const confirmedSpouseBatch: IngestBatch = {
      taxInput: { taxYear: 2025, w2s: [{ ...w2, id: "w2-2", owner: "spouse", ownerUncertain: false }] },
    };
    expect(loaded(reduceReturnDocument(confirmedPrimary, { type: "merge", batch: confirmedSpouseBatch })).taxInput.w2s).toHaveLength(2);
  });

  it("Property AI-6: sample returns preserve isSample across edits and undo/redo, and merge replaces sample state cleanly", () => {
    runProperty({
      name: "sample state isolation and replace-on-merge",
      runs: 40,
      baseSeed: 0xa11e_0006,
      generate: (rng) => {
        const sampleInput = { ...makeDocs(rng), ...manualEdits(rng) };
        const editedInput = { ...sampleInput, fedEstimatedPaymentsCents: (sampleInput.fedEstimatedPaymentsCents ?? 0) + 123_00 };
        const realInput = makeDocs(rng);
        const batchFiles = [file("real-w2.pdf", 42)];
        const batch: IngestBatch = {
          taxInput: realInput,
          audit: auditFor(batchFiles),
          files: batchFiles,
          records: sourcesFor(realInput, batchFiles.length),
          importWarnings: [{ filename: "real-w2.pdf", message: "real warning" }],
          totalCostUsd: 0.05,
        };
        return { sampleInput, editedInput, batch };
      },
      check: ({ sampleInput, editedInput, batch }) => {
        const initial = createInitialReturnDocument({ taxInput: sampleInput, result: null, isSample: true });
        expect(returnDocumentView(initial).isSample).toBe(true);

        const edited = reduceReturnDocument(initial, { type: "apply_calculation", taxInput: editedInput, result: null });
        expect(returnDocumentView(edited).isSample).toBe(true);
        expect(returnDocumentView(edited).canUndo).toBe(true);

        const confirmed = reduceReturnDocument(edited, { type: "confirm_finding", key: "k", context: "c" });
        expect(returnDocumentView(confirmed).isSample).toBe(true);

        const undone = reduceReturnDocument(confirmed, { type: "undo" });
        expect(returnDocumentView(undone).isSample).toBe(true);
        expect(returnDocumentView(undone).canRedo).toBe(true);

        const redone = reduceReturnDocument(undone, { type: "redo" });
        expect(returnDocumentView(redone).isSample).toBe(true);

        const afterMerge = loaded(reduceReturnDocument(redone, { type: "merge", batch }));
        expect(afterMerge.isSample).toBe(false);
        expect(returnDocumentView(afterMerge).isSample).toBe(false);
        expect(afterMerge.taxInput).toEqual(batch.taxInput);
        expect(afterMerge.audit).toEqual(batch.audit);
        expect(afterMerge.importSources?.files).toEqual(batch.files);
        expect(afterMerge.totalCostUsd).toBe(0.05);
      },
    });
  });
  it("preserves 1099-G, 1099-K, W-2G, and 1098-E records and sources when appending", () => {
    const kinds = ["form1099Gs", "form1099Ks", "formW2Gs", "form1098Es"] as const;
    const ids: Record<(typeof kinds)[number], string> = { form1099Gs: "g1", form1099Ks: "k1", formW2Gs: "wg1", form1098Es: "e1" };
    const merged = mergeIngestBatch(
      { taxInput: { taxYear: 2025 }, audit: [], importWarnings: [], totalCostUsd: 0, importSources: { files: [file("base.pdf", 10)] } },
      {
        taxInput: {
          taxYear: 2025,
          form1099Gs: [{ id: "g1", box1UnemploymentCents: 100_00 }],
          form1099Ks: [{ id: "k1", box1aGrossAmountCents: 200_00 }],
          formW2Gs: [{ id: "wg1", box1GrossWinningsCents: 300_00, box5Transaction: "lottery" }],
          form1098Es: [{ id: "e1", box1StudentLoanInterestCents: 400_00 }],
        } as TaxReturnInputDraft,
        files: [file("bucket-b.pdf", 30)],
        records: Object.fromEntries(
          kinds.map((kind) => [kind, { 0: { uploadIndex: 0, physicalPage: 1 } }]),
        ) as unknown as IngestBatch["records"],
      },
    );
    for (const kind of kinds) {
      expect(merged.taxInput[kind]?.map((r) => r.id)).toEqual([ids[kind]]);
      expect(merged.importSources?.records?.[kind]?.[0]).toEqual({ uploadIndex: 1, physicalPage: 1 });
    }
    expect(merged.stats.recordsAdded).toBe(4);
  });
});

describe("append/fresh mode and save-transfer controls", () => {
  const noop = () => undefined;
  const panel = (hasReturn: boolean, ingestMode: IngestMode, isSample = false) =>
    renderToStaticMarkup(
      createElement(UploadPanel, {
        files: [],
        loading: false,
        names: { primary: "", spouse: "" },
        focusUpload: false,
        compact: hasReturn,
        privacyConsent: true,
        hasReturn,
        isSample,
        ingestMode,
        onIngestModeChange: noop,
        onPrivacyConsentChange: noop,
        onNamesChange: noop,
        onAddFiles: noop,
        onRemoveFile: noop,
        onProcess: noop,
      }),
    );

  it("shows the mode toggle only when a real return is loaded, and shows auto-replace note in sample mode", () => {
    expect(panel(false, "append")).not.toContain('data-testid="ingest-mode"');
    expect(panel(false, "append")).not.toContain('data-testid="sample-replace-note"');
    for (const mode of ["append", "fresh"] as const) {
      const markup = panel(true, mode, false);
      expect(markup).toContain("Add to current return");
      expect(markup).toContain("Start fresh");
      expect(markup).toMatch(new RegExp(`id="ingest-mode-${mode}"[^>]*checked`));
      expect(markup).not.toContain('data-testid="sample-replace-note"');
    }
    const sampleMarkup = panel(true, "append", true);
    expect(sampleMarkup).not.toContain('data-testid="ingest-mode"');
    expect(sampleMarkup).not.toContain("Add to current return");
    expect(sampleMarkup).toContain('data-testid="sample-replace-note"');
    expect(sampleMarkup).toContain("Uploading your files will replace the sample return automatically.");
  });

  it("offers snapshot save and carryforward export only when they have something to export", () => {
    const render = (hasReturn: boolean, canExportCarryforward: boolean) =>
      renderToStaticMarkup(
        createElement(ReturnFileActions, {
          hasReturn,
          canExportCarryforward,
          nextTaxYear: canExportCarryforward ? 2026 : null,
          status: null,
          onSaveSnapshot: noop,
          onLoadSnapshot: noop,
          onDownloadCarryforward: noop,
        }),
      );
    const empty = render(false, false);
    expect(empty).toContain("Load Snapshot");
    expect(empty).not.toContain("snapshot-save");
    expect(empty).not.toContain("carryforward-download");
    const full = render(true, true);
    expect(full).toContain("Save Return Snapshot (.taxharness.json)");
    expect(full).toContain("Download 2026 Carryforward (.json)");
  });
});

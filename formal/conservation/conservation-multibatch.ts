import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/intake-telemetry.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { importStructuredDocument } from "../../src/pipeline/structured-import.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { initWorkspace } from "../../src/workspace/revisions.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";
import {
  assertSupplementalConservation,
  ingestObservations,
  prototypes,
  recordCache,
  sectionsFromTaxInput,
} from "./conservation-harness.js";
import { actualCounts, canonicalTaxSignature, expectedCounts, nonAdvisoryWarnings, slots, supplementalTaxInput, taxOf } from "./conservation-oracle.js";
import { ALL_CONSERVATION_KINDS, CONSERVATION_REGISTRY } from "./conservation-registry.js";
import { txfDocument } from "./conservation-scenarios.js";
import {
  ConservationFailure,
  PARTY_A,
  PARTY_B,
  SOURCE_A,
  SOURCE_B,
  TAX_YEAR,
  fmt,
  same,
  type Kind,
  type Observation,
} from "./conservation-types.js";

function makeObs(
  id: string,
  kind: Kind,
  sourceId: string,
  party: string,
  amountCents: number,
  lifecycle?: "normal" | "corrected",
): Observation {
  return {
    obsId: id,
    sourceId,
    kind,
    channel: "pdf",
    party,
    amountCents,
    ...(lifecycle && lifecycle !== "normal" ? { lifecycle } : {}),
  };
}

function assertMergedConserved(
  label: string,
  kind: Kind,
  mergedTaxInput: unknown,
  expectedObs: Observation[],
  recordFor: (o: Observation) => ReturnType<ReturnType<typeof recordCache>>,
  protos: Map<string, ReturnType<ReturnType<typeof recordCache>>>,
): void {
  const parsed = TaxReturnInputSchema.parse(mergedTaxInput);
  const pipeline = calculateReturn(parsed);
  const blocking = nonAdvisoryWarnings(pipeline.warnings);
  if (pipeline.invariants.length > 0 || blocking.length > 0) {
    throw new ConservationFailure(
      1,
      `${label} tax calculation is not clean: ${JSON.stringify({ invariants: pipeline.invariants, warnings: blocking })}`,
    );
  }
  const expected = expectedCounts(kind, expectedObs, recordFor);
  const expectedRecords = slots(expected, protos);
  if (kind !== "form_3922") {
    const sections = sectionsFromTaxInput(parsed);
    const actual = actualCounts(kind, sections[kind]);
    if (!same(actual, expected)) {
      throw new ConservationFailure(1, `${label} record mismatch\nexpected: ${fmt(expected)}\nactual: ${fmt(actual)}`);
    }
  }
  assertSupplementalConservation(label, parsed, supplementalTaxInput(kind, expectedRecords));
  const oracle = taxOf(kind, expectedRecords);
  const actualSig = canonicalTaxSignature(pipeline);
  if (actualSig !== oracle.signature) {
    throw new ConservationFailure(
      1,
      `${label} tax signature mismatch: actual agi=${pipeline.federal.agiCents} tax=${pipeline.federal.totalTaxCents}, oracle agi=${oracle.agiCents} tax=${oracle.totalTaxCents}`,
    );
  }
}

async function verifyPipelineAndUiMultiBatch(): Promise<number> {
  let scenarios = 0;
  const recordFor = recordCache();
  for (const kind of ALL_CONSERVATION_KINDS) {
    const spec = CONSERVATION_REGISTRY[kind];
    const obsA = makeObs(`mb-${kind}-a`, kind, SOURCE_A, PARTY_A, spec.defaultAmountCents);
    const obsB = makeObs(`mb-${kind}-b`, kind, SOURCE_B, PARTY_B, spec.altAmountCents);
    const obsACorrected = makeObs(`mb-${kind}-ac`, kind, SOURCE_A, PARTY_A, spec.altAmountCents, "corrected");
    const protos = prototypes(kind, [obsA, obsB, obsACorrected], recordFor);

    const [batchA, batchB, batchACorrected] = await Promise.all([
      ingestObservations([obsA]),
      ingestObservations([obsB]),
      ingestObservations([obsACorrected]),
    ]);

    const fileA = new File([`batch-${kind}-a`], `${kind}-a.pdf`, { lastModified: 1_700_000_000_001 });
    const fileB = new File([`batch-${kind}-b`], `${kind}-b.pdf`, { lastModified: 1_700_000_000_002 });
    const fileACorrected = new File([`batch-${kind}-ac`], `${kind}-a-corrected.pdf`, { lastModified: 1_700_000_000_003 });

    const draftBase = {
      taxInput: batchA.taxInput,
      audit: batchA.audit,
      fileKeys: [`${kind}-a.pdf:1`],
      recordSources: batchA.recordSources,
      importWarnings: batchA.importWarnings,
      totalCostUsd: batchA.totalCostUsd,
    };

    const draftDistinct = mergeDraftBatch(draftBase, {
      taxInput: batchB.taxInput,
      audit: batchB.audit,
      fileKeys: [`${kind}-b.pdf:2`],
      records: batchB.recordSources,
      importWarnings: batchB.importWarnings,
      totalCostUsd: batchB.totalCostUsd,
    });
    assertMergedConserved(`mergeDraftBatch:distinct:${kind}`, kind, draftDistinct.taxInput, [obsA, obsB], recordFor, protos);
    scenarios += 1;

    const draftReingest = mergeDraftBatch(draftBase, {
      taxInput: batchA.taxInput,
      audit: batchA.audit,
      fileKeys: [`${kind}-a.pdf:1`],
      records: batchA.recordSources,
      importWarnings: batchA.importWarnings,
      totalCostUsd: batchA.totalCostUsd,
    });
    if (
      draftReingest.stats.recordsAdded !== 0 ||
      JSON.stringify(draftReingest.taxInput) !== JSON.stringify(draftBase.taxInput)
    ) {
      throw new ConservationFailure(1, `mergeDraftBatch:reingest:${kind} was not idempotent`);
    }
    assertMergedConserved(`mergeDraftBatch:reingest:${kind}`, kind, draftReingest.taxInput, [obsA], recordFor, protos);
    scenarios += 1;

    const draftCorrected = mergeDraftBatch(draftBase, {
      taxInput: batchACorrected.taxInput,
      audit: batchACorrected.audit,
      fileKeys: [`${kind}-a-corrected.pdf:3`],
      records: batchACorrected.recordSources,
      importWarnings: batchACorrected.importWarnings,
      totalCostUsd: batchACorrected.totalCostUsd,
    });
    if (spec.crossBatchSupersession === "supersedes") {
      assertMergedConserved(`mergeDraftBatch:corrected:${kind}`, kind, draftCorrected.taxInput, [obsACorrected], recordFor, protos);
    } else if (spec.crossBatchSupersession === "conflict_keeps_existing") {
      assertMergedConserved(`mergeDraftBatch:corrected:${kind}`, kind, draftCorrected.taxInput, [obsA], recordFor, protos);
      if (!draftCorrected.importWarnings.some((w) => w.message.includes("conflicting Form 1098-T"))) {
        throw new ConservationFailure(1, `mergeDraftBatch:corrected:${kind} missing expected conflict warning`);
      }
    } else if (spec.crossBatchSupersession === "overlap_adds") {
      const parsedOverlap = TaxReturnInputSchema.parse(draftCorrected.taxInput);
      const month1 = parsedOverlap.form8962?.months?.[0];
      if (!month1 || month1.enrollmentPremiumsCents !== obsA.amountCents + obsACorrected.amountCents) {
        throw new ConservationFailure(1, `mergeDraftBatch:corrected:${kind} did not sum overlapping Form 1095-A month`);
      }
    } else if (spec.crossBatchSupersession === "distinct_append") {
      const appendedObs = { ...obsACorrected, sourceId: `${SOURCE_A}-append`, lifecycle: undefined };
      assertMergedConserved(`mergeDraftBatch:corrected:${kind}`, kind, draftCorrected.taxInput, [obsA, appendedObs], recordFor, protos);
    } else {
      assertMergedConserved(`mergeDraftBatch:corrected:${kind}`, kind, draftCorrected.taxInput, [obsA], recordFor, protos);
    }
    scenarios += 1;

    const uiEmpty = { taxInput: { taxYear: TAX_YEAR, state: "NC" as const }, audit: [], importWarnings: [], totalCostUsd: 0 };
    const uiBatchA = {
      taxInput: batchA.taxInput,
      audit: batchA.audit,
      files: [fileA],
      records: batchA.recordSources,
      importWarnings: batchA.importWarnings,
      totalCostUsd: batchA.totalCostUsd,
    };
    const uiOnce = mergeIngestBatch(uiEmpty, uiBatchA);
    const uiReingest = mergeIngestBatch(uiOnce, uiBatchA);
    if (
      uiReingest.stats.recordsAdded !== 0 ||
      JSON.stringify(uiReingest.taxInput) !== JSON.stringify(uiOnce.taxInput)
    ) {
      throw new ConservationFailure(1, `mergeIngestBatch:reingest:${kind} was not idempotent`);
    }
    assertMergedConserved(`mergeIngestBatch:reingest:${kind}`, kind, uiReingest.taxInput, [obsA], recordFor, protos);
    scenarios += 1;

    const uiDistinct = mergeIngestBatch(uiOnce, {
      taxInput: batchB.taxInput,
      audit: batchB.audit,
      files: [fileB],
      records: batchB.recordSources,
      importWarnings: batchB.importWarnings,
      totalCostUsd: batchB.totalCostUsd,
    });
    assertMergedConserved(`mergeIngestBatch:distinct:${kind}`, kind, uiDistinct.taxInput, [obsA, obsB], recordFor, protos);
    scenarios += 1;

    const uiCorrected = mergeIngestBatch(uiOnce, {
      taxInput: batchACorrected.taxInput,
      audit: batchACorrected.audit,
      files: [fileACorrected],
      records: batchACorrected.recordSources,
      importWarnings: batchACorrected.importWarnings,
      totalCostUsd: batchACorrected.totalCostUsd,
    });
    if (spec.crossBatchSupersession === "supersedes") {
      assertMergedConserved(`mergeIngestBatch:corrected:${kind}`, kind, uiCorrected.taxInput, [obsACorrected], recordFor, protos);
    } else if (spec.crossBatchSupersession === "conflict_keeps_existing") {
      assertMergedConserved(`mergeIngestBatch:corrected:${kind}`, kind, uiCorrected.taxInput, [obsA], recordFor, protos);
    }
    scenarios += 1;
  }
  return scenarios;
}

async function structuredSinkFor(obs: Observation, filename: string, carryforwardTaxInput?: Record<string, unknown>) {
  const sink = createStructuredIngestSink({
    taxYear: TAX_YEAR,
    importWarnings: [],
    sources: new WeakMap(),
    pdfSources: new WeakMap(),
    lifecycles: new WeakMap(),
    accountIds: new WeakMap(),
  });
  await importStructuredDocument({ filename, mimeType: "application/x-txf", content: txfDocument(obs) }, 0, sink);
  if (carryforwardTaxInput) Object.assign(sink.carryforwardTaxInput, carryforwardTaxInput);
  return sink;
}

async function verifyMcpStructuredIngest(): Promise<number> {
  let scenarios = 0;
  const recordFor = recordCache();
  const meta = { taxYear: TAX_YEAR, filingStatus: "mfj", state: "NC" };

  for (const kind of ["1099_int", "1099_div", "1099_b"] as const) {
    const spec = CONSERVATION_REGISTRY[kind];
    const obsA: Observation = {
      obsId: `mcp-${kind}-a`,
      sourceId: SOURCE_A,
      kind,
      channel: "structured",
      party: PARTY_A,
      amountCents: spec.defaultAmountCents,
    };
    const obsB: Observation = {
      obsId: `mcp-${kind}-b`,
      sourceId: SOURCE_B,
      kind,
      channel: "structured",
      party: PARTY_B,
      amountCents: spec.altAmountCents,
    };
    const obsACorrected: Observation = {
      obsId: `mcp-${kind}-ac`,
      sourceId: SOURCE_A,
      kind,
      channel: "structured",
      party: PARTY_A,
      amountCents: spec.altAmountCents,
      lifecycle: "corrected",
    };
    const protos = prototypes(kind, [obsA, obsB, obsACorrected], recordFor);

    const first = mergeStructuredIngest(
      { taxYear: TAX_YEAR, filingStatus: "mfj", roundingMode: "cents", state: "NC" },
      await structuredSinkFor(obsA, `${kind}-a.txf`),
      [],
      meta,
    );
    assertMergedConserved(`mcp:mergeStructuredIngest:initial:${kind}`, kind, first.merged, [obsA], recordFor, protos);

    const distinct = mergeStructuredIngest(
      first.merged,
      await structuredSinkFor(obsB, `${kind}-b.txf`),
      [],
      meta,
    );
    assertMergedConserved(`mcp:mergeStructuredIngest:distinct:${kind}`, kind, distinct.merged, [obsA, obsB], recordFor, protos);

    const withPartialForm2210 = mergeStructuredIngest(
      { ...first.merged, form2210: { priorYearTaxCents: 120_000 } },
      await structuredSinkFor(obsB, `${kind}-b.txf`, {
        form2210: { priorYearTaxCents: 999_999, priorYearAgiCents: 18_500_000, priorYearFilingStatus: "mfj" },
      }),
      [],
      meta,
    );
    const f2210 = asRecord(withPartialForm2210.merged.form2210);
    if (f2210?.priorYearTaxCents !== 120_000 || f2210?.priorYearAgiCents !== 18_500_000 || f2210?.priorYearFilingStatus !== "mfj") {
      throw new ConservationFailure(1, `mcp:mergeStructuredIngest:${kind} failed partial form2210 merge: ${JSON.stringify(f2210)}`);
    }
    scenarios += 1;

    const reingest = mergeStructuredIngest(first.merged, await structuredSinkFor(obsA, `${kind}-a.txf`), [], meta);
    if (reingest.duplicatesDropped < 1) {
      throw new ConservationFailure(1, `mcp:mergeStructuredIngest:reingest:${kind} did not drop duplicate`);
    }
    assertMergedConserved(`mcp:mergeStructuredIngest:reingest:${kind}`, kind, reingest.merged, [obsA], recordFor, protos);
    scenarios += 1;

    const correctedSink = await structuredSinkFor(obsACorrected, `${kind}-ac.txf`);
    const list =
      kind === "1099_int"
        ? correctedSink.structured1099Ints
        : kind === "1099_div"
          ? correctedSink.structured1099Divs
          : correctedSink.capitalLots;
    for (const item of list) Object.assign(item, { corrected: true });
    const superseded = mergeStructuredIngest(first.merged, correctedSink, [], meta);
    assertMergedConserved(`mcp:mergeStructuredIngest:corrected:${kind}`, kind, superseded.merged, [obsACorrected], recordFor, protos);
    scenarios += 1;
  }
  return scenarios;
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) out[key] = entry;
  return out;
}

async function verifyMcpEditWorkspace(): Promise<number> {
  const root = mkdtempSync(path.join(tmpdir(), "taxharness-conservation-ws-"));
  let scenarios = 0;
  try {
    const resolved = resolveWorkspaceRef("conservation-ws", root);
    if (!resolved.ok) throw new ConservationFailure(1, `resolveWorkspaceRef failed: ${resolved.error}`);
    const ref = resolved.value;
    const [w2Batch, k1Batch, form1098Batch] = await Promise.all([
      ingestObservations([makeObs("ws-w2", "w2", SOURCE_A, PARTY_A, CONSERVATION_REGISTRY.w2.defaultAmountCents)]),
      ingestObservations([makeObs("ws-k1", "schedule_k1", SOURCE_A, PARTY_A, CONSERVATION_REGISTRY.schedule_k1.defaultAmountCents)]),
      ingestObservations([makeObs("ws-1098", "form_1098", SOURCE_A, PARTY_A, CONSERVATION_REGISTRY.form_1098.defaultAmountCents)]),
    ]);

    const rev1 = initWorkspace(ref, w2Batch.taxInput, "2026-01-01T00:00:00.000Z");
    if (rev1.revision !== 1) throw new ConservationFailure(1, "editWorkspace setup did not create revision 1");

    const parseToolPayload = (res: ReturnType<typeof editWorkspace>): Record<string, unknown> => {
      if (res.isError) throw new ConservationFailure(1, `editWorkspace failed: ${JSON.stringify(res.content)}`);
      const text = res.content[0]?.type === "text" ? res.content[0].text : "";
      const parsed = asRecord(JSON.parse(text));
      if (!parsed) throw new ConservationFailure(1, `editWorkspace returned non-object payload: ${text}`);
      return parsed;
    };

    const reedit = parseToolPayload(editWorkspace("conservation-ws", { baseRevision: 1, input: w2Batch.taxInput }, root));
    if (reedit.applied !== 0) throw new ConservationFailure(1, `editWorkspace identical re-edit applied ${String(reedit.applied)} changes`);
    scenarios += 1;

    const withK1Input = { ...w2Batch.taxInput, scheduleK1s: k1Batch.taxInput.scheduleK1s };
    const rev2 = parseToolPayload(editWorkspace("conservation-ws", { baseRevision: 1, input: withK1Input }, root));
    if (rev2.revision !== 2) throw new ConservationFailure(1, `editWorkspace expected revision 2, got ${String(rev2.revision)}`);
    scenarios += 1;

    const concurrent1098Input = {
      ...w2Batch.taxInput,
      form1098s: form1098Batch.taxInput.form1098s,
      scheduleA: {
        ...w2Batch.taxInput.scheduleA,
        ...form1098Batch.taxInput.scheduleA,
        stateAndLocalTaxesCents: w2Batch.taxInput.scheduleA?.stateAndLocalTaxesCents ?? 0,
      },
    };
    const rev3 = parseToolPayload(editWorkspace("conservation-ws", { baseRevision: 1, input: concurrent1098Input }, root));
    if (rev3.revision !== 3) throw new ConservationFailure(1, `editWorkspace concurrent merge expected revision 3, got ${String(rev3.revision)}`);
    const mergedInput = TaxReturnInputSchema.parse(rev3.input);
    if (mergedInput.w2s.length !== 1 || (mergedInput.scheduleK1s?.length ?? 0) !== 1 || (mergedInput.form1098s?.length ?? 0) !== 1) {
      throw new ConservationFailure(1, "editWorkspace concurrent three-way merge dropped records");
    }
    const expected1098 = form1098Batch.taxInput.scheduleA;
    if (
      mergedInput.scheduleA?.mortgageInterestCents !== expected1098?.mortgageInterestCents ||
      mergedInput.scheduleA?.mortgageAverageBalanceCents !== expected1098?.mortgageAverageBalanceCents ||
      mergedInput.scheduleA?.mortgageInsurancePremiumsCents !== expected1098?.mortgageInsurancePremiumsCents ||
      mergedInput.scheduleA?.realEstateTaxesCents !== expected1098?.realEstateTaxesCents
    ) {
      throw new ConservationFailure(1, "editWorkspace concurrent three-way merge did not conserve Form 1098 Schedule A fields");
    }
    scenarios += 1;
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return scenarios;
}

export async function verifyMultiBatchConservation(): Promise<{ scenarios: number; lines: string[] }> {
  const pipelineAndUi = await verifyPipelineAndUiMultiBatch();
  const mcpStructured = await verifyMcpStructuredIngest();
  const mcpWorkspace = await verifyMcpEditWorkspace();
  const total = pipelineAndUi + mcpStructured + mcpWorkspace;
  return {
    scenarios: total,
    lines: [
      `PASS multi-batch pipeline+UI (${ALL_CONSERVATION_KINDS.length} form families, ${pipelineAndUi} scenarios)`,
      `PASS multi-batch MCP mergeStructuredIngest (${mcpStructured} scenarios)`,
      `PASS multi-batch MCP editWorkspace (${mcpWorkspace} scenarios)`,
    ],
  };
}

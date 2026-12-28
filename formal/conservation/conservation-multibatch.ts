import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { createStructuredIngestSink } from "../../src/pipeline/structured-intake.js";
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
import {
  actualCounts,
  canonicalTaxSignature,
  expectedCounts,
  nonAdvisoryWarnings,
  slots,
  supplementalTaxInput,
  taxOf,
} from "./conservation-oracle.js";
import { ALL_CONSERVATION_KINDS, CONSERVATION_REGISTRY, type ConservationKindSpec } from "./conservation-registry.js";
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

function parseRecordJson(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new ConservationFailure(1, `expected JSON object payload, got ${text}`);
  }
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(parsed)) out[key] = value;
  return out;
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

function assertCorrectedOutcome(args: {
  label: string;
  kind: Kind;
  spec: ConservationKindSpec;
  taxInput: unknown;
  importWarnings: readonly { message: string }[];
  obsA: Observation;
  obsACorrected: Observation;
  supersedesObs?: Observation[];
  recordFor: (o: Observation) => ReturnType<ReturnType<typeof recordCache>>;
  protos: Map<string, ReturnType<ReturnType<typeof recordCache>>>;
}): void {
  const { label, kind, spec, taxInput, importWarnings, obsA, obsACorrected, supersedesObs, recordFor, protos } = args;
  if (spec.crossBatchSupersession === "supersedes") {
    assertMergedConserved(label, kind, taxInput, supersedesObs ?? [obsACorrected], recordFor, protos);
    return;
  }
  if (spec.crossBatchSupersession === "conflict_keeps_existing") {
    assertMergedConserved(label, kind, taxInput, [obsA], recordFor, protos);
    if (!importWarnings.some((w) => w.message.includes("conflicting Form 1098-T"))) {
      throw new ConservationFailure(1, `${label} missing expected conflict warning`);
    }
    return;
  }
  if (spec.crossBatchSupersession === "overlap_adds") {
    const parsedOverlap = TaxReturnInputSchema.parse(taxInput);
    const month1 = parsedOverlap.form8962?.months?.[0];
    const expectedPremium = obsA.amountCents + obsACorrected.amountCents;
    const expectedAptc = Math.trunc(obsA.amountCents / 2) + Math.trunc(obsACorrected.amountCents / 2);
    const expectedSlcsp = obsA.amountCents + 10_000;
    if (
      !month1 ||
      month1.enrollmentPremiumsCents !== expectedPremium ||
      month1.aptcCents !== expectedAptc ||
      month1.slcspCents !== expectedSlcsp
    ) {
      throw new ConservationFailure(1, `${label} did not conserve overlapping Form 1095-A month totals`);
    }
    if (!importWarnings.some((w) => w.message.includes("Form 1095-A policies overlap in month(s) 1."))) {
      throw new ConservationFailure(1, `${label} missing expected Form 1095-A overlap warning`);
    }
    const pipeline = calculateReturn(parsedOverlap);
    const blocking = nonAdvisoryWarnings(pipeline.warnings);
    if (pipeline.invariants.length > 0 || blocking.length > 0) {
      throw new ConservationFailure(1, `${label} tax calculation is not clean`);
    }
    const oracle = taxOf(kind, [recordFor(obsA), recordFor(obsACorrected)]);
    if (canonicalTaxSignature(pipeline) !== oracle.signature) {
      throw new ConservationFailure(1, `${label} overlapping Form 1095-A tax signature mismatch`);
    }
    return;
  }
  if (spec.crossBatchSupersession === "distinct_append") {
    const appendedObs = { ...obsACorrected, sourceId: `${SOURCE_A}-append`, lifecycle: undefined };
    assertMergedConserved(label, kind, taxInput, [obsA, appendedObs], recordFor, protos);
    return;
  }
  assertMergedConserved(label, kind, taxInput, [obsA], recordFor, protos);
}

async function verifyKindMultiBatch(kind: Kind): Promise<number> {
  const recordFor = recordCache();
  const spec = CONSERVATION_REGISTRY[kind];
  const secondAltCents = spec.altAmountCents + Math.max(10, spec.altAmountCents - spec.defaultAmountCents);
  const obsA = makeObs(`mb-${kind}-a`, kind, SOURCE_A, PARTY_A, spec.defaultAmountCents);
  const obsB = makeObs(`mb-${kind}-b`, kind, SOURCE_B, PARTY_B, spec.altAmountCents);
  const obsACorrected = makeObs(`mb-${kind}-ac`, kind, SOURCE_A, PARTY_A, spec.altAmountCents, "corrected");
  const obsACorrected2 = makeObs(`mb-${kind}-ac2`, kind, SOURCE_A, PARTY_A, secondAltCents, "corrected");
  const protos = prototypes(kind, [obsA, obsB, obsACorrected, obsACorrected2], recordFor);

  const [batchA, batchB, batchACorrected, batchACorrected2] = await Promise.all([
    ingestObservations([obsA]),
    ingestObservations([obsB]),
    ingestObservations([obsACorrected]),
    ingestObservations([obsACorrected2]),
  ]);

  const fileA = new File([`batch-${kind}-a`], `${kind}-a.pdf`, { lastModified: 1_700_000_000_001 });
  const fileB = new File([`batch-${kind}-b`], `${kind}-b.pdf`, { lastModified: 1_700_000_000_002 });
  const fileACorrected = new File([`batch-${kind}-ac`], `${kind}-a-corrected.pdf`, { lastModified: 1_700_000_000_003 });
  const fileACorrected2 = new File([`batch-${kind}-ac2`], `${kind}-a-corrected-2.pdf`, { lastModified: 1_700_000_000_004 });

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

  const draftReingest = mergeDraftBatch(draftBase, {
    taxInput: batchA.taxInput,
    audit: batchA.audit,
    fileKeys: [`${kind}-a.pdf:1`],
    records: batchA.recordSources,
    importWarnings: batchA.importWarnings,
    totalCostUsd: batchA.totalCostUsd,
  });
  if (draftReingest.stats.recordsAdded !== 0 || JSON.stringify(draftReingest.taxInput) !== JSON.stringify(draftBase.taxInput)) {
    throw new ConservationFailure(1, `mergeDraftBatch:reingest:${kind} was not idempotent`);
  }
  assertMergedConserved(`mergeDraftBatch:reingest:${kind}`, kind, draftReingest.taxInput, [obsA], recordFor, protos);

  const draftCorrected = mergeDraftBatch(draftBase, {
    taxInput: batchACorrected.taxInput,
    audit: batchACorrected.audit,
    fileKeys: [`${kind}-a-corrected.pdf:3`],
    records: batchACorrected.recordSources,
    importWarnings: batchACorrected.importWarnings,
    totalCostUsd: batchACorrected.totalCostUsd,
  });
  assertCorrectedOutcome({
    label: `mergeDraftBatch:corrected:${kind}`,
    kind,
    spec,
    taxInput: draftCorrected.taxInput,
    importWarnings: draftCorrected.importWarnings,
    obsA,
    obsACorrected,
    recordFor,
    protos,
  });

  const draftCorrected2 = mergeDraftBatch(
    { ...draftCorrected, recordSources: draftCorrected.records },
    {
      taxInput: batchACorrected2.taxInput,
      audit: batchACorrected2.audit,
      fileKeys: [`${kind}-a-corrected-2.pdf:4`],
      records: batchACorrected2.recordSources,
      importWarnings: batchACorrected2.importWarnings,
      totalCostUsd: batchACorrected2.totalCostUsd,
    },
  );
  assertCorrectedOutcome({
    label: `mergeDraftBatch:corrected2:${kind}`,
    kind,
    spec,
    taxInput: draftCorrected2.taxInput,
    importWarnings: draftCorrected2.importWarnings,
    obsA,
    obsACorrected: obsACorrected2,
    supersedesObs: [obsACorrected, obsACorrected2],
    recordFor,
    protos,
  });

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
  if (uiReingest.stats.recordsAdded !== 0 || JSON.stringify(uiReingest.taxInput) !== JSON.stringify(uiOnce.taxInput)) {
    throw new ConservationFailure(1, `mergeIngestBatch:reingest:${kind} was not idempotent`);
  }
  assertMergedConserved(`mergeIngestBatch:reingest:${kind}`, kind, uiReingest.taxInput, [obsA], recordFor, protos);

  const uiDistinct = mergeIngestBatch(uiOnce, {
    taxInput: batchB.taxInput,
    audit: batchB.audit,
    files: [fileB],
    records: batchB.recordSources,
    importWarnings: batchB.importWarnings,
    totalCostUsd: batchB.totalCostUsd,
  });
  assertMergedConserved(`mergeIngestBatch:distinct:${kind}`, kind, uiDistinct.taxInput, [obsA, obsB], recordFor, protos);

  const uiCorrected = mergeIngestBatch(uiOnce, {
    taxInput: batchACorrected.taxInput,
    audit: batchACorrected.audit,
    files: [fileACorrected],
    records: batchACorrected.recordSources,
    importWarnings: batchACorrected.importWarnings,
    totalCostUsd: batchACorrected.totalCostUsd,
  });
  assertCorrectedOutcome({
    label: `mergeIngestBatch:corrected:${kind}`,
    kind,
    spec,
    taxInput: uiCorrected.taxInput,
    importWarnings: uiCorrected.importWarnings,
    obsA,
    obsACorrected,
    recordFor,
    protos,
  });

  const uiCorrected2 = mergeIngestBatch(uiCorrected, {
    taxInput: batchACorrected2.taxInput,
    audit: batchACorrected2.audit,
    files: [fileACorrected2],
    records: batchACorrected2.recordSources,
    importWarnings: batchACorrected2.importWarnings,
    totalCostUsd: batchACorrected2.totalCostUsd,
  });
  assertCorrectedOutcome({
    label: `mergeIngestBatch:corrected2:${kind}`,
    kind,
    spec,
    taxInput: uiCorrected2.taxInput,
    importWarnings: uiCorrected2.importWarnings,
    obsA,
    obsACorrected: obsACorrected2,
    supersedesObs: [obsACorrected, obsACorrected2],
    recordFor,
    protos,
  });
  return 8;
}

function runSequential<T>(items: readonly T[], run: (item: T) => Promise<number>): Promise<number> {
  return items.reduce<Promise<number>>(async (accPromise, item) => (await accPromise) + (await run(item)), Promise.resolve(0));
}

function verifyPipelineAndUiMultiBatch(): Promise<number> {
  return runSequential(ALL_CONSERVATION_KINDS, verifyKindMultiBatch);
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

async function verifyStructuredKind(kind: "1099_int" | "1099_div" | "1099_b"): Promise<number> {
  const recordFor = recordCache();
  const meta = { taxYear: TAX_YEAR, filingStatus: "mfj", state: "NC" };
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
  const secondAltCents = spec.altAmountCents + Math.max(10, spec.altAmountCents - spec.defaultAmountCents);
  const obsACorrected: Observation = {
    obsId: `mcp-${kind}-ac`,
    sourceId: SOURCE_A,
    kind,
    channel: "structured",
    party: PARTY_A,
    amountCents: spec.altAmountCents,
    lifecycle: "corrected",
  };
  const obsACorrected2: Observation = {
    obsId: `mcp-${kind}-ac2`,
    sourceId: SOURCE_A,
    kind,
    channel: "structured",
    party: PARTY_A,
    amountCents: secondAltCents,
    lifecycle: "corrected",
  };
  const protos = prototypes(kind, [obsA, obsB, obsACorrected, obsACorrected2], recordFor);

  const [sinkA, sinkB, sinkPartialA, sinkPartialB, sinkReingest, correctedSink, correctedSink2] = await Promise.all([
    structuredSinkFor(obsA, `${kind}-a.txf`),
    structuredSinkFor(obsB, `${kind}-b.txf`),
    structuredSinkFor(obsB, `${kind}-b.txf`, {
      form2210: {
        priorYearTaxCents: 999_999,
        priorYearAgiCents: 18_500_000,
        priorYearFilingStatus: "mfj",
        quarterlyEstimatedPaymentsCents: [25_000, 25_000, 25_000, 25_000],
      },
    }),
    structuredSinkFor(obsB, `${kind}-b.txf`, {
      form2210: { priorYearTaxCents: 120_000, priorYearAgiCents: 18_500_000 },
    }),
    structuredSinkFor(obsA, `${kind}-a.txf`),
    structuredSinkFor(obsACorrected, `${kind}-ac.txf`),
    structuredSinkFor(obsACorrected2, `${kind}-ac2.txf`),
  ]);

  const first = mergeStructuredIngest(
    { taxYear: TAX_YEAR, filingStatus: "mfj", roundingMode: "cents", state: "NC" },
    sinkA,
    [],
    meta,
  );
  assertMergedConserved(`mcp:mergeStructuredIngest:initial:${kind}`, kind, first.merged, [obsA], recordFor, protos);

  const distinct = mergeStructuredIngest(first.merged, sinkB, [], meta);
  assertMergedConserved(`mcp:mergeStructuredIngest:distinct:${kind}`, kind, distinct.merged, [obsA, obsB], recordFor, protos);

  const withPartialForm2210 = mergeStructuredIngest(
    { ...first.merged, form2210: { priorYearTaxCents: 120_000 } },
    sinkPartialA,
    [],
    meta,
  );
  const f2210 = TaxReturnInputSchema.parse(withPartialForm2210.merged).form2210;
  if (
    f2210?.priorYearTaxCents !== 120_000 ||
    f2210?.priorYearAgiCents !== 18_500_000 ||
    f2210?.priorYearFilingStatus !== "mfj" ||
    JSON.stringify(f2210?.quarterlyEstimatedPaymentsCents) !== JSON.stringify([25_000, 25_000, 25_000, 25_000])
  ) {
    throw new ConservationFailure(1, `mcp:mergeStructuredIngest:${kind} failed partial form2210 merge: ${JSON.stringify(f2210)}`);
  }

  const reversePartial = mergeStructuredIngest(
    { ...first.merged, form2210: { quarterlyEstimatedPaymentsCents: [25_000, 25_000, 25_000, 25_000] } },
    sinkPartialB,
    [],
    meta,
  );
  const reverseF2210 = TaxReturnInputSchema.parse(reversePartial.merged).form2210;
  if (
    reverseF2210?.priorYearTaxCents !== 120_000 ||
    reverseF2210?.priorYearAgiCents !== 18_500_000 ||
    JSON.stringify(reverseF2210?.quarterlyEstimatedPaymentsCents) !== JSON.stringify([25_000, 25_000, 25_000, 25_000])
  ) {
    throw new ConservationFailure(
      1,
      `mcp:mergeStructuredIngest:${kind} failed reverse partial form2210 merge: ${JSON.stringify(reverseF2210)}`,
    );
  }

  const reingest = mergeStructuredIngest(first.merged, sinkReingest, [], meta);
  if (reingest.duplicatesDropped < 1) {
    throw new ConservationFailure(1, `mcp:mergeStructuredIngest:reingest:${kind} did not drop duplicate`);
  }
  assertMergedConserved(`mcp:mergeStructuredIngest:reingest:${kind}`, kind, reingest.merged, [obsA], recordFor, protos);

  const markCorrected = (sink: Awaited<ReturnType<typeof structuredSinkFor>>) => {
    const list =
      kind === "1099_int"
        ? sink.structured1099Ints
        : kind === "1099_div"
          ? sink.structured1099Divs
          : sink.capitalLots;
    for (const item of list) Object.assign(item, { corrected: true });
  };
  markCorrected(correctedSink);
  const superseded = mergeStructuredIngest(first.merged, correctedSink, [], meta);
  assertMergedConserved(`mcp:mergeStructuredIngest:corrected:${kind}`, kind, superseded.merged, [obsACorrected], recordFor, protos);
  markCorrected(correctedSink2);
  const superseded2 = mergeStructuredIngest(superseded.merged, correctedSink2, [], meta);
  assertMergedConserved(
    `mcp:mergeStructuredIngest:corrected2:${kind}`,
    kind,
    superseded2.merged,
    [obsACorrected, obsACorrected2],
    recordFor,
    protos,
  );
  return 5;
}

function verifyMcpStructuredIngest(): Promise<number> {
  return runSequential(["1099_int", "1099_div", "1099_b"] as const, verifyStructuredKind);
}

async function verifyMcpEditWorkspace(): Promise<number> {
  const root = mkdtempSync(path.join(tmpdir(), "taxharness-conservation-ws-"));
  let scenarios = 0;
  try {
    const resolved = resolveWorkspaceRef("conservation-ws", root);
    if (!resolved.ok) throw new ConservationFailure(1, `resolveWorkspaceRef failed: ${resolved.error}`);
    const ref = resolved.value;
    const recordFor = recordCache();
    const obsW2 = makeObs("ws-w2", "w2", SOURCE_A, PARTY_A, CONSERVATION_REGISTRY.w2.defaultAmountCents);
    const obsK1 = makeObs("ws-k1", "schedule_k1", SOURCE_A, PARTY_A, CONSERVATION_REGISTRY.schedule_k1.defaultAmountCents);
    const obs1098 = makeObs("ws-1098", "form_1098", SOURCE_A, PARTY_A, CONSERVATION_REGISTRY.form_1098.defaultAmountCents);
    const [w2Batch, k1Batch, form1098Batch] = await Promise.all([
      ingestObservations([obsW2]),
      ingestObservations([obsK1]),
      ingestObservations([obs1098]),
    ]);

    const rev1 = initWorkspace(ref, w2Batch.taxInput, "2026-01-01T00:00:00.000Z");
    if (rev1.revision !== 1) throw new ConservationFailure(1, "editWorkspace setup did not create revision 1");

    const parseToolPayload = (res: ReturnType<typeof editWorkspace>): Record<string, unknown> => {
      if (res.isError) throw new ConservationFailure(1, `editWorkspace failed: ${JSON.stringify(res.content)}`);
      const text = res.content[0]?.type === "text" ? res.content[0].text : "";
      return parseRecordJson(text);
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
    const sections = sectionsFromTaxInput(mergedInput);
    for (const [kind, obs] of [
      ["w2", obsW2],
      ["schedule_k1", obsK1],
      ["form_1098", obs1098],
    ] as const) {
      const expected = expectedCounts(kind, [obs], recordFor);
      const actual = actualCounts(kind, sections[kind]);
      if (!same(actual, expected)) {
        throw new ConservationFailure(1, `editWorkspace concurrent merge mismatch for ${kind}\nexpected: ${fmt(expected)}\nactual: ${fmt(actual)}`);
      }
    }
    const oracle1098 = supplementalTaxInput("form_1098", [recordFor(obs1098)]);
    const oracleW2 = supplementalTaxInput("w2", [recordFor(obsW2)]);
    assertSupplementalConservation("mcp:editWorkspace:1098", mergedInput, oracle1098);
    if ((mergedInput.scheduleA?.stateAndLocalTaxesCents ?? 0) !== (oracleW2.scheduleA?.stateAndLocalTaxesCents ?? 0)) {
      throw new ConservationFailure(1, "editWorkspace concurrent three-way merge did not conserve W-2 SALT withholding");
    }
    const evaluated = calculateReturn(mergedInput);
    const blocking = nonAdvisoryWarnings(evaluated.warnings);
    if (evaluated.invariants.length > 0 || blocking.length > 0) {
      throw new ConservationFailure(
        1,
        `editWorkspace merged tax calculation not clean: ${JSON.stringify({ invariants: evaluated.invariants, warnings: blocking })}`,
      );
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

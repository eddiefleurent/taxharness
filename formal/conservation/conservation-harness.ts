import { PDFDocument } from "pdf-lib";
import { ingestDocuments, type IngestPipelineResult } from "../../src/pipeline/ingest.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { documentsFor, nativeTranscription, PAGE_WIDTH_BASE, pageMarkerIndex } from "./conservation-scenarios.js";
import {
  actualCounts,
  engineRecord,
  expectedCounts,
  nonAdvisoryWarnings,
  predictedCounts,
  project,
  slots,
  supplementalTaxInput,
  taxOf,
  classify,
} from "./conservation-oracle.js";
import {
  TAX_YEAR,
  type EngineRecord,
  type Family,
  type Kind,
  type Observation,
  type RunView,
} from "./conservation-types.js";

function leakCheck(order: Observation[], docs: { content: Uint8Array | string }[], payloads: readonly unknown[]): void {
  const decoder = new TextDecoder();
  const blob = [
    ...docs.map((doc) => (typeof doc.content === "string" ? doc.content : decoder.decode(doc.content))),
    JSON.stringify(payloads),
  ].join("\n");
  for (const sourceId of new Set(order.map((o) => o.sourceId))) {
    if (blob.includes(sourceId)) throw new Error(`hidden source id ${sourceId} reached a document`);
  }
}

function ingestedSections(ingested: IngestPipelineResult): Record<Kind, readonly EngineRecord[]> {
  const { taxInput } = ingested;
  return {
    w2: taxInput.w2s,
    "1099_int": taxInput.form1099Ints,
    "1099_div": taxInput.form1099Divs,
    "1099_b": taxInput.capitalLots.filter((lot) => lot.source !== "crypto"),
    crypto: taxInput.capitalLots.filter((lot) => lot.source === "crypto"),
    "1099_r": taxInput.form1099Rs,
    "1099_nec": taxInput.form1099Necs,
    "1099_misc": taxInput.form1099Miscs,
    form_3921: ingested.isoExercises ?? [],
    form_3922: ingested.esppTransfers ?? [],
    form_1098: ingested.form1098s ?? [],
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object";
}

function nativePdfFileData(raw: unknown): string {
  if (!isRecord(raw)) throw new Error("expected JSON object body in native request");
  const plugins = Array.isArray(raw.plugins) ? raw.plugins : [];
  const firstPlugin = plugins[0];
  const pdf = isRecord(firstPlugin) && isRecord(firstPlugin.pdf) ? firstPlugin.pdf : undefined;
  if (!isRecord(firstPlugin) || firstPlugin.id !== "file-parser" || pdf?.engine !== "native") {
    throw new Error(`expected native PDF file-parser plugin, got ${JSON.stringify(raw.plugins)}`);
  }
  const messages = Array.isArray(raw.messages) ? raw.messages : [];
  const userMessage = messages[1];
  const content = isRecord(userMessage) && Array.isArray(userMessage.content) ? userMessage.content : [];
  const filePart = content[1];
  const file = isRecord(filePart) && isRecord(filePart.file) ? filePart.file : undefined;
  const fileData = file?.file_data;
  if (typeof fileData !== "string" || !fileData.startsWith("data:application/pdf;base64,")) {
    throw new Error("expected base64 PDF file_data in native request");
  }
  return fileData;
}

export async function runOrder(
  family: Family,
  order: Observation[],
  recordFor: (o: Observation) => EngineRecord,
  protos: Map<string, EngineRecord>,
): Promise<RunView> {
  const { docs } = await documentsFor(order, family.pack);
  const catalog = new Map<number, Record<string, unknown>>();
  for (const o of order) {
    if (o.channel === "pdf") catalog.set(pageMarkerIndex(order, o), nativeTranscription(o));
  }
  leakCheck(order, docs, [...catalog.values()]);
  let fetches = 0;
  const fetchImpl: typeof fetch = async (input, init) => {
    fetches += 1;
    const url = String(input);
    if (!url.includes("/api/v1/chat/completions")) throw new Error(`unexpected fetch ${url}`);
    const fileData = nativePdfFileData(JSON.parse(String(init?.body ?? "{}")));
    const single = await PDFDocument.load(fileData);
    if (single.getPageCount() !== 1) throw new Error(`expected single-page PDF, saw ${single.getPageCount()} pages`);
    const markerIndex = single.getPage(0).getWidth() - PAGE_WIDTH_BASE;
    const envelope = catalog.get(markerIndex);
    if (!envelope) throw new Error(`unknown observation marker ${markerIndex}`);
    return Response.json({
      choices: [{ finish_reason: "stop", message: { content: JSON.stringify(envelope) } }],
      usage: { cost: 0 },
    });
  };
  const ingested = await ingestDocuments(docs, "case-conservation", TAX_YEAR, {
    state: "NC",
    ownerHints: { primaryNames: ["Conservation Primary"] },
    decisionsConfig: { apiKey: "offline", fetchImpl },
    extractorConfig: {
      apiKey: "offline",
      fetchImpl,
      maxRetries: 0,
      retryDelayMs: 0,
    },
  });
  const pdfPages = order.filter((o) => o.channel === "pdf").length;
  if (fetches !== pdfPages * 2) throw new Error(`${family.id} made ${fetches} model calls for ${pdfPages} PDF pages`);
  const sections = ingestedSections(ingested);
  if (Object.entries(sections).some(([kind, records]) => kind !== family.kind && records.length > 0) || ingested.pagesNeedingReview) {
    throw new Error(`${family.id} ingested unexpected records or review pages`);
  }
  const taxInput = ingested.taxInput;
  const expected = expectedCounts(family.kind, order, recordFor);
  const predicted = predictedCounts(family.kind, order, recordFor);
  const actual = actualCounts(family.kind, sections[family.kind]);
  const { verdict, tags } = classify(expected, predicted, actual);
  const pipeline = calculateReturn(taxInput);
  const blockingWarnings = nonAdvisoryWarnings(pipeline.warnings);
  if (pipeline.invariants.length || blockingWarnings.length) {
    throw new Error(`${family.id} tax is not clean: ${JSON.stringify({ invariants: pipeline.invariants, warnings: blockingWarnings })}`);
  }
  const expectedRecords = slots(expected, protos);
  const supplemental = supplementalTaxInput(family.kind, expectedRecords);
  if ((taxInput.isoBargainElementCents ?? 0) !== supplemental.isoBargainElementCents ||
      (taxInput.scheduleA?.mortgageInterestCents ?? 0) !== (supplemental.scheduleA?.mortgageInterestCents ?? 0) ||
      (taxInput.scheduleA?.realEstateTaxesCents ?? 0) !== (supplemental.scheduleA?.realEstateTaxesCents ?? 0)) {
    throw new Error(`${family.id} tax input does not conserve ISO bargain element or Form 1098 totals`);
  }
  const oracle = taxOf(family.kind, expectedRecords);
  return {
    order,
    expected,
    predicted,
    actual,
    verdict,
    tags,
    taxSignature: JSON.stringify({ federal: pipeline.federal, state: pipeline.state }),
    oracleSignature: oracle.signature,
    agiCents: pipeline.federal.agiCents,
    totalTaxCents: pipeline.federal.totalTaxCents,
    oracleAgiCents: oracle.agiCents,
    oracleTotalTaxCents: oracle.totalTaxCents,
    duplicatesDropped: ingested.duplicatesDropped,
    warnings: ingested.importWarnings.map((warning) => warning.message),
  };
}

export function recordCache(): (observation: Observation) => EngineRecord {
  const cache = new Map<string, EngineRecord>();
  return (observation) => {
    const hit = cache.get(observation.obsId);
    if (hit) return hit;
    const record = engineRecord(observation);
    cache.set(observation.obsId, record);
    return record;
  };
}

export function prototypes(kind: Kind, observations: Observation[], recordFor: (o: Observation) => EngineRecord): Map<string, EngineRecord> {
  const protos = new Map<string, EngineRecord>();
  for (const observation of observations) protos.set(project(kind, recordFor(observation)), recordFor(observation));
  return protos;
}

import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { createStagedSubmit } from "../../src/mcp/submit/batch.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { isRecord } from "../../src/tax/core/guards.js";
import { initWorkspace, readRevision } from "../../src/workspace/revisions.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";
import { prototypes, recordCache } from "./conservation-harness.js";
import { assertCorrectedOutcome, assertMergedConserved, makeObs, parseRecordJson } from "./conservation-multibatch-assert.js";
import { ALL_CONSERVATION_KINDS, CONSERVATION_REGISTRY } from "./conservation-registry.js";
import { nativeTranscription } from "./conservation-scenarios.js";
import {
  ConservationFailure,
  PARTY_A,
  PARTY_B,
  SOURCE_A,
  SOURCE_B,
  TAX_YEAR,
  type Kind,
  type Observation,
} from "./conservation-types.js";

const CLOCK_MS = Date.UTC(2026, 2, 15);
const PRIMARY_NAMES = ["Conservation Primary"];
const REPLACED = "was replaced by a corrected statement";

interface SubmitNotice {
  code: string;
  message: string;
}

export interface SubmitOutcome {
  taxInput: Record<string, unknown>;
  appliedCount: number;
  notices: SubmitNotice[];
}

interface SubmitPath {
  label: string;
  submit: (documentLabel: string, pages: readonly Observation[]) => Promise<SubmitOutcome>;
}

export function submitBaseline(kind: Kind): Record<string, unknown> {
  return {
    taxYear: TAX_YEAR,
    filingStatus: "mfj",
    roundingMode: "cents",
    state: "NC",
    ...(kind === "w2" ? { scheduleA: { mortgageInterestCents: 0, stateAndLocalTaxesCents: 0 } } : {}),
  };
}

function noticesOf(value: unknown): SubmitNotice[] {
  if (!Array.isArray(value)) throw new ConservationFailure(1, "submit result is missing a diagnostics list");
  return value.map((entry: unknown) => {
    if (!isRecord(entry) || typeof entry.code !== "string" || typeof entry.message !== "string") {
      throw new ConservationFailure(1, `submit result has a malformed diagnostic: ${JSON.stringify(entry)}`);
    }
    return { code: entry.code, message: entry.message };
  });
}

function outcomeOf(payload: Record<string, unknown>): SubmitOutcome {
  if (!isRecord(payload.draft) || typeof payload.appliedCount !== "number") {
    throw new ConservationFailure(1, `submit result has no draft: ${JSON.stringify(payload)}`);
  }
  return {
    taxInput: payload.draft,
    appliedCount: payload.appliedCount,
    notices: [...noticesOf(payload.needs_review), ...noticesOf(payload.warnings)],
  };
}

function toolPayload(label: string, result: Awaited<ReturnType<typeof dispatchLocalSubmitExtraction>>): Record<string, unknown> {
  const text = result.content[0]?.text ?? "";
  if (result.isError) throw new ConservationFailure(1, `${label} was rejected: ${text}`);
  return parseRecordJson(text);
}

function documentIdFor(label: string, pageCount: number): string {
  return `taxharness-pdf-v1:${pageCount}:${createHash("sha256").update(label).digest("hex")}`;
}

export function createDraftSubmitPath(baseline: Record<string, unknown>): SubmitPath {
  let draft = baseline;
  return {
    label: "draft",
    submit: async (documentLabel, pages) => {
      const documentId = documentIdFor(documentLabel, pages.length);
      const result = await dispatchLocalSubmitExtraction({
        draft,
        taxYear: TAX_YEAR,
        primaryNames: PRIMARY_NAMES,
        documents: pages.map((page, index) => ({ documentId, pageNumber: index + 1, ...nativeTranscription(page) })),
      });
      const outcome = outcomeOf(toolPayload(`draft submit ${documentLabel}`, result));
      draft = outcome.taxInput;
      return outcome;
    },
  };
}

export function createStagedSubmitPath(baseline: Record<string, unknown>, root: string, workspace: string): SubmitPath {
  const resolved = resolveWorkspaceRef(workspace, root);
  if (!resolved.ok) throw new ConservationFailure(1, `resolveWorkspaceRef failed: ${resolved.error}`);
  const ref = resolved.value;
  let revision = initWorkspace(ref, baseline, new Date(CLOCK_MS).toISOString()).revision;
  const staged = createStagedSubmit({ root, now: () => CLOCK_MS });
  const call = async (args: Record<string, unknown>) => toolPayload(`staged submit ${String(args.action)}`, await staged.dispatch(args));
  return {
    label: "staged",
    submit: async (documentLabel, pages) => {
      const documentId = documentIdFor(documentLabel, pages.length);
      const { token } = await call({
        action: "start",
        documentId,
        taxYear: TAX_YEAR,
        primaryNames: PRIMARY_NAMES,
        workspace,
        expectedRevision: revision,
        includeInput: true,
      });
      for (const [index, page] of [...pages.entries()].reverse()) {
        await call({ action: "append", token, documents: [{ documentId, pageNumber: index + 1, ...nativeTranscription(page) }] });
      }
      const finalized = await call({ action: "finalize", token });
      if (typeof finalized.revision !== "number") throw new ConservationFailure(1, "staged finalize did not return a revision");
      revision = finalized.revision;
      let json = "";
      for (let offset: unknown = 0; offset !== null; ) {
        const slice = await call({ action: "read", token, offset });
        json += String(slice.json);
        offset = slice.nextOffset;
      }
      await call({ action: "discard", token });
      const outcome = outcomeOf(parseRecordJson(json));
      const persisted = readRevision(ref, revision);
      if (!persisted.ok) throw new ConservationFailure(1, `staged revision ${revision} is unreadable: ${persisted.error}`);
      return { ...outcome, taxInput: persisted.value.input };
    },
  };
}

function requireNotice(label: string, outcome: SubmitOutcome, matches: (notice: SubmitNotice) => boolean): void {
  if (!outcome.notices.some(matches)) {
    throw new ConservationFailure(1, `${label} missing an expected diagnostic: ${JSON.stringify(outcome.notices)}`);
  }
}

async function verifySubmitKind(kind: Kind, open: (scenario: string) => SubmitPath): Promise<number> {
  const recordFor = recordCache();
  const spec = CONSERVATION_REGISTRY[kind];
  const secondAltCents = spec.altAmountCents + Math.max(10, spec.altAmountCents - spec.defaultAmountCents);
  const obsA = makeObs(`submit-${kind}-a`, kind, SOURCE_A, PARTY_A, spec.defaultAmountCents);
  const obsB = makeObs(`submit-${kind}-b`, kind, SOURCE_B, PARTY_B, spec.altAmountCents);
  const obsACorrected = makeObs(`submit-${kind}-ac`, kind, SOURCE_A, PARTY_A, spec.altAmountCents, "corrected");
  const obsACorrected2 = makeObs(`submit-${kind}-ac2`, kind, SOURCE_A, PARTY_A, secondAltCents, "corrected");
  const protos = prototypes(kind, [obsA, obsB, obsACorrected, obsACorrected2], recordFor);
  const informational = spec.crossBatchSupersession === "informational";
  const supersedes = spec.crossBatchSupersession === "supersedes";
  const conserve = (label: string, outcome: SubmitOutcome, expected: Observation[]) => {
    assertMergedConserved(label, kind, outcome.taxInput, expected, recordFor, protos);
    if (informational) requireNotice(label, outcome, (notice) => notice.code === "unsupported_form");
  };
  const replay = (label: string, before: SubmitOutcome, after: SubmitOutcome) => {
    if (after.appliedCount !== 0 || JSON.stringify(after.taxInput) !== JSON.stringify(before.taxInput)) {
      throw new ConservationFailure(1, `${label} was not idempotent`);
    }
  };

  const distinct = open("distinct");
  const labelFor = (step: string) => `mcp:submit:${distinct.label}:${step}:${kind}`;
  const first = await distinct.submit("a", [obsA]);
  conserve(labelFor("initial"), first, [obsA]);
  const reingest = await distinct.submit("a", [obsA]);
  replay(labelFor("reingest"), first, reingest);
  const second = await distinct.submit("b", [obsB]);
  if (kind === "form_1098" && distinct.label === "draft") {
    conserve(labelFor("distinct"), second, [obsA]);
    requireNotice(labelFor("distinct"), second, (notice) => notice.code === "schedule_a_already_populated");
  } else {
    conserve(labelFor("distinct"), second, [obsA, obsB]);
  }

  const bundle = await open("bundle").submit("bundle", [obsA, obsB]);
  conserve(labelFor("bundle"), bundle, [obsA, obsB]);
  const reversed = await open("reversed").submit("reversed", [obsB, obsA]);
  conserve(labelFor("bundle-reversed"), reversed, [obsA, obsB]);

  const correcting = open("corrected");
  await correcting.submit("a", [obsA]);
  const corrected = await correcting.submit("a-corrected", [obsACorrected]);
  const corrected2 = await correcting.submit("a-corrected-2", [obsACorrected2]);
  const stale = await correcting.submit("a", [obsA]);
  for (const [step, outcome, latest] of [
    ["corrected", corrected, obsACorrected],
    ["corrected2", corrected2, obsACorrected2],
  ] as const) {
    assertCorrectedOutcome({
      label: labelFor(step),
      kind,
      spec,
      taxInput: outcome.taxInput,
      importWarnings: outcome.notices,
      obsA,
      obsACorrected: latest,
      supersedesObs: [obsACorrected, latest],
      recordFor,
      protos,
    });
    if (supersedes) requireNotice(labelFor(step), outcome, (notice) => notice.message.includes(REPLACED));
  }
  replay(labelFor("stale-original"), corrected2, stale);
  return 8;
}

export async function verifyMcpSubmitConservation(kinds: readonly Kind[] = ALL_CONSERVATION_KINDS): Promise<number> {
  const root = realpathSync(mkdtempSync(path.join(tmpdir(), "taxharness-conservation-submit-")));
  let scenarios = 0;
  try {
    for (const kind of kinds) {
      scenarios += await verifySubmitKind(kind, () => createDraftSubmitPath(submitBaseline(kind)));
      scenarios += await verifySubmitKind(kind, (scenario) =>
        createStagedSubmitPath(submitBaseline(kind), root, `${kind}-${scenario}`.replaceAll("_", "-")),
      );
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
  return scenarios;
}

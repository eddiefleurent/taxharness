import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import {
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
} from "../../src/export/acroform-manifest.js";
import { OFFICIAL_STATE_AMENDMENT_CODES } from "../../src/export/amendments/state-amendment-packet.js";
import { resolveFormalWorkerCount, runWorkerPool } from "../states/cliff-catalog.js";
import {
  FORMS_DIR,
  MODES,
  RECONCILIATION_MAX_WORKERS,
  SWEEP_RESIDUES,
  loadAllTemplates,
  loadStateTemplates,
  loadTemplates,
  missingCoreTemplates,
  missingStateAmendmentTemplates,
  missingStateTemplates,
  missingSupportingTemplates,
  mustGet,
  presentStateAmendmentTemplateKeys,
  presentStateTemplateKeys,
  type ExportReconciliationReport,
} from "./reconciliation/shared.js";
import {
  pdfVectors,
  pinWitnesses,
  readBackPdf,
  sweepBForms,
  sweepResidues,
} from "./reconciliation/form1040-witnesses.js";
import { checkTransferSheet } from "./reconciliation/transfer-sheet.js";
import {
  sweepRandomizedFullReturns,
  verifyFullReturnReconciliation,
} from "./reconciliation/random-full-return.js";
import { proveScheduleVector, scheduleTasks } from "./reconciliation/schedule-checks.js";
import { STATE_PDF_VECTORS_PART_A } from "./reconciliation/state-pdf-vectors-a.js";
import { STATE_PDF_VECTORS_PART_B } from "./reconciliation/state-pdf-vectors-b.js";
import { proveStatePdfVector } from "./reconciliation/state-pdf-checks.js";
import {
  FORM_1040X_VECTORS,
  continuationTasks,
  proveContinuationVector,
} from "./reconciliation/form1040x-and-continuation.js";
import {
  buildStateAmendmentContractContext,
  readStateAmendmentReadback,
  verifyStateAmendmentContractReadback,
  type OfficialStateAmendmentCode,
  type StateAmendmentContract,
  type StateAmendmentContractContext,
  type StateAmendmentFixtureProfileId,
  type StateAmendmentPdfVector,
  type StateAmendmentReadback,
} from "./reconciliation/state-amendment-helpers.js";
import { STATE_AMENDMENT_CONTRACTS } from "./reconciliation/state-amendment-contracts-a.js";
import { STATE_AMENDMENT_PDF_VECTORS } from "./reconciliation/state-amendment-vectors.js";

const STATE_PDF_VECTORS = [...STATE_PDF_VECTORS_PART_A, ...STATE_PDF_VECTORS_PART_B];
const REQUIRED_STATE_TEMPLATE_KEYS = [...OFFICIAL_STATE_FORM_TEMPLATE_KEYS, ...CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS];

export {
  STATE_AMENDMENT_CONTRACTS,
  STATE_AMENDMENT_PDF_VECTORS,
  buildStateAmendmentContractContext,
  checkTransferSheet,
  readStateAmendmentReadback,
  verifyFullReturnReconciliation,
  verifyStateAmendmentContractReadback,
  type ExportReconciliationReport,
  type OfficialStateAmendmentCode,
  type StateAmendmentContract,
  type StateAmendmentContractContext,
  type StateAmendmentFixtureProfileId,
  type StateAmendmentReadback,
};

export type ReconciliationTask = {
  kind: "pdf" | "schedule" | "state" | "form1040x" | "stateAmendment" | "continuation";
  index: number;
};
export interface ReconciliationTaskResult {
  pdfFields: number;
  scheduleChecks: number;
  transferChecks: number;
  statePdfFields: number;
  form1040XFields?: number;
  stateAmendmentFields?: number;
  continuationChecks?: number;
}

let pdfTemplateCache: OfficialIrsTemplates | undefined;
let scheduleTemplateCache: OfficialIrsTemplates | undefined;
let stateTemplateCache: OfficialIrsTemplates | undefined;
let form1040XTemplateCache: Uint8Array | undefined;

export async function runReconciliationTask(task: ReconciliationTask): Promise<ReconciliationTaskResult> {
  if (task.kind === "pdf") {
    pdfTemplateCache ??= loadTemplates();
    const vector = mustGet(pdfVectors()[task.index], "pdf vector");
    return { pdfFields: await readBackPdf(vector.draft, vector.label, pdfTemplateCache), scheduleChecks: 0, transferChecks: 0, statePdfFields: 0 };
  }
  if (task.kind === "state") {
    stateTemplateCache ??= { ...loadAllTemplates(), stateTemplates: loadStateTemplates() };
    const vector = mustGet(STATE_PDF_VECTORS[task.index], "state pdf vector");
    return { pdfFields: 0, scheduleChecks: 0, transferChecks: 0, statePdfFields: await proveStatePdfVector(vector, stateTemplateCache) };
  }
  if (task.kind === "form1040x") {
    scheduleTemplateCache ??= loadAllTemplates();
    form1040XTemplateCache ??= readFileSync(resolve(FORMS_DIR, "f1040x.pdf"));
    const vector = mustGet(FORM_1040X_VECTORS[task.index], "form1040x vector");
    return {
      pdfFields: 0,
      scheduleChecks: 0,
      transferChecks: 0,
      statePdfFields: 0,
      form1040XFields: await vector.run(scheduleTemplateCache, form1040XTemplateCache),
    };
  }
  if (task.kind === "stateAmendment") {
    const vector = mustGet(STATE_AMENDMENT_PDF_VECTORS[task.index], "stateAmendment vector");
    const loadTemplate = async (key: string) => {
      const filePath = resolve(FORMS_DIR, `${key}.pdf`);
      return existsSync(filePath) ? readFileSync(filePath) : undefined;
    };
    return {
      pdfFields: 0,
      scheduleChecks: 0,
      transferChecks: 0,
      statePdfFields: 0,
      stateAmendmentFields: await vector.run(loadTemplate),
    };
  }
  if (task.kind === "continuation") {
    scheduleTemplateCache ??= loadAllTemplates();
    const { vector, mode } = mustGet(continuationTasks()[task.index], "continuation task");
    return {
      pdfFields: 0,
      scheduleChecks: 0,
      transferChecks: 0,
      statePdfFields: 0,
      continuationChecks: await proveContinuationVector(vector, mode, scheduleTemplateCache),
    };
  }
  scheduleTemplateCache ??= loadAllTemplates();
  const { vector, mode } = mustGet(scheduleTasks()[task.index], "schedule task");
  const proved = await proveScheduleVector(vector, mode, scheduleTemplateCache);
  return { pdfFields: 0, scheduleChecks: proved.checks, transferChecks: proved.transferChecks, statePdfFields: 0 };
}

async function runReconciliationTasks(tasks: ReconciliationTask[]): Promise<ReconciliationTaskResult[]> {
  const workerCount = Math.min(resolveFormalWorkerCount(tasks.length), RECONCILIATION_MAX_WORKERS);
  if (workerCount <= 1 || typeof Worker === "undefined") {
    const results: ReconciliationTaskResult[] = [];
    for (const task of tasks) results.push(await runReconciliationTask(task));
    return results;
  }
  return runWorkerPool<ReconciliationTask, ReconciliationTaskResult>(new URL("./export-reconciliation-worker.ts", import.meta.url), tasks, workerCount);
}

export async function verifyExportReconciliation(
  options: {
    requireTemplates?: boolean;
    runTasks?: (tasks: ReconciliationTask[]) => Promise<ReconciliationTaskResult[]>;
  } = {},
): Promise<ExportReconciliationReport> {
  const requireTemplates = options.requireTemplates ?? process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";
  const missingCore = missingCoreTemplates();
  const missingSupporting = missingSupportingTemplates();
  const missingStates = missingStateTemplates();
  const missingAmendments = missingStateAmendmentTemplates();
  const found = missingCore.length === 0;
  const schedulesFound = found && missingSupporting.length === 0;
  const statesFound = schedulesFound && missingStates.length === 0;
  const form1040XFound = existsSync(resolve(FORMS_DIR, "f1040x.pdf"));
  const stateAmendmentsFound = schedulesFound && form1040XFound && missingAmendments.length === 0;
  if (requireTemplates && (!schedulesFound || !statesFound || !form1040XFound || !stateAmendmentsFound)) {
    const missingKeys = [...missingCore, ...missingSupporting, ...(form1040XFound ? [] : ["f1040x.pdf"]), ...missingStates, ...missingAmendments];
    const message = `Official 2025 IRS or state templates are missing (${missingKeys.join(", ")}). Run make fetch-forms.`;
    throw new Error(message);
  }
  const presentStates = presentStateTemplateKeys();
  const presentAmendments = presentStateAmendmentTemplateKeys();
  const runnableStateIndices = schedulesFound
    ? STATE_PDF_VECTORS.flatMap((vector, index) => (vector.expectedTemplates.every((key) => presentStates.has(key)) ? [index] : []))
    : [];
  const runnableStateAmendmentIndices =
    schedulesFound && form1040XFound
      ? STATE_AMENDMENT_PDF_VECTORS.flatMap((vector, index) =>
          vector.expectedTemplates.every((key) => presentAmendments.has(key)) &&
          (vector.extraStateTemplates ?? []).every((key) => presentStates.has(key))
            ? [index]
            : [],
        )
      : [];
  const mapperRuns = sweepResidues();
  const witnessRuns = pinWitnesses();
  const bFormRuns = sweepBForms();
  const randomized = sweepRandomizedFullReturns(240);
  const tasks: ReconciliationTask[] = [
    ...(schedulesFound ? scheduleTasks().map((_, index) => ({ kind: "schedule" as const, index })) : []),
    ...(found ? pdfVectors().map((_, index) => ({ kind: "pdf" as const, index })) : []),
    ...runnableStateIndices.map((index) => ({ kind: "state" as const, index })),
    ...(schedulesFound && form1040XFound ? FORM_1040X_VECTORS.map((_, index) => ({ kind: "form1040x" as const, index })) : []),
    ...runnableStateAmendmentIndices.map((index) => ({ kind: "stateAmendment" as const, index })),
    ...(schedulesFound ? continuationTasks().map((_, index) => ({ kind: "continuation" as const, index })) : []),
  ];
  const results = await (options.runTasks ?? runReconciliationTasks)(tasks);
  const pdfVectorCount = tasks.filter((task) => task.kind === "pdf").length;
  const scheduleVectorCount = tasks.filter((task) => task.kind === "schedule").length;
  const statePdfVectorCount = tasks.filter((task) => task.kind === "state").length;
  const form1040XVectorCount = tasks.filter((task) => task.kind === "form1040x").length;
  const stateAmendmentVectorCount = tasks.filter((task) => task.kind === "stateAmendment").length;
  const continuationVectorCount = tasks.filter((task) => task.kind === "continuation").length;
  const total = (key: keyof ReconciliationTaskResult) => results.reduce((sum, result) => sum + (result[key] ?? 0), 0);
  return {
    scheduleVectors: scheduleVectorCount,
    scheduleChecks: total("scheduleChecks"),
    statePdfVectors: statePdfVectorCount,
    statePdfFields: total("statePdfFields"),
    form1040XVectors: form1040XVectorCount,
    form1040XFields: total("form1040XFields"),
    stateAmendmentVectors: stateAmendmentVectorCount,
    stateAmendmentFields: total("stateAmendmentFields"),
    continuationVectors: continuationVectorCount,
    continuationChecks: total("continuationChecks"),
    residuePairs: SWEEP_RESIDUES.length * SWEEP_RESIDUES.length,
    modes: MODES.length,
    mapperRuns,
    witnessRuns,
    bFormRuns,
    randomizedRuns: randomized.runs,
    randomizedScheduleChecks: randomized.scheduleChecks,
    transferSheetChecks: randomized.transferSheetChecks + total("transferChecks"),
    pdfVectors: pdfVectorCount,
    pdfFields: total("pdfFields"),
    templatesFound: found,
    stateTemplatesFound: statesFound,
    missingStateTemplates: missingStates,
  };
}

function printReport(report: ExportReconciliationReport): void {
  console.log(`Checked ${report.residuePairs} boundary cent-residue pairs across all boxes (A-L) and ${report.modes} modes (${report.mapperRuns} mapper runs)`);
  console.log(`Checked ${report.witnessRuns} witness runs and ${report.bFormRuns} B-form Form 1040 runs`);
  console.log(`Checked ${report.randomizedRuns} randomized full returns (${report.randomizedScheduleChecks} schedule links, ${report.transferSheetChecks} transfer-sheet checks)`);
  console.log(`Checked ${report.pdfVectors} PDF vectors (${report.pdfFields} fields)`);
  console.log(`Checked ${report.scheduleVectors} supporting-schedule packets (${report.scheduleChecks} reconciliation checks)`);
  console.log(`Checked ${report.statePdfVectors} state PDF vectors (${report.statePdfFields} fields across ${REQUIRED_STATE_TEMPLATE_KEYS.length} state templates)`);
  console.log(`Checked ${report.form1040XVectors} Form 1040-X vectors (${report.form1040XFields} fields)`);
  console.log(`Checked ${report.stateAmendmentVectors} state amendment PDF vectors (${report.stateAmendmentFields} fields across ${AMENDMENT_STATE_FORM_TEMPLATE_KEYS.length} amendment templates)`);
  console.log(`Checked ${report.continuationVectors} overflow continuation vectors (${report.continuationChecks} continuation checks)`);
  if (report.missingStateTemplates.length > 0) {
    console.log(`Missing state templates (${report.missingStateTemplates.length}): ${report.missingStateTemplates.join(", ")}`);
  }
  console.log("RESULT ok");
}

const LEGACY_FULL_READBACK_STATE_AMENDMENT_CODES: ReadonlySet<OfficialStateAmendmentCode> = new Set([
  "CA",
  "NY",
  "NJ",
  "IL",
  "MD",
  "PA",
  "NC",
  "ME",
  "MO",
  "OK",
  "MS",
]);

export function assertStateAmendmentVectorCoverage(
  vectors: readonly Pick<StateAmendmentPdfVector, "stateCode" | "expectedTemplates" | "contractVerified">[] = STATE_AMENDMENT_PDF_VECTORS,
  contracts: readonly Pick<StateAmendmentContract, "stateCode" | "expectedPageCount" | "profiles">[] = STATE_AMENDMENT_CONTRACTS,
): void {
  const coveredAmendmentTemplates = new Set(vectors.flatMap((v) => v.expectedTemplates));
  for (const key of AMENDMENT_STATE_FORM_TEMPLATE_KEYS) {
    if (!coveredAmendmentTemplates.has(key)) {
      throw new Error(`export reconciliation coverage drift: missing state amendment template vector for ${key}`);
    }
  }
  const contractsByState = new Map(contracts.map((c) => [c.stateCode, c]));
  const coveredAmendmentStates = new Set(vectors.map((v) => v.stateCode));
  const contractVerifiedStates = new Set(vectors.filter((v) => v.contractVerified === true).map((v) => v.stateCode));
  for (const vector of vectors) {
    if (vector.contractVerified !== true && !LEGACY_FULL_READBACK_STATE_AMENDMENT_CODES.has(vector.stateCode)) {
      throw new Error(
        `export reconciliation coverage drift: ad-hoc vector for ${vector.stateCode} must use STATE_AMENDMENT_CONTRACTS`,
      );
    }
  }
  for (const code of OFFICIAL_STATE_AMENDMENT_CODES) {
    if (!coveredAmendmentStates.has(code)) {
      throw new Error(`export reconciliation coverage drift: missing official state amendment vector for ${code}`);
    }
    if (!LEGACY_FULL_READBACK_STATE_AMENDMENT_CODES.has(code)) {
      const contract = contractsByState.get(code);
      if (!contract) {
        throw new Error(`export reconciliation coverage drift: ${code} must be registered in STATE_AMENDMENT_CONTRACTS`);
      }
      if (!Number.isInteger(contract.expectedPageCount) || contract.expectedPageCount <= 1) {
        throw new Error(`export reconciliation coverage drift: ${code} contract must assert expectedPageCount > 1`);
      }
      if (!contract.profiles.includes("balance_due") || !contract.profiles.includes("refund_increase")) {
        throw new Error(`export reconciliation coverage drift: ${code} contract must cover balance_due and refund_increase profiles`);
      }
      if (!contractVerifiedStates.has(code)) {
        throw new Error(`export reconciliation coverage drift: ${code} missing contract-compiled vector`);
      }
    }
  }
}

export function assertExportReconciliationCoverage(report: ExportReconciliationReport): void {
  const coveredStateTemplates = new Set(STATE_PDF_VECTORS.flatMap((v) => v.expectedTemplates));
  for (const key of REQUIRED_STATE_TEMPLATE_KEYS) {
    if (!coveredStateTemplates.has(key)) {
      throw new Error(`export reconciliation coverage drift: missing state template vector for ${key}`);
    }
  }
  assertStateAmendmentVectorCoverage(STATE_AMENDMENT_PDF_VECTORS);
  const requiredFlags: ReadonlyArray<readonly [keyof ExportReconciliationReport, boolean]> = [
    ["templatesFound", true],
    ["stateTemplatesFound", true],
  ];
  const floors: ReadonlyArray<readonly [keyof ExportReconciliationReport, number]> = [
    ["residuePairs", 25],
    ["modes", 2],
    ["mapperRuns", 50],
    ["witnessRuns", 36],
    ["bFormRuns", 18],
    ["randomizedRuns", 240],
    ["pdfVectors", 25],
    ["pdfFields", 2285],
    ["scheduleVectors", 66],
    ["scheduleChecks", 2434],
    ["statePdfVectors", 71],
    ["statePdfFields", 2958],
    ["form1040XVectors", 4],
    ["form1040XFields", 381],
    ["stateAmendmentVectors", 61],
    ["stateAmendmentFields", 2411],
    ["continuationVectors", 8],
    ["continuationChecks", 28],
  ];
  const drift: string[] = [];
  for (const [key, expectedValue] of requiredFlags) {
    if (report[key] !== expectedValue) {
      drift.push(`${key} = ${String(report[key])}, expected ${String(expectedValue)}`);
    }
  }
  for (const [key, floor] of floors) {
    const actual = report[key];
    if (typeof actual !== "number" || actual < floor) {
      drift.push(`${key} = ${String(actual)}, expected >= ${floor}`);
    }
  }
  if (report.randomizedScheduleChecks <= 0) drift.push("randomizedScheduleChecks must be positive");
  if (report.transferSheetChecks <= 0) drift.push("transferSheetChecks must be positive");
  if (drift.length) throw new Error(`export reconciliation coverage drift: ${drift.join("; ")}`);
}

if ("main" in import.meta && import.meta.main === true) {
  const report = await verifyExportReconciliation({ requireTemplates: true });
  assertExportReconciliationCoverage(report);
  printReport(report);
}


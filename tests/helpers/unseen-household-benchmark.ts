import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { type HeadlessClient, startHeadless } from "./mcp-headless-client.js";
import { referenceFederal } from "./oracle-reference.js";
import { bandNumerator, ordinaryBands, roundDiv } from "./oracle-reference-math.js";
import { type RefStatus, type RefTaxYear, referenceYearParams } from "./oracle-reference-params.js";

export type HouseholdCategory =
  | "simple_w2"
  | "missing_doc_reload"
  | "family_credits"
  | "retiree"
  | "investor"
  | "self_employed"
  | "multistate"
  | "provisional_2026"
  | "adversarial_trap";
export type IngestionMode = "json" | "csv" | "txf" | "pdf_extraction" | "csv_and_txf";
export type FilingStatusTag = "single" | "mfj" | "mfs" | "hoh" | "qss";
export type TaxYearTag = 2024 | 2025 | 2026;
export type Rec = Record<string, unknown>;

export interface HouseholdOutcome {
  readonly id: string;
  readonly category: HouseholdCategory;
  readonly taxYear: TaxYearTag;
  readonly filingStatus: FilingStatusTag;
  readonly ingestionMode: IngestionMode;
  readonly states: readonly string[];
  readonly trapCode: string | null;
  readonly blockedBeforeResolution: boolean;
  readonly blockingCodesBefore: readonly string[];
  readonly reloadedFromDisk: boolean;
  readonly readyAfterResolution: boolean;
  readonly blockingCodesAfter: readonly string[];
  readonly acroFormSupported: boolean;
  readonly reconcileMatched: boolean;
  readonly reconcileExactMatched: boolean;
  readonly reconcileReadyToSubmit: boolean;
  readonly oracleChecked: boolean;
  readonly oracleExactMatch: boolean;
  readonly wrongDollarOutcome: boolean;
  readonly silentMissingDocument: boolean;
  readonly falseReadiness: boolean;
  readonly invariantsCount: number;
  readonly snapshotExported: boolean;
  readonly federal: Readonly<Record<string, number>>;
}

export interface BenchmarkReport {
  readonly totalHouseholds: number;
  readonly exactWholeReturns: number;
  readonly oracleCheckedHouseholds: number;
  readonly wrongDollarOutcomes: number;
  readonly silentMissingDocuments: number;
  readonly falseReadinessCount: number;
  readonly adversarialTrapsTotal: number;
  readonly adversarialTrapsBlockedAndResolved: number;
  readonly provisional2026Gated: number;
  readonly outcomes: readonly HouseholdOutcome[];
}

export type SourceLedger = Readonly<Record<string, number>>;

export interface EvalOpts {
  readonly source: SourceLedger;
  readonly trapCode?: string;
  readonly blockedBefore?: boolean;
  readonly codesBefore?: readonly string[];
  readonly reloaded?: boolean;
  readonly expectReady?: boolean;
  readonly oracleMode?: "tax_table" | "direct" | "skip";
  readonly silentMissing?: boolean;
  readonly signReversedCheck?: boolean;
}

export interface BenchmarkContext {
  readonly dir: string;
  readonly client: () => HeadlessClient;
  readonly restart: () => Promise<HeadlessClient>;
}

export type HouseholdScenario = (ctx: BenchmarkContext) => Promise<readonly HouseholdOutcome[]>;

const int = z.number().int();
const FedSchema = z.object({ agiCents: int, taxableIncomeCents: int, totalTaxCents: int, totalPaymentsCents: int, refundOrOwedCents: int });
const CalcSchema = z.object({
  filingReadiness: z.enum(["ready", "draft"]),
  invariants: z.array(z.unknown()),
  federal: FedSchema.extend({ incomeTaxCents: int }),
});
export const PlanSchema = z.object({
  readyToFile: z.boolean(),
  readinessStatus: z.enum(["ready", "draft"]),
  blockingReasons: z.array(z.object({ code: z.string(), message: z.string() })),
  paperPacket: z.object({ supported: z.boolean() }),
  expectedTotals: z.object({
    federal: FedSchema,
    states: z.array(z.object({ code: z.string(), status: z.string(), totalTaxCents: int, refundOrOwedCents: int })),
  }),
});
const ReconcileSchema = z.object({ matched: z.boolean(), exactMatched: z.boolean(), readyToSubmit: z.boolean() });
export const StatusSchema = z.object({ revision: int, input: z.unknown() });
const TriageSchema = z.object({ documentId: z.string().min(1) });
const SubmitSchema = z.object({ appliedCount: int.min(0) });
const SnapshotSchema = z.object({ path: z.string().min(1), bytes: int.positive() });

export const NO_DEPS = { dependents: [] } as const;
export const QSS_DEPS = {
  primaryTin: "work_ssn",
  specialSituations: false,
  dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
} as const;
export const setOp = (field: string, value: unknown): Rec => ({ op: "set", field, value });
export const addOp = (collection: string, record: Rec): Rec => ({ op: "add", collection, record });
export const updOp = (collection: string, id: string, changes: Rec): Rec => ({ op: "update", collection, id, changes });
export const makeW2 = (id: string, owner: "primary" | "spouse", employer: string, wages: number, fed: number, extra: Rec = {}): Rec => ({
  id,
  owner,
  employer,
  box1WagesCents: wages,
  box2FedWithheldCents: fed,
  ...extra,
});
export const stExtra = (state: string, wages: number, withheld: number): Rec => ({
  state,
  box16StateWagesCents: wages,
  box17StateWithheldCents: withheld,
});

export function w2Extract(employer: string, employeeName: string, wages: number, fed: number, st?: readonly [string, number]): Rec {
  const base: Rec = {
    payerOrEmployerName: employer,
    employeeName,
    box1Wages: (wages / 100).toFixed(2),
    box2FedWithheld: (fed / 100).toFixed(2),
  };
  if (!st) return base;
  return {
    ...base,
    states: [{ box15State: st[0], box16StateWages: (wages / 100).toFixed(2), box17StateWithheld: (st[1] / 100).toFixed(2) }],
  };
}

const roundDollar = (c: number): number => (c < 0 ? -1 : 1) * Math.floor((Math.abs(c) + 50) / 100) * 100;

function taxTableMidpoint(taxableCents: number): number {
  const d = Math.floor(taxableCents / 100);
  if (d <= 0) return 0;
  if (d < 25) return (Math.floor(d / 5) * 5 + 2.5) * 100;
  if (d < 3_000) return (Math.floor(d / 25) * 25 + 12.5) * 100;
  return (Math.floor(d / 50) * 50 + 25) * 100;
}

function wholeDollarIncomeTax(taxYear: RefTaxYear, status: RefStatus, taxableCents: number): number {
  if (taxableCents <= 0) return 0;
  const bands = ordinaryBands(referenceYearParams(taxYear).ordinaryTopsCents[status]);
  const base = taxableCents < 10_000_000 ? Math.round(taxTableMidpoint(taxableCents)) : taxableCents;
  return roundDollar(roundDiv(bandNumerator(0, base, bands), 100n));
}

const total = (values: readonly (number | undefined)[]): number => values.reduce<number>((acc, value) => acc + (value ?? 0), 0);

function ingestedLedger(input: z.infer<typeof TaxReturnInputSchema>): SourceLedger {
  const { w2s, form1099Ints: ints, form1099Divs: divs, form1099Rs: rs, form1099Gs: gs, ssa1099s: ssa, capitalLots: lots } = input;
  const entries: Readonly<Record<string, number>> = {
    w2Count: w2s.length,
    wages: total(w2s.map((w) => w.box1WagesCents)),
    w2FedWithheld: total(w2s.map((w) => w.box2FedWithheldCents)),
    w2StateWithheld: total(w2s.map((w) => w.box17StateWithheldCents)),
    intCount: ints.length,
    interest: total(ints.map((i) => i.box1InterestCents)),
    divCount: divs.length,
    ordinaryDividends: total(divs.map((d) => d.box1aOrdinaryDividendsCents)),
    qualifiedDividends: total(divs.map((d) => d.box1bQualifiedDividendsCents)),
    lotCount: lots.length,
    proceeds: total(lots.map((l) => l.proceedsCents)),
    costBasis: total(lots.map((l) => l.costBasisCents)),
    washDisallowed: total(lots.map((l) => l.washSaleDisallowedCents)),
    retirementCount: rs.length,
    retirementGross: total(rs.map((r) => r.box1GrossDistributionCents)),
    retirementTaxable: total(rs.map((r) => r.box2aTaxableAmountCents)),
    retirementWithheld: total(rs.map((r) => r.box4FedWithheldCents)),
    ssaCount: ssa.length,
    ssaBenefits: total(ssa.map((b) => b.box5NetBenefitsCents)),
    ssaWithheld: total(ssa.map((b) => b.box6FederalTaxWithheldCents)),
    stateRefunds: total(gs.map((g) => g.box2StateLocalRefundCents)),
    scheduleCNetProfit: input.scheduleCNetProfitCents ?? 0,
    estimatedPayments: input.fedEstimatedPaymentsCents ?? 0,
  };
  return Object.fromEntries(Object.entries(entries).filter(([, value]) => value !== 0));
}

export const w2Ledger = (w2Count: number, wages: number, w2FedWithheld: number, w2StateWithheld = 0): SourceLedger => ({
  w2Count,
  wages,
  w2FedWithheld,
  ...(w2StateWithheld === 0 ? {} : { w2StateWithheld }),
});

function oracleFederal(input: TaxReturnInputDraft, useTaxTable: boolean): z.infer<typeof FedSchema> & { incomeTaxCents: number } {
  const ref = referenceFederal(input);
  const incomeTax = useTaxTable
    ? wholeDollarIncomeTax(input.taxYear, input.filingStatus ?? "single", roundDollar(ref.taxableIncomeCents))
    : roundDollar(ref.incomeTaxCents);
  const totalTax = roundDollar(ref.totalTaxCents) + (incomeTax - roundDollar(ref.incomeTaxCents));
  const payments = roundDollar(ref.totalPaymentsCents);
  return {
    agiCents: roundDollar(ref.agiCents),
    taxableIncomeCents: roundDollar(ref.taxableIncomeCents),
    incomeTaxCents: incomeTax,
    totalTaxCents: totalTax,
    totalPaymentsCents: payments,
    refundOrOwedCents: payments - totalTax,
  };
}

export async function openJson(client: HeadlessClient, dir: string, workspace: string, payload: Rec): Promise<void> {
  const filePath = join(dir, `${workspace}.json`);
  await writeFile(filePath, JSON.stringify(payload), { flag: "wx", mode: 0o600 });
  await client.call("taxharness_workspace_open", { workspace, inputPath: filePath });
}

export async function openPatched(client: HeadlessClient, workspace: string, opts: Rec, operations: readonly Rec[]): Promise<void> {
  await client.call("taxharness_workspace_open", { workspace, roundingMode: "wholeDollar", ...opts });
  await client.call("taxharness_workspace_patch", { workspace, operations: [...operations] });
}

export async function ingestPdf(
  client: HeadlessClient,
  dir: string,
  workspace: string,
  filename: string,
  pages: readonly string[],
  buildDocs: (documentId: string) => readonly Rec[],
): Promise<number> {
  const pdfPath = join(dir, filename);
  const pdf = await PDFDocument.create();
  for (const line of pages) pdf.addPage().drawText(line, { x: 12, y: 720, size: 9 });
  await writeFile(pdfPath, await pdf.save(), { flag: "wx", mode: 0o600 });
  const triage = TriageSchema.parse(await client.call("taxharness_ingest_files", { paths: [pdfPath], pdfPages: { mode: "triage" } }));
  await client.call("taxharness_ingest_files", {
    paths: [pdfPath],
    pdfPages: { mode: "read", documentId: triage.documentId, firstPage: 1, lastPage: pages.length },
  });
  return SubmitSchema.parse(await client.call("taxharness_submit_extraction", { workspace, documents: [...buildDocs(triage.documentId)] }))
    .appliedCount;
}

export async function evaluateWorkspace(
  client: HeadlessClient,
  dir: string,
  workspace: string,
  category: HouseholdCategory,
  taxYear: TaxYearTag,
  filingStatus: FilingStatusTag,
  ingestionMode: IngestionMode,
  states: readonly string[],
  opts: EvalOpts,
): Promise<HouseholdOutcome> {
  const parsedInput = TaxReturnInputSchema.parse(
    StatusSchema.parse(await client.call("taxharness_workspace_status", { workspace, includeInput: true })).input,
  );
  const calc = CalcSchema.parse(await client.call("taxharness_calculate", { workspace }));
  const plan = PlanSchema.parse(await client.call("taxharness_filing_plan", { workspace }));
  const blockingCodesAfter = plan.blockingReasons.map((r) => r.code);
  const extStates = plan.expectedTotals.states
    .filter((s) => s.status !== "no_income_tax")
    .map((s) => ({ code: s.code, totalTaxCents: s.totalTaxCents, refundOrOwedCents: s.refundOrOwedCents }));
  const oracleMode = opts.oracleMode ?? "tax_table";
  const oracleChecked = oracleMode !== "skip";
  const oracle = oracleChecked ? oracleFederal(parsedInput, oracleMode === "tax_table") : null;
  const oracleExactMatch = oracle === null || isDeepStrictEqual(calc.federal, oracle);
  const external = {
    federal: oracle === null ? plan.expectedTotals.federal : FedSchema.parse(oracle),
    ...(extStates.length > 0 ? { states: extStates } : {}),
  };
  let blockedBefore = opts.blockedBefore ?? false;
  let codesBefore = opts.codesBefore ?? [];
  if (opts.signReversedCheck) {
    const revFed = { ...external.federal, refundOrOwedCents: -external.federal.refundOrOwedCents };
    const rev = ReconcileSchema.parse(
      await client.call("taxharness_reconcile_external", { workspace, toleranceCents: 0, external: { ...external, federal: revFed } }),
    );
    blockedBefore = !rev.matched && !rev.readyToSubmit;
    codesBefore = blockedBefore ? ["SIGN_REVERSED_EXTERNAL_RECONCILE"] : [];
  }
  const rec = ReconcileSchema.parse(await client.call("taxharness_reconcile_external", { workspace, external, toleranceCents: 0 }));
  const snap = SnapshotSchema.parse(
    await client.call("taxharness_workspace_export_snapshot", { workspace, outputPath: join(dir, `${workspace}.taxharness.json`) }),
  );
  const expectReady = opts.expectReady ?? true;
  const trapCode = opts.trapCode ?? null;
  const falseReadiness = expectReady
    ? trapCode !== null && !blockedBefore
    : plan.readyToFile || calc.filingReadiness === "ready" || plan.paperPacket.supported;
  return {
    id: workspace,
    category,
    taxYear,
    filingStatus,
    ingestionMode,
    states,
    trapCode,
    blockedBeforeResolution: blockedBefore,
    blockingCodesBefore: codesBefore,
    reloadedFromDisk: opts.reloaded ?? false,
    readyAfterResolution: plan.readyToFile && calc.filingReadiness === "ready",
    blockingCodesAfter,
    acroFormSupported: plan.paperPacket.supported,
    reconcileMatched: rec.matched,
    reconcileExactMatched: rec.exactMatched,
    reconcileReadyToSubmit: rec.readyToSubmit,
    oracleChecked,
    oracleExactMatch,
    wrongDollarOutcome: oracleChecked && !oracleExactMatch,
    silentMissingDocument: (opts.silentMissing ?? false) || !isDeepStrictEqual(ingestedLedger(parsedInput), opts.source),
    falseReadiness,
    invariantsCount: calc.invariants.length,
    snapshotExported: snap.bytes > 0,
    federal: calc.federal,
  };
}

export async function runUnseenHouseholdBenchmark(scenarios: readonly HouseholdScenario[]): Promise<BenchmarkReport> {
  const dir = await mkdtemp(join(tmpdir(), "taxharness-unseen-25-"));
  const calls: string[] = [];
  let active = await startHeadless(dir, calls);
  const ctx: BenchmarkContext = {
    dir,
    client: () => active,
    restart: async () => {
      await active.stop();
      active = await startHeadless(dir, calls);
      return active;
    },
  };
  try {
    const outcomes: HouseholdOutcome[] = [];
    for (const scenario of scenarios) outcomes.push(...(await scenario(ctx)));
    const oracleChecked = outcomes.filter((item) => item.oracleChecked);
    const adversarial = outcomes.filter((item) => item.category === "adversarial_trap");
    const provisional = outcomes.filter((item) => item.category === "provisional_2026");
    return {
      totalHouseholds: outcomes.length,
      exactWholeReturns: oracleChecked.filter((item) => item.oracleExactMatch).length,
      oracleCheckedHouseholds: oracleChecked.length,
      wrongDollarOutcomes: outcomes.filter((item) => item.wrongDollarOutcome).length,
      silentMissingDocuments: outcomes.filter((item) => item.silentMissingDocument).length,
      falseReadinessCount: outcomes.filter((item) => item.falseReadiness).length,
      adversarialTrapsTotal: adversarial.length,
      adversarialTrapsBlockedAndResolved: adversarial.filter((item) => item.blockedBeforeResolution && item.readyAfterResolution).length,
      provisional2026Gated: provisional.filter(
        (item) => item.blockedBeforeResolution && !item.readyAfterResolution && !item.acroFormSupported,
      ).length,
      outcomes,
    };
  } finally {
    await active.stop().catch(() => undefined);
    await rm(dir, { recursive: true, force: true });
  }
}

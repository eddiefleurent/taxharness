import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { PDFDocument } from "pdf-lib";
import { z } from "zod";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { maskAccountIds } from "../../src/redaction/index.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { interviewChecklist, planInterview } from "../../src/tax/index.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { SETTABLE_FIELDS } from "../../src/workspace/patch.js";
import type { HeadlessClient } from "./mcp-headless-client.js";

const workspace = "surviving-household";
const profile = { taxYear: 2025, filingStatus: "mfj", state: "none", roundingMode: "wholeDollar" };
const filer = {
  firstName: "Tess",
  lastName: "Example",
  ssn: "900-11-2222",
  streetAddress: "100 Sample Rd",
  city: "Raleigh",
  state: "NC",
  zip: "27601",
};
const wage = {
  id: "wage-primary",
  owner: "primary",
  employer: "Synthetic employer",
  box1WagesCents: 7_500_000,
  box2FedWithheldCents: 1_200_000,
};
const dependentCredits = {
  primaryTin: "work_ssn",
  specialSituations: false,
  dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
};
const itemized = { charitableCashCents: 4_000_000 };
const existingLot = {
  id: "existing-lot",
  source: "1099-b" as const,
  broker: "Preexisting Broker",
  description: "Preexisting Bond Fund",
  term: "long" as const,
  dateAcquired: "2022-03-01",
  dateSold: "2025-01-20",
  proceedsCents: 50_000,
  costBasisCents: 45_000,
  covered: true,
};
const interviewQuestions = z.array(z.object({ id: z.string(), answered: z.boolean() }));
const diagnostics = z.array(z.object({ code: z.string(), message: z.string() }));

export async function householdFiling(client: HeadlessClient, dir: string, semanticChecks: Set<string>): Promise<void> {
  const template = await client.call("taxharness_template", { taxYear: 2025, filingStatus: "mfj", state: "none" });
  const templateParsed = TaxReturnInputSchema.parse(template);
  assert.equal(templateParsed.taxYear, 2025);
  assert.equal(templateParsed.filingStatus, "mfj");

  const created = await client.call("taxharness_workspace_open", { workspace, ...profile });
  assert.equal(created.revision, 1);
  const discovery = await client.call("taxharness_workspace_status", { workspace, includeFields: true });
  const fields = z.array(z.string()).parse(discovery.settableFields);
  assert.deepEqual(fields, SETTABLE_FIELDS);
  assert.ok(fields.includes("scheduleA") && fields.includes("qualifyingSurvivingSpouse"));
  assert.ok(!fields.includes("capitalLots"));

  const csv = join(dir, "synthetic-household.csv");
  await writeFile(
    csv,
    [
      "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
      "DEMO,Synthetic Fund,SYN,000001000,2023-01-10,2025-02-15,$125.00,$40.00,--,Long Term,Yes",
    ].join("\n"),
    { flag: "wx", mode: 0o600 },
  );
  const ingested = await client.call("taxharness_ingest_files", {
    paths: [csv],
    taxYear: 2025,
    filingStatus: "mfj",
    state: "none",
    includeInput: true,
  });
  const lots = TaxReturnInputSchema.parse(ingested.input).capitalLots;
  assert.equal(lots.length, 1);
  const [lot] = lots;
  assert.ok(lot);
  assert.equal(lot.proceedsCents, 12_500);
  assert.equal(lot.costBasisCents, 4_000);
  const uiLocal = await runLocalDeterministicIngest(
    [new File([await readFile(csv, "utf8")], "synthetic-household.csv", { type: "text/csv" })],
    { taxYear: 2025, filingStatus: "mfj", state: "none", roundingMode: "wholeDollar" },
  );
  assert.equal(uiLocal.kind, "local");
  if (uiLocal.kind !== "local") return;
  const [uiLot] = uiLocal.data.taxInput.capitalLots ?? [];
  assert.ok(uiLot);

  const mergeWorkspace = "merge-parity";
  const nonEmptyBase = TaxReturnInputSchema.parse({ ...profile, w2s: [wage], scheduleA: itemized, capitalLots: [existingLot] });
  await client.call("taxharness_workspace_open", { workspace: mergeWorkspace, input: nonEmptyBase });
  const dryPreview = await client.call("taxharness_ingest_files", { paths: [csv], workspace: mergeWorkspace, dryRun: true });
  assert.equal(dryPreview.dryRun, true);
  assert.equal(dryPreview.newCount, 1);
  assert.equal(dryPreview.revision, 1);
  const mcpMerged = await client.call("taxharness_ingest_files", { paths: [csv], workspace: mergeWorkspace, includeInput: true });
  const uiMerged = mergeIngestBatch(
    { taxInput: nonEmptyBase, audit: [], importWarnings: [], totalCostUsd: 0 },
    { taxInput: { taxYear: 2025, capitalLots: [uiLot] } },
  );
  const mcpMergedInput = TaxReturnInputSchema.parse(mcpMerged.input);
  const uiMergedInput = TaxReturnInputSchema.parse(uiMerged.taxInput);
  assert.equal(uiMerged.stats.recordsAdded, 1);
  assert.equal(uiMerged.stats.duplicatesSkipped, 0);
  assert.deepEqual(mcpMergedInput, TaxReturnInputSchema.parse(maskAccountIds({ ...uiMergedInput })));
  semanticChecks.add("ui-merge-nonempty");

  const mcpDedupe = await client.call("taxharness_ingest_files", { paths: [csv], workspace: mergeWorkspace, includeInput: true });
  const uiDedupe = mergeIngestBatch(
    { taxInput: uiMerged.taxInput, audit: [], importWarnings: [], totalCostUsd: 0 },
    { taxInput: { taxYear: 2025, capitalLots: [uiLot] } },
  );
  assert.equal(uiDedupe.stats.recordsAdded, 0);
  assert.equal(uiDedupe.stats.duplicatesSkipped, 1);
  assert.ok(z.number().int().parse(mcpDedupe.duplicatesDropped) >= 1);
  assert.deepEqual(TaxReturnInputSchema.parse(mcpDedupe.input), TaxReturnInputSchema.parse(maskAccountIds({ ...uiDedupe.taxInput })));
  semanticChecks.add("ui-merge-dedupe");

  const initial = await client.call("taxharness_interview", { workspace, includeChecklist: true });
  assert.equal(initial.next, "states");
  const interviewAnswers: Readonly<Record<string, string>> = { states: "no", household: "no", jobs: "1" };
  const answered = await client.call("taxharness_interview", { workspace, answers: interviewAnswers, includeChecklist: true });
  const currentDraft = TaxReturnInputSchema.parse(profile);
  const expectedPlan = planInterview(currentDraft, interviewAnswers);
  const expectedChecklist = interviewChecklist(currentDraft.taxYear, expectedPlan, interviewAnswers);
  assert.equal(answered.next, expectedPlan.next);
  assert.deepEqual(answered.checklist, expectedChecklist);
  assert.deepEqual(
    interviewQuestions.parse(answered.questions).map((q) => ({ id: q.id, answered: q.answered })),
    expectedPlan.questions.map((q) => {
      const value = interviewAnswers[q.id];
      return { id: q.id, answered: value !== undefined && q.options.includes(value) };
    }),
  );
  semanticChecks.add("ui-interview-checklist");

  const blocked = await client.call("taxharness_validate", { workspace });
  assert.equal(blocked.filingReadiness, "draft");
  assert.ok(diagnostics.parse(blocked.blockingReasons).some((reason) => reason.code === "DEPENDENT_CREDIT_DEPENDENT_ROSTER"));
  const add = await client.call("taxharness_workspace_patch", {
    workspace,
    expectedRevision: 1,
    operations: [
      { op: "set", field: "qualifyingSurvivingSpouse", value: true },
      { op: "set", field: "federalDependentCredits", value: dependentCredits },
      { op: "set", field: "scheduleA", value: itemized },
      { op: "add", collection: "w2s", record: wage },
      { op: "add", collection: "capitalLots", record: lot },
    ],
  });
  assert.equal(add.revision, 2);
  const edit = await client.call("taxharness_workspace_patch", {
    workspace,
    expectedRevision: 2,
    operations: [{ op: "update", collection: "capitalLots", id: lot.id, changes: { costBasisCents: 5_000 } }],
  });
  assert.equal(edit.revision, 3);
  const expectedInput = TaxReturnInputSchema.parse({
    ...profile,
    qualifyingSurvivingSpouse: true,
    federalDependentCredits: dependentCredits,
    scheduleA: itemized,
    w2s: [wage],
    capitalLots: [{ ...lot, costBasisCents: 5_000 }],
  });
  const status = await client.call("taxharness_workspace_status", { workspace, includeInput: true });
  assert.equal(status.revision, 3);
  assert.deepEqual(TaxReturnInputSchema.parse(status.input), expectedInput);
  const validated = await client.call("taxharness_validate", { workspace });
  assert.equal(validated.ok, true);
  assert.equal(validated.filingReadiness, "ready");
  assert.deepEqual(validated.blockingReasons, []);
  const result = calculateReturn(expectedInput);
  const plan = buildFilingPlan(expectedInput, result);
  const calculation = await client.call("taxharness_calculate", { workspace });
  assert.deepEqual(calculation.invariants, []);
  assert.equal(calculation.filingReadiness, plan.readinessStatus);
  assert.equal(calculation.taxYear, result.federal.taxYear);
  assert.equal(calculation.filingStatus, result.filingStatus);
  assert.equal(calculation.roundingMode, result.federal.roundingMode);
  const actual = z.record(z.string(), z.unknown()).parse(calculation.federal);
  const f = result.federal;
  assert.deepEqual(actual, {
    wagesCents: f.wagesCents,
    totalIncomeCents: f.totalIncomeCents,
    adjustmentsCents: f.adjustmentsCents,
    agiCents: f.agiCents,
    deductionUsed: f.deductionUsed,
    deductionCents: f.deductionCents,
    qbiDeductionCents: f.qbiDeductionCents,
    obbbDeductionsCents: f.obbbDeductionsCents,
    taxableIncomeCents: f.taxableIncomeCents,
    incomeTaxCents: f.incomeTaxCents,
    amtCents: f.amtCents,
    priorYearAmtCreditUsedCents: f.priorYearAmtCreditUsedCents,
    earlyDistributionPenaltyCents: f.earlyDistributionPenaltyCents,
    seTaxCents: f.seTaxCents,
    niitCents: f.niitCents,
    additionalMedicareTaxCents: f.additionalMedicareTaxCents,
    foreignTaxCreditCents: f.foreignTaxCreditCents,
    childAndDependentCareCreditCents: f.childAndDependentCareCreditCents,
    educationNonrefundableCreditCents: f.educationNonrefundableCreditCents,
    educationRefundableCreditCents: f.educationRefundableCreditCents,
    netPremiumTaxCreditCents: f.netPremiumTaxCreditCents,
    excessAptcRepaymentCents: f.excessAptcRepaymentCents,
    earnedIncomeCreditCents: f.earnedIncomeCreditCents,
    excessSocialSecurityCreditCents: f.excessSocialSecurityCreditCents,
    childTaxCreditAndOdcCents: f.childTaxCreditAndOdcCents,
    additionalChildTaxCreditCents: f.additionalChildTaxCreditCents,
    scheduleRCreditCents: f.scheduleRCreditCents ?? 0,
    otherTaxesCents: f.otherTaxesCents,
    totalTaxCents: f.totalTaxCents,
    totalWithheldCents: f.totalWithheldCents,
    estimatedPaymentsCents: f.estimatedPaymentsCents,
    totalPaymentsCents: f.totalPaymentsCents,
    refundOrOwedCents: f.refundOrOwedCents,
  });
  assert.equal(actual.agiCents, 7_507_500);
  assert.equal(actual.deductionUsed, "itemized");
  assert.equal(actual.deductionCents, 4_000_000);
  semanticChecks.add("full-federal-calculation");

  const { warnings, manualSteps, ...mcpPlan } = await client.call("taxharness_filing_plan", { workspace, compact: false });
  const { manualSteps: uiSteps, ...uiPlan } = plan;
  assert.deepEqual(mcpPlan, uiPlan);
  assert.deepEqual(diagnostics.parse(manualSteps), uiSteps);
  assert.deepEqual(
    diagnostics.parse(warnings).map((w) => w.code),
    result.warnings.map((w) => w.code),
  );
  const opinion = await client.call("taxharness_second_opinion", {
    workspace,
    packet: {
      taxYear: 2025,
      input: expectedInput,
      inputsConfirmed: true,
      lines: [{ form: "Form 1040", line: "11", amountCents: 7_507_500 }],
    },
  });
  assert.equal(opinion.replayed, true);
  assert.equal(opinion.compared, 1);
  assert.equal(opinion.differences, 0);
  const next = "surviving-household-next";
  assert.equal((await client.call("taxharness_roll_forward", { workspace: next, rollForwardFrom: workspace })).created, true);
  const rolled = TaxReturnInputSchema.parse(
    (await client.call("taxharness_workspace_status", { workspace: next, includeInput: true })).input,
  );
  assert.equal(rolled.taxYear, 2026);
  assert.equal(rolled.form2210?.priorYearAgiCents, 7_507_500);
  const original = { ...expectedInput, capitalLots: [lot] };
  const originalResult = calculateReturn(original).federal;
  const preview = await client.call("taxharness_amend_return", {
    workspace,
    amendment: {
      original,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: Math.max(0, originalResult.refundOrOwedCents),
      reason: "income",
      confirmed: true,
    },
  });
  const report = z
    .object({
      rows: z.array(z.object({ line: z.string(), originalCents: z.number(), correctedCents: z.number(), changeCents: z.number() })),
    })
    .parse(preview.report);
  assert.deepEqual(
    report.rows.find((row) => row.line === "1"),
    { line: "1", originalCents: 7_508_500, changeCents: -1_000, correctedCents: 7_507_500 },
  );
  const explained = await client.call("taxharness_explain_line", { workspace, line: "11a" });
  const graph = z
    .object({ upstream: z.array(z.unknown()), downstream: z.array(z.unknown()), transitiveFacts: z.array(z.unknown()) })
    .parse(explained.graph);
  assert.ok(graph.upstream.length > 0);
  await client.call("taxharness_workspace_confirm", { workspace, filingProgress: { federal: "pending" } });
  const tracked = await client.call("taxharness_workspace_status", { workspace });
  assert.equal(z.object({ attentionCount: z.number().int() }).parse(tracked.filingProgress).attentionCount, 1);
  const out = join(dir, "qss-packet");
  const packet = await client.call("taxharness_filing_packet", { workspace, filer, outputDir: out });
  assert.equal(packet.identityPrefilled, true);
  assert.deepEqual(packet.requiredAttachments, plan.paperPacket.requiredAttachments);
  const form = (await PDFDocument.load(await readFile(join(out, "01-federal-1040-packet.pdf")))).getForm();
  assert.ok(form.getCheckBox(`f1040.${FORM_1040_FIELDS.filingStatusQss}`).isChecked());
  assert.equal(form.getTextField(`f1040.${FORM_1040_FIELDS.line11aAgi}`).getText()?.replace(/,/g, ""), "75075");
  const txf = await client.call("taxharness_txf", { workspace });
  const text = z.string().parse(txf.txf);
  assert.match(text, /^V042\r?\n/);
  assert.ok(z.number().int().positive().parse(txf.recordCount) >= 2);
  assert.match(text, /\$50\.00(?:\r?\n)/);
  assert.match(text, /\$125\.00(?:\r?\n)/);
  const workpaperDir = join(dir, "workpaper-out");
  const workpaper = await client.call("taxharness_workspace_export_workpaper", { workspace, mode: "full", outputDir: workpaperDir });
  const bundlePath = z.string().min(1).parse(workpaper.path);
  const verified = await client.call("taxharness_workpaper_verify", { bundlePath });
  assert.equal(verified.ok, true);
}

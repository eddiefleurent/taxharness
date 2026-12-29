import { breakTextIntoLines, type PDFDocument, rgb, StandardFonts } from "pdf-lib";
import { sumSafeCents } from "../tax/core/money.js";
import type { TaxReturnInput } from "../tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../tax/engine.js";
import {
  AuditInputSchema,
  amendmentInputs,
  calculateAmendment,
  type FiledValues,
  type FilingReadinessReason,
  hasUnresolvedW2Owners,
  markUnresolvedW2Owners,
} from "../tax/index.js";
import { assembleOfficialIrsDocument, type OfficialIrsFormKey, type OfficialIrsTemplates } from "./acroform-filler.js";
import { CORE_IRS_FORM_KEYS } from "./acroform-manifest.js";
import { hasOfficialAcroFormTemplates, SUPPORTED_ACROFORM_YEARS } from "./acroform-years.js";
import { buildStateAmendmentPackets, type GeneratedStateAmendmentPacket } from "./amendments/state-amendment-packet.js";
import { evaluateExportReadiness } from "./export-readiness.js";
import { printedScheduleD } from "./federal/capital-form-amounts.js";
import { scheduleBContinuation, shouldAttachScheduleB } from "./federal/f1040sb-fields.js";
import { type Form1040XDraftReport, mapForm1040XFields } from "./federal/f1040x-field-map.js";
import { FEDERAL_ATTACHMENT_ORDER, isAttachableFederalFormKey } from "./federal/irs-attachment-order.js";
import {
  type FormFieldValues,
  mapForm8949Sheets,
  mapSchedule8812Fields,
  mapScheduleBFields,
  mapScheduleDFields,
} from "./federal/irs-field-maps.js";
import { loadSupportingTemplates, planSupportingForms } from "./federal/supporting-forms.js";
import { packetReadiness } from "./filing-pack.js";
import { appendDocumentPages, fillTemplateDocument, type PdfFillDiagnostic, UNYIELDING_PDF_SAVE } from "./pdf/pdf-merge.js";
import { createDeterministicPdfDocument, loadDeterministicPdfDocument } from "./pdf/pdf-metadata.js";
import { reconcileForm1040XFields, reconcileOfficialPdfFields } from "./reconcile/runtime-reconcile.js";

const digest = "e4d8d7df37209218d0d63d06e988004306365354873481726e93916accf3013e";

interface Rendered1040XDocument {
  bytes: Uint8Array;
  warnings: string[];
  diagnostics: PdfFillDiagnostic[];
  readback: FormFieldValues;
}

export async function fill1040XDocument(template: Uint8Array, report: Form1040XDraftReport): Promise<Rendered1040XDocument> {
  return render1040X(template, report, "draft");
}

export async function fill1040XDraft(template: Uint8Array, report: Form1040XDraftReport): Promise<Uint8Array> {
  return (await render1040X(template, report, "draft")).bytes;
}

async function assertPinned1040XTemplate(template: Uint8Array): Promise<Uint8Array> {
  const bytes = new Uint8Array(template);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  if (Array.from(hash, (b) => b.toString(16).padStart(2, "0")).join("") !== digest)
    throw new Error("Expected the pinned continuous-use Form 1040-X template.");
  return bytes;
}

async function render1040X(template: Uint8Array, report: Form1040XDraftReport, mode: "draft" | "packet"): Promise<Rendered1040XDocument> {
  const bytes = await assertPinned1040XTemplate(template);
  const values = mapForm1040XFields(report);
  const filled = await fillTemplateDocument(bytes, "Form 1040-X", values, false, true, undefined, report.taxYear);
  reconcileForm1040XFields(report, filled.readback);
  if (mode === "draft") {
    const font = await filled.doc.embedFont(StandardFonts.Helvetica);
    for (const page of filled.doc.getPages()) {
      page.drawText("DRAFT - INCOMPLETE - NOT FOR FILING", { x: 36, y: 12, size: 8, font, color: rgb(0.7, 0, 0) });
    }
  }
  const savedBytes = await filled.doc.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
  return { bytes: savedBytes, warnings: filled.warnings, diagnostics: filled.diagnostics, readback: filled.readback };
}

type TemplateLoader = (key: string) => Promise<Uint8Array | undefined>;

function signature(values: FormFieldValues) {
  return [
    Object.entries(values.text).sort(([a], [b]) => a.localeCompare(b)),
    Object.entries(values.checkboxes).sort(([a], [b]) => a.localeCompare(b)),
    values.continuations ?? [],
  ];
}

function gateFor(input: TaxReturnInput, result: TaxCalculationResult, additionalReasons: readonly FilingReadinessReason[] = []) {
  const gate = evaluateExportReadiness(input, result, { additionalReasons, parsedInput: input });
  return { ok: result.invariants.length === 0 && gate.ok, status: gate.readiness.status, reasons: gate.readiness.reasons };
}

export function amendmentExportReadiness(
  corrected: TaxReturnInput,
  raw: unknown,
  additionalReasons: readonly FilingReadinessReason[] = [],
) {
  const input = AuditInputSchema.parse(corrected);
  const { baseline, args } = amendmentInputs(input, raw);
  if (hasUnresolvedW2Owners(corrected)) markUnresolvedW2Owners(input);
  if (typeof raw === "object" && raw !== null) {
    const source = args.previouslyAdjusted && "adjusted" in raw ? raw.adjusted : "original" in raw ? raw.original : undefined;
    if (hasUnresolvedW2Owners(source)) markUnresolvedW2Owners(baseline);
  }
  const before = calculateReturn(baseline);
  const after = calculateReturn(input);
  const baselineGate = gateFor(baseline, before);
  const correctedGate = gateFor(input, after, additionalReasons);
  return { input, baseline, args, before, after, baselineGate, correctedGate, ok: baselineGate.ok && correctedGate.ok };
}

async function prepare(input: TaxReturnInput, result: TaxCalculationResult, load: TemplateLoader) {
  const supporting = await loadSupportingTemplates(input, result, load);
  const needsScheduleB = shouldAttachScheduleB(input, result);
  const templates: OfficialIrsTemplates = { ...supporting.templates };
  await Promise.all(
    CORE_IRS_FORM_KEYS.map(async (key) => {
      if (key === "f1040sb" && !needsScheduleB) return;
      if (key === "f1040s8" && !result.federal.dependentCredits.schedule8812) return;
      const template = await load(key);
      if (!template) throw new Error(`Missing ${key} template.`);
      templates[key] = template;
    }),
  );
  const plan = planSupportingForms(input, result, templates, supporting.failures);
  if (plan.reasons.length) throw new Error("Amendment export blocked: missing or inconsistent supporting form.");
  const identities = new Map<OfficialIrsFormKey, string>();
  const continuationForms = new Map<OfficialIrsFormKey, string>();
  const prefixedForms = new Set<OfficialIrsFormKey>();
  if (needsScheduleB) {
    const b = mapScheduleBFields(input, result);
    const appliedExclusionCents = result.federal.form8815?.appliedExclusionCents ?? 0;
    const grossInterestCents = sumSafeCents([result.federal.taxableInterestCents, appliedExclusionCents]);
    const continuation = scheduleBContinuation(input, {
      grossInterestCents,
      ordinaryDividendsCents: result.federal.ordinaryDividendsCents,
    });
    identities.set("f1040sb", JSON.stringify([signature(b), continuation]));
    if ((b.continuations?.length ?? 0) > 0 || continuation.interest.length > 0 || continuation.dividends.length > 0) {
      continuationForms.set("f1040sb", "Schedule B");
    }
  }
  const d = printedScheduleD(input, result.federal);
  if (Object.values(d).some((value) => (typeof value === "number" ? value !== 0 : value.count > 0))) {
    const dValues = mapScheduleDFields(input, result);
    identities.set("f1040sd", JSON.stringify(signature(dValues)));
    if ((dValues.continuations?.length ?? 0) > 0) continuationForms.set("f1040sd", "Schedule D");
  }
  const sheets = mapForm8949Sheets(input, result).sheets;
  if (sheets.length) {
    identities.set(
      "f8949",
      JSON.stringify(sheets.map((s) => [s.part1 && signature(s.part1.fields), s.part2 && signature(s.part2.fields)])),
    );
    if (sheets.length > 1) prefixedForms.add("f8949");
  }
  if (templates.f1040s8) {
    const s8Values = mapSchedule8812Fields(result.federal);
    identities.set("f1040s8", JSON.stringify(signature(s8Values)));
    if ((s8Values.continuations?.length ?? 0) > 0) continuationForms.set("f1040s8", "Schedule 8812");
  }
  for (const entry of plan.attach) {
    const extraCopies = entry.values.extraCopies ?? [];
    identities.set(
      entry.key,
      JSON.stringify([signature(entry.values), ...extraCopies.map((copy) => [copy.pageIndices, signature(copy.values)])]),
    );
    if ((entry.values.continuations?.length ?? 0) > 0 || extraCopies.some((copy) => (copy.values.continuations?.length ?? 0) > 0)) {
      continuationForms.set(entry.key, entry.label);
    }
    if (extraCopies.length > 0) prefixedForms.add(entry.key);
  }
  for (const key of identities.keys()) if (!isAttachableFederalFormKey(key)) throw new Error("Unknown attachment sequence.");
  return { templates, plan, identities, continuationForms, prefixedForms };
}

async function checklist(pdf: PDFDocument, taxYear: number, steps: string[]) {
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  function start() {
    const page = pdf.addPage([612, 792]);
    page.drawText(`${taxYear} Form 1040-X | Pre-filing review and attachment checklist`, { x: 36, y: 744, font, size: 16 });
    page.drawText("DRAFT ONLY - Remove checklist pages before filing. Nothing has been submitted.", { x: 36, y: 720, font, size: 11 });
    return page;
  }
  let page = start();
  let y = 694;
  for (const step of steps) {
    const lines = breakTextIntoLines(step.replace(/[^ -~]/g, " "), [" "], 510, (line) => font.widthOfTextAtSize(line, 10));
    for (const [index, line] of lines.entries()) {
      if (y < 48) {
        page = start();
        y = 694;
      }
      if (index === 0) page.drawRectangle({ x: 36, y, width: 9, height: 9, borderWidth: 1 });
      page.drawText(line, { x: 55, y, font, size: 10 });
      y -= 14;
    }
    y -= 6;
  }
}

export async function generateAmendmentPacket(corrected: TaxReturnInput, raw: unknown, loadTemplate: TemplateLoader, filed?: FiledValues) {
  const { input, baseline, args, before, after, ok } = amendmentExportReadiness(corrected, raw);
  if (!ok) throw new Error("Amendment export blocked.");
  const report = calculateAmendment(input, args, calculateReturn, filed);
  const cache = new Map<string, Promise<Uint8Array | undefined>>();
  const load = (key: string) => {
    const cached = cache.get(key);
    if (cached) return cached;
    const pending = loadTemplate(key);
    cache.set(key, pending);
    return pending;
  };
  const x = await load("f1040x");
  if (!x) throw new Error("Missing f1040x template.");
  await assertPinned1040XTemplate(x);
  if (!hasOfficialAcroFormTemplates(input.taxYear)) {
    const supportedYears = SUPPORTED_ACROFORM_YEARS.join(", ");
    const pdf = await createDeterministicPdfDocument(input.taxYear);
    const rendered = await render1040X(x, report, "draft");
    reconcileOfficialPdfFields(input, after, { form1040X: { report, fields: rendered.readback } });
    const amendment = await loadDeterministicPdfDocument(rendered.bytes, input.taxYear);
    await appendDocumentPages(pdf, amendment, amendment.getPageIndices(), { flatten: false, fieldPrefix: "f1040x" });
    const forms = ["f1040x"];
    const removedForms: OfficialIrsFormKey[] = [];
    const templateNotice = `Full multi-form amendment packets with official Form 1040 and supporting schedules are only available for tax years ${supportedYears}. This ${input.taxYear} packet contains only the standalone Form 1040-X draft and attachment checklist.`;
    const manualSteps = [
      templateNotice,
      `Attach your separately prepared ${input.taxYear} corrected Form 1040 and any changed ${input.taxYear} schedules. Do not attach ${supportedYears} forms to a ${input.taxYear} amendment.`,
      "Verify the original or latest adjusted return, notices, prior payments and overpayment against Form 1040-X.",
      "Not ready to file until reviewed, completed and signed. Complete names, SSNs, address, dependents, tax method and credit sources.",
      "Replace the Part II draft prompt with your specific reasons for each change. Verify all checkboxes and totals.",
      "Attach required external documents such as corrected W-2/W-2c or 1099-R with withholding. Do not send the original return.",
      "Verify the line 20 balance due or line 22 refund. Follow current 1040-X instructions for payment and any voucher requirements; no voucher is generated.",
      "Sign and date Form 1040-X manually for paper filing. Both spouses must sign a joint amendment. Verify the filing address and deadline.",
      "Remove this checklist. Review any separate state amendments and keep copies.",
    ];
    const warnings = [...report.warnings, ...rendered.warnings, templateNotice];
    const diagnostics = [...rendered.diagnostics];
    if (diagnostics.length) warnings.push("Review Form 1040-X for field display or truncation issues.");
    await checklist(pdf, report.taxYear, [`Included forms: ${forms.join(", ")}.`, ...manualSteps]);
    const statePackets: GeneratedStateAmendmentPacket[] = await buildStateAmendmentPackets({
      input,
      before,
      after,
      report,
      loadTemplate: async () => undefined,
    });
    return {
      pdf: await pdf.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }),
      forms,
      removedForms,
      manualSteps,
      warnings,
      diagnostics,
      report,
      pageCount: pdf.getPageCount(),
      statePackets,
    };
  }
  const previous = await prepare(baseline, before, load);
  const current = await prepare(input, after, load);
  const built = await assembleOfficialIrsDocument(input, after, current.templates, {
    plan: current.plan,
    strict: true,
    includeForms: true,
    includeStates: false,
  });
  const readiness = packetReadiness(input, after, {
    attachedForms: built.attachedForms,
    fieldCounts: built.fieldCounts,
    manualSteps: built.manualSteps,
    reasons: current.plan.reasons,
  });
  if (readiness.status !== "ready") throw new Error("Amendment export blocked.");
  const changed = FEDERAL_ATTACHMENT_ORDER.filter(
    (k) => current.identities.has(k) && current.identities.get(k) !== previous.identities.get(k),
  );
  const removedForms = FEDERAL_ATTACHMENT_ORDER.filter((k) => previous.identities.has(k) && !current.identities.has(k));
  const pdf = await createDeterministicPdfDocument(input.taxYear);
  const rendered = await render1040X(x, report, "packet");
  reconcileOfficialPdfFields(input, after, { form1040X: { report, fields: rendered.readback } });
  const amendment = await loadDeterministicPdfDocument(rendered.bytes, input.taxYear);
  await appendDocumentPages(pdf, amendment, amendment.getPageIndices(), { flatten: false, fieldPrefix: "f1040x" });
  const forms = ["f1040x", "f1040", ...changed];
  const included: OfficialIrsFormKey[] = ["f1040", ...changed];
  await included.reduce(async (previousPage, key) => {
    await previousPage;
    const bytes = built.forms[key];
    if (!bytes) throw new Error(`Missing corrected ${key}.`);
    const doc = await loadDeterministicPdfDocument(bytes, input.taxYear);
    const appendOptions = current.prefixedForms.has(key) ? { flatten: false } : { flatten: false, fieldPrefix: key };
    await appendDocumentPages(pdf, doc, doc.getPageIndices(), appendOptions);
  }, Promise.resolve());
  const continuationReminders = changed.flatMap((key) => {
    const label = current.continuationForms.get(key);
    return label
      ? [`Review the attached itemized continuation statement for ${label} behind the aggregated rows; do not count the totals twice.`]
      : [];
  });
  const manualSteps = [
    "Verify the original or latest adjusted return, notices, prior payments and overpayment against Form 1040-X.",
    "Not ready to file until reviewed, completed and signed. Complete names, SSNs, address, dependents, tax method and credit sources.",
    "Replace the Part II draft prompt with your specific reasons for each change, including removed forms. Verify all checkboxes and totals.",
    "Review the corrected Form 1040 and changed schedules against the actual filed copies. Supply any missing forms and details not generated here.",
    "Attach required external documents such as corrected W-2/W-2c or 1099-R with withholding. Include required statements in attachment sequence order. Do not send the original return.",
    "Verify the line 20 balance due or line 22 refund. Follow current 1040-X instructions for payment and any voucher requirements; no voucher is generated. Enclose, do not staple, a mailed check.",
    ...continuationReminders,
    "Sign and date Form 1040-X manually for paper filing. Both spouses must sign a joint amendment. Verify the filing address and deadline.",
    "Remove this checklist. Review any separate state amendments and keep copies.",
    ...(removedForms.length
      ? [
          `Previously present, no corrected copy included: ${removedForms.join(", ")}. Review whether a separate explanation or supporting statement is needed.`,
        ]
      : []),
  ];
  const warnings = [
    ...report.warnings,
    ...rendered.warnings,
    "Unstamped forms still require manual completion, supporting attachments, review and signatures before filing.",
  ];
  const diagnostics = [...rendered.diagnostics, ...built.diagnostics];
  if (diagnostics.length) warnings.push("Review the corrected forms for field display or truncation issues.");
  const extra = readiness.manualSteps.filter((s) => s.code !== "ATTACHED_FORMS_IDENTITY").map((s) => s.message);
  await checklist(pdf, report.taxYear, [
    `Included forms: ${forms.join(", ")}.`,
    ...manualSteps,
    ...new Set(extra),
    ...built.warnings.filter((w) => !w.startsWith("Enter the name") && !extra.includes(w) && !w.includes("no capital lots")),
  ]);
  const statePackets: GeneratedStateAmendmentPacket[] = await buildStateAmendmentPackets({
    input,
    before,
    after,
    report,
    loadTemplate: load,
  });
  return {
    pdf: await pdf.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false }),
    forms,
    removedForms,
    manualSteps,
    warnings,
    diagnostics,
    report,
    pageCount: pdf.getPageCount(),
    statePackets,
  };
}

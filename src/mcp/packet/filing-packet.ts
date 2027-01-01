import { lstatSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { shouldAttachScheduleB } from "../../export/federal/f1040sb-fields.js";
import {
  buildFilingPlan,
  CORE_IRS_FORM_KEYS,
  evaluateExportReadiness,
  type FilingPacketTemplateLoaders,
  generateForm8949Pdf,
  generateValidatedFilingPacket,
  hasOfficialAcroFormTemplates,
  MFS_SPOUSE_HAND_FILL_FIELD,
  type OfficialIrsTemplates,
  renderFullFilingPacketPdf,
  type StatePdfExportSummary,
  shouldAttachForm8949,
} from "../../export/index.js";
import { extractPdfPages } from "../../export/pdf/pdf-merge.js";
import { isRecord } from "../../tax/core/guards.js";
import { calculateReturn } from "../../tax/engine.js";
import { SCHEDULE_8812_IDENTITY } from "../../tax/index.js";
import { summarizeMultiStateReturns } from "../../tax/states/client.js";
import { isJointSpouseReturn } from "../../tax/states/joint-spouse.js";
import { validateOutputDir } from "../../workspace/fs-safe.js";
import { findLocalFormsDir, loadLocalTemplate } from "../../workspace/local-templates.js";
import { attachBlockerFieldPaths } from "../core/input-diagnostics.js";
import type { McpToolCallResult } from "../core/protocol.js";
import { toolResult } from "../core/result.js";
import {
  type ExtractionReview,
  extractionReviewManualSteps,
  extractionReviewReasons,
  pendingExtractionReviews,
} from "../core/review-queue.js";
import {
  type ComplexityLimits,
  collectCallerLabels,
  createDiagnosticSanitizer,
  exceedsComplexityLimits,
  sanitizeDiagnostics,
  sanitizeIssues,
} from "../core/sanitize.js";
import { parseTaxInput } from "../core/tools.js";
import { applyFilerToFederalPacket, applyFilerToFederalPacketWithForm8949 } from "../filer/fields.js";
import { type FilerIdentity, parseFiler } from "../filer/input.js";
import { commitWrittenFiles, rollbackWrittenFiles, sanitizePacketError, type WrittenFile, writePdfExclusive } from "../io/local-fs.js";
import { buildCoverChecklistPdf, buildCoverStateOutputs } from "./cover-checklist.js";
import { writeStatePackets } from "./states.js";
import { isTemplateFailureError, LocalTemplateError, templateErrorMessage, wrapTemplateLoad } from "./template-error.js";
import { parseVoucherOptions, writeVoucherPackets } from "./vouchers.js";

export { LOCAL_FILING_PACKET_TOOL } from "./states.js";

const CORE_ATTACHABLE_FORMS = ["f1040sb", "f1040sd", "f1040s8", "f8949"] as const;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");

export function findTemplatesRoot(taxYear: number, rootDir = REPO_ROOT): string | null {
  return findLocalFormsDir(rootDir, taxYear);
}

const SAFE_TEMPLATE_KEY = /^[A-Za-z0-9_-]+$/;

function createLocalFilingPacketTemplateLoaders(): FilingPacketTemplateLoaders {
  const loadLocal = async (taxYear: number, key: string, state: boolean): Promise<Uint8Array | undefined> => {
    if (!SAFE_TEMPLATE_KEY.test(key)) return undefined;
    return loadLocalTemplate(REPO_ROOT, taxYear, key, state);
  };
  return {
    loadIrsTemplate: (key, taxYear) => loadLocal(taxYear, key, false),
    loadSupportingTemplate: (key, taxYear) => loadLocal(taxYear, key, false),
    loadStateTemplate: (key, taxYear) => loadLocal(taxYear, key, true),
  };
}

export async function renderLocalFilingPacketPdf(
  rawInput: unknown,
  limits?: ComplexityLimits,
  extractionReviews: readonly ExtractionReview[] = [],
): Promise<{ ok: true; pdf: Uint8Array } | { ok: false; error: string }> {
  const parsed = parseTaxInput(rawInput, limits);
  if (!parsed.ok) return { ok: false, error: "Invalid TaxReturnInput: return cannot be rendered as a filing packet." };
  if (extractionReviews.length > 0) {
    const result = calculateReturn(parsed.data);
    const gate = evaluateExportReadiness(parsed.data, result, {
      additionalReasons: extractionReviewReasons(extractionReviews),
      manualSteps: extractionReviewManualSteps(extractionReviews),
      parsedInput: parsed.data,
    });
    if (!gate.ok) {
      return {
        ok: false,
        error: result.invariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.",
      };
    }
  }
  try {
    const rendered = await renderFullFilingPacketPdf(parsed.data, createLocalFilingPacketTemplateLoaders());
    if (!rendered.ok) return { ok: false, error: rendered.message };
    return { ok: true, pdf: rendered.pdf };
  } catch (err) {
    if (err instanceof LocalTemplateError) return { ok: false, error: err.message };
    if (isTemplateFailureError(err)) {
      return { ok: false, error: templateErrorMessage("Official IRS PDF template is missing or corrupt locally.") };
    }
    return { ok: false, error: sanitizePacketError(err) };
  }
}

export async function dispatchLocalFilingPacket(rawArgs: unknown, limits?: ComplexityLimits): Promise<McpToolCallResult> {
  if (exceedsComplexityLimits(rawArgs, limits)) {
    return toolResult({ error: "Input exceeds maximum allowed length or complexity limits." }, true);
  }
  if (!isRecord(rawArgs)) return toolResult({ error: "Invalid params: expected object." }, true);

  const rawLabelSet = new Set<string>();
  collectCallerLabels(rawArgs.input, rawLabelSet);
  const rawLabels = [...rawLabelSet].sort((a, b) => b.length - a.length);
  const parsed = parseTaxInput(rawArgs.input, limits);
  if (!parsed.ok) {
    return toolResult({ error: "Invalid TaxReturnInput", issues: sanitizeIssues(parsed.issues, rawLabels) }, true);
  }

  const filerParse = parseFiler(rawArgs.filer);
  if (!filerParse.ok) return toolResult({ error: filerParse.error }, true);
  const filer: FilerIdentity | undefined = filerParse.filer;
  if (filer) {
    if (isJointSpouseReturn(parsed.data) && !filer.spouse) {
      return toolResult(
        { error: "Invalid filer: spouseFirstName, spouseLastName, and spouseSsn are required for a joint (mfj) return." },
        true,
      );
    }
    if (filer.spouse && !isJointSpouseReturn(parsed.data) && parsed.data.filingStatus !== "mfs") {
      return toolResult({ error: "Invalid filer: spouse fields cannot be provided for a non-joint return." }, true);
    }
  }

  if (rawArgs.flatten !== undefined && typeof rawArgs.flatten !== "boolean") {
    return toolResult({ error: "Invalid flatten: must be a boolean." }, true);
  }
  if (rawArgs.overwrite !== undefined && typeof rawArgs.overwrite !== "boolean") {
    return toolResult({ error: "Invalid overwrite: must be a boolean." }, true);
  }
  if (rawArgs.includeState !== undefined && typeof rawArgs.includeState !== "boolean") {
    return toolResult({ error: "Invalid includeState: must be a boolean." }, true);
  }
  const voucherOptions = parseVoucherOptions(rawArgs);
  if (!voucherOptions.ok) return toolResult({ error: voucherOptions.error }, true);

  const dirCheck = validateOutputDir(rawArgs.outputDir);
  if (!dirCheck.ok) return toolResult({ error: dirCheck.error }, true);

  const input = parsed.data;
  const labelSet = new Set<string>();
  collectCallerLabels(input, labelSet);
  const sanitize = createDiagnosticSanitizer([...labelSet].sort((a, b) => b.length - a.length));

  const result = calculateReturn(input);
  const gate = evaluateExportReadiness(input, result, {
    additionalReasons: extractionReviewReasons(pendingExtractionReviews(rawArgs.input, input)),
    parsedInput: input,
  });
  if (result.invariants.length > 0 || !gate.ok) {
    return toolResult(
      {
        error: result.invariants.length > 0 ? "Export blocked: unresolved tax invariants." : "Export blocked: return is not filing-ready.",
        status: gate.readiness.status,
        reasons: attachBlockerFieldPaths(sanitizeDiagnostics(gate.readiness.reasons, sanitize)),
        invariants: sanitizeDiagnostics(result.invariants, sanitize),
      },
      true,
    );
  }

  const hasOfficialTemplates = hasOfficialAcroFormTemplates(input.taxYear);
  const templatesRoot = hasOfficialTemplates ? findTemplatesRoot(input.taxYear) : null;
  if (hasOfficialTemplates && !templatesRoot) {
    return toolResult({ error: `Official IRS templates not found locally for ${input.taxYear}. Run make fetch-forms.` }, true);
  }

  const flatten = rawArgs.flatten === true;
  const overwrite = rawArgs.overwrite === true;
  const includeState = rawArgs.includeState !== false;
  const identityPrefilled = hasOfficialTemplates && filer !== undefined;

  const writtenFiles: WrittenFile[] = [];
  try {
    const officialTemplates: OfficialIrsTemplates = {};
    if (templatesRoot !== null) {
      for (const key of CORE_IRS_FORM_KEYS) {
        if (key === "f1040sb" && !shouldAttachScheduleB(input, result)) continue;
        const bytes = await wrapTemplateLoad(() => loadLocalTemplate(REPO_ROOT, input.taxYear, key), key);
        if (bytes) officialTemplates[key] = bytes;
      }
    }
    const federalPacket =
      templatesRoot !== null
        ? await generateValidatedFilingPacket(result, {
            input,
            officialTemplates,
            loadSupportingTemplate: (key) => wrapTemplateLoad(() => loadLocalTemplate(REPO_ROOT, input.taxYear, key), key),
            flatten: filer ? false : flatten,
            identityPrefilled,
            includeTransferSheet: false,
            includeStates: false,
            strict: true,
          })
        : await generateValidatedFilingPacket(result, { input, includeStates: false, strict: true });
    const hasMissingTemplate =
      templatesRoot !== null &&
      (federalPacket.missingTemplates.length > 0 || federalPacket.diagnostics.some((diagnostic) => diagnostic.code === "missing_field"));
    if (federalPacket.readiness.status !== "ready" || federalPacket.pdf.byteLength === 0 || hasMissingTemplate) {
      return toolResult(
        {
          error: hasMissingTemplate
            ? "Export blocked: required IRS PDF template is missing locally. Run make fetch-forms."
            : "Export blocked: generated federal packet fell back to draft and is not filing-ready.",
          status: federalPacket.readiness.status,
          reasons: attachBlockerFieldPaths(sanitizeDiagnostics(federalPacket.readiness.reasons, sanitize)),
        },
        true,
      );
    }

    const plan = buildFilingPlan(input, result);
    const recheck = validateOutputDir(dirCheck.dir);
    if (!recheck.ok) return toolResult({ error: recheck.error }, true);
    await mkdir(recheck.dir, { recursive: true, mode: 0o700 });
    const dirStat = lstatSync(recheck.dir);
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) {
      return toolResult({ error: "Invalid outputDir: target is not a real directory." }, true);
    }

    const files: Array<{ kind: string; path: string; bytes: number; isOfficialForm: boolean }> = [];
    const packetWarnings: string[] = [];
    const hasForm8949 = shouldAttachForm8949(input, result);
    const form8949PageIndices =
      hasOfficialTemplates && hasForm8949 && federalPacket.readiness.manualSteps.length === 0
        ? federalPacket.form8949PageIndices
        : undefined;
    let reusableForm8949Bytes: Uint8Array | undefined;
    let federalBytes: Uint8Array;
    if (filer && form8949PageIndices) {
      const applied = await applyFilerToFederalPacketWithForm8949(federalPacket.pdf, filer, flatten, input, result, {
        pageIndices: form8949PageIndices,
        taxYear: input.taxYear,
      });
      federalBytes = applied.federalBytes;
      reusableForm8949Bytes = applied.form8949Bytes;
    } else {
      federalBytes =
        hasOfficialTemplates && filer
          ? await applyFilerToFederalPacket(federalPacket.pdf, filer, flatten, input, result)
          : federalPacket.pdf;
    }
    const federalFilename = hasOfficialTemplates ? "01-federal-1040-packet.pdf" : "01-federal-transfer-sheet-DO-NOT-MAIL.pdf";
    const federalPath = join(dirCheck.dir, federalFilename);
    writePdfExclusive(federalPath, federalBytes, writtenFiles, overwrite);
    files.push({ kind: "federal_packet", path: federalPath, bytes: federalBytes.byteLength, isOfficialForm: hasOfficialTemplates });

    if (!hasOfficialTemplates) {
      packetWarnings.push(
        `Official IRS AcroForm templates are not available for tax year ${input.taxYear}; exported ${federalFilename} as a transfer sheet only (do not mail to the IRS).`,
      );
      if (hasForm8949) {
        packetWarnings.push(
          `Standalone official Form 8949 PDF skipped for tax year ${input.taxYear} because official IRS AcroForm templates are unavailable.`,
        );
      }
    } else if (hasForm8949) {
      const template8949 = officialTemplates.f8949;
      let form8949Bytes: Uint8Array;
      if (reusableForm8949Bytes) {
        form8949Bytes = reusableForm8949Bytes;
      } else if (!filer && form8949PageIndices) {
        form8949Bytes = await extractPdfPages(federalPacket.pdf, form8949PageIndices, input.taxYear, flatten);
      } else {
        if (!template8949) {
          throw new LocalTemplateError("Export blocked: required IRS PDF template (f8949) is missing locally. Run make fetch-forms.");
        }
        const raw8949 = await generateForm8949Pdf(input, result, template8949, { flatten: filer ? false : flatten, strict: true });
        form8949Bytes = filer ? await applyFilerToFederalPacket(raw8949, filer, flatten, input, result) : raw8949;
      }
      const form8949Path = join(dirCheck.dir, "03-form-8949-freetaxusa.pdf");
      writePdfExclusive(form8949Path, form8949Bytes, writtenFiles, overwrite);
      files.push({ kind: "form_8949_attachment", path: form8949Path, bytes: form8949Bytes.byteLength, isOfficialForm: true });
    }

    const { summary: vouchers, voucherWarnings } = await writeVoucherPackets({
      input,
      result,
      templatesRoot,
      repoRoot: REPO_ROOT,
      filer,
      flatten,
      outputDir: dirCheck.dir,
      overwrite,
      writtenFiles,
      files,
      options: voucherOptions.options,
    });

    let stateExports: Array<StatePdfExportSummary & { isOfficialForm: boolean }> = [];
    let unfilledStatePii: string[] = [];
    let stateWarnings: string[] = [];
    let stateWarningsByCode: Record<string, string[]> = {};
    if (includeState) {
      ({ stateExports, unfilledStatePii, stateWarnings, stateWarningsByCode } = await writeStatePackets({
        input,
        result,
        templatesRoot,
        repoRoot: REPO_ROOT,
        filer,
        flatten,
        outputDir: dirCheck.dir,
        overwrite,
        writtenFiles,
        files,
      }));
    }

    const coverStates = buildCoverStateOutputs(stateExports, result.stateReturns, result.state, stateWarningsByCode);
    const attachedForms = hasOfficialTemplates
      ? ["f1040", ...CORE_ATTACHABLE_FORMS.filter((key) => key in federalPacket.fieldCounts), ...federalPacket.attachedForms]
      : [];
    const voucherFiles = files
      .filter((f) => f.kind === "form_1040v_voucher" || f.kind === "form_4868_extension" || f.kind === "form_1040es_quarterly")
      .map((f) => basename(f.path));
    const missingMfsSpouse = input.filingStatus === "mfs" && !filer?.spouse;
    const multiStateSummary =
      includeState && result.stateReturns && result.stateReturns.length > 1 ? summarizeMultiStateReturns(result.stateReturns) : undefined;
    const coverBytes = await buildCoverChecklistPdf(input.taxYear, plan, coverStates, {
      filerProvided: identityPrefilled,
      missingMfsSpouse,
      stateHandFillPiiFields: unfilledStatePii,
      attachedForms,
      voucherFiles,
      ...(multiStateSummary ? { multiStateSummary } : {}),
    });
    const coverPath = join(dirCheck.dir, "00-cover-checklist.pdf");
    writePdfExclusive(coverPath, coverBytes, writtenFiles, overwrite);
    files.unshift({ kind: "cover_checklist", path: coverPath, bytes: coverBytes.byteLength, isOfficialForm: false });
    const hasWorksheet = stateExports.some((s) => !s.isOfficialForm);
    const warnings = [
      ...new Set([
        ...packetWarnings,
        ...federalPacket.warnings.filter((warning) => !(identityPrefilled && warning === SCHEDULE_8812_IDENTITY.message)),
        ...federalPacket.readiness.manualSteps
          .filter((step) => !(identityPrefilled && step.code === "SCHEDULE_8812_IDENTITY"))
          .map((step) => step.message),
        ...voucherWarnings,
        ...stateWarnings,
      ]),
    ];
    const handFillPiiFields = identityPrefilled
      ? [
          ...plan.paperPacket.handFillPiiFields.filter(
            (field) =>
              /signature/i.test(field) ||
              (!filer?.bank && /bank routing/i.test(field)) ||
              (missingMfsSpouse && field === MFS_SPOUSE_HAND_FILL_FIELD),
          ),
          ...unfilledStatePii,
        ]
      : [...plan.paperPacket.handFillPiiFields];
    commitWrittenFiles(writtenFiles);
    return toolResult({
      outputDir: dirCheck.dir,
      files,
      attachedForms,
      identityPrefilled,
      vouchers,
      stateExports,
      mailingAddress: plan.paperPacket.irsMailingAddress,
      directPayUrl: plan.paperPacket.directPayUrl,
      requiredAttachments: plan.paperPacket.requiredAttachments,
      handFillPiiFields,
      ...(warnings.length > 0 ? { warnings } : {}),
      ...(hasWorksheet
        ? {
            worksheetNotice:
              "One or more state outputs are calculation worksheets (02-state-<CODE>-worksheet-DO-NOT-MAIL.pdf) with isOfficialForm: false. They are NOT mail-ready: transcribe amounts onto the official state form or file via the state's portal.",
          }
        : {}),
    });
  } catch (err) {
    rollbackWrittenFiles(writtenFiles);
    if (err instanceof LocalTemplateError) return toolResult({ error: err.message }, true);
    if (isTemplateFailureError(err)) {
      return toolResult({ error: templateErrorMessage("Official IRS PDF template is missing or corrupt locally.") }, true);
    }
    return toolResult({ error: sanitizePacketError(err) }, true);
  }
}

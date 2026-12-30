import { join } from "node:path";
import { type PDFDocument, PDFTextField } from "pdf-lib";
import {
  appendDocumentPages,
  appendStateWorksheetPages,
  buildStateFallbackNotice,
  fillStatePlanSpecs,
  type OfficialStateTemplates,
  planStatePdfExports,
  type StatePdfExportSummary,
  StateSharedFieldUnsafeError,
} from "../../export/index.js";
import { createDeterministicPdfDocument } from "../../export/pdf/pdf-metadata.js";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { loadLocalTemplate, readLocalPdfTemplate } from "../../workspace/local-templates.js";
import { INTENT_SCHEMA_PROPERTY } from "../core/intent.js";
import type { McpToolDefinition } from "../core/protocol.js";
import { COMPACT_TAX_INPUT_PROPERTY } from "../core/tool-schemas.js";
import { applyFilerToStateDocument } from "../filer/fields.js";
import type { FilerIdentity } from "../filer/input.js";
import { writePdfExclusive } from "../io/local-fs.js";
import { wrapTemplateLoad } from "./template-error.js";

export interface StatePacketFile {
  kind: string;
  path: string;
  bytes: number;
  isOfficialForm: boolean;
}

function applyCreditScheduleFiler(doc: PDFDocument, key: string, filer: FilerIdentity, isJoint: boolean): number {
  const fullName =
    isJoint && filer.spouse
      ? `${filer.primary.first} ${filer.primary.last} & ${filer.spouse.first} ${filer.spouse.last}`
      : `${filer.primary.first} ${filer.primary.last}`;
  const formattedSsn = `${filer.primary.ssn.slice(0, 3)}-${filer.primary.ssn.slice(3, 5)}-${filer.primary.ssn.slice(5)}`;
  const pairs: ReadonlyArray<readonly [string, string]> =
    key === "ca_540_s"
      ? [
          ["540 Shedule S Form 1001", fullName],
          ["540 Shedule S Form 1002", formattedSsn],
        ]
      : key === "ny_it112r"
        ? [
            ["firstname", fullName.slice(0, 60)],
            ["ss", filer.primary.ssn],
          ]
        : [];
  if (pairs.length === 0) return 0;
  const form = doc.getForm();
  let filled = 0;
  for (const [fieldName, value] of pairs) {
    const field = form.getFieldMaybe(fieldName);
    if (field instanceof PDFTextField) {
      field.setText(value);
      filled += 1;
    }
  }
  return filled;
}

export const LOCAL_FILING_PACKET_TOOL: McpToolDefinition = {
  name: "taxharness_filing_packet",
  title: "Paper filing packet",
  description: "Write 1040/state/voucher/checklist PDFs; filer unstored",
  inputSchema: {
    type: "object",
    properties: {
      input: COMPACT_TAX_INPUT_PROPERTY,
      outputDir: { type: "string" },
      filer: {
        type: "object",
        properties: {
          firstName: { type: "string" },
          lastName: { type: "string" },
          ssn: { type: "string" },
          spouseFirstName: { type: "string" },
          spouseLastName: { type: "string" },
          spouseSsn: { type: "string" },
          streetAddress: { type: "string" },
          apt: { type: "string" },
          city: { type: "string" },
          state: { type: "string" },
          zip: { type: "string" },
          routingNumber: { type: "string" },
          accountNumber: { type: "string" },
          accountType: { type: "string", enum: ["checking", "savings"] },
        },
        required: ["firstName", "lastName", "ssn", "streetAddress", "city", "state", "zip"],
        additionalProperties: false,
      },
      includeState: { type: "boolean" },
      includeVouchers: { type: "boolean" },
      includeExtension4868: { type: "boolean" },
      amountPayingCents: { type: "integer", minimum: 0 },
      flatten: { type: "boolean" },
      intent: INTENT_SCHEMA_PROPERTY,
    },
    required: ["input", "outputDir"],
    additionalProperties: false,
  },
  outputSchema: {
    type: "object",
    properties: {
      outputDir: { type: "string" },
      files: { type: "array" },
      attachedForms: { type: "array" },
      stateExports: { type: "array" },
      mailingAddress: { type: "object" },
      directPayUrl: { type: "string" },
      vouchers: { type: "object" },
    },
  },
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
};

export async function writeStatePackets(args: {
  input: TaxReturnInput;
  result: TaxCalculationResult;
  templatesRoot: string | null;
  repoRoot?: string;
  filer: FilerIdentity | undefined;
  flatten: boolean;
  outputDir: string;
  writtenPaths: string[];
  files: StatePacketFile[];
}): Promise<{
  stateExports: Array<StatePdfExportSummary & { isOfficialForm: boolean }>;
  unfilledStatePii: string[];
  stateWarnings: string[];
  stateWarningsByCode: Record<string, string[]>;
}> {
  const { input, result, templatesRoot, filer, flatten, outputDir, writtenPaths, files } = args;
  const stateExports: Array<StatePdfExportSummary & { isOfficialForm: boolean }> = [];
  const unfilledStatePii: string[] = [];
  const stateWarnings: string[] = [];
  const stateWarningsByCode: Record<string, string[]> = {};
  const seenStateWarnings = new Set<string>();
  const statePlans = planStatePdfExports(input, result);
  for (const statePlan of statePlans) {
    const stateDoc = await createDeterministicPdfDocument(input.taxYear);
    const loadedTemplates: OfficialStateTemplates = {};
    if (templatesRoot !== null) {
      for (const spec of statePlan.specs) {
        const bytes = await wrapTemplateLoad(
          () =>
            args.repoRoot
              ? loadLocalTemplate(args.repoRoot, input.taxYear, spec.key, true)
              : readLocalPdfTemplate(join(templatesRoot, "states", `${spec.key}.pdf`)),
          spec.key,
        );
        if (bytes) loadedTemplates[spec.key] = bytes;
      }
    }
    const hasOfficialSpecs = statePlan.tier === "official" && statePlan.specs.length > 0;
    const requiredSpecs = statePlan.specs.filter((spec) => !spec.optionalSchedule);
    const allAvailable = templatesRoot !== null && hasOfficialSpecs && requiredSpecs.every((spec) => Boolean(loadedTemplates[spec.key]));
    let unmappedFields: string[] = [];
    let runtimeFallback: { reason: string; code: StatePdfExportSummary["fallbackCode"] } | undefined;
    let usedOfficial = false;
    if (allAvailable) {
      try {
        const { entries, unmappedFields: missing } = await fillStatePlanSpecs(statePlan, input, result, loadedTemplates, {
          includeForms: false,
          flatten: filer ? false : flatten,
          strict: true,
        });
        unmappedFields = missing;
        if (unmappedFields.length === 0) {
          const stateWarningSet = new Set<string>();
          let mfsSpouseFilled = false;
          for (const entry of entries) {
            for (const warning of entry.warnings) {
              if (warning.trim().length > 0) stateWarningSet.add(warning.trim());
            }
            if (filer) {
              const isJoint = input.filingStatus === "mfj" && input.qualifyingSurvivingSpouse !== true;
              const creditScheduleFilled = applyCreditScheduleFiler(entry.doc, entry.key, filer, isJoint);
              if (creditScheduleFilled === 0) {
                const { filledFields, mfsSpouseStatus } = applyFilerToStateDocument(
                  entry.doc,
                  entry.key,
                  filer,
                  isJoint,
                  input.filingStatus,
                  input.taxYear,
                );
                if (mfsSpouseStatus === "filled") mfsSpouseFilled = true;
                if (filledFields === 0)
                  unfilledStatePii.push(`Hand-fill Name, SSN, and mailing address on ${statePlan.formName} (${statePlan.code})`);
              }
              entry.doc.getForm().updateFieldAppearances();
              if (flatten) entry.doc.getForm().flatten();
            }
            await appendDocumentPages(stateDoc, entry.doc, entry.doc.getPageIndices(), { flatten, fieldPrefix: entry.key });
          }
          if (filer && input.filingStatus === "mfs" && (!filer.spouse || !mfsSpouseFilled)) {
            unfilledStatePii.push(`Hand-fill spouse name and SSN on ${statePlan.formName} (${statePlan.code})`);
          }
          usedOfficial = true;
          if (stateWarningSet.size > 0) stateWarningsByCode[statePlan.code] = [...stateWarningSet];
          for (const warning of stateWarningSet) {
            if (seenStateWarnings.has(warning)) continue;
            seenStateWarnings.add(warning);
            stateWarnings.push(warning);
          }
          stateExports.push({
            code: statePlan.code,
            tier: "official",
            formName: statePlan.formName,
            templateKeys: entries.map((entry) => entry.key),
            isOfficialForm: true,
          });
        }
      } catch (error) {
        if (error instanceof StateSharedFieldUnsafeError) {
          runtimeFallback = { reason: error.message, code: error.code };
        } else {
          throw error;
        }
      }
    }
    if (!usedOfficial) {
      const fallbackReason = runtimeFallback?.reason ?? statePlan.acroformUnavailableReason;
      const fallbackCode = runtimeFallback?.code ?? statePlan.acroformUnavailableCode;
      const notice = runtimeFallback?.reason ?? buildStateFallbackNotice(statePlan, hasOfficialSpecs, unmappedFields);
      await appendStateWorksheetPages(stateDoc, result, statePlan, notice, input);
      stateExports.push({
        code: statePlan.code,
        tier: "worksheet",
        formName: statePlan.formName,
        templateKeys: [],
        isOfficialForm: false,
        ...(hasOfficialSpecs || fallbackReason ? { fallback: true } : {}),
        ...(fallbackReason ? { fallbackReason } : {}),
        ...(fallbackCode ? { fallbackCode } : {}),
      });
    }
    const stateBytes = await stateDoc.save();
    const stateFilename = usedOfficial ? `02-state-${statePlan.code}-packet.pdf` : `02-state-${statePlan.code}-worksheet-DO-NOT-MAIL.pdf`;
    const statePath = join(outputDir, stateFilename);
    writePdfExclusive(statePath, stateBytes, writtenPaths);
    files.push({
      kind: usedOfficial ? "state_packet" : "state_worksheet",
      path: statePath,
      bytes: stateBytes.byteLength,
      isOfficialForm: usedOfficial,
    });
  }
  return { stateExports, unfilledStatePii, stateWarnings, stateWarningsByCode };
}

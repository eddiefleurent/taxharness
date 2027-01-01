import { type PDFDocument, StandardFonts } from "pdf-lib";
import type { TaxReturnInput } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import type { AmendmentReport, StateAmendmentReport } from "../../tax/index.js";
import type { StateReturnResult } from "../../tax/states/client.js";
import { hasOfficialAcroFormTemplates, SUPPORTED_ACROFORM_YEARS } from "../acroform-years.js";
import {
  STATE_AMENDMENT_REGISTRY,
  type StateAmendmentFilingMode,
  stateAmendmentFormName,
  stateAmendmentRuleFor,
} from "../filing-plan-state-amendments.js";
import { appendDocumentPages, fillTemplateDocument, type PdfFillDiagnostic, UNYIELDING_PDF_SAVE } from "../pdf/pdf-merge.js";
import { createDeterministicPdfDocument } from "../pdf/pdf-metadata.js";
import { assertMergedPageLimit } from "../pdf/pdf-packet-limits.js";
import type { StateAmendmentFieldInput } from "../states/state-field-map-kit.js";
import { sha256Hex } from "../workpaper/workpaper-bundle.js";
import {
  CA_540_AMENDED_CHECKBOX,
  CA_SCHX_FIELDS,
  IL_1040X_FIELDS,
  mapCa540AmendedFields,
  mapCaSchXFields,
  mapIl1040XFields,
} from "./state-amendment-ca-il-maps.js";
import { mapNj1040XFields, NJ_1040X_FIELDS } from "./state-amendment-nj-map.js";
import { mapNyIt201XFields, NY_IT201X_FIELDS } from "./state-amendment-ny-nj-maps.js";
import { buildOneSidedStateAmendmentPacket, type GeneratedStateAmendmentPacket } from "./state-amendment-one-sided.js";
import { resolveSelectedAmendmentPages } from "./state-amendment-page-manifests.js";
import { planStateAmendmentEntries } from "./state-amendment-plans.js";
import {
  findBlockingFillDiagnostics,
  NJ_1040X_2025_TEMPLATE_SHA256,
  NJ_1040X_FORM_PAGE_INDICES,
  NY_IT201X_2025_TEMPLATE_SHA256,
  type OfficialAmendedFormEntry,
  RESIDENT_AMENDMENT_LINE_SUMS,
  reconcilePairs,
  reconcileRadioPairs,
  verifyReconciliation,
} from "./state-amendment-verify.js";
import { appendStateAmendmentWorksheetPages, stampDraftOnPages } from "./state-amendment-worksheet-pdf.js";

export { type GeneratedStateAmendmentPacket, NJ_1040X_2025_TEMPLATE_SHA256, NJ_1040X_FORM_PAGE_INDICES, NY_IT201X_2025_TEMPLATE_SHA256 };

export const OFFICIAL_STATE_AMENDMENT_CODES = STATE_AMENDMENT_REGISTRY.filter((rule) => rule.filingMode !== "worksheet_only").map(
  (rule) => rule.code,
);

type StateAmendmentTemplateLoader = (key: string) => Promise<Uint8Array | undefined>;

function stateReturnByCode(result: TaxCalculationResult, code: string): StateReturnResult | undefined {
  const list = result.stateReturns?.length ? result.stateReturns : [result.state];
  return list.find((item) => item.code === code && item.status === "calculated");
}

function amendmentFieldInputFor(stateReport: StateAmendmentReport, report: AmendmentReport): StateAmendmentFieldInput {
  return {
    isAmended: true,
    priorPaidCents: stateReport.settlement?.priorPaidCents ?? 0,
    priorOverpaymentCents: stateReport.settlement?.priorOverpaymentCents ?? 0,
    explanation: report.explanation,
  };
}

function planOfficialStateAmendedForms(args: {
  code: string;
  input: TaxReturnInput;
  beforeState: StateReturnResult;
  before: TaxCalculationResult;
  afterState: StateReturnResult;
  after: TaxCalculationResult;
  stateReport: StateAmendmentReport;
  report: AmendmentReport;
}): { entries: OfficialAmendedFormEntry[]; unsupportedReason?: string } {
  const { code, input, beforeState, before, afterState, after, stateReport, report } = args;
  const formName = stateAmendmentFormName(code, stateReport.residency);
  const rule = stateAmendmentRuleFor(code);
  if (!rule || rule.filingMode === "worksheet_only") return { entries: [] };
  if (!hasOfficialAcroFormTemplates(input.taxYear)) {
    return {
      entries: [],
      unsupportedReason: `Official ${formName} AcroForm templates are only available for tax years ${SUPPORTED_ACROFORM_YEARS.join(", ")}; generated the structured ${input.taxYear} ${code} amendment worksheet instead.`,
    };
  }
  if (stateReport.residency !== "full_year") {
    return {
      entries: [],
      unsupportedReason: `Official ${formName} AcroForm template is unsupported for ${stateReport.residency.replace("_", "-")} filers; generated the structured ${code} amendment worksheet instead.`,
    };
  }
  const amendInput = amendmentFieldInputFor(stateReport, report);
  if (code === "CA") {
    const schX = mapCaSchXFields(afterState, stateReport, report);
    const f540 = mapCa540AmendedFields(input, afterState, after);
    return {
      entries: [
        {
          templateKey: "ca_schx",
          label: "CA Schedule X",
          values: schX,
          pageIndices: [0],
          reconcileFields: [
            [CA_SCHX_FIELDS.amountOwedAmended, schX.text[CA_SCHX_FIELDS.amountOwedAmended] ?? "0"],
            [CA_SCHX_FIELDS.priorOverpayment, schX.text[CA_SCHX_FIELDS.priorOverpayment] ?? "0"],
            [CA_SCHX_FIELDS.priorPaid, schX.text[CA_SCHX_FIELDS.priorPaid] ?? "0"],
            [CA_SCHX_FIELDS.additionalOwed, schX.text[CA_SCHX_FIELDS.additionalOwed] ?? "0"],
            [CA_SCHX_FIELDS.additionalRefund, schX.text[CA_SCHX_FIELDS.additionalRefund] ?? "0"],
          ],
        },
        {
          templateKey: "ca_540",
          label: "CA Form 540 (Amended)",
          values: f540,
          pageIndices: [0, 1, 2, 3, 4, 5],
          reconcileFields: [],
          reconcileCheckboxes: [CA_540_AMENDED_CHECKBOX],
        },
      ],
    };
  }
  if (code === "NY") {
    const values = mapNyIt201XFields(input, afterState, after, stateReport, report);
    const F = NY_IT201X_FIELDS;
    return {
      entries: [
        {
          templateKey: "ny_it201x",
          label: "NY Form IT-201-X",
          values,
          pageIndices: [0, 1, 2, 3, 4, 5],
          expectedTemplateSha256: NY_IT201X_2025_TEMPLATE_SHA256,
          reconcileFields: reconcilePairs(
            values,
            [F.nyTax, F.totalNyTax, F.totalTaxes, F.priorPaid, F.totalPayments, F.priorOverpayment, F.refund, F.amountOwed],
            [F.totalLocalTaxes],
          ),
          reconcileCheckboxes: [F.filingStatus, F.federalItemized, F.dependent, F.amendedFederal, F.deductionType],
        },
      ],
    };
  }
  if (code === "NJ") {
    const values = mapNj1040XFields(input, beforeState, afterState, stateReport, report);
    const F = NJ_1040X_FIELDS;
    return {
      entries: [
        {
          templateKey: "nj_1040x",
          label: "NJ Form NJ-1040X",
          values,
          pageIndices: NJ_1040X_FORM_PAGE_INDICES,
          expectedTemplateSha256: NJ_1040X_2025_TEMPLATE_SHA256,
          reconcileFields: reconcilePairs(values, [
            ...(
              [
                "wages",
                "interest",
                "dividends",
                "business",
                "gains",
                "pension",
                "partnership",
                "sCorp",
                "rents",
                "otherIncome",
                "totalIncome",
                "grossIncome",
                "exemptions",
                "medical",
                "totalDeductions",
                "taxableBeforeProp",
                "propTaxDed",
                "taxable",
                "totalTax",
              ] as const
            ).flatMap((b) => [F[`${b}OrigDollars`], F[`${b}AmendedDollars`]]),
            F.priorPaidOrigDollars,
            F.priorPaidDollars,
            F.priorOverpaymentDollars,
            F.netPaymentsDollars,
            F.amountOwedDollars,
            F.overpaymentDollars,
            F.refundDollars,
          ]),
          reconcileRadios: reconcileRadioPairs(values, [F.filingStatusOrig, F.filingStatusAmended]),
          reconcileLineSums: RESIDENT_AMENDMENT_LINE_SUMS.NJ,
        },
      ],
    };
  }
  if (code === "IL") {
    const values = mapIl1040XFields(input, beforeState, afterState, after, stateReport, report);
    const F = IL_1040X_FIELDS;
    return {
      entries: [
        {
          templateKey: "il_1040x",
          label: "IL Form IL-1040-X",
          values,
          pageIndices: [0, 1],
          reconcileFields: reconcilePairs(
            values,
            [F.residentsTaxCalc, F.incomeTax, F.totalTax, F.priorPaid, F.totalPayments, F.priorOverpayment, F.refund, F.amountOwed],
            [F.ptetCredit, F.eitc, F.childTaxCredit],
          ),
          reconcileCheckboxes: [F.filingStatus],
          reconcileRadios: reconcileRadioPairs(values, [F.filedFederal1040X]),
          reconcileLineSums: RESIDENT_AMENDMENT_LINE_SUMS.IL,
        },
      ],
    };
  }
  const planned = planStateAmendmentEntries({ code, input, beforeState, before, afterState, after, stateReport, report, amendInput });
  if (planned) return { entries: planned };
  return { entries: [] };
}

export async function buildStateAmendmentPackets(args: {
  input: TaxReturnInput;
  before: TaxCalculationResult;
  after: TaxCalculationResult;
  report: AmendmentReport;
  loadTemplate: StateAmendmentTemplateLoader;
}): Promise<GeneratedStateAmendmentPacket[]> {
  const { input, before, after, report, loadTemplate } = args;
  const packets: GeneratedStateAmendmentPacket[] = [];

  for (const stateReport of report.states) {
    if (!stateReport.changed || stateReport.settlement === null) continue;
    const code = stateReport.code;
    if (stateReport.changeKind === "added" || stateReport.changeKind === "removed") {
      packets.push(await buildOneSidedStateAmendmentPacket({ input, after, report, stateReport, changeKind: stateReport.changeKind }));
      continue;
    }
    const beforeState = stateReturnByCode(before, code);
    const afterState = stateReturnByCode(after, code);
    if (!beforeState || !afterState) continue;

    const rule = stateAmendmentRuleFor(code);
    const filingMode: StateAmendmentFilingMode = rule?.filingMode ?? "worksheet_only";
    const formName = stateAmendmentFormName(code, stateReport.residency);
    const filename = `${code.toLowerCase()}-amendment-packet.pdf`;
    const planned = planOfficialStateAmendedForms({ code, input, beforeState, before, afterState, after, stateReport, report });

    const pdf = await createDeterministicPdfDocument(input.taxYear);
    const warnings: string[] = [];
    const diagnostics: PdfFillDiagnostic[] = [];
    let usedOfficial = false;
    let fallback = false;
    let fallbackReason = planned.unsupportedReason;
    const templateKeys: string[] = [];

    if (planned.entries.length > 0) {
      const loadedTemplates = await Promise.all(
        planned.entries.map(async (entry) => ({
          entry,
          bytes: (await loadTemplate(`states/${entry.templateKey}`)) ?? (await loadTemplate(entry.templateKey)),
        })),
      );
      const missingKeys = loadedTemplates.filter((item) => !item.bytes).map((item) => item.entry.templateKey);
      if (missingKeys.length > 0) {
        fallback = true;
        fallbackReason = `Official ${formName} template (${missingKeys.join(", ")}) is unavailable; included the structured ${code} amendment worksheet instead.`;
      } else {
        try {
          const filledDocs: {
            entry: OfficialAmendedFormEntry;
            doc: PDFDocument;
            selectedIndices: number[];
            warnings: string[];
            diagnostics: PdfFillDiagnostic[];
          }[] = [];
          let failureReason: string | undefined;
          for (const { entry, bytes } of loadedTemplates) {
            if (!bytes) continue;
            if (entry.expectedTemplateSha256) {
              const actualSha = sha256Hex(bytes);
              if (actualSha !== entry.expectedTemplateSha256) {
                failureReason = `Official ${formName} template hash mismatch (expected pinned 2025 layout ${entry.expectedTemplateSha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}); included the structured ${code} amendment worksheet instead.`;
                break;
              }
            }
            const filled = await fillTemplateDocument(
              new Uint8Array(bytes),
              entry.label,
              entry.values,
              false,
              false,
              undefined,
              input.taxYear,
            );
            const missingAcro = filled.warnings.filter((w) => w.includes("missing AcroForm"));
            if (missingAcro.length > 0) {
              failureReason = `Official ${formName} template failed AcroForm field binding (${missingAcro.length} unmapped); included the structured ${code} amendment worksheet instead.`;
              break;
            }
            const blockingDiagnostics = findBlockingFillDiagnostics(filled.diagnostics);
            if (blockingDiagnostics.length > 0) {
              failureReason = `Official ${formName} template failed field verification (${blockingDiagnostics.map((d) => `${d.code}:${d.fieldName}`).join(", ")}); included the structured ${code} amendment worksheet instead.`;
              break;
            }
            const resolvedPages = resolveSelectedAmendmentPages(filled.doc, entry);
            if (!resolvedPages.ok) {
              failureReason = `Official ${formName} template page slice failed (${resolvedPages.reason}); included the structured ${code} amendment worksheet instead.`;
              break;
            }
            const mismatch = verifyReconciliation(entry, filled.readback);
            if (mismatch) {
              failureReason = `Official ${formName} reconciliation check failed (${mismatch}); included the structured ${code} amendment worksheet instead.`;
              break;
            }
            filledDocs.push({
              entry,
              doc: filled.doc,
              selectedIndices: resolvedPages.pageIndices,
              warnings: filled.warnings,
              diagnostics: filled.diagnostics,
            });
          }
          if (failureReason) {
            fallback = true;
            fallbackReason = failureReason;
          } else {
            for (const item of filledDocs) {
              const font = await item.doc.embedFont(StandardFonts.HelveticaBold);
              const selectedIndices = [...item.selectedIndices];
              const allPages = item.doc.getPages();
              const selectedPages = selectedIndices.map((idx) => allPages[idx]).filter((p): p is NonNullable<typeof p> => p !== undefined);
              stampDraftOnPages(selectedPages, font);
              await appendDocumentPages(pdf, item.doc, selectedIndices, { flatten: false, fieldPrefix: item.entry.templateKey });
              assertMergedPageLimit(pdf.getPageCount());
              templateKeys.push(item.entry.templateKey);
              warnings.push(...item.warnings);
              diagnostics.push(...item.diagnostics);
            }
            usedOfficial = true;
          }
        } catch {
          fallback = true;
          fallbackReason = `Official ${formName} template could not be filled cleanly; included the structured ${code} amendment worksheet instead.`;
        }
      }
    } else if (planned.unsupportedReason) {
      fallback = true;
    }

    const nonFileableNotice = usedOfficial
      ? undefined
      : fallbackReason
        ? `NOT A FILEABLE TAX FORM: ${fallbackReason}`
        : `NOT A FILEABLE TAX FORM: ${formName} does not have a bundled fillable amended PDF template; transfer these ${code} figures to the official ${formName} or ${code} portal before filing.`;

    const checklist = await appendStateAmendmentWorksheetPages(pdf, {
      report,
      stateReport,
      after,
      input,
      fallbackNotice: nonFileableNotice,
      hasOfficialForm: usedOfficial,
    });
    if (!usedOfficial) warnings.push(...planned.entries.flatMap((entry) => entry.values.warnings));
    if (nonFileableNotice) warnings.push(nonFileableNotice);

    assertMergedPageLimit(pdf.getPageCount());
    const saved = await pdf.save({ ...UNYIELDING_PDF_SAVE, updateFieldAppearances: false });
    packets.push({
      code,
      filename,
      tier: usedOfficial ? "official" : "worksheet",
      filingMode,
      formName,
      templateKeys,
      fallback,
      ...(fallbackReason ? { fallbackReason } : {}),
      pdf: saved,
      pageCount: pdf.getPageCount(),
      checklist,
      warnings: [...new Set(warnings)],
      diagnostics,
    });
  }

  return packets;
}

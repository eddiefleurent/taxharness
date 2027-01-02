import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import {
  AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  AMENDMENT_STATE_FORM_TEMPLATE_KEYS,
  CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
  OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
  OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
} from "../../src/export/acroform-manifest.js";
import type { RadioFieldValue } from "../../src/export/field-format.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { discoverSchedules2026, mappedScheduleFields2026 } from "./audit-pdf-visuals-2026-schedules.js";
import {
  detectBoundaryOverflow,
  detectDegenerateWidgets,
  detectTextOverflow,
  detectWidgetOverlaps,
  summarizeDefects,
  summarizeMappedWarnings,
  type TextMeasure,
  type VisualDefect,
  verifyRoundTripValues,
} from "./audit-pdf-visuals-checks.js";
import { extractWidgets } from "./audit-pdf-visuals-extract.js";
import { fillSampleReturn, helveticaMeasure } from "./audit-pdf-visuals-fill.js";
import {
  collectMapperSharedFieldEntriesWithFailures,
  detectSharedFieldCollisions,
  findSharedFieldGroups,
  mappedFieldsByTemplate,
  mappedLogicalKeysByTemplate,
} from "./audit-pdf-visuals-mappers.js";

export { collectMapperSharedFieldEntries } from "./audit-pdf-visuals-mappers.js";
export interface PinnedTemplate {
  key: string;
  path: string;
  scope: "federal" | "state";
}

export interface TemplateAuditResult {
  key: string;
  pages: number;
  fields: number;
  widgets: number;
  filledTextFields: number;
  defects: VisualDefect[];
}

export interface PdfVisualAuditResult {
  templatesDiscovered: number;
  templatesAudited: number;
  templatesMissing: number;
  missingKeys: string[];
  totalWidgets: number;
  totalFields: number;
  sharedFieldGroups: number;
  defects: VisualDefect[];
  fatalDefects: VisualDefect[];
  warningDefects: VisualDefect[];
  mappedWarningDefects: VisualDefect[];
  mappedWarningCounts: Record<string, number>;
  zeroMappedTemplates: string[];
  perTemplate: TemplateAuditResult[];
}

export interface AuditTemplateOptions {
  expectedText?: ReadonlyMap<string, string>;
  expectedCheckboxes?: ReadonlyMap<string, boolean | string>;
  mappedFieldNames?: ReadonlySet<string>;
  mappedLogicalKeys?: ReadonlyMap<string, readonly string[]>;
  mappedRadioOptions?: ReadonlyMap<string, readonly RadioFieldValue[]>;
}

export interface AuditPinnedTemplatesOptions {
  scope?: "federal" | "state";
  shard?: { index: number; count: number };
}

function selectPinnedTemplates(templates: readonly PinnedTemplate[], options?: AuditPinnedTemplatesOptions): PinnedTemplate[] {
  const scoped = options?.scope ? templates.filter((item) => item.scope === options.scope) : [...templates];
  if (!options?.shard) return scoped;
  const { index, count } = options.shard;
  if (!Number.isInteger(index) || !Number.isInteger(count) || count < 1 || index < 1 || index > count) {
    throw new Error(`Invalid visual audit shard: ${index}/${count}`);
  }
  return scoped.filter((_, idx) => idx % count === index - 1);
}

export function discoverPinnedTemplates(root: string): PinnedTemplate[] {
  const federalKeys: readonly string[] = [
    ...OFFICIAL_IRS_FORM_TEMPLATE_KEYS,
    ...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
    ...AMENDMENT_IRS_FORM_TEMPLATE_KEYS,
  ];
  const templates: PinnedTemplate[] = federalKeys.map((key) => ({
    key,
    path: join(root, "assets", "forms", "2025", `${key}.pdf`),
    scope: "federal",
  }));
  for (const key of OFFICIAL_STATE_FORM_TEMPLATE_KEYS) {
    templates.push({ key, path: join(root, "assets", "forms", "2025", "states", `${key}.pdf`), scope: "state" });
  }
  for (const key of CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS) {
    templates.push({ key, path: join(root, "assets", "forms", "2025", "states", `${key}.pdf`), scope: "state" });
  }
  for (const key of AMENDMENT_STATE_FORM_TEMPLATE_KEYS) {
    templates.push({ key, path: join(root, "assets", "forms", "2025", "states", `${key}.pdf`), scope: "state" });
  }
  return templates;
}

export async function auditTemplateBytes(
  key: string,
  bytes: Uint8Array,
  measure: TextMeasure,
  options?: AuditTemplateOptions,
): Promise<TemplateAuditResult> {
  let doc: PDFDocument;
  try {
    const usable = await decryptPdfIfEncrypted(bytes);
    doc = await PDFDocument.load(usable, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
  } catch (error) {
    return {
      key,
      pages: 0,
      fields: 0,
      widgets: 0,
      filledTextFields: 0,
      defects: [
        {
          template: key,
          page: -1,
          fieldName: "",
          kind: "template_load_failed",
          severity: "fatal",
          detail: `template could not be loaded or decrypted: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  const hasExpected = options?.expectedText !== undefined || options?.expectedCheckboxes !== undefined;
  const sample = hasExpected ? null : await fillSampleReturn(doc, measure, key, options?.mappedFieldNames, options?.mappedRadioOptions);
  const expectedText = new Map<string, string>();
  if (options?.expectedText) {
    for (const [name, value] of options.expectedText) {
      if (value.trim() !== "") expectedText.set(name, value);
    }
  } else if (sample) {
    for (const [name, value] of sample.expectedText) expectedText.set(name, value);
  }
  const expectedFlags = new Map<string, string>(sample?.expectedFlags ?? []);
  if (options?.expectedCheckboxes) {
    for (const [name, checked] of options.expectedCheckboxes) {
      expectedFlags.set(name, checked === true || (typeof checked === "string" && checked !== "") ? "checked" : "");
    }
  }
  const mappedFieldNames = options?.mappedFieldNames ?? new Set<string>([...expectedText.keys(), ...expectedFlags.keys()]);
  const saved = await doc.save();
  const reloaded = await PDFDocument.load(saved, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
  const widgets = extractWidgets(reloaded, key, mappedFieldNames, options?.mappedLogicalKeys);
  const actualText = new Map<string, string>();
  const actualFlags = new Map<string, string>();
  for (const widget of widgets) {
    if (widget.kind === "text" && !actualText.has(widget.fieldName)) actualText.set(widget.fieldName, widget.value);
    if (widget.kind !== "text" && !actualFlags.has(widget.fieldName)) actualFlags.set(widget.fieldName, widget.value);
  }
  const defects: VisualDefect[] = [
    ...(sample?.defects ?? []),
    ...detectDegenerateWidgets(widgets),
    ...detectWidgetOverlaps(widgets),
    ...detectTextOverflow(widgets, measure),
    ...detectBoundaryOverflow(widgets, measure),
    ...verifyRoundTripValues(key, expectedText, actualText, expectedFlags, actualFlags),
  ];
  return {
    key,
    pages: reloaded.getPageCount(),
    fields: reloaded.getForm().getFields().length,
    widgets: widgets.length,
    filledTextFields: expectedText.size,
    defects,
  };
}

export async function auditTemplateFile(
  template: PinnedTemplate,
  measure: TextMeasure,
  options?: AuditTemplateOptions,
): Promise<TemplateAuditResult> {
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(readFileSync(template.path));
  } catch (error) {
    return {
      key: template.key,
      pages: 0,
      fields: 0,
      widgets: 0,
      filledTextFields: 0,
      defects: [
        {
          template: template.key,
          page: -1,
          fieldName: "",
          kind: "template_load_failed",
          severity: "fatal",
          detail: `template file could not be read: ${error instanceof Error ? error.message : String(error)}`,
        },
      ],
    };
  }
  return auditTemplateBytes(template.key, bytes, measure, options);
}

export async function auditPinnedTemplates(
  rootInput = process.cwd(),
  options?: AuditPinnedTemplatesOptions,
): Promise<PdfVisualAuditResult> {
  const root = resolve(rootInput);
  const templates = selectPinnedTemplates([...discoverPinnedTemplates(root), ...discoverSchedules2026(root)], options);
  const measure = await helveticaMeasure();
  const assetsDir = join(root, "assets", "forms", "2025");
  const assetsPresent = existsSync(assetsDir);
  const { entries, failures, radioOptions } = await collectMapperSharedFieldEntriesWithFailures(root);
  const defects: VisualDefect[] = failures.map((failure) => ({
    template: "src/export",
    page: -1,
    fieldName: failure.split(":")[0] ?? failure,
    kind: "mapper_import_failed",
    severity: "fatal",
    detail: `mapper module import failed: ${failure}`,
  }));
  defects.push(...detectSharedFieldCollisions(entries));
  const mappedByTemplate = mappedFieldsByTemplate(entries);
  const mappedKeysByTemplate = mappedLogicalKeysByTemplate(entries);
  const perTemplate: TemplateAuditResult[] = [];
  const missingKeys: string[] = [];
  const zeroMappedTemplates: string[] = [];
  for (const template of templates) {
    if (!existsSync(template.path)) {
      missingKeys.push(template.key);
      if (assetsPresent) {
        defects.push({
          template: template.key,
          page: -1,
          fieldName: "",
          kind: "template_load_failed",
          severity: "fatal",
          detail: "pinned template file is missing while assets directory is present",
        });
      }
      continue;
    }
    const mappedFieldNames = mappedScheduleFields2026.get(template.key) ?? mappedByTemplate.get(template.key);
    if (!mappedFieldNames || mappedFieldNames.size === 0) zeroMappedTemplates.push(template.key);
    try {
      const result = await auditTemplateFile(template, measure, {
        mappedFieldNames,
        mappedLogicalKeys: mappedKeysByTemplate.get(template.key),
        mappedRadioOptions: radioOptions.get(template.key),
      });
      perTemplate.push(result);
      defects.push(...result.defects);
    } catch (error) {
      defects.push({
        template: template.key,
        page: -1,
        fieldName: "",
        kind: "template_load_failed",
        severity: "fatal",
        detail: `template could not be loaded: ${error instanceof Error ? error.message : String(error)}`,
      });
    }
  }
  const fatalDefects = defects.filter((item) => item.severity === "fatal");
  const warningDefects = defects.filter((item) => item.severity === "warning");
  const mappedWarningDefects = warningDefects.filter((item) => item.mapped === true);
  const mappedWarningCounts = summarizeMappedWarnings(defects);
  return {
    templatesDiscovered: templates.length,
    templatesAudited: perTemplate.length,
    templatesMissing: missingKeys.length,
    missingKeys,
    totalWidgets: perTemplate.reduce((sum, item) => sum + item.widgets, 0),
    totalFields: perTemplate.reduce((sum, item) => sum + item.fields, 0),
    sharedFieldGroups: findSharedFieldGroups(entries).length,
    defects,
    fatalDefects,
    warningDefects,
    mappedWarningDefects,
    mappedWarningCounts,
    zeroMappedTemplates,
    perTemplate,
  };
}

function formatDefectLine(item: VisualDefect): string {
  const where = item.page >= 0 ? `p${item.page + 1}` : "p-";
  return `${item.severity.toUpperCase()} ${item.kind} ${item.template} ${where} ${item.fieldName} :: ${item.detail}`;
}

async function main(argv: readonly string[]): Promise<number> {
  const root = argv.find((arg) => !arg.startsWith("--")) ?? process.cwd();
  const result = await auditPinnedTemplates(root);
  process.stdout.write(
    `pdf-visual-audit templates=${result.templatesAudited}/${result.templatesDiscovered} missing=${result.templatesMissing} fields=${result.totalFields} widgets=${result.totalWidgets}\n`,
  );
  process.stdout.write(
    `pdf-visual-audit shared-field-groups=${result.sharedFieldGroups} fatal=${result.fatalDefects.length} warnings=${result.warningDefects.length} mapped-warnings=${result.mappedWarningDefects.length}\n`,
  );
  const counts = summarizeDefects(result.defects);
  for (const [key, count] of Object.entries(counts).sort()) {
    process.stdout.write(`pdf-visual-audit count ${key}=${count}\n`);
  }
  for (const [key, count] of Object.entries(result.mappedWarningCounts).sort()) {
    process.stdout.write(`pdf-visual-audit mapped-warning ${key}=${count}\n`);
  }
  if (result.zeroMappedTemplates.length > 0) {
    process.stdout.write(`pdf-visual-audit zero-mapped-templates=${result.zeroMappedTemplates.join(",")}\n`);
  }
  for (const item of result.defects.slice(0, 40)) {
    process.stdout.write(`${formatDefectLine(item)}\n`);
  }
  if (result.templatesAudited === 0) {
    process.stderr.write("pdf-visual-audit FAILED: no pinned templates found on disk; run make fetch-forms first\n");
    return 1;
  }
  if (result.templatesMissing > 0) {
    process.stderr.write(`pdf-visual-audit FAILED: pinned templates missing from assets directory (${result.missingKeys.join(", ")})\n`);
    return 1;
  }
  if (result.fatalDefects.length > 0) {
    process.stderr.write("pdf-visual-audit FAILED: fatal visual defects found\n");
    return 1;
  }
  process.stdout.write("pdf-visual-audit ok: zero fatal defects\n");
  return 0;
}

if (import.meta.main) {
  process.exit(await main(process.argv.slice(2)));
}

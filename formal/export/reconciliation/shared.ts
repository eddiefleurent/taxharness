import type { OfficialIrsTemplates } from "../../../src/export/acroform-filler.js";
import { AMENDMENT_STATE_FORM_TEMPLATE_KEYS, CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS, OFFICIAL_STATE_FORM_TEMPLATE_KEYS, type OfficialStateTemplateKey } from "../../../src/export/acroform-manifest.js";
import type { Form8949SheetPair } from "../../../src/export/federal/irs-field-maps.js";
import { SUPPORTING_FORM_KEYS, supportingTemplateKey } from "../../../src/export/federal/supporting-forms.js";
import type { FormFieldValues } from "../../../src/export/field-format.js";
import type { OfficialStateTemplates } from "../../../src/export/states/state-acroform-registry.js";
import type { Form1099R, TaxReturnInput, TaxReturnInputDraft } from "../../../src/tax/core/schemas.js";
import type { TaxCalculationResult } from "../../../src/tax/engine.js";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFCheckBox, type PDFForm, PDFName, PDFTextField } from "pdf-lib";

export const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
export const TEMPLATE_NAMES = ["f1040.pdf", "f1040sd.pdf", "f8949.pdf"] as const;
export const SHORT_BOXES = ["A", "B", "C", "G", "H", "I"] as const;
export const LONG_BOXES = ["D", "E", "F", "J", "K", "L"] as const;
export const MODES = ["cents", "wholeDollar"] as const;

export function mustGet<T>(value: T | undefined, label: string): T {
  if (value === undefined) throw new Error(`missing ${label}`);
  return value;
}

export type Box = (typeof SHORT_BOXES)[number] | (typeof LONG_BOXES)[number];
export type LotDraft = NonNullable<TaxReturnInputDraft["capitalLots"]>[number];

export interface Money {
  proceeds: bigint;
  basis: bigint;
  adjustment: bigint;
  gain: bigint;
}

export interface PrintedRow extends Money {
  description: string;
  code: string | undefined;
  adjustmentText: string | undefined;
  box: Box;
}

export interface PrintedPage {
  box: Box;
  rows: PrintedRow[];
  totals: Money;
  adjustmentText: string | undefined;
}

export interface Checked {
  line1bProceeds: bigint;
  line1bBasis: bigint;
  line3Proceeds: bigint;
  line7a: bigint;
  line9: bigint;
  line11: bigint;
  line16: bigint;
  form8949AProceeds: bigint;
  part1Pages: number;
}

export interface MappedForms {
  sheets: Form8949SheetPair[];
  scheduleD: FormFieldValues;
  form1040: FormFieldValues;
}

export interface ExportReconciliationReport {
  residuePairs: number;
  modes: number;
  mapperRuns: number;
  witnessRuns: number;
  bFormRuns: number;
  randomizedRuns: number;
  randomizedScheduleChecks: number;
  transferSheetChecks: number;
  pdfVectors: number;
  pdfFields: number;
  scheduleVectors: number;
  scheduleChecks: number;
  statePdfVectors: number;
  statePdfFields: number;
  form1040XVectors: number;
  form1040XFields: number;
  stateAmendmentVectors: number;
  stateAmendmentFields: number;
  continuationVectors: number;
  continuationChecks: number;
  templatesFound: boolean;
  stateTemplatesFound: boolean;
  missingStateTemplates: OfficialStateTemplateKey[];
}

export const BOUNDARY_RESIDUES = [0, 1, 24, 25, 49, 50, 51, 74, 75, 99] as const;
export const SWEEP_RESIDUES = [0, 49, 50, 51, 99] as const;
export const ROLLOVER_1099R_CODES = new Set(["G", "H", "N", "R"]);
export const NON_TRADITIONAL_1099R_CODES = new Set(["4", "8", "G", "H", "J", "N", "P", "Q", "R", "T"]);
const ROTH_IRA_1099R_CODES = new Set(["J", "Q", "T"]);
const LABELED_BOX7_PREFIX_RE = /^([A-Z0-9](?:(?:\s*[,/-]\s*|\s+)?[A-Z0-9])?)\s*(?:\(|[-–—:]\s+)/;

function box7CodeTokens(raw: string): readonly string[] {
  const trimmed = raw.trim().toUpperCase();
  const compact = trimmed.replace(/[\s,/-]+/g, "");
  if (compact.length >= 1 && compact.length <= 2 && /^[A-Z0-9]+$/.test(compact)) {
    return [...compact];
  }
  const labeled = LABELED_BOX7_PREFIX_RE.exec(trimmed);
  if (!labeled?.[1]) return [];
  const prefix = labeled[1].replace(/[\s,/-]+/g, "");
  return prefix.length >= 1 && prefix.length <= 2 && /^[A-Z0-9]+$/.test(prefix) ? [...prefix] : [];
}

export function isIra1099R(form: Form1099R): boolean {
  const codes = box7CodeTokens(form.box7DistributionCode);
  return form.iraSepSimple || form.isRothConversion || codes.some((code) => code === "S" || ROTH_IRA_1099R_CODES.has(code));
}

export function isCoveredTraditional1099R(form: Form1099R): boolean {
  return (
    isIra1099R(form) &&
    !form.isRothConversion &&
    !box7CodeTokens(form.box7DistributionCode).some((code) => NON_TRADITIONAL_1099R_CODES.has(code))
  );
}

export function statutory1099RTaxableCents(form: Form1099R): bigint {
  const netGross = Math.max(0, form.box1GrossDistributionCents - (form.rolloverCents ?? 0));
  if (form.box2aTaxableAmountCents !== undefined) {
    return BigInt(Math.min(form.box2aTaxableAmountCents, netGross));
  }
  const codes = box7CodeTokens(form.box7DistributionCode);
  if (codes.some((code) => ROLLOVER_1099R_CODES.has(code))) return 0n;
  const iraOrRoth = isIra1099R(form) || codes.some((code) => ["B", "J", "Q", "T"].includes(code));
  if (iraOrRoth && codes.some((code) => code === "8" || code === "P")) return 0n;
  return BigInt(netGross);
}

export function statutoryRational(amount: bigint, num: bigint, den: bigint, wholeDollar: boolean): bigint {
  if (amount <= 0n || num <= 0n) return 0n;
  if (wholeDollar) {
    const dollars = (amount * num + (den * 100n) / 2n) / (den * 100n);
    return dollars * 100n;
  }
  return (amount * num + den / 2n) / den;
}

export function statutoryHsaSchedule2Amounts(
  input: TaxReturnInput,
  engine: TaxCalculationResult["federal"],
  label: string,
): { distributionTaxCents: bigint; eligibilityTaxCents: bigint; excessContributionExciseCents: bigint } {
  if (!engine.hsa) return { distributionTaxCents: 0n, eligibilityTaxCents: 0n, excessContributionExciseCents: 0n };
  const wholeDollar = engine.roundingMode === "wholeDollar";
  const accounts = [
    { acct: engine.hsa.primary, yearEnd: input.hsa?.yearEndAccountValueCents, failures: [input.hsa?.lastMonthRuleFailureCents, input.hsa?.qhfdFailureCents] },
    ...(engine.hsa.spouse ? [{ acct: engine.hsa.spouse, yearEnd: input.hsa?.spouseYearEndAccountValueCents, failures: [input.hsa?.spouseLastMonthRuleFailureCents, input.hsa?.spouseQhfdFailureCents] }] : []),
  ];
  let distributionTaxCents = 0n;
  let eligibilityTaxCents = 0n;
  let excessContributionExciseCents = 0n;
  for (const { acct, yearEnd, failures } of accounts) {
    const excessBase = yearEnd === undefined
      ? BigInt(acct.excessContributionCents)
      : BigInt(Math.min(acct.excessContributionCents, Number(roundCents(BigInt(yearEnd), wholeDollar))));
    const expectedExcise = statutoryRational(excessBase, 3n, 50n, wholeDollar);
    assertCents(`${label} statutory HSA 6% excess excise`, BigInt(acct.excessContributionExciseCents), expectedExcise);
    distributionTaxCents += BigInt(acct.distributionAdditionalTaxCents);
    const recaptureIncome = failures.reduce((sum, cents) => sum + roundCents(BigInt(cents ?? 0), wholeDollar), 0n);
    const expectedEligibilityTax = statutoryRational(recaptureIncome, 1n, 10n, wholeDollar);
    assertCents(`${label} statutory HSA 10% eligibility tax`, BigInt(acct.part3AdditionalTaxCents), expectedEligibilityTax);
    eligibilityTaxCents += expectedEligibilityTax;
    excessContributionExciseCents += expectedExcise;
  }
  assertCents(
    `${label} statutory HSA additional taxes sum`,
    distributionTaxCents + eligibilityTaxCents + excessContributionExciseCents,
    BigInt(engine.hsa.additionalTaxesCents),
  );
  return { distributionTaxCents, eligibilityTaxCents, excessContributionExciseCents };
}

export function assertCents(label: string, actual: bigint, expected: bigint): void {
  if (actual !== expected) throw new Error(`${label}: ${actual} !== ${expected}`);
}

export function assertTransfer(label: string, from8949: bigint, scheduleD: bigint): void {
  assertCents(label, scheduleD, from8949);
}

export function parseAmount(text: string | undefined): bigint {
  if (text === undefined || text.trim() === "") return 0n;
  const trimmed = text.trim();
  const paren = trimmed.startsWith("(") && trimmed.endsWith(")");
  const body = (paren ? trimmed.slice(1, -1) : trimmed).replace(/[$,\s]/g, "");
  const match = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(body);
  if (!match) throw new Error(`Cannot parse amount "${text}"`);
  const frac = (match[3] ?? "").padEnd(2, "0");
  const cents = BigInt(match[2] ?? "0") * 100n + BigInt(frac === "" ? "0" : frac);
  return paren || match[1] === "-" ? -cents : cents;
}

export function roundCents(cents: bigint, wholeDollar: boolean): bigint {
  if (!wholeDollar) return cents;
  const negative = cents < 0n;
  const magnitude = negative ? -cents : cents;
  const rounded = ((magnitude + 50n) / 100n) * 100n;
  return negative && rounded !== 0n ? -rounded : rounded;
}

export function optionalAmount(text: Record<string, string>, name: string): bigint {
  const raw = text[name];
  return raw === undefined ? 0n : parseAmount(raw);
}

export function loadTemplates(): OfficialIrsTemplates {
  return {
    f1040: readFileSync(resolve(FORMS_DIR, "f1040.pdf")),
    f1040sd: readFileSync(resolve(FORMS_DIR, "f1040sd.pdf")),
    f8949: readFileSync(resolve(FORMS_DIR, "f8949.pdf")),
  };
}

export function compareValues(form: PDFForm, prefix: string, values: FormFieldValues, label: string): number {
  let compared = 0;
  for (const [name, text] of Object.entries(values.text)) {
    const fieldName = `${prefix}.${name}`;
    const actual = form.getTextField(fieldName).getText();
    if (actual !== text) throw new Error(`${label}: ${fieldName} PDF "${actual}" !== "${text}"`);
    compared++;
  }
  for (const [name, checked] of Object.entries(values.checkboxes)) {
    const fieldName = `${prefix}.${name}`;
    if (form.getCheckBox(fieldName).isChecked() !== checked) {
      throw new Error(`${label}: ${fieldName} checkbox mismatch`);
    }
    compared++;
  }
  return compared;
}

export function sheetValues(sheet: Form8949SheetPair): FormFieldValues {
  return {
    text: { ...(sheet.part1?.fields.text ?? {}), ...(sheet.part2?.fields.text ?? {}) },
    checkboxes: { ...(sheet.part1?.fields.checkboxes ?? {}), ...(sheet.part2?.fields.checkboxes ?? {}) },
    warnings: [],
  };
}

export class LocalRng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0;
  }
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  }
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }
  bool(p = 0.5): boolean {
    return this.next() < p;
  }
  pick<T>(items: readonly T[]): T {
    return mustGet(items[this.int(0, items.length - 1)], "random pick");
  }
  cents(minDollars: number, maxDollars: number): number {
    return this.int(minDollars, maxDollars) * 100 + this.pick(BOUNDARY_RESIDUES);
  }
}

export function extractPrefix(bag: FieldBag, prefix: string): Record<string, string> {
  return Object.fromEntries(
    Object.entries(bag)
      .filter(([name, v]) => name.startsWith(prefix) && v !== "")
      .map(([name, v]) => [name.slice(prefix.length), v]),
  );
}

export const SCHEDULE_TEMPLATE_KEYS = SUPPORTING_FORM_KEYS;
const STATE_FORM_TEMPLATE_KEYS: readonly OfficialStateTemplateKey[] = [
  ...OFFICIAL_STATE_FORM_TEMPLATE_KEYS,
  ...CREDIT_SCHEDULE_STATE_FORM_TEMPLATE_KEYS,
];

export function missingCoreTemplates(): string[] {
  return TEMPLATE_NAMES.filter((name) => !existsSync(resolve(FORMS_DIR, name)));
}

export function missingSupportingTemplates(): string[] {
  const names = [...SCHEDULE_TEMPLATE_KEYS.map((key) => `${supportingTemplateKey(key)}.pdf`), "f1040sb.pdf", "f1040s8.pdf"];
  return names.filter((name) => !existsSync(resolve(FORMS_DIR, name)));
}

export function missingStateTemplates(): OfficialStateTemplateKey[] {
  return STATE_FORM_TEMPLATE_KEYS.filter((key) => !existsSync(resolve(FORMS_DIR, "states", `${key}.pdf`)));
}

export function presentStateTemplateKeys(): Set<OfficialStateTemplateKey> {
  return new Set(STATE_FORM_TEMPLATE_KEYS.filter((key) => existsSync(resolve(FORMS_DIR, "states", `${key}.pdf`))));
}

export type AmendmentStateTemplateKey = (typeof AMENDMENT_STATE_FORM_TEMPLATE_KEYS)[number];

export function missingStateAmendmentTemplates(): AmendmentStateTemplateKey[] {
  return AMENDMENT_STATE_FORM_TEMPLATE_KEYS.filter((key) => !existsSync(resolve(FORMS_DIR, "states", `${key}.pdf`)));
}

export function presentStateAmendmentTemplateKeys(): Set<AmendmentStateTemplateKey> {
  return new Set(AMENDMENT_STATE_FORM_TEMPLATE_KEYS.filter((key) => existsSync(resolve(FORMS_DIR, "states", `${key}.pdf`))));
}

export function loadStateTemplates(keys: readonly OfficialStateTemplateKey[] = STATE_FORM_TEMPLATE_KEYS): OfficialStateTemplates {
  const templates: OfficialStateTemplates = {};
  for (const key of keys) {
    const filePath = resolve(FORMS_DIR, "states", `${key}.pdf`);
    if (existsSync(filePath)) {
      templates[key] = readFileSync(filePath);
    }
  }
  return templates;
}

export function loadAllTemplates(): OfficialIrsTemplates {
  const extra = Object.fromEntries([
    ...SCHEDULE_TEMPLATE_KEYS.map((key) => [key, readFileSync(resolve(FORMS_DIR, `${supportingTemplateKey(key)}.pdf`))]),
    ...(["f1040sb", "f1040s8"] as const).map((key) => [key, readFileSync(resolve(FORMS_DIR, `${key}.pdf`))]),
  ]);
  return { ...loadTemplates(), ...extra };
}

export type FieldBag = Record<string, string>;
export type CheckboxBag = Record<string, boolean | string>;

export function readPdfFieldValues(form: PDFForm, prefix = ""): FormFieldValues {
  const text: Record<string, string> = {};
  const checkboxes: Record<string, boolean> = {};
  for (const field of form.getFields()) {
    const rawName = field.getName();
    if (prefix && !rawName.startsWith(prefix)) continue;
    const name = prefix ? rawName.slice(prefix.length) : rawName;
    if (field instanceof PDFTextField && !field.isRichFormatted()) {
      text[name] = field.getText() ?? "";
    } else if (field instanceof PDFCheckBox) {
      const exported = field.acroField.dict.get(PDFName.of("V"))?.toString().slice(1);
      checkboxes[name] = Boolean(exported && exported !== "Off");
    }
  }
  return { text, checkboxes, warnings: [] };
}

export function lookupOfficialTemplate(
  templates: OfficialIrsTemplates,
  f1040xTemplate: Uint8Array,
  key: string,
): Uint8Array | undefined {
  if (key === "f1040x") return f1040xTemplate;
  for (const [templateKey, bytes] of Object.entries(templates)) {
    if (templateKey === key && bytes instanceof Uint8Array) return bytes;
  }
  return undefined;
}

export const RECONCILIATION_MAX_WORKERS = 4;


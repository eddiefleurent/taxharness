import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { type FilledIrsFormsResult, fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_SOURCES } from "../../src/export/acroform-packet-sources.js";
import { acroformToFiledPacket } from "../../src/export/acroform-to-filed-packet.js";
import { FORM_8949_PART1_BOX_FIELDS, FORM_8949_PART2_BOX_FIELDS, FORM_8949_TOTAL_FIELDS } from "../../src/export/federal/f8949-fields.js";
import { STATE_ACROFORM_REGISTRY } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInput, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type FiledPacket, secondOpinion } from "../../src/tax/index.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";

const FORM_DIR = resolve("assets/forms/2025");
const FEDERAL_KEYS = ["f1040", "f1040sb", "f1040sd", "f8949", "f1040s1", "f1040s2", "f1040s3", "f1040sa", "f1040sc", "f1040se", "f1040sse"];
const CHECKBOX_FIELDS = new Set([...Object.values(FORM_8949_PART1_BOX_FIELDS), ...Object.values(FORM_8949_PART2_BOX_FIELDS)]);
const SIGNATURES = new Map<string, readonly string[]>([
  ...FORM_SOURCES.map((source): [string, readonly string[]] => [source.key, source.signature]),
  ["f8949", [...Object.values(FORM_8949_TOTAL_FIELDS), ...CHECKBOX_FIELDS]],
]);

export const realTemplates = existsSync(resolve(FORM_DIR, "f1040.pdf"));

export const base = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" } as const;

export const wage = (cents: number, state?: string) => ({
  id: "w1",
  owner: "primary" as const,
  employer: "Synthetic Employer",
  box1WagesCents: cents,
  box2FedWithheldCents: Math.round(cents / 8),
  ...(state && { state, box16StateWagesCents: cents, box17StateWithheldCents: Math.round(cents / 25) }),
});

type Radios = Readonly<Record<string, string | number>>;

async function syntheticTemplate(names: readonly string[], checkboxes: ReadonlySet<string>, radios: Radios = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const pages = [doc.addPage([612, 792]), doc.addPage([612, 792])];
  const form = doc.getForm();
  Object.entries(radios).forEach(([name, selection], row) => {
    const group = form.createRadioGroup(name);
    const options = typeof selection === "number" ? Array.from({ length: selection + 1 }, (_, i) => `Option${i}`) : [selection];
    options.forEach((option, column) => {
      group.addOptionToPage(option, pages[1] ?? doc.addPage(), { x: 10 + column * 16, y: 760 - row * 14, width: 12, height: 12 });
    });
  });
  [...new Set(names)]
    .filter((name) => !(name in radios))
    .forEach((name, position) => {
      const page = pages[name.includes("Page2") ? 1 : 0];
      if (!page) return;
      const options = { x: 10 + (position % 4) * 150, y: 760 - Math.floor(position / 4) * 14, width: 140, height: 12 };
      if (checkboxes.has(name)) form.createCheckBox(name).addToPage(page, { ...options, width: 12 });
      else form.createTextField(name).addToPage(page, options);
    });
  return doc.save();
}

const LINE_FIELDS = new Map<string, readonly string[]>();
for (const source of FORM_SOURCES) {
  const names = source.lines.flatMap((line) => [line.field, ...line.addends]);
  LINE_FIELDS.set(source.key, [...(LINE_FIELDS.get(source.key) ?? []), ...names]);
}

export type TemplateMode = "official" | "synthetic";

const templateCache = new Map<string, Promise<Uint8Array>>();
export function template(
  key: string,
  extraText: readonly string[] = [],
  extraChecks: readonly string[] = [],
  radios: Radios = {},
  mode: TemplateMode = "official",
): Promise<Uint8Array> {
  const official = resolve(FORM_DIR, key.includes("_") ? "states" : "", `${key}.pdf`);
  const useOfficial = mode === "official" && existsSync(official);
  const cacheKey = useOfficial ? key : `${key}:${[...extraText, "|", ...extraChecks, "|", ...Object.keys(radios)].join("\n")}`;
  const cached = templateCache.get(cacheKey);
  if (cached) return cached;
  const checks = new Set([...CHECKBOX_FIELDS, ...extraChecks]);
  const lineFields = mode === "synthetic" ? (LINE_FIELDS.get(key) ?? []) : [];
  const loaded = useOfficial
    ? Promise.resolve(new Uint8Array(readFileSync(official)))
    : syntheticTemplate([...(SIGNATURES.get(key) ?? []), ...lineFields, ...extraText, ...extraChecks], checks, radios);
  templateCache.set(cacheKey, loaded);
  return loaded;
}

async function stateTemplates(input: TaxReturnInput, result: TaxCalculationResult, mode: TemplateMode) {
  const stateReturn = result.stateReturns?.[0] ?? result.state;
  const resolver = Object.entries(STATE_ACROFORM_REGISTRY).find(([code]) => code === stateReturn.code)?.[1];
  const residency = input.partYearStates?.find((entry) => entry.state === stateReturn.code);
  const specs = stateReturn.status === "calculated" && resolver ? resolver(residency) : [];
  const loaded = await Promise.all(
    specs.map(async (spec) => {
      const values = spec.mapFields(input, stateReturn, result, residency);
      const loaded = await template(spec.key, Object.keys(values.text), Object.keys(values.checkboxes), values.radios, mode);
      return [spec.key, loaded] as const;
    }),
  );
  return Object.fromEntries(loaded);
}

async function templates(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  mode: TemplateMode,
  stateOnly: boolean,
): Promise<OfficialIrsTemplates> {
  if (stateOnly) return { stateTemplates: await stateTemplates(input, result, mode) };
  const federal = await Promise.all(FEDERAL_KEYS.map(async (key) => [key, await template(key, [], [], {}, mode)] as const));
  return { ...Object.fromEntries(federal), stateTemplates: await stateTemplates(input, result, mode) };
}

export type FiledFixture = { input: TaxReturnInput; pdf: Uint8Array; filled: FilledIrsFormsResult };

const filedCache = new Map<string, Promise<FiledFixture>>();
export function filedPdf(
  draft: TaxReturnInputDraft,
  flatten = false,
  mode: TemplateMode = "official",
  stateOnly = false,
): Promise<FiledFixture> {
  const key = `${flatten}:${mode}:${stateOnly}:${JSON.stringify(draft)}`;
  const cached = filedCache.get(key);
  if (cached) return cached;
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const filled = templates(input, result, mode, stateOnly)
    .then((loaded) => fillOfficialIrsForms(input, result, loaded, { flatten }))
    .then((pdfs) => ({ input, pdf: pdfs.pdf, filled: pdfs }));
  filedCache.set(key, filled);
  return filled;
}

export function audit(input: TaxReturnInput, packet: FiledPacket) {
  return secondOpinion(input, calculateReturn(input), packet, calculateReturn);
}

export async function extract(pdf: Uint8Array) {
  const extracted = await acroformToFiledPacket(pdf);
  if (!extracted.ok) throw new Error(`extraction failed: ${extracted.error}`);
  return extracted;
}

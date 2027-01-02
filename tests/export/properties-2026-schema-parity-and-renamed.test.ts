import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { describe, expect, it } from "vitest";
import manifest2025 from "../../config/forms-2025.manifest.json";
import manifest2026 from "../../config/forms-2026.manifest.json";
import {
  compareAcroFormSchemas,
  DEDICATED_2026_FEDERAL_KEYS,
  extractAcroFormSchema,
  verify2026FederalSchemaParity,
  ZERO_DRIFT_2026_FEDERAL_KEYS,
} from "../../scripts/verify/check-2026-schema-parity.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule12026Fields, SCHEDULE_1_2026_FIELDS } from "../../src/export/federal/f1040s1-fields-2026.js";
import { FORM_2441_FIELDS, mapForm2441Fields } from "../../src/export/federal/f2441-fields.js";
import {
  FORM_2441_2026_FIELDS,
  FORM_2441_2026_PART1_PROVIDER_FIELDS,
  mapForm24412026Fields,
} from "../../src/export/federal/f2441-fields-2026.js";
import { FORM_8839_FIELDS, mapForm8839Fields } from "../../src/export/federal/f8839-fields.js";
import {
  FORM_8839_2026_FIELDS,
  FORM_8839_2026_PART1_CHILD_FIELDS,
  mapForm88392026Fields,
} from "../../src/export/federal/f8839-fields-2026.js";
import { mapForm89952026Fields } from "../../src/export/federal/f8995-fields-2026.js";
import { mapForm8995A2026Fields } from "../../src/export/federal/f8995a-fields-2026.js";
import { SUPPORTING_FORMS } from "../../src/export/federal/supporting-forms.js";
import type { SupportingFormFields } from "../../src/export/federal/supporting-kit.js";
import { READINESS_MATRIX_2026, summarize2026Readiness } from "../../src/export/index.js";
import { applyFieldValuesToDocument, readFormFieldValues } from "../../src/export/pdf/pdf-merge.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const DIR_2025 = join(process.cwd(), "assets", "forms", "2025");
const DIR_2026 = join(process.cwd(), "assets", "forms", "2026");
const RENAMED_KEYS = ["f1040s1", "f2441", "f8839"] as const;
const HAS_RENAMED_PDFS = RENAMED_KEYS.every((k) => existsSync(join(DIR_2025, `${k}.pdf`)) && existsSync(join(DIR_2026, `${k}.pdf`)));
const HAS_ZERO_DRIFT_PDFS = ZERO_DRIFT_2026_FEDERAL_KEYS.filter((k) => k !== "f1040es").every(
  (k) => existsSync(join(DIR_2025, `${k}.pdf`)) && existsSync(join(DIR_2026, `${k}.pdf`)),
);

async function buildSyntheticPdf(fields: ReadonlyArray<{ name: string; kind: "text" | "checkbox" }>): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  fields.forEach((field, index) => {
    const y = 700 - index * 30;
    if (field.kind === "text") {
      const tf = form.createTextField(field.name);
      tf.addToPage(page, { x: 50, y, width: 150, height: 20 });
    } else {
      const cb = form.createCheckBox(field.name);
      cb.addToPage(page, { x: 50, y, width: 16, height: 16 });
    }
  });
  return doc.save();
}

async function fillReadbackAndReconcile(
  year: 2025 | 2026,
  formKey: (typeof RENAMED_KEYS)[number],
  draft: TaxReturnInputDraft,
  mapper: (input: ReturnType<typeof TaxReturnInputSchema.parse>, result: ReturnType<typeof calculateReturn>) => SupportingFormFields,
): Promise<{ mapped: SupportingFormFields; readback: ReturnType<typeof readFormFieldValues>; result: ReturnType<typeof calculateReturn> }> {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  const mapped = mapper(input, result);
  expect(mapped.divergence).toBeUndefined();

  const dir = year === 2026 ? DIR_2026 : DIR_2025;
  const bytes = new Uint8Array(readFileSync(join(dir, `${formKey}.pdf`)));
  const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("XFA"));

  const applied = applyFieldValuesToDocument(doc, `${formKey}-${year}`, mapped, { strict: true });
  expect(applied.diagnostics, `${formKey} ${year} fill diagnostics`).toEqual([]);
  const saved = await doc.save();

  const reloaded = await PDFDocument.load(saved, { ignoreEncryption: true });
  const readback = readFormFieldValues(reloaded);
  for (const [name, expected] of Object.entries(mapped.text)) {
    expect(readback.text[name], `${formKey} ${year} text ${name}`).toBe(expected);
  }
  for (const [name, expected] of Object.entries(mapped.checkboxes)) {
    expect(readback.checkboxes[name] ?? false, `${formKey} ${year} checkbox ${name}`).toBe(expected);
  }

  const issues: ExportReconciliationIssue[] = [];
  reconcileSupportingForms(result, { [formKey]: readback }, issues, input);
  expect(issues, `${formKey} ${year} strict reconciliation`).toEqual([]);

  return { mapped, readback, result };
}

describe("2026 readiness promotion, f1040es fetchMode parity, and schema-parity gate", () => {
  it("keeps new templates pending until their draft mappings are verified", () => {
    const stagedFederalKeys = [
      ...Object.keys(manifest2026.federal.core),
      ...Object.keys(manifest2026.federal.supporting),
      ...Object.keys(manifest2026.federal.paymentVoucher),
      ...Object.keys(manifest2026.federal.amendment),
    ];
    expect(stagedFederalKeys).toHaveLength(57);

    const byKey = new Map(READINESS_MATRIX_2026.map((entry) => [entry.formKey, entry]));
    for (const key of stagedFederalKeys) {
      const entry = byKey.get(key);
      expect(entry?.formKey, `missing matrix entry for ${key}`).toBe(key);
      const pendingVoucher = key === "f1040es" || key === "f4868";
      expect(entry?.mappingStatus, `${key} mappingStatus`).toBe(pendingVoucher ? "pending" : "mapped");
      expect(entry?.draftReadbackCovered, `${key} draftReadbackCovered`).toBe(!pendingVoucher);
    }

    const summary = summarize2026Readiness();
    const mappedStates = ["nj_1040", "nj_1040nr", "va_760", "va_760py", "va_763"];
    for (const key of [...Object.keys(manifest2026.stateTemplates.official), ...Object.keys(manifest2026.stateTemplates.amendment)]) {
      expect(byKey.get(key)?.mappingStatus, key).toBe(mappedStates.includes(key) ? "mapped" : "pending");
    }
    const mappedCount = stagedFederalKeys.length - 2 + mappedStates.length;
    expect(summary.formsByMappingStatus.mapped).toBe(mappedCount);
    expect(summary.draftReadbackCoveredCount).toBe(mappedCount);
  });

  it.skipIf(![DIR_2025, DIR_2026].every((dir) => existsSync(join(dir, "f4868.pdf"))))(
    "retains every Form 4868 field and adds only the new page one checkbox",
    async () => {
      const expected = await extractAcroFormSchema(readFileSync(join(DIR_2025, "f4868.pdf")));
      expected.set("topmostSubform[0].Page1[0].c1_3[0]", "PDFCheckBox");
      expect(await extractAcroFormSchema(readFileSync(join(DIR_2026, "f4868.pdf")))).toEqual(expected);
    },
  );

  it("configures f1040es in 2026 manifest with fetchMode next_year and without duplicating the 2025 voucher hash", () => {
    expect(manifest2026.downloads.f1040es.fetchMode).toBe("next_year");
    expect(manifest2026.downloads.f1040es.sha256).not.toBe(manifest2025.downloads.f1040es.sha256);
    expect(manifest2026.downloads.f1040es.sha256).toBe("");
  });

  it("partitions all 57 staged 2026 federal forms cleanly into 30 zero-drift and 27 dedicated keys", () => {
    expect(ZERO_DRIFT_2026_FEDERAL_KEYS).toHaveLength(30);
    expect(DEDICATED_2026_FEDERAL_KEYS).toHaveLength(27);
    const union = new Set<string>([...ZERO_DRIFT_2026_FEDERAL_KEYS, ...DEDICATED_2026_FEDERAL_KEYS]);
    expect(union.size).toBe(57);
    expect(SUPPORTING_FORMS.f1040s1.mapByYear?.[2026]).toBe(mapSchedule12026Fields);
    expect(SUPPORTING_FORMS.f2441.mapByYear?.[2026]).toBe(mapForm24412026Fields);
    expect(SUPPORTING_FORMS.f8839.mapByYear?.[2026]).toBe(mapForm88392026Fields);
    expect(SUPPORTING_FORMS.f8995.mapByYear?.[2026]).toBe(mapForm89952026Fields);
    expect(SUPPORTING_FORMS.f8995a.mapByYear?.[2026]).toBe(mapForm8995A2026Fields);
  });

  it.skipIf(!HAS_ZERO_DRIFT_PDFS)("passes schema-parity gate on all zero-drift staged 2026 federal PDFs", async () => {
    const report = await verify2026FederalSchemaParity({ requireTemplates: true });
    expect(report.ok, JSON.stringify(report.failures)).toBe(true);
    expect(report.failures).toEqual([]);
    expect(report.checked.length + report.awaitingRelease.length).toBe(30);
    expect(report.dedicated).toHaveLength(27);
  });

  it("fails schema-parity gate when a test fixture introduces a field rename or a field type change", async () => {
    const basePdf = await buildSyntheticPdf([
      { name: "topmostSubform[0].Page1[0].f1_1[0]", kind: "text" },
      { name: "topmostSubform[0].Page1[0].c1_1[0]", kind: "checkbox" },
    ]);
    const renamedPdf = await buildSyntheticPdf([
      { name: "topmostSubform[0].Page1[0].f1_1_renamed[0]", kind: "text" },
      { name: "topmostSubform[0].Page1[0].c1_1[0]", kind: "checkbox" },
    ]);
    const typeChangedPdf = await buildSyntheticPdf([
      { name: "topmostSubform[0].Page1[0].f1_1[0]", kind: "checkbox" },
      { name: "topmostSubform[0].Page1[0].c1_1[0]", kind: "checkbox" },
    ]);

    const baseSchema = await extractAcroFormSchema(basePdf);
    const renameDiff = compareAcroFormSchemas(baseSchema, await extractAcroFormSchema(renamedPdf));
    expect(renameDiff.hasDrift).toBe(true);
    expect(renameDiff.added).toEqual(["topmostSubform[0].Page1[0].f1_1_renamed[0]"]);
    expect(renameDiff.removed).toEqual(["topmostSubform[0].Page1[0].f1_1[0]"]);
    expect(renameDiff.typeChanged).toEqual([]);

    const typeDiff = compareAcroFormSchemas(baseSchema, await extractAcroFormSchema(typeChangedPdf));
    expect(typeDiff.hasDrift).toBe(true);
    expect(typeDiff.added).toEqual([]);
    expect(typeDiff.removed).toEqual([]);
    expect(typeDiff.typeChanged).toEqual([
      { name: "topmostSubform[0].Page1[0].f1_1[0]", expectedType: "PDFTextField", actualType: "PDFCheckBox" },
    ]);

    const dir = mkdtempSync(join(tmpdir(), "taxharness-schema-parity-"));
    try {
      mkdirSync(join(dir, "config"), { recursive: true });
      mkdirSync(join(dir, "assets", "forms", "2025"), { recursive: true });
      mkdirSync(join(dir, "assets", "forms", "2026"), { recursive: true });
      const miniManifest = {
        taxYear: 2026,
        states: {},
        federal: { core: { f1040sb: true }, supporting: {}, paymentVoucher: {}, amendment: {} },
        stateTemplates: { official: {}, creditSchedules: {}, amendment: {} },
        downloads: {
          f1040sb: { file: "f1040sb.pdf", jurisdiction: "US", category: "core", fetchMode: "tax_year", sha256: "a".repeat(64) },
        },
      };
      writeFileSync(join(dir, "config", "forms-2026.manifest.json"), JSON.stringify(miniManifest));
      writeFileSync(join(dir, "assets", "forms", "2025", "f1040sb.pdf"), basePdf);
      writeFileSync(join(dir, "assets", "forms", "2026", "f1040sb.pdf"), renamedPdf);

      const renameReport = await verify2026FederalSchemaParity({
        rootDir: dir,
        requireTemplates: true,
        zeroDriftKeys: ["f1040sb"],
        dedicatedKeys: [],
      });
      expect(renameReport.ok).toBe(false);
      expect(renameReport.failures[0]?.formKey).toBe("f1040sb");
      expect(renameReport.failures[0]?.diff?.removed).toContain("topmostSubform[0].Page1[0].f1_1[0]");

      writeFileSync(join(dir, "assets", "forms", "2026", "f1040sb.pdf"), typeChangedPdf);
      const typeReport = await verify2026FederalSchemaParity({
        rootDir: dir,
        requireTemplates: true,
        zeroDriftKeys: ["f1040sb"],
        dedicatedKeys: [],
      });
      expect(typeReport.ok).toBe(false);
      expect(typeReport.failures[0]?.diff?.typeChanged[0]?.expectedType).toBe("PDFTextField");
      expect(typeReport.failures[0]?.diff?.typeChanged[0]?.actualType).toBe("PDFCheckBox");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe.skipIf(!HAS_RENAMED_PDFS)("2026 renamed forms (f1040s1, f2441, f8839) fill, readback, and strict reconciliation", () => {
  it("f1040s1: fills and reconciles 2026 Schedule 1 and tracks renamed Line 24a field", async () => {
    const schema2025 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2025, "f1040s1.pdf"))));
    const schema2026 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2026, "f1040s1.pdf"))));
    expect(schema2025.get(SCHEDULE_1_FIELDS.line24aJuryDutyPay)).toBe("PDFTextField");
    expect(schema2026.has(SCHEDULE_1_FIELDS.line24aJuryDutyPay)).toBe(false);
    expect(schema2026.get(SCHEDULE_1_2026_FIELDS.line24aJuryDutyPay)).toBe("PDFTextField");

    const draftFor = (taxYear: 2025 | 2026): TaxReturnInputDraft => ({
      taxYear,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 8_000_00 }],
      form1099Gs: [{ id: "g-1", payerName: "State UI", owner: "primary", box1UnemploymentCents: 4_200_00 }],
      studentLoanInterest: { interestPaidCents: 1_500_00 },
    });

    await fillReadbackAndReconcile(2026, "f1040s1", draftFor(2026), mapSchedule12026Fields);
    await fillReadbackAndReconcile(2025, "f1040s1", draftFor(2025), mapSchedule1Fields);
  });

  it("f2441: fills and reconciles 2026 Form 2441 and verifies all 18 renamed Part I provider fields", async () => {
    const schema2026 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2026, "f2441.pdf"))));
    for (const provider of FORM_2441_2026_PART1_PROVIDER_FIELDS) {
      expect(schema2026.get(provider.name)).toBe("PDFTextField");
      expect(schema2026.get(provider.address)).toBe("PDFTextField");
      expect(schema2026.get(provider.tin)).toBe("PDFTextField");
      expect(schema2026.get(provider.householdYes)).toBe("PDFCheckBox");
      expect(schema2026.get(provider.householdNo)).toBe("PDFCheckBox");
      expect(schema2026.get(provider.amountPaid)).toBe("PDFTextField");
    }
    expect(Object.keys(FORM_2441_2026_FIELDS).sort()).toEqual(Object.keys(FORM_2441_FIELDS).sort());

    const draftFor = (taxYear: 2025 | 2026): TaxReturnInputDraft => ({
      taxYear,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        {
          id: "w2-1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 75_000_00,
          box2FedWithheldCents: 10_000_00,
          box10DependentCareBenefitsCents: 2_000_00,
        },
      ],
      dependentCareExpensesCents: 4_500_00,
      dependentCareQualifyingPersons: 2,
    });

    await fillReadbackAndReconcile(2026, "f2441", draftFor(2026), mapForm24412026Fields);
    await fillReadbackAndReconcile(2025, "f2441", draftFor(2025), mapForm2441Fields);
  });

  it("f8839: fills and reconciles 2026 Form 8839 including new Line 18b carryforward and renamed Part I rows", async () => {
    const schema2025 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2025, "f8839.pdf"))));
    const schema2026 = await extractAcroFormSchema(new Uint8Array(readFileSync(join(DIR_2026, "f8839.pdf"))));
    for (const row of FORM_8839_2026_PART1_CHILD_FIELDS) {
      expect(schema2026.get(row.firstName)).toBe("PDFTextField");
      expect(schema2026.get(row.lastName)).toBe("PDFTextField");
      expect(schema2026.get(row.birthYear)).toBe("PDFTextField");
      expect(schema2026.get(row.disabled)).toBe("PDFCheckBox");
      expect(schema2026.get(row.specialNeeds)).toBe("PDFCheckBox");
      expect(schema2026.get(row.foreignChild)).toBe("PDFCheckBox");
      expect(schema2026.get(row.tin)).toBe("PDFTextField");
      expect(schema2026.get(row.priorYear)).toBe("PDFCheckBox");
    }
    expect(schema2025.has(FORM_8839_2026_FIELDS.line18bCarryforwardOut)).toBe(false);
    expect(schema2026.get(FORM_8839_2026_FIELDS.line18bCarryforwardOut)).toBe("PDFTextField");

    const draftFor = (taxYear: 2025 | 2026): TaxReturnInputDraft => ({
      taxYear,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Acme", box1WagesCents: 45_000_00, box2FedWithheldCents: 4_000_00 }],
      adoptionCredit: { children: [{ id: "child-1", qualifiedExpensesCents: 18_000_00, specialNeedsFinalized: false }] },
    });

    const out2026 = await fillReadbackAndReconcile(2026, "f8839", draftFor(2026), mapForm88392026Fields);
    const carryforward2026 = out2026.result.federal.individualBreaks?.adoptionCredit?.carryforwardOutCents ?? 0;
    expect(carryforward2026).toBeGreaterThan(0);
    expect(Number((out2026.mapped.text[FORM_8839_2026_FIELDS.line18bCarryforwardOut] ?? "").replaceAll(",", ""))).toBe(
      Math.round(carryforward2026 / 100),
    );

    const out2025 = await fillReadbackAndReconcile(2025, "f8839", draftFor(2025), mapForm8839Fields);
    const nonrefundable2025 = out2025.result.federal.individualBreaks?.adoptionCredit?.nonrefundableCreditCents ?? 0;
    expect(nonrefundable2025).toBeGreaterThan(0);
    expect(out2025.mapped.text[FORM_8839_2026_FIELDS.line18bCarryforwardOut]).toBeUndefined();
    expect(Number((out2025.mapped.text[FORM_8839_FIELDS.line18NonrefundableCredit] ?? "").replaceAll(",", ""))).toBe(
      Math.round(nonrefundable2025 / 100),
    );
  });
});

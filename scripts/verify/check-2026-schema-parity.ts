import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument, PDFName } from "pdf-lib";
import { loadFormManifest } from "../dev/form-manifest.js";

export const ZERO_DRIFT_2026_FEDERAL_KEYS = [
  "f1040sb",
  "f1040sd",
  "f1040s8",
  "f1040sei",
  "f1040sh",
  "f1040sj",
  "f1040sr",
  "f2106",
  "f2555",
  "f3903",
  "f4137",
  "f461",
  "f6251",
  "f6252",
  "f7206",
  "f8283",
  "f8396",
  "f8801",
  "f8829",
  "f8853",
  "f8880",
  "f8889",
  "f8919",
  "f8958",
  "f8960",
  "f982",
  "f1040v",
  "f1040es",
  "f1040x",
] as const;

export const DEDICATED_2026_FEDERAL_KEYS = [
  "f4868",
  "f1040",
  "f1040s1",
  "f1040s1a",
  "f1040s2",
  "f1040s3",
  "f1040sc",
  "f1040se",
  "f1040sf",
  "f1040sse",
  "f1116",
  "f2441",
  "f4684",
  "f4952",
  "f5329",
  "f5695",
  "f6781",
  "f8582",
  "f8606",
  "f8815",
  "f8824",
  "f8839",
  "f8863",
  "f8915f",
  "f8959",
  "f8962",
  "f8995",
  "f8995a",
] as const;

export interface SchemaFieldTypeChange {
  readonly name: string;
  readonly expectedType: string;
  readonly actualType: string;
}

export interface SchemaParityDiff {
  readonly added: readonly string[];
  readonly removed: readonly string[];
  readonly typeChanged: readonly SchemaFieldTypeChange[];
  readonly hasDrift: boolean;
}

export interface SchemaParityFailure {
  readonly formKey: string;
  readonly reason: string;
  readonly diff?: SchemaParityDiff;
}

export interface SchemaParityReport {
  readonly checked: readonly string[];
  readonly dedicated: readonly string[];
  readonly awaitingRelease: readonly string[];
  readonly failures: readonly SchemaParityFailure[];
  readonly ok: boolean;
}

export interface VerifySchemaParityOptions {
  readonly rootDir?: string;
  readonly requireTemplates?: boolean;
  readonly zeroDriftKeys?: readonly string[];
  readonly dedicatedKeys?: readonly string[];
}

function yearMatch(text: string | undefined, expectedYear: number): boolean | null {
  if (!text) return null;
  const years = text.match(/[12][0-9]{3}/g);
  if (!years) return null;
  return years.includes(String(expectedYear));
}

export async function pdfHasRevisionYear(pdfBytes: Uint8Array, expectedYear: number): Promise<boolean> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  const titleMatch = yearMatch(doc.getTitle(), expectedYear);
  if (titleMatch !== null) return titleMatch;
  for (const value of [doc.getSubject(), doc.getKeywords()]) {
    if (value?.includes(String(expectedYear))) return true;
  }
  return new TextDecoder("latin1").decode(pdfBytes).includes(String(expectedYear));
}

export async function extractAcroFormSchema(pdfBytes: Uint8Array): Promise<Map<string, string>> {
  const doc = await PDFDocument.load(pdfBytes, { ignoreEncryption: true });
  doc.catalog.getAcroForm()?.dict.delete(PDFName.of("XFA"));
  const schema = new Map<string, string>();
  for (const field of doc.getForm().getFields()) {
    schema.set(field.getName(), field.constructor.name);
  }
  return schema;
}

export function compareAcroFormSchemas(schema2025: ReadonlyMap<string, string>, schema2026: ReadonlyMap<string, string>): SchemaParityDiff {
  const added = [...schema2026.keys()].filter((name) => !schema2025.has(name)).sort();
  const removed = [...schema2025.keys()].filter((name) => !schema2026.has(name)).sort();
  const typeChanged: SchemaFieldTypeChange[] = [];
  for (const [name, expectedType] of schema2025) {
    const actualType = schema2026.get(name);
    if (actualType !== undefined && actualType !== expectedType) {
      typeChanged.push({ name, expectedType, actualType });
    }
  }
  typeChanged.sort((a, b) => a.name.localeCompare(b.name));
  return { added, removed, typeChanged, hasDrift: added.length > 0 || removed.length > 0 || typeChanged.length > 0 };
}

function formatDiffSummary(diff: SchemaParityDiff): string {
  const parts: string[] = [];
  if (diff.added.length > 0) parts.push(`added=${diff.added.length} (${diff.added.slice(0, 3).join(", ")})`);
  if (diff.removed.length > 0) parts.push(`removed=${diff.removed.length} (${diff.removed.slice(0, 3).join(", ")})`);
  if (diff.typeChanged.length > 0) {
    const sample = diff.typeChanged.slice(0, 3).map((c) => `${c.name}: ${c.expectedType} -> ${c.actualType}`);
    parts.push(`typeChanged=${diff.typeChanged.length} (${sample.join(", ")})`);
  }
  return parts.join("; ");
}

export async function verify2026FederalSchemaParity(options: VerifySchemaParityOptions = {}): Promise<SchemaParityReport> {
  const rootDir = options.rootDir ?? process.cwd();
  const requireTemplates = options.requireTemplates ?? process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";
  const zeroDriftKeys = options.zeroDriftKeys ?? ZERO_DRIFT_2026_FEDERAL_KEYS;
  const dedicatedKeys = options.dedicatedKeys ?? DEDICATED_2026_FEDERAL_KEYS;

  const manifest2026 = loadFormManifest(2026, rootDir);
  const stagedFederalKeys = [
    ...Object.keys(manifest2026.federal.core),
    ...Object.keys(manifest2026.federal.supporting),
    ...Object.keys(manifest2026.federal.paymentVoucher),
    ...Object.keys(manifest2026.federal.amendment),
  ];
  const zeroDriftSet = new Set(zeroDriftKeys);
  const dedicatedSet = new Set(dedicatedKeys);
  const failures: SchemaParityFailure[] = [];

  for (const key of zeroDriftKeys) {
    if (dedicatedSet.has(key)) {
      failures.push({ formKey: key, reason: "listed in both zero-drift and dedicated 2026 key sets" });
    }
  }
  for (const key of stagedFederalKeys) {
    if (!zeroDriftSet.has(key) && !dedicatedSet.has(key)) {
      failures.push({ formKey: key, reason: "staged 2026 federal template is unclassified in schema-parity gate" });
    }
  }

  const checked: string[] = [];
  const awaitingRelease: string[] = [];
  const dir2025 = resolve(rootDir, "assets", "forms", "2025");
  const dir2026 = resolve(rootDir, "assets", "forms", "2026");

  for (const key of zeroDriftKeys) {
    const entry = manifest2026.downloads[key];
    if (!entry) {
      failures.push({ formKey: key, reason: "missing from config/forms-2026.manifest.json downloads" });
      continue;
    }
    const path2025 = resolve(dir2025, entry.file);
    const path2026 = resolve(dir2026, entry.file);
    const unpinnedNextYear = entry.fetchMode === "next_year" && entry.sha256.length === 0;
    const has2025 = existsSync(path2025);
    const has2026 = existsSync(path2026);
    if (unpinnedNextYear) {
      const matchesRevision = has2026 && (await pdfHasRevisionYear(new Uint8Array(readFileSync(path2026)), manifest2026.taxYear + 1));
      if (!matchesRevision) {
        awaitingRelease.push(key);
        continue;
      }
    }
    if (!has2025 || !has2026) {
      if (requireTemplates) {
        const missing = [!has2025 ? `2025/${entry.file}` : undefined, !has2026 ? `2026/${entry.file}` : undefined]
          .filter((item): item is string => Boolean(item))
          .join(", ");
        failures.push({ formKey: key, reason: `missing template(s): ${missing}` });
      }
      continue;
    }
    const schema2025 = await extractAcroFormSchema(new Uint8Array(readFileSync(path2025)));
    const schema2026 = await extractAcroFormSchema(new Uint8Array(readFileSync(path2026)));
    const diff = compareAcroFormSchemas(schema2025, schema2026);
    if (diff.hasDrift) {
      failures.push({ formKey: key, reason: `AcroForm schema drift vs 2025: ${formatDiffSummary(diff)}`, diff });
    } else {
      checked.push(key);
    }
  }

  return {
    checked,
    dedicated: stagedFederalKeys.filter((key) => dedicatedSet.has(key)),
    awaitingRelease,
    failures,
    ok: failures.length === 0,
  };
}

async function main(): Promise<number> {
  const report = await verify2026FederalSchemaParity();
  if (!report.ok) {
    for (const failure of report.failures) {
      process.stderr.write(`schema-parity-2026 FAIL ${failure.formKey}: ${failure.reason}\n`);
    }
    return 1;
  }
  const awaitingNote = report.awaitingRelease.length > 0 ? `, ${report.awaitingRelease.length} awaiting next-year IRS release` : "";
  process.stdout.write(
    `Checked ${report.checked.length} zero-drift 2026 federal templates (${report.dedicated.length} dedicated 2026 mappers${awaitingNote})\nRESULT ok\n`,
  );
  return 0;
}

if (import.meta.main) {
  process.exit(await main());
}

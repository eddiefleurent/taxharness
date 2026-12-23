import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";

export type TaxHarnessStatus = "implemented" | "engine-only" | "advisory" | "missing" | "out-of-scope";

export const TAXHARNESS_STATUSES: readonly TaxHarnessStatus[] = ["implemented", "engine-only", "advisory", "missing", "out-of-scope"];

const NON_EMPTY_REFS_STATUSES: ReadonlySet<TaxHarnessStatus> = new Set(["implemented", "engine-only"]);
const EMPTY_REFS_STATUSES: ReadonlySet<TaxHarnessStatus> = new Set(["missing", "out-of-scope"]);

const TaxHarnessStatusSchema = z.enum(["implemented", "engine-only", "advisory", "missing", "out-of-scope"]);

const TopicSummarySchema = z.object({
  total: z.number().int().nonnegative(),
  implemented: z.number().int().nonnegative(),
  "engine-only": z.number().int().nonnegative(),
  advisory: z.number().int().nonnegative(),
  missing: z.number().int().nonnegative(),
  "out-of-scope": z.number().int().nonnegative(),
});

const CoverageSummarySchema = z.object({
  totalFederalEntries: z.number().int().nonnegative(),
  byTaxHarnessStatus: z.record(z.string(), z.number().int().nonnegative()),
  byCatalogStatus: z.record(z.string(), z.number().int().nonnegative()),
  byTopic: z.record(z.string(), TopicSummarySchema),
});

const CoverageEntrySchema = z
  .object({
    slug: z.string().min(1),
    category: z.string().min(1),
    catalogStatus: z.string().min(1),
    taxHarnessStatus: TaxHarnessStatusSchema,
    taxHarnessRefs: z.array(z.string()),
  })
  .passthrough();

const CoverageCatalogSchema = z.object({ summary: CoverageSummarySchema, federalEntries: z.array(CoverageEntrySchema) }).passthrough();

export type TopicSummary = z.infer<typeof TopicSummarySchema>;
export type CoverageSummary = z.infer<typeof CoverageSummarySchema>;
export type CoverageEntry = z.infer<typeof CoverageEntrySchema>;
export type CoverageCatalog = z.infer<typeof CoverageCatalogSchema>;

export const DEFAULT_COVERAGE_PATH = "data/reference/everytaxbreak-coverage.json";

function orderedKeys(existing: readonly string[], observed: Iterable<string>): string[] {
  const seen = new Set(existing);
  const extras: string[] = [];
  for (const key of observed) {
    if (!seen.has(key)) {
      seen.add(key);
      extras.push(key);
    }
  }
  extras.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  return [...existing, ...extras];
}

function emptyTopicSummary(): TopicSummary {
  return { total: 0, implemented: 0, "engine-only": 0, advisory: 0, missing: 0, "out-of-scope": 0 };
}

export function recomputeSummary(catalog: CoverageCatalog): CoverageSummary {
  const byTaxHarnessStatus: Record<string, number> = {};
  for (const status of TAXHARNESS_STATUSES) {
    byTaxHarnessStatus[status] = 0;
  }

  const catalogKeys = orderedKeys(
    Object.keys(catalog.summary.byCatalogStatus),
    catalog.federalEntries.map((entry) => entry.catalogStatus),
  );
  const byCatalogStatus: Record<string, number> = {};
  for (const key of catalogKeys) {
    byCatalogStatus[key] = 0;
  }

  const topicKeys = orderedKeys(
    Object.keys(catalog.summary.byTopic),
    catalog.federalEntries.map((entry) => entry.category),
  );
  const byTopic: Record<string, TopicSummary> = {};
  for (const topic of topicKeys) {
    byTopic[topic] = emptyTopicSummary();
  }

  for (const entry of catalog.federalEntries) {
    byTaxHarnessStatus[entry.taxHarnessStatus] = (byTaxHarnessStatus[entry.taxHarnessStatus] ?? 0) + 1;
    byCatalogStatus[entry.catalogStatus] = (byCatalogStatus[entry.catalogStatus] ?? 0) + 1;
    const topicSummary = byTopic[entry.category];
    if (topicSummary !== undefined) {
      topicSummary.total += 1;
      topicSummary[entry.taxHarnessStatus] += 1;
    }
  }

  return { totalFederalEntries: catalog.federalEntries.length, byTaxHarnessStatus, byCatalogStatus, byTopic };
}

function diffRecord(label: string, actual: Record<string, number>, expected: Record<string, number>): string[] {
  const errors: string[] = [];
  const keys = orderedKeys(Object.keys(expected), Object.keys(actual));
  for (const key of keys) {
    const a = actual[key];
    const e = expected[key];
    if (a !== e) {
      errors.push(`${label}.${key}: expected ${String(e)}, found ${String(a)}`);
    }
  }
  return errors;
}

export function validateCoverageTracker(catalog: CoverageCatalog, rootDir: string = process.cwd()): string[] {
  const errors: string[] = [];
  const expected = recomputeSummary(catalog);

  if (catalog.summary.totalFederalEntries !== expected.totalFederalEntries) {
    errors.push(`summary.totalFederalEntries: expected ${expected.totalFederalEntries}, found ${catalog.summary.totalFederalEntries}`);
  }

  errors.push(...diffRecord("summary.byTaxHarnessStatus", catalog.summary.byTaxHarnessStatus, expected.byTaxHarnessStatus));
  errors.push(...diffRecord("summary.byCatalogStatus", catalog.summary.byCatalogStatus, expected.byCatalogStatus));

  const topicKeys = orderedKeys(Object.keys(expected.byTopic), Object.keys(catalog.summary.byTopic));
  for (const topic of topicKeys) {
    const actualTopic = catalog.summary.byTopic[topic];
    const expectedTopic = expected.byTopic[topic];
    if (actualTopic === undefined || expectedTopic === undefined) {
      errors.push(`summary.byTopic["${topic}"]: missing topic entry`);
      continue;
    }
    const fields: readonly (keyof TopicSummary)[] = ["total", ...TAXHARNESS_STATUSES];
    for (const field of fields) {
      if (actualTopic[field] !== expectedTopic[field]) {
        errors.push(`summary.byTopic["${topic}"].${field}: expected ${expectedTopic[field]}, found ${actualTopic[field]}`);
      }
    }
  }

  for (const entry of catalog.federalEntries) {
    if (NON_EMPTY_REFS_STATUSES.has(entry.taxHarnessStatus) && entry.taxHarnessRefs.length === 0) {
      errors.push(`${entry.slug}: status "${entry.taxHarnessStatus}" requires non-empty taxHarnessRefs`);
    }
    if (EMPTY_REFS_STATUSES.has(entry.taxHarnessStatus) && entry.taxHarnessRefs.length > 0) {
      errors.push(`${entry.slug}: status "${entry.taxHarnessStatus}" must have empty taxHarnessRefs`);
    }
    for (const ref of entry.taxHarnessRefs) {
      if (ref.trim().length === 0 || !existsSync(join(rootDir, ref))) {
        errors.push(`${entry.slug}: missing taxHarnessRefs path "${ref}"`);
      }
    }
  }

  return errors;
}

export function parseCoverageCatalog(rawJson: string): CoverageCatalog {
  return CoverageCatalogSchema.parse(JSON.parse(rawJson));
}

function main(argv: string[]): number {
  const rootDir = process.cwd();
  const catalogPath = join(rootDir, DEFAULT_COVERAGE_PATH);
  const raw = readFileSync(catalogPath, "utf8");
  const catalog = parseCoverageCatalog(raw);

  if (argv.includes("--sync")) {
    const rawParsed: unknown = JSON.parse(raw);
    if (typeof rawParsed === "object" && rawParsed !== null && !Array.isArray(rawParsed)) {
      const nextSummary = recomputeSummary(catalog);
      const nextEntries = Object.entries(rawParsed).map(([key, value]) => (key === "summary" ? [key, nextSummary] : [key, value]));
      const nextText = `${JSON.stringify(Object.fromEntries(nextEntries), null, 2)}\n`;
      if (nextText !== raw) {
        writeFileSync(catalogPath, nextText);
        console.log(`Synced summary in ${DEFAULT_COVERAGE_PATH}`);
      } else {
        console.log(`Summary already up to date in ${DEFAULT_COVERAGE_PATH}`);
      }
    }
  }

  const finalCatalog = parseCoverageCatalog(readFileSync(catalogPath, "utf8"));
  const errors = validateCoverageTracker(finalCatalog, rootDir);
  if (errors.length > 0) {
    for (const error of errors) {
      console.error(`coverage-tracker: ${error}`);
    }
    return 1;
  }

  const counts = finalCatalog.summary.byTaxHarnessStatus;
  console.log(
    `coverage-tracker ok: ${finalCatalog.summary.totalFederalEntries} entries ` +
      `(implemented=${counts.implemented ?? 0}, engine-only=${counts["engine-only"] ?? 0}, ` +
      `advisory=${counts.advisory ?? 0}, missing=${counts.missing ?? 0}, out-of-scope=${counts["out-of-scope"] ?? 0})`,
  );
  return 0;
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));

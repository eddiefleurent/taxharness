import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

interface CoverageEntry {
  slug: string;
  category: string;
  taxHarnessStatus: string;
  taxHarnessRefs?: string[];
  notes?: string;
}

interface CoverageCatalog {
  summary: { byTaxHarnessStatus: Record<string, number>; byTopic: Record<string, Record<string, number>> };
  federalEntries: CoverageEntry[];
}

const CATALOG_PATH = join(process.cwd(), "data/reference/everytaxbreak-coverage.json");

describe("everytaxbreak-coverage.json catalog invariants", () => {
  it("tracks reconciled engine-only entries and accurate summary counts", async () => {
    const catalog = JSON.parse(await readFile(CATALOG_PATH, "utf8")) as CoverageCatalog;
    const engineOnly = catalog.federalEntries
      .filter((entry) => entry.taxHarnessStatus === "engine-only")
      .map((entry) => entry.slug)
      .sort();
    expect(engineOnly).toEqual([]);
    expect(catalog.summary.byTaxHarnessStatus["engine-only"]).toBe(0);
    for (const slug of ["added-standard-deduction-for-blindness", "joint-rates-after-a-spouse-dies"]) {
      const entry = catalog.federalEntries.find((item) => item.slug === slug);
      expect(entry?.taxHarnessStatus).toBe("implemented");
    }

    const counted: Record<string, number> = {};
    for (const entry of catalog.federalEntries) {
      counted[entry.taxHarnessStatus] = (counted[entry.taxHarnessStatus] ?? 0) + 1;
    }
    for (const [status, expected] of Object.entries(catalog.summary.byTaxHarnessStatus)) {
      expect(counted[status] ?? 0).toBe(expected);
    }
  });

  it("points every taxHarnessRefs path at a file that exists", async () => {
    const catalog = JSON.parse(await readFile(CATALOG_PATH, "utf8")) as CoverageCatalog;
    const missingFiles = catalog.federalEntries.flatMap((entry) =>
      (entry.taxHarnessRefs ?? []).filter((ref) => !existsSync(join(process.cwd(), ref))).map((ref) => `${entry.slug}:${ref}`),
    );
    expect(missingFiles).toEqual([]);
  });
});

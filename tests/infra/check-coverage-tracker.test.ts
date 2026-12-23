import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type CoverageCatalog,
  DEFAULT_COVERAGE_PATH,
  parseCoverageCatalog,
  recomputeSummary,
  validateCoverageTracker,
} from "../../scripts/verify/check-coverage-tracker.js";

function makeValidCatalog(): CoverageCatalog {
  return {
    schemaVersion: "1.0.0",
    generatedFrom: { snapshotUpdated: "2026-12-16" },
    recordCountDiscrepancy: { breaksJsonCount: 4 },
    summary: {
      totalFederalEntries: 4,
      byTaxHarnessStatus: { implemented: 1, "engine-only": 1, advisory: 0, missing: 1, "out-of-scope": 1 },
      byCatalogStatus: { "2027": 0, open: 3, ended: 1 },
      byTopic: {
        Investing: { total: 2, implemented: 1, "engine-only": 0, advisory: 0, missing: 1, "out-of-scope": 0 },
        "Every year": { total: 2, implemented: 0, "engine-only": 1, advisory: 0, missing: 0, "out-of-scope": 1 },
      },
    },
    federalEntries: [
      {
        slug: "sample-implemented",
        category: "Investing",
        catalogStatus: "open",
        taxHarnessStatus: "implemented",
        taxHarnessRefs: ["package.json"],
      },
      {
        slug: "sample-engine-only",
        category: "Every year",
        catalogStatus: "open",
        taxHarnessStatus: "engine-only",
        taxHarnessRefs: ["Makefile"],
      },
      { slug: "sample-missing", category: "Investing", catalogStatus: "open", taxHarnessStatus: "missing", taxHarnessRefs: [] },
      { slug: "sample-out-of-scope", category: "Every year", catalogStatus: "ended", taxHarnessStatus: "out-of-scope", taxHarnessRefs: [] },
    ],
    statesSummary: { totalStates: 51 },
  };
}

describe("check-coverage-tracker", () => {
  it("passes validation on data/reference/everytaxbreak-coverage.json", async () => {
    const raw = await readFile(join(process.cwd(), DEFAULT_COVERAGE_PATH), "utf8");
    const catalog = parseCoverageCatalog(raw);
    expect(validateCoverageTracker(catalog, process.cwd())).toEqual([]);
  });

  it("recomputes summary deterministically while preserving key order", () => {
    const catalog = makeValidCatalog();
    const first = recomputeSummary(catalog);
    const second = recomputeSummary({ ...catalog, summary: first });
    expect(first).toEqual(catalog.summary);
    expect(second).toEqual(first);
    expect(Object.keys(first.byTaxHarnessStatus)).toEqual(["implemented", "engine-only", "advisory", "missing", "out-of-scope"]);
    expect(Object.keys(first.byCatalogStatus)).toEqual(["2027", "open", "ended"]);
    expect(Object.keys(first.byTopic)).toEqual(["Investing", "Every year"]);
  });

  it("rejects mismatched summary counts", () => {
    const catalog = makeValidCatalog();
    catalog.summary.totalFederalEntries = 99;
    catalog.summary.byTaxHarnessStatus.implemented = 2;
    const investing = catalog.summary.byTopic.Investing;
    if (investing !== undefined) {
      investing.missing = 5;
    }

    const errors = validateCoverageTracker(catalog, process.cwd());
    expect(errors.some((e) => e.includes("summary.totalFederalEntries"))).toBe(true);
    expect(errors.some((e) => e.includes("summary.byTaxHarnessStatus.implemented"))).toBe(true);
    expect(errors.some((e) => e.includes('summary.byTopic["Investing"].missing'))).toBe(true);
  });

  it("rejects missing file paths in taxHarnessRefs", () => {
    const catalog = makeValidCatalog();
    const first = catalog.federalEntries[0];
    if (first !== undefined) {
      first.taxHarnessRefs = ["src/tax/does-not-exist.ts"];
    }

    const errors = validateCoverageTracker(catalog, process.cwd());
    expect(errors).toEqual(['sample-implemented: missing taxHarnessRefs path "src/tax/does-not-exist.ts"']);
  });

  it("rejects empty taxHarnessRefs on implemented and engine-only entries", () => {
    const catalog = makeValidCatalog();
    const implemented = catalog.federalEntries[0];
    const engineOnly = catalog.federalEntries[1];
    if (implemented !== undefined) implemented.taxHarnessRefs = [];
    if (engineOnly !== undefined) engineOnly.taxHarnessRefs = [];

    const errors = validateCoverageTracker(catalog, process.cwd());
    expect(errors).toEqual([
      'sample-implemented: status "implemented" requires non-empty taxHarnessRefs',
      'sample-engine-only: status "engine-only" requires non-empty taxHarnessRefs',
    ]);
  });

  it("rejects non-empty taxHarnessRefs on missing and out-of-scope entries", () => {
    const catalog = makeValidCatalog();
    const missing = catalog.federalEntries[2];
    const outOfScope = catalog.federalEntries[3];
    if (missing !== undefined) missing.taxHarnessRefs = ["package.json"];
    if (outOfScope !== undefined) outOfScope.taxHarnessRefs = ["Makefile"];

    const errors = validateCoverageTracker(catalog, process.cwd());
    expect(errors).toEqual([
      'sample-missing: status "missing" must have empty taxHarnessRefs',
      'sample-out-of-scope: status "out-of-scope" must have empty taxHarnessRefs',
    ]);
  });
});

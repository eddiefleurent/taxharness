import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import {
  assertCliffCatalogShape,
  assertTaxCliffReport,
  createFastPathStateCalculator,
  enumerateCliffTasks,
  resolveFormalWorkerCount,
  stateScenarios,
  sweepTaxCliffs,
  sweepTaxCliffsSharded,
} from "../../formal/states/cliff-catalog.js";
import { type FilingStatus, type TaxYear, US_STATE_CODES } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const execFileAsync = promisify(execFile);

async function sweepFederal2026(): Promise<ReturnType<typeof sweepTaxCliffs>> {
  const options = { taxYears: [2026] as const, filingStatuses: ["mfj"] as const, seed: 0x5a7441 };
  const workers = resolveFormalWorkerCount(enumerateCliffTasks("federal", options).length);
  if (workers <= 1) return sweepTaxCliffs("federal", options);
  const script = `import { sweepTaxCliffsSharded } from "./formal/states/cliff-catalog.ts"; const report = await sweepTaxCliffsSharded("federal", ${JSON.stringify(options)}); process.stdout.write(JSON.stringify(report));`;
  const { stdout } = await execFileAsync("bun", ["-e", script], {
    cwd: process.cwd(),
    env: { ...process.env, TAXHARNESS_FORMAL_WORKERS: String(workers) },
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(stdout) as ReturnType<typeof sweepTaxCliffs>;
}

describe("statutory tax cliff catalog", () => {
  it("observes sampled federal thresholds and regains pre-cliff income", async () => {
    const report = await sweepFederal2026();
    expect(report.catalog.some(({ rule }) => rule.includes("second rate phase-down"))).toBe(true);
    assertTaxCliffReport(report);
    assertCliffCatalogShape("federal", report, false);
  }, 60_000);

  it("checks sampled resident state cliffs and recovery against actual net tax", async () => {
    const report = await sweepTaxCliffsSharded("state", {
      taxYears: [2025],
      filingStatuses: ["single"],
      states: ["AZ", "NE", "SC"],
      seed: 0x57a7e,
    });
    expect(report.catalog).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ jurisdiction: "AZ", thresholdCents: 1_250_001 }),
        expect.objectContaining({ jurisdiction: "SC", taxYears: [2025], thresholdCents: 3_680_000, maxDropCents: 599 }),
      ]),
    );
    assertTaxCliffReport(report);
    assertCliffCatalogShape("state", report, false);
  }, 60_000);

  it("accepts immediately recovering 1-cent multi-line rounding steps and rejects real unlisted drops", async () => {
    const tax = (amount: number) =>
      calculateReturn({
        taxYear: 2022,
        filingStatus: "single",
        state: "none",
        roundingMode: "cents",
        w2s: [{ id: "w", owner: "primary", employer: "Cliff fixture", box1WagesCents: amount, box2FedWithheldCents: 0 }],
      }).federal.totalTaxCents;

    const incomes: number[] = [];
    runProperty({
      name: "multi-line 1-cent rounding recovery",
      runs: 3,
      baseSeed: 0x37_009,
      generate: (rng) => 25_000_055 + 1_000 * rng.int(0, 200),
      check: (income) => {
        expect(tax(income + 1) - tax(income)).toBe(2);
        expect(income + 2 - tax(income + 2)).toBeGreaterThanOrEqual(income - tax(income));
        incomes.push(income);
      },
    });
    const report = await sweepTaxCliffsSharded("federal", {
      taxYears: [2022],
      filingStatuses: ["single"],
      additionalCentersCents: incomes,
    });
    expect(report.findings).toEqual([]);
    expect(() => assertTaxCliffReport(report)).not.toThrow();

    expect(() =>
      assertTaxCliffReport({
        catalog: [],
        observed: 0,
        comparisons: 1,
        findings: [
          {
            kind: "unlisted",
            jurisdiction: "federal",
            taxYear: 2025,
            filingStatus: "single",
            scenario: "wages",
            beforeCents: 25_000_000,
            afterCents: 25_000_001,
            dropCents: 2,
          },
        ],
      }),
    ).toThrow(/unlisted federal\/2025\/single\/wages/);
  }, 60_000);

  it("matches full calculateReturn for fast-path state cliff scenarios across all 51 states and variants", () => {
    const cases: Array<{ state: (typeof US_STATE_CODES)[number]; taxYear: TaxYear; filingStatus: FilingStatus }> = [
      ...US_STATE_CODES.map((state) => ({ state, taxYear: 2025 as TaxYear, filingStatus: "single" as FilingStatus })),
      { state: "AL", taxYear: 2025, filingStatus: "mfj" },
      { state: "OR", taxYear: 2025, filingStatus: "mfj" },
      { state: "MO", taxYear: 2025, filingStatus: "mfj" },
      { state: "IA", taxYear: 2022, filingStatus: "single" },
      { state: "IA", taxYear: 2022, filingStatus: "mfj" },
      { state: "MD", taxYear: 2025, filingStatus: "mfj" },
      { state: "VT", taxYear: 2025, filingStatus: "mfj" },
      { state: "NE", taxYear: 2023, filingStatus: "single" },
    ];
    const seenVariantIds = new Set<string>();
    const skippedNonFastPathIds = new Set<string>();

    for (const row of cases) {
      for (const scenario of stateScenarios(row, [], { boundaries: false })) {
        const fastEvaluate = createFastPathStateCalculator(scenario);
        if (!fastEvaluate) {
          skippedNonFastPathIds.add(`${row.state}/${scenario.id}`);
          continue;
        }
        seenVariantIds.add(`${row.state}/${scenario.id}`);
        const minimum = scenario.minimum ?? 0;
        const probes = [minimum, minimum + 1, minimum + 1_500_000, minimum + 6_500_000, minimum + 22_000_000, minimum + 100_000_000];
        for (const income of probes) {
          const fast = fastEvaluate(income);
          const full = calculateReturn(scenario.inputAt(income)).state;
          expect(fast.taxableIncomeCents, `${row.state}/${row.taxYear}/${row.filingStatus}/${scenario.id}@${income}`).toBe(
            full.taxableIncomeCents,
          );
          expect(fast.totalTaxCents, `${row.state}/${row.taxYear}/${row.filingStatus}/${scenario.id}@${income}`).toBe(full.totalTaxCents);
          expect(fast.refundableCreditsCents ?? 0, `${row.state}/${row.taxYear}/${row.filingStatus}/${scenario.id}@${income}`).toBe(
            full.refundableCreditsCents ?? 0,
          );
        }
      }
    }

    expect(seenVariantIds.has("MD/capital-gain")).toBe(true);
    expect(seenVariantIds.has("VT/treasury")).toBe(true);
    expect(skippedNonFastPathIds.has("NE/care")).toBe(true);
    expect(skippedNonFastPathIds.has("NE/social-security")).toBe(true);
  }, 60_000);
});

import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Comparison, type compareOracles, normalizeTaxHarness } from "../../scripts/oracles/compare.js";
import { mapToPolicyEngine, mapToPolicyEngineRich, type PolicyEngineInput } from "../../scripts/oracles/mapper.js";
import {
  buildStateLeaderboard,
  formatStateLeaderboard,
  generateStateRichVectors,
  parseStateFilter,
  STATE_RICH_FILING_STATUSES,
  STATE_RICH_PROFILES,
  STATE_RICH_YEARS,
} from "../../scripts/oracles/state-rich.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";

const runner = "scripts/oracles/oracle-external.ts";

function withTempDir(run: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), "taxharness-state-rich-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

describe("state-rich vector generator", () => {
  it("generates 12 profiles x 5 filing statuses x 42 calculated states for TY2024 through TY2026", () => {
    expect(CALCULATED_STATES).toHaveLength(42);
    expect(STATE_RICH_PROFILES).toHaveLength(12);
    expect(STATE_RICH_FILING_STATUSES).toHaveLength(5);
    expect(STATE_RICH_FILING_STATUSES).toContain("qss");

    const singleYear = generateStateRichVectors({ year: 2025 });
    expect(singleYear).toHaveLength(42 * 5 * 12);

    const allYears = generateStateRichVectors({ years: STATE_RICH_YEARS });
    expect(allYears).toHaveLength(3 * 42 * 5 * 12);
    expect(new Set(allYears.map((v) => v.taxsimid)).size).toBe(allYears.length);
    expect(new Set(allYears.map((v) => v.stratum.state)).size).toBe(42);
    expect(new Set(allYears.map((v) => v.stratum.filingStatus)).size).toBe(5);
    expect(new Set(allYears.map((v) => v.stratum.profile)).size).toBe(12);
    expect(new Set(allYears.map((v) => v.stratum.taxYear))).toEqual(new Set([2024, 2025, 2026]));
  });

  it("parses and validates comma-separated --states filters", () => {
    expect(parseStateFilter(undefined)).toEqual([...CALCULATED_STATES]);
    expect(parseStateFilter("ca, ny , CA")).toEqual(["CA", "NY"]);
    expect(() => parseStateFilter("TX")).toThrow(/Unsupported --states/);
    expect(() => parseStateFilter(" , ")).toThrow(/comma-separated/);
  });

  it("calculates finite TaxHarness state tax for all 42 calculated states across all profiles and statuses for TY2024 through TY2026", () => {
    const vectors = generateStateRichVectors({ years: STATE_RICH_YEARS });
    for (const { draft } of vectors) {
      const result = calculateReturn(draft);
      const amounts = normalizeTaxHarness(result);
      expect(Number.isFinite(amounts.fiitax)).toBe(true);
      expect(amounts.siitax).not.toBeNull();
      expect(Number.isFinite(amounts.siitax)).toBe(true);
    }
  }, 30_000);
});

describe("PolicyEngine-US rich payload mapping", () => {
  it("maps all 12 profiles cleanly without TAXSIM filter rejections", () => {
    const vectors = generateStateRichVectors({ states: ["CA"], year: 2025 });
    const byKey = new Map(vectors.map((v) => [`${v.stratum.filingStatus}:${v.stratum.profile}`, v]));

    for (const vector of vectors) {
      const mapped = mapToPolicyEngineRich(vector.draft, vector.taxsimid);
      expect("input" in mapped).toBe(true);
    }

    const expectInput = (key: string): PolicyEngineInput => {
      const vector = byKey.get(key);
      if (!vector) throw new Error(`Missing vector ${key}`);
      const mapped = mapToPolicyEngineRich(vector.draft, vector.taxsimid);
      if ("scopeGap" in mapped) throw new Error(mapped.scopeGap);
      return mapped.input;
    };

    const itemized = expectInput("mfj:itemized");
    expect(mapToPolicyEngine(byKey.get("mfj:itemized")!.draft, 1)).toHaveProperty("scopeGap");
    expect(itemized.situation.tax_units.filer).toMatchObject({
      takes_up_aca_if_eligible: { 2025: false },
      state_and_local_sales_or_income_tax: { 2025: 0 },
    });
    expect(itemized.situation.people.primary).toMatchObject({
      medicare_part_b_enrolled: { 2025: false },
      employment_income: { 2025: 140_000 },
      deductible_mortgage_interest: { 2025: 22_000 },
      real_estate_taxes: { 2025: 9_000 },
      charitable_cash_donations: { 2025: 6_000 },
    });
    expect(itemized.situation.people.spouse).toMatchObject({
      medicare_part_b_enrolled: { 2025: false },
      employment_income: { 2025: 80_000 },
    });

    const senior = expectInput("mfj:senior_ss");
    expect(senior.situation.people.primary).toMatchObject({ age: { 2025: 67 }, social_security_retirement: { 2025: 28_000 } });
    expect(senior.situation.people.spouse).toMatchObject({ age: { 2025: 67 }, social_security_retirement: { 2025: 18_000 } });

    const retiree = expectInput("mfj:retiree_1099r");
    expect(retiree.situation.people.primary).toMatchObject({ age: { 2025: 67 }, taxable_private_pension_income: { 2025: 45_000 } });
    expect(retiree.situation.people.primary?.taxable_pension_income).toBeUndefined();
    expect(retiree.situation.people.spouse).toMatchObject({ age: { 2025: 67 }, taxable_ira_distributions: { 2025: 15_000 } });

    const investor = expectInput("single:investor_ltcg");
    expect(investor.situation.people.primary).toMatchObject({
      long_term_capital_gains: { 2025: 50_000 },
      qualified_dividend_income: { 2025: 10_000 },
      non_qualified_dividend_income: { 2025: 2_000 },
      taxable_interest_income: { 2025: 3_000 },
    });

    const selfEmployed = expectInput("single:self_employed");
    expect(selfEmployed.situation.people.primary).toMatchObject({ self_employment_income: { 2025: 95_000 } });

    const lowIncome = expectInput("hoh:low_income_family");
    expect(lowIncome.situation.tax_units.filer).toMatchObject({
      members: ["primary", "dependent1", "dependent2"],
      filing_status: { 2025: "HEAD_OF_HOUSEHOLD" },
      tax_unit_childcare_expenses: { 2025: 4_000 },
    });
    expect(lowIncome.situation.people.dependent1).toMatchObject({ age: { 2025: 6 }, tax_unit_role_input: { 2025: "DEPENDENT" } });
    expect(lowIncome.situation.people.dependent2).toMatchObject({ age: { 2025: 10 }, tax_unit_role_input: { 2025: "DEPENDENT" } });

    const highIncome = expectInput("single:high_income");
    expect(highIncome.situation.people.primary).toMatchObject({
      employment_income: { 2025: 650_000 },
      long_term_capital_gains: { 2025: 200_000 },
      qualified_dividend_income: { 2025: 40_000 },
    });

    const youngChild = expectInput("mfj:young_child_credit");
    expect(youngChild.situation.tax_units.filer).toMatchObject({
      members: ["primary", "spouse", "dependent1"],
      tax_unit_childcare_expenses: { 2025: 2_000 },
    });
    expect(youngChild.situation.people).toMatchObject({
      primary: { employment_income: { 2025: 18_000 } },
      spouse: { employment_income: { 2025: 6_000 } },
      dependent1: { age: { 2025: 3 } },
    });

    const pensionSs = expectInput("mfj:retiree_pension_ss");
    expect(pensionSs.situation.people).toMatchObject({
      primary: {
        age: { 2025: 68 },
        taxable_private_pension_income: { 2025: 35_000 },
        social_security_retirement: { 2025: 24_000 },
        real_estate_taxes: { 2025: 5_000 },
      },
      spouse: { age: { 2025: 68 }, taxable_ira_distributions: { 2025: 12_000 }, social_security_retirement: { 2025: 14_000 } },
    });
    const singlePensionSs = expectInput("single:retiree_pension_ss");
    expect(singlePensionSs.situation.people.primary).toMatchObject({ taxable_ira_distributions: { 2025: 12_000 } });
    expect(singlePensionSs.situation.people.spouse).toBeUndefined();

    const millionaire = expectInput("mfj:millionaire_surtax");
    expect(millionaire.situation.people).toMatchObject({
      primary: { employment_income: { 2025: 1_250_000 }, long_term_capital_gains: { 2025: 150_000 } },
      spouse: { employment_income: { 2025: 250_000 } },
    });

    const business = expectInput("mfj:business_owner_homeowner");
    expect(business.situation.people).toMatchObject({
      primary: {
        self_employment_income: { 2025: 180_000 },
        deductible_mortgage_interest: { 2025: 18_000 },
        real_estate_taxes: { 2025: 8_500 },
      },
      spouse: { employment_income: { 2025: 35_000 } },
    });

    const qssStandard = expectInput("qss:standard_w2");
    expect(qssStandard.situation.people.spouse).toBeUndefined();
    expect(qssStandard.situation.tax_units.filer).toMatchObject({
      members: ["primary", "dependent1"],
      filing_status: { 2025: "SURVIVING_SPOUSE" },
    });
  });
});

describe("per-state discrepancy leaderboard", () => {
  it("aggregates siitax deltas, sorts by outlier count then maxAbsDiff, and formats output", () => {
    const comparisons: Comparison[] = [
      {
        taxsimid: 1,
        stratum: { state: "CA", filingStatus: "single", taxYear: 2025, profile: "itemized" },
        field: "fiitax",
        externalDelta: 9999,
        withinTolerance: false,
      },
      {
        taxsimid: 1,
        stratum: { state: "CA", filingStatus: "single", taxYear: 2025, profile: "itemized" },
        field: "siitax",
        externalDelta: -250.5,
        withinTolerance: false,
      },
      {
        taxsimid: 2,
        stratum: { state: "CA", filingStatus: "mfj", taxYear: 2025, profile: "senior_ss" },
        field: "siitax",
        externalDelta: 0.5,
        withinTolerance: true,
      },
      {
        taxsimid: 3,
        stratum: { state: "NY", filingStatus: "single", taxYear: 2025, profile: "high_income" },
        field: "siitax",
        externalDelta: 1200,
        withinTolerance: false,
      },
      {
        taxsimid: 4,
        stratum: { state: "NY", filingStatus: "mfj", taxYear: 2025, profile: "retiree_1099r" },
        field: "siitax",
        externalDelta: -300,
        withinTolerance: false,
      },
      {
        taxsimid: 5,
        stratum: { state: "NC", filingStatus: "single", taxYear: 2025, profile: "standard_w2" },
        field: "siitax",
        externalDelta: 500,
        withinTolerance: false,
      },
      {
        taxsimid: 6,
        stratum: { state: "NC", filingStatus: "mfj", taxYear: 2025, profile: "low_income_family" },
        field: "siitax",
        externalDelta: -100,
        category: "known_scope_gap",
        reason: "scope",
      },
    ];

    const leaderboard = buildStateLeaderboard(comparisons, 1);
    expect(leaderboard).toMatchObject({ tolerance: 1, stateCount: 3, totalCompared: 5, totalOutliers: 4, totalScopeGaps: 1 });
    expect(leaderboard.states.map((s) => s.state)).toEqual(["NY", "NC", "CA"]);
    expect(leaderboard.states[0]).toMatchObject({ state: "NY", outliers: 2, compared: 2, maxAbsDiff: 1200, meanAbsDiff: 750 });
    expect(leaderboard.states[1]).toMatchObject({ state: "NC", outliers: 1, compared: 1, scopeGaps: 1, maxAbsDiff: 500 });
    expect(leaderboard.states[2]).toMatchObject({
      state: "CA",
      outliers: 1,
      compared: 2,
      withinTolerance: 1,
      maxAbsDiff: 250.5,
      meanAbsDiff: 125.5,
    });

    const formatted = formatStateLeaderboard(leaderboard);
    expect(formatted).toContain("State-Rich Discrepancy Leaderboard");
    expect(formatted).toContain("NY");
    expect(formatted).toContain("high_income(1,$1200)");
  });
});

describe("oracle-external --state-rich CLI", () => {
  it("runs --state-rich --dry-run offline and replays synthetic external output with leaderboard JSON", () =>
    withTempDir((directory) => {
      const dryOut = execFileSync("bun", [runner, "--state-rich", "--dry-run", "--states", "CA,NY", "--year", "2025", "--out", directory], {
        encoding: "utf8",
      });
      expect(JSON.parse(dryOut)).toMatchObject({
        mode: "state-rich",
        year: 2025,
        states: 2,
        cases: 120,
        externalInputs: 120,
        scopeGaps: 0,
      });

      const inputs: PolicyEngineInput[] = JSON.parse(readFileSync(join(directory, "policyengine-input.json"), "utf8"));
      expect(inputs).toHaveLength(120);

      const externalPath = join(directory, "external.json");
      writeFileSync(
        externalPath,
        JSON.stringify(
          inputs.map((row) => ({
            taxsimid: row.taxsimid,
            year: row.year,
            state: row.state,
            fiitax: 0,
            siitax: row.state === 33 ? 99999 : 0,
          })),
        ),
      );

      const jsonOutPath = join(directory, "rich-leaderboard.json");
      const stdout = execFileSync(
        "bun",
        [runner, "--state-rich", "--external", externalPath, "--states", "CA,NY", "--year", "2025", "--out", jsonOutPath],
        { encoding: "utf8" },
      );
      expect(stdout).toContain("State-Rich Discrepancy Leaderboard");
      expect(stdout).toContain("NY");

      const report: {
        mode: string;
        year: number;
        leaderboard: ReturnType<typeof buildStateLeaderboard>;
        comparisons: ReturnType<typeof compareOracles>["comparisons"];
      } = JSON.parse(readFileSync(jsonOutPath, "utf8"));
      expect(report.mode).toBe("state-rich");
      expect(report.year).toBe(2025);
      expect(report.leaderboard.stateCount).toBe(2);
      expect(report.leaderboard.states[0]?.state).toBe("NY");

      const manifest: {
        schemaVersion: string;
        source: string;
        cells: { id: string; filingStatus: string; residency: string; status: string; checks: number }[];
      } = JSON.parse(readFileSync(join(directory, "execution-manifest.json"), "utf8"));
      expect(manifest.schemaVersion).toBe("1.0.0");
      expect(manifest.source).toBe("external_state_rich");
      expect(manifest.cells).toHaveLength(10);
      expect(manifest.cells.some((cell) => cell.id === "CA:qss:full_year" && cell.checks === 12)).toBe(true);
      expect(manifest.cells.some((cell) => cell.id === "NY:qss:full_year" && cell.status === "failed")).toBe(true);
    }));

  it("rejects invalid flag combinations with a nonzero exit code", () => {
    const badStates = spawnSync("bun", [runner, "--dry-run", "--states", "CA"], { encoding: "utf8" });
    expect(badStates.status).toBe(1);
    const badTaxsim = spawnSync("bun", [runner, "--state-rich", "--external", "x.json", "--taxsim", "y.csv"], { encoding: "utf8" });
    expect(badTaxsim.status).toBe(1);
  });
});

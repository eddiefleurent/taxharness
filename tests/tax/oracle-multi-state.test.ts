import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  classifyMultiState,
  generateMultiStateVectors,
  type MultiStateOracleRow,
  type MultiStateVector,
  oracleCasesFor,
  summarizeTaxHarness,
  type TaxHarnessMultiState,
} from "../../scripts/oracles/multi-state.js";
import { methodFor } from "../../scripts/oracles/multi-state-methods.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES } from "../../src/tax/states/registry.js";

const vectors = generateMultiStateVectors();

function vector(id: string): MultiStateVector {
  const found = vectors.find((entry) => entry.id === id);
  if (!found) throw new Error(`No vector ${id}`);
  return found;
}

const rows = (...entries: MultiStateOracleRow[]) => new Map(entries.map((entry) => [entry.id, entry]));
const taxharness = (stateNet: number, residentNet = stateNet): TaxHarnessMultiState => ({ stateNet, residentNet, federalUnchanged: true });

const STUB = `
class Simulation:
    def __init__(self, situation):
        self.filer = situation["tax_units"]["filer"]
        self.head = situation["people"]["primary"]

    def calculate(self, name, year):
        fixed = {"adjusted_gross_income": 100000, "state_income_tax": 4000, "zz_refund": 200, "zz_flat": 10,
                 "zz_taxable": 80000, "zz_taxable_person": 80000, "zz_gross": 4567,
                 "id_taxable_income": 64250, "id_grocery_credit": 155, "id_pbf": 10}
        override = self.filer.get(name) or self.head.get(name)
        if override:
            return [override[str(year)]]
        if name == "zz_before_credits":
            return [0.05 * self.calculate("zz_taxable", year)[0]]
        if name == "zz_before_credits_with_credit":
            return [0.05 * self.calculate("zz_taxable", year)[0] + 100]
        if name == "zz_before_credits_person":
            return [0.05 * self.calculate("zz_taxable_person", year)[0], 0]
        if name == "zz_before_credits_high":
            return [0.05 * self.calculate("zz_taxable", year)[0] + 500]
        if name == "id_income_tax_before_non_refundable_credits":
            return [0.053 * max(0, self.calculate("id_taxable_income", year)[0] - 4811)]
        if name == "state_income_tax" and self.filer.get("idaho"):
            return [0.053 * (64250 - 4811) - 155 + 10]
        return [fixed[name]]
`;

function runBridge(cases: object[]): Map<string, MultiStateOracleRow> {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-multi-state-"));
  try {
    mkdirSync(join(dir, "policyengine_us"));
    writeFileSync(join(dir, "policyengine_us", "__init__.py"), STUB);
    const input = join(dir, "input.json");
    writeFileSync(input, JSON.stringify(cases));
    const child = spawnSync("python3", [resolve("scripts/oracles/run_policyengine_multi_state.py"), input], {
      encoding: "utf8",
      env: { ...process.env, PYTHONPATH: dir, PYTHONDONTWRITEBYTECODE: "1" },
    });
    if (child.status !== 0) throw new Error(child.stderr);
    const parsed: MultiStateOracleRow[] = JSON.parse(child.stdout);
    return new Map(parsed.map((row) => [row.id, row]));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const bridgeCase = (id: string, method: object) => ({
  id,
  year: 2025,
  ratio: 0.4,
  source: 40_000,
  method,
  situation: { people: { primary: {} }, tax_units: { filer: {} } },
});

describe("multi-state oracle vectors", () => {
  it("covers every calculated state as a nonresident, a part-year resident and a home state", () => {
    for (const state of CALCULATED_STATES) {
      for (const residency of ["nonresident", "part_year", "full_year"]) {
        expect(vectors.some((entry) => entry.state === state && entry.residency === residency)).toBe(true);
      }
    }
    expect(new Set(vectors.map(({ id }) => id)).size).toBe(vectors.length);
  });

  it("sources whole cents and shares that need no rounding, and allocates a mover's full income", () => {
    for (const entry of vectors) {
      expect(Number.isSafeInteger(entry.sourceCents)).toBe(true);
      if (!entry.exempt) expect((entry.sourceCents * 100) % entry.incomeCents).toBe(0);
      if (entry.residency !== "part_year") continue;
      const allocated = (entry.draft.partYearStates ?? []).map((row) => row.stateSourceIncomeCents ?? 0);
      expect(allocated.reduce((left, right) => left + right, 0)).toBe(entry.incomeCents);
    }
  });

  it("sends PolicyEngine a full-year resident return for each state it prices", () => {
    const cases = oracleCasesFor(vector("PA:single:resident_two_work_states"));
    expect(cases.map(({ state, ratio }) => [state, ratio])).toEqual([
      ["PA", 1],
      ["NY", 0.2],
      ["GA", 0.1],
    ]);
    expect(cases.every(({ draft, state }) => draft.state === state && draft.partYearStates === undefined)).toBe(true);
    expect(oracleCasesFor(vector("NJ:single:mid_year_mover"))).toEqual([]);
    expect(oracleCasesFor(vector("KY:single:reciprocal_commuter:IN"))).toEqual([]);
  });
});

describe("PolicyEngine multi-state bridge", () => {
  it("applies each statutory method to hand-computed amounts", () => {
    const taxable = { kind: "apportioned_income", entity: "tax_unit", taxableVariable: "zz_taxable" };
    const result = runBridge([
      bridgeCase("ratio", { kind: "ratio_of_tax" }),
      bridgeCase("credits", { kind: "ratio_of_tax", residentOnlyCredits: ["zz_refund"], unproratedTaxes: ["zz_flat"] }),
      bridgeCase("surtax", { kind: "ratio_of_tax", surtax: { taxableVariable: "zz_taxable", rate: 0.0225 } }),
      bridgeCase("rounded", { kind: "ratio_of_tax", roundedRate: { taxableVariable: "zz_taxable", taxVariable: "zz_gross", decimals: 4 } }),
      bridgeCase("prorated", { ...taxable, taxVariable: "zz_before_credits", deductions: "prorated" }),
      bridgeCase("full", { ...taxable, taxVariable: "zz_before_credits", deductions: "full" }),
      bridgeCase("credit", { ...taxable, taxVariable: "zz_before_credits_with_credit", deductions: "prorated" }),
      bridgeCase("person", {
        kind: "apportioned_income",
        entity: "person",
        taxableVariable: "zz_taxable_person",
        taxVariable: "zz_before_credits_person",
        deductions: "prorated",
      }),
      bridgeCase("home", { kind: "resident", refundableCredits: ["zz_refund"], unproratedTaxes: ["zz_flat"] }),
    ]);
    const expected = Object.fromEntries([...result].map(([id, row]) => [id, row.expected]));
    expect(expected).toEqual({
      ratio: 1_600,
      credits: 1_686,
      surtax: 2_320,
      rounded: 1_600.4,
      prorated: 1_600,
      full: 1_000,
      credit: 1_660,
      person: 1_600,
      home: 4_190,
    });
  });
});

describe("PolicyEngine multi-state bridge credits and flat taxes on apportioned income", () => {
  it("floors only nonrefundable credits, then prorates or drops refundable ones and adds flat taxes whole", () => {
    const method = {
      kind: "apportioned_income",
      entity: "tax_unit",
      taxableVariable: "zz_taxable",
      taxVariable: "zz_before_credits_high",
      deductions: "prorated",
      unproratedTaxes: ["zz_flat"],
    };
    const result = runBridge([
      bridgeCase("part_year", { ...method, refundableCredits: ["zz_refund"] }),
      bridgeCase("nonresident", { ...method, residentOnlyCredits: ["zz_refund"] }),
    ]);
    expect(result.get("part_year")?.expected).toBe(1_906);
    expect(result.get("nonresident")?.expected).toBe(1_986);
  });

  it("applies Idaho's schedule to Idaho taxable income instead of prorating resident tax", () => {
    const idahoCase = (residency: "nonresident" | "part_year") => ({
      id: residency,
      year: 2025,
      ratio: 0.25,
      source: 25_000,
      method: methodFor("ID", residency).method,
      situation: { people: { primary: {} }, tax_units: { filer: { idaho: true } } },
    });
    const result = runBridge([idahoCase("nonresident"), idahoCase("part_year")]);
    expect(result.get("nonresident")?.expected).toBe(606.33);
    expect(result.get("part_year")?.expected).toBe(567.58);
  });
});

describe("multi-state classification", () => {
  const commuter = vector("GA:single:no_tax_home_commuter");

  it("separates matches, inherited baseline differences and unexplained ones", () => {
    const oracle = rows({ id: commuter.id, resident: 2_000, expected: 1_100 });
    expect(classifyMultiState(commuter, taxharness(1_101, 2_000), oracle)).toMatchObject({ category: "match", delta: 1 });
    expect(classifyMultiState(commuter, taxharness(1_155, 2_100), oracle)).toMatchObject({ category: "inherited_baseline", delta: 55 });
    expect(classifyMultiState(commuter, taxharness(1_155, 2_000), oracle)).toMatchObject({ category: "unexplained", delta: 55 });
  });

  it("limits each resident credit to the other state's tax or its share of resident tax", () => {
    const home = vector("PA:single:resident_two_work_states");
    const oracle = rows(
      { id: home.id, resident: 3_000, expected: 3_000 },
      { id: `${home.id}>NY`, resident: 0, expected: 500 },
      { id: `${home.id}>GA`, resident: 0, expected: 900 },
    );
    expect(classifyMultiState(home, taxharness(2_200), oracle)).toMatchObject({ category: "match", expected: 2_200 });
  });

  it("names a reported engine defect only while the difference remains", () => {
    const delaware = vector("DE:single:no_tax_home_commuter");
    const oracle = rows({ id: delaware.id, resident: 6_000, expected: 3_300 });
    const defects = [{ state: "DE", residencies: ["nonresident"], summary: "Synthetic defect", citation: "PIT-NON" }] as const;
    expect(classifyMultiState(delaware, taxharness(3_300, 6_000), oracle, defects).category).toBe("match");
    expect(classifyMultiState(delaware, taxharness(2_800, 6_000), oracle).category).toBe("unexplained");
    expect(classifyMultiState(delaware, taxharness(2_800, 6_000), oracle, defects)).toMatchObject({
      category: "reported_engine_defect",
      reason: expect.stringContaining("PIT-NON"),
    });
  });

  it("cites a source for every scope gap and refuses a missing oracle result", () => {
    const gap = classifyMultiState(vector("NJ:mfj:mid_year_mover"), taxharness(100), rows());
    expect(gap).toMatchObject({ category: "scope_gap", citation: expect.stringContaining("54A:2-1.1") });
    expect(() => classifyMultiState(commuter, taxharness(1), rows())).toThrow(commuter.id);
  });

  it("expects no work-state tax on wages covered by reciprocity", () => {
    const reciprocal = vectors.filter(({ profile }) => profile === "reciprocal_commuter");
    expect(reciprocal).toHaveLength(10);
    for (const entry of reciprocal) {
      const actual = summarizeTaxHarness(entry.state, calculateReturn(entry.draft), calculateReturn(entry.residentDraft));
      expect(classifyMultiState(entry, actual, rows())).toMatchObject({ category: "match", expected: 0, federalUnchanged: true });
    }
  });
});

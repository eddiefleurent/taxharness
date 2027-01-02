import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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
import { methodFor, pairedCommuterMethods } from "../../scripts/oracles/multi-state-methods.js";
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
  it.each(["MA,NH", "CA,WA"])("accepts paired no-income-tax states in the runner: %s", (states) => {
    const dir = mkdtempSync(join(tmpdir(), "taxharness-multi-state-filter-"));
    try {
      const result = spawnSync("bun", ["scripts/oracles/oracle-multi-state.ts", "--states", states, "--out", dir], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      const cases: { id: string }[] = JSON.parse(readFileSync(join(dir, "policyengine-input.json"), "utf8"));
      const [home, work] = states.split(",");
      for (const year of [2025, 2026]) {
        expect(cases.some(({ id }) => id === `${year}:${work}:single:paired_mover:${home}>${work}`)).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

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

  it("spans both filings for the paired commuters and movers in each filing status", () => {
    const paired = vectors.filter(({ profile }) => ["paired_commuter", "paired_reciprocal_commuter", "paired_mover"].includes(profile));
    expect(paired).toHaveLength(768);
    for (const year of [2025, 2026]) {
      for (const filingStatus of ["single", "mfj", "hoh"]) {
        const group = paired.filter((entry) => entry.filingStatus === filingStatus && entry.draft.taxYear === year);
        expect(group.filter(({ residency }) => residency === "part_year")).toHaveLength(54);
        expect(group.filter(({ residency }) => residency === "full_year")).toHaveLength(37);
        expect(group.filter(({ residency }) => residency === "nonresident")).toHaveLength(37);
      }
    }

    const home = vector("2025:NJ:hoh:paired_commuter:NJ>NY:home");
    expect(home.draft.federalDependentCredits?.dependents).toEqual([expect.objectContaining({ age: 10 })]);
    expect(oracleCasesFor(home).map(({ state, source }) => [state, source])).toEqual([
      ["NJ", 120_000],
      ["NY", 48_000],
    ]);
    for (const year of [2025, 2026]) {
      const mover = vector(`${year}:WA:mfj:paired_mover:CA>WA`);
      expect(mover.draft.partYearStates).toMatchObject([
        { state: "CA", startDate: `${year}-01-01`, endDate: `${year}-06-30`, stateSourceIncomeCents: 7_200_000 },
        { state: "WA", startDate: `${year}-07-01`, endDate: `${year}-12-31`, stateSourceIncomeCents: 4_800_000 },
      ]);
    }
    const reciprocal = vector("2025:PA:hoh:paired_reciprocal_commuter:NJ>PA:work");
    expect(oracleCasesFor(reciprocal)).toEqual([]);
    expect(summarizeTaxHarness("PA", calculateReturn(reciprocal.draft), calculateReturn(reciprocal.residentDraft))).toMatchObject({
      stateNet: 0,
      federalUnchanged: true,
    });
  });

  it("adds the requested border pairs and sources only wages on the nonresident depth returns", () => {
    for (const year of [2025, 2026]) {
      for (const pair of ["NY>PA", "NY>MA", "MA>RI", "VA>NC", "OR>WA", "KS>MO", "MN>WI", "OH>PA", "DE>PA", "DE>MD"]) {
        expect(vector(`${year}:${pair.slice(-2)}:single:paired_mover:${pair}`).draft.taxYear).toBe(year);
      }
      for (const pair of ["OH>PA", "PA>OH"]) {
        const exempt = vector(`${year}:${pair.slice(-2)}:single:paired_reciprocal_commuter:${pair}:work`);
        expect(exempt.exempt).toBe(true);
        expect(oracleCasesFor(exempt)).toEqual([]);
      }
      expect(vector(`${year}:WI:single:paired_commuter:MN>WI:work`).exempt).toBe(false);
      const mnWiWork = pairedCommuterMethods("MN", "WI").work;
      expect(mnWiWork.method).toMatchObject({ kind: "ratio_of_tax", ratioDecimals: 4 });
      expect(mnWiWork.citation).toContain("Form 1NPR");
      for (const pair of ["NJ>NY", "CA>OR", "PA>NJ", "VA>MD", "IL>WI", "MA>NH"]) {
        for (const [kind, ratio] of [
          ["investment", 0.3],
          ["retirement", 0.3],
          ["itemized", 0.4],
        ] as const) {
          const work = vector(`${year}:${pair.slice(-2)}:single:paired_${kind}_commuter:${pair}:work`);
          expect(work.sourceCents / work.incomeCents).toBe(ratio);
          expect(work.draft.partYearStates?.[1]?.stateSourceIncomeCents).toBe(4_800_000);
        }
      }
    }
    expect(generateMultiStateVectors([])).toEqual([]);
  });

  it("compares the locality alone without inheriting local differences from the resident baseline", () => {
    const nyc = vector("2026:NY:single:local_nyc");
    const actual = summarizeTaxHarness(nyc.state, calculateReturn(nyc.draft), calculateReturn(nyc.residentDraft), nyc.localProfile);
    expect(actual.stateNet).toBeGreaterThan(0);
    const local = actual.stateNet ?? 0;
    expect(classifyMultiState(nyc, actual, rows({ id: nyc.id, resident: local, expected: local })).category).toBe("match");
    expect(classifyMultiState(nyc, actual, rows({ id: nyc.id, resident: local + 20, expected: local + 20 }))).toMatchObject({
      category: "unexplained",
      year: 2026,
      delta: -20,
    });
    expect(() => classifyMultiState(nyc, actual, rows())).toThrow(nyc.id);
    const philly = vector("2026:PA:single:local_philadelphia");
    const absent = summarizeTaxHarness(
      philly.state,
      calculateReturn(philly.draft),
      calculateReturn(philly.residentDraft),
      philly.localProfile,
    );
    expect(classifyMultiState(philly, absent, rows({ id: philly.id, resident: 4488, expected: 4488 }))).toMatchObject({
      category: "scope_gap",
      expected: 4488,
      reason: "TaxHarness does not model Philadelphia wage tax",
    });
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
      bridgeCase("local", { kind: "local_tax", variable: "zz_flat" }),
      bridgeCase("state_ratio", { kind: "ratio_of_tax", incomeVariable: "zz_taxable", ratioDecimals: 4 }),
      bridgeCase("home_income", { kind: "resident", creditIncomeVariable: "zz_taxable" }),
      bridgeCase("state_income_addback", {
        ...taxable,
        taxVariable: "zz_before_credits",
        deductions: "prorated",
        incomeVariable: "zz_taxable",
        incomeAddbacks: ["zz_refund"],
      }),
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
      local: 10,
      state_ratio: 2_000,
      home_income: 4_000,
      state_income_addback: 1_995.01,
    });
    expect(result.get("home_income")?.creditIncome).toBe(80_000);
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

  it("caps Indiana's Schedule 6 credit at 3% of overlapping income and total state tax", () => {
    const home = vector("IN:single:resident_two_work_states");
    const oracle = (resident: number, ny: number, ga: number) =>
      rows(
        { id: home.id, resident, expected: resident },
        { id: `${home.id}>NY`, resident: ny, expected: ny },
        { id: `${home.id}>GA`, resident: ga, expected: ga },
      );
    expect(classifyMultiState(home, taxharness(2_490), oracle(3_570, 1_258.41, 560.52))).toMatchObject({
      category: "match",
      expected: 2_490,
    });
    expect(classifyMultiState(home, taxharness(2_850), oracle(3_570, 1_258.41, 0))).toMatchObject({ category: "match", expected: 2_850 });
    expect(classifyMultiState(home, taxharness(0), oracle(1_000, 1_258.41, 560.52))).toMatchObject({ category: "match", expected: 0 });
    expect(() => classifyMultiState(home, taxharness(2_490), rows())).toThrow(home.id);
  });

  it.each([2025, 2026] as const)("uses the same qualifying child credit in the %i Kansas and Missouri commuter fixture", (year) => {
    const home = vector(`${year}:KS:hoh:paired_commuter:KS>MO:home`);
    const work = vector(`${year}:MO:hoh:paired_commuter:KS>MO:work`);
    expect(calculateReturn(home.draft).federal.childTaxCreditAndOdcCents).toBe(220_000);
    expect(calculateReturn(work.residentDraft).federal.childTaxCreditAndOdcCents).toBe(220_000);
  });

  it("cites the 2026 District joint deduction divergence without accepting different amounts", () => {
    const mover = vector("2026:DC:mfj:paired_mover:VA>DC");
    const oracle = rows({ id: mover.id, resident: 5_994.75, expected: 1_752.96 });
    expect(classifyMultiState(mover, taxharness(1_773), oracle)).toMatchObject({
      category: "inherited_baseline",
      reason: expect.stringContaining("§ 47-1801.04(3A)(A)(ii)(III)"),
    });
    expect(classifyMultiState(mover, taxharness(1_772), oracle).category).toBe("unexplained");
  });

  it("places the California–Oregon reverse credit only on the Oregon filing", () => {
    const work = vector("2025:OR:single:paired_commuter:CA>OR:work");
    const home = vector("2025:CA:single:paired_commuter:CA>OR:home");
    const oracle = rows(
      { id: work.id, resident: 9_000, expected: 3_500 },
      { id: `${work.id}>CA`, resident: 6_000, expected: 6_000 },
      { id: home.id, resident: 6_000, expected: 6_000 },
    );
    expect(oracleCasesFor(work).map(({ state, ratio }) => [state, ratio])).toEqual([
      ["OR", 0.4],
      ["CA", 1],
    ]);
    expect(classifyMultiState(work, taxharness(1_100), oracle)).toMatchObject({ category: "match", expected: 1_100 });
    expect(classifyMultiState(home, taxharness(6_000), oracle)).toMatchObject({ category: "match", expected: 6_000 });
  });

  it("limits the resident credit using state rather than federal income when the form requires it", () => {
    const home = vector("2025:NJ:single:paired_retirement_commuter:NJ>NY:home");
    const oracle = rows(
      { id: home.id, resident: 6_000, expected: 6_000, creditIncome: 144_000 },
      { id: `${home.id}>NY`, resident: 0, expected: 2_200 },
    );
    expect(classifyMultiState(home, taxharness(4_000), oracle)).toMatchObject({ category: "match", expected: 4_000 });
    const mn = vector("2025:MN:single:paired_commuter:MN>WI:home");
    expect(
      classifyMultiState(
        mn,
        taxharness(2_300),
        rows({ id: mn.id, resident: 4_500, expected: 4_500 }, { id: `${mn.id}>WI`, resident: 0, expected: 2_200 }),
      ),
    ).toMatchObject({ category: "match", expected: 2_300 });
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

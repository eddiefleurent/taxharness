import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { classifyTriangulation, compareOracles, normalizeTaxHarness, parseExternalOutput } from "../../scripts/oracles/compare.js";
import { mapToPolicyEngine } from "../../scripts/oracles/mapper.js";
import { formatTaxsimCsv, mapToTaxsim } from "../../scripts/taxsim/mapper.js";
import { generateTaxsimVectors } from "../../scripts/taxsim/vectors.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const runner = "scripts/oracles/oracle-external.ts";
const bridge = "scripts/oracles/run_policyengine.py";
const draft: TaxReturnInputDraft = {
  taxYear: 2024,
  state: "NC",
  filingStatus: "single",
  w2s: [{ id: "wages", owner: "primary", employer: "Synthetic", box1WagesCents: 5_000_000, box2FedWithheldCents: 0 }],
};

function mapped(input: TaxReturnInputDraft = draft, id = 1) {
  const result = mapToPolicyEngine(input, id);
  if ("scopeGap" in result) throw new Error(result.scopeGap);
  return result.input;
}

function withTempDir(run: (directory: string) => void) {
  const directory = mkdtempSync(join(tmpdir(), "taxharness-oracle-"));
  try {
    run(directory);
  } finally {
    rmSync(directory, { force: true, recursive: true });
  }
}

describe("PolicyEngine input mapping", () => {
  it("preserves owner, dependency, distinct investment income fields and exact amounts", () => {
    const input = mapped(
      {
        ...draft,
        filingStatus: "mfj",
        w2s: [...draft.w2s!, { ...draft.w2s![0]!, id: "spouse", owner: "spouse", box1WagesCents: 1_234_567 }],
        federalDependentCredits: { dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }] },
        form1099Divs: [
          {
            id: "dividend",
            payer: "Synthetic",
            box1aOrdinaryDividendsCents: 100_001,
            box1bQualifiedDividendsCents: 30_000,
            box2aCapitalGainDistCents: 10_023,
          },
        ],
        form1099Ints: [{ id: "interest", payer: "Synthetic", box1InterestCents: 44_321, box8TaxExemptInterestCents: 8_000 }],
        k1ShortTermCapitalGainCents: 90_020,
        priorShortTermLossCarryforwardCents: 100,
        scheduleEOrdinaryIncomeCents: 47_321,
      },
      4,
    );

    expect(input).toMatchObject({ taxsimid: 4, year: 2024, state: 34 });
    expect(input.situation.tax_units.filer).toMatchObject({
      members: ["primary", "spouse", "dependent1"],
      filing_status: { 2024: "JOINT" },
      additional_medicare_tax_wages: { 2024: 62_345.67 },
    });
    expect(input.situation.people).toMatchObject({
      primary: {
        employment_income: { 2024: 50_000 },
        qualified_dividend_income: { 2024: 300 },
        non_qualified_dividend_income: { 2024: 700.01 },
        long_term_capital_gains: { 2024: 100.23 },
        taxable_interest_income: { 2024: 443.21 },
        tax_exempt_interest_income: { 2024: 80 },
        rental_income: { 2024: 473.21 },
        short_term_capital_gains: { 2024: 899.2 },
      },
      spouse: { employment_income: { 2024: 12_345.67 }, tax_unit_role_input: { 2024: "SPOUSE" } },
      dependent1: { age: { 2024: 19 }, tax_unit_role_input: { 2024: "DEPENDENT" } },
    });
  });

  it("documents unsupported inputs and preserves separate filing status", () => {
    expect(mapToPolicyEngine({ ...draft, taxYear: 2025 }, 1)).toEqual({ scopeGap: "TAXSIM input: unsupported_year" });
    expect(mapToPolicyEngine({ ...draft, itemizedDeductionsCents: 100 }, 1)).toEqual({ scopeGap: "TAXSIM input: itemized" });
    expect(mapToPolicyEngine({ ...draft, form4797Section1231GainCents: -100 }, 1)).toMatchObject({
      scopeGap: expect.stringContaining("Form 4797"),
    });
    const separate = mapped({ ...draft, filingStatus: "mfs" });
    expect(separate.situation.tax_units.filer).toMatchObject({ members: ["primary"], filing_status: { 2024: "SEPARATE" } });
    expect(separate.situation.people.primary).toMatchObject({ is_separated: { 2024: false } });
  });
});

const identity = { taxsimid: 1, year: 2024, state: 34 };
const stratum = { filingStatus: "single", state: "NC", taxYear: 2024, profile: "standard" } as const;
const oracle = { ...identity, fiitax: 4016, siitax: 1676.25 };
const taxsim = { ...oracle, v10: 50_000, v18: 35_400 };
const entry = { ...identity, stratum, taxharness: { fiitax: 4016, siitax: 1700, eitc: 0 } };

describe("external tax comparisons", () => {
  it.each([
    [50, 50.95, 51, undefined, "all_agree"],
    [100, 50.95, 51, undefined, "taxharness_outlier"],
    [100, 100.5, 51, undefined, "oracle_disagreement"],
    [100, 50.95, 100, undefined, "oracle_disagreement"],
    [100, 50.95, 51, "unsupported", "known_scope_gap"],
    [100, 50, 60, undefined, "inconclusive"],
    [100, 101, 102, undefined, "inconclusive"],
    [100, 99, 101, undefined, "inconclusive"],
  ])("classifies %s / %s / %s with scope %s", (taxharness, taxsim, external_oracle, scope, category) => {
    expect(classifyTriangulation({ taxharness, taxsim, external_oracle }, 1, scope)).toBe(category);
  });

  it("joins by verified identity and classifies the two liabilities independently", () => {
    const scoped = { ...entry, taxsimid: 2, scopeGap: "TAXSIM input: itemized" };
    const result = compareOracles([entry, scoped], [oracle], [{ ...taxsim, taxsimid: 2 }, taxsim]);
    expect(result.byCategory).toMatchObject({ all_agree: 1, taxharness_outlier: 1, known_scope_gap: 1 });
    expect(result.comparisons).toContainEqual(
      expect.objectContaining({ field: "siitax", taxsim: 1676.25, external_oracle: 1676.25, taxharness: 1700, externalDelta: -23.75 }),
    );
    expect(compareOracles([entry], [], []).missingExternal).toEqual([1]);
    expect(compareOracles([entry], [oracle], []).missingTaxsim).toEqual([1]);
    expect(compareOracles([entry], [oracle, { ...oracle, taxsimid: 2 }]).unexpectedExternal).toEqual([2]);
    expect(() => compareOracles([entry], [oracle, oracle])).toThrow(/duplicate/);
    expect(() => compareOracles([entry], [oracle], [{ ...taxsim, year: 2023 }])).toThrow(/year or state mismatch/);
  });

  it("uses EITC evidence for documented scope and supports PolicyEngine-only comparisons", () => {
    const claimed = { ...oracle, fiitax: 3516, siitax: 1500, eitc: 500 };
    const eitcComparisons = compareOracles([entry], [claimed], [{ ...taxsim, fiitax: 3516, siitax: 1500, v25: 500 }]).comparisons;
    expect(eitcComparisons[0]).toMatchObject({ category: "known_scope_gap", reason: expect.stringContaining("EITC") });
    expect(eitcComparisons[1]).toMatchObject({ field: "siitax", category: "known_scope_gap", reason: expect.stringContaining("EITC") });
    expect(compareOracles([entry], [claimed], [{ ...taxsim, fiitax: 6000 }]).comparisons[0]).toMatchObject({ category: "inconclusive" });
    const highWage = calculateReturn({
      ...draft,
      w2s: [{ id: "wages", owner: "primary", employer: "Synthetic", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
    });
    expect(highWage.federal.additionalMedicareTaxCents).toBeGreaterThan(0);
    expect(normalizeTaxHarness(highWage).fiitax).toBe((highWage.federal.totalTaxCents - highWage.federal.additionalMedicareTaxCents) / 100);
    const pairwise = compareOracles([entry], [oracle]);
    expect(pairwise.comparisons[0]).toMatchObject({ withinTolerance: true, category: undefined });
    expect(pairwise.comparisons[1]).toMatchObject({ withinTolerance: false });
  });

  it("agrees on 2024 New Hampshire DP-10 tax and reports unconfirmed WA capital gains scope gap", () => {
    const nhResult = calculateReturn({
      ...draft,
      state: "NH",
      form1099Ints: [{ id: "int", payer: "Synthetic", box1InterestCents: 1_000_000 }],
    });
    const nhTaxHarness = normalizeTaxHarness(nhResult);
    expect(nhTaxHarness.siitax).toBe(228);
    const nh = { ...identity, state: 30 };
    const nhExternal = { ...nh, fiitax: nhTaxHarness.fiitax, siitax: 228 };
    const [nhFederal, nhState] = compareOracles(
      [{ ...nh, stratum: { ...stratum, state: "NH" }, taxharness: nhTaxHarness }],
      [nhExternal],
      [{ ...taxsim, ...nhExternal }],
    ).comparisons;
    expect(nhFederal).toMatchObject({ field: "fiitax", category: "all_agree" });
    expect(nhState).toMatchObject({ field: "siitax", category: "all_agree" });
  });

  it("accepts dollar liabilities in JSON and CSV and rejects missing or nonfinite amounts", () => {
    const csv = "taxsimid,year,state,fiitax,siitax,eitc\r\n1,2024,34,-3.10,1676.25,5\r\n";
    const row = { ...oracle, fiitax: -3.1, eitc: 5 };
    expect(parseExternalOutput(csv)).toEqual([row]);
    expect(parseExternalOutput(JSON.stringify([row]))).toEqual([row]);
    expect(() => parseExternalOutput(csv.replace("-3.10", ""))).toThrow(/fiitax/);
    expect(() => parseExternalOutput(csv.replace("-3.10", "Infinity"))).toThrow(/fiitax/);
    expect(() => parseExternalOutput(csv.replace("fiitax", "federal"))).toThrow(/header/);
  });
});

it("exports the same TAXSIM vectors and replays a saved comparison offline", () =>
  withTempDir((directory) => {
    const flags = ["--seed", "73", "--count", "3", "--out", directory];
    execFileSync("bun", [runner, "--dry-run", ...flags]);
    const vectors = generateTaxsimVectors(73, 3);
    const expectedCsv = formatTaxsimCsv(
      vectors.flatMap(({ draft, taxsimid }) => {
        const result = mapToTaxsim(draft, taxsimid);
        return result.eligible ? [result.row] : [];
      }),
    );
    expect(readFileSync(join(directory, "taxsim-input.csv"), "utf8")).toBe(expectedCsv);
    const input = JSON.parse(readFileSync(join(directory, "policyengine-input.json"), "utf8")) as (typeof identity)[];
    const taxsimPath = join(directory, "taxsim-output.csv");
    const externalPath = join(directory, "external.csv");
    writeFileSync(
      taxsimPath,
      `taxsimid,year,state,fiitax,siitax,v10,v18\n${input.map((row) => `${row.taxsimid}.,${row.year},${row.state},0,0,0,0`).join("\n")}`,
    );
    writeFileSync(
      externalPath,
      `taxsimid,year,state,fiitax,siitax\n${input.map((row) => `${row.taxsimid},${row.year},${row.state},-99999,-99999`).join("\n")}`,
    );
    execFileSync("bun", [runner, "--external", externalPath, "--taxsim", taxsimPath, ...flags]);
    expect(JSON.parse(readFileSync(join(directory, "comparison.json"), "utf8"))).toMatchObject({
      seed: 73,
      count: 3,
      missingExternal: [],
      missingTaxsim: [],
      unexpectedTaxsim: [],
    });
  }));

const python = [process.env.POLICYENGINE_PYTHON, "reports/oracle-venv/bin/python", "formal/.venv/bin/python", "python3"].find(
  (candidate) =>
    candidate &&
    spawnSync(candidate, ["-c", "import importlib.util; assert importlib.util.find_spec('policyengine_us')"], { stdio: "ignore" })
      .status === 0,
);

it.skipIf(!python)(
  "runs PolicyEngine on real federal and state tax situations",
  () =>
    withTempDir((directory) => {
      const path = join(directory, "mapped.json");
      const household = {
        ...draft,
        state: "TX",
        filingStatus: "hoh",
        federalDependentCredits: { dependents: [{ qualifyingChildUnder17: false, meetsCitizenshipRequirement: true, tin: "work_ssn" }] },
      } satisfies TaxReturnInputDraft;
      writeFileSync(path, JSON.stringify([mapped(), mapped({ ...draft, state: "TX", filingStatus: "mfj" }, 2), mapped(household, 3)]));
      const rows = parseExternalOutput(execFileSync(python!, [bridge, path, "--format", "csv"], { encoding: "utf8" }));
      expect(rows).toEqual([
        { ...oracle, eitc: 0 },
        { taxsimid: 2, year: 2024, state: 44, fiitax: 2080, siitax: 0, eitc: 0 },
        { taxsimid: 3, year: 2024, state: 44, fiitax: 2541, siitax: 0, eitc: 0 },
      ]);
    }),
  60_000,
);

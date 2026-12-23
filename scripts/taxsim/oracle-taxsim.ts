import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  classifyTaxsimDivergences,
  compareTaxsim,
  parseTaxsimOutput,
  TAXSIM_TOLERANCE_DOLLARS,
  type TaxHarnessExpectation,
  taxHarnessExpectation,
} from "./compare.js";
import {
  formatTaxsimCsv,
  mapToTaxsim,
  TAXSIM_EXTENDED_ORACLE_YEARS,
  TAXSIM_LIVE_YEARS,
  type TaxsimRow,
  validateTaxsimCsv,
} from "./mapper.js";
import { runReferenceComparison } from "./reference-oracle.js";
import {
  DEFAULT_EXTENDED_ORACLE_COUNT,
  DEFAULT_TAXSIM_SWEEP_COUNT,
  generateExtendedOracleVectors,
  generateTaxsimVectors,
  type TaxsimVector,
} from "./vectors.js";

interface Options {
  input: string | undefined;
  count: number;
  seed: number;
  out: string;
  strictRaw: boolean;
  reference: boolean;
}

function integerFlag(argv: string[], name: string, fallback: number): number {
  const index = argv.indexOf(name);
  if (index === -1) return fallback;
  const value = Number(argv[index + 1]);
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`${name} expects a non-negative integer`);
  return value;
}

function stringFlag(argv: string[], name: string): string | undefined {
  const index = argv.indexOf(name);
  if (index === -1) return undefined;
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) throw new Error(`${name} expects a value`);
  return value;
}

function parseOptions(argv: string[]): Options {
  const reference = argv.includes("--reference");
  const defaultCount = reference ? DEFAULT_EXTENDED_ORACLE_COUNT : DEFAULT_TAXSIM_SWEEP_COUNT;
  const count = integerFlag(argv, "--count", defaultCount);
  if (count < 1) throw new Error("--count must be at least 1");
  return {
    input: stringFlag(argv, "--input"),
    count,
    seed: integerFlag(argv, "--seed", 20_260_101),
    out: stringFlag(argv, "--out") ?? "reports/oracle-taxsim/taxsim-input.csv",
    strictRaw: argv.includes("--strict-raw"),
    reference,
  };
}

function tally(keys: string[]): Record<string, number> {
  return keys.reduce<Record<string, number>>((acc, key) => {
    acc[key] = (acc[key] ?? 0) + 1;
    return acc;
  }, {});
}

function runEngine(vector: TaxsimVector): { expectation?: TaxHarnessExpectation; error?: string } {
  try {
    return { expectation: taxHarnessExpectation(vector.taxsimid, calculateReturn(vector.draft)) };
  } catch (error) {
    return { error: error instanceof Error ? error.message : String(error) };
  }
}

function dryRun(options: Options): number {
  const vectors = generateTaxsimVectors(options.seed, options.count);
  const mappings = vectors.map((vector) => ({ vector, mapping: mapToTaxsim(vector.draft, vector.taxsimid) }));
  const eligible: { vector: TaxsimVector; row: TaxsimRow }[] = [];
  const skipped: string[] = [];
  for (const { vector, mapping } of mappings) {
    if (mapping.eligible) eligible.push({ vector, row: mapping.row });
    else skipped.push(mapping.reason);
  }
  const csv = formatTaxsimCsv(eligible.map((item) => item.row));
  const csvErrors = validateTaxsimCsv(csv, eligible.length);
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, csv);

  const engineErrors: string[] = [];
  let agiTotalDollars = 0;
  for (const { vector } of eligible) {
    const result = runEngine(vector);
    if (result.error) engineErrors.push(`taxsimid ${vector.taxsimid}: ${result.error}`);
    if (result.expectation) agiTotalDollars += result.expectation.v10;
  }

  console.log(`TAXSIM-35 dry run: seed=${options.seed} generated=${vectors.length} eligible=${eligible.length} skipped=${skipped.length}`);
  console.log(`wrote ${options.out}`);
  console.log(`by filing status: ${JSON.stringify(tally(eligible.map((item) => String(item.vector.stratum.filingStatus))))}`);
  console.log(`by profile: ${JSON.stringify(tally(eligible.map((item) => item.vector.stratum.profile)))}`);
  console.log(`by tax year: ${JSON.stringify(tally(eligible.map((item) => String(item.vector.stratum.taxYear))))}`);
  console.log(`by state: ${JSON.stringify(tally(eligible.map((item) => item.vector.stratum.state)))}`);
  console.log(`skip reasons: ${JSON.stringify(tally(skipped))}`);
  console.log(`taxharness total AGI (dollars, eligible): ${agiTotalDollars.toFixed(2)}`);
  console.log(`csv validation errors: ${csvErrors.length}`);
  for (const error of csvErrors) console.log(`  - ${error}`);
  console.log(`taxharness engine errors: ${engineErrors.length}`);
  for (const error of engineErrors) console.log(`  - ${error}`);
  return csvErrors.length + engineErrors.length === 0 ? 0 : 1;
}

function compareMode(options: Options, input: string): number {
  const parsed = parseTaxsimOutput(readFileSync(input, "utf8"));
  if (parsed.errors.length > 0) {
    for (const error of parsed.errors) console.log(`  - ${error}`);
    return 1;
  }
  const vectors = generateTaxsimVectors(options.seed, options.count);
  const expectations: TaxHarnessExpectation[] = [];
  const failures: string[] = [];
  for (const vector of vectors) {
    const mapping = mapToTaxsim(vector.draft, vector.taxsimid);
    if (!mapping.eligible) continue;
    const result = runEngine(vector);
    if (result.expectation) expectations.push(result.expectation);
    else failures.push(`taxsimid ${vector.taxsimid}: ${result.error}`);
  }
  const comparison = compareTaxsim(parsed.rows, expectations);
  const report = classifyTaxsimDivergences(comparison.divergences, vectors, parsed.rows, expectations);
  const siitaxDivergences = comparison.divergences.filter((d) => d.field === "siitax");
  const totalAbsSiitaxDiff = siitaxDivergences.reduce((acc, d) => acc + Math.abs(d.diff), 0);
  console.log(
    `TAXSIM-35 compare: seed=${options.seed} count=${options.count} taxsim_rows=${parsed.rows.length} compared=${comparison.compared} tolerance=$${TAXSIM_TOLERANCE_DOLLARS.toFixed(2)}`,
  );
  console.log(
    `divergences=${comparison.divergences.length} siitax_divergences=${siitaxDivergences.length} sum_abs_siitax_diff=$${totalAbsSiitaxDiff.toFixed(2)} missing=${comparison.missing.length} unexpected=${comparison.unexpected.length} engine_failures=${failures.length}`,
  );
  console.log(`by category: ${JSON.stringify(report.byCategory)}`);
  for (const d of report.unclassified) {
    console.log(
      `  [UNCLASSIFIED] taxsimid=${d.taxsimid} ${d.state}/${d.year}/${d.filingStatus}/${d.profile} ${d.field} taxharness=${d.taxharness.toFixed(2)} taxsim=${d.taxsim.toFixed(2)} diff=${d.diff.toFixed(2)}`,
    );
  }
  for (const id of comparison.missing) console.log(`  missing taxsimid=${id}`);
  for (const id of comparison.unexpected) console.log(`  unexpected taxsimid=${id}`);
  for (const failure of failures) console.log(`  - ${failure}`);
  console.log(
    `supported live TAXSIM years: ${TAXSIM_LIVE_YEARS.join(", ")}; extended oracle years: ${TAXSIM_EXTENDED_ORACLE_YEARS.join(", ")}; regenerate with the same --seed and --count that produced the input CSV`,
  );
  const failingCount = options.strictRaw ? comparison.divergences.length : report.unclassified.length;
  return failingCount + comparison.missing.length + failures.length === 0 ? 0 : 1;
}

function referenceMode(options: Options): number {
  const vectors = generateExtendedOracleVectors(options.seed, options.count);
  const report = runReferenceComparison(vectors, TAXSIM_TOLERANCE_DOLLARS);
  console.log(
    `Extended statutory reference compare: seed=${options.seed} generated=${vectors.length} compared=${report.compared} tolerance=$${TAXSIM_TOLERANCE_DOLLARS.toFixed(2)}`,
  );
  console.log(`by tax year: ${JSON.stringify(report.byYear)}`);
  console.log(`by profile: ${JSON.stringify(report.byProfile)}`);
  console.log(`divergences=${report.divergences.length} engine_errors=${report.engineErrors.length}`);
  for (const d of report.divergences) {
    console.log(
      `  [REFERENCE_MISMATCH] taxsimid=${d.taxsimid} ${d.year}/${d.filingStatus}/${d.profile} ${d.field} taxharness=${d.taxharness.toFixed(2)} reference=${d.taxsim.toFixed(2)} diff=${d.diff.toFixed(2)}`,
    );
  }
  for (const error of report.engineErrors) console.log(`  - ${error}`);
  return report.divergences.length + report.engineErrors.length === 0 ? 0 : 1;
}

function main(): number {
  const argv = process.argv.slice(2);
  const options = parseOptions(argv);
  if (argv.includes("--dry-run") && options.input !== undefined) throw new Error("--dry-run cannot be combined with --input");
  if (options.reference && (argv.includes("--dry-run") || options.input !== undefined)) {
    throw new Error("--reference cannot be combined with --dry-run or --input");
  }
  if (options.reference) return referenceMode(options);
  if (options.input !== undefined) return compareMode(options, options.input);
  return dryRun(options);
}

process.exitCode = main();

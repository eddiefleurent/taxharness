import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseTaxsimOutput } from "../taxsim/compare.js";
import { formatTaxsimCsv, mapToTaxsim, TAXSIM_STATE_CODES, type TaxsimRow } from "../taxsim/mapper.js";
import { DEFAULT_TAXSIM_SWEEP_COUNT, generateTaxsimVectors } from "../taxsim/vectors.js";
import { compareOracles, normalizeTaxHarness, parseExternalOutput } from "./compare.js";
import { mapToPolicyEngine, mapToPolicyEngineRich, type PolicyEngineInput } from "./mapper.js";
import { mapToPolicyEnginePassThrough } from "./pass-through-mapper.js";
import { generatePassThroughVectors } from "./pass-through-profiles.js";
import {
  buildStateLeaderboard,
  formatStateLeaderboard,
  generateStateRichVectors,
  parseStateFilter,
  STATE_RICH_FILING_STATUSES,
  STATE_RICH_YEARS,
  type StateRichYear,
} from "./state-rich.js";

const bridge = fileURLToPath(new URL("./run_policyengine.py", import.meta.url));

function integerFlag(raw: string | undefined, fallback: number, minimum: number, name: string): number {
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum) {
    throw new Error(`--${name} expects an integer of at least ${minimum}`);
  }
  return value;
}

function policyEngineOutput(input: string, python?: string): string {
  const interpreter =
    python ??
    process.env.POLICYENGINE_PYTHON ??
    ["reports/oracle-venv/bin/python", "formal/.venv/bin/python", "python3"].find(
      (candidate) =>
        (candidate === "python3" || existsSync(candidate)) &&
        spawnSync(candidate, ["-c", "import importlib.util; assert importlib.util.find_spec('policyengine_us')"], { stdio: "ignore" })
          .status === 0,
    );
  if (!interpreter) throw new Error("PolicyEngine-US is unavailable. Install it or supply --python; see scripts/oracles/README.md");
  const child = spawnSync(interpreter, [bridge, input], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`PolicyEngine bridge failed (${child.status ?? child.signal})\n${child.stderr}`);
  return child.stdout;
}

function parseRichYear(raw: string | undefined): StateRichYear {
  const year = integerFlag(raw, 2025, 2024, "year");
  const selected = STATE_RICH_YEARS.find((y) => y === year);
  if (selected === undefined) {
    throw new Error(`--year must be one of ${STATE_RICH_YEARS.join(", ")}`);
  }
  return selected;
}

function runStateRich(values: {
  live?: boolean;
  external?: string;
  python?: string;
  states?: string;
  year?: string;
  out?: string;
}): number {
  const gitSha = spawnSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).stdout?.trim();
  const year = parseRichYear(values.year);
  const states = parseStateFilter(values.states);
  const outArg = values.out ?? "reports/oracle-external";
  const isJsonOut = outArg.endsWith(".json");
  const outDir = isJsonOut ? dirname(outArg) : outArg;
  const inputs: PolicyEngineInput[] = [];
  const vectors = generateStateRichVectors({ states, year });
  const cases = vectors.map(({ draft, taxsimid, stratum }) => {
    const identity = { taxsimid, year: stratum.taxYear, state: TAXSIM_STATE_CODES[stratum.state] ?? 0, stratum };
    const mapped = mapToPolicyEngineRich(draft, taxsimid);
    if ("scopeGap" in mapped) return { ...identity, scopeGap: mapped.scopeGap };
    inputs.push(mapped.input);
    const taxharness = normalizeTaxHarness(calculateReturn(draft));
    return { ...identity, taxharness };
  });

  mkdirSync(outDir, { recursive: true });
  const inputPath = join(outDir, "policyengine-input.json");
  writeFileSync(inputPath, JSON.stringify(inputs));
  const scopeGaps = cases.flatMap((entry) => ("scopeGap" in entry ? [{ taxsimid: entry.taxsimid, reason: entry.scopeGap }] : []));
  console.log(
    JSON.stringify({
      mode: "state-rich",
      year,
      states: states.length,
      cases: vectors.length,
      externalInputs: inputs.length,
      scopeGaps: scopeGaps.length,
      out: outArg,
    }),
  );

  if (!values.live && values.external === undefined) {
    const dryRunPath = isJsonOut ? outArg : join(outDir, "dry-run.json");
    writeFileSync(dryRunPath, JSON.stringify({ mode: "state-rich", year, states, cases: vectors.length, scopeGaps }, null, 2));
    return 0;
  }

  const external = parseExternalOutput(
    values.external === undefined ? policyEngineOutput(inputPath, values.python) : readFileSync(values.external, "utf8"),
  );
  if (values.live) writeFileSync(join(outDir, "policyengine-output.json"), JSON.stringify(external, null, 2));

  const report = compareOracles(cases, external);
  const leaderboard = buildStateLeaderboard(report.comparisons, report.tolerance);
  const missingSet = new Set(report.missingExternal);
  const cellIdsByKey = new Map<string, number[]>();
  for (const vector of vectors) {
    const key = `${vector.stratum.state}:${vector.stratum.filingStatus}`;
    const list = cellIdsByKey.get(key) ?? [];
    list.push(vector.taxsimid);
    cellIdsByKey.set(key, list);
  }
  const executionCells = states.flatMap((state) =>
    STATE_RICH_FILING_STATUSES.map((filingStatus) => {
      const key = `${state}:${filingStatus}`;
      const failures: string[] = [];
      let checks = 0;
      let scopeGapsCount = 0;
      for (const taxsimid of cellIdsByKey.get(key) ?? []) {
        if (missingSet.has(taxsimid)) failures.push(`missing-external:${taxsimid}`);
      }
      for (const row of report.comparisons) {
        if (row.stratum.state !== state || row.stratum.filingStatus !== filingStatus) continue;
        if (row.field !== "siitax" && row.field !== "return") continue;
        if (row.category === "known_scope_gap") {
          scopeGapsCount++;
          continue;
        }
        if (row.externalDelta === undefined) continue;
        checks++;
        if (Math.abs(row.externalDelta) > report.tolerance) {
          failures.push(`${row.stratum.profile}:delta=${row.externalDelta}`);
        }
      }
      const expected = cellIdsByKey.get(key)?.length ?? 0;
      if (checks === 0 || checks + scopeGapsCount !== expected) failures.push(`incomplete-comparisons:${checks}/${expected}`);
      return {
        id: `${state}:${filingStatus}:full_year`,
        state,
        filingStatus,
        residency: "full_year" as const,
        source: "external_state_rich" as const,
        oracleModule: "scripts/oracles/state-rich.ts",
        status: failures.length === 0 ? ("passed" as const) : ("failed" as const),
        checks,
        ...(failures.length > 0 ? { failures } : {}),
      };
    }),
  );
  const executionManifest = {
    schemaVersion: "1.0.0" as const,
    source: "external_state_rich" as const,
    gitSha,
    generatedAt: new Date().toISOString(),
    taxYear: year,
    roundingMode: "cents" as const,
    cells: executionCells,
  };
  writeFileSync(join(outDir, "execution-manifest.json"), JSON.stringify(executionManifest, null, 2));
  const payload = { mode: "state-rich", year, states, leaderboard, ...report };
  if (isJsonOut) {
    writeFileSync(outArg, JSON.stringify(payload, null, 2));
  } else {
    writeFileSync(join(outDir, "comparison.json"), JSON.stringify(payload, null, 2));
    writeFileSync(join(outDir, "leaderboard.json"), JSON.stringify({ mode: "state-rich", year, leaderboard }, null, 2));
  }
  console.log(formatStateLeaderboard(leaderboard));
  return report.missingExternal.length || report.unexpectedExternal.length ? 1 : 0;
}

function runPassThrough(values: { live?: boolean; external?: string; python?: string; out?: string }): number {
  const out = values.out ?? "reports/oracle-external";
  const inputs: PolicyEngineInput[] = [];
  const vectors = generatePassThroughVectors();
  const cases = vectors.map(({ draft, taxsimid, stratum }) => {
    const identity = { taxsimid, year: stratum.taxYear, state: 0, stratum };
    const mapped = mapToPolicyEnginePassThrough(draft, taxsimid);
    if ("scopeGap" in mapped) return { ...identity, scopeGap: mapped.scopeGap };
    inputs.push(mapped.input);
    return { ...identity, taxharness: normalizeTaxHarness(calculateReturn(draft)) };
  });
  mkdirSync(out, { recursive: true });
  const inputPath = join(out, "policyengine-input.json");
  writeFileSync(inputPath, JSON.stringify(inputs));
  const scopeGaps = vectors.length - inputs.length;
  console.log(JSON.stringify({ mode: "pass-through", cases: vectors.length, externalInputs: inputs.length, scopeGaps, out }));
  if (!values.live && values.external === undefined) return scopeGaps ? 1 : 0;

  const external = parseExternalOutput(
    values.external === undefined ? policyEngineOutput(inputPath, values.python) : readFileSync(values.external, "utf8"),
  );
  if (values.live) writeFileSync(join(out, "policyengine-output.json"), JSON.stringify(external, null, 2));
  const report = compareOracles(cases, external);
  writeFileSync(join(out, "comparison.json"), JSON.stringify({ mode: "pass-through", ...report }, null, 2));
  const federal = report.comparisons.filter((row) => row.field === "fiitax");
  const outliers = federal.filter((row) => !row.withinTolerance && !row.reason);
  console.log(
    JSON.stringify({
      federalCompared: federal.length,
      withinTolerance: federal.filter((row) => row.withinTolerance).length,
      knownDifferences: federal.filter((row) => !row.withinTolerance && row.reason).length,
      outliers: outliers.map(({ taxsimid, stratum, taxharness, external_oracle }) => ({ taxsimid, stratum, taxharness, external_oracle })),
    }),
  );
  return outliers.length || report.missingExternal.length || report.unexpectedExternal.length || scopeGaps ? 1 : 0;
}

function main(): number {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean" },
      live: { type: "boolean" },
      help: { type: "boolean" },
      "state-rich": { type: "boolean" },
      "pass-through": { type: "boolean" },
      external: { type: "string" },
      taxsim: { type: "string" },
      python: { type: "string" },
      seed: { type: "string" },
      count: { type: "string" },
      states: { type: "string" },
      year: { type: "string" },
      out: { type: "string" },
    },
  });
  if (values.help) {
    console.log(
      "bun scripts/oracles/oracle-external.ts [--dry-run | --live | --external FILE] " +
        "[--pass-through | --state-rich [--states CA,NY,...] [--year 2024|2025]] " +
        "[--taxsim FILE] [--python PATH] [--seed N] [--count N] [--out PATH]",
    );
    return 0;
  }
  if (
    [values["dry-run"], values.live, values.external].filter(Boolean).length > 1 ||
    (values.taxsim !== undefined && !values.live && !values.external) ||
    (values.python !== undefined && !values.live) ||
    ((values["state-rich"] || values["pass-through"]) && values.taxsim !== undefined) ||
    (values["state-rich"] && values["pass-through"]) ||
    (!values["state-rich"] && (values.states !== undefined || values.year !== undefined))
  ) {
    throw new Error(
      "Use at most one mode, --taxsim with --live or --external (not --state-rich or --pass-through), --python with --live, and --states/--year with --state-rich",
    );
  }
  if (values["state-rich"]) return runStateRich(values);
  if (values["pass-through"]) return runPassThrough(values);

  const count = integerFlag(values.count, DEFAULT_TAXSIM_SWEEP_COUNT, 1, "count");
  const seed = integerFlag(values.seed, 20_260_101, 0, "seed");
  const out = values.out ?? "reports/oracle-external";
  const inputs: PolicyEngineInput[] = [];
  const taxsimInputs: TaxsimRow[] = [];
  const cases = generateTaxsimVectors(seed, count).map(({ draft, taxsimid, stratum }) => {
    const taxsim = mapToTaxsim(draft, taxsimid);
    if (taxsim.eligible) taxsimInputs.push(taxsim.row);
    const identity = { taxsimid, year: stratum.taxYear, state: TAXSIM_STATE_CODES[stratum.state] ?? 0, stratum };
    const mapped = mapToPolicyEngine(draft, taxsimid);
    if ("scopeGap" in mapped) return { ...identity, scopeGap: mapped.scopeGap };
    inputs.push(mapped.input);
    const taxharness = normalizeTaxHarness(calculateReturn(draft));
    if (
      !taxharness.stateScopeGap &&
      stratum.state === "NJ" &&
      (draft.capitalLots?.length ?? 0) > 0 &&
      ((draft.priorShortTermLossCarryforwardCents ?? 0) > 0 || (draft.priorLongTermLossCarryforwardCents ?? 0) > 0)
    ) {
      taxharness.stateScopeGap =
        "NJ disallows prior-year capital loss carryforward (N.J.S.A. 54A:5-1(c)); external oracles only receive post-carryforward net capital gains";
    }
    return { ...identity, taxharness };
  });
  mkdirSync(out, { recursive: true });
  const inputPath = join(out, "policyengine-input.json");
  writeFileSync(inputPath, JSON.stringify(inputs));
  writeFileSync(join(out, "taxsim-input.csv"), formatTaxsimCsv(taxsimInputs));

  const scopeGaps = cases.flatMap((entry) => ("scopeGap" in entry ? [{ taxsimid: entry.taxsimid, reason: entry.scopeGap }] : []));
  console.log(
    JSON.stringify({ seed, count, externalInputs: inputs.length, taxsimInputs: taxsimInputs.length, scopeGaps: scopeGaps.length, out }),
  );

  if (!values.live && values.external === undefined) {
    writeFileSync(join(out, "dry-run.json"), JSON.stringify({ seed, count, scopeGaps }, null, 2));
    return 0;
  }
  const external = parseExternalOutput(
    values.external === undefined ? policyEngineOutput(inputPath, values.python) : readFileSync(values.external, "utf8"),
  );
  if (values.live) writeFileSync(join(out, "policyengine-output.json"), JSON.stringify(external, null, 2));

  const taxsim = values.taxsim === undefined ? undefined : parseTaxsimOutput(readFileSync(values.taxsim, "utf8"));
  if (taxsim?.errors.length) throw new Error(taxsim.errors.join("\n"));
  const report = compareOracles(cases, external, taxsim?.rows);
  writeFileSync(join(out, "comparison.json"), JSON.stringify({ seed, count, ...report }, null, 2));
  const { comparisons, ...summary } = report;
  const pairwise = comparisons.filter((row) => row.withinTolerance !== undefined);
  console.log(
    JSON.stringify({
      ...summary,
      pairwiseCompared: pairwise.length,
      pairwiseWithinTolerance: pairwise.filter((row) => row.withinTolerance).length,
    }),
  );
  return summary.missingExternal.length ||
    summary.missingTaxsim.length ||
    summary.unexpectedExternal.length ||
    summary.unexpectedTaxsim.length ||
    summary.byCategory.taxharness_outlier
    ? 1
    : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { calculateReturn } from "../../src/tax/engine.js";
import { CALCULATED_STATES, type FilingStateCode } from "../../src/tax/states/registry.js";
import { TAXSIM_STATE_CODES } from "../taxsim/mapper.js";
import { buildPolicyEngineInput } from "./mapper.js";
import {
  classifyMultiState,
  generateMultiStateVectors,
  type MultiStateComparison,
  type MultiStateOracleCase,
  oracleCasesFor,
  summarizeTaxHarness,
} from "./multi-state.js";
import { localTaxSituation } from "./multi-state-local.js";
import { PAIRED_STATES } from "./multi-state-pairs.js";

const bridge = fileURLToPath(new URL("./run_policyengine_multi_state.py", import.meta.url));
const oracleRows = z.array(
  z.object({ id: z.string(), resident: z.number().finite(), expected: z.number().finite(), creditIncome: z.number().finite().optional() }),
);

function parseStateFilter(raw: string): FilingStateCode[] {
  const allowed = new Set<string>([...CALCULATED_STATES, ...PAIRED_STATES]);
  const codes = raw
    .split(",")
    .map((code) => code.trim().toUpperCase())
    .filter(Boolean);
  if (codes.length === 0) throw new Error("--states expects a comma-separated list of state codes");
  const invalid = codes.filter((code) => !allowed.has(code));
  if (invalid.length > 0) throw new Error(`Unsupported --states codes: ${invalid.join(", ")}`);
  return [...new Set(codes)].filter((code): code is FilingStateCode => allowed.has(code));
}

function bridgeInput({ draft, state, localProfile, ...oracleCase }: MultiStateOracleCase) {
  const input = buildPolicyEngineInput(draft, 1, TAXSIM_STATE_CODES[state] ?? 0, true);
  return { ...oracleCase, year: draft.taxYear, situation: localProfile ? localTaxSituation(input, localProfile) : input.situation };
}

function runBridge(inputPath: string, python: string, jobs: string): string {
  const child = spawnSync(python, [bridge, inputPath, "--jobs", jobs], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`PolicyEngine bridge failed (${child.status ?? child.signal})\n${child.stderr}`);
  return child.stdout;
}

function countBy(comparisons: readonly MultiStateComparison[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const { category } of comparisons) counts[category] = (counts[category] ?? 0) + 1;
  return counts;
}

function main(): number {
  const { values } = parseArgs({
    options: {
      live: { type: "boolean" },
      external: { type: "string" },
      python: { type: "string" },
      jobs: { type: "string", default: "1" },
      states: { type: "string" },
      out: { type: "string", default: "reports/oracle-multi-state" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "bun scripts/oracles/oracle-multi-state.ts [--live | --external FILE] [--states CA,NY,...] [--python PATH] [--jobs N] [--out DIR]",
    );
    return 0;
  }
  if (values.live && values.external !== undefined) throw new Error("Use --live or --external, not both");
  if (!/^[1-9]\d*$/.test(values.jobs)) throw new Error("--jobs expects a positive integer");

  const vectors = generateMultiStateVectors(values.states === undefined ? undefined : parseStateFilter(values.states));
  const inputs = vectors.flatMap(oracleCasesFor).map(bridgeInput);
  mkdirSync(values.out, { recursive: true });
  const inputPath = join(values.out, "policyengine-input.json");
  writeFileSync(inputPath, JSON.stringify(inputs));
  console.log(JSON.stringify({ mode: "multi-state", cases: vectors.length, externalInputs: inputs.length, out: values.out }));
  if (!values.live && values.external === undefined) return 0;

  const python = values.python ?? process.env.POLICYENGINE_PYTHON ?? "reports/oracle-venv/bin/python";
  const raw = values.external === undefined ? runBridge(inputPath, python, values.jobs) : readFileSync(values.external, "utf8");
  const rows = oracleRows.parse(JSON.parse(raw));
  if (values.live) writeFileSync(join(values.out, "policyengine-output.json"), JSON.stringify(rows, null, 2));

  const byId = new Map(rows.map((row) => [row.id, row]));
  const comparisons = vectors.map((vector) =>
    classifyMultiState(
      vector,
      summarizeTaxHarness(vector.state, calculateReturn(vector.draft), calculateReturn(vector.residentDraft), vector.localProfile),
      byId,
    ),
  );
  const byCategory = countBy(comparisons);
  const federalChanged = comparisons.filter((row) => !row.federalUnchanged).map(({ id }) => id);
  writeFileSync(join(values.out, "comparison.json"), JSON.stringify({ byCategory, federalChanged, comparisons }, null, 2));
  for (const row of comparisons) {
    if (row.category !== "match") console.log([row.category, row.id, row.delta?.toFixed(2) ?? "-", row.reason ?? row.citation].join("\t"));
  }
  console.log(JSON.stringify({ byCategory, federalChanged }));
  return byCategory.unexplained || federalChanged.length ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

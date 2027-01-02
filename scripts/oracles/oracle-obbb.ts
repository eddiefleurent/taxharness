import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { calculateReturn } from "../../src/tax/engine.js";
import { normalizeTaxHarness, parseExternalOutput } from "./compare.js";
import { type ObbbField, obbbDivergenceReason } from "./divergences-obbb.js";
import { mapToPolicyEngineObbb } from "./obbb-mapper.js";
import { generateObbbVectors } from "./obbb-profiles.js";

const fields = ["fiitax", "eitc", "additionalMedicareTax"] as const satisfies readonly ObbbField[];
const tolerance = 1;
const money = z
  .number()
  .finite()
  .refine((value) => Number.isSafeInteger(Math.round(value * 100)));
const supplementRow = z.object({ eitc: money, additionalMedicareTax: money });

function pythonOutput(interpreter: string, script: string, inputPath: string): string {
  const bridge = fileURLToPath(new URL(script, import.meta.url));
  const child = spawnSync(interpreter, [bridge, inputPath], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${script} failed (${child.status ?? child.signal})\n${child.stderr}`);
  return child.stdout;
}

function main(): number {
  const { values } = parseArgs({
    options: {
      "dry-run": { type: "boolean" },
      live: { type: "boolean" },
      external: { type: "string" },
      python: { type: "string" },
      out: { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log("bun scripts/oracles/oracle-obbb.ts [--dry-run | --live | --external FILE] [--python PATH] [--out DIR]");
    return 0;
  }
  if (
    [values["dry-run"], values.live, values.external !== undefined].filter(Boolean).length > 1 ||
    (values.python !== undefined && !values.live)
  ) {
    throw new Error("Use at most one mode, and use --python only with --live");
  }

  const out = values.out ?? "reports/oracle-obbb";
  const inputFile = "policyengine-input.json";
  const outputFile = "policyengine-output.json";
  const comparisonFile = "comparison.json";
  const inputPath = join(out, inputFile);
  if (
    values.external !== undefined &&
    (resolve(values.external) === resolve(inputPath) ||
      (existsSync(values.external) && existsSync(inputPath) && realpathSync(values.external) === realpathSync(inputPath)))
  ) {
    throw new Error(`--external cannot point to the generated ${inputFile} file`);
  }
  const write = (file: string, data: unknown) => writeFileSync(join(out, file), JSON.stringify(data, null, 2));
  const vectors = generateObbbVectors();
  const inputs = vectors.map(({ taxsimid, draft }) => mapToPolicyEngineObbb(draft, taxsimid));
  mkdirSync(out, { recursive: true });
  write(inputFile, inputs);
  if (!values.live && values.external === undefined) {
    write(
      "dry-run.json",
      vectors.map(({ taxsimid, profile, draft }) => ({ taxsimid, profile, year: draft.taxYear, filingStatus: draft.filingStatus })),
    );
    console.log(JSON.stringify({ mode: "dry-run", profiles: vectors.length, out }));
    return 0;
  }

  if (values.live) {
    rmSync(join(out, outputFile), { force: true });
    rmSync(join(out, comparisonFile), { force: true });
  }
  const raw = (() => {
    if (values.external !== undefined) return readFileSync(values.external, "utf8");
    const interpreter = values.python ?? process.env.POLICYENGINE_PYTHON ?? "reports/oracle-venv/bin/python";
    const rows = parseExternalOutput(pythonOutput(interpreter, "./run_policyengine.py", inputPath));
    const medicare = z
      .record(z.string(), money)
      .parse(JSON.parse(pythonOutput(interpreter, "./run_policyengine_obbb_medicare.py", inputPath)));
    if (Object.keys(medicare).length !== vectors.length) throw new Error("Unexpected number of PolicyEngine Medicare result IDs");
    return JSON.stringify(rows.map((row) => ({ ...row, additionalMedicareTax: medicare[row.taxsimid] })));
  })();
  const supplements = z.array(supplementRow).parse(JSON.parse(raw));
  const external = parseExternalOutput(raw).map((row, index) => {
    const supplement = supplements[index];
    if (!supplement) throw new Error(`Missing supplemental amounts for taxsimid ${row.taxsimid}`);
    return { ...row, ...supplement };
  });
  const byId = new Map(external.map((row) => [row.taxsimid, row]));
  if (byId.size !== external.length || byId.size !== vectors.length) {
    throw new Error(
      `Expected ${vectors.length} distinct PolicyEngine result IDs; received ${external.length} rows and ${byId.size} distinct IDs`,
    );
  }
  const comparisons = vectors.map(({ taxsimid, profile, draft }) => {
    const year = draft.taxYear;
    const row = byId.get(taxsimid);
    if (!row || row.year !== year || row.state !== 0) {
      throw new Error(`Missing or mismatched PolicyEngine result for taxsimid ${taxsimid} (${year}, federal only)`);
    }
    const result = calculateReturn(draft);
    const taxharness = { ...normalizeTaxHarness(result), additionalMedicareTax: result.federal.additionalMedicareTaxCents / 100 };
    return {
      taxsimid,
      profile,
      year,
      filingStatus: draft.filingStatus,
      checks: fields.map((field) => {
        const delta = (Math.round(row[field] * 100) - Math.round(taxharness[field] * 100)) / 100;
        const difference = { profile, year, field, delta };
        const reason = Math.abs(delta) > tolerance ? obbbDivergenceReason(difference) : undefined;
        const status = Math.abs(delta) <= tolerance ? "match" : reason ? "policyengine_divergence" : "unexplained";
        return { ...difference, taxharness: taxharness[field], policyengine: row[field], status, reason };
      }),
    };
  });
  const checks = comparisons.flatMap((row) => row.checks);
  const outliers = checks.filter(({ status }) => status === "unexplained");
  const summary = {
    profiles: comparisons.length,
    exactProfiles: comparisons.filter(({ checks }) => checks.every(({ delta }) => delta === 0)).length,
    withinToleranceProfiles: comparisons.filter(({ checks }) => checks.every(({ status }) => status === "match")).length,
    exactFederalIncomeTax: checks.filter(({ field, delta }) => field === "fiitax" && delta === 0).length,
    knownDifferences: checks.filter(({ status }) => status === "policyengine_divergence").length,
    outliers,
  };
  if (values.live) write(outputFile, external);
  write(comparisonFile, { tolerance, ...summary, comparisons });
  console.log(JSON.stringify(summary));
  return outliers.length > 0 ? 1 : 0;
}

try {
  process.exitCode = main();
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { z } from "zod";
import { calculateReturn } from "../../src/tax/engine.js";
import { obbbDivergenceReason } from "./divergences-obbb.js";
import { normalizeTaxHarnessObbb, obbbAmounts, obbbFields } from "./obbb-fields.js";
import { mapToPolicyEngineObbb } from "./obbb-mapper.js";
import { generateObbbVectors } from "./obbb-profiles.js";

const tolerance = 1;
const outputRows = z.array(obbbAmounts.extend({ taxsimid: z.int().positive(), year: z.int(), state: z.int(), siitax: z.number() }));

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
  const interpreter = values.python ?? process.env.POLICYENGINE_PYTHON ?? "reports/oracle-venv/bin/python";
  const raw =
    values.external === undefined
      ? pythonOutput(interpreter, "./run_policyengine_obbb.py", inputPath)
      : readFileSync(values.external, "utf8");
  const external = outputRows.parse(JSON.parse(raw));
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
    const taxharness = normalizeTaxHarnessObbb(calculateReturn(draft));
    return {
      taxsimid,
      profile,
      year,
      filingStatus: draft.filingStatus,
      mappingLimitations: [
        ...(draft.isoBargainElementCents ? ["ISO spread is added to PolicyEngine's computed AMTI; it has no dedicated ISO input."] : []),
        ...((draft.form8962?.annual?.aptcCents ?? 0) > 0
          ? ["PolicyEngine computes gross PTC but does not reconcile advance payments or model the repayment cap."]
          : []),
        ...(draft.passiveActivities?.some(
          ({ activityKind, currentIncomeOrLossCents }) => activityKind === "rental" && currentIncomeOrLossCents < 0,
        )
          ? ["PolicyEngine receives the raw rental loss; it does not model the Form 8582 special allowance or suspension."]
          : []),
      ],
      checks: obbbFields
        .filter((field) => field !== "amtExemption" || profile.startsWith("amt_"))
        .map((field) => {
          const delta = (Math.round(row[field] * 100) - Math.round(taxharness[field] * 100)) / 100;
          const difference = { profile, year, field, delta };
          const reason = Math.abs(delta) > tolerance ? obbbDivergenceReason(difference) : undefined;
          const status = Math.abs(delta) <= tolerance ? "match" : reason ? "policyengine_divergence" : "unexplained";
          return { ...difference, taxharness: taxharness[field], policyengine: row[field], status, reason };
        }),
    };
  });
  const checks = comparisons.flatMap((row) => row.checks);
  const outliers = checks
    .filter(({ status }) => status === "unexplained")
    .map(({ profile, year, field, taxharness, policyengine, delta }) => ({ profile, year, field, taxharness, policyengine, delta }));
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

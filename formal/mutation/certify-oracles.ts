#!/usr/bin/env bun
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { assertSupportedBun } from "./bun-version.ts";
import {
  CERTIFIED_SIDECAR_RUNNERS,
  type CertifiedReplay,
  certify,
  loadReplayCapture,
  resolveOracleCapturePaths,
} from "./oracles.ts";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

interface CliOptions {
  outDir: string;
  python?: string;
  validateOnly: boolean;
}

export function validateOracleCaptureDir(outDir: string): CertifiedReplay {
  const resolvedOutDir = path.resolve(outDir);
  const { replayPath, gapPath, sidecarPaths } = resolveOracleCapturePaths(resolvedOutDir);
  const captured = loadReplayCapture(replayPath, gapPath, sidecarPaths);
  if (captured === null) {
    throw new Error(`invalid or incomplete oracle captures in ${resolvedOutDir}`);
  }
  return captured;
}

export async function certifyOraclesToDir(options: {
  outDir: string;
  pythonPath: string;
  root?: string;
}): Promise<CertifiedReplay> {
  const resolvedOutDir = path.resolve(options.outDir);
  mkdirSync(resolvedOutDir, { recursive: true });
  await certify(options.pythonPath, options.root ?? ROOT, resolvedOutDir);
  return validateOracleCaptureDir(resolvedOutDir);
}

function parseCli(argv: readonly string[]): CliOptions | null {
  let outDir: string | undefined;
  let python: string | undefined;
  let validateOnly = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === undefined) return null;
    if (arg === "--validate-only") {
      validateOnly = true;
    } else if (arg === "--out-dir") {
      const value = argv[i + 1];
      if (value === undefined || value.trim().length === 0) return null;
      outDir = value;
      i += 1;
    } else if (arg.startsWith("--out-dir=")) {
      const value = arg.slice("--out-dir=".length);
      if (value.trim().length === 0) return null;
      outDir = value;
    } else if (arg === "--python") {
      const value = argv[i + 1];
      if (value === undefined || value.trim().length === 0) return null;
      python = value;
      i += 1;
    } else if (arg.startsWith("--python=")) {
      const value = arg.slice("--python=".length);
      if (value.trim().length === 0) return null;
      python = value;
    } else {
      return null;
    }
  }
  if (outDir === undefined) return null;
  return { outDir, python, validateOnly };
}

function summarizeReplay(replay: CertifiedReplay): string {
  const rows = Object.values(replay.certified).reduce((acc, list) => acc + list.length, 0);
  const sidecars = CERTIFIED_SIDECAR_RUNNERS.map(
    (spec) => `${replay.sidecarCases?.[spec.id]?.length ?? (spec.id === "gap-sweep" ? replay.gapCases.length : 0)} ${spec.id}`,
  ).join(", ");
  return `${rows} replay rows and sidecar rows (${sidecars})`;
}

async function main(argv: readonly string[]): Promise<number> {
  const options = parseCli(argv);
  if (options === null) {
    process.stderr.write("usage: bun formal/mutation/certify-oracles.ts --out-dir <dir> [--python <path>] [--validate-only]\n");
    return 2;
  }
  const resolvedOutDir = path.resolve(options.outDir);
  if (options.validateOnly) {
    const validated = validateOracleCaptureDir(resolvedOutDir);
    console.log(`oracles validated in ${resolvedOutDir}: ${summarizeReplay(validated)}`);
    console.log("RESULT ok");
    return 0;
  }
  const python = options.python ?? (existsSync(path.join(ROOT, "formal/.venv/bin/python")) ? "formal/.venv/bin/python" : "python3");
  const pythonPath = python.includes("/") && !path.isAbsolute(python) ? path.join(ROOT, python) : python;
  const started = performance.now();
  const certified = await certifyOraclesToDir({ outDir: resolvedOutDir, pythonPath, root: ROOT });
  console.log(`oracles certified in ${resolvedOutDir}: ${summarizeReplay(certified)} (${((performance.now() - started) / 1000).toFixed(1)}s)`);
  console.log("RESULT ok");
  return 0;
}

if (import.meta.main) {
  try {
    assertSupportedBun();
    process.exitCode = await main(process.argv.slice(2));
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

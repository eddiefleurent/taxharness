import { type ChildProcess, spawn } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export interface ProcResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  timedOut: boolean;
  spawnError: string | null;
  stdout: string;
  stderr: string;
}

export interface CertifiedReplay {
  payload: Record<string, unknown>;
  certified: Record<string, unknown[]>;
  gapCases: unknown[];
  sidecarCases?: Record<string, unknown[]>;
}

export interface CertifiedSidecarSpec {
  readonly id: string;
  readonly runnerPath: string;
  readonly exportName: string;
  readonly z3Task: string;
  readonly captureEnvVar: string;
  readonly captureFile: string;
}

export interface Oracle {
  name: string;
  args: string[];
  input: string;
  timeoutMs?: number;
  verdict(result: ProcResult): string | null;
}

export const REPLAY_RUNNER = "formal/z3/bun_sync_runner.js";
export const AST_CHECK_RUNNER = "formal/z3/bun_sync_ast_checks.js";
export const GAP_RUNNER = "formal/z3/bun_sync_federal_gaps_sweep.js";
export const CERTIFIED_SIDECAR_RUNNERS: readonly CertifiedSidecarSpec[] = [
  {
    id: "gap-sweep",
    runnerPath: GAP_RUNNER,
    exportName: "runGapSweepCases",
    z3Task: "federal_gaps_sweep",
    captureEnvVar: "TAXHARNESS_GAPS_SWEEP_CAPTURE",
    captureFile: "gap-oracle.json",
  },
  {
    id: "federal-worksheets",
    runnerPath: "formal/z3/bun_sync_federal_worksheets.js",
    exportName: "runFederalWorksheetCases",
    z3Task: "federal_worksheets",
    captureEnvVar: "TAXHARNESS_FEDERAL_WORKSHEETS_CAPTURE",
    captureFile: "federal-worksheets-oracle.json",
  },
  {
    id: "deduction-elections",
    runnerPath: "formal/z3/bun_sync_deduction_elections.js",
    exportName: "runDeductionElectionCases",
    z3Task: "deduction_election_calculators",
    captureEnvVar: "TAXHARNESS_DEDUCTION_ELECTIONS_CAPTURE",
    captureFile: "deduction-elections-oracle.json",
  },
] as const;
export const CERTIFIED_SIDECAR_IDS: ReadonlySet<string> = new Set(CERTIFIED_SIDECAR_RUNNERS.map((spec) => spec.id));
const ALL_SIDECAR_IDS = CERTIFIED_SIDECAR_RUNNERS.map((spec) => spec.id);

export function oracleTaskNames(sidecarIds: readonly string[] = ALL_SIDECAR_IDS): string[] {
  const wanted = CERTIFIED_SIDECAR_RUNNERS.filter((spec) => sidecarIds.includes(spec.id));
  return ["minimal_drop_and_bun_check", ...wanted.map((spec) => spec.z3Task)];
}
const PRISTINE_CERTIFICATION_TIMEOUT_MS = 600_000;
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

function killProcessGroup(child: ChildProcess): void {
  if (child.pid === undefined) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
}

const MAX_STEP_MS = 120_000;
const MIN_HANG_MS = 20_000;
const HANG_FACTOR = 20;

export function hangLimitMs(pristineMs: number): number {
  return Math.min(MAX_STEP_MS, Math.max(MIN_HANG_MS, Math.ceil(pristineMs * HANG_FACTOR)));
}

export function run(command: string, args: string[], cwd: string, input = "", env: NodeJS.ProcessEnv = process.env, timeoutMs = MAX_STEP_MS): Promise<ProcResult> {
  return new Promise((resolve) => {
    const forward = (signal: NodeJS.Signals): void => {
      killProcessGroup(child);
      process.kill(process.pid, signal);
    };
    process.once("SIGINT", forward);
    process.once("SIGTERM", forward);
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"], detached: true });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    let spawnError: string | null = null;
    const timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      timedOut = true;
      killProcessGroup(child);
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      spawnError = String(error);
      err.push(Buffer.from(spawnError));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      process.off("SIGINT", forward);
      process.off("SIGTERM", forward);
      resolve({
        code,
        signal,
        timedOut,
        spawnError,
        stdout: Buffer.concat(out).toString("utf8"),
        stderr: Buffer.concat(err).toString("utf8"),
      });
    });
    child.stdin.on("error", () => undefined);
    child.stdin.end(input);
  });
}

export const INFRA_ERROR_RE =
  /Cannot find module|ResolveMessage|Failed to resolve|ENOENT|Unable to open|Unexpected token|ParseError/;

function assertHealthyProcess(name: string, result: ProcResult): void {
  if (result.spawnError !== null) throw new Error(`${name} spawn failed: ${result.spawnError}`);
  if (result.timedOut) throw new Error(`${name} timed out`);
  if (result.signal !== null) throw new Error(`${name} terminated by signal ${result.signal}`);
  if (result.code !== 0 && INFRA_ERROR_RE.test(result.stderr)) {
    throw new Error(`${name} runner/module error (exit ${result.code}): ${errorLine(result)}`);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCertifiedRows(value: unknown): value is Record<string, unknown[]> {
  return isRecord(value) && Object.values(value).every(Array.isArray);
}

export function assertCertifiedPayloadAlignment(
  payload: Record<string, unknown>,
  certified: Record<string, unknown[]>,
): void {
  const checkLeaf = (sectionKey: string, leaf: string, rows: unknown[]): void => {
    if (!Object.hasOwn(certified, leaf)) {
      throw new Error(`missing certified rows for payload section ${sectionKey}`);
    }
    const expected = certified[leaf];
    if (!Array.isArray(expected) || expected.length !== rows.length) {
      throw new Error(`certified row count mismatch for payload section ${sectionKey}`);
    }
  };
  for (const [key, value] of Object.entries(payload)) {
    if (Array.isArray(value)) {
      checkLeaf(key, key, value);
    } else if (isRecord(value)) {
      for (const [subKey, subVal] of Object.entries(value)) {
        if (Array.isArray(subVal)) checkLeaf(`${key}.${subKey}`, subKey, subVal);
      }
    }
  }
}

function loadJsonArray(filePath: string): unknown[] | null {
  if (!existsSync(filePath)) return null;
  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
  return Array.isArray(raw) ? raw : null;
}

export function loadReplayCapture(
  replayPath: string,
  gapPath?: string,
  sidecarPaths?: Readonly<Record<string, string>>,
): CertifiedReplay | null {
  if (!existsSync(replayPath)) return null;
  let rawReplay: unknown;
  try {
    rawReplay = JSON.parse(readFileSync(replayPath, "utf8"));
  } catch {
    return null;
  }
  if (!isRecord(rawReplay) || !isRecord(rawReplay.payload) || !isCertifiedRows(rawReplay.certified)) {
    return null;
  }
  try {
    assertCertifiedPayloadAlignment(rawReplay.payload, rawReplay.certified);
  } catch {
    return null;
  }
  let gapCases: unknown[] = [];
  if (gapPath !== undefined && (sidecarPaths === undefined || Object.hasOwn(sidecarPaths, "gap-sweep"))) {
    const rawGapCases = loadJsonArray(gapPath);
    if (rawGapCases === null) return null;
    gapCases = rawGapCases;
  }
  if (sidecarPaths !== undefined) {
    const sidecarCases: Record<string, unknown[]> = {};
    for (const [id, filePath] of Object.entries(sidecarPaths)) {
      const rows = loadJsonArray(filePath);
      if (rows === null) return null;
      sidecarCases[id] = rows;
    }
    const loadedGap = sidecarCases["gap-sweep"];
    if (loadedGap !== undefined) gapCases = loadedGap;
    return { payload: rawReplay.payload, certified: rawReplay.certified, gapCases, sidecarCases };
  }
  return { payload: rawReplay.payload, certified: rawReplay.certified, gapCases };
}

export function resolveOracleCapturePaths(
  oracleDir: string,
  sidecarIds: readonly string[] = ALL_SIDECAR_IDS,
): {
  replayPath: string;
  gapPath: string;
  sidecarPaths: Record<string, string>;
} {
  const resolvedDir = path.resolve(oracleDir);
  const sidecarPaths = Object.fromEntries(
    CERTIFIED_SIDECAR_RUNNERS.filter((spec) => sidecarIds.includes(spec.id)).map((spec) => [spec.id, path.join(resolvedDir, spec.captureFile)]),
  );
  return {
    replayPath: path.join(resolvedDir, "replay-oracle.json"),
    gapPath: sidecarPaths["gap-sweep"] ?? path.join(resolvedDir, "gap-oracle.json"),
    sidecarPaths,
  };
}

export function pruneUnselectedSidecarCaptures(dir: string, sidecarIds: readonly string[] = ALL_SIDECAR_IDS): void {
  const resolvedDir = path.resolve(dir);
  for (const spec of CERTIFIED_SIDECAR_RUNNERS) {
    if (!sidecarIds.includes(spec.id)) rmSync(path.join(resolvedDir, spec.captureFile), { force: true });
  }
}

export async function resolveCertifiedOracles(
  pythonPath: string,
  firstDir: string,
  scratch: string,
  sidecarIds: readonly string[],
  oracleDir?: string,
  requireOracleDir = false,
): Promise<{ replay: CertifiedReplay; replayPath: string; gapPath: string; sidecarPaths: Record<string, string>; fromCaptureDir?: string }> {
  if (oracleDir !== undefined && oracleDir.length > 0) {
    const resolvedDir = path.resolve(oracleDir);
    const { replayPath, gapPath, sidecarPaths } = resolveOracleCapturePaths(resolvedDir, sidecarIds);
    const loaded = loadReplayCapture(replayPath, gapPath, sidecarPaths);
    if (loaded !== null) {
      return { replay: loaded, replayPath, gapPath, sidecarPaths, fromCaptureDir: resolvedDir };
    }
    if (requireOracleDir) {
      const missing = [replayPath, ...Object.values(sidecarPaths)].filter((filePath) => !existsSync(filePath));
      const detail =
        missing.length > 0
          ? `missing required file(s): ${missing.map((filePath) => path.basename(filePath)).join(", ")}`
          : "invalid or misaligned oracle capture JSON";
      throw new Error(`pre-certified oracle capture in ${resolvedDir} is unusable (${detail}); refusing to rebuild with ${pythonPath}`);
    }
  }
  const replay = await certify(pythonPath, firstDir, scratch, sidecarIds);
  return {
    replay,
    ...resolveOracleCapturePaths(scratch, sidecarIds),
  };
}

export async function certify(
  python: string,
  dir: string,
  scratch: string,
  sidecarIds: readonly string[] = ALL_SIDECAR_IDS,
): Promise<CertifiedReplay> {
  pruneUnselectedSidecarCaptures(scratch, sidecarIds);
  const { replayPath, gapPath, sidecarPaths } = resolveOracleCapturePaths(scratch, sidecarIds);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    PYTHONDONTWRITEBYTECODE: "1",
    TAXHARNESS_BUN_SYNC_CAPTURE: replayPath,
  };
  for (const spec of CERTIFIED_SIDECAR_RUNNERS) {
    const capturePath = sidecarPaths[spec.id];
    if (capturePath !== undefined) env[spec.captureEnvVar] = capturePath;
  }
  const result = await run(python, [path.join(dir, "formal/z3/check-tax.py"), "--only", oracleTaskNames(sidecarIds).join(",")], dir, "", env, PRISTINE_CERTIFICATION_TIMEOUT_MS);
  const allSidecarsPresent = Object.values(sidecarPaths).every((filePath) => existsSync(filePath));
  if (result.code !== 0 || !result.stdout.includes("RESULT ok") || !existsSync(replayPath) || !allSidecarsPresent) {
    throw new Error(`pristine Z3 replay did not certify (exit ${result.code}):\n${result.stdout.slice(-2000)}${result.stderr.slice(-2000)}`);
  }
  const captured = loadReplayCapture(replayPath, gapPath, sidecarPaths);
  if (captured === null) {
    throw new Error("invalid replay-oracle.json or sidecar oracle capture shape");
  }
  return captured;
}

function errorLine(result: ProcResult): string {
  const line = result.stderr.split("\n").find((l) => /Error/.test(l)) ?? `exit ${result.code}`;
  return line.trim().slice(0, 160);
}

function emptied(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, emptied(v)]));
}

export function slicePayload(payload: Record<string, unknown>, slice: readonly string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) {
    out[k] = emptied(v);
  }
  for (const entry of slice) {
    const dot = entry.indexOf(".");
    if (dot < 0) {
      if (!Object.hasOwn(payload, entry)) throw new Error(`missing payload key ${entry}`);
      out[entry] = payload[entry];
    } else {
      const head = entry.slice(0, dot);
      const leaf = entry.slice(dot + 1);
      const group = out[head];
      const source = payload[head];
      if (!isRecord(group) || !isRecord(source)) throw new Error(`missing payload group ${head}`);
      if (!Object.hasOwn(source, leaf)) throw new Error(`missing payload key ${entry}`);
      group[leaf] = source[leaf];
    }
  }
  return out;
}

function firstDifference(actual: Record<string, unknown[]>, expected: Record<string, unknown[]>): string {
  for (const [key, rows] of Object.entries(expected)) {
    const got = actual[key] ?? [];
    for (let i = 0; i < rows.length; i++) if (JSON.stringify(got[i]) !== JSON.stringify(rows[i])) return `${key}[${i}]`;
  }
  return "shape";
}

export function replayOracle(name: string, replay: CertifiedReplay, slice?: readonly string[]): Oracle {
  if (slice !== undefined && slice.length === 0) {
    throw new Error(`${name} slice must not be empty`);
  }
  const script = readFileSync(path.resolve(REPO_ROOT, REPLAY_RUNNER), "utf8");
  const keep = slice ? new Set(slice.map((entry) => entry.split(".").at(-1) ?? entry)) : undefined;
  const expected = keep
    ? Object.fromEntries(Object.entries(replay.certified).map(([k, v]) => [k, keep.has(k) ? v : []]))
    : replay.certified;
  const expectedJson = JSON.stringify(expected);
  return {
    name,
    args: ["-e", script],
    input: JSON.stringify(slice ? slicePayload(replay.payload, slice) : replay.payload),
    verdict(result) {
      assertHealthyProcess(name, result);
      if (result.code !== 0) {
        if (!/RangeError|Error:/.test(result.stderr)) {
          throw new Error(`${name} unrecognized nonzero exit ${result.code}: ${errorLine(result)}`);
        }
        return `crash ${errorLine(result)}`;
      }
      const actual: unknown = JSON.parse(result.stdout);
      if (!isCertifiedRows(actual)) {
        throw new Error(`${name} invalid JSON output shape`);
      }
      return JSON.stringify(actual) === expectedJson ? null : `mismatch ${firstDifference(actual, expected)}`;
    },
  };
}

export function astCheckOracle(replay: CertifiedReplay): Oracle {
  const script = readFileSync(path.resolve(REPO_ROOT, AST_CHECK_RUNNER), "utf8");
  return {
    name: "ast-check",
    args: ["-e", script],
    input: JSON.stringify(replay.payload),
    timeoutMs: 30_000,
    verdict(result) {
      if (result.timedOut && result.stdout.trim() === "RESULT ok") return null;
      if (result.timedOut) throw new Error("ast-check timed out without confirmed mutant hang");
      assertHealthyProcess("ast-check", result);
      if (result.code !== 0) {
        if (!/RangeError|Error:/.test(result.stderr)) {
          throw new Error(`ast-check unrecognized nonzero exit ${result.code}: ${errorLine(result)}`);
        }
        return `probe failed ${errorLine(result)}`;
      }
      return result.stdout.trim() === "RESULT ok" ? null : `unexpected output ${result.stdout.trim().slice(0, 120)}`;
    },
  };
}

export function sidecarOracle(spec: CertifiedSidecarSpec, cases: readonly unknown[]): Oracle {
  const count = String(cases.length);
  return {
    name: spec.id,
    args: [spec.runnerPath],
    input: JSON.stringify(cases),
    verdict(result) {
      assertHealthyProcess(spec.id, result);
      if (result.code !== 0) {
        if (!/got |RangeError|Error:/.test(result.stderr)) {
          throw new Error(`${spec.id} unrecognized nonzero exit ${result.code}: ${errorLine(result)}`);
        }
        return `mismatch ${errorLine(result).replace(/^.*?: (\w+ got)/, "$1")}`;
      }
      return result.stdout.trim() === count ? null : `count ${result.stdout.trim()}`;
    },
  };
}

export function gapSweepOracle(replay: CertifiedReplay): Oracle {
  const gapSpec = CERTIFIED_SIDECAR_RUNNERS.find((spec) => spec.id === "gap-sweep");
  if (gapSpec === undefined) throw new Error("missing gap-sweep sidecar spec");
  return sidecarOracle(gapSpec, replay.sidecarCases?.["gap-sweep"] ?? replay.gapCases);
}

export interface JudgeResult {
  killer: string | null;
  detail: string;
}

function completedProbe(oracle: Oracle, result: ProcResult): boolean {
  return oracle.name === "ast-check" && result.stdout.trim() === "RESULT ok";
}

function timeoutKillDetail(oracle: Oracle): string {
  return oracle.name === "ast-check"
    ? "probe failed timed out after passing pristine control"
    : `${oracle.name} timed out after passing pristine control`;
}

function assertPristineControlPasses(oracle: Oracle, control: ProcResult): void {
  const prefix = `${oracle.name} timed out without a passing pristine control`;
  if (control.timedOut || control.signal !== null || control.spawnError !== null || control.code !== 0) {
    throw new Error(
      `${prefix} (exit ${control.code}, signal ${control.signal}, control timed out ${control.timedOut})`,
    );
  }
  let controlVerdict: string | null;
  try {
    controlVerdict = oracle.verdict(control);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${prefix} (control ${message})`);
  }
  if (controlVerdict !== null) throw new Error(`${prefix} (control ${controlVerdict})`);
}

const measuredLimits = new WeakMap<Oracle, Promise<number>>();

async function measureLimit(oracle: Oracle, controlDir: string, limitFor: (pristineMs: number) => number): Promise<number> {
  const started = performance.now();
  const control = await run(process.execPath, oracle.args, controlDir, oracle.input, process.env);
  return control.code === 0 && !control.timedOut ? limitFor(performance.now() - started) : MAX_STEP_MS;
}

function stepLimit(oracle: Oracle, controlDir: string, limitFor: (pristineMs: number) => number): Promise<number> {
  if (oracle.timeoutMs !== undefined) return Promise.resolve(oracle.timeoutMs);
  const known = measuredLimits.get(oracle) ?? measureLimit(oracle, controlDir, limitFor);
  measuredLimits.set(oracle, known);
  return known;
}

export async function judge(dir: string, oracles: Oracle[], controlDir: string, limitFor = hangLimitMs): Promise<JudgeResult> {
  for (const oracle of oracles) {
    const limitMs = await stepLimit(oracle, controlDir, limitFor);
    const result = await run(process.execPath, oracle.args, dir, oracle.input, process.env, limitMs);
    if (completedProbe(oracle, result)) {
      const verdict = oracle.verdict(result);
      if (verdict !== null) return { killer: oracle.name, detail: verdict };
      continue;
    }
    if (result.timedOut) {
      const control = await run(process.execPath, oracle.args, controlDir, oracle.input, process.env, oracle.timeoutMs);
      assertPristineControlPasses(oracle, control);
      const repeat = await run(process.execPath, oracle.args, dir, oracle.input, process.env, limitMs);
      if (repeat.timedOut) {
        if (completedProbe(oracle, repeat)) {
          const repeatedVerdict = oracle.verdict(repeat);
          if (repeatedVerdict !== null) return { killer: oracle.name, detail: repeatedVerdict };
          continue;
        }
        return { killer: oracle.name, detail: timeoutKillDetail(oracle) };
      }
      const repeatedVerdict = oracle.verdict(repeat);
      if (repeatedVerdict !== null) return { killer: oracle.name, detail: repeatedVerdict };
      continue;
    }
    const verdict = oracle.verdict(result);
    if (verdict !== null) return { killer: oracle.name, detail: verdict };
  }
  return { killer: null, detail: "agrees with every certified Z3 replay row" };
}

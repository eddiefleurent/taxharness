import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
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
const ORACLE_TASKS = "minimal_drop_and_bun_check,federal_gaps_sweep";
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

export function run(command: string, args: string[], cwd: string, input = "", env: NodeJS.ProcessEnv = process.env, timeoutMs = 120_000): Promise<ProcResult> {
  return new Promise((resolve) => {
    const child = spawn(command, args, { cwd, env, stdio: ["pipe", "pipe", "pipe"] });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let timedOut = false;
    let spawnError: string | null = null;
    const timer = setTimeout(() => {
      if (child.exitCode !== null || child.signalCode !== null) return;
      timedOut = true;
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.on("error", (error) => {
      spawnError = String(error);
      err.push(Buffer.from(spawnError));
    });
    child.on("close", (code, signal) => {
      clearTimeout(timer);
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

export const ASSERTION_ONLY_PAYLOAD_LEAVES: ReadonlySet<string> = new Set(["nonJointSpouse"]);

function isCertifiedRows(value: unknown): value is Record<string, unknown[]> {
  return isRecord(value) && Object.values(value).every(Array.isArray);
}

export function assertCertifiedPayloadAlignment(
  payload: Record<string, unknown>,
  certified: Record<string, unknown[]>,
): void {
  const checkLeaf = (sectionKey: string, leaf: string, rows: unknown[]): void => {
    if (ASSERTION_ONLY_PAYLOAD_LEAVES.has(leaf)) return;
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

export function loadReplayCapture(replayPath: string, gapPath?: string): CertifiedReplay | null {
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
  if (gapPath !== undefined) {
    if (!existsSync(gapPath)) return null;
    let rawGapCases: unknown;
    try {
      rawGapCases = JSON.parse(readFileSync(gapPath, "utf8"));
    } catch {
      return null;
    }
    if (!Array.isArray(rawGapCases)) return null;
    gapCases = rawGapCases;
  }
  return { payload: rawReplay.payload, certified: rawReplay.certified, gapCases };
}

export function resolveOracleCapturePaths(oracleDir: string): { replayPath: string; gapPath: string } {
  const resolvedDir = path.resolve(oracleDir);
  return {
    replayPath: path.join(resolvedDir, "replay-oracle.json"),
    gapPath: path.join(resolvedDir, "gap-oracle.json"),
  };
}

export async function certify(python: string, dir: string, scratch: string): Promise<CertifiedReplay> {
  const replayPath = path.join(scratch, "replay-oracle.json");
  const gapPath = path.join(scratch, "gap-oracle.json");
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: "1", TAXHARNESS_BUN_SYNC_CAPTURE: replayPath, TAXHARNESS_GAPS_SWEEP_CAPTURE: gapPath };
  const result = await run(python, [path.join(dir, "formal/z3/check-tax.py"), "--only", ORACLE_TASKS], dir, "", env);
  if (result.code !== 0 || !result.stdout.includes("RESULT ok") || !existsSync(replayPath) || !existsSync(gapPath)) {
    throw new Error(`pristine Z3 replay did not certify (exit ${result.code}):\n${result.stdout.slice(-2000)}${result.stderr.slice(-2000)}`);
  }
  const captured = loadReplayCapture(replayPath, gapPath);
  if (captured === null) {
    throw new Error("invalid replay-oracle.json or gap-oracle.json shape");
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

export function gapSweepOracle(replay: CertifiedReplay): Oracle {
  const count = String(replay.gapCases.length);
  return {
    name: "gap-sweep",
    args: [GAP_RUNNER],
    input: JSON.stringify(replay.gapCases),
    verdict(result) {
      assertHealthyProcess("gap-sweep", result);
      if (result.code !== 0) {
        if (!/got |RangeError|Error:/.test(result.stderr)) {
          throw new Error(`gap-sweep unrecognized nonzero exit ${result.code}: ${errorLine(result)}`);
        }
        return `mismatch ${errorLine(result).replace(/^.*?: (\w+ got)/, "$1")}`;
      }
      return result.stdout.trim() === count ? null : `count ${result.stdout.trim()}`;
    },
  };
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

export async function judge(dir: string, oracles: Oracle[], controlDir: string): Promise<JudgeResult> {
  for (const oracle of oracles) {
    const result = await run(process.execPath, oracle.args, dir, oracle.input, process.env, oracle.timeoutMs);
    if (completedProbe(oracle, result)) {
      const verdict = oracle.verdict(result);
      if (verdict !== null) return { killer: oracle.name, detail: verdict };
      continue;
    }
    if (result.timedOut) {
      const control = await run(process.execPath, oracle.args, controlDir, oracle.input, process.env, oracle.timeoutMs);
      assertPristineControlPasses(oracle, control);
      const repeat = await run(process.execPath, oracle.args, dir, oracle.input, process.env, oracle.timeoutMs);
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

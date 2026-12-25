import { type ChildProcess, spawn } from "node:child_process";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { discoverTopLevelFunctions, type Mutant, type MutationTarget, parseSourceFile } from "./mutants.ts";
import type { WorkerMessage, WorkerPhase, WorkerRequest } from "./mutant-worker.ts";
import { astCheckOracle, type CertifiedReplay, gapSweepOracle, judge, type JudgeResult, type Oracle, replayOracle } from "./oracles.ts";
import { buildStaticReachability, listPayloadSectionKeys, type StaticReachability } from "./reachability.ts";

const WORKER_SCRIPT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "mutant-worker.ts");
const REPLAY_TIMEOUT_MS = 120_000;
const AST_TIMEOUT_MS = 30_000;
const WORKER_RECYCLE_INTERVAL = 400;
const SLOW_SECTIONS = new Set(["extraForms.form8960", "extraForms.creditWaterfall", "extraForms.nolCarryforward"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isWorkerPhase(value: unknown): value is WorkerPhase {
  return value === "slice" || value === "gap-sweep" || value === "z3-replay" || value === "ast-check";
}

function parseWorkerMessage(raw: unknown): WorkerMessage | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  if (raw.type === "ready") return { type: "ready" };
  if (raw.type === "phase" && typeof raw.id === "string" && isWorkerPhase(raw.phase)) {
    return { type: "phase", id: raw.id, phase: raw.phase };
  }
  if (
    raw.type === "probe_result" &&
    typeof raw.id === "string" &&
    isRecord(raw.executedBySection) &&
    isStringArray(raw.executedByGapSweep) &&
    isStringArray(raw.moduleInitHits)
  ) {
    const executedBySection: Record<string, string[]> = {};
    for (const [k, v] of Object.entries(raw.executedBySection)) {
      if (!isStringArray(v)) return null;
      executedBySection[k] = v;
    }
    return {
      type: "probe_result",
      id: raw.id,
      executedBySection,
      executedByGapSweep: raw.executedByGapSweep,
      moduleInitHits: raw.moduleInitHits,
    };
  }
  if (raw.type === "probe_error" && typeof raw.id === "string" && typeof raw.message === "string") {
    return { type: "probe_error", id: raw.id, message: raw.message };
  }
  if (
    raw.type === "result" &&
    typeof raw.id === "string" &&
    (raw.killer === null || typeof raw.killer === "string") &&
    typeof raw.detail === "string"
  ) {
    return { type: "result", id: raw.id, killer: raw.killer, detail: raw.detail };
  }
  if (raw.type === "infra_error" && typeof raw.id === "string" && typeof raw.message === "string") {
    return { type: "infra_error", id: raw.id, message: raw.message };
  }
  return null;
}

export interface PristineCoverage {
  instrumentedFnKeys: Set<string>;
  executedBySection: Map<string, Set<string>>;
  executedByGapSweep: Set<string>;
  moduleInitHits?: ReadonlySet<string>;
}

function assertIsolatedRegularFile(dir: string, file: string): void {
  const stat = lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile()) throw new Error(`refusing to mutate non-regular file ${file}`);
  const rootReal = realpathSync(dir);
  const fileReal = realpathSync(file);
  if (!fileReal.startsWith(`${rootReal}${path.sep}`)) throw new Error(`refusing to mutate path outside ${rootReal}: ${fileReal}`);
}

export function instrumentBlockFunctions(rel: string, source: string): { text: string; instrumentedNames: string[] } {
  const sf = parseSourceFile(rel, source);
  const fns = discoverTopLevelFunctions(rel, source, sf);
  const insertions: { offset: number; snippet: string; name: string }[] = [];
  for (const fn of fns) {
    const bodyStart = fn.body.getStart(sf);
    if (source[bodyStart] !== "{") continue;
    const key = `${rel}|${fn.name}`;
    insertions.push({ offset: bodyStart + 1, snippet: ` globalThis.__thHit?.(${JSON.stringify(key)});`, name: fn.name });
  }
  insertions.sort((a, b) => b.offset - a.offset);
  let out = source;
  for (const ins of insertions) {
    out = out.slice(0, ins.offset) + ins.snippet + out.slice(ins.offset);
  }
  return { text: out, instrumentedNames: insertions.map((ins) => ins.name) };
}

class PersistentWorker {
  private child: ChildProcess | null = null;
  private stderrBuf = "";
  private handledCount = 0;

  private readonly replayPath: string;
  private readonly gapPath: string;

  constructor(
    readonly dir: string,
    replayPath: string,
    gapPath: string,
  ) {
    this.replayPath = path.resolve(replayPath);
    this.gapPath = path.resolve(gapPath);
  }

  private async ensureStarted(): Promise<ChildProcess> {
    if (this.child !== null && this.child.exitCode === null && this.child.signalCode === null && this.child.connected) {
      return this.child;
    }
    this.kill();
    this.stderrBuf = "";
    this.handledCount = 0;
    const child = spawn(process.execPath, [WORKER_SCRIPT, this.dir, this.replayPath, this.gapPath], {
      cwd: this.dir,
      env: process.env,
      stdio: ["ignore", "pipe", "pipe", "ipc"],
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (this.stderrBuf.length < 8192) this.stderrBuf += chunk.toString("utf8");
    });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`mutant-worker startup timed out in ${this.dir}`));
      }, 30_000);
      const onMsg = (raw: unknown) => {
        const msg = parseWorkerMessage(raw);
        if (msg?.type === "ready") {
          clearTimeout(timer);
          child.off("message", onMsg);
          child.off("exit", onExit);
          child.off("error", onErr);
          resolve();
        }
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        clearTimeout(timer);
        reject(new Error(`mutant-worker exited during startup (code ${code}, signal ${signal}): ${this.stderrBuf}`));
      };
      const onErr = (err: Error) => {
        clearTimeout(timer);
        reject(err);
      };
      child.on("message", onMsg);
      child.once("exit", onExit);
      child.once("error", onErr);
    });
    this.child = child;
    return child;
  }

  async sendProbe(sections: string[], runGap: boolean, reloadPaths: string[]): Promise<{
    executedBySection: Record<string, string[]>;
    executedByGapSweep: string[];
    moduleInitHits: string[];
  }> {
    const child = await this.ensureStarted();
    const id = "probe";
    return await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.kill();
        reject(new Error("pristine oracle probe timed out"));
      }, REPLAY_TIMEOUT_MS);
      const cleanup = () => {
        clearTimeout(timer);
        child.off("message", onMsg);
        child.off("exit", onExit);
        child.off("error", onErr);
      };
      const onMsg = (raw: unknown) => {
        const msg = parseWorkerMessage(raw);
        if (msg === null) return;
        if (msg.type === "probe_result" && msg.id === id) {
          cleanup();
          resolve({
            executedBySection: msg.executedBySection,
            executedByGapSweep: msg.executedByGapSweep,
            moduleInitHits: msg.moduleInitHits,
          });
        } else if (msg.type === "probe_error" && msg.id === id) {
          cleanup();
          reject(new Error(`pristine oracle disagreement: ${msg.message}`));
        }
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        this.child = null;
        reject(new Error(`pristine probe worker exited (code ${code}, signal ${signal}): ${this.stderrBuf}`));
      };
      const onErr = (err: Error) => {
        cleanup();
        this.kill();
        reject(err);
      };
      child.on("message", onMsg);
      child.once("exit", onExit);
      child.once("error", onErr);
      const req: WorkerRequest = { type: "probe", id, sections, runGap, reloadPaths };
      child.send(req);
    });
  }

  async evalMutant(req: Extract<WorkerRequest, { type: "eval" }>): Promise<
    | { status: "ok"; result: JudgeResult }
    | { status: "timeout"; phase: WorkerPhase }
    | { status: "crashed"; detail: string }
    | { status: "infra_error"; message: string }
  > {
    if (this.handledCount >= WORKER_RECYCLE_INTERVAL) {
      this.kill();
    }
    const child = await this.ensureStarted();
    this.handledCount += 1;
    let currentPhase: WorkerPhase = req.slice.length > 0 ? "slice" : req.runGap ? "gap-sweep" : "z3-replay";
    return await new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const armTimer = (phase: WorkerPhase) => {
        if (timer !== undefined) clearTimeout(timer);
        const ms = phase === "ast-check" ? AST_TIMEOUT_MS : REPLAY_TIMEOUT_MS;
        timer = setTimeout(() => {
          cleanup();
          this.kill();
          resolve({ status: "timeout", phase: currentPhase });
        }, ms);
      };
      const cleanup = () => {
        if (timer !== undefined) clearTimeout(timer);
        child.off("message", onMsg);
        child.off("exit", onExit);
        child.off("error", onErr);
      };
      const onMsg = (raw: unknown) => {
        const msg = parseWorkerMessage(raw);
        if (msg === null) return;
        if (msg.type === "phase" && msg.id === req.id) {
          currentPhase = msg.phase;
          armTimer(msg.phase);
          return;
        }
        if (msg.type === "result" && msg.id === req.id) {
          cleanup();
          resolve({ status: "ok", result: { killer: msg.killer, detail: msg.detail } });
          return;
        }
        if (msg.type === "infra_error" && msg.id === req.id) {
          cleanup();
          resolve({ status: "infra_error", message: msg.message });
        }
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        this.child = null;
        resolve({ status: "crashed", detail: `exit ${code}, signal ${signal}` });
      };
      const onErr = (err: Error) => {
        cleanup();
        this.kill();
        resolve({ status: "crashed", detail: err.message });
      };
      child.on("message", onMsg);
      child.once("exit", onExit);
      child.once("error", onErr);
      armTimer(currentPhase);
      child.send(req);
    });
  }

  kill(): void {
    if (this.child !== null) {
      try {
        if (this.child.exitCode === null && this.child.signalCode === null) {
          this.child.kill("SIGKILL");
        }
      } catch {
        undefined;
      }
      this.child = null;
    }
  }
}

export interface MutantEvalPlan {
  slice: string[];
  runGap: boolean;
  fastRemaining: string[];
  slowRemaining: string[];
}

export function planMutantEvaluation(
  target: MutationTarget,
  fnName: string,
  allSections: readonly string[],
  reachability: StaticReachability,
  coverage: PristineCoverage,
): MutantEvalPlan {
  const fnKey = `${target.rel}|${fnName}`;
  const isTracked = coverage.instrumentedFnKeys.has(fnKey) && !(coverage.moduleInitHits?.has(fnKey) ?? false);
  const canExecuteSection = (section: string): boolean => !isTracked || (coverage.executedBySection.get(section)?.has(fnKey) ?? false);
  const canExecuteGap = !isTracked || coverage.executedByGapSweep.has(fnKey);

  const sliceSet = new Set(target.slice);
  const slice = target.slice.filter(canExecuteSection);
  const runGap = reachability.isGapReachable(target.rel) && canExecuteGap;

  const reachable = reachability.reachableSectionsFor(target.rel, allSections);
  const fastRemaining: string[] = [];
  const slowRemaining: string[] = [];
  for (const section of reachable) {
    if (sliceSet.has(section)) continue;
    if (!canExecuteSection(section)) continue;
    if (SLOW_SECTIONS.has(section)) slowRemaining.push(section);
    else fastRemaining.push(section);
  }
  return { slice, runGap, fastRemaining, slowRemaining };
}

export interface PersistentPoolContext {
  dirs: string[];
  controlDir: string;
  replayPath: string;
  gapPath: string;
  replay: CertifiedReplay;
  activeTargets: readonly MutationTarget[];
}

function buildLegacyChain(target: MutationTarget, replay: CertifiedReplay, shared: { full: Oracle; gaps: Oracle; probes: Oracle }): Oracle[] {
  return target.slice.length > 0 ? [replayOracle("z3-replay", replay, target.slice), shared.gaps, shared.full, shared.probes] : [shared.gaps, shared.full, shared.probes];
}

export async function runPersistentMutationEvaluation(
  ctx: PersistentPoolContext,
  mutants: readonly Mutant[],
): Promise<Map<string, JudgeResult>> {
  const realDirs = ctx.dirs.map((d) => realpathSync(d));
  const allSections = listPayloadSectionKeys(ctx.replay.payload);
  const firstDir = realDirs[0];
  if (firstDir === undefined) throw new Error("expected at least one worker directory");
  const reachability = buildStaticReachability(firstDir, allSections);

  const activeSectionsSet = new Set<string>();
  let anyGapReachable = false;
  for (const target of ctx.activeTargets) {
    for (const s of target.slice) activeSectionsSet.add(s);
    for (const s of reachability.reachableSectionsFor(target.rel, allSections)) activeSectionsSet.add(s);
    if (reachability.isGapReachable(target.rel)) anyGapReachable = true;
  }
  const activeSections = allSections.filter((s) => activeSectionsSet.has(s));

  const originals = new Map<string, string>();
  const instrumentedFnKeys = new Set<string>();
  const probeReloadRels = new Set<string>();
  for (const target of ctx.activeTargets) {
    const file = path.join(firstDir, target.rel);
    assertIsolatedRegularFile(firstDir, file);
    const original = readFileSync(file, "utf8");
    originals.set(target.rel, original);
    const { text, instrumentedNames } = instrumentBlockFunctions(target.rel, original);
    for (const name of instrumentedNames) instrumentedFnKeys.add(`${target.rel}|${name}`);
    writeFileSync(file, text);
    for (const dep of reachability.reloadFilesFor(target.rel)) probeReloadRels.add(dep);
  }

  const resolvedReplayPath = path.resolve(ctx.replayPath);
  const resolvedGapPath = path.resolve(ctx.gapPath);
  const workers = realDirs.map((dir) => new PersistentWorker(dir, resolvedReplayPath, resolvedGapPath));
  let coverage: PristineCoverage;
  try {
    const probeWorker = workers[0];
    if (probeWorker === undefined) throw new Error("expected at least one persistent worker");
    const probeReloadPaths = [...probeReloadRels].map((rel) => path.join(firstDir, rel));
    const probe = await probeWorker.sendProbe(activeSections, anyGapReachable, probeReloadPaths);
    coverage = {
      instrumentedFnKeys,
      executedBySection: new Map(Object.entries(probe.executedBySection).map(([k, list]) => [k, new Set(list)])),
      executedByGapSweep: new Set(probe.executedByGapSweep),
      moduleInitHits: new Set(probe.moduleInitHits),
    };
  } finally {
    for (const [rel, original] of originals) {
      writeFileSync(path.join(firstDir, rel), original);
    }
    workers[0]?.kill();
  }

  const targetByRel = new Map(ctx.activeTargets.map((t) => [t.rel, t]));
  const sharedOracles = {
    full: replayOracle("z3-replay", ctx.replay),
    gaps: gapSweepOracle(ctx.replay),
    probes: astCheckOracle(ctx.replay),
  };
  const legacyChains = new Map<string, Oracle[]>();
  const getLegacyChain = (target: MutationTarget): Oracle[] => {
    let chain = legacyChains.get(target.rel);
    if (chain === undefined) {
      chain = buildLegacyChain(target, ctx.replay, sharedOracles);
      legacyChains.set(target.rel, chain);
    }
    return chain;
  };

  const results = new Map<string, JudgeResult>();
  let next = 0;
  try {
    const runWorkerLoop = async (worker: PersistentWorker): Promise<void> => {
      while (next < mutants.length) {
        const mutant = mutants[next];
        next += 1;
        if (mutant === undefined) return;
        const target = targetByRel.get(mutant.rel);
        if (target === undefined) throw new Error(`missing target metadata for ${mutant.rel}`);
        const file = path.join(worker.dir, mutant.rel);
        assertIsolatedRegularFile(worker.dir, file);
        const original = readFileSync(file, "utf8");
        const plan = planMutantEvaluation(target, mutant.fn, allSections, reachability, coverage);
        const reloadPaths = reachability.reloadFilesFor(mutant.rel).map((rel) => path.join(worker.dir, rel));
        writeFileSync(file, mutant.text);
        try {
          const outcome = await worker.evalMutant({
            type: "eval",
            id: mutant.id,
            slice: plan.slice,
            runGap: plan.runGap,
            fastRemaining: plan.fastRemaining,
            slowRemaining: plan.slowRemaining,
            reloadPaths,
          });
          if (outcome.status === "ok") {
            results.set(mutant.id, outcome.result);
          } else if (outcome.status === "infra_error") {
            throw new Error(outcome.message);
          } else {
            results.set(mutant.id, await judge(worker.dir, getLegacyChain(target), ctx.controlDir));
          }
        } finally {
          writeFileSync(file, original);
        }
      }
    };
    await Promise.all(workers.map(runWorkerLoop));
  } finally {
    for (const worker of workers) worker.kill();
  }
  return results;
}

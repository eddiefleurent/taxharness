import { type ChildProcess, spawn } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { type ClaimBudget, type ClaimMessage, type ClaimOutcome, type ClaimRequest, type ClaimSeed, type ClaimWorkerConfig, type HarvestConfig, SEEDS_PER_SECTION } from "./claim-worker.ts";
import { type SwitchSite, switchSource } from "./claim-switch.ts";
import { discoverTopLevelFunctions } from "./ast-mutants.ts";
import { equivalenceKey, generateMutants, MUTATION_TARGETS, type Mutant, resolveTargetCategories } from "./mutants.ts";
import { EQUIVALENT_MUTANT_ENTRIES } from "./equivalent-mutants.ts";
import { CLAIM_BUDGET } from "./mutation-limits.ts";
import type { ClaimFind } from "./claim-finds.ts";

const WORKER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "claim-worker.ts");
const CLAIM_RUNTIME = typeof Reflect.get(globalThis, "Bun") === "object" ? process.execPath : "bun";
const WORK_MARKS = [
  { rel: "src/tax/core-engine.ts", fn: "calculateReturnWithState", mark: "12, rawInput" },
  { rel: "src/tax/federal-income-sources.ts", fn: "calculateFederalIncomeSources", mark: "8" },
] as const;
const STALL_MS = 60_000;

export const DEFAULT_CLAIM_SEED = 1;
export const ADDED_CLAIM_SCALE = 10;

export type ClaimStatus = "false" | "held" | "never-changed" | "unused-fallback" | "never-run" | "unreached" | "untestable";

export interface ClaimVerdict {
  readonly key: string;
  readonly status: ClaimStatus;
  readonly ran: number;
  readonly compared: number;
  readonly changed: number;
  readonly section?: string;
  readonly input?: string;
  readonly detail?: string;
}

export interface ClaimRunStats {
  readonly coordinatorHarvests: number;
  readonly workerHarvests: number;
  readonly harvestedReturns: number;
  readonly scannedSections: readonly string[];
  readonly earlyStoppedSections: readonly string[];
}

export interface ClaimOptions {
  readonly root: string;
  readonly replayPath: string;
  readonly workers: number;
  readonly budget?: ClaimBudget;
  readonly seed?: number;
  readonly saved?: readonly ClaimFind[];
  readonly added?: ReadonlySet<string>;
  readonly reachableSections?: readonly string[];
  readonly onStats?: (stats: ClaimRunStats) => void;
}

export function scaleBudget(budget: ClaimBudget, scale: number): ClaimBudget {
  if (!Number.isFinite(scale) || scale < 1) throw new Error("the claim scale must be 1 or more");
  return {
    rowVariants: Math.round(budget.rowVariants * scale),
    returnVariants: Math.round(budget.returnVariants * scale),
    freshReturns: Math.round(budget.freshReturns * Math.min(scale, 4)),
  };
}

export interface ClaimReport {
  readonly errors: string[];
  readonly summary: string;
  readonly finds: ClaimFind[];
}

const UNTESTED: Partial<Record<ClaimStatus, string>> = {
  "never-run": "no input entered the branch",
  unreached: "no input reached the line",
  untestable: "the value is fixed when the module loads",
};

function isYearChecked(key: string): boolean {
  return EQUIVALENT_MUTANT_ENTRIES[key]?.category === "year-table-coincidence";
}

export function reportClaims(verdicts: readonly ClaimVerdict[], seed: number): ClaimReport {
  const errors: string[] = [];
  let untested = 0;
  const finds: ClaimFind[] = [];
  const counts: Record<ClaimStatus, number> = { false: 0, held: 0, "never-changed": 0, "unused-fallback": 0, "never-run": 0, unreached: 0, untestable: 0 };
  for (const verdict of verdicts) {
    counts[verdict.status] += 1;
    if (verdict.status === "false") {
      const { section = "", input = "", detail = "" } = verdict;
      finds.push({ key: verdict.key, section, input, detail });
      errors.push(
        `FALSE HARMLESS CLAIM: ${verdict.key}\n  Where: ${section}, seed ${seed}\n  Input: ${input.slice(0, 4_000)}\n  Result: ${detail}\n` +
          "  Fix: remove the claim and certify the mutant with a replay row that uses this input.",
      );
    } else if (verdict.status in UNTESTED && !(verdict.status === "never-run" && isYearChecked(verdict.key))) {
      untested += 1;
      errors.push(
        `UNTESTED HARMLESS CLAIM: ${verdict.key}\n  ${UNTESTED[verdict.status]}, so nothing tested it. ` +
          "Add a replay row that reaches the code, certify the mutant, or delete code that nothing can reach.",
      );
    }
  }
  const summary =
    `claims: ${verdicts.length} harmless claims tested with seed ${seed}: ${counts.false} false, ${counts.held} gave the same results with the changed code running, ` +
    `${counts["never-changed"]} never took a different value, ${counts["unused-fallback"]} change a fallback that no input needed, ` +
    `${counts["never-run"]} change a branch that no input entered, ${untested} could not be tested`;
  return { errors, summary, finds };
}

interface SwitchFacts {
  readonly untestable: ReadonlySet<number>;
  readonly fallbacks: ReadonlySet<number>;
}

function buildSwitchedTree(root: string, dir: string, sites: readonly SwitchSite[]): SwitchFacts {
  mkdirSync(path.join(dir, "formal"), { recursive: true });
  cpSync(path.join(root, "src"), path.join(dir, "src"), { recursive: true });
  cpSync(path.join(root, "formal/z3"), path.join(dir, "formal/z3"), { recursive: true, filter: (from) => !from.includes("__pycache__") });
  for (const file of ["package.json", "tsconfig.json"]) cpSync(path.join(root, file), path.join(dir, file));
  symlinkSync(path.join(root, "node_modules"), path.join(dir, "node_modules"), "dir");
  symlinkSync(path.join(root, "config"), path.join(dir, "config"), "dir");
  const untestable = new Set<number>();
  const fallbacks = new Set<number>();
  const byFile = new Map<string, SwitchSite[]>();
  for (const site of sites) byFile.set(site.mutant.rel, [...(byFile.get(site.mutant.rel) ?? []), site]);
  for (const [rel, mine] of byFile) {
    const file = path.join(dir, rel);
    const switched = switchSource(rel, readFileSync(file, "utf8"), mine);
    for (const site of switched.untestable) untestable.add(site.id);
    for (const id of switched.fallbacks) fallbacks.add(id);
    writeFileSync(file, switched.text);
  }
  for (const { rel, fn: name, mark } of WORK_MARKS) {
    const file = path.join(dir, rel);
    const text = readFileSync(file, "utf8");
    const fn = discoverTopLevelFunctions(rel, text).find((candidate) => candidate.name === name);
    if (fn === undefined) throw new Error(`${rel} no longer defines ${name}, which the claim check calls`);
    const body = fn.body.getStart() + 1;
    writeFileSync(file, `${text.slice(0, body)} globalThis.__eqWork?.(${mark});${text.slice(body)}`);
  }
  return { untestable, fallbacks };
}

function collectThresholds(root: string): number[] {
  const found = new Set<number>();
  for (const file of readdirSync(path.join(root, "src/tax"), { recursive: true, encoding: "utf8" })) {
    if (!file.endsWith(".ts")) continue;
    for (const match of readFileSync(path.join(root, "src/tax", file), "utf8").matchAll(/\b\d[\d_]{3,}\b/g)) {
      const value = Number(match[0].replaceAll("_", ""));
      if (value < 100_000_000_000) found.add(value);
    }
  }
  return [...found].sort((a, b) => a - b);
}

class ClaimProcess {
  private child: ChildProcess | null = null;
  private stderr = "";

  constructor(private readonly config: ClaimWorkerConfig) {}

  private exchange(request: ClaimRequest | null, limitMs: number): Promise<ClaimMessage | null> {
    const child = this.child;
    if (child === null) throw new Error("claim worker is not running");
    return new Promise((resolve, reject) => {
      const done = (): void => {
        clearTimeout(timer);
        child.off("message", onMessage);
        child.off("exit", onExit);
      };
      const timer = setTimeout(() => {
        done();
        this.kill();
        resolve(null);
      }, limitMs);
      const onMessage = (message: ClaimMessage): void => {
        done();
        resolve(message);
      };
      const onExit = (code: number | null): void => {
        done();
        this.child = null;
        reject(new Error(`claim worker exited (code ${String(code)}): ${this.stderr}`));
      };
      child.on("message", onMessage);
      child.once("exit", onExit);
      if (request !== null) child.send(request);
    });
  }

  private async start(): Promise<void> {
    if (this.child !== null) return;
    this.stderr = "";
    this.child = spawn(CLAIM_RUNTIME, [WORKER, JSON.stringify(this.config)], {
      cwd: this.config.dir,
      stdio: ["ignore", "ignore", "pipe", "ipc"],
    });
    this.child.stderr?.on("data", (chunk: Buffer) => {
      if (this.stderr.length < 8_192) this.stderr += chunk.toString("utf8");
    });
    if ((await this.exchange(null, STALL_MS * 2)) === null) throw new Error("claim worker did not start");
  }

  async send(request: ClaimRequest, limitMs: number): Promise<ClaimMessage | null> {
    await this.start();
    return await this.exchange(request, limitMs);
  }

  kill(): void {
    this.child?.kill("SIGKILL");
    this.child = null;
  }
}

function verdictOf(site: SwitchSite, outcome: ClaimOutcome | null, facts: SwitchFacts): ClaimVerdict {
  const { key } = site;
  if (outcome === null) return { key, status: "false", ran: 0, compared: 0, changed: 0, detail: "the broken code never finishes" };
  const { ran, compared, changed, difference } = outcome;
  if (difference !== undefined) {
    return {
      key,
      status: "false",
      ran,
      compared,
      changed,
      section: difference.section,
      input: JSON.stringify(difference.input),
      detail: describeDifference(difference.normal, difference.broken),
    };
  }
  if (facts.untestable.has(site.id)) return { key, status: "untestable", ran, compared, changed };
  if (changed > 0) return { key, status: "held", ran, compared, changed };
  if (compared > 0) return { key, status: "never-changed", ran, compared, changed };
  if (ran > 0 && facts.fallbacks.has(site.id)) return { key, status: "unused-fallback", ran, compared, changed };
  return { key, status: ran > 0 ? "never-run" : "unreached", ran, compared, changed };
}

export function describeDifference(normal: string, broken: string): string {
  const found: string[] = [];
  const walk = (a: unknown, b: unknown, at: string): void => {
    if (found.length >= 4 || JSON.stringify(a) === JSON.stringify(b)) return;
    if (typeof a === "object" && typeof b === "object" && a !== null && b !== null) {
      for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) walk(Reflect.get(a, key), Reflect.get(b, key), at === "" ? key : `${at}.${key}`);
      return;
    }
    found.push(`${at || "result"} is ${JSON.stringify(a) ?? "missing"} and becomes ${JSON.stringify(b) ?? "missing"}`);
  };
  try {
    walk(JSON.parse(normal), JSON.parse(broken), "");
  } catch {
    return `the broken code ${broken.slice(0, 300)}`;
  }
  return found.join("; ").slice(0, 600) || "the same values come back in another order";
}

function orderSeeds(seeds: readonly ClaimSeed[]): ClaimSeed[] {
  const turns = new Map<string, number>();
  const turned: { seed: ClaimSeed; turn: number }[] = [];
  for (const seed of [...seeds].sort((a, b) => b.rank - a.rank || (a.section < b.section ? -1 : a.section > b.section ? 1 : a.index - b.index))) {
    const group = `${seed.section}|${seed.rank}`;
    const turn = turns.get(group) ?? 0;
    turns.set(group, turn + 1);
    if (turn < SEEDS_PER_SECTION) turned.push({ seed, turn });
  }
  return turned.sort((a, b) => b.seed.rank - a.seed.rank || a.turn - b.turn).map(({ seed }) => seed);
}

function harvestInCoordinator(config: HarvestConfig): Promise<number> {
  return new Promise((resolve, reject) => {
    let stderr = "";
    const child = spawn(CLAIM_RUNTIME, [WORKER, "--harvest", JSON.stringify(config)], {
      cwd: config.dir,
      stdio: ["ignore", "ignore", "pipe"],
    });
    child.stderr?.on("data", (chunk: Buffer) => {
      if (stderr.length < 8_192) stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("claim return harvest timed out"));
    }, STALL_MS * 2);
    child.once("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("exit", (code: number | null) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`claim return harvest exited (code ${String(code)}): ${stderr}`));
        return;
      }
      const parsed: unknown = JSON.parse(readFileSync(config.outPath, "utf8"));
      if (!Array.isArray(parsed)) {
        reject(new Error(`invalid harvested returns in ${config.outPath}`));
        return;
      }
      resolve(parsed.length);
    });
  });
}

export async function checkClaims(mutants: readonly Mutant[], options: ClaimOptions): Promise<ClaimVerdict[]> {
  if (mutants.length === 0) return [];
  const sites = mutants.map((mutant, id): SwitchSite => ({ id, key: equivalenceKey(mutant), mutant }));
  const dir = mkdtempSync(path.join(tmpdir(), "taxharness-claims-"));
  const harvestedReturnsPath = path.join(dir, "harvested-returns.json");
  const config: ClaimWorkerConfig = {
    dir,
    replayPath: path.resolve(options.replayPath),
    seed: options.seed ?? DEFAULT_CLAIM_SEED,
    thresholds: collectThresholds(options.root),
    budget: options.budget ?? CLAIM_BUDGET,
    harvestedReturnsPath,
    claimCount: sites.length,
    ...(options.reachableSections !== undefined ? { reachableSections: [...options.reachableSections] } : {}),
  };
  const workers = Array.from({ length: Math.max(1, options.workers) }, () => new ClaimProcess(config));
  try {
    const facts = buildSwitchedTree(options.root, dir, sites);
    const harvestedReturns = await harvestInCoordinator({ dir, replayPath: config.replayPath, outPath: harvestedReturnsPath });
    const found = new Map<number, ClaimSeed[]>();
    let workerHarvests = 0;
    const scannedSections = new Set<string>();
    const earlyStoppedSections = new Set<string>();
    const scans = await Promise.all(workers.map((worker, part) => worker.send({ type: "scan", part, parts: workers.length }, STALL_MS * 5)));
    for (const message of scans) {
      if (message?.type !== "scanned") throw new Error("claim scan did not finish");
      if (message.result.workerHarvested === true) workerHarvests += 1;
      for (const section of message.result.scannedSections ?? []) scannedSections.add(section);
      for (const section of message.result.earlyStoppedSections ?? []) earlyStoppedSections.add(section);
      for (const [id, list] of message.result.seeds) found.set(id, [...(found.get(id) ?? []), ...list]);
    }
    options.onStats?.({
      coordinatorHarvests: 1,
      workerHarvests,
      harvestedReturns,
      scannedSections: [...scannedSections],
      earlyStoppedSections: [...earlyStoppedSections],
    });
    const seeds = new Map([...found].map(([id, list]) => [id, orderSeeds(list)]));
    const verdicts = new Map<number, ClaimVerdict>();
    const queue = [...sites];
    const saved = new Map((options.saved ?? []).map((find) => [find.key, find]));
    const drain = async (worker: ClaimProcess): Promise<void> => {
      for (let site = queue.shift(); site !== undefined; site = queue.shift()) {
        const find = saved.get(site.key);
        const scale = options.added?.has(site.key) === true ? ADDED_CLAIM_SCALE : 1;
        const message = await worker.send(
          {
            type: "test",
            id: site.id,
            key: site.key,
            seeds: seeds.get(site.id) ?? [],
            scale,
            ...(find !== undefined && find.input.length > 0 && { saved: { section: find.section, input: JSON.parse(find.input) } }),
          },
          Math.max(STALL_MS, (config.budget.rowVariants / CLAIM_BUDGET.rowVariants) * scale * STALL_MS),
        );
        const outcome = message?.type === "tested" ? message.outcome : null;
        verdicts.set(site.id, verdictOf(site, outcome, facts));
      }
    };
    await Promise.all(workers.map(drain));
    return sites.map((site) => {
      const verdict = verdicts.get(site.id);
      if (verdict === undefined) throw new Error(`no verdict for ${site.key}`);
      return verdict;
    });
  } finally {
    for (const worker of workers) worker.kill();
    rmSync(dir, { recursive: true, force: true });
  }
}

export function reportWithFallbacks(verdicts: readonly ClaimVerdict[], seed: number): ClaimReport {
  const report = reportClaims(verdicts, seed);
  const unused = verdicts.filter(({ key, status }) => status === "unused-fallback" && !isYearChecked(key));
  const errors = unused.map(
    ({ key }) =>
      `UNTESTED HARMLESS CLAIM: ${key}\n  no input needed the fallback, so nothing tested it. ` +
      "Fix: make the type say that the value exists, or read it with expectDefined and remove the claim.",
  );
  const summary = errors.length > 0 ? `${report.summary}, ${errors.length} fail on a fallback that no input needed` : report.summary;
  return { ...report, summary, errors: [...report.errors, ...errors] };
}

function argValue(name: string): string | undefined {
  const at = process.argv.indexOf(name);
  return at < 0 ? undefined : process.argv[at + 1];
}

export function mutantsForKeys(root: string, keys: ReadonlySet<string>): Mutant[] {
  const rels = new Set([...keys].map((key) => key.split("|")[0]));
  const found = MUTATION_TARGETS.filter((target) => rels.has(target.rel)).flatMap((target) =>
    generateMutants(target.rel, readFileSync(path.join(root, target.rel), "utf8"), target.excludeFunctions, {
      excludeConstants: target.excludeConstants,
      categories: resolveTargetCategories(target),
    }).filter((mutant) => keys.has(equivalenceKey(mutant))),
  );
  if (found.length !== keys.size) throw new Error(`${keys.size - found.length} of the ${keys.size} keys match no mutant`);
  return found;
}

function parseBudgetArg(flag: string): number | undefined {
  const raw = argValue(flag);
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 0) throw new Error(`${flag} requires a non-negative whole number`);
  return parsed;
}

export function applyBudgetOverrides(budget: ClaimBudget, overrides: Partial<ClaimBudget>): ClaimBudget {
  return {
    rowVariants: overrides.rowVariants ?? budget.rowVariants,
    returnVariants: overrides.returnVariants ?? budget.returnVariants,
    freshReturns: overrides.freshReturns ?? budget.freshReturns,
  };
}

async function main(): Promise<number> {
  const keysFile = argValue("--keys");
  const replayPath = argValue("--replay");
  if (keysFile === undefined || replayPath === undefined) {
    throw new Error(
      "usage: bun formal/mutation/claim-check.ts --keys <json list of mutant keys> --replay <replay-oracle.json> [--seed n] [--scale n] [--fresh-returns n] [--row-variants n] [--return-variants n] [--json]",
    );
  }
  const keys: string[] = JSON.parse(readFileSync(keysFile, "utf8"));
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
  const seed = Number(argValue("--seed") ?? DEFAULT_CLAIM_SEED);
  const mutants = mutantsForKeys(root, new Set(keys));
  const scaled = scaleBudget(CLAIM_BUDGET, Number(argValue("--scale") ?? 1));
  const budget = applyBudgetOverrides(scaled, {
    freshReturns: parseBudgetArg("--fresh-returns"),
    rowVariants: parseBudgetArg("--row-variants"),
    returnVariants: parseBudgetArg("--return-variants"),
  });
  const verdicts = await checkClaims(mutants, {
    root,
    replayPath,
    workers: Math.min(4, availableParallelism(), mutants.length),
    seed,
    budget,
  });
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify(verdicts));
    return 0;
  }
  const report = reportWithFallbacks(verdicts, seed);
  for (const error of report.errors) console.log(error);
  console.log(report.summary);
  return report.errors.length > 0 ? 2 : 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error: unknown) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}

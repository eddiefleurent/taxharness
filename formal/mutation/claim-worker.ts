import { realpathSync } from "node:fs";
import path from "node:path";
import { createRng, fixedNumberFields, hashText, isRecord, ReturnInputs, RowDomain } from "./claim-inputs.ts";
import { resolveCandidate } from "./mutant-worker.ts";
import { loadReplayCapture } from "./oracles.ts";

export const RETURN_SECTION = "whole return";

export interface ClaimSeed {
  readonly section: string;
  readonly index: number;
  readonly rank: number;
  readonly engine: boolean;
}

export interface ClaimBudget {
  readonly rowVariants: number;
  readonly returnVariants: number;
  readonly freshReturns: number;
}

export interface ClaimDifference {
  readonly section: string;
  readonly input: unknown;
  readonly normal: string;
  readonly broken: string;
}

export interface ClaimOutcome {
  readonly id: number;
  readonly ran: number;
  readonly compared: number;
  readonly changed: number;
  readonly difference?: ClaimDifference;
}

export interface ScanResult {
  readonly seeds: [number, ClaimSeed[]][];
}

export interface SavedInput {
  readonly section: string;
  readonly input: unknown;
}

export type ClaimRequest =
  | { type: "scan"; part: number; parts: number }
  | { type: "test"; id: number; key: string; seeds: readonly ClaimSeed[]; scale: number; saved?: SavedInput };
export type ClaimMessage = { type: "ready" } | { type: "scanned"; result: ScanResult } | { type: "tested"; outcome: ClaimOutcome };

export interface ClaimWorkerConfig {
  readonly dir: string;
  readonly replayPath: string;
  readonly seed: number;
  readonly thresholds: readonly number[];
  readonly budget: ClaimBudget;
}

declare global {
  var __eqAt: ((...ids: number[]) => void) | undefined;
  var __eqIs: ((id: number, broken?: () => unknown, normal?: () => unknown, sides?: () => readonly unknown[]) => boolean) | undefined;
  var __eqWork: ((units: number, wholeReturn?: unknown) => void) | undefined;
}

export const SEEDS_PER_SECTION = 6;
const ROW_SEEDS_PER_CLAIM = 60;
const RETURN_SEEDS_PER_CLAIM = 20;
const CHANGED_POOL = 40;
const CLOSE_INPUTS = 6;
const RETURN_SEED_LIMIT = 1_200;
const LOOP_LIMIT = 3_000_000;
const RETURN_COST = 20;
const STEPS_PER_UNIT = 100;

class Probe {
  active = -1;
  watching = false;
  only = -1;
  readonly reached = new Set<number>();
  readonly evaluated = new Set<number>();
  readonly changed = new Set<number>();
  steps = 0;
  gap: number | undefined;
  private calls = 0;
  private nested = false;

  install(): void {
    globalThis.__eqAt = (...ids) => {
      this.steps += 1;
      if (this.watching) for (const id of ids) this.reached.add(id);
    };
    globalThis.__eqIs = (id, broken, normal, sides) => {
      this.steps += 1;
      if (!this.watching) {
        if (++this.calls > LOOP_LIMIT) throw new Error("the broken code never finishes");
        return id === this.active;
      }
      if (this.nested || (this.only >= 0 && id !== this.only)) return false;
      this.evaluated.add(id);
      if (this.changed.has(id)) return false;
      if (broken === undefined || normal === undefined || !this.same(broken, normal)) this.changed.add(id);
      else if (sides !== undefined && id === this.only) this.measure(sides);
      return false;
    };
  }

  private same(broken: () => unknown, normal: () => unknown): boolean {
    this.nested = true;
    try {
      return Object.is(broken(), normal());
    } catch {
      return false;
    } finally {
      this.nested = false;
    }
  }

  private measure(sides: () => readonly unknown[]): void {
    this.nested = true;
    try {
      const [left, right] = sides();
      const gap = Number(left) - Number(right);
      this.gap = Number.isSafeInteger(gap) ? gap : undefined;
    } catch {
      this.gap = undefined;
    } finally {
      this.nested = false;
    }
  }

  watch<T>(only: number, task: () => T): T {
    this.reached.clear();
    this.evaluated.clear();
    this.changed.clear();
    this.gap = undefined;
    this.only = only;
    this.watching = true;
    try {
      return task();
    } finally {
      this.watching = false;
    }
  }

  withBroken<T>(id: number, task: () => T): T {
    this.active = id;
    this.calls = 0;
    try {
      return task();
    } finally {
      this.active = -1;
    }
  }
}

function emptied(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, emptied(child)]));
}

class BadNumber extends Error {}

function serialize(value: unknown, strict: boolean): string {
  return (
    JSON.stringify(value, (_key, child: unknown) => {
      if (typeof child === "bigint") return `${child}n`;
      if (typeof child === "number" && !Number.isFinite(child)) {
        if (strict) throw new BadNumber("not a finite number");
        return String(child);
      }
      return child;
    }) ?? "undefined"
  );
}

type Engine = (input: unknown) => unknown;
type RowRunner = (row: unknown, index: number) => unknown;

function captureRunners(run: (input: unknown) => unknown, payload: Record<string, unknown>, section: string, rows: readonly unknown[]): RowRunner[] {
  const [head = "", leaf] = section.split(".");
  const input = Object.fromEntries(Object.entries(payload).map(([key, value]) => [key, emptied(value)]));
  const runners: RowRunner[] = [];
  const trapped = rows.slice();
  Object.defineProperty(trapped, "map", {
    value: (callback: (row: unknown, index: number, all: readonly unknown[]) => unknown) => {
      runners.push((row, index) => callback(row, index, [row]));
      return [];
    },
  });
  const group = input[head];
  if (leaf === undefined) input[head] = trapped;
  else if (isRecord(group)) group[leaf] = trapped;
  try {
    run(input);
  } catch (error) {
    if (runners.length === 0) throw error;
  }
  if (runners.length === 0) throw new Error(`replay section ${section} does not map over its rows, so its rows cannot be varied`);
  return runners;
}

function sectionsOf(payload: Record<string, unknown>): Map<string, unknown[]> {
  const out = new Map<string, unknown[]>();
  for (const [key, value] of Object.entries(payload)) {
    if (Array.isArray(value)) out.set(key, value);
    else if (isRecord(value)) for (const [leaf, rows] of Object.entries(value)) if (Array.isArray(rows)) out.set(`${key}.${leaf}`, rows);
  }
  return out;
}

interface Source {
  readonly size: number;
  item(index: number): unknown;
  run(input: unknown, index: number): unknown;
  vary(input: unknown, rng: ReturnType<typeof createRng>): unknown;
  aim(input: unknown, gap: number, rng: ReturnType<typeof createRng>): unknown;
}

async function load<T>(specifier: string, name: string): Promise<T> {
  const mod: object = await import(specifier);
  const value: T | undefined = Reflect.get(mod, name);
  if (value === undefined) throw new Error(`${specifier} has no export ${name}`);
  return value;
}

function installResolver(dir: string): void {
  const bun: unknown = Reflect.get(globalThis, "Bun");
  if (!isRecord(bun) || typeof bun.plugin !== "function") throw new Error("the claim worker must run under Bun");
  const plugin = {
    name: "taxharness-claims",
    setup(build: { onResolve(match: { filter: RegExp }, resolve: (args: { path: string; importer?: string }) => { path: string } | undefined): void }) {
      build.onResolve({ filter: /^\./ }, (args) => {
        if (!args.importer?.startsWith(dir)) return undefined;
        const resolved = resolveCandidate(dir, args.importer, args.path);
        return resolved === null ? undefined : { path: resolved };
      });
    },
  };
  Reflect.apply(bun.plugin, bun, [plugin]);
}

function distanceOf(gap: number): number {
  return gap === 0 ? Number.POSITIVE_INFINITY : Math.abs(gap);
}

class ClaimRunner {
  readonly probe = new Probe();
  readonly sources = new Map<string, Source>();
  private returnRuns = 0;
  private units = 0;

  constructor(private readonly config: ClaimWorkerConfig) {}

  async prepare(): Promise<void> {
    this.probe.install();
    const { dir, replayPath, budget, seed, thresholds } = this.config;
    installResolver(dir);
    const capture = loadReplayCapture(replayPath);
    if (capture === null) throw new Error(`cannot read the certified rows in ${replayPath}`);
    const run = await load<Engine>(path.join(dir, "formal/z3/bun_sync_runner.js"), "runReplayInput");
    const calculate = await load<Engine>(path.join(dir, "src/tax/engine.ts"), "calculateReturn");
    const schema = await load<ReturnInputs["schema"]>(path.join(dir, "src/tax/core/schemas.ts"), "TaxReturnInputSchema");
    const fixedNumbers = fixedNumberFields(schema);
    for (const [section, rows] of sectionsOf(capture.payload)) {
      if (rows.length === 0) continue;
      let runners: RowRunner[] | undefined;
      let domain: RowDomain | undefined;
      this.sources.set(section, {
        size: rows.length,
        item: (index) => rows[index],
        run: (row, index) => {
          runners ??= captureRunners(run, capture.payload, section, rows);
          return runners.map((runner) => runner(row, index));
        },
        vary: (row, rng) => (domain ??= new RowDomain(rows, fixedNumbers)).vary(rng, row),
        aim: (row, gap, rng) => (domain ??= new RowDomain(rows, fixedNumbers)).aim(rng, row, gap),
      });
    }
    const inputs = new ReturnInputs(schema, thresholds);
    const returns: unknown[] = [];
    globalThis.__eqWork = (_units, input) => {
      if (input !== undefined && returns.length < RETURN_SEED_LIMIT) returns.push(structuredClone(input));
    };
    for (const source of this.sources.values()) {
      if (returns.length >= RETURN_SEED_LIMIT) break;
      const before = returns.length;
      for (let i = 0; i < source.size && returns.length - before < RETURN_SEED_LIMIT / 8; i++) {
        this.attempt(source, source.item(i), i, false);
        if (i === 3 && returns.length === before) break;
      }
    }
    globalThis.__eqWork = (units, input) => {
      this.units += units;
      if (input !== undefined) this.returnRuns += 1;
    };
    const captured = returns.length;
    this.sources.set(RETURN_SECTION, {
      size: captured + budget.freshReturns,
      item: (index) => (returns[index] ??= inputs.fresh(createRng(hashText(`${seed}|${index - captured}`)))),
      run: (input) => calculate(input),
      vary: (input, rng) => inputs.vary(rng, input),
      aim: (input, gap, rng) => inputs.aim(rng, input, gap),
    });
  }

  private cost(): number {
    return Math.max(this.units, this.probe.steps / STEPS_PER_UNIT);
  }

  private attempt(source: Source, input: unknown, index: number, broken: boolean): string | null {
    try {
      return serialize(source.run(structuredClone(input), index), !broken);
    } catch (error) {
      if (!broken) return null;
      return `stops with ${error instanceof Error ? error.message.slice(0, 300) : String(error)}`;
    }
  }

  scan(part: number, parts: number): ScanResult {
    const seeds = new Map<number, ClaimSeed[]>();
    const counts = new Map<string, number>();
    for (const [section, source] of this.sources) {
      for (let index = part; index < source.size; index += parts) {
        const { probe } = this;
        const before = this.returnRuns;
        const normal = probe.watch(-1, () => this.attempt(source, source.item(index), index, false));
        if (normal === null) continue;
        const engine = this.returnRuns > before;
        for (const id of probe.reached) {
          const rank = probe.changed.has(id) ? 2 : probe.evaluated.has(id) ? 1 : 0;
          const count = counts.get(`${id}|${section}|${rank}`) ?? 0;
          if (count >= SEEDS_PER_SECTION) continue;
          counts.set(`${id}|${section}|${rank}`, count + 1);
          const seed: ClaimSeed = { section, index, rank, engine };
          const list = seeds.get(id);
          if (list === undefined) seeds.set(id, [seed]);
          else list.push(seed);
        }
      }
    }
    return { seeds: [...seeds] };
  }

  test(id: number, key: string, seeds: readonly ClaimSeed[], scale: number, saved?: SavedInput): ClaimOutcome {
    const rng = createRng(this.config.seed ^ hashText(key));
    let ran = 0;
    let compared = 0;
    let changed = 0;
    let difference: ClaimDifference | undefined;
    const close: { section: string; index: number; input: unknown; gap: number }[] = [];
    const compare = (section: string, source: Source, input: unknown, index: number): boolean => {
      const normal = this.probe.watch(id, () => this.attempt(source, input, index, false));
      if (normal === null || !this.probe.reached.has(id)) return false;
      ran += 1;
      if (!this.probe.evaluated.has(id)) return false;
      compared += 1;
      if (!this.probe.changed.has(id)) {
        const { gap } = this.probe;
        if (gap !== undefined && !close.some((item) => item.gap === gap && item.section === section)) close.push({ section, index, input, gap });
        close.sort((a, b) => distanceOf(a.gap) - distanceOf(b.gap)).splice(CLOSE_INPUTS);
        return false;
      }
      changed += 1;
      const broken = this.probe.withBroken(id, () => this.attempt(source, input, index, true));
      if (broken !== normal) difference = { section, input, normal, broken: broken ?? "nothing" };
      return true;
    };
    const savedSource = saved === undefined ? undefined : this.sources.get(saved.section);
    if (saved !== undefined && savedSource !== undefined) {
      compare(saved.section, savedSource, saved.input, 0);
      if (difference !== undefined) return { id, ran, compared, changed, difference };
    }
    const returnVariants = this.config.budget.returnVariants * scale;
    const rowVariants = this.config.budget.rowVariants * scale;
    const groups = [
      { limit: rowVariants, most: ROW_SEEDS_PER_CLAIM, mine: seeds.filter((seed) => !seed.engine) },
      { limit: returnVariants * RETURN_COST, most: RETURN_SEEDS_PER_CLAIM, mine: seeds.filter((seed) => seed.engine && seed.section !== RETURN_SECTION) },
      { limit: returnVariants * RETURN_COST, most: RETURN_SEEDS_PER_CLAIM, mine: seeds.filter((seed) => seed.section === RETURN_SECTION) },
    ];
    for (const { limit, most, mine } of groups) {
      const starts = mine.slice(0, most);
      if (starts.length === 0) continue;
      const pool: { section: string; index: number; input: unknown }[] = [];
      for (const { section, index } of starts) {
        const source = this.sources.get(section);
        if (source === undefined) throw new Error(`unknown section ${section}`);
        const input = source.item(index);
        if (compare(section, source, input, index)) pool.push({ section, index, input });
        if (difference !== undefined) return { id, ran, compared, changed, difference };
      }
      close.splice(0, close.length, ...close.filter((item) => starts.some((start) => start.section === item.section)));
      this.units = 0;
      this.probe.steps = 0;
      for (let runs = 0; runs + this.cost() < limit; runs++) {
        const target = close.length > 0 && rng.int(2) === 0 ? rng.pick(close) : undefined;
        const seed = target ?? (pool.length > 0 && rng.int(3) > 0 ? rng.pick(pool) : rng.pick(starts));
        const source = this.sources.get(seed.section);
        if (source === undefined) throw new Error(`unknown section ${seed.section}`);
        const base = "input" in seed ? seed.input : source.item(seed.index);
        const input = target === undefined ? source.vary(base, rng) : source.aim(base, target.gap, rng);
        if (compare(seed.section, source, input, seed.index) && pool.length < CHANGED_POOL) pool.push({ section: seed.section, index: seed.index, input });
        if (difference !== undefined) return { id, ran, compared, changed, difference };
      }
    }
    return { id, ran, compared, changed };
  }
}

async function main(): Promise<void> {
  const config: ClaimWorkerConfig = JSON.parse(process.argv[2] ?? "");
  const runner = new ClaimRunner({ ...config, dir: realpathSync(config.dir) });
  await runner.prepare();
  const send = (message: ClaimMessage): void => {
    process.send?.(message);
  };
  process.on("message", (request: ClaimRequest) => {
    if (request.type === "scan") send({ type: "scanned", result: runner.scan(request.part, request.parts) });
    else send({ type: "tested", outcome: runner.test(request.id, request.key, request.seeds, request.scale, request.saved) });
  });
  send({ type: "ready" });
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exit(1);
  });
}

import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import {
  CERTIFIED_SIDECAR_RUNNERS,
  INFRA_ERROR_RE,
  loadReplayCapture,
} from "./oracles.ts";

export type WorkerPhase = "slice" | "gap-sweep" | "federal-worksheets" | "deduction-elections" | "z3-replay" | "ast-check";

export type WorkerRequest =
  | {
      type: "probe";
      id: string;
      sections: string[];
      runGap: boolean;
      sidecars?: string[];
      reloadPaths: string[];
    }
  | {
      type: "eval";
      id: string;
      slice: string[];
      runGap: boolean;
      sidecars?: string[];
      fastRemaining: string[];
      slowRemaining: string[];
      reloadPaths: string[];
    }
  | { type: "shutdown" };

export type WorkerMessage =
  | { type: "ready" }
  | { type: "phase"; id: string; phase: WorkerPhase }
  | {
      type: "probe_result";
      id: string;
      executedBySection: Record<string, string[]>;
      executedByGapSweep: string[];
      executedBySidecar?: Record<string, string[]>;
      moduleInitHits: string[];
    }
  | { type: "probe_error"; id: string; message: string }
  | { type: "result"; id: string; killer: string | null; detail: string; importCrashed?: boolean }
  | { type: "infra_error"; id: string; message: string };

interface BunResolveArgs {
  path: string;
  importer?: string;
}

interface BunPluginBuilder {
  onResolve(options: { filter: RegExp }, callback: (args: BunResolveArgs) => { path: string } | undefined): void;
}

interface BunRuntime {
  plugin(spec: { name: string; setup(build: BunPluginBuilder): void }): void;
}

declare global {
  var __thHit: ((key: string) => void) | undefined;
}

class MismatchSignal extends Error {
  readonly location: string;
  constructor(location: string) {
    super(location);
    this.location = location;
  }
}

class HarnessConfigError extends Error {}

function send(msg: WorkerMessage): void {
  if (typeof process.send === "function") process.send(msg);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function parseWorkerRequest(raw: unknown): WorkerRequest | null {
  if (!isRecord(raw) || typeof raw.type !== "string") return null;
  if (raw.type === "shutdown") return { type: "shutdown" };
  if (raw.type === "probe") {
    if (
      typeof raw.id === "string" &&
      isStringArray(raw.sections) &&
      typeof raw.runGap === "boolean" &&
      (raw.sidecars === undefined || isStringArray(raw.sidecars)) &&
      isStringArray(raw.reloadPaths)
    ) {
      return {
        type: "probe",
        id: raw.id,
        sections: raw.sections,
        runGap: raw.runGap,
        ...(raw.sidecars !== undefined ? { sidecars: raw.sidecars } : {}),
        reloadPaths: raw.reloadPaths,
      };
    }
    return null;
  }
  if (raw.type === "eval") {
    if (
      typeof raw.id === "string" &&
      isStringArray(raw.slice) &&
      typeof raw.runGap === "boolean" &&
      (raw.sidecars === undefined || isStringArray(raw.sidecars)) &&
      isStringArray(raw.fastRemaining) &&
      isStringArray(raw.slowRemaining) &&
      isStringArray(raw.reloadPaths)
    ) {
      return {
        type: "eval",
        id: raw.id,
        slice: raw.slice,
        runGap: raw.runGap,
        ...(raw.sidecars !== undefined ? { sidecars: raw.sidecars } : {}),
        fastRemaining: raw.fastRemaining,
        slowRemaining: raw.slowRemaining,
        reloadPaths: raw.reloadPaths,
      };
    }
    return null;
  }
  return null;
}

function getBunPluginRuntime(): BunRuntime {
  const candidate: unknown = Reflect.get(globalThis, "Bun");
  if (!isRecord(candidate) || typeof candidate.plugin !== "function") {
    throw new Error("mutant-worker must run under Bun");
  }
  const pluginFn = candidate.plugin;
  return {
    plugin(spec) {
      Reflect.apply(pluginFn, candidate, [spec]);
    },
  };
}

function emptied(value: unknown): unknown {
  if (Array.isArray(value)) return [];
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, emptied(v)]));
}

export function resolveCandidate(workerDir: string, importer: string, specifier: string): string | null {
  const cleanImporter = importer.split("?")[0] ?? importer;
  const bases = [path.resolve(path.dirname(cleanImporter), specifier)];
  if (
    cleanImporter.includes(`${path.join("formal", "z3")}${path.sep}`) &&
    (specifier.startsWith("./src/") || specifier.startsWith("./formal/"))
  ) {
    bases.unshift(path.resolve(workerDir, specifier.slice(2)));
  }
  for (const raw of bases) {
    const candidates = [raw];
    if (raw.endsWith(".js")) candidates.unshift(`${raw.slice(0, -3)}.ts`);
    if (!path.extname(raw)) {
      candidates.push(`${raw}.ts`, `${raw}.js`, path.join(raw, "index.ts"), path.join(raw, "index.js"));
    }
    for (const candidate of candidates) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export function wrapFailFastRows(
  leafKey: string,
  rows: unknown[],
  expectedJson: readonly string[] | undefined,
  checkedKeys: Set<string>,
): unknown[] {
  if (expectedJson === undefined) throw new HarnessConfigError(`z3-replay missing certified rows for ${leafKey}`);
  if (expectedJson.length !== rows.length) {
    throw new HarnessConfigError(`z3-replay certified row count mismatch for ${leafKey}`);
  }
  const wrapped = rows.slice();
  Object.defineProperty(wrapped, "map", {
    value: function failFastMap<U>(callback: (value: unknown, index: number, array: unknown[]) => U, thisArg?: unknown): U[] {
      const out: U[] = new Array(rows.length);
      for (let i = 0; i < rows.length; i++) {
        const value = callback.call(thisArg, rows[i], i, rows);
        if ((JSON.stringify(value) ?? "null") !== expectedJson[i]) {
          throw new MismatchSignal(`${leafKey}[${i}]`);
        }
        out[i] = value;
      }
      checkedKeys.add(leafKey);
      return out;
    },
  });
  return wrapped;
}

function buildSectionInput(
  payload: Record<string, unknown>,
  sections: readonly string[],
  expectedJsonByLeaf: ReadonlyMap<string, readonly string[]>,
  checkedKeys: Set<string>,
): { input: Record<string, unknown>; leaves: string[] } {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(payload)) out[k] = emptied(v);
  const leaves: string[] = [];
  for (const entry of sections) {
    const dot = entry.indexOf(".");
    if (dot < 0) {
      if (!Object.hasOwn(payload, entry)) throw new Error(`missing payload key ${entry}`);
      const rows = payload[entry];
      if (!Array.isArray(rows)) throw new Error(`expected array for payload key ${entry}`);
      out[entry] = wrapFailFastRows(entry, rows, expectedJsonByLeaf.get(entry), checkedKeys);
      leaves.push(entry);
    } else {
      const head = entry.slice(0, dot);
      const leaf = entry.slice(dot + 1);
      const group = out[head];
      const source = payload[head];
      if (!isRecord(group) || !isRecord(source)) throw new Error(`missing payload group ${head}`);
      if (!Object.hasOwn(source, leaf)) throw new Error(`missing payload key ${entry}`);
      const rows = source[leaf];
      if (!Array.isArray(rows)) throw new Error(`expected array for payload key ${entry}`);
      group[leaf] = wrapFailFastRows(leaf, rows, expectedJsonByLeaf.get(leaf), checkedKeys);
      leaves.push(leaf);
    }
  }
  return { input: out, leaves };
}

function verifyUncheckedLeaves(
  actual: unknown,
  leaves: readonly string[],
  checkedKeys: ReadonlySet<string>,
  expectedJsonByLeaf: ReadonlyMap<string, readonly string[]>,
): string | null {
  if (!isRecord(actual)) throw new HarnessConfigError("z3-replay invalid output shape");
  for (const leaf of leaves) {
    const expected = expectedJsonByLeaf.get(leaf);
    if (expected === undefined) throw new HarnessConfigError(`z3-replay missing certified rows for ${leaf}`);
    if (checkedKeys.has(leaf)) continue;
    const got = actual[leaf];
    if (!Array.isArray(got) || got.length !== expected.length) return `mismatch ${leaf}[0]`;
    for (let i = 0; i < expected.length; i++) {
      if ((JSON.stringify(got[i]) ?? "null") !== expected[i]) return `mismatch ${leaf}[${i}]`;
    }
  }
  return null;
}

function formatError(err: unknown): { text: string; firstLine: string } {
  if (err instanceof Error) {
    const text = `${err.name}: ${err.message}${err.stack ? `\n${err.stack}` : ""}`;
    const firstLine = `${err.name}: ${err.message}`.trim().slice(0, 160);
    return { text, firstLine };
  }
  const text = String(err);
  const firstLine = (text.split("\n")[0] ?? text).trim().slice(0, 160);
  return { text, firstLine };
}

function classifyError(phase: "z3-replay" | "ast-check" | string, err: unknown): { infra: boolean; detail: string } {
  const { text, firstLine } = formatError(err);
  if (err instanceof HarnessConfigError || INFRA_ERROR_RE.test(text)) {
    return { infra: true, detail: `${phase} runner/module error: ${firstLine}` };
  }
  if (phase === "z3-replay") return { infra: false, detail: `crash ${firstLine}` };
  if (phase === "ast-check") return { infra: false, detail: `probe failed ${firstLine}` };
  return { infra: false, detail: `mismatch ${firstLine.replace(/^.*?: (\w+ got)/, "$1")}` };
}

async function importCallable(specifier: string, exportName: string): Promise<(...args: unknown[]) => unknown> {
  const mod: unknown = await import(specifier);
  if (!isRecord(mod) || typeof mod[exportName] !== "function") {
    throw new Error(`Failed to resolve export ${exportName} from ${specifier}`);
  }
  const fn = mod[exportName];
  return (...args: unknown[]) => Reflect.apply(fn, mod, args);
}

function parseSidecarPathsArg(raw: string | undefined): Record<string, string> | undefined {
  if (raw === undefined || raw.length === 0) return undefined;
  const parsed: unknown = JSON.parse(raw);
  if (!isRecord(parsed)) throw new Error("invalid sidecarPaths JSON argument");
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(parsed)) {
    if (typeof value !== "string") throw new Error(`invalid sidecar capture path for ${key}`);
    out[key] = path.resolve(value);
  }
  return out;
}

function toSidecarPhase(id: string): WorkerPhase {
  if (id === "gap-sweep" || id === "federal-worksheets" || id === "deduction-elections") return id;
  return "gap-sweep";
}

async function runWorker(): Promise<void> {
  const workerDir = realpathSync(path.resolve(process.argv[2] ?? ""));
  const replayPath = path.resolve(process.argv[3] ?? "");
  const gapPath = path.resolve(process.argv[4] ?? "");
  const sidecarPaths = parseSidecarPathsArg(process.argv[5]);
  if (!workerDir || !replayPath || !gapPath) throw new Error("mutant-worker requires <workerDir> <replayPath> <gapPath>");

  const captured = loadReplayCapture(replayPath, gapPath, sidecarPaths);
  if (captured === null) throw new Error("mutant-worker failed to load replay-oracle.json or sidecar oracle captures");
  const expectedJsonByLeaf = new Map<string, string[]>(
    Object.entries(captured.certified).map(([k, rows]) => [k, rows.map((row) => JSON.stringify(row))]),
  );

  const replayRunnerPath = path.join(workerDir, "formal/z3/bun_sync_runner.js");
  const astRunnerPath = path.join(workerDir, "formal/z3/bun_sync_runner_ast_checks.js");
  const sidecarById = new Map(CERTIFIED_SIDECAR_RUNNERS.map((spec) => [spec.id, spec]));

  let epoch = 0;
  let activeReloadSet = new Set<string>();

  const bunRuntime = getBunPluginRuntime();
  bunRuntime.plugin({
    name: "taxharness-mutant-reload",
    setup(build) {
      build.onResolve({ filter: /^\./ }, (args) => {
        if (!args.importer || !args.importer.startsWith(workerDir)) return undefined;
        const resolved = resolveCandidate(workerDir, args.importer, args.path);
        if (resolved === null) return undefined;
        if (activeReloadSet.has(resolved)) {
          return { path: `${resolved}?m=${epoch}` };
        }
        return { path: resolved };
      });
    },
  });

  const loadReplay = (currentEpoch: number) => importCallable(`${replayRunnerPath}?m=${currentEpoch}`, "runReplayInput");
  const loadSidecar = (sidecarId: string, currentEpoch: number) => {
    const spec = sidecarById.get(sidecarId);
    if (spec === undefined) throw new HarnessConfigError(`unknown certified sidecar runner ${sidecarId}`);
    return importCallable(`${path.join(workerDir, spec.runnerPath)}?m=${currentEpoch}`, spec.exportName);
  };
  const casesForSidecar = (sidecarId: string): unknown[] => {
    const cases = captured.sidecarCases === undefined && sidecarId === "gap-sweep" ? captured.gapCases : captured.sidecarCases?.[sidecarId];
    if (cases === undefined) throw new HarnessConfigError(`missing certified cases for sidecar ${sidecarId}`);
    return cases;
  };
  const loadAst = (currentEpoch: number) => importCallable(`${astRunnerPath}?m=${currentEpoch}`, "runAstMutationChecks");

  const evalReplaySections = (
    runReplayInput: (...args: unknown[]) => unknown,
    sections: readonly string[],
  ): string | null => {
    const checkedKeys = new Set<string>();
    const { input, leaves } = buildSectionInput(captured.payload, sections, expectedJsonByLeaf, checkedKeys);
    const actual = runReplayInput(input);
    return verifyUncheckedLeaves(actual, leaves, checkedKeys, expectedJsonByLeaf);
  };

  const handleMessage = async (msg: WorkerRequest): Promise<void> => {
    if (msg.type === "shutdown") {
      process.exit(0);
    }
    if (msg.type === "probe") {
      try {
        epoch += 1;
        activeReloadSet = new Set(msg.reloadPaths);
        const hits = new Set<string>();
        globalThis.__thHit = (key: string) => {
          hits.add(key);
        };
        const executedBySection: Record<string, string[]> = {};
        const runReplayInput = await loadReplay(epoch);
        const moduleInitHits = new Set<string>(hits);
        for (const section of msg.sections) {
          hits.clear();
          const detail = evalReplaySections(runReplayInput, [section]);
          if (detail !== null) {
            send({ type: "probe_error", id: msg.id, message: `pristine section ${section} failed: ${detail}` });
            return;
          }
          executedBySection[section] = [...hits];
        }
        const probeSidecars = msg.sidecars ?? (msg.runGap ? ["gap-sweep"] : []);
        const executedBySidecar: Record<string, string[]> = {};
        for (const sidecarId of probeSidecars) {
          hits.clear();
          const runSidecarCases = await loadSidecar(sidecarId, epoch);
          for (const key of hits) moduleInitHits.add(key);
          hits.clear();
          const cases = casesForSidecar(sidecarId);
          const count = runSidecarCases(cases);
          if (count !== cases.length) {
            send({ type: "probe_error", id: msg.id, message: `pristine ${sidecarId} count ${String(count)} !== ${cases.length}` });
            return;
          }
          executedBySidecar[sidecarId] = [...hits];
        }
        const executedByGapSweep = executedBySidecar["gap-sweep"] ?? [];
        hits.clear();
        const runAstMutationChecks = await loadAst(epoch);
        runAstMutationChecks(captured.payload);
        globalThis.__thHit = undefined;
        send({
          type: "probe_result",
          id: msg.id,
          executedBySection,
          executedByGapSweep,
          executedBySidecar,
          moduleInitHits: [...moduleInitHits],
        });
      } catch (err) {
        globalThis.__thHit = undefined;
        const { firstLine } = formatError(err);
        send({ type: "probe_error", id: msg.id, message: firstLine });
      }
      return;
    }

    epoch += 1;
    activeReloadSet = new Set(msg.reloadPaths);
    let runReplayInput: ((...args: unknown[]) => unknown) | null = null;
    let importing = false;
    const importRunner = async <T>(load: () => Promise<T>): Promise<T> => {
      importing = true;
      const loaded = await load();
      importing = false;
      return loaded;
    };
    const sendCrash = (killer: string, detail: string): void => {
      send({ type: "result", id: msg.id, killer, detail, ...(importing && { importCrashed: true }) });
    };

    if (msg.slice.length > 0) {
      send({ type: "phase", id: msg.id, phase: "slice" });
      try {
        runReplayInput = await importRunner(() => loadReplay(epoch));
        const detail = evalReplaySections(runReplayInput, msg.slice);
        if (detail !== null) {
          send({ type: "result", id: msg.id, killer: "z3-replay", detail });
          return;
        }
      } catch (err) {
        if (err instanceof MismatchSignal) {
          send({ type: "result", id: msg.id, killer: "z3-replay", detail: `mismatch ${err.location}` });
          return;
        }
        const classified = classifyError("z3-replay", err);
        if (classified.infra) {
          send({ type: "infra_error", id: msg.id, message: classified.detail });
          return;
        }
        sendCrash("z3-replay", classified.detail);
        return;
      }
    }

    const evalSidecars = msg.sidecars ?? (msg.runGap ? ["gap-sweep"] : []);
    for (const sidecarId of evalSidecars) {
      send({ type: "phase", id: msg.id, phase: toSidecarPhase(sidecarId) });
      try {
        const runSidecarCases = await importRunner(() => loadSidecar(sidecarId, epoch));
        const cases = casesForSidecar(sidecarId);
        const count = runSidecarCases(cases);
        if (count !== cases.length) {
          send({ type: "result", id: msg.id, killer: sidecarId, detail: `count ${String(count)}` });
          return;
        }
      } catch (err) {
        const classified = classifyError(sidecarId, err);
        if (classified.infra) {
          send({ type: "infra_error", id: msg.id, message: classified.detail });
          return;
        }
        sendCrash(sidecarId, classified.detail);
        return;
      }
    }

    if (msg.fastRemaining.length > 0 || msg.slowRemaining.length > 0) {
      send({ type: "phase", id: msg.id, phase: "z3-replay" });
      try {
        runReplayInput ??= await importRunner(() => loadReplay(epoch));
        if (msg.fastRemaining.length > 0) {
          const detail = evalReplaySections(runReplayInput, msg.fastRemaining);
          if (detail !== null) {
            send({ type: "result", id: msg.id, killer: "z3-replay", detail });
            return;
          }
        }
        if (msg.slowRemaining.length > 0) {
          const detail = evalReplaySections(runReplayInput, msg.slowRemaining);
          if (detail !== null) {
            send({ type: "result", id: msg.id, killer: "z3-replay", detail });
            return;
          }
        }
      } catch (err) {
        if (err instanceof MismatchSignal) {
          send({ type: "result", id: msg.id, killer: "z3-replay", detail: `mismatch ${err.location}` });
          return;
        }
        const classified = classifyError("z3-replay", err);
        if (classified.infra) {
          send({ type: "infra_error", id: msg.id, message: classified.detail });
          return;
        }
        sendCrash("z3-replay", classified.detail);
        return;
      }
    }

    send({ type: "phase", id: msg.id, phase: "ast-check" });
    try {
      const runAstMutationChecks = await importRunner(() => loadAst(epoch));
      runAstMutationChecks(captured.payload);
    } catch (err) {
      const classified = classifyError("ast-check", err);
      if (classified.infra) {
        send({ type: "infra_error", id: msg.id, message: classified.detail });
        return;
      }
      sendCrash("ast-check", classified.detail);
      return;
    }

    send({ type: "result", id: msg.id, killer: null, detail: "agrees with every certified Z3 replay row" });
  };

  let chain = Promise.resolve();
  process.on("message", (raw: unknown) => {
    const msg = parseWorkerRequest(raw);
    if (msg === null) return;
    chain = chain.then(() => handleMessage(msg));
  });
  send({ type: "ready" });
}

if (import.meta.main) {
  runWorker().catch((error: unknown) => {
    process.stderr.write(`${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`);
    process.exit(1);
  });
}

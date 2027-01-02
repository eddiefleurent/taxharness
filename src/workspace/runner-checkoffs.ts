import { join } from "node:path";
import { z } from "zod";
import { assertNonSymlinkDir } from "./dir-guard.js";
import { readJson, writeAtomicReplace } from "./fs-safe.js";
import type { WorkspaceRef } from "./store-paths.js";

export const CHECKOFF_FILE = "runner-checkoffs.json";
const MAX_CHECKOFF_ROWS = 2_000;

const CheckoffHash = z.string().regex(/^[0-9a-z]{1,7}$/);
const CheckoffEntries = z.record(CheckoffHash, CheckoffHash);
export const RUNNER_PROVIDER_IDS = ["freetaxusa", "cashapp", "olt", "ffff", "paper"] as const;
export const RunnerDeltaSchema = z
  .object({ provider: z.enum(RUNNER_PROVIDER_IDS), set: CheckoffEntries, remove: z.array(CheckoffHash).max(MAX_CHECKOFF_ROWS) })
  .strict();
const RunnerCheckoffsSchema = z.partialRecord(z.enum(RUNNER_PROVIDER_IDS), CheckoffEntries);

export function readRunnerCheckoffs(ref: WorkspaceRef): z.infer<typeof RunnerCheckoffsSchema> {
  assertNonSymlinkDir(ref.dir, "workspace", { allowMissing: true });
  const read = readJson(join(ref.dir, CHECKOFF_FILE), "runner checkoffs");
  if (!read.ok) return {};
  const parsed = RunnerCheckoffsSchema.safeParse(read.value);
  return parsed.success ? parsed.data : {};
}

export function saveRunnerDeltaUnlocked(
  ref: WorkspaceRef,
  delta: z.infer<typeof RunnerDeltaSchema>,
): z.infer<typeof RunnerCheckoffsSchema> {
  const current = readRunnerCheckoffs(ref);
  const removed = new Set([...delta.remove, ...Object.keys(delta.set)]);
  const kept = Object.entries(current[delta.provider] ?? {}).filter(([id]) => !removed.has(id));
  const rows = [...kept, ...Object.entries(delta.set)].slice(-MAX_CHECKOFF_ROWS);
  const next = { ...current, [delta.provider]: Object.fromEntries(rows) };
  writeAtomicReplace(join(ref.dir, CHECKOFF_FILE), `${JSON.stringify(next)}\n`);
  return next;
}

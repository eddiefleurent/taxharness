import { afterEach, expect, it, vi } from "vitest";
import { hubCheckoffApi } from "../../src/ui/hub/hub-client.js";
import { bindHubRunner } from "../../src/ui/hub/hub-runner.js";
import {
  externalSummaryKey,
  readRunnerRecord,
  runnerSaveFailed,
  subscribeRunner,
  writeRunnerRecord,
} from "../../src/ui/review/filing-runner-store.js";

const provider = "freetaxusa";
const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
  vi.restoreAllMocks();
});
function open(workspaceId: string, taxYear = 2025) {
  const binding = bindHubRunner({ workspaceId, taxYear, adoptDevice: false });
  cleanups.push(binding.dispose);
  return binding;
}
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

it("serializes a rapid return to A behind its pending PATCH and preserves the user's undo", async () => {
  const first = deferredSave();
  const save = vi.spyOn(hubCheckoffApi, "save").mockReturnValueOnce(first.promise).mockResolvedValue({});
  const summaries = new Map<string, string>();
  const a = open("a");
  summaries.set(externalSummaryKey(2025, provider, "a"), "100");
  writeRunnerRecord(2025, provider, { row: "one" });
  await tick();
  a.dispose();
  for (let i = 0; i < 20; i++) {
    const b = open("b");
    expect(readRunnerRecord(2025, provider)).toEqual({});
    expect(runnerSaveFailed(2025)).toBe(false);
    summaries.set(externalSummaryKey(2025, provider, "b"), "200");
    b.dispose();
    const back = open("a");
    expect(readRunnerRecord(2025, provider)).toEqual({ row: "one" });
    expect(summaries.get(externalSummaryKey(2025, provider, "a"))).toBe("100");
    back.dispose();
  }
  open("a");
  writeRunnerRecord(2025, provider, {});
  await tick();
  expect(save).toHaveBeenCalledTimes(1);
  first.resolve({ [provider]: { row: "one" } });
  await tick();
  expect(save).toHaveBeenLastCalledWith("a", { provider, set: {}, remove: ["row"] });
  expect(readRunnerRecord(2025, provider)).toEqual({});
});

it("keeps a failed delta through a successful GET and retries it on reopen", async () => {
  const save = vi.spyOn(hubCheckoffApi, "save").mockResolvedValue(null);
  vi.spyOn(hubCheckoffApi, "read").mockResolvedValue({ [provider]: { remote: "two" } });
  const a = open("retry");
  writeRunnerRecord(2025, provider, { local: "one" });
  await tick();
  expect(runnerSaveFailed(2025)).toBe(true);
  a.refresh();
  await tick();
  expect(runnerSaveFailed(2025)).toBe(true);
  expect(readRunnerRecord(2025, provider)).toEqual({ remote: "two", local: "one" });
  a.dispose();
  const b = open("other");
  expect(runnerSaveFailed(2025)).toBe(false);
  b.dispose();
  const result = { [provider]: { remote: "two", local: "one" } };
  save.mockResolvedValue(result);
  vi.mocked(hubCheckoffApi.read).mockResolvedValue(result);
  open("retry").refresh();
  await tick();
  expect(save).toHaveBeenCalledTimes(3);
  expect(runnerSaveFailed(2025)).toBe(false);
  expect(readRunnerRecord(2025, provider)).toEqual(result[provider]);
});

it("ignores late completion and stale refresh callbacks after opening the rolled year", async () => {
  const late = deferredSave();
  vi.spyOn(hubCheckoffApi, "save").mockReturnValue(late.promise);
  const read = vi.spyOn(hubCheckoffApi, "read").mockResolvedValue({});
  const prior = open("parent", 2024);
  writeRunnerRecord(2024, provider, { row: "old" });
  await tick();
  prior.dispose();
  open("child").refresh();
  await tick();
  const listener = vi.fn();
  cleanups.push(subscribeRunner(listener));
  prior.refresh();
  late.resolve({ [provider]: { row: "old" } });
  await tick();
  expect(listener).not.toHaveBeenCalled();
  expect(read.mock.calls).toEqual([["child"]]);
  expect(readRunnerRecord(2025, provider)).toEqual({});
  expect(externalSummaryKey(2025, provider, "child")).not.toBe(externalSummaryKey(2024, provider, "parent"));
});

it("keeps notifications active when a superseded binding for the same pending workspace disposes", async () => {
  const inflight = deferredSave();
  vi.spyOn(hubCheckoffApi, "save").mockReturnValue(inflight.promise);
  const first = open("overlap");
  writeRunnerRecord(2025, provider, { row: "one" });
  await tick();
  open("overlap");
  first.dispose();
  const listener = vi.fn();
  cleanups.push(subscribeRunner(listener));
  inflight.resolve({ [provider]: { row: "one" } });
  await tick();
  expect(listener).toHaveBeenCalledTimes(1);
  expect(readRunnerRecord(2025, provider)).toEqual({ row: "one" });
});

function deferredSave() {
  type Rows = Record<string, Record<string, string>>;
  let resolve: (rows: Rows) => void = () => undefined;
  const promise = new Promise<Rows>((finish) => {
    resolve = finish;
  });
  return { promise, resolve };
}

import { describe, expect, it, vi } from "vitest";
import type { IngestProgress } from "../../src/pipeline/types.js";
import { cancellableSleep, isAbortError, RequestGuard } from "../../src/ui/shared/async-guard.js";
import {
  type ExportAction,
  type ExportPhase,
  INITIAL_EXPORT_PHASE,
  INITIAL_INGEST_PHASE,
  INITIAL_TXF_PHASE,
  type IngestAction,
  type IngestPhase,
  reduceExportPhase,
  reduceIngestPhase,
  reduceTxfPhase,
  type TxfAction,
  type TxfPhase,
} from "../../src/ui/shared/state-machines.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

describe("RequestGuard & cancellable timers", () => {
  it("Property UI-1: RequestGuard enforces strictly monotonic generations, aborts superseded signals, and never resurrects disposed guards without revive", () => {
    runProperty({
      name: "request guard monotonic lifecycle",
      runs: 100,
      baseSeed: 0x3100_0001,
      generate: (rng) => ({
        ops: Array.from({ length: rng.int(8, 30) }, () => rng.pick(["start", "cancel", "finish", "dispose", "revive"] as const)),
      }),
      check: ({ ops }) => {
        const guard = new RequestGuard();
        const started: Array<{ gen: number; signal: AbortSignal; finished: boolean }> = [];
        let lastGen = 0;

        for (const op of ops) {
          if (op === "start") {
            const prev = started.at(-1);
            const wasInFlight = guard.inFlight();
            const next = guard.start();
            expect(next.gen).toBeGreaterThan(lastGen);
            lastGen = next.gen;
            if (prev) {
              expect(guard.isCurrent(prev.gen)).toBe(false);
              if (wasInFlight) expect(prev.signal.aborted).toBe(true);
            }
            if (guard.isDisposed()) {
              expect(next.signal.aborted).toBe(true);
              expect(guard.isCurrent(next.gen)).toBe(false);
            } else {
              expect(next.signal.aborted).toBe(false);
              expect(guard.isCurrent(next.gen)).toBe(true);
            }
            started.push({ ...next, finished: false });
          } else if (op === "cancel") {
            guard.cancel();
            for (const item of started) {
              if (!item.finished) expect(item.signal.aborted).toBe(true);
              expect(guard.isCurrent(item.gen)).toBe(false);
            }
            expect(guard.inFlight()).toBe(false);
          } else if (op === "finish") {
            const last = started.at(-1);
            if (last) {
              if (guard.isCurrent(last.gen)) last.finished = true;
              guard.finish(last.gen);
            }
          } else if (op === "dispose") {
            guard.dispose();
            expect(guard.isDisposed()).toBe(true);
            for (const item of started) {
              if (!item.finished) expect(item.signal.aborted).toBe(true);
              expect(guard.isCurrent(item.gen)).toBe(false);
            }
          } else {
            const wasDisposed = guard.isDisposed();
            const currentBefore = started.find((item) => guard.isCurrent(item.gen));
            guard.revive();
            expect(guard.isDisposed()).toBe(false);
            if (wasDisposed) {
              for (const item of started) expect(guard.isCurrent(item.gen)).toBe(false);
            } else if (currentBefore) {
              expect(guard.isCurrent(currentBefore.gen)).toBe(true);
            }
          }

          const currentCount = started.filter((item) => guard.isCurrent(item.gen)).length;
          expect(currentCount).toBeLessThanOrEqual(1);
        }
      },
    });
  });

  it("Property UI-2: cancellableSleep clears its timer immediately on abort and leaves zero pending timers", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await runAsyncProperty({
      name: "cancellable sleep timer hygiene",
      runs: 40,
      baseSeed: 0x3100_0002,
      generate: (rng) => ({ delayMs: rng.int(10, 4000), mode: rng.pick(["pre_aborted", "abort_midway", "complete"] as const) }),
      check: async ({ delayMs, mode }) => {
        const controller = new AbortController();
        if (mode === "pre_aborted") {
          controller.abort();
          const done = await cancellableSleep(delayMs, controller.signal);
          expect(done).toBe(false);
          expect(vi.getTimerCount()).toBe(0);
          return;
        }
        const pending = cancellableSleep(delayMs, controller.signal);
        expect(vi.getTimerCount()).toBe(1);
        if (mode === "abort_midway") {
          controller.abort();
          expect(await pending).toBe(false);
          expect(vi.getTimerCount()).toBe(0);
        } else {
          vi.advanceTimersByTime(delayMs);
          expect(await pending).toBe(true);
          expect(vi.getTimerCount()).toBe(0);
        }
      },
    });
  });

  it("identifies DOMException and Error AbortError variants without false positives", () => {
    expect(isAbortError(new DOMException("aborted", "AbortError"))).toBe(true);
    const custom = new Error("stop");
    custom.name = "AbortError";
    expect(isAbortError(custom)).toBe(true);
    expect(isAbortError({ name: "AbortError" })).toBe(true);
    expect(isAbortError(new Error("network"))).toBe(false);
    expect(isAbortError(null)).toBe(false);
    expect(isAbortError("AbortError")).toBe(false);
  });
});
describe("Workspace and TXF state machines", () => {
  it("Property UI-4: IngestPhase, ExportPhase, and TxfPhase reject stale responses and double-submits and never stick", () => {
    runProperty({
      name: "operation state machines chaos",
      runs: 100,
      baseSeed: 0x3100_0004,
      generate: (rng) => ({
        count: rng.int(10, 30),
        picks: Array.from({ length: 30 }, () => rng.int(0, 7)),
        staleOffset: Array.from({ length: 30 }, () => rng.pick([-1, 0, 1] as const)),
      }),
      check: ({ count, picks, staleOffset }) => {
        let ing: IngestPhase = INITIAL_INGEST_PHASE;
        let exp: ExportPhase = INITIAL_EXPORT_PHASE;
        let txf: TxfPhase = INITIAL_TXF_PHASE;
        let gen = 1;

        for (let i = 0; i < count; i += 1) {
          const pick = picks[i]!;
          const off = staleOffset[i]!;

          const ingGen = ing.kind === "running" ? ing.gen + off : gen;
          const progress: IngestProgress = { stage: "reading", completed: i, total: count };
          const ingActions: IngestAction[] = [
            { type: "start", gen: gen++ },
            { type: "progress", gen: ingGen, progress },
            { type: "finish", gen: ingGen },
            { type: "cancel" },
          ];
          const prevIng = ing;
          const ingAct = ingActions[pick % ingActions.length]!;
          ing = reduceIngestPhase(ing, ingAct);
          if (prevIng.kind === "running" && ingAct.type === "start") expect(ing).toBe(prevIng);
          if ((ingAct.type === "progress" || ingAct.type === "finish") && (prevIng.kind !== "running" || ingAct.gen !== prevIng.gen))
            expect(ing).toBe(prevIng);
          if (ingAct.type === "cancel") expect(ing).toEqual({ kind: "idle" });

          const expGen = exp.kind === "exporting" ? exp.gen + off : gen;
          const expActions: ExportAction[] = [
            { type: "start", target: pick % 2 === 0 ? "packet" : "8949", gen: gen++ },
            { type: "finish", gen: expGen },
            { type: "cancel" },
          ];
          const prevExp = exp;
          const expAct = expActions[pick % expActions.length]!;
          exp = reduceExportPhase(exp, expAct);
          if (prevExp.kind === "exporting" && expAct.type === "start") expect(exp).toBe(prevExp);
          if (expAct.type === "finish" && (prevExp.kind !== "exporting" || expAct.gen !== prevExp.gen)) expect(exp).toBe(prevExp);
          if (expAct.type === "cancel") expect(exp).toEqual({ kind: "idle" });

          const txfGen = txf.kind === "exporting" ? txf.gen + off : gen;
          const txfActions: TxfAction[] = [
            { type: "start", gen: gen++ },
            { type: "succeeded", gen: txfGen, message: "Downloaded" },
            { type: "failed", gen: txfGen, message: "Failed" },
            { type: "aborted", gen: txfGen },
            { type: "reset" },
          ];
          const prevTxf = txf;
          const txfAct = txfActions[pick % txfActions.length]!;
          txf = reduceTxfPhase(txf, txfAct);
          if (prevTxf.kind === "exporting" && txfAct.type === "start") expect(txf).toBe(prevTxf);
          if (
            (txfAct.type === "succeeded" || txfAct.type === "failed" || txfAct.type === "aborted") &&
            (prevTxf.kind !== "exporting" || txfAct.gen !== prevTxf.gen)
          )
            expect(txf).toBe(prevTxf);
          if (txfAct.type === "reset") expect(txf).toEqual({ kind: "idle" });
        }

        expect(reduceIngestPhase(ing, { type: "cancel" })).toEqual({ kind: "idle" });
        expect(reduceExportPhase(exp, { type: "cancel" })).toEqual({ kind: "idle" });
        expect(reduceTxfPhase(txf, { type: "reset" })).toEqual({ kind: "idle" });
      },
    });
  });
});

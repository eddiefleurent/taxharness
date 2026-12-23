import type { IngestProgress } from "../../pipeline/types.js";

export type IngestPhase = { kind: "idle" } | { kind: "running"; gen: number; progress: IngestProgress | null };

export type IngestAction =
  | { type: "start"; gen: number }
  | { type: "progress"; gen: number; progress: IngestProgress }
  | { type: "finish"; gen: number }
  | { type: "cancel" };

export const INITIAL_INGEST_PHASE: IngestPhase = { kind: "idle" };

export function reduceIngestPhase(state: IngestPhase, action: IngestAction): IngestPhase {
  switch (action.type) {
    case "start":
      if (state.kind === "running") return state;
      return { kind: "running", gen: action.gen, progress: null };
    case "progress":
      if (state.kind !== "running" || state.gen !== action.gen) return state;
      return { kind: "running", gen: state.gen, progress: action.progress };
    case "finish":
      if (state.kind !== "running" || state.gen !== action.gen) return state;
      return { kind: "idle" };
    case "cancel":
      return { kind: "idle" };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

export type ExportTarget = "packet" | "8949" | "transfer-sheet";

export type ExportPhase = { kind: "idle" } | { kind: "exporting"; target: ExportTarget; gen: number };

export type ExportAction = { type: "start"; target: ExportTarget; gen: number } | { type: "finish"; gen: number } | { type: "cancel" };

export const INITIAL_EXPORT_PHASE: ExportPhase = { kind: "idle" };

export function reduceExportPhase(state: ExportPhase, action: ExportAction): ExportPhase {
  switch (action.type) {
    case "start":
      if (state.kind === "exporting") return state;
      return { kind: "exporting", target: action.target, gen: action.gen };
    case "finish":
      if (state.kind !== "exporting" || state.gen !== action.gen) return state;
      return { kind: "idle" };
    case "cancel":
      return { kind: "idle" };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

export type TxfPhase =
  { kind: "idle" } | { kind: "exporting"; gen: number } | { kind: "done"; message: string } | { kind: "error"; message: string };

export type TxfAction =
  | { type: "start"; gen: number }
  | { type: "succeeded"; gen: number; message: string }
  | { type: "failed"; gen: number; message: string }
  | { type: "aborted"; gen: number }
  | { type: "reset" };

export const INITIAL_TXF_PHASE: TxfPhase = { kind: "idle" };

export function reduceTxfPhase(state: TxfPhase, action: TxfAction): TxfPhase {
  switch (action.type) {
    case "start":
      if (state.kind === "exporting") return state;
      return { kind: "exporting", gen: action.gen };
    case "succeeded":
      return state.kind === "exporting" && state.gen === action.gen ? { kind: "done", message: action.message } : state;
    case "failed":
      return state.kind === "exporting" && state.gen === action.gen ? { kind: "error", message: action.message } : state;
    case "aborted":
      return state.kind === "exporting" && state.gen === action.gen ? { kind: "idle" } : state;
    case "reset":
      return { kind: "idle" };
    default: {
      const _exhaustive: never = action;
      return _exhaustive;
    }
  }
}

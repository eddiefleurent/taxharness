import { maskAccountIds } from "../../redaction/index.js";

const MAX_INLINE_DRAFT_BYTES = 32_768;

type InlineDraftKey = "input" | "draft";
type PersistedDestination = "workspace" | "outputPath";

interface InlineDraftOptions {
  includeInput: boolean | undefined;
  destination?: PersistedDestination;
  dryRun?: boolean;
  uncapped?: boolean;
}

function omissionHint(key: InlineDraftKey, destination: PersistedDestination | undefined, dryRun: boolean): string {
  if (dryRun) {
    return `Dry-run ${key} exceeded the ${MAX_INLINE_DRAFT_BYTES}-byte inline limit; omit dryRun with workspace or outputPath to persist the full ${key}.`;
  }
  if (destination === "workspace") {
    return "Persisted in workspace; read with taxharness_workspace_status({ workspace, includeInput: true }).";
  }
  if (destination === "outputPath") {
    return "Persisted to outputPath; read the file directly for the full input.";
  }
  const persistHint = key === "input" ? "workspace or outputPath" : "workspace";
  return `Returned ${key} exceeded the ${MAX_INLINE_DRAFT_BYTES}-byte inline limit; pass ${persistHint} to persist the full ${key}.`;
}

export function resolveInlineDraft(
  key: InlineDraftKey,
  value: Record<string, unknown>,
  options: InlineDraftOptions,
): Record<string, unknown> {
  if (options.includeInput === false) return {};
  if (options.includeInput === undefined && options.destination !== undefined) return {};
  const masked = maskAccountIds(value);
  if (options.uncapped === true) return { [key]: masked };
  const bytes = Buffer.byteLength(JSON.stringify(masked));
  if (bytes <= MAX_INLINE_DRAFT_BYTES) return { [key]: masked };
  return { [`${key}Omitted`]: true, [`${key}Bytes`]: bytes, hint: omissionHint(key, options.destination, options.dryRun === true) };
}

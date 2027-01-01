import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { editWorkspace } from "../../src/mcp/workspace/merge.js";
import { SIDECAR_FILE } from "../../src/mcp/workspace/sidecar.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";

const NOW = "2026-12-27T12:00:00.000Z";
const dirs: string[] = [];

function tempRoot(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-legacy-ingest-")));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error("Expected JSON object");
  return parsed;
}

function parseTool(result: { content: Array<{ text: string }>; isError?: boolean }) {
  return { error: result.isError === true, body: parseObject(result.content[0]?.text ?? "{}") };
}

function expectMutationWarnings(body: Record<string, unknown>, expected: unknown, fullDetails: boolean) {
  if (fullDetails) {
    expect(body.ingestWarnings).toEqual(expected);
    return;
  }
  expect(body.ingestWarnings).toBeUndefined();
  const readiness = isRecord(body.readiness) ? body.readiness : {};
  expect(readiness.ingestWarningCount ?? 0).toBe(Array.isArray(expected) ? expected.length : 0);
}

async function setupLegacyWorkspace(root: string, ws: string, roundingMode: "cents" | "wholeDollar") {
  const opened = parseTool(
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: ws, taxYear: 2025, filingStatus: "single", state: "NC", roundingMode },
      { root, now: () => NOW },
    ),
  );
  expect(opened.error).toBe(false);
  const csvPath = join(root, `${ws}.csv`);
  writeFileSync(
    csvPath,
    ["Description,Date Acquired,Date Sold,Proceeds,Cost Basis,Term", "ETF,2023-01-10,2025-06-15,5000.00,4000.00,Long", ""].join("\n"),
  );
  const ingested = parseTool(
    await dispatchLocalIngestFiles({ workspace: ws, expectedRevision: 1, paths: [csvPath], taxYear: 2025 }, { root, now: () => NOW }),
  );
  expect(ingested.error).toBe(false);
  const beforeStatus = parseTool(
    await dispatchWorkspaceTool(
      "taxharness_workspace_status",
      { workspace: ws, includeInput: true },
      { root, fullAccountIds: true, now: () => NOW },
    ),
  );
  const activeWarnings = beforeStatus.body.ingestWarnings;
  expect(Array.isArray(activeWarnings) && activeWarnings.length > 0).toBe(true);
  const rawInput = parseObject(JSON.stringify(beforeStatus.body.input));
  const rev = Number(beforeStatus.body.revision);
  const sidecarPath = join(root, ws, SIDECAR_FILE);
  const sidecar = parseObject(readFileSync(sidecarPath, "utf8"));
  const confirmations = { resolvedUnreadPages: [], confirmedW2Owners: {}, reviewedWarnings: ["INGEST_WARNING"] };
  writeFileSync(sidecarPath, `${JSON.stringify({ ...sidecar, confirmations }, null, 2)}\n`);
  const confirmedStatus = parseTool(
    await dispatchWorkspaceTool(
      "taxharness_workspace_status",
      { workspace: ws, includeInput: true },
      { root, fullAccountIds: true, now: () => NOW },
    ),
  );
  expect(confirmedStatus.body.ingestWarnings).toBeUndefined();
  const echoedInput = parseObject(JSON.stringify(confirmedStatus.body.input));
  return { rev, rawInput, echoedInput, activeWarnings };
}

describe("legacy sidecar INGEST_WARNING confirmation parity across patch and edit", () => {
  it("matches workspace_status for no-op, non-basis-invalidating, and basis-invalidating patch and edit calls", async () => {
    const mutationPaths = ["patch", "edit"] as const;
    const modes = ["noop", "nonBasis", "basisRounding", "basisState"] as const;
    let index = 0;
    for (const mutationPath of mutationPaths) {
      for (const mode of modes) {
        await fc.assert(
          fc.asyncProperty(
            fc.constantFrom("cents" as const, "wholeDollar" as const),
            fc.boolean(),
            fc.integer({ min: 1, max: 50_000 }),
            async (initialRounding, echoReviewed, excludedCents) => {
              const root = tempRoot();
              const ws = `ws-${index++}`;
              const { rev, rawInput, echoedInput, activeWarnings } = await setupLegacyWorkspace(root, ws, initialRounding);
              const nextRounding = initialRounding === "cents" ? "wholeDollar" : "cents";
              const baseInput = echoReviewed && mode !== "noop" ? echoedInput : rawInput;
              const result =
                mutationPath === "patch"
                  ? parseTool(
                      await dispatchWorkspaceTool(
                        "taxharness_workspace_patch",
                        {
                          workspace: ws,
                          expectedRevision: rev,
                          operations: [
                            mode === "noop"
                              ? { op: "set", field: "roundingMode", value: initialRounding }
                              : mode === "nonBasis"
                                ? { op: "set", field: "privateActivityBondExcludedCents", value: excludedCents }
                                : mode === "basisRounding"
                                  ? { op: "set", field: "roundingMode", value: nextRounding }
                                  : { op: "set", field: "state", value: "CA" },
                          ],
                        },
                        { root, now: () => NOW },
                      ),
                    )
                  : parseTool(
                      editWorkspace(
                        ws,
                        {
                          baseRevision: rev,
                          input:
                            mode === "noop"
                              ? rawInput
                              : mode === "nonBasis"
                                ? { ...rawInput, privateActivityBondExcludedCents: excludedCents }
                                : mode === "basisRounding"
                                  ? { ...baseInput, roundingMode: nextRounding }
                                  : { ...baseInput, state: "CA" },
                        },
                        root,
                        () => NOW,
                      ),
                    );
              expect(result.error, `${mutationPath}/${mode}: ${JSON.stringify(result.body)}`).toBe(false);
              const afterStatus = parseTool(
                await dispatchWorkspaceTool(
                  "taxharness_workspace_status",
                  { workspace: ws, includeInput: true },
                  { root, fullAccountIds: true, now: () => NOW },
                ),
              );
              expect(result.body.revision).toBe(afterStatus.body.revision);
              expectMutationWarnings(result.body, afterStatus.body.ingestWarnings, mutationPath === "edit");
              expect(result.body.filingReadiness).toBe(afterStatus.body.filingReadiness);
              if (mutationPath === "edit") expect(result.body.blockingReasons).toEqual(afterStatus.body.blockingReasons);
              else {
                const readiness = isRecord(result.body.readiness) ? result.body.readiness : {};
                expect(readiness.blockingReasonCount).toBe(
                  Array.isArray(afterStatus.body.blockingReasons) ? afterStatus.body.blockingReasons.length : 0,
                );
              }
              if (mutationPath === "edit") {
                expect(result.body.input).toEqual(afterStatus.body.input);
              }
              const expectedWarnings = mode === "noop" || mode === "nonBasis" ? undefined : activeWarnings;
              expect(result.body.applied).toBe(mode === "noop" ? 0 : 1);
              expectMutationWarnings(result.body, expectedWarnings, mutationPath === "edit");
              if (mode === "basisRounding" || mode === "basisState") {
                if (mutationPath === "patch") expect(result.body.clearedReviewedWarnings).toEqual(["INGEST_WARNING"]);
              }
              const followupPatch = parseTool(
                await dispatchWorkspaceTool(
                  "taxharness_workspace_patch",
                  {
                    workspace: ws,
                    operations: [{ op: "set", field: "roundingMode", value: mode === "basisRounding" ? nextRounding : initialRounding }],
                  },
                  { root, now: () => NOW },
                ),
              );
              const followupInput =
                mode === "noop"
                  ? rawInput
                  : mode === "nonBasis"
                    ? { ...rawInput, privateActivityBondExcludedCents: excludedCents }
                    : parseObject(JSON.stringify(afterStatus.body.input));
              const followupEdit = parseTool(
                editWorkspace(ws, { baseRevision: Number(afterStatus.body.revision), input: followupInput }, root, () => NOW),
              );
              expect(followupPatch.body.applied).toBe(0);
              expectMutationWarnings(followupPatch.body, expectedWarnings, false);
              expect(followupEdit.body.applied).toBe(0);
              expect(followupEdit.body.ingestWarnings).toEqual(expectedWarnings);
            },
          ),
          { numRuns: 2 },
        );
      }
    }
  });
});

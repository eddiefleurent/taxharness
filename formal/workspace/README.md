# Workspace & Staged-Batch Protocol Model

Run `bunx vitest run --maxWorkers=2 tests/server/properties-workspace-model.test.ts`. No external solver, credentials, or tax documents are required; the bounded state graph and trace replay share one action vocabulary and run inside the standard Vitest suite.

## Bounded Editor Schedules

`tests/helpers/workspace-model.ts` models one synthetic workspace starting at revision 1 with two editors: **A** (stdio) and **B** (local UI bridge).

- **Assumptions:** Reads refresh the chosen editor's view. Each patch is a valid, non-no-op update carrying that editor's observed revision. `undo` and `redo` operate on the current head without refreshing either editor; undoing back to an earlier immutable revision makes that revision ID valid again. `stop` closes the bridge; `connect` includes a fresh read. Offline B operations stutter and never reach the server. Calls execute serially (abstracting away overlapping requests, crashes, lock contention, and malformed inputs — this is not a liveness or authorization proof).
- **Exploration & replay:** Exhaustive depth-7 exploration checks 454 distinct states and 1,872 edges for stale-write preservation, fresh revision allocation, parent linkage, redo invalidation, single-step navigation, history preservation, and reconnect postconditions. Seven isolated model mutants must each yield a shortest failing trace, which is replayed against the real workspace dispatcher and loopback HTTP bridge while verifying response codes, revision IDs, history, redo order, and a synthetic wage marker after every step.

## Versioned Confirmation & Staged-Batch Protocol

`tests/helpers/workspace-protocol-model.ts` (re-exported from `tests/helpers/workspace-model.ts`) extends the bounded state graph with nine protocol actions: `patch`, `confirm`, `refresh`, `undo`, `redo`, `batchStart`, `batchFinalizeStart`, `batchFinalizeComplete`, and `batchDiscard`.

- **Assumptions:** The initial revision carries an unread-page finding. `confirm` guards on `expectedRevision = observed`, rejects no-op confirmations, and commits a new `"confirm"` revision with confirmed `input` and `confirmations` metadata. `undo` and `redo` step directly between immutable revisions, restoring each revision's exact confirmation state without unversioned sidecar state. Workspace-bound staged batches capture `expectedRevision`, persist a `finalizing` lease before releasing the batch lock, reject overlapping `finalize`/`append`/`discard` while finalizing, and commit a new workspace revision on completion via `commitWorkspaceRevision`.
- **Exploration & replay:** Depth-5 exploration verifies all reachable protocol states with zero baseline failures and kills all seven isolated fault mutants (`confirmSkipsRevision`, `staleConfirmAccepted`, `undoLeaksConfirm`, `batchSkipsCommit`, `batchIgnoresExpectedRev`, `discardDuringFinalize`, `doubleFinalize`). Every shortest counterexample and fixed schedule is replayed against `dispatchWorkspaceTool`, `resolveLocalToolArgs` + `handleMcpMessage`, and `createStagedSubmit`, verifying identical readiness across status, gap-check, and calculation tools after every transition.

## Form 1040-X Property Coverage

`tests/tax/properties-1040x.test.ts` verifies settlement cash against independent engine results, row conservation, unchanged returns, adjusted baselines, and negative line 19 directly in Vitest without requiring a separate solver model.

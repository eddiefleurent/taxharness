import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { commitWorkspaceRevision, loadWorkspaceState } from "../../src/mcp/workspace/binding.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { createHouseholdWithReturn, patchHubReturn, readHubReturnInput } from "../../src/workspace/hub.js";
import { validateHubReturnInput } from "../../src/workspace/hub-input.js";
import { initWorkspace } from "../../src/workspace/revisions.js";
import { resolveWorkspaceRef } from "../../src/workspace/store.js";

const NOW = "2026-04-01T00:00:00.000Z";
const row = { enrollmentPremiumsCents: 50_000, slcspCents: 45_000, aptcCents: 28_000 };
const roots: string[] = [];

function tempRoot(): string {
  const base = mkdtempSync(join(tmpdir(), "taxharness-marketplace-reopen-"));
  roots.push(base);
  return join(base, "workspaces");
}

function draft(count: number, form8962: { familySize?: number; months: [] }): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    w2s: [{ id: "w", owner: "primary", employer: "Test", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
    form1095As: [{ id: "a", months: Array.from({ length: count }, (_, i) => ({ ...row, month: i + 1 })) }],
    form8962,
  };
}

function expectReopens(stored: unknown, count: number): void {
  const parsed = TaxReturnInputSchema.parse(stored);
  expect(validateHubReturnInput(stored, 2025).ok).toBe(true);
  expect(calculateReturn(parsed).federal.form8962?.totalAptcCents).toBe(count * row.aptcCents);
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

it("reopens hub returns saved with an empty Form 8962 months placeholder", () => {
  for (const count of [1, 6, 12]) {
    for (const form8962 of [{ familySize: 1, months: [] as [] }, { months: [] as [] }]) {
      const root = tempRoot();
      const { entry } = createHouseholdWithReturn(root, {
        householdLabel: "Household",
        label: "Return",
        taxYear: 2025,
        input: { taxYear: 2025, filingStatus: "single", state: "none" },
        now: NOW,
      });
      const before = readHubReturnInput(root, entry.workspaceId);
      if (!before.ok) throw new Error(before.error);
      const saved = patchHubReturn(root, entry.workspaceId, {
        input: { expectedHead: before.value.head, value: draft(count, form8962) },
        now: NOW,
      });
      expect(saved.adjusted).toBe(true);
      const reopened = readHubReturnInput(root, entry.workspaceId);
      if (!reopened.ok) throw new Error(reopened.error);
      expectReopens(reopened.value.input, count);
    }
  }
});

it("reopens agent workspaces and treats a resubmitted placeholder as unchanged", () => {
  const root = tempRoot();
  const ref = resolveWorkspaceRef("marketplace", root);
  if (!ref.ok) throw new Error(ref.error);
  const value = draft(6, { familySize: 1, months: [] });
  initWorkspace(ref.value, value, NOW);
  const opened = loadWorkspaceState("marketplace", root);
  if (!opened.ok) throw new Error(opened.error);
  expectReopens(opened.loaded.record.input, 6);
  const resubmitted = commitWorkspaceRevision(opened.loaded, value, []);
  expect(resubmitted).toEqual({ ok: true, workspace: "marketplace", revision: opened.loaded.head.head });
});

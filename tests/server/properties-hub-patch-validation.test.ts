import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../../src/server/app.js";
import { TAX_YEARS } from "../../src/tax/core/schemas.js";
import {
  createHousehold,
  createHubReturn,
  HubInputInvalidError,
  readHubIndexAt,
  readHubReturnInput,
  saveHubReturnInput,
} from "../../src/workspace/hub.js";

const roots: string[] = [];
const NOW = "2026-05-01T00:00:00.000Z";
const LOOPBACK = { host: "127.0.0.1:8787", "x-taxharness-request": "1", "content-type": "application/json" };
const app = createApp();

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-round4-server-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function returnInput(taxYear: number, wagesCents: number) {
  return {
    taxYear,
    filingStatus: "single",
    state: "NC",
    roundingMode: "cents",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
  };
}

async function patch(root: string, id: string, body: unknown) {
  const response = await app.request(
    `/api/hub/workspaces/${id}`,
    { method: "PATCH", headers: LOOPBACK, body: JSON.stringify(body) },
    { TAXHARNESS_HUB_ROOT: root },
  );
  return { status: response.status, payload: (await response.json()) as Record<string, unknown> };
}

describe("Round 4 hub PATCH input validation", () => {
  it("rejects wrong-year and duplicate-id PATCH input with 422 invalid_input and leaves the workspace revision untouched", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...TAX_YEARS),
        fc.integer({ min: 0, max: 10_000_000 }),
        fc.boolean(),
        async (taxYear, wagesCents, duplicateIds) => {
          const otherCandidate = TAX_YEARS[(TAX_YEARS.indexOf(taxYear) + 1) % TAX_YEARS.length] as number;
          const root = tempRoot();
          const householdId = createHousehold(root, "Home", NOW).id;
          const original = returnInput(taxYear, 5_000_000);
          const entry = createHubReturn(root, { householdId, taxYear, label: String(taxYear), input: original, now: NOW });
          const invalid = duplicateIds
            ? {
                ...returnInput(taxYear, wagesCents),
                w2s: [
                  { id: "dup", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 },
                  { id: "dup", owner: "spouse", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 },
                ],
              }
            : returnInput(otherCandidate, wagesCents);
          const response = await patch(root, entry.workspaceId, { expectedRevision: 1, input: { expectedHead: 1, value: invalid } });
          expect(response.status).toBe(422);
          expect(response.payload.error).toBe("invalid_input");
          expect(response.payload.issues).toEqual(
            expect.arrayContaining([expect.objectContaining({ path: duplicateIds ? "w2s.1.id" : "taxYear" })]),
          );
          const index = readHubIndexAt(root);
          expect(index.returns[0]?.revision).toBe(1);
          const stored = readHubReturnInput(root, entry.workspaceId);
          expect(stored).toMatchObject({ ok: true, value: { head: 1, input: original } });
          expect(() => saveHubReturnInput(root, entry.workspaceId, 1, invalid, NOW)).toThrow(HubInputInvalidError);
          expect(readHubReturnInput(root, entry.workspaceId)).toMatchObject({ ok: true, value: { head: 1, input: original } });
          const validResponse = await patch(root, entry.workspaceId, {
            expectedRevision: 1,
            input: { expectedHead: 1, value: returnInput(taxYear, wagesCents) },
          });
          expect(validResponse.status).toBe(200);
          expect(validResponse.payload.head).toBe(2);
        },
      ),
      { numRuns: 8 },
    );
  });
});

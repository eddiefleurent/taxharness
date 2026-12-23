import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { diffReturns } from "../../src/workspace/diff.js";
import {
  createHousehold,
  createHubReturn,
  HubRuleError,
  listHub,
  readHubReturnInput,
  saveHubReturnInput,
  updateHubReturn,
} from "../../src/workspace/hub.js";
import { carryoverDeltas, householdTimeline, lineageStatus, rollForwardHubReturn } from "../../src/workspace/lineage.js";
import { ROLLOVER_CATEGORIES, rolloverPreview } from "../../src/workspace/rollover-preview.js";

const roots: string[] = [];
const NOW = "2026-04-01T00:00:00.000Z";
function tempRoot(): string {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-lineage-")));
  roots.push(base);
  return join(base, "workspaces");
}
afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

const CAPITAL_LOSS_LIMIT_CENTS = 300_000;
function returnInput(
  taxYear: number,
  options: { wagesCents?: number; priorShortTermLossCents?: number; priorAmtCreditCents?: number } = {},
) {
  const wagesCents = options.wagesCents ?? 10_000_000;
  return {
    taxYear,
    filingStatus: "single",
    state: "NC",
    w2s: wagesCents > 0 ? [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }] : [],
    priorShortTermLossCarryforwardCents: options.priorShortTermLossCents ?? 0,
    priorYearAmtCreditCents: options.priorAmtCreditCents ?? 0,
  };
}

describe("rollover carryover preview", () => {
  it("carries an unused short-term loss forward as the loss minus the $3,000 annual limit", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 50_000_000 }), (lossCents) => {
        const preview = rolloverPreview(returnInput(2025, { priorShortTermLossCents: lossCents }));
        expect(preview.ok).toBe(true);
        if (!preview.ok) return;
        const expected = Math.max(0, lossCents - CAPITAL_LOSS_LIMIT_CENTS);
        expect(preview.value.totals.capital_loss).toBe(expected);
        expect(preview.value.sourceYear).toBe(2025);
        expect(preview.value.targetYear).toBe(2026);
        expect(preview.value.seed.priorShortTermLossCarryforwardCents ?? 0).toBe(expected);
      }),
      { numRuns: 40 },
    );
  });

  it("carries the whole prior-year AMT credit forward when there is no regular tax to use it against", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5_000_000 }), (creditCents) => {
        const preview = rolloverPreview(returnInput(2025, { wagesCents: 0, priorAmtCreditCents: creditCents }));
        expect(preview.ok && preview.value.totals.amt_credit).toBe(creditCents);
      }),
      { numRuns: 20 },
    );
  });

  it("is byte-for-byte deterministic, sorted, and its totals are the per-category sums of its rows", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20_000_000 }), fc.integer({ min: 0, max: 2_000_000 }), (loss, credit) => {
        const input = returnInput(2024, { wagesCents: 0, priorShortTermLossCents: loss, priorAmtCreditCents: credit });
        const a = rolloverPreview(input);
        const b = rolloverPreview(structuredClone(input));
        expect(a.ok && b.ok).toBe(true);
        if (!a.ok || !b.ok) return;
        expect(JSON.stringify(a.value)).toBe(JSON.stringify(b.value));
        const order = a.value.rows.map((row) => ROLLOVER_CATEGORIES.indexOf(row.category));
        expect(order).toEqual([...order].sort((x, y) => x - y));
        for (const category of ROLLOVER_CATEGORIES) {
          let sum = 0;
          for (const row of a.value.rows) if (row.category === category) sum += row.amountCents;
          expect(a.value.totals[category]).toBe(sum);
        }
      }),
      { numRuns: 20 },
    );
  });

  it("refuses to roll an incomplete return", () => {
    expect(rolloverPreview({ taxYear: "2025" }).ok).toBe(false);
    expect(rolloverPreview({ taxYear: 2025, filingStatus: "nope" }).ok).toBe(false);
  });
});

describe("household lineage", () => {
  it("rolls forward one year, then flags the child stale with exact cent deltas only when the parent's carryover changes", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 20_000_000 }), fc.integer({ min: 0, max: 20_000_000 }), (first, second) => {
        const root = tempRoot();
        const household = createHousehold(root, "Home", NOW).id;
        const parent = createHubReturn(root, {
          householdId: household,
          taxYear: 2024,
          label: "2024",
          input: returnInput(2024, { priorShortTermLossCents: first }),
          now: NOW,
        });
        const { entry, preview } = rollForwardHubReturn(root, parent.workspaceId, { now: NOW });
        expect(entry).toMatchObject({ taxYear: 2025, rolledForwardFrom: parent.workspaceId, householdId: household });
        const child = readHubReturnInput(root, entry.workspaceId);
        expect(child.ok && child.value.input.priorShortTermLossCarryforwardCents).toBe(preview.seed.priorShortTermLossCarryforwardCents);
        expect(lineageStatus(root, entry.workspaceId)).toEqual({
          kind: "rolled_forward",
          parentId: parent.workspaceId,
          parentHeadChanged: false,
          stale: false,
          deltas: [],
        });
        saveHubReturnInput(root, parent.workspaceId, 1, returnInput(2024, { priorShortTermLossCents: second }), NOW);
        const before = Math.max(0, first - CAPITAL_LOSS_LIMIT_CENTS);
        const after = Math.max(0, second - CAPITAL_LOSS_LIMIT_CENTS);
        const status = lineageStatus(root, entry.workspaceId);
        expect(status).toMatchObject({ kind: "rolled_forward", parentHeadChanged: true, stale: before !== after });
        if (status.kind !== "rolled_forward") return;
        expect(status.deltas).toEqual(
          before === after
            ? []
            : [{ category: "capital_loss", kind: "shortTerm", recordedCents: before, currentCents: after, deltaCents: after - before }],
        );
      }),
      { numRuns: 12 },
    );
  });

  it("treats a tampered or missing rollover basis as stale instead of trusting it", () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW).id;
    const parent = createHubReturn(root, {
      householdId: household,
      taxYear: 2024,
      label: "2024",
      input: returnInput(2024, { priorShortTermLossCents: 900_000 }),
      now: NOW,
    });
    const { entry } = rollForwardHubReturn(root, parent.workspaceId, { now: NOW });
    const path = join(root, entry.workspaceId, "rollover-basis.json");
    const body = JSON.parse(readFileSync(path, "utf8"));
    body.rows[0].amountCents += 1;
    writeFileSync(path, JSON.stringify(body));
    expect(lineageStatus(root, entry.workspaceId)).toMatchObject({ stale: true, reason: "basis_missing" });
  });

  it("refuses to roll forward when the return's own tax year disagrees with the hub, or past the last supported year", () => {
    const root = tempRoot();
    const household = createHousehold(root, "Home", NOW).id;
    const mismatched = createHubReturn(root, { householdId: household, taxYear: 2024, label: "2024", input: returnInput(2025), now: NOW });
    expect(() => rollForwardHubReturn(root, mismatched.workspaceId, { now: NOW })).toThrow(HubRuleError);
    expect(() => createHubReturn(root, { householdId: household, taxYear: 2101, label: "x", input: {}, now: NOW })).toThrow(HubRuleError);
    expect(() => createHubReturn(root, { householdId: household, taxYear: 2025, label: "bad\u0007label", input: {}, now: NOW })).toThrow(
      HubRuleError,
    );
    expect(listHub(root).households[0]?.returns.map((r) => r.workspaceId)).toEqual([mismatched.workspaceId]);
  });

  it("builds a timeline whose effective return per year is the newest live amendment and whose gaps are the absent years", () => {
    fc.assert(
      fc.property(fc.uniqueArray(fc.integer({ min: 2015, max: 2026 }), { minLength: 1, maxLength: 6 }), fc.nat(5), (years, amendments) => {
        const root = tempRoot();
        const household = createHousehold(root, "Home", NOW).id;
        const originals = years.map((taxYear) =>
          createHubReturn(root, { householdId: household, taxYear, label: String(taxYear), input: {}, now: NOW }),
        );
        const expectedEffective = new Map(originals.map((entry) => [entry.taxYear, entry.workspaceId]));
        for (let i = 0; i < amendments && i < originals.length; i += 1) {
          const original = originals[i]!;
          const amended = createHubReturn(root, {
            householdId: household,
            taxYear: original.taxYear,
            label: "X",
            input: {},
            amendedFrom: original.workspaceId,
            now: `2026-05-0${i + 1}T00:00:00.000Z`,
          });
          expectedEffective.set(original.taxYear, amended.workspaceId);
          if (i === 0) {
            updateHubReturn(root, amended.workspaceId, 1, { archived: true }, NOW);
            expectedEffective.set(original.taxYear, original.workspaceId);
          }
        }
        const timeline = householdTimeline(root, household);
        expect(timeline.years.map((y) => y.taxYear)).toEqual([...years].sort((a, b) => a - b));
        for (const year of timeline.years) {
          expect(year.returns.filter((r) => r.effective).map((r) => r.workspaceId)).toEqual([expectedEffective.get(year.taxYear)]);
        }
        const min = Math.min(...years);
        const max = Math.max(...years);
        const gaps: number[] = [];
        for (let year = min; year <= max; year += 1) if (!years.includes(year)) gaps.push(year);
        expect(timeline.missingYears).toEqual(gaps);
      }),
      { numRuns: 15 },
    );
  });
});

describe("prior-vs-current cent diff", () => {
  it("reports each line's change as current minus prior and counts only nonzero changes", () => {
    fc.assert(
      fc.property(fc.integer({ min: 0, max: 50_000_000 }), fc.integer({ min: 0, max: 50_000_000 }), (priorWages, currentWages) => {
        const diff = diffReturns(returnInput(2024, { wagesCents: priorWages }), returnInput(2025, { wagesCents: currentWages }));
        expect(diff.ok).toBe(true);
        if (!diff.ok) return;
        expect(diff.value).toMatchObject({ priorYear: 2024, currentYear: 2025 });
        const wages = diff.value.lines.find((line) => line.key === "wages");
        expect(wages).toEqual({
          key: "wages",
          label: "Wages",
          priorCents: priorWages,
          currentCents: currentWages,
          deltaCents: currentWages - priorWages,
        });
        for (const line of diff.value.lines) expect(line.priorCents + line.deltaCents).toBe(line.currentCents);
        expect(diff.value.changed).toBe(diff.value.lines.filter((line) => line.currentCents !== line.priorCents).length);
      }),
      { numRuns: 20 },
    );
  });

  it("shows no change when a return is compared with itself, and refuses incomplete input", () => {
    const self = diffReturns(returnInput(2025, { wagesCents: 4_200_000 }), returnInput(2025, { wagesCents: 4_200_000 }));
    expect(self.ok && self.value.changed).toBe(0);
    expect(diffReturns({}, returnInput(2025)).ok).toBe(false);
  });

  it("aggregates carryover deltas symmetrically: swapping recorded and current negates every delta", () => {
    const row = fc.record({
      category: fc.constantFrom(...ROLLOVER_CATEGORIES),
      kind: fc.constantFrom("shortTerm", "longTerm", "amt", "wash"),
      amountCents: fc.integer({ min: 0, max: 10_000_000 }),
    });
    fc.assert(
      fc.property(fc.array(row, { maxLength: 8 }), fc.array(row, { maxLength: 8 }), (a, b) => {
        const forward = carryoverDeltas(a, b);
        const backward = carryoverDeltas(b, a);
        expect(backward.map((d) => [d.kind, d.category, -d.deltaCents])).toEqual(forward.map((d) => [d.kind, d.category, d.deltaCents]));
        for (const delta of forward) expect(delta.deltaCents).not.toBe(0);
      }),
      { numRuns: 50 },
    );
  });
});

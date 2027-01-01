import { describe, expect, it } from "vitest";
import { readMcpResource, WORKSPACE_GUIDE_URI } from "../../src/mcp/core/resources.js";
import { applyOperations, parseOperations, SETTABLE_FIELDS } from "../../src/workspace/patch.js";
import { runProperty } from "../helpers/property-harness.js";

const BASE = { taxYear: 2025, filingStatus: "single", state: "NC", roundingMode: "wholeDollar" };

describe("workspace_patch op set on empty/absent collections", () => {
  it("allows op set with an array of records when the collection is empty or absent, matching add validation", () => {
    const cases = [
      {
        collection: "ssa1099s",
        records: [{ box5NetBenefitsCents: 1_200_000, box6FederalTaxWithheldCents: 100_000, recipient: "primary" }],
      },
      {
        collection: "scheduleCBusinesses",
        records: [{ id: "biz-1", businessName: "Consulting", owner: "primary", grossReceiptsCents: 5_000_000 }],
      },
      {
        collection: "passiveActivities",
        records: [{ id: "pa-1", name: "Rental A", currentNetIncomeLossCents: -250_000, activeRentalParticipation: true }],
      },
      {
        collection: "form1099SAs",
        records: [{ id: "sa-1", payer: "HSA Bank", box1GrossDistributionCents: 120_000, box3DistributionCode: "1" }],
      },
    ] as const;

    runProperty({
      name: "set on empty or absent object collection writes records identically to add",
      runs: 24,
      baseSeed: 0x2025_0002,
      generate: (rng) => ({ entry: rng.pick(cases), initiallyEmptyArray: rng.bool() }),
      check: ({ entry, initiallyEmptyArray }) => {
        const start: Record<string, unknown> = initiallyEmptyArray ? { ...BASE, [entry.collection]: [] } : { ...BASE };
        const parsedSet = parseOperations([{ op: "set", field: entry.collection, value: entry.records }]);
        expect(parsedSet.ok).toBe(true);
        if (!parsedSet.ok) return;
        const appliedSet = applyOperations(start, parsedSet.operations);
        expect(appliedSet.ok).toBe(true);

        const parsedAdd = parseOperations(entry.records.map((record) => ({ op: "add", collection: entry.collection, record })));
        expect(parsedAdd.ok).toBe(true);
        if (!parsedAdd.ok || !appliedSet.ok) return;
        const appliedAdd = applyOperations(start, parsedAdd.operations);
        expect(appliedAdd.ok).toBe(true);
        if (!appliedAdd.ok) return;

        expect(appliedSet.input[entry.collection]).toEqual(appliedAdd.input[entry.collection]);
        expect(SETTABLE_FIELDS.includes(entry.collection)).toBe(false);
      },
    });
  });

  it("rejects op set when the collection already has records without overwriting them, using the helpful collection message", () => {
    const populated: Record<string, unknown> = {
      ...BASE,
      scheduleCBusinesses: [{ id: "biz-1", businessName: "Existing", owner: "primary", grossReceiptsCents: 100_000 }],
      ssa1099s: [{ box5NetBenefitsCents: 500_000, box6FederalTaxWithheldCents: 0 }],
    };

    for (const [col, replacement] of [
      ["scheduleCBusinesses", [{ id: "biz-2", businessName: "New", owner: "primary", grossReceiptsCents: 200_000 }]],
      ["scheduleCBusinesses", []],
      ["ssa1099s", [{ box5NetBenefitsCents: 900_000, box6FederalTaxWithheldCents: 0 }]],
    ] as const) {
      const parsed = parseOperations([{ op: "set", field: col, value: replacement }]);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const applied = applyOperations(populated, parsed.operations);
      expect(applied.ok).toBe(false);
      if (applied.ok) continue;
      const msg = applied.issues.map((i) => i.message).join(" ");
      expect(msg).toContain("collection");
      expect(msg).toContain("add");
      expect(msg).toContain("record");
      expect(msg).toContain(col);
    }
  });

  it("enforces add-equivalent validation on op set: rejects non-array values, non-object elements, duplicate ids, and primitive collections", () => {
    const nonArray = parseOperations([{ op: "set", field: "scheduleCBusinesses", value: { id: "biz-1" } }]);
    expect(nonArray.ok).toBe(true);
    if (nonArray.ok) {
      const applied = applyOperations(BASE, nonArray.operations);
      expect(applied.ok).toBe(false);
      if (!applied.ok) expect(applied.issues[0]?.message ?? "").toContain("collection");
    }

    const nonObjectElement = parseOperations([{ op: "set", field: "scheduleCBusinesses", value: ["not-an-object"] }]);
    expect(nonObjectElement.ok).toBe(true);
    if (nonObjectElement.ok) {
      const applied = applyOperations(BASE, nonObjectElement.operations);
      expect(applied.ok).toBe(false);
      if (!applied.ok) expect(applied.issues[0]?.path).toBe("operations.0.value.0");
    }

    const dupIds = parseOperations([
      {
        op: "set",
        field: "scheduleCBusinesses",
        value: [
          { id: "dup", name: "A", owner: "primary" },
          { id: "dup", name: "B", owner: "primary" },
        ],
      },
    ]);
    expect(dupIds.ok).toBe(true);
    if (dupIds.ok) {
      const applied = applyOperations(BASE, dupIds.operations);
      expect(applied.ok).toBe(false);
      if (!applied.ok) {
        expect(applied.issues[0]?.path).toBe("operations.0.value.1.id");
        expect(applied.issues[0]?.message).toContain("already exists");
      }
    }

    const primitiveSet = parseOperations([{ op: "set", field: "reviewedWarnings", value: ["WARN"] }]);
    expect(primitiveSet.ok).toBe(true);
    if (primitiveSet.ok) {
      const onEmpty = applyOperations(BASE, primitiveSet.operations);
      expect(onEmpty.ok && onEmpty.input.reviewedWarnings).toEqual(["WARN"]);
      const onFilled = applyOperations({ ...BASE, reviewedWarnings: ["EXISTING"] }, primitiveSet.operations);
      expect(onFilled.ok).toBe(false);
      if (!onFilled.ok) expect(onFilled.issues[0]?.message).toContain("already has 1 value(s)");
    }
  });

  it("preserves object replacement and null clearing for op set on foreignAssets while supporting array set when empty", () => {
    const withExisting = { ...BASE, foreignAssets: { assets: [{ id: "fa-1", description: "Account 1", maxValueCents: 1_000_000 }] } };
    const replaceObj = parseOperations([
      { op: "set", field: "foreignAssets", value: { assets: [{ id: "fa-2", description: "Account 2", maxValueCents: 2_000_000 }] } },
    ]);
    expect(replaceObj.ok).toBe(true);
    if (replaceObj.ok) {
      const applied = applyOperations(withExisting, replaceObj.operations);
      expect(applied.ok).toBe(true);
      if (applied.ok) {
        const fa = applied.input.foreignAssets as { assets: Array<{ id: string }> };
        expect(fa.assets).toHaveLength(1);
        expect(fa.assets[0]?.id).toBe("fa-2");
      }
    }

    const clearObj = parseOperations([{ op: "set", field: "foreignAssets", value: null }]);
    expect(clearObj.ok).toBe(true);
    if (clearObj.ok) {
      const applied = applyOperations(withExisting, clearObj.operations);
      expect(applied.ok).toBe(true);
      if (applied.ok) expect(applied.input.foreignAssets).toBeUndefined();
    }

    const setArrayOnNonEmpty = parseOperations([
      { op: "set", field: "foreignAssets", value: [{ id: "fa-3", description: "Account 3", maxValueCents: 500_000 }] },
    ]);
    expect(setArrayOnNonEmpty.ok).toBe(true);
    if (setArrayOnNonEmpty.ok) {
      const applied = applyOperations(withExisting, setArrayOnNonEmpty.operations);
      expect(applied.ok).toBe(false);
    }
  });

  it("matches an independent first-duplicate oracle across unique, repeated, empty, prototype-name, and non-string ids", () => {
    const firstDuplicateIndex = (records: readonly Record<string, unknown>[]): number =>
      records.findIndex((record, idx) => typeof record.id === "string" && records.slice(0, idx).some((prev) => prev.id === record.id));

    const specialStringIds = ["", "__proto__", "constructor", "toString", "valueOf", "hasOwnProperty"] as const;
    const regularStringIds = ["id-0", "id-1", "id-2", "id-3", "id-4", "id-5"] as const;
    const nonStringIds: readonly unknown[] = [null, 0, 42, true, false];

    runProperty({
      name: "set collection duplicate-id detection matches independent first-duplicate oracle",
      runs: 80,
      baseSeed: 0x2026_0412,
      generate: (rng) => {
        const len = rng.int(0, 20);
        const uniqueOnly = rng.bool(0.35);
        const records: Array<Record<string, unknown>> = [];
        const availableStrings = rng.shuffle([...specialStringIds, ...regularStringIds]);
        let nextUnique = 0;

        for (let i = 0; i < len; i += 1) {
          const kind = rng.int(0, 9);
          if (kind <= 1) {
            records.push({ seq: i });
          } else if (kind === 2) {
            records.push({ id: rng.pick(nonStringIds), seq: i });
          } else if (uniqueOnly) {
            const id = nextUnique < availableStrings.length ? availableStrings[nextUnique++]! : `unique-${i}`;
            records.push({ id, seq: i });
          } else if (kind <= 5) {
            records.push({ id: rng.pick(specialStringIds), seq: i });
          } else {
            records.push({ id: rng.pick(regularStringIds), seq: i });
          }
        }
        return records;
      },
      check: (records) => {
        const parsed = parseOperations([{ op: "set", field: "scheduleCBusinesses", value: records }]);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const applied = applyOperations(BASE, parsed.operations);
        const expectedDupIdx = firstDuplicateIndex(records);

        if (expectedDupIdx === -1) {
          expect(applied.ok).toBe(true);
          if (!applied.ok) return;
          expect(applied.input.scheduleCBusinesses).toEqual(records);
          return;
        }

        expect(applied.ok).toBe(false);
        if (applied.ok) return;
        expect(applied.issues[0]?.path).toBe(`operations.0.value.${expectedDupIdx}.id`);
        expect(applied.issues[0]?.message).toBe("A record with that id already exists in this collection.");
      },
    });
  });

  it("handles 30,000 records within the 512 KiB MCP payload cap quickly and rejects a duplicate on the final item", () => {
    const count = 30_000;
    const records = Array.from({ length: count }, (_, idx) => ({ id: String(idx) }));
    const rawOps = [{ op: "set", field: "scheduleCBusinesses", value: records }];
    expect(Buffer.byteLength(JSON.stringify(rawOps), "utf8")).toBeLessThanOrEqual(512 * 1024);

    const parsedUnique = parseOperations(rawOps);
    expect(parsedUnique.ok).toBe(true);
    if (!parsedUnique.ok) return;

    const startUnique = performance.now();
    const appliedUnique = applyOperations(BASE, parsedUnique.operations);
    const elapsedUniqueMs = performance.now() - startUnique;

    expect(appliedUnique.ok).toBe(true);
    if (!appliedUnique.ok) return;
    expect(appliedUnique.input.scheduleCBusinesses).toHaveLength(count);
    expect(elapsedUniqueMs).toBeLessThan(1_000);

    const withFinalDuplicate = [...records.slice(0, -1), { id: "0" }];
    const parsedDup = parseOperations([{ op: "set", field: "scheduleCBusinesses", value: withFinalDuplicate }]);
    expect(parsedDup.ok).toBe(true);
    if (!parsedDup.ok) return;

    const startDup = performance.now();
    const appliedDup = applyOperations(BASE, parsedDup.operations);
    const elapsedDupMs = performance.now() - startDup;

    expect(appliedDup.ok).toBe(false);
    if (appliedDup.ok) return;
    expect(appliedDup.issues[0]?.path).toBe(`operations.0.value.${count - 1}.id`);
    expect(appliedDup.issues[0]?.message).toBe("A record with that id already exists in this collection.");
    expect(elapsedDupMs).toBeLessThan(1_000);
  });

  it("documents in taxharness://guides/workspace that add/update/remove apply to every collection", () => {
    const guide = readMcpResource(WORKSPACE_GUIDE_URI, true);
    expect(guide.ok).toBe(true);
    if (!guide.ok) return;
    expect(guide.content.text).toContain("`add`/`update`/`remove` apply to every collection");
  });
});

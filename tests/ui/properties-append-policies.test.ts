import { expect, it } from "vitest";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { newAppendFiles } from "../../src/ui/upload/append-files.js";

it("filters renamed mortgage statements before aggregation while keeping equal-size new documents", async () => {
  for (const name of ["1098", "property-tax"]) {
    const original = new File(["abc"], name);
    const renamed = new File(["abc"], "copy.pdf");
    const fresh = new File(["def"], "other.pdf");
    expect(await newAppendFiles([original], [renamed, fresh, renamed])).toEqual([fresh]);
  }
});

it("recognizes a duplicate at every importable size so appending it twice cannot double count", async () => {
  const mib = 1024 * 1024;
  for (const megabytes of [1, 21, 64]) {
    const bytes = new Uint8Array(megabytes * mib).fill(7);
    const changed = bytes.slice();
    changed[changed.length - 1] = 8;
    const fresh = new File([changed], "fresh.pdf");
    expect(await newAppendFiles([new File([bytes], "scan.pdf")], [new File([bytes], "copy.pdf"), fresh])).toEqual([fresh]);
  }
}, 30_000);

it("passes an over-limit file to the importer without reading it", async () => {
  const oversized = new File([new Uint8Array(64 * 1024 * 1024 + 1)], "huge.pdf");
  Object.defineProperty(oversized, "arrayBuffer", { value: () => Promise.reject(new Error("read")) });
  expect(await newAppendFiles([oversized], [oversized])).toEqual([oversized]);
}, 30_000);

it("uses one family benchmark for overlapping policies and defers shared allocations", () => {
  for (const sharedPolicyAllocation of [true, false]) {
    const first = { enrollmentPremiumsCents: 42000, slcspCents: 70000, aptcCents: 21000 };
    const second = { enrollmentPremiumsCents: 31000, slcspCents: 70000, aptcCents: 18000 };
    const base = {
      taxInput: { taxYear: 2025 as const, form8962: { familySize: 2, months: [first] } },
      audit: [],
      importWarnings: [],
      totalCostUsd: 0,
    };
    const batch = {
      taxInput: { taxYear: 2025 as const, form8962: { familySize: 2, months: [second], sharedPolicyAllocation } },
      files: [new File(["b"], "second.pdf")],
    };
    const merged = mergeIngestBatch(base, batch);
    expect(merged.taxInput.form8962?.months).toEqual([
      sharedPolicyAllocation ? first : { enrollmentPremiumsCents: 73000, slcspCents: 70000, aptcCents: 39000 },
    ]);
    expect(merged.importWarnings).toHaveLength(1);
    expect(mergeIngestBatch(merged, batch).stats.changed).toBe(false);
  }
});

it("counts withholding once whether the first Schedule A arrives with the W-2 or later", () => {
  const w2 = {
    id: "w",
    owner: "primary" as const,
    employer: "Example",
    box1WagesCents: 5000000,
    box2FedWithheldCents: 500000,
    box17StateWithheldCents: 160000,
  };
  for (const scheduleA of [undefined, { stateAndLocalTaxesCents: 160000, realEstateTaxesCents: 110000 }]) {
    const merged = mergeIngestBatch(
      { taxInput: { taxYear: 2025, w2s: [w2], scheduleA }, audit: [], importWarnings: [], totalCostUsd: 0 },
      { taxInput: { taxYear: 2025, w2s: [w2], scheduleA: { stateAndLocalTaxesCents: 160000, realEstateTaxesCents: 230000 } } },
    );
    expect(merged.taxInput.scheduleA?.stateAndLocalTaxesCents).toBe(160000);
    expect(merged.taxInput.scheduleA?.realEstateTaxesCents).toBe(scheduleA ? 340000 : 230000);
  }
});

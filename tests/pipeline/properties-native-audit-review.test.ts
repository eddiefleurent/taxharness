import * as fc from "fast-check";
import { expect, it } from "vitest";
import { diffNativePages, NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { structuredLotKey } from "../../src/pipeline/dedupe-lots.js";
import { createNativeRecordSinks } from "../../src/pipeline/ingest-records.js";
import { mapNativeSpecialForms } from "../../src/pipeline/native-pdf/native-special-forms.js";
import { assemblePostExtractionRecords, createNativeAssemblyMeta } from "../../src/pipeline/post-extract-assembly.js";
import { mergeScheduleK1Records } from "../../src/pipeline/schedule-k1-merge.js";
import { type CapitalLot, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";

const serial = fc.integer({ min: 0, max: 9_999_999 }).map((n) => String(n).padStart(7, "0"));
const dollars = fc.integer({ min: 1, max: 900_000 });

function k1Page(row: Record<string, unknown>) {
  return normalizePageToCents(
    NativePageExtractionSchema.parse({
      pageKind: "tax_form",
      taxYear: 2025,
      legibility: "clear",
      scheduleK1s: [{ k1Form: "1065", payerOrEmployerName: "Example Partners", ...row }],
    }),
  ).page;
}

function reconcileK1s(rows: readonly Record<string, unknown>[]) {
  return assemblePostExtractionRecords({
    sinks: createNativeRecordSinks(),
    capitalLots: [],
    educationHealth: [],
    specialForms: rows.map((row, index) => mapNativeSpecialForms(k1Page(row), { documentIndex: index + 1, pageIndex: 0 })),
    scheduleCOwner: "primary",
    meta: createNativeAssemblyMeta(),
  }).reconciled.scheduleK1s;
}

async function submit(state: string | undefined, documents: unknown[]) {
  const res = await dispatchLocalSubmitExtraction({ taxYear: 2025, filingStatus: "single", ...(state ? { state } : {}), documents });
  expect(res.isError).toBeUndefined();
  return { draft: TaxReturnInputSchema.parse(res.structuredContent?.draft), text: JSON.stringify(res.structuredContent) };
}

it("applies the household poverty-line region to MCP submissions and flags an unknown home state", async () => {
  for (const [state, region] of [
    ["AK", "alaska"],
    ["HI", "hawaii"],
    ["NC", "contiguous"],
    [undefined, "contiguous"],
  ] as const) {
    const { draft, text } = await submit(state, [
      { form1095As: [{ annualEnrollmentPremium: "6000.00", annualSlcsp: "6500.00", annualAptc: "1200.00" }] },
    ]);
    expect(draft.form8962?.region).toBe(region);
    expect(text.includes("No home state was set")).toBe(state === undefined);
  }
});

it("does not assume payment type or licensing when an engine-format 1099-LTC omits them", async () => {
  const record = { grossBenefitsReceivedCents: 1_800_000, illnessStatus: "terminally_ill" };
  const omitted = await submit("NC", [{ kind: "1099_ltc", records: [record] }]);
  expect(omitted.draft.acceleratedDeathBenefits).toMatchObject({ isPerDiem: false, viaticalSettlementProviderLicensed: false });
  const stated = { isPerDiem: true, viaticalSettlementProviderLicensed: true };
  const explicit = await submit("NC", [{ kind: "1099_ltc", records: [{ ...record, ...stated }] }]);
  expect(explicit.draft.acceleratedDeathBenefits).toMatchObject(stated);
});

it("reads any EIN punctuation alike and never rejects the page over an unreadable EIN", () => {
  fc.assert(
    fc.property(serial, dollars, (n, amount) => {
      const row = { k1Interest: String(amount) };
      const dashed = k1Page({ ...row, ein: `12-${n}` });
      const plain = k1Page({ ...row, ein: `12${n}` });
      expect(plain.scheduleK1s?.[0]?.ein).toBe(`12-${n}`);
      expect(diffNativePages(dashed, plain)).toEqual([]);
      expect(diffNativePages(dashed, k1Page(row))).toEqual([]);
      for (const ein of [`**-***${n.slice(-4)}`, "APPLIED FOR", ""]) {
        const page = k1Page({ ...row, ein });
        expect(page.scheduleK1s?.[0]?.k1InterestCents).toBe(amount * 100);
        expect(page.scheduleK1s?.[0]?.ein ?? null).toBeNull();
      }
    }),
  );
});

it("uses the entity EIN to drop repeated K-1s and to match corrected K-1s", () => {
  fc.assert(
    fc.property(fc.uniqueArray(fc.integer({ min: 1000, max: 9999 }), { minLength: 2, maxLength: 2 }), dollars, ([a, b], amount) => {
      const first = { ein: `12-345${a}`, k1Interest: String(amount) };
      const second = { ein: `12-345${b}`, k1Interest: String(amount) };
      expect(reconcileK1s([first, first])).toHaveLength(1);
      expect(reconcileK1s([first, second])).toHaveLength(2);
      const corrected = { ...first, k1Interest: String(amount + 1), corrected: true };
      const kept = reconcileK1s([first, second, corrected]);
      expect(kept.map((k1) => [k1.ein, k1.amounts.interestCents]).sort()).toEqual(
        [
          [first.ein, (amount + 1) * 100],
          [second.ein, amount * 100],
        ].sort(),
      );
    }),
  );
});

it("recognizes a K-1 saved with only the EIN's last four digits when it is imported again", () => {
  fc.assert(
    fc.property(serial, dollars, (n, amount) => {
      const base = { id: "k1", entityName: "Example Partners", form: "1065", interestCents: amount * 100 };
      const saved = { ...base, accountLast4: n.slice(-4) };
      expect(
        mergeScheduleK1Records<{ id: string; ein?: string; accountLast4?: string }>([saved], [{ ...base, ein: `12-${n}` }]).added,
      ).toBe(0);
      expect(
        mergeScheduleK1Records<{ id: string; ein?: string; accountLast4?: string }>(
          [{ ...base, ein: `12${n}` }],
          [{ ...base, ein: `12-${n}` }],
        ).added,
      ).toBe(0);
    }),
  );
});

it("treats an unlabeled sale as the primary filer without merging spouse or joint sales", () => {
  const lot: CapitalLot = {
    id: "sale",
    source: "1099-b",
    broker: "Example Broker",
    description: "Shares",
    term: "short",
    covered: true,
    proceedsCents: 5_000,
    costBasisCents: 1_000,
    washSaleDisallowedCents: 0,
  };
  expect(structuredLotKey({ ...lot, owner: "primary" })).toBe(structuredLotKey(lot));
  const owners = ["primary", "spouse", "joint"] as const;
  expect(new Set(owners.map((owner) => structuredLotKey({ ...lot, owner }))).size).toBe(owners.length);
});

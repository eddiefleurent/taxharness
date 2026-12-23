import { describe, expect, it } from "vitest";
import { parseNativeTranscription, readNativePdf, resolveNativePdfModels } from "../../src/ai/native-pdf/native-pdf.js";
import { diffNativePages, mergeAgreedRows, partitionAgreedRows, pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { runProperty } from "../helpers/property-harness.js";

const models = resolveNativePdfModels();
const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
const bank = { payerOrEmployerName: "Synthetic Bank", accountLast4: "4321" };
const employer = { payerOrEmployerName: "Agreed Employer Zed", employeeName: "Agreed Person Zed", box1Wages: "5150.94" };
const retirement = { payerOrEmployerName: "Synthetic Plan", accountLast4: "1111", box1GrossDistribution: "10000.00" };

const page = (wire: object) => parseNativeTranscription(JSON.stringify({ ...envelope, ...wire })).page;
const dollars = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

describe("explicit zero is a reading, not an omission", () => {
  it("always disputes an explicit 0.00 against a non-zero amount on the same field, in either order", () => {
    runProperty({
      name: "explicit zero contradicts non-zero",
      runs: 60,
      baseSeed: 0x2e40,
      generate: (rng) => ({ cents: rng.int(1, 9_999_999), extra: rng.int(1, 9_999) }),
      check: ({ cents, extra }) => {
        const zero = page({ form1099Ints: [{ ...bank, box1Interest: "0.00" }] });
        const nonZero = page({ form1099Ints: [{ ...bank, box1Interest: dollars(cents) }] });
        expect(diffNativePages(zero, nonZero)).toEqual(["form1099Ints (printed amounts)"]);
        expect(diffNativePages(nonZero, zero)).toEqual(["form1099Ints (printed amounts)"]);
        const richer = page({ form1099Ints: [{ ...bank, box1Interest: dollars(cents), box4FedWithheld: dollars(extra) }] });
        const zeroedWithholding = page({ form1099Ints: [{ ...bank, box1Interest: dollars(cents), box4FedWithheld: "0.00" }] });
        expect(diffNativePages(richer, zeroedWithholding)).toEqual(["form1099Ints (printed amounts)"]);
      },
    });
  });

  it("disputes omitted nonzero withholding in either direction", () => {
    runProperty({
      name: "nonzero omission",
      runs: 40,
      baseSeed: 0x2e41,
      generate: (rng) => ({ cents: rng.int(1, 9_999_999), extra: rng.int(1, 9_999) }),
      check: ({ cents, extra }) => {
        const rich = page({ form1099Ints: [{ ...bank, box1Interest: dollars(cents), box4FedWithheld: dollars(extra) }] });
        const omitted = page({ form1099Ints: [{ ...bank, box1Interest: dollars(cents) }] });
        expect(diffNativePages(rich, omitted)).toEqual(["form1099Ints (printed amounts)"]);
        expect(diffNativePages(omitted, rich)).toEqual(["form1099Ints (printed amounts)"]);
      },
    });
  });

  it("never collapses 1099-R taxable amount 0.00 and omitted, nor basis 0.00 and omitted", () => {
    runProperty({
      name: "zero-significant fields",
      runs: 40,
      baseSeed: 0x2e42,
      generate: (rng) => ({ gross: rng.int(1, 9_999_999) }),
      check: ({ gross }) => {
        const row = { ...retirement, box1GrossDistribution: dollars(gross) };
        const explicit = page({ form1099Rs: [{ ...row, box2aTaxableAmount: "0.00" }] });
        const omitted = page({ form1099Rs: [row] });
        expect(diffNativePages(explicit, omitted)).toEqual(["form1099Rs (printed amounts)"]);
        expect(diffNativePages(omitted, explicit)).toEqual(["form1099Rs (printed amounts)"]);
        const lot = { source: "1099-b", term: "long", proceeds: dollars(gross), ...bank };
        const zeroBasis = page({ capitalLots: [{ ...lot, basis: "0.00" }] });
        const noBasis = page({ capitalLots: [lot] });
        expect(diffNativePages(zeroBasis, noBasis)).toEqual(["capitalLots (printed amounts)"]);
        expect(diffNativePages(noBasis, zeroBasis)).toEqual(["capitalLots (printed amounts)"]);
      },
    });
  });
});

describe("partial-read subsets keep tax-relevant identity", () => {
  const richInt = { ...bank, box1Interest: "12.50", box4FedWithheld: "3.00" };
  const partialInt = { payerOrEmployerName: bank.payerOrEmployerName, box1Interest: "12.50", box4FedWithheld: "3.00" };
  const lotBase = { source: "1099-b", ...bank, proceeds: "100.00", basis: "40.00", gainLoss: "60.00" };
  const conflicts: Array<[string, object, object, string]> = [
    ["corrected", { form1099Ints: [{ ...richInt, corrected: true }] }, { form1099Ints: [partialInt] }, "form1099Ints"],
    ["voided", { form1099Ints: [{ ...richInt }] }, { form1099Ints: [{ ...partialInt, voided: true }] }, "form1099Ints"],
    [
      "ownerHint",
      { form1099Ints: [{ ...richInt, ownerHint: "primary" }] },
      { form1099Ints: [{ ...partialInt, ownerHint: "spouse" }] },
      "form1099Ints",
    ],
    [
      "W-2 box12 code",
      { w2s: [{ ...employer, box12: [{ code: "D", amount: "100.00" }], box2FedWithheld: "10.00" }] },
      { w2s: [{ ...employer, box12: [{ code: "E", amount: "100.00" }] }] },
      "w2s",
    ],
    [
      "1099-R distribution code",
      { form1099Rs: [{ ...retirement, box7DistributionCode: "7", box4FedWithheld: "5.00" }] },
      { form1099Rs: [{ ...retirement, box7DistributionCode: "1" }] },
      "form1099Rs",
    ],
    [
      "lot dateAcquired",
      { capitalLots: [{ ...lotBase, term: "long", dateAcquired: "2020-01-02", washSale: "1.00" }] },
      { capitalLots: [{ ...lotBase, term: "long", dateAcquired: "2021-01-02" }] },
      "capitalLots",
    ],
    [
      "lot term",
      { capitalLots: [{ ...lotBase, term: "long", washSale: "1.00" }] },
      { capitalLots: [{ ...lotBase, term: "short" }] },
      "capitalLots",
    ],
  ];

  it.each(conflicts)("disputes a richer read whose %s conflicts with the partial read", (_name, rich, partial, key) => {
    const verdict = diffNativePages(page(rich), page(partial));
    expect(verdict.length).toBeGreaterThan(0);
    expect(verdict[0]).toMatch(new RegExp(`^${key} \\(`));
    expect(diffNativePages(page(partial), page(rich)).length).toBeGreaterThan(0);
  });

  it("accepts matching correction flags and disputes an unconfirmed owner", () => {
    expect(
      diffNativePages(
        page({ form1099Ints: [{ ...richInt, corrected: true }] }),
        page({ form1099Ints: [{ ...partialInt, corrected: true }] }),
      ),
    ).toEqual([]);
    expect(
      diffNativePages(
        page({ form1099Ints: [{ ...richInt, ownerHint: "primary" }] }),
        page({ form1099Ints: [{ ...partialInt, ownerHint: "unknown" }] }),
      ),
    ).toEqual(["form1099Ints (printed fields)"]);
  });
});

describe("a failed patch never mutates agreed records", () => {
  type Reply = object | string;
  async function run(judge: Reply[]) {
    const agreed = { ...envelope, w2s: [employer], form1099Gs: [{ ...bank, box1Unemployment: "900.00" }] };
    const a = { ...agreed, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const b = { ...agreed, form1099Ints: [{ ...bank, box1Interest: "21.50" }] };
    let judged = 0;
    const fetchImpl: typeof fetch = async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      const reply =
        body.model === models.extractorA ? a : body.model === models.extractorB ? b : judge[Math.min(judged++, judge.length - 1)]!;
      return Response.json({
        choices: [{ finish_reason: "stop", message: { content: typeof reply === "string" ? reply : JSON.stringify(reply) } }],
        usage: { cost: 0.001 },
      });
    };
    const config = { apiKey: "stub", fetchImpl };
    const read = await readNativePdf({
      pdfUrl: "data:application/pdf;base64,AAAA",
      image: null,
      context: { taxYear: 2025, pageNumber: 1, totalPages: 1 },
      models,
      extractor: config,
      decisions: config,
      telemetry: [],
    });
    return { read, expected: page(agreed) };
  }

  const rewrite = {
    ...envelope,
    w2s: [{ ...employer, box1Wages: "1.00" }],
    form1099Gs: [{ ...bank, box1Unemployment: "1.00" }],
    form1099Ints: [{ ...bank, box1Interest: "13.00" }],
  };

  it("keeps w2s and form1099Gs byte-identical when the patch is malformed, tampered, or the fallback rewrites the whole page", async () => {
    const tamper = { form1099Ints: [{ ...bank, box1Interest: "12.50" }], w2s: [{ ...employer, box1Wages: "1.00" }] };
    for (const bad of ["{not json", tamper, {}, { w2s: [employer] }, { form1099Ints: [{ box1Interest: "1.234" }] }]) {
      const { read, expected } = await run([bad, rewrite]);
      expect(read.page?.w2s).toEqual(expected.w2s);
      expect(read.page?.form1099Gs).toEqual(expected.form1099Gs);
      expect(read.page?.form1099Ints).toBeUndefined();
      expect(read.page?.legibility).toBe("illegible");
    }
  });

  it("never falls back to a whole-page rewrite when the fallback judge is also unusable", async () => {
    const { read, expected } = await run(["{not json"]);
    expect(read.page).toEqual({ ...expected, legibility: "illegible" });
    expect(read.disputes).toEqual(["form1099Ints (printed amounts)"]);
  });
});

describe("routing flags and summary evidence in native PDF diff", () => {
  const lotBase = { source: "1099-b", term: "long", ...bank, proceeds: "100.00", basis: "40.00", gainLoss: "60.00" };
  const intBase = { ...bank, box1Interest: "12.50" };
  const divBase = { ...bank, box1aOrdinaryDividends: "25.00" };

  it("disputes reportedOn1099B mismatches in both orders and accepts matching values", () => {
    const cases: Array<[object, object]> = [
      [
        { ...lotBase, reportedOn1099B: true },
        { ...lotBase, reportedOn1099B: false },
      ],
      [{ ...lotBase, reportedOn1099B: false }, lotBase],
      [{ ...lotBase, reportedOn1099B: true }, lotBase],
    ];
    for (const [left, right] of cases) {
      expect(diffNativePages(page({ capitalLots: [left] }), page({ capitalLots: [right] }))).toEqual(["capitalLots (printed fields)"]);
      expect(diffNativePages(page({ capitalLots: [right] }), page({ capitalLots: [left] }))).toEqual(["capitalLots (printed fields)"]);
    }
    expect(
      diffNativePages(
        page({ capitalLots: [{ ...lotBase, reportedOn1099B: false }] }),
        page({ capitalLots: [{ ...lotBase, reportedOn1099B: false }] }),
      ),
    ).toEqual([]);
    expect(diffNativePages(page({ capitalLots: [lotBase] }), page({ capitalLots: [lotBase] }))).toEqual([]);
  });

  it("disputes isSummary mismatches in both orders and accepts matching values", () => {
    const cases: Array<[object, object]> = [
      [
        { ...intBase, isSummary: true },
        { ...intBase, isSummary: false },
      ],
      [{ ...intBase, isSummary: true }, intBase],
      [{ ...intBase, isSummary: false }, intBase],
      [
        { ...intBase, isSummary: false, copyLabel: "Combined Summary" },
        { ...intBase, copyLabel: "Combined Summary" },
      ],
    ];
    for (const [left, right] of cases) {
      expect(diffNativePages(page({ form1099Ints: [left] }), page({ form1099Ints: [right] }))).toEqual(["form1099Ints (printed fields)"]);
      expect(diffNativePages(page({ form1099Ints: [right] }), page({ form1099Ints: [left] }))).toEqual(["form1099Ints (printed fields)"]);
    }
    expect(diffNativePages(page({ form1099Divs: [{ ...divBase, isSummary: true }] }), page({ form1099Divs: [divBase] }))).toEqual([
      "form1099Divs (printed fields)",
    ]);
    expect(
      diffNativePages(page({ form1099Ints: [{ ...intBase, isSummary: true }] }), page({ form1099Ints: [{ ...intBase, isSummary: true }] })),
    ).toEqual([]);
  });

  it("disputes conflicting copyLabel and one-sided summary copyLabel in both orders while keeping one-sided W-2 copyLabel agreement", () => {
    expect(
      diffNativePages(page({ w2s: [{ ...employer, copyLabel: "Copy B" }] }), page({ w2s: [{ ...employer, copyLabel: "Copy C" }] })),
    ).toEqual(["w2s (printed fields)"]);
    expect(
      diffNativePages(page({ w2s: [{ ...employer, copyLabel: "Copy C" }] }), page({ w2s: [{ ...employer, copyLabel: "Copy B" }] })),
    ).toEqual(["w2s (printed fields)"]);

    for (const label of ["Total", "Combined Summary", "Consolidated Summary", "All Accounts Summary"]) {
      const labeled = page({ form1099Ints: [{ ...intBase, copyLabel: label }] });
      const plain = page({ form1099Ints: [intBase] });
      expect(diffNativePages(labeled, plain)).toEqual(["form1099Ints (printed fields)"]);
      expect(diffNativePages(plain, labeled)).toEqual(["form1099Ints (printed fields)"]);
    }

    const withLabel = page({ w2s: [{ ...employer, copyLabel: "Copy B" }] });
    const withoutLabel = page({ w2s: [employer] });
    expect(diffNativePages(withLabel, withoutLabel)).toEqual([]);
    expect(diffNativePages(withoutLabel, withLabel)).toEqual([]);
    expect(pickAgreedNativeRead(withLabel, withoutLabel).page.w2s?.[0]?.copyLabel).toBe("Copy B");
    expect(pickAgreedNativeRead(withoutLabel, withLabel).page.w2s?.[0]?.copyLabel).toBe("Copy B");
  });

  it("isolates a single disputed routing-flag row on a multi-row page and preserves the judge value", () => {
    const agreedLot = { ...lotBase, proceeds: "200.00", basis: "150.00", gainLoss: "50.00", reportedOn1099B: true };
    const a = page({ capitalLots: [agreedLot, { ...lotBase, reportedOn1099B: true }] });
    const b = page({ capitalLots: [agreedLot, { ...lotBase, reportedOn1099B: false }] });
    const partition = partitionAgreedRows("capitalLots", a, b);
    expect(partition.agreed).toHaveLength(1);
    expect(partition.disputedA).toEqual([1]);
    expect(partition.disputedB).toEqual([1]);
    const judged = page({ capitalLots: [{ ...lotBase, reportedOn1099B: false }] }).capitalLots ?? [];
    const merged = mergeAgreedRows(partition, judged);
    expect(merged).toHaveLength(2);
    expect(merged?.[0]).toMatchObject({ proceedsCents: 20000, reportedOn1099B: true });
    expect(merged?.[1]).toMatchObject({ proceedsCents: 10000, reportedOn1099B: false });
  });

  it("keeps excluded account-summary and subtotal labels out of summary evidence and preserves them on agreement", () => {
    for (const label of ["Account Summary", "Account Total", "Subtotal", "Sub-total"]) {
      const labeled = page({ form1099Ints: [{ ...intBase, copyLabel: label }] });
      const plain = page({ form1099Ints: [intBase] });
      expect(diffNativePages(labeled, plain)).toEqual([]);
      expect(diffNativePages(plain, labeled)).toEqual([]);
      expect(pickAgreedNativeRead(labeled, plain).page.form1099Ints?.[0]?.copyLabel).toBe(label);
      expect(pickAgreedNativeRead(plain, labeled).page.form1099Ints?.[0]?.copyLabel).toBe(label);
    }
    expect(
      diffNativePages(
        page({ form1099Ints: [{ ...intBase, isSummary: true, copyLabel: "Total" }] }),
        page({ form1099Ints: [{ ...intBase, isSummary: true, copyLabel: "Total" }] }),
      ),
    ).toEqual([]);
    expect(
      diffNativePages(
        page({ form1099Ints: [{ ...intBase, isSummary: false, copyLabel: "Total" }] }),
        page({ form1099Ints: [{ ...intBase, isSummary: false, copyLabel: "Total" }] }),
      ),
    ).toEqual([]);
  });

  it("produces symmetric verdicts matching an independent summary-evidence oracle across sampled flag and label pairs", () => {
    const labels: Array<{ text: string | undefined; summary: boolean }> = [
      { text: undefined, summary: false },
      { text: "Copy B", summary: false },
      { text: "Account Summary", summary: false },
      { text: "Account Total", summary: false },
      { text: "Subtotal", summary: false },
      { text: "Sub-total", summary: false },
      { text: "Total", summary: true },
      { text: "Combined Summary", summary: true },
      { text: "Consolidated Summary", summary: true },
      { text: "All Accounts Summary", summary: true },
    ];
    const flags: ReadonlyArray<boolean | undefined> = [undefined, false, true];
    runProperty({
      name: "native-pdf-routing-summary-flag-symmetry",
      runs: 80,
      baseSeed: 0x2110_0001,
      generate: (rng) => ({ flagA: rng.pick(flags), flagB: rng.pick(flags), labelA: rng.pick(labels), labelB: rng.pick(labels) }),
      check: ({ flagA, flagB, labelA, labelB }) => {
        const rowA = {
          ...intBase,
          ...(flagA === undefined ? {} : { isSummary: flagA }),
          ...(labelA.text === undefined ? {} : { copyLabel: labelA.text }),
        };
        const rowB = {
          ...intBase,
          ...(flagB === undefined ? {} : { isSummary: flagB }),
          ...(labelB.text === undefined ? {} : { copyLabel: labelB.text }),
        };
        const evidenceA = flagA === false ? false : flagA === true ? true : labelA.summary;
        const evidenceB = flagB === false ? false : flagB === true ? true : labelB.summary;
        const labelsConflict =
          labelA.text !== undefined && labelB.text !== undefined && labelA.text.trim().toUpperCase() !== labelB.text.trim().toUpperCase();
        const shouldDispute = flagA !== flagB || labelsConflict || evidenceA !== evidenceB;
        const expected = shouldDispute ? ["form1099Ints (printed fields)"] : [];
        expect(diffNativePages(page({ form1099Ints: [rowA] }), page({ form1099Ints: [rowB] }))).toEqual(expected);
        expect(diffNativePages(page({ form1099Ints: [rowB] }), page({ form1099Ints: [rowA] }))).toEqual(expected);
        if (!shouldDispute) {
          expect(pickAgreedNativeRead(page({ form1099Ints: [rowA] }), page({ form1099Ints: [rowB] })).page.form1099Ints).toEqual(
            pickAgreedNativeRead(page({ form1099Ints: [rowB] }), page({ form1099Ints: [rowA] })).page.form1099Ints,
          );
        }
      },
    });
    const reportedFlags: ReadonlyArray<boolean | undefined> = [undefined, false, true];
    runProperty({
      name: "native-pdf-reported-on-1099b-flag-symmetry",
      runs: 27,
      baseSeed: 0x2110_0002,
      generate: (rng) => ({ flagA: rng.pick(reportedFlags), flagB: rng.pick(reportedFlags) }),
      check: ({ flagA, flagB }) => {
        const rowA = { ...lotBase, ...(flagA === undefined ? {} : { reportedOn1099B: flagA }) };
        const rowB = { ...lotBase, ...(flagB === undefined ? {} : { reportedOn1099B: flagB }) };
        const expected = flagA !== flagB ? ["capitalLots (printed fields)"] : [];
        expect(diffNativePages(page({ capitalLots: [rowA] }), page({ capitalLots: [rowB] }))).toEqual(expected);
        expect(diffNativePages(page({ capitalLots: [rowB] }), page({ capitalLots: [rowA] }))).toEqual(expected);
      },
    });
  });
});

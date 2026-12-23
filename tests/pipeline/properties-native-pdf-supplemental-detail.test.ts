import { describe, expect, it } from "vitest";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { bank, dollars, envelope, models } from "../helpers/native-pdf-run.js";
import { runAsyncProperty } from "../helpers/property-harness.js";

const render = async (_docIndex: number, index: number) => btoa(String(index));
const triage = (profile: string) => ({ choice: "tax_data", confidence: 1, profile });
const dividends = (cents: number, extra: object = {}) => ({
  ...envelope,
  form1099Divs: [{ ...bank, box1aOrdinaryDividends: dollars(cents), ...extra }],
});
const interest = (cents: number) => ({ ...envelope, form1099Ints: [{ ...bank, box1Interest: dollars(cents) }] });
const bothSummaries = (cents: number, intExtra: object = {}, divExtra: object = {}) => ({
  ...envelope,
  form1099Ints: [{ ...bank, box1Interest: dollars(cents), ...intExtra }],
  form1099Divs: [{ ...bank, box1aOrdinaryDividends: dollars(cents), ...divExtra }],
});
const expectExtracted = async (pages: Parameters<typeof runPdf>[0]) => {
  const { result, calls } = await runPdf(pages, render);
  expect(extractionModels(calls, 0).sort()).toEqual([models.extractorA, models.extractorB].sort());
  expect(result.audit[0]).toMatchObject({ pageProfile: "supplemental_detail", detailGate: "supplemental_extracted" });
  expect(result.audit[0]?.skippedAsNoise).toBe(false);
  return result;
};
const extractionModels = (calls: { pageIndex: number; model: string }[], pageIndex: number) =>
  calls.filter((call) => call.pageIndex === pageIndex && call.model !== models.triage).map((call) => call.model);

describe("supplemental dividend and interest detail deferral", () => {
  it("skips the detail page with zero extraction calls when the same document yields a usable summary", async () => {
    await runAsyncProperty({
      name: "supplemental skipped behind summary",
      runs: 6,
      baseSeed: 0x5d7a,
      generate: (rng) => ({ cents: rng.int(1, 9_999_999), detailFirst: rng.bool(), details: rng.int(1, 2) }),
      check: async ({ cents, detailFirst, details }) => {
        const summary = { a: bothSummaries(cents), triage: triage("simple_1099") };
        const detail = { a: dividends(cents + 1), triage: triage("supplemental_detail") };
        const pages = detailFirst
          ? [...Array.from({ length: details }, () => detail), summary]
          : [summary, ...Array.from({ length: details }, () => detail)];
        const { result, calls } = await runPdf(pages, render);
        const detailIndices = pages.flatMap((p, i) => (p === detail ? [i] : []));
        for (const index of detailIndices) {
          expect(extractionModels(calls, index)).toEqual([]);
          expect(result.audit[index]).toMatchObject({
            pageProfile: "supplemental_detail",
            detailGate: "supplemental_skipped",
            skippedAsNoise: true,
            skipReason: "supplemental_detail",
            needsHumanReview: false,
          });
        }
        expect(result.pagesNeedingReview).toBe(0);
        const imported = [...result.taxInput.form1099Divs, ...result.taxInput.form1099Ints];
        expect(imported).toHaveLength(2);
      },
    });
  });

  it.each([
    ["standalone upload", []],
    ["failed summary page", [{ a: "not json", triage: triage("simple_1099") }]],
    ["voided summary", [{ a: dividends(500, { voided: true }), triage: triage("simple_1099") }]],
    ["illegible summary", [{ a: { ...dividends(500), legibility: "illegible" }, triage: triage("simple_1099") }]],
    ["brokerage-only sibling", [{ a: { ...envelope, capitalLots: [] }, triage: triage("brokerage_summary") }]],
  ] as const)("extracts the detail page with both readers on a %s", async (_name, siblings) => {
    const cents = 123_456;
    const { result, calls } = await runPdf([{ a: dividends(cents), triage: triage("supplemental_detail") }, ...siblings], render);
    expect(extractionModels(calls, 0).sort()).toEqual([models.extractorA, models.extractorB].sort());
    expect(result.audit[0]).toMatchObject({ pageProfile: "supplemental_detail", detailGate: "supplemental_extracted" });
    expect(result.audit[0]?.skippedAsNoise).toBe(false);
    expect(result.taxInput.form1099Divs.map((row) => row.box1aOrdinaryDividendsCents)).toContain(cents);
  });

  it("extracts when only an interest summary covers the document and no dividend summary does", async () => {
    const result = await expectExtracted([
      { a: dividends(123_456), triage: triage("supplemental_detail") },
      { a: interest(654_321), triage: triage("simple_1099") },
    ]);
    expect(result.taxInput.form1099Ints.map((row) => row.box1InterestCents)).toContain(654_321);
  });

  it("extracts when the only interest and dividend rows are identity-only zero rows", async () => {
    await expectExtracted([
      { a: dividends(123_456), triage: triage("supplemental_detail") },
      { a: bothSummaries(0), triage: triage("simple_1099") },
    ]);
  });

  it.each([
    ["multiple accounts", bothSummaries(222_222, { accountLast4: "4321" }, { accountLast4: "9999" })],
    ["multiple payers", bothSummaries(222_222, { payerOrEmployerName: "Synthetic Bank" }, { payerOrEmployerName: "Other Bank" })],
    ["missing account", bothSummaries(222_222, { accountLast4: undefined }, { accountLast4: undefined })],
    ["missing payer", bothSummaries(222_222, { payerOrEmployerName: undefined }, { payerOrEmployerName: undefined })],
  ] as const)("extracts with %s despite positive interest and dividend summaries", async (_name, summary) => {
    await expectExtracted([
      { a: dividends(123_456), triage: triage("supplemental_detail") },
      { a: summary, triage: triage("simple_1099") },
    ]);
  });

  it("reserves spend before extracting a deferred detail page and fails closed when refused", async () => {
    const gates: string[] = [];
    const { result, calls } = await runPdf(
      [{ a: dividends(777), triage: triage("supplemental_detail") }],
      render,
      undefined,
      async () => {
        gates.push("repair");
        throw new Error("ai_pass_cap_exceeded");
      },
      async () => {
        gates.push("page");
      },
    );
    expect(gates).toEqual(["page", "repair"]);
    expect(extractionModels(calls, 0)).toEqual([]);
    expect(result.audit[0]).toMatchObject({ outcome: "unresolved", needsHumanReview: true, skippedAsNoise: false });
    expect(result.pagesNeedingReview).toBe(1);
    expect(result.importWarnings.some((w) => /Page 1 .*spend check/.test(w.message))).toBe(true);
  });
});

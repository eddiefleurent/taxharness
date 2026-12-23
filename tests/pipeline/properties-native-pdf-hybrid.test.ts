import { describe, expect, it } from "vitest";
import { nativeReturnBudget } from "../../src/ai/native-pdf/native-pdf.js";
import { diffNativePages, pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { buildPatchJudgePrompt } from "../../src/ai/native-pdf/native-pdf-prompts.js";
import {
  lockPassingLots,
  pureBrokerDetail,
  verifyLotRowChecksums,
  verifyStatementTotals,
  verifyW2Identities,
} from "../../src/ai/native-pdf/native-pdf-verifier.js";
import type { CallTelemetry } from "../../src/ai/telemetry.js";
import { type DetailRepair, runNativePdfStage } from "../../src/pipeline/native-pdf/native-pdf-stage.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runPdf } from "../helpers/native-pdf-ingest.js";
import { bank, employer, envelope, gateway, models, page, run } from "../helpers/native-pdf-run.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const render = async (_docIndex: number, index: number) => btoa(String(index));
const profile = (profile = "brokerage_detail") => ({ choice: "tax_data", confidence: 1, profile });
const lot = { ...bank, source: "1099-b", term: "short", covered: true, description: "ETF A", proceeds: "100", basis: "125", washSale: "2" };
const passing = { ...lot, gainLoss: "-23" };
const detail = (...capitalLots: object[]) => ({ ...envelope, capitalLots });
const summary = (proceeds: string) => ({
  ...envelope,
  form1099BSummaries: [{ ...bank, term: "short", covered: true, proceeds, basis: "125", washSale: "2" }],
});
const scenario = (a: object) => ({ a, triage: profile() });
const extraction = (calls: { pageIndex: number; model: string }[]) =>
  calls.filter((call) => call.pageIndex === 0 && call.model !== models.triage).map((call) => call.model);

describe("verifier-led broker routing", () => {
  it("requires exact printed cents and complete coverage", () => {
    runProperty({
      name: "one altered gain",
      runs: 40,
      baseSeed: 91981,
      generate: (rng) => rng.int(1, 2000),
      check: (gainLossCents) => {
        expect(
          verifyLotRowChecksums([
            { proceedsCents: 10000, costBasisCents: 7500, washSaleDisallowedCents: 200, gainLossCents: 2700 },
            { proceedsCents: 10000, basisCents: 7500, gainLossCents },
            {},
          ]),
        ).toEqual({ failingIndices: [1], checkedCount: 2, allRowsChecked: false });
      },
    });
    expect(verifyLotRowChecksums([]).allRowsChecked).toBe(false);
  });
  const ten = detail(...Array.from({ length: 10 }, (_, i) => ({ ...passing, description: `ETF ${i}` })));
  it("requires a second reader for ten passing lots without a summary", async () => {
    const gates: string[][] = [];
    const { calls } = await runPdf(
      [scenario(ten)],
      render,
      undefined,
      async (seen) => {
        gates.push(["repair", ...seen]);
      },
      async () => {
        gates.push(["reserve"]);
      },
    );
    expect(gates).toEqual([["reserve"], ["repair", models.triage, models.extractorA]]);
    expect(extraction(calls)).toEqual([models.extractorA, models.extractorB]);
  });
  it("fails closed on a refused repair and retains only the verified sibling", async () => {
    let reservations = 0;
    let repairs = 0;
    const { result, calls } = await runPdf(
      [scenario(ten), scenario(detail({ ...passing, description: "Sibling" }))],
      render,
      undefined,
      async () => {
        if (++repairs === 1) throw new Error("ai_pass_cap_exceeded");
      },
      async () => {
        reservations++;
      },
    );
    expect(result.audit[0]?.detailGate).toBe("no_statement_match");
    expect([reservations, repairs]).toEqual([2, 2]);
    expect(extraction(calls)).toEqual([models.extractorA]);
    expect(calls.some((c) => c.pageIndex === 1 && c.model === models.extractorB)).toBe(true);
    expect(
      result.taxInput.capitalLots.map((row) => row.description).filter((name) => name?.startsWith("ETF") || name === "Sibling"),
    ).toEqual(["Sibling"]);
    expect(result.pagesNeedingReview).toBe(1);
    expect(result.audit[0]?.needsHumanReview).toBe(true);
    expect(result.audit[0]?.outcome).toBe("unresolved");
    expect(result.importWarnings.some((w) => /Page 1 .*spend check/.test(w.message))).toBe(true);
  });
  it.each([
    ["unknown", {}],
    ["short", { dateAcquired: "2024-03-03", dateSold: "2025-03-04" }],
  ] as const)("requires Model B for an unsupported short label with summary term %s", async (term, dates) => {
    const a = detail({ ...passing, ...dates });
    const totals = summary("100");
    totals.form1099BSummaries[0]!.term = term;
    const corrected = detail({ ...passing, ...dates, term: "long" });
    const { calls } = await runPdf(
      [
        { ...scenario(a), b: corrected, tie: corrected },
        { a: totals, triage: profile("brokerage_summary") },
      ],
      render,
    );
    expect(extraction(calls)).toContain(models.extractorB);
  });
  it("recovers a deferred detail page when the first reader misreads the year", async () => {
    const corrected = detail(passing);
    const { calls, result } = await runPdf(
      [
        { ...scenario({ ...corrected, taxYear: 2024 }), b: corrected, tie: corrected },
        { a: summary("100"), triage: profile("brokerage_summary") },
      ],
      render,
    );
    expect(extraction(calls)).toContain(models.extractorB);
    expect(result.taxInput.capitalLots.map((row) => row.description)).toContain("ETF A");
    expect(result.audit[0]?.outcome).toBe("records_extracted");
    expect(result.audit[0]?.needsHumanReview).toBe(false);
  });
  it("preserves the judge's short term correction on a passing long lot", async () => {
    const corrected = detail(passing);
    const { result, calls } = await runPdf([{ ...scenario(detail({ ...passing, term: "long" })), b: corrected, tie: corrected }], render);
    expect(extraction(calls)).toContain(models.escalation);
    expect(result.taxInput.capitalLots).toContainEqual(
      expect.objectContaining({ description: "ETF A", term: "short", proceedsCents: 10000 }),
    );
  });
  it("accepts ten passing lots with exact statement coverage", async () => {
    const totals = { ...envelope, form1099BSummaries: [{ ...summary("1000").form1099BSummaries[0], basis: "1250", washSale: "20" }] };
    const { calls, result } = await runPdf([scenario(ten), { a: totals, triage: profile("brokerage_summary") }], render);
    expect(extraction(calls)).toEqual([models.extractorA]);
    expect(result.taxInput.capitalLots.filter((row) => row.description?.startsWith("ETF"))).toHaveLength(10);
    expect(result.audit[0]?.needsHumanReview).toBe(false);
  });
  it("keeps the recovered sibling alongside a passing lot", async () => {
    const both = detail({ ...passing, description: "ETF B" }, passing);
    const { calls, result } = await runPdf([{ ...scenario(detail(passing)), b: both, tie: both }], render);
    expect(extraction(calls)).toEqual([models.extractorA, models.extractorB, models.escalation]);
    expect(
      result.taxInput.capitalLots
        .map((row) => row.description)
        .filter((name) => name?.startsWith("ETF"))
        .sort(),
    ).toEqual(["ETF A", "ETF B"]);
    expect(result.pagesNeedingReview).toBe(0);
  });
  it("locks the matching amounts among similar lots and rejects ambiguous or missing matches", () => {
    const original = page(detail(passing));
    const extra = { ...passing, proceeds: "102", gainLoss: "-21" };
    const repaired = page(detail(extra, lot));
    expect(lockPassingLots(original, repaired).capitalLots).toEqual([repaired.capitalLots![0], original.capitalLots![0]]);
    for (const candidate of [detail(passing, passing), detail(extra, extra)]) {
      expect(lockPassingLots(original, page(candidate)).legibility).toBe("illegible");
    }
  });
  it.each(["w2", "other", "simple_1099", "prior_1040", "brokerage_summary", "unknown"])("requires both readers for %s", async (name) => {
    const { calls, result } = await runPdf([{ a: detail(passing), triage: profile(name) }], render);
    expect(result.audit[0]).toMatchObject({ pageProfile: name === "unknown" ? "other" : name, detailGate: "dual_default" });
    expect(extraction(calls)).toEqual([models.extractorA, models.extractorB]);
  });
  it.each([
    detail(lot),
    detail(),
    { ...detail(passing), w2s: [employer] },
    { ...detail(passing), form1099Ints: [{ ...bank, box1Interest: "10" }] },
  ])("never trusts an unchecked detail page %j", async (a) => {
    const { calls } = await runPdf([scenario(a)], render);
    expect(extraction(calls)).toEqual([models.extractorA, models.extractorB]);
  });
  it("repairs a bad row without changing a verified sibling", async () => {
    const second = { ...passing, description: "ETF B", basis: "120", gainLoss: "-18" };
    const { calls, result } = await runPdf(
      [{ ...scenario(detail(passing, { ...second, basis: "121" })), b: detail(passing, second), tie: detail(second) }],
      render,
    );
    expect(result.audit[0]?.detailGate).toBe("row_checksum_fail");
    expect(extraction(calls)).toEqual([models.extractorA, models.extractorB, models.escalation]);
    expect(result.taxInput.capitalLots).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ description: "ETF A", costBasisCents: 12500 }),
        expect.objectContaining({ description: "ETF B", costBasisCents: 12000 }),
      ]),
    );
    expect(result.pagesNeedingReview).toBe(0);
  });
  it("accepts missing gains only for the matching statement", async () => {
    const { calls } = await runPdf([scenario(detail(lot)), { a: summary("100"), triage: profile("brokerage_summary") }], render);
    expect(extraction(calls)).toEqual([models.extractorA]);
    const totals = verifyStatementTotals([
      { pageIndex: 0, page: page(detail(lot, { ...lot, accountLast4: "1234" })) },
      { pageIndex: 1, page: page(summary("100")) },
    ]);
    expect(totals.verifiedPages.size).toBe(0);
  });
  it.each([lot, passing])("escalates mismatched summaries once and reviews both pages %j", async (row) => {
    const { calls, result } = await runPdf([scenario(detail(row)), { a: summary("101"), triage: profile("brokerage_summary") }], render);
    expect(extraction(calls)).toEqual([models.extractorA, models.extractorB]);
    expect(result.pagesNeedingReview).toBe(2);
    expect(calculateReturn(result.taxInput).invariants).toEqual([]);
    expect(result.importWarnings.some((w) => w.message.includes("disagree"))).toBe(true);
    expect(result.audit.slice(0, 2).every((entry) => entry.needsHumanReview)).toBe(true);
  });
  it("stops before repair and subsequent pages when the return budget runs out", async () => {
    const { calls, result } = await runPdf([scenario(detail(lot)), scenario(detail(passing))], render, 0.003);
    expect(calls.map((c) => c.model)).toEqual([models.triage, models.extractorA]);
    expect(result.pagesNeedingReview).toBe(2);
    expect(result.importWarnings.filter((w) => w.message.includes("cost limit"))).toHaveLength(2);
  });
  it("skips an unsupported page carrying stray records and flags it for review", async () => {
    const stray = { ...envelope, pageKind: "unsupported", w2s: [employer] };
    const { result } = await runPdf([{ a: stray, triage: { choice: "tax_data", confidence: 1, profile: "other" } }], render);
    expect(result.pagesNeedingReview).toBe(1);
    expect(result.taxInput.w2s ?? []).toHaveLength(0);
    expect(result.audit[0]?.needsHumanReview).toBe(true);
  });

  it("defaults the per-ingest budget to the $4.00 AI Pass cap while honoring explicit tight caps", () => {
    const call = (estimatedCostUsd: number): CallTelemetry => ({
      stage: "extract_a",
      model: "synthetic",
      promptTokens: null,
      completionTokens: null,
      estimatedCostUsd,
      costReported: true,
      latencyMs: 0,
      escalated: false,
      shadowDisagreements: 0,
      ok: true,
    });
    runProperty({
      name: "default budget survives spend past the old $0.50 default up to $4.00",
      runs: 40,
      baseSeed: 0xb00d,
      generate: (rng) => rng.int(51, 399),
      check: (spentCents) => {
        const spent = spentCents / 100;
        const budget = nativeReturnBudget();
        budget.charge(call(spent));
        expect(budget.available()).toBe(true);
        budget.charge(call(4 - spent));
        expect(budget.available()).toBe(false);
      },
    });
    for (const [cap, spent] of [
      [0.5, 0.51],
      [0.003, 0.004],
    ] as const) {
      const tight = nativeReturnBudget(cap);
      tight.charge(call(spent));
      expect(tight.available()).toBe(false);
    }
  });

  it("does not starve deferred repairs on a multi-page statement under the default budget", async () => {
    const pages = Array.from({ length: 8 }, () => scenario(detail(passing)));
    const { calls, result } = await runPdf(pages, render);
    expect(calls.filter((c) => c.model === models.extractorB)).toHaveLength(8);
    expect(result.taxInput.capitalLots.filter((row) => row.description === "ETF A")).toHaveLength(8);
    expect(result.pagesNeedingReview).toBe(0);
  });

  it("settles the repair reservation telemetry when the repair is aborted before resume", async () => {
    const controller = new AbortController();
    const fetchImpl: typeof fetch = async (url, options) => {
      const body = JSON.parse(String(options?.body)) as { model: string };
      if (String(url) === `${gateway}/api/v1/decisions`) {
        return Response.json({
          answers: { page_profile: { choice: "brokerage_detail" }, page_route: { choice: "tax_data", probabilities: { tax_data: 1 } } },
          usage: { cost: 0.001 },
        });
      }
      expect(body.model).toBe(models.extractorA);
      return Response.json({ choices: [{ message: { content: JSON.stringify(detail(passing)) } }], usage: { cost: 0.002 } });
    };
    const config = { apiKey: "stub", fetchImpl, signal: controller.signal };
    const settlements: CallTelemetry[][] = [];
    let reservations = 0;
    let repair: DetailRepair | undefined;
    const deps = {
      decisionsConfig: config,
      extractorConfig: config,
      renderPageImage: async () => btoa("0"),
      signal: controller.signal,
      beforeModelRepair: async () => {
        reservations++;
      },
      onModelPageTelemetry: (telemetry: readonly CallTelemetry[]) => {
        settlements.push([...telemetry]);
      },
    };
    const document = { bytes: new Uint8Array(4), pageCount: 1, pageUrl: async () => "data:application/pdf;base64,AAAA" };
    await runNativePdfStage(
      { deps, defer: (candidate) => (repair = candidate), filename: "synthetic.pdf", documentIndex: 0, pageIndex: 0, taxYear: 2025 },
      document,
    );
    expect(typeof repair?.resume).toBe("function");
    expect(settlements).toHaveLength(1);
    await deps.beforeModelRepair();
    controller.abort();
    await expect(repair!.resume()).rejects.toThrow();
    expect(reservations).toBe(1);
    expect(settlements).toHaveLength(2);
    expect(settlements[1]).toEqual([]);
  });

  it("shares one retry across both readers and calls one judge", async () => {
    const { calls, result } = await runPdf([{ a: "bad", b: "bad", tie: detail(passing), triage: profile("other") }], render);
    expect(calls).toHaveLength(5);
    expect(calls.filter((c) => c.model === models.escalation)).toHaveLength(1);
    expect(result.pagesNeedingReview).toBe(1);
  });
  it("checks payroll withholding, including additional Medicare withholding", () => {
    const payroll = { ...employer, box3SsWages: "1000", box4SsWithheld: "62", box5MedicareWages: "210000", box6MedicareWithheld: "3135" };
    expect(verifyW2Identities(page({ w2s: [payroll] }).w2s!, 2025)).toEqual([]);
    expect(verifyW2Identities(page({ w2s: [{ ...payroll, box4SsWithheld: "62.50" }] }).w2s!, 2025)).toEqual([]);
    expect(verifyW2Identities(page({ w2s: [{ ...payroll, box3SsWages: "200000", box6MedicareWithheld: "1" }] }).w2s!, 2025)).toHaveLength(
      3,
    );
  });
});

it("escalates malformed detail reads and illegible scans", async () => {
  for (const spec of [
    { a: "bad", b: detail(passing), tie: detail(passing), triage: profile() },
    { a: detail(passing), triage: { ...profile(), choice: "illegible_scan" } },
  ]) {
    const { calls } = await runPdf([spec], render);
    expect(extraction(calls).slice(0, 2)).toEqual([models.extractorA, models.extractorB]);
  }
});
it("flags residual failed rows after independent agreement", async () => {
  const { result, calls } = await runPdf([scenario(detail({ ...passing, gainLoss: "-23.01" }))], render);
  expect(extraction(calls)).toEqual([models.extractorA, models.extractorB]);
  expect(result.pagesNeedingReview).toBe(1);
  expect(result.importWarnings.some((w) => w.message.includes("gain or loss"))).toBe(true);
});
it("keeps B+judge corrected amounts instead of overwriting a passing A row", async () => {
  const changed = { ...passing, proceeds: "101", gainLoss: "-22" };
  const other = { ...passing, description: "ETF B", basis: "130", gainLoss: "-28" };
  const { result } = await runPdf(
    [{ ...scenario(detail(passing, { ...other, gainLoss: "-27" })), b: detail(changed, other), tie: detail(changed, other) }],
    render,
  );
  expect(result.taxInput.capitalLots).toContainEqual(expect.objectContaining({ description: "ETF A", proceedsCents: 10100 }));
  expect(result.pagesNeedingReview).toBe(1);
});

it("lockPassingLots keeps repaired amounts and degrades when B+judge correct a passing A row", () => {
  runProperty({
    name: "corrected proceeds kept over passing A amounts",
    runs: 20,
    baseSeed: 424242,
    generate: (rng) => rng.int(10100, 20000),
    check: (proceedsCents) => {
      const original = page(detail(passing));
      const corrected = {
        ...passing,
        proceeds: (proceedsCents / 100).toFixed(2),
        gainLoss: ((proceedsCents - 12500 + 200) / 100).toFixed(2),
      };
      const locked = lockPassingLots(original, page(detail(corrected)));
      expect(locked.capitalLots?.[0]?.proceedsCents).toBe(proceedsCents);
      expect(locked.capitalLots?.[0]?.gainLossCents).toBe(proceedsCents - 12500 + 200);
      expect(locked.legibility).toBe("degraded");
    },
  });
});

it("requires independent totals even with an exact on-page subtotal", async () => {
  const a = { ...detail(passing), ...summary("100") };
  const alone = await runPdf([scenario(a)], render);
  expect(extraction(alone.calls)).toEqual([models.extractorA, models.extractorB]);
  expect(alone.result.audit[0]).toMatchObject({ pageProfile: "brokerage_detail", detailGate: "deferred_repaired" });
  const paired = await runPdf([scenario(a), { a: summary("100"), triage: profile("brokerage_summary") }], render);
  expect(extraction(paired.calls)).toEqual([models.extractorA]);
  expect(paired.result.audit[0]).toMatchObject({ pageProfile: "brokerage_detail", detailGate: "deferred_verified" });
  expect(paired.result.taxInput.capitalLots.filter((row) => row.proceedsCents === 10000)).toHaveLength(1);
});
it("inherits only an unambiguous broker account", async () => {
  const totals = { a: summary("100"), triage: profile("brokerage_summary") };
  const missing = { ...passing, accountLast4: undefined };
  const matched = await runPdf([scenario(detail(missing)), totals], render);
  expect(extraction(matched.calls)).toEqual([models.extractorA]);
  expect(matched.result.taxInput.capitalLots.find((row) => row.description === "ETF A")?.accountId).toBe("****4321");
  const conflicting = await runPdf([scenario(detail({ ...passing, accountLast4: "5678" })), totals], render);
  expect(extraction(conflicting.calls)).toContain(models.extractorB);
  const second = { ...envelope, form1099BSummaries: [{ ...summary("101").form1099BSummaries[0], accountLast4: "5678" }] };
  const ambiguous = await runPdf([scenario(detail(missing)), totals, { a: second }], render);
  expect(extraction(ambiguous.calls)).toContain(models.extractorB);
});
it("preserves flagged and state rows", () => {
  for (const row of [
    { corrected: true },
    { voided: true },
    { states: [{ state: "NC", stateTaxWithheld: "1" }] },
    { box4FedWithheld: "1" },
  ]) {
    expect(diffNativePages(page({ form1099Ints: [{ ...bank, ...row }] }), page({}))).toHaveLength(1);
  }
});

it("rejects a conflicting detail header even when the amounts match", async () => {
  const a = {
    ...detail({ ...passing, accountLast4: undefined }),
    form1099BSummaries: [{ ...summary("100").form1099BSummaries[0], accountLast4: "7777" }],
  };
  const { calls } = await runPdf([scenario(a), { a: summary("100") }], render);
  expect(extraction(calls)).toContain(models.extractorB);
});

it("forces dual reads for mixed or voided detail pages", async () => {
  for (const a of [
    detail({ ...passing, voided: true }),
    { ...detail(passing), w2s: [employer] },
    { ...detail(passing), form1099BSummaries: [{ ...summary("100").form1099BSummaries[0], fedWithheld: "10" }] },
  ]) {
    const { result, calls } = await runPdf([scenario(a), { a: summary("100") }], render);
    expect(result.audit[0]?.detailGate).toBe("not_pure");
    expect(extraction(calls)).toContain(models.extractorB);
  }
});

it("never defers a detail page carrying a non-overlapping long-term summary", async () => {
  runProperty({
    name: "non-overlapping summary blocks pure deferral",
    runs: 20,
    baseSeed: 777001,
    generate: (rng) => rng.int(20000, 90000),
    check: (cents) => {
      const longTotal = `${(cents / 100).toFixed(2)}`;
      const mixed = page({
        ...detail(passing),
        form1099BSummaries: [
          { ...bank, term: "short", covered: true, proceeds: "100", basis: "125", washSale: "2" },
          { ...bank, term: "long", covered: false, proceeds: longTotal, basis: "400", gainLoss: "100" },
        ],
      });
      expect(pureBrokerDetail(mixed)).toBe(false);
      const sameScope = page({
        ...detail(passing),
        form1099BSummaries: [{ ...bank, term: "short", covered: true, proceeds: "100", basis: "125", washSale: "2" }],
      });
      expect(pureBrokerDetail(sameScope)).toBe(true);
    },
  });
  const mixed = {
    ...detail(passing),
    form1099BSummaries: [
      { ...bank, term: "short", covered: true, proceeds: "100", basis: "125", washSale: "2" },
      { ...bank, term: "long", covered: false, proceeds: "500", basis: "400", gainLoss: "100" },
    ],
  };
  const { calls, result } = await runPdf([{ ...scenario(mixed) }, { a: summary("100"), triage: profile("brokerage_summary") }], render);
  expect(extraction(calls)).toContain(models.extractorB);
  expect(result.audit[0]?.detailGate).not.toBe("deferred_verified");
  expect(result.taxInput.capitalLots).toContainEqual(
    expect.objectContaining({ description: "1099-B statement summary", term: "long", proceedsCents: 50000, costBasisCents: 40000 }),
  );
});

it("includes only the flagged keys' schema contract in the patch judge prompt", () => {
  const base = { taxYear: 2025, pageNumber: 1, totalPages: 1, candidateA: "{}", candidateB: "{}", diffFields: [] };
  const intPrompt = buildPatchJudgePrompt({ ...base, flaggedKeys: ["form1099Ints"] });
  expect(intPrompt).toContain("box1Interest");
  expect(intPrompt).toContain("box9PrivateActivityBondInterest");
  expect(intPrompt).not.toContain("box1Wages");
  expect(intPrompt).not.toContain("exercisePricePerShare");
  expect(intPrompt).toContain("FLAGGED-KEY SCHEMA CONTRACT");
  expect(intPrompt).not.toContain("in the same schema as the");
  const cases: Array<[string, string[]]> = [
    ["w2s", ["box1Wages", "box12"]],
    ["capitalLots", ["dateAcquired", '"1099-b"|"crypto"']],
    ["form3921s", ["exercisePricePerShare"]],
    ["priorYearForm1040", ["adjustedGrossIncome", "1040-x"]],
    ["taxYear", ["number|null"]],
  ];
  for (const [key, tokens] of cases) {
    const prompt = buildPatchJudgePrompt({ ...base, flaggedKeys: [key] });
    for (const token of tokens) expect(prompt).toContain(token);
    if (key !== "w2s") expect(prompt).not.toContain("box1Wages");
    if (key !== "form3921s") expect(prompt).not.toContain("exercisePricePerShare");
    if (key !== "form1099Ints") expect(prompt).not.toContain("box9PrivateActivityBondInterest");
  }
});

it("keeps a disputed W-2 employeeName on a patch-judged row", async () => {
  await runAsyncProperty({
    name: "patch-judged W-2 rows keep employeeName and the prompt names it",
    runs: 8,
    baseSeed: 0xe11e,
    generate: (rng) => `Spouse Person ${rng.digits(4)}`,
    check: async (judgedName) => {
      const prompt = buildPatchJudgePrompt({
        taxYear: 2025,
        pageNumber: 1,
        totalPages: 1,
        candidateA: "{}",
        candidateB: "{}",
        flaggedKeys: ["w2s"],
        diffFields: ["w2s[0].employeeName"],
      });
      expect(prompt).toContain("employeeName");
      expect(prompt).toContain("W-2 rows also carry employeeName as printed");
      const judged = { ...employer, employeeName: judgedName };
      const a = { ...envelope, w2s: [{ ...employer, employeeName: "Wrong Person A" }] };
      const b = { ...envelope, w2s: [{ ...employer, employeeName: "Wrong Person B" }] };
      const { read, calls } = await run({ a: [a], b: [b], judge: [{ w2s: [judged] }] });
      expect(calls.find((call) => call.model === models.escalation)?.prompt).toContain("employeeName");
      expect(read.page?.w2s).toContainEqual(expect.objectContaining({ employeeName: judgedName }));
    },
  });
});

it("limits cross-page account inheritance to deferred pages", () => {
  const pagesFor = () => [
    { pageIndex: 0, page: page(detail({ ...passing, accountLast4: undefined })) },
    { pageIndex: 1, page: page(summary("100")) },
  ];
  const dual = verifyStatementTotals(pagesFor());
  expect(dual.kept.find((row) => "detail" in row)?.account).toBe("");
  const deferred = verifyStatementTotals(pagesFor(), new Set([0]));
  expect(deferred.kept.find((row) => "detail" in row)?.account).toBe("4321");
  const deferredSource = verifyStatementTotals(
    [
      { pageIndex: 0, page: page(detail({ ...passing, accountLast4: "9999" })) },
      { pageIndex: 1, page: page(detail({ ...passing, accountLast4: undefined })) },
    ],
    new Set([0, 1]),
  );
  expect(deferredSource.kept.filter((row) => "detail" in row).map((row) => row.account)).toEqual(["9999", ""]);
  const onPage = verifyStatementTotals([
    {
      pageIndex: 0,
      page: page({
        ...detail({ ...passing, accountLast4: undefined }),
        form1099BSummaries: [{ ...bank, term: "short", covered: true, proceeds: "100", basis: "125", washSale: "2" }],
      }),
    },
  ]);
  expect(onPage.kept.find((row) => "detail" in row)?.account).toBe("4321");
});

it("keeps original wire indices after removing an unrelated zero section", async () => {
  const row = { ...bank, box1Interest: "12.50" };
  const a = { ...envelope, form1099Ints: [{ ...bank, accountLast4: "9999", box1Interest: "0.00" }, row] };
  const b = { ...envelope, form1099Ints: [{ ...row, box1Interest: "13.50" }] };
  const { calls, read } = await run({ a: [a], b: [b], judge: [{ form1099Ints: [row] }] });
  const prompt = calls.find((call) => call.model === models.escalation)?.prompt;
  expect(prompt).toContain("12.50");
  expect(prompt).not.toContain("9999");
  expect(read.page?.form1099Ints).toEqual(page({ form1099Ints: [row] }).form1099Ints);
});

it("preserves unsupported form names across pages and aggregates affected pages", async () => {
  const unsupported = (formTypes?: string[]) => ({ ...envelope, pageKind: "unsupported", ...(formTypes ? { formTypes } : {}) });
  const otherTriage = { choice: "tax_data", confidence: 1, profile: "other" };
  const { result } = await runPdf(
    [
      { a: unsupported(["  Schedule K-1 (Form 1065)  ", "Schedule K-1 (Form 1065)"]), triage: otherTriage },
      { a: unsupported(["Form 5498"]), triage: otherTriage },
      { a: unsupported(["schedule   k-1 (form 1065)"]), triage: otherTriage },
      { a: unsupported(), b: unsupported(["Form 8889"]), triage: otherTriage },
    ],
    render,
  );
  const warnings = result.importWarnings.filter((w) => w.message.startsWith("Unsupported tax form detected"));
  expect(warnings.map((w) => w.message)).toEqual([
    "Unsupported tax form detected (Schedule K-1 (Form 1065)) on pages 1, 3 of document 1. This form is not included in the tax calculation. Review before filing.",
    "Unsupported tax form detected (Form 5498) on page 2 of document 1. This form is not included in the tax calculation. Review before filing.",
    "Unsupported tax form detected (Form 8889) on page 4 of document 1. This form is not included in the tax calculation. Review before filing.",
  ]);
  expect(result.pagesNeedingReview).toBe(4);
});

it("falls back to tax form and lists all pages when unsupported pages have no labels", async () => {
  const unnamed = { ...envelope, pageKind: "unsupported" };
  const otherTriage = { choice: "tax_data", confidence: 1, profile: "other" };
  const { result } = await runPdf(
    [
      { a: unnamed, triage: otherTriage },
      { a: { ...unnamed, formTypes: [] }, triage: otherTriage },
    ],
    render,
  );
  const warnings = result.importWarnings.filter((w) => w.message.startsWith("Unsupported tax form detected"));
  expect(warnings.map((w) => w.message)).toEqual([
    "Unsupported tax form detected (tax form) on pages 1, 2 of document 1. This form is not included in the tax calculation. Review before filing.",
  ]);
  expect(
    pickAgreedNativeRead(page({ pageKind: "unsupported", formTypes: [] }), page({ pageKind: "unsupported", formTypes: ["Form 5498"] })).page
      .formTypes,
  ).toEqual(["Form 5498"]);
});

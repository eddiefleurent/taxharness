import { describe, expect, it } from "vitest";
import { diffNativePages, extractionFailureReason } from "../../src/ai/index.js";
import { parseNativeTranscription, readNativePdf } from "../../src/ai/native-pdf/native-pdf.js";
import { anonymizeDisputeKeys, partitionAgreedRows, pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { applyNativePatch, parseNativePatch } from "../../src/ai/native-pdf/native-pdf-patch.js";
import { DEFAULT_MODEL_PRICING, errorLabel, estimateCostUsd, parseUsage } from "../../src/ai/telemetry.js";
import { runNativePdfStage } from "../../src/pipeline/native-pdf/native-pdf-stage.js";
import { bank, dollars, employer, envelope, models, page, run } from "../helpers/native-pdf-run.js";
import { runProperty } from "../helpers/property-harness.js";

describe("verifier-led native PDF diff", () => {
  it("treats a printed 0.00 as equivalent to an omitted box, but never collapses non-zero amounts", () => {
    runProperty({
      name: "zero ≡ omitted",
      runs: 60,
      baseSeed: 0x7a110,
      generate: (rng) => ({ main: rng.int(1, 9_999_999), other: rng.int(1, 9_999_999) }),
      check: ({ main, other }) => {
        const withZero = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main), box4FedWithheld: "0.00" }] });
        const omitted = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main) }] });
        expect(diffNativePages(withZero, omitted)).toEqual([]);
        const left = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main), box4FedWithheld: dollars(other) }] });
        const right = page({ form1099Ints: [{ ...bank, box1Interest: dollars(main), box4FedWithheld: dollars(other + 1) }] });
        expect(diffNativePages(left, right)).toEqual(["form1099Ints (printed amounts)"]);
      },
    });
  });
  it("resolves taxYear null against a printed year deterministically, but still disputes conflicting years", () => {
    const rows = { form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const printed = page(rows);
    const unprinted = parseNativeTranscription(JSON.stringify({ ...envelope, taxYear: null, ...rows })).page;
    expect(diffNativePages(printed, unprinted)).toEqual([]);
    expect(pickAgreedNativeRead(unprinted, printed).page.taxYear).toBe(2025);
    expect(pickAgreedNativeRead(printed, unprinted).page.taxYear).toBe(2025);
    const otherYear = parseNativeTranscription(JSON.stringify({ ...envelope, taxYear: 2024, ...rows })).page;
    expect(diffNativePages(printed, otherYear)).toEqual(["taxYear"]);
  });
  it("normalizes detectedPayers case, punctuation and whitespace before comparing prior-year 1040 reads", () => {
    const prior = (detectedPayers: string[]) =>
      page({ pageKind: "prior_year_return", priorYearForm1040: { variant: "1040", detectedPayers } });
    expect(diffNativePages(prior(["FIDELITY INVESTMENTS", "Ally Bank"]), prior(["ally  bank", "Fidelity Investments."]))).toEqual([]);
    expect(diffNativePages(prior(["Fidelity Investments"]), prior(["Vanguard"]))).toEqual(["priorYearForm1040 (printed fields)"]);
  });
  it("disputes unconfirmed amounts and zero-only extra records", () => {
    const rich = page({ form1099Ints: [{ ...bank, box1Interest: "12.50", box4FedWithheld: "3.00" }] });
    const partial = page({ form1099Ints: [{ ...bank, box1Interest: "12.50" }] });
    expect(diffNativePages(rich, partial)).toEqual(["form1099Ints (printed amounts)"]);

    const empty = page({ form1099Ints: [{ ...bank, box1Interest: "0.00" }] });
    expect(diffNativePages(rich, empty)).toEqual(["form1099Ints (printed amounts)"]);

    const withZeroCopy = page({
      form1099Ints: [
        { ...bank, box1Interest: "12.50" },
        { ...bank, box1Interest: "0.00" },
      ],
    });
    expect(diffNativePages(withZeroCopy, partial)).toEqual(["form1099Ints (record count)"]);

    const extraRealRow = page({
      form1099Ints: [
        { ...bank, box1Interest: "12.50" },
        { ...bank, box1Interest: "9.00" },
      ],
    });
    expect(diffNativePages(extraRealRow, partial)).toEqual(["form1099Ints (record count)"]);
    const contradicts = page({ form1099Ints: [{ ...bank, box1Interest: "12.50", box4FedWithheld: "4.00" }] });
    expect(diffNativePages(rich, contradicts)).toEqual(["form1099Ints (printed amounts)"]);
  });
});

describe("native PDF schema dates", () => {
  it("normalizes valid M/D/YYYY and MM/DD/YYYY to YYYY-MM-DD and rejects impossible dates", () => {
    const lot = (dateAcquired: string) =>
      parseNativeTranscription(
        JSON.stringify({
          ...envelope,
          capitalLots: [{ source: "1099-b", term: "long", proceeds: "10.00", dateAcquired, dateSold: "12/31/2025" }],
        }),
      ).page.capitalLots?.[0];
    expect(lot("3/5/2024")).toMatchObject({ dateAcquired: "2024-03-05", dateSold: "2025-12-31" });
    expect(lot("03/05/2024")?.dateAcquired).toBe("2024-03-05");
    expect(lot("2024-03-05")?.dateAcquired).toBe("2024-03-05");
    expect(lot("VARIOUS")?.dateAcquired).toBe("VARIOUS");
    for (const bad of ["13/01/2024", "02/30/2024", "0/5/2024", "3/5/24"]) expect(() => lot(bad)).toThrow();
  });
});

describe("native PDF orchestration", () => {
  const read = { ...envelope, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
  it("retries a candidate once on a schema/JSON failure on its own cheap model before ever calling the judge", async () => {
    const { read: out, count } = await run({ a: ["{malformed", read], b: [read] });
    expect(count(models.extractorA)).toBe(2);
    expect(count(models.extractorB)).toBe(1);
    expect(count(models.escalation)).toBe(0);
    expect(out.page?.form1099Ints?.[0]?.box1InterestCents).toBe(1250);
    expect(out.disputes).toEqual([]);
  });
  it("skips the cheap retry on a length cutoff", async () => {
    const truncated = Response.json({ choices: [{ finish_reason: "length", message: { content: "{" } }] });
    const { count, telemetry } = await run({ a: [truncated], b: [read], judge: [read] });
    expect(count(models.extractorA)).toBe(1);
    expect(telemetry.find((call) => call.stage === "extract_a")?.error).toBe("truncated");
    expect(count(models.escalation)).toBe(1);
  });
  it("preserves truncated labels and classifies refused or malformed envelopes as empty_response without retries", async () => {
    expect(extractionFailureReason("truncated")).toBe("truncated");
    expect(errorLabel({ name: "ExtractionCallError", errorLabel: "truncated" })).toBe("truncated");
    const choice = (finish_reason: string, content: string | null) => ({ choices: [{ finish_reason, message: { content } }] });
    const cfg = { apiKey: "stub", fetchImpl: async () => Response.json(choice("length", null)) };
    const doc = { bytes: new Uint8Array(4), pageCount: 1, pageUrl: async () => "data:application/pdf;base64,AAAA" };
    const deps = { decisionsConfig: cfg, extractorConfig: cfg };
    const stage = await runNativePdfStage({ deps, filename: "a.pdf", documentIndex: 0, pageIndex: 0, taxYear: 2025 }, doc);
    expect([stage.extractionFailure, stage.audit.extractionFailure]).toEqual(["truncated", "truncated"]);
    for (const payload of [choice("content_filter", null), choice("stop", " "), { choices: [] }]) {
      const { count, telemetry } = await run({ a: [Response.json(payload)], b: [read], judge: [read] });
      const call = telemetry.find((entry) => entry.stage === "extract_a");
      expect([count(models.extractorA), call?.error, call?.schemaIssues]).toEqual([1, "empty_response", undefined]);
    }
  });
  it("caps the retry at one extra call, then falls back to the full-page judge", async () => {
    const { read: out, count, calls } = await run({ a: ["{bad"], b: [read], judge: [read] });
    expect(count(models.extractorA)).toBe(2);
    expect(count(models.escalation)).toBe(1);
    expect(calls.find((call) => call.model === models.escalation)?.prompt).toContain("JUDGE MODE — surgical tie-breaker");
    expect(out.disputeKeys).toEqual(["candidate_parse_failure"]);
  });
  it("never retries HTTP errors such as billing 402, auth 401, rate limit 429 or 5xx", async () => {
    for (const status of [402, 401, 429, 503]) {
      const { count } = await run({ a: [status], b: [read], judge: [read] });
      expect(count(models.extractorA)).toBe(1);
    }
  });
  it("sends only the disputed keys to a patch-only judge and merges the patch onto immutable agreed records", async () => {
    const base = { ...envelope, w2s: [employer] };
    const a = { ...base, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const b = { ...base, form1099Ints: [{ ...bank, box1Interest: "21.50" }] };
    const patch = { form1099Ints: [{ ...bank, box1Interest: "12.56" }] };
    const { read: out, calls, telemetry } = await run({ a: [a], b: [b], judge: [patch] });
    const judgeCalls = calls.filter((call) => call.model === models.escalation);
    expect(judgeCalls).toHaveLength(1);
    expect(judgeCalls[0]!.prompt).toContain("patch-only");
    expect(judgeCalls[0]!.system.length).toBeLessThan(1500);
    expect(judgeCalls[0]!.system).toContain("untrusted data");
    expect(judgeCalls[0]!.system).toContain("Never compute");
    expect(judgeCalls[0]!.prompt).toContain("- form1099Ints");
    expect(judgeCalls[0]!.prompt).not.toContain("Agreed Employer Zed");
    expect(judgeCalls[0]!.prompt).not.toContain("w2s");
    expect(out.page?.form1099Ints?.[0]?.box1InterestCents).toBe(1256);
    expect(out.page?.w2s).toEqual(page(a).w2s);
    expect(out.modelUsed).toBe(models.escalation);
    expect(telemetry.filter((call) => call.stage === "escalation")).toHaveLength(1);
  });
  it("rejects a patch that touches an unflagged key or is malformed without a second judge", async () => {
    const base = { ...envelope, w2s: [employer] };
    const a = { ...base, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const b = { ...base, form1099Ints: [{ ...bank, box1Interest: "21.50" }] };
    const full = { ...a, form1099Ints: [{ ...bank, box1Interest: "13.00" }] };
    const tamper = { form1099Ints: [{ ...bank, box1Interest: "12.50" }], w2s: [{ ...employer, box1Wages: "1.00" }] };
    for (const bad of [tamper, "{not json", { form1099Ints: [{ box1Interest: "1.234" }] }, {}, { w2s: [employer] }]) {
      const { read: out, calls } = await run({ a: [a], b: [b], judge: [bad, full] });
      const prompts = calls.filter((call) => call.model === models.escalation).map((call) => call.prompt);
      expect(prompts).toHaveLength(1);
      expect(prompts[0]).toContain("patch-only");
      expect(out.page?.legibility).toBe("illegible");
      expect(out.page?.form1099Ints).toBeUndefined();
      expect(out.page?.w2s?.[0]?.box1WagesCents).toBe(515094);
    }
  });
  it("merges only flagged keys in the pure helpers and refuses unflagged ones", () => {
    const basePage = page({ w2s: [employer], form1099Ints: [{ ...bank, box1Interest: "1.00" }] });
    const patch = parseNativePatch(JSON.stringify({ form1099Ints: [{ ...bank, box1Interest: "2.00" }] }), ["form1099Ints"]);
    const merged = applyNativePatch(basePage, patch, ["form1099Ints"]);
    expect(merged.w2s).toBe(basePage.w2s);
    expect(merged.form1099Ints?.[0]?.box1InterestCents).toBe(200);
    expect(
      applyNativePatch(basePage, parseNativePatch('{"form1099Ints":[]}', ["form1099Ints"]), ["form1099Ints"]).form1099Ints,
    ).toBeUndefined();
    expect(() => applyNativePatch(basePage, { w2s: [] }, ["form1099Ints"])).toThrow();
    expect(() => parseNativePatch('{"taxYear":2025,"w2s":[]}', ["taxYear"])).toThrow();
    expect(applyNativePatch(basePage, parseNativePatch('{"taxYear":null}', ["taxYear"]), ["taxYear"]).taxYear).toBeNull();
  });
});

describe("dispute-path observability", () => {
  it("records only anonymized category keys on telemetry, never names, accounts or amounts", async () => {
    const secretA = { payerOrEmployerName: "Zebra Secret Payer", accountLast4: "7788", box1Interest: "98765.43" };
    const secretB = { ...secretA, box1Interest: "98765.44" };
    const { read: out, telemetry } = await run({
      a: [{ ...envelope, form1099Ints: [secretA] }],
      b: [{ ...envelope, form1099Ints: [secretB] }],
      judge: [{ form1099Ints: [secretA] }],
    });
    expect(out.disputeKeys).toEqual(["form1099Ints.amounts"]);
    const keyed = telemetry.filter((call) => call.disputeKeys);
    expect(keyed.map((call) => call.stage).sort()).toEqual(["escalation", "extract_b"]);
    const sanitized = telemetry.map((call) => {
      const { startedAtMs, latencyMs, ...rest } = call;
      expect(startedAtMs === undefined || Number.isFinite(startedAtMs)).toBe(true);
      expect(Number.isFinite(latencyMs)).toBe(true);
      return rest;
    });
    const serialized = JSON.stringify(sanitized);
    for (const leak of ["Zebra", "7788", "98765", "9876543"]) expect(serialized).not.toContain(leak);
    for (const call of telemetry) for (const key of call.disputeKeys ?? []) expect(key).toMatch(/^[A-Za-z0-9_.]+$/);
  });
  it("collapses unrecognized dispute text to a fixed vocabulary", () => {
    expect(
      anonymizeDisputeKeys([
        "capitalLots (printed amounts)",
        "form1099Ints (record count)",
        "w2s.accountLast4",
        "taxYear",
        "legibility",
        "candidate parse or schema failure",
        "form1099Ints (printed amounts)",
        "Jane Q. Public 123-45-6789",
      ]),
    ).toEqual([
      "capitalLots.amounts",
      "form1099Ints.count",
      "w2s.accountLast4",
      "taxYear",
      "legibility",
      "candidate_parse_failure",
      "form1099Ints.amounts",
      "other",
    ]);
  });
});

describe("native model pricing", () => {
  it("prices the liquid/d1.3-ultra triage model and lets reported cost take precedence", () => {
    const price = DEFAULT_MODEL_PRICING["liquid/d1.3-ultra"];
    expect(typeof price?.inputPerMTok).toBe("number");
    const estimated = estimateCostUsd("liquid/d1.3-ultra", parseUsage({ prompt_tokens: 1_000_000 }));
    expect(estimated).toEqual({ costUsd: price!.inputPerMTok, reported: false });
    expect(estimateCostUsd("liquid/d1.3-ultra", parseUsage({ prompt_tokens: 1_000_000, cost: 0.123 }))).toEqual({
      costUsd: 0.123,
      reported: true,
    });
  });
});

describe("equal amounts still verify tax-relevant metadata", () => {
  const r1099 = {
    payerOrEmployerName: "Synthetic Plan",
    accountLast4: "1111",
    box1GrossDistribution: "1000.00",
    box2aTaxableAmount: "1000.00",
  };
  const lot = { source: "1099-b", term: "long", proceeds: "10.00", basis: "4.00", dateAcquired: "2023-01-05", dateSold: "2025-03-04" };
  it("disputes equal dollar amounts whose voided/corrected flags, distribution codes, lot dates or terms conflict", () => {
    runProperty({
      name: "metadata conflicts under equal money",
      runs: 40,
      baseSeed: 0x3e7a,
      generate: (rng) => rng.int(1, 9_999_999),
      check: (cents) => {
        const amount = dollars(cents);
        const int = (extra: object) => page({ form1099Ints: [{ ...bank, box1Interest: amount, ...extra }] });
        expect(diffNativePages(int({}), int({ voided: true }))).toEqual(["form1099Ints (printed fields)"]);
        expect(diffNativePages(int({ corrected: true }), int({}))).toEqual(["form1099Ints (printed fields)"]);
        expect(diffNativePages(int({ corrected: true }), int({ corrected: true }))).toEqual([]);
        const dist = (code: string) => page({ form1099Rs: [{ ...r1099, box1GrossDistribution: amount, box7DistributionCode: code }] });
        expect(diffNativePages(dist("1"), dist("7"))).toEqual(["form1099Rs (printed fields)"]);
        expect(diffNativePages(dist("7"), dist("7"))).toEqual([]);
        const lots = (extra: object) => page({ capitalLots: [{ ...lot, proceeds: amount, ...extra }] });
        expect(diffNativePages(lots({}), lots({ dateAcquired: "2024-01-05" }))).toEqual(["capitalLots (printed fields)"]);
        expect(diffNativePages(lots({}), lots({ term: "short" }))).toEqual(["capitalLots (printed fields)"]);
      },
    });
  });
  it("keeps ambiguous equal-money distributions disputed in either order", () => {
    const seven = { ...r1099, box7DistributionCode: "7" };
    const one = { ...r1099, box7DistributionCode: "1" };
    for (const rows of [
      [seven, one],
      [one, seven],
    ]) {
      const a = page({ form1099Rs: rows });
      const b = page({ form1099Rs: [{ ...r1099, accountLast4: undefined }, seven] });
      for (const part of [partitionAgreedRows("form1099Rs", a, b), partitionAgreedRows("form1099Rs", b, a)]) {
        expect(part).toMatchObject({ agreed: [], disputedA: [0, 1], disputedB: [0, 1] });
      }
    }
  });
  it("disputes one-sided tax fields and extra records even without money", () => {
    const k1099 = { ...bank, box1aGrossAmount: "1200.00" };
    const t1098 = { ...bank, box1PaymentsReceived: "4000.00" };
    const g1099 = { ...bank, box2StateLocalRefund: "800.00" };
    for (const [a, b, expected] of [
      [page({ form1099Rs: [{ ...r1099, box7DistributionCode: "1" }] }), page({ form1099Rs: [r1099] }), "form1099Rs (printed fields)"],
      [page({ form1099Rs: [{ ...r1099, box7IraSepSimple: true }] }), page({ form1099Rs: [r1099] }), "form1099Rs (printed fields)"],
      [page({ form1099Rs: [{ ...r1099, box2bTotalDistribution: true }] }), page({ form1099Rs: [r1099] }), "form1099Rs (printed fields)"],
      [page({ form1099Ks: [{ ...k1099, isPersonalOrNonBusiness: true }] }), page({ form1099Ks: [k1099] }), "form1099Ks (printed fields)"],
      [page({ form1099Ks: [{ ...k1099, state: "CA" }] }), page({ form1099Ks: [k1099] }), "form1099Ks (printed fields)"],
      [page({ form1098Ts: [{ ...t1098, box8AtLeastHalfTime: true }] }), page({ form1098Ts: [t1098] }), "form1098Ts (printed fields)"],
      [page({ form1098Ts: [{ ...t1098, box9GraduateStudent: true }] }), page({ form1098Ts: [t1098] }), "form1098Ts (printed fields)"],
      [page({ form1099Gs: [{ ...g1099, box3RefundTaxYear: 2024 }] }), page({ form1099Gs: [g1099] }), "form1099Gs (printed fields)"],
      [page({ w2s: [{ ...employer, box13: { retirementPlan: true } }] }), page({ w2s: [employer] }), "w2s (printed fields)"],
      [page({ w2s: [{ ...employer, box13: { statutoryEmployee: true } }] }), page({ w2s: [employer] }), "w2s (printed fields)"],
      [page({ w2s: [{ ...employer, box13: { thirdPartySickPay: true } }] }), page({ w2s: [employer] }), "w2s (printed fields)"],
      [page({ w2s: [employer, { box13: { retirementPlan: true } }] }), page({ w2s: [employer] }), "w2s (record count)"],
    ] as const) {
      expect(diffNativePages(a, b)).toEqual([expected]);
      expect(diffNativePages(b, a)).toEqual([expected]);
    }
  });
});

describe("subset matching preserves every tax-calculation input", () => {
  const iso = { payerOrEmployerName: "Synthetic Co", dateGranted: "2022-01-03", dateExercised: "2025-02-04" };
  it("disputes Form 3921 reads whenever either side omits a price or sharesTransferred", () => {
    const pricesNoShares = page({ form3921s: [{ ...iso, exercisePricePerShare: "5.00", fmvPerShareAtExercise: "9.00" }] });
    const exerciseWithShares = page({ form3921s: [{ ...iso, exercisePricePerShare: "5.00", sharesTransferred: "100" }] });
    expect(diffNativePages(pricesNoShares, exerciseWithShares)).toEqual(["form3921s (printed amounts)"]);
    expect(diffNativePages(exerciseWithShares, pricesNoShares)).toEqual(["form3921s (printed amounts)"]);

    const full = page({ form3921s: [{ ...iso, exercisePricePerShare: "5.00", fmvPerShareAtExercise: "9.00", sharesTransferred: "100" }] });
    expect(diffNativePages(full, exerciseWithShares)).toEqual(["form3921s (printed amounts)"]);
    expect(diffNativePages(full, pricesNoShares)).toEqual(["form3921s (printed fields)"]);
    expect(diffNativePages(pricesNoShares, full)).toEqual(["form3921s (printed fields)"]);
    expect(diffNativePages(full, full)).toEqual([]);
  });
});

describe("zero-sensitive prior-year amounts and ordered W-2 states", () => {
  it("disputes a printed $0.00 total tax or AGI against an omitted one", () => {
    const prior = (fields: object) => page({ priorYearForm1040: { variant: "1040", filingStatus: "single", ...fields } });
    expect(
      diffNativePages(prior({ adjustedGrossIncome: "50000.00", totalTax: "0.00" }), prior({ adjustedGrossIncome: "50000.00" })),
    ).toEqual(["priorYearForm1040 (printed amounts)"]);
    expect(diffNativePages(prior({ adjustedGrossIncome: "0.00", totalTax: "10.00" }), prior({ totalTax: "10.00" }))).toEqual([
      "priorYearForm1040 (printed amounts)",
    ]);
    expect(diffNativePages(prior({ totalTax: "0.00" }), prior({ totalTax: "0.00" }))).toEqual([]);
  });
  it("treats W-2 state rows as ordered because the first row feeds the return", () => {
    const row = (code: string, wages: string) => ({ box15State: code, box16StateWages: wages, box17StateWithheld: "10.00" });
    const w2 = (states: object[]) => page({ w2s: [{ ...employer, states }] });
    const ca = row("CA", "100.00");
    const ny = row("NY", "200.00");
    expect(diffNativePages(w2([ca, ny]), w2([ny, ca]))).toEqual(["w2s (printed amounts)"]);
    expect(diffNativePages(w2([ca, ny]), w2([ca, ny]))).toEqual([]);
  });
});

describe("native PDF schema ISO calendar dates", () => {
  it("rejects impossible YYYY-MM-DD dates exactly like impossible MM/DD/YYYY dates", () => {
    const lot = (dateAcquired: string) =>
      parseNativeTranscription(
        JSON.stringify({ ...envelope, capitalLots: [{ source: "1099-b", term: "long", proceeds: "10.00", dateAcquired }] }),
      ).page.capitalLots?.[0]?.dateAcquired;
    for (const bad of ["2024-02-30", "2025-02-29", "2025-13-01", "2025-00-10", "2025-04-31"]) expect(() => lot(bad)).toThrow();
    expect(() => lot("02/30/2024")).toThrow();
    expect(lot("2024-02-29")).toBe("2024-02-29");
    expect(lot("2/29/2024")).toBe("2024-02-29");
  });
});

describe("immutable agreed records in patch mode", () => {
  const lotRow = (n: number, extra: object = {}) => ({
    source: "1099-b",
    term: "long",
    description: `Lot ${n}`,
    proceeds: `${n}00.77`,
    basis: `${n}0.00`,
    dateAcquired: "2023-01-05",
    dateSold: "2025-03-04",
    ...extra,
  });
  const lots = (n: number, override: Record<number, object> = {}) =>
    Array.from({ length: n }, (_, index) => lotRow(index + 1, override[index + 1] ?? {}));
  it("sends only the disputed lot to the judge and keeps every agreed sibling lot, even if the judge returns the whole list", async () => {
    const a = { ...envelope, capitalLots: lots(8) };
    const b = { ...envelope, capitalLots: lots(8, { 3: { proceeds: "399.77" } }) };
    for (const judgeLots of [[lotRow(3, { proceeds: "300.77" })], lots(8, { 3: { proceeds: "300.77" } })]) {
      const { read: out, calls } = await run({ a: [a], b: [b], judge: [{ capitalLots: judgeLots }] });
      const prompt = calls.find((call) => call.model === models.escalation)!.prompt;
      expect(prompt).toContain("patch-only");
      expect(prompt).not.toContain("500.77");
      const proceeds = (out.page?.capitalLots ?? []).map((row) => row.proceedsCents).sort((x, y) => (x ?? 0) - (y ?? 0));
      expect(proceeds).toEqual([100, 200, 300, 400, 500, 600, 700, 800].map((n) => n * 100 + 77));
    }
  });
  it("keeps agreed sibling lots, flags the page when the judge deletes every disputed lot, and refuses a patch that rewrites siblings", async () => {
    const a = { ...envelope, capitalLots: lots(5) };
    const b = { ...envelope, capitalLots: lots(5, { 3: { proceeds: "399.77" } }) };
    const dropped = await run({ a: [a], b: [b], judge: [{ capitalLots: [] }] });
    expect(dropped.read.page?.capitalLots).toHaveLength(4);
    expect(dropped.read.page?.legibility).toBe("illegible");
    const mutated = await run({
      a: [a],
      b: [b],
      judge: [{ capitalLots: lots(5, { 1: { proceeds: "999.99" }, 3: { proceeds: "300.77" } }) }],
    });
    expect(mutated.read.page?.capitalLots?.some((row) => row.proceedsCents === 99999) ?? false).toBe(false);
    expect(mutated.read.page?.capitalLots?.filter((row) => row.proceedsCents === 10077).length ?? 1).toBe(1);
  });
  it("never lets a legibility-only dispute overwrite agreed records: it keeps them and flags the page for review", async () => {
    const read = { ...envelope, w2s: [employer], form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const overwrite = { ...envelope, form1099Ints: [{ ...bank, box1Interest: "99.00" }] };
    const { read: out, count } = await run({ a: [read], b: [{ ...read, legibility: "illegible" }], judge: [overwrite] });
    expect(count(models.escalation)).toBe(0);
    expect(out.page?.form1099Ints?.[0]?.box1InterestCents).toBe(1250);
    expect(out.page?.w2s).toEqual(page(read).w2s);
    expect(out.page?.legibility).toBe("degraded");
    expect(out.disputeKeys).toEqual(["legibility"]);

    const both = await run({ a: [{ ...read, legibility: "illegible" }], b: [{ ...read, legibility: "illegible" }] });
    expect(both.read.page?.legibility).toBe("illegible");
  });
  it("keeps agreed fields when a legibility flag accompanies a data dispute", async () => {
    const base = { ...envelope, w2s: [employer] };
    const a = { ...base, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const b = { ...base, legibility: "illegible", form1099Ints: [{ ...bank, box1Interest: "21.50" }] };
    const { read: out, calls } = await run({ a: [a], b: [b], judge: [{ form1099Ints: [{ ...bank, box1Interest: "12.56" }] }] });
    expect(calls.filter((call) => call.model === models.escalation)[0]!.prompt).toContain("patch-only");
    expect(out.page?.form1099Ints?.[0]?.box1InterestCents).toBe(1256);
    expect(out.page?.w2s).toEqual(page(a).w2s);
    expect(out.page?.legibility).toBe("degraded");
  });
});

describe("in-flight candidates and HTTP status labels", () => {
  const read = { ...envelope, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
  it("waits for the sibling candidate to record its call before an abort propagates", async () => {
    const controller = new AbortController();
    let bStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      bStarted = resolve;
    });
    const fetchImpl: typeof fetch = async (_url, options) => {
      const body = JSON.parse(String(options?.body));
      if (body.model === models.extractorB) {
        bStarted();
        await new Promise((resolve) => setTimeout(resolve, 40));
        return Response.json({ choices: [{ finish_reason: "stop", message: { content: JSON.stringify(read) } }], usage: { cost: 0.001 } });
      }
      await started;
      controller.abort();
      return Response.json({ choices: [{ finish_reason: "stop", message: { content: "{malformed" } }], usage: { cost: 0.001 } });
    };
    const config = { apiKey: "stub", fetchImpl, signal: controller.signal };
    const telemetry: Parameters<typeof readNativePdf>[0]["telemetry"] = [];
    await expect(
      readNativePdf({
        pdfUrl: "data:application/pdf;base64,AAAA",
        image: null,
        context: { taxYear: 2025, pageNumber: 1, totalPages: 1 },
        models,
        extractor: config,
        decisions: config,
        telemetry,
      }),
    ).rejects.toThrow();
    expect(telemetry.map((call) => call.stage).sort()).toEqual(["extract_a", "extract_b"]);
  });
  it("keeps the HTTP status on candidate telemetry instead of a generic error", async () => {
    const { telemetry } = await run({ a: [402], b: [500], judge: [read] });
    expect(telemetry.find((call) => call.stage === "extract_a")?.error).toBe("http_402");
    expect(telemetry.find((call) => call.stage === "extract_b")?.error).toBe("http_500");
  });
});

describe("verifier hardening: judge cannot hide, duplicate or widen records", () => {
  const w2 = { payerOrEmployerName: "Acme Corp", employeeName: "Alice Smith", box1Wages: "5000.00", box2FedWithheld: "400.00" };
  const lot = (n: number, extra: object = {}) => ({
    source: "1099-b",
    term: "long",
    description: `Lot ${n}`,
    proceeds: `${n}00.77`,
    basis: `${n}0.00`,
    dateAcquired: "2023-01-05",
    dateSold: "2025-03-04",
    ...extra,
  });
  it("promotes a blank page kind to tax_form once confirmed records are merged in", async () => {
    const blank = { ...envelope, pageKind: "blank", taxYear: 2024 };
    const form = { ...envelope, taxYear: 2025, w2s: [w2] };
    const agreedOnly = await run({ a: [{ ...envelope, pageKind: "blank" }], b: [form], judge: [{ w2s: [w2] }] });
    expect(agreedOnly.read.page?.w2s?.[0]?.box1WagesCents).toBe(500000);
    expect(agreedOnly.read.page?.pageKind).toBe("tax_form");
    expect(agreedOnly.read.page?.formTypes).toContain("W-2");

    const judged = await run({ a: [blank], b: [form], judge: [{ w2s: [w2], taxYear: 2025 }] });
    expect(judged.read.page?.w2s).toHaveLength(1);
    expect(judged.read.page?.pageKind).toBe("tax_form");
  });
  it("rejects a judge that returns a locked sibling lot instead of the disputed lot", async () => {
    const a = { ...envelope, capitalLots: [lot(1), lot(2), lot(3)] };
    const b = { ...envelope, capitalLots: [lot(1), lot(2), lot(3, { proceeds: "399.77" })] };
    const echo = await run({ a: [a], b: [b], judge: [{ capitalLots: [lot(1)] }, { capitalLots: [lot(1)] }] });
    const proceeds = (echo.read.page?.capitalLots ?? []).map((row) => row.proceedsCents);
    expect(proceeds.filter((cents) => cents === 10077).length).toBeLessThanOrEqual(1);
    expect(echo.read.page?.legibility === "illegible" || proceeds.includes(30077) || proceeds.includes(39977)).toBe(true);
  });
  it("bounds unpartitioned arrays by the candidates and keeps agreed boxes of a disputed W-2 immutable", async () => {
    const a = { ...envelope, w2s: [w2] };
    const b = { ...envelope, w2s: [{ ...w2, box2FedWithheld: "450.00" }] };
    const invented = await run({ a: [a], b: [b], judge: [{ w2s: [w2, w2, w2] }, { ...envelope, w2s: [w2, w2, w2] }] });
    expect(invented.read.page === undefined || (invented.read.page.w2s?.length ?? 0) <= 1).toBe(true);

    const tampered = await run({ a: [a], b: [b], judge: [{ w2s: [{ ...w2, box1Wages: "9999.00", box2FedWithheld: "420.00" }] }] });
    expect(tampered.read.page?.w2s).toHaveLength(1);
    expect(tampered.read.page?.w2s?.[0]?.box1WagesCents).toBe(500000);
    expect(tampered.read.page?.w2s?.[0]?.box2FedWithheldCents).toBe(42000);
  });
  it("disputes an explicit $0.00 Form 3921/3922 price against an omitted one", () => {
    const iso = { payerOrEmployerName: "Synthetic Co", dateGranted: "2022-01-03", dateExercised: "2025-02-04", sharesTransferred: "10" };
    const price = (fields: object) => page({ form3921s: [{ ...iso, fmvPerShareAtExercise: "9.00", ...fields }] });
    expect(diffNativePages(price({ exercisePricePerShare: "0.00" }), price({}))).toEqual(["form3921s (printed amounts)"]);
    expect(diffNativePages(price({ exercisePricePerShare: "0.00" }), price({ exercisePricePerShare: "0.00" }))).toEqual([]);
    const espp = { payerOrEmployerName: "Synthetic Co", dateGranted: "2022-01-03", datePurchased: "2025-02-04", sharesTransferred: "10" };
    const purchase = (fields: object) => page({ form3922s: [{ ...espp, fmvAtPurchase: "9.00", ...fields }] });
    expect(diffNativePages(purchase({ purchasePricePerShare: "0.00" }), purchase({}))).toEqual(["form3922s (printed amounts)"]);
  });
  it("disputes conflicting employee names under equal wages and never drops a known account or name on subset selection", () => {
    const wages = (employeeName: string) => page({ w2s: [{ ...w2, employeeName }] });
    expect(diffNativePages(wages("ALICE SMITH"), wages("BOB SMITH"))).toEqual(["w2s (printed fields)"]);
    expect(diffNativePages(wages("Alice  Smith."), wages("ALICE SMITH"))).toEqual([]);
    const payer = (payerOrEmployerName: string) => page({ w2s: [{ ...w2, payerOrEmployerName }] });
    expect(diffNativePages(payer("Acme Corp"), payer("Other Inc"))).toEqual(["w2s (printed fields)"]);

    const withAccount = page({ form1099Ints: [{ ...bank, box1Interest: "12.50" }] });
    const noAccount = page({ form1099Ints: [{ payerOrEmployerName: "Synthetic Bank", box1Interest: "12.50" }] });
    expect(pickAgreedNativeRead(noAccount, withAccount).page.form1099Ints?.[0]?.accountLast4).toBe("4321");
    expect(pickAgreedNativeRead(withAccount, noAccount).page.form1099Ints?.[0]?.accountLast4).toBe("4321");
    const unnamed = page({ w2s: [{ ...w2, employeeName: undefined }] });
    expect(pickAgreedNativeRead(unnamed, wages("Alice Smith")).page.w2s?.[0]?.employeeName).toBe("Alice Smith");
  });
  it("propagates illegible when the full-judge fallback declares it or omits a disputed array", async () => {
    const a = { ...envelope, form1099Ints: [{ ...bank, box1Interest: "12.50" }] };
    const b = { ...envelope, form1099Ints: [{ ...bank, box1Interest: "21.50" }] };
    for (const fallback of [{ ...envelope, legibility: "illegible" }, { ...envelope }]) {
      const { read: out } = await run({ a: [a], b: [b], judge: ["{not json", fallback] });
      expect(out.page?.form1099Ints).toBeUndefined();
      expect(out.page?.legibility).toBe("illegible");
    }
  });
});

describe("unsupported and instructions pages are never promoted to tax_form", () => {
  it.each(["unsupported", "instructions"] as const)("keeps %s with stray records un-promoted so downstream skips it", async (pageKind) => {
    const stray = { ...envelope, pageKind, w2s: [employer] };
    const { read } = await run({ a: [stray], b: [stray] });
    expect(read.page?.pageKind).toBe(pageKind);
    expect(read.page?.pageKind).not.toBe("tax_form");
  });
  it("still promotes a blank page to tax_form when the other candidate confirms a W-2", async () => {
    for (const wages of ["1000.00", "5150.94", "99999.99"]) {
      const w2 = { ...employer, box1Wages: wages };
      const form = { ...envelope, w2s: [w2] };
      const { read } = await run({ a: [{ ...envelope, pageKind: "blank" }], b: [form], judge: [{ w2s: [w2] }] });
      expect(read.page?.pageKind).toBe("tax_form");
      expect(read.page?.w2s).toHaveLength(1);
      expect(read.page?.formTypes).toContain("W-2");
    }
  });
});

describe("uncorroborated judgments", () => {
  const form = { ...envelope, w2s: [employer] };
  it("reviews null resolutions of conflicting printed years", async () => {
    for (const judge of [{ taxYear: null }, { ...form, taxYear: null }]) {
      const { read } = await run({ a: [{ ...form, taxYear: 2024 }], b: [{ ...form, taxYear: 2023 }], judge: [judge] });
      expect(read.page?.legibility).toMatch(/degraded|illegible/);
    }
  });
  it.each([
    [503, 503],
    [form, 503],
    [503, form],
  ])("reviews a judge without corroborated wages %j %j", async (a, b) => {
    const { read } = await run({ a: [a], b: [b], judge: [{ ...form, w2s: [{ ...employer, box1Wages: "222" }] }] });
    expect(read.page?.legibility).toBe("degraded");
  });
});

it.each([
  ["form1099Ints", "box1Interest", bank],
  ["form1099Divs", "box1aOrdinaryDividends", bank],
  ["form1099BSummaries", "proceeds", { ...bank, term: "short" }],
] as const)("drops only uncontested empty %s sections", async (key, field, identity) => {
  const candidate = (amount?: string) => ({ ...envelope, w2s: [employer], [key]: [{ ...identity, [field]: amount }] });
  const omitted = { ...envelope, w2s: [employer] };
  for (const empty of [candidate(), candidate("0.00")]) {
    for (const [a, b] of [
      [empty, omitted],
      [omitted, empty],
    ] as const) {
      const { read, count } = await run({ a: [a], b: [b] });
      expect(count(models.escalation)).toBe(0);
      expect(read.page?.[key]).toBeUndefined();
    }
  }
  expect(diffNativePages(page(candidate("0.00")), page(candidate("12.50")))).toHaveLength(1);
});

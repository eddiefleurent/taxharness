import { describe, expect, it } from "vitest";
import { parseNativeTranscription } from "../../src/ai/native-pdf/native-pdf.js";
import { diffNativePages, pickAgreedNativeRead } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { bank, employer, envelope, models, page, run } from "../helpers/native-pdf-run.js";

describe("judge cannot rewrite agreed data", () => {
  const w2 = (extra: object = {}) => ({
    ...employer,
    box12: [{ code: "D", amount: "1000.00" }],
    box13: { retirementPlan: true },
    states: [{ box15State: "CA", box16StateWages: "5150.94", box17StateWithheld: "100.00" }],
    ...extra,
  });
  const judgeOf = (reply: object, a: object, b: object) => run({ a: [a], b: [b], judge: [reply] });

  it("flags the page instead of silently deleting disputed lots when the judge returns too few rows", async () => {
    const lot = (n: number, proceeds: string) => ({ source: "1099-b", term: "long", description: `Lot ${n}`, proceeds, basis: "1.00" });
    const a = { ...envelope, capitalLots: [lot(1, "10.00"), lot(2, "20.00"), lot(3, "30.00")] };
    const b = { ...envelope, capitalLots: [lot(1, "11.00"), lot(2, "21.00"), lot(3, "31.00")] };
    for (const judgeLots of [[], [lot(1, "10.00")]]) {
      const { read } = await judgeOf({ capitalLots: judgeLots }, a, b);
      expect(read.page?.legibility).toBe("illegible");
      expect(read.page?.capitalLots ?? []).toHaveLength(0);
    }
    const ok = await judgeOf({ capitalLots: [lot(1, "10.00"), lot(2, "20.00"), lot(3, "30.00")] }, a, b);
    expect(ok.read.page?.capitalLots).toHaveLength(3);
    expect(ok.read.page?.legibility).toBe("clear");
  });

  it("locks agreed box12, box13, states and both-omitted flags on a 1-to-1 disputed W-2", async () => {
    const a = { ...envelope, w2s: [w2({ box2FedWithheld: "100.00" })] };
    const b = { ...envelope, w2s: [w2({ box2FedWithheld: "900.00" })] };
    const hostile = w2({
      box2FedWithheld: "100.00",
      box12: [{ code: "D", amount: "9999.00" }],
      box13: { retirementPlan: false },
      states: [{ box15State: "NY", box16StateWages: "1.00", box17StateWithheld: "1.00" }],
      voided: true,
      corrected: true,
    });
    const { read } = await judgeOf({ w2s: [hostile] }, a, b);
    const row = read.page?.w2s?.[0];
    expect(row?.box2FedWithheldCents).toBe(10000);
    expect(row).toEqual({ ...page(a).w2s?.[0], box2FedWithheldCents: 10000 });
    expect(row?.voided).toBeUndefined();
    expect(row?.corrected).toBeUndefined();
  });

  it("locks agreed priorYearForm1040 fields on a dependentCount dispute and rejects null deletion", async () => {
    const prior = (dependentCount: number) => ({
      ...envelope,
      pageKind: "prior_year_return",
      priorYearForm1040: {
        variant: "1040",
        filingStatus: "single",
        dependentCount,
        adjustedGrossIncome: "50000.00",
        totalTax: "6000.00",
        shortTermLossCarryforward: "300.00",
      },
    });
    const forged = {
      priorYearForm1040: {
        ...prior(2).priorYearForm1040,
        adjustedGrossIncome: "1.00",
        totalTax: "2.00",
        shortTermLossCarryforward: "0.00",
      },
    };
    const out = await judgeOf(forged, prior(1), prior(2));
    const got = out.read.page?.priorYearForm1040;
    expect(got?.dependentCount).toBe(2);
    expect(got?.adjustedGrossIncomeCents).toBe(5_000_000);
    expect(got?.totalTaxCents).toBe(600_000);
    expect(got?.shortTermLossCarryforwardCents).toBe(30_000);
    const deleted = await judgeOf({ priorYearForm1040: null }, prior(1), prior(2));
    const kept = deleted.read.page?.priorYearForm1040;
    expect(kept?.adjustedGrossIncomeCents ?? 5_000_000).toBe(5_000_000);
    expect(deleted.read.page?.legibility).toBe("illegible");
  });

  it("rejects a judge that omits a shared basis and echoes the locked sibling's proceeds", async () => {
    const lot = (n: number, proceeds: string, basis = "5.00") => ({
      source: "1099-b",
      term: "long",
      description: `Lot ${n}`,
      proceeds,
      basis,
    });
    const a = { ...envelope, capitalLots: [lot(1, "10.00"), lot(2, "20.00")] };
    const b = { ...envelope, capitalLots: [lot(1, "10.00"), lot(2, "21.00")] };
    const echo = { capitalLots: [{ source: "1099-b", term: "long", description: "Lot 2", proceeds: "10.00" }] };
    const { read } = await judgeOf(echo, a, b);
    expect(read.page?.capitalLots).toHaveLength(1);
    expect(read.page?.legibility).toBe("illegible");
  });

  it("treats W-2 states [{}, CA] and [CA] as a dispute", () => {
    const ca = { box15State: "CA", box16StateWages: "100.00", box17StateWithheld: "10.00" };
    const rows = (states: object[]) => page({ w2s: [{ ...employer, states }] });
    expect(diffNativePages(rows([{}, ca]), rows([ca]))).toEqual(["w2s (printed amounts)"]);
    expect(diffNativePages(rows([ca, {}]), rows([ca]))).toEqual([]);
  });

  it("never lets a surviving candidate's read vanish or an illegible_scan triage ship as clear", async () => {
    const read = { ...envelope, w2s: [employer] };
    const dropped = await run({ a: [read], b: [500], judge: [{ ...envelope, form1099Ints: [{ ...bank, box1Interest: "1.00" }] }] });
    expect(dropped.read.page?.legibility).toBe("illegible");
    const invented = await run({
      a: [read],
      b: [500],
      judge: [{ ...envelope, w2s: Array.from({ length: 6 }, (_, n) => ({ ...employer, box1Wages: `${n + 1}.00` })) }],
    });
    expect(invented.read.page?.legibility).toBe("illegible");
    const faithful = await run({ a: [read], b: [500], judge: [read] });
    expect(faithful.read.page?.legibility).toBe("clear");
  });

  it("propagates degraded legibility when merging a richer degraded candidate into a clear one", () => {
    const partial = page({
      form1099Ints: [{ payerOrEmployerName: bank.payerOrEmployerName, box4FedWithheld: "3.00", box1Interest: "12.50" }],
    });
    const richer = parseNativeTranscription(
      JSON.stringify({ ...envelope, legibility: "degraded", form1099Ints: [{ ...bank, box1Interest: "12.50", box4FedWithheld: "3.00" }] }),
    ).page;
    expect(diffNativePages(partial, richer)).toEqual([]);
    expect(pickAgreedNativeRead(partial, richer).page.form1099Ints?.[0]?.accountLast4).toBe(bank.accountLast4);
    expect(pickAgreedNativeRead(partial, richer).page.legibility).toBe("degraded");
    expect(pickAgreedNativeRead(richer, partial).page.legibility).toBe("degraded");
  });
});

describe("structural judge guards", () => {
  const candidate = (amount: string, name: string, wages: string) => ({
    ...employer,
    payerOrEmployerName: name,
    box1Wages: wages,
    states: [{ box15State: "CA", box16StateWages: wages, box17StateWithheld: amount }],
    box13: { retirementPlan: true, statutoryEmployee: amount === "2.00" },
    box12: [
      { code: "D", amount: wages },
      { code: "C", amount },
    ],
  });
  it.each([false, true])("locks each nested agreement across reordered rows, fallback %s", async (fallback) => {
    const rows = (amount: string) => [candidate(amount, "Alpha", "500.00"), candidate(amount, "Beta", "600.00")];
    const a = { ...envelope, w2s: rows("1.00") };
    const b = { ...envelope, w2s: rows("2.00").reverse() };
    const patch = {
      w2s: rows("2.00")
        .reverse()
        .map((row) => ({
          ...row,
          voided: true,
          states: [{ box15State: "NY", box16StateWages: "1.00", box17StateWithheld: "2.00" }],
          box13: { retirementPlan: false, statutoryEmployee: true },
          box12: [
            { code: "C", amount: "2.00" },
            { code: "D", amount: "1.00" },
          ],
        })),
    };
    const { read } = await run({ a: [a], b: [b], judge: fallback ? ["bad", { ...envelope, ...patch }] : [patch] });
    if (fallback) {
      expect(read.page?.legibility).toBe("illegible");
      return;
    }
    expect(read.page?.w2s).toEqual(page({ w2s: rows("2.00").map((row) => ({ ...row, box12: row.box12.reverse() })) }).w2s);
  });
  it("locks universally absent flags with unequal counts and reviews total loss", async () => {
    const a = { ...envelope, w2s: [employer] };
    const b = {
      ...envelope,
      w2s: [
        { ...employer, box1Wages: "1.00" },
        { ...employer, box1Wages: "2.00", voided: false },
      ],
    };
    const out = await run({ a: [a], b: [b], judge: [{ w2s: [{ ...employer, voided: true }] }] });
    expect(out.read.page?.w2s?.[0]?.voided).toBeUndefined();
    expect(out.read.page?.w2s).toHaveLength(1);
    for (const [first, second] of [
      [a, envelope],
      [envelope, a],
    ] as const) {
      const dropped = await run({ a: [first], b: [second], judge: [{ w2s: [] }] });
      expect(dropped.read.page?.legibility).toBe("illegible");
      expect(dropped.read.page?.w2s ?? []).toHaveLength(0);
    }
    const unpatched = await run({ a: [a], b: [envelope], judge: ["bad", { ...envelope, w2s: [] }] });
    expect(unpatched.read.page?.legibility).toBe("illegible");
  });
  it("guards additions, voids and degraded survivor reads", async () => {
    const a = { ...envelope, w2s: [employer] };
    for (const change of [
      { w2s: Array(4).fill(employer) },
      { form1099Ints: [{ ...bank, box1Interest: "5.00" }] },
      { w2s: [{ ...employer, voided: true }] },
    ]) {
      const { read } = await run({ a: [a], b: [500], judge: [{ ...a, ...change }] });
      expect(read.page?.legibility).toBe("illegible");
    }
    expect((await run({ a: [{ ...a, legibility: "degraded" }], b: [500], judge: [a] })).read.page?.legibility).toBe("degraded");
  });
  it("distinguishes same-amount siblings by identity", async () => {
    const lot = (accountLast4: string, proceeds: string) => ({
      source: "1099-b",
      term: "long",
      description: "Synthetic",
      accountLast4,
      proceeds,
      basis: "1.00",
    });
    const locked = lot("1111", "5.00");
    const a = { ...envelope, capitalLots: [locked, lot("2222", "5.00")] };
    const b = { ...envelope, capitalLots: [locked, lot("2222", "6.00")] };
    const echo = await run({ a: [a], b: [b], judge: [{ capitalLots: [locked] }] });
    expect(echo.read.page?.capitalLots).toEqual(page({ capitalLots: [locked] }).capitalLots);
    expect(echo.read.page?.legibility).toBe("illegible");
    expect((await run({ a: [a], b: [b], judge: [{ capitalLots: [a.capitalLots[1]] }] })).read.page?.capitalLots).toEqual(
      page(a).capitalLots,
    );
  });
  it("disputes nested explicit zero against nonzero in either direction", () => {
    const read = (stateTaxWithheld: string) => page({ form1099Ints: [{ ...bank, states: [{ stateTaxWithheld }] }] });
    for (const [x, y] of [
      ["0.00", "100.00"],
      ["100.00", "0.00"],
    ] as const)
      expect(diffNativePages(read(x), read(y))).toEqual(["form1099Ints (printed amounts)"]);
  });
});

describe("disputed record boundaries", () => {
  const lot = (proceeds: string, term: string, basis: string) => ({
    source: "1099-b",
    description: "AAPL",
    dateSold: "2025-04-01",
    dateAcquired: "VARIOUS",
    proceeds,
    term,
    basis,
  });
  const lots = (capitalLots: object[]) => ({ ...envelope, capitalLots });
  it("pairs reversed VARIOUS lots by corroborated proceeds and term", async () => {
    const first = lot("100", "long", "10"),
      second = lot("200", "short", "20");
    const other = [
      { ...second, basis: "22" },
      { ...first, basis: "11" },
    ];
    for (const b of [other, [...other].reverse()]) {
      const { read, calls } = await run({
        a: [lots([first, second])],
        b: [lots(b)],
        judge: [
          {
            capitalLots: [
              { ...second, basis: "23" },
              { ...first, basis: "13" },
            ],
          },
        ],
      });
      expect(calls).toHaveLength(3);
      expect(read.page?.capitalLots).toMatchObject([
        { proceedsCents: 10000, term: "long", basisCents: 1300 },
        { proceedsCents: 20000, term: "short", basisCents: 2300 },
      ]);
    }
  });
  it("rejects a judge tie even when the candidate pairs are unique", async () => {
    const pair = (basis: string) => [lot("100", "long", basis), lot("200", "long", basis)];
    const rows = ["15", "25"].map((basis) => ({ ...lot("100", "long", basis), proceeds: null }));
    const { read, calls } = await run({ a: [lots(pair("10"))], b: [lots(pair("11"))], judge: [{ capitalLots: rows }, lots(rows)] });
    expect(calls).toHaveLength(3);
    expect(read.page?.legibility).toBe("illegible");
    expect(read.page?.capitalLots ?? []).toEqual([]);
  });
  it("rejects indistinguishable lots in both judgments", async () => {
    const pair = (x: string, y: string) => [lot("100", "long", x), lot("100", "long", y)];
    const rows = pair("15", "25");
    const { read } = await run({ a: [lots(pair("10", "20"))], b: [lots(pair("11", "21"))], judge: [{ capitalLots: rows }, lots(rows)] });
    expect(read.page?.legibility).toBe("illegible");
    expect(read.page?.capitalLots ?? []).toEqual([]);
  });
  const wages = { ...envelope, w2s: [employer] };
  const withheld = { ...employer, box2FedWithheld: "5000.00" };
  it("requires patch adjudication of uncorroborated withholding", async () => {
    const { calls, read } = await run({
      a: [wages],
      b: [{ ...envelope, w2s: [withheld] }],
      judge: [{ w2s: [{ ...employer, box2FedWithheld: "4000.00" }] }],
    });
    expect(calls).toHaveLength(3);
    expect(read.page?.w2s?.[0]?.box2FedWithheldCents).toBe(400000);
  });
  it("keeps judge-added money on a one-sided W-2 without introducing flags", async () => {
    const { read } = await run({ a: [wages], b: [envelope], judge: [{ w2s: [{ ...withheld, voided: true, corrected: true }] }] });
    expect(read.page?.w2s).toEqual(page({ w2s: [withheld] }).w2s);
  });
  it("marks a dropped one-sided prior return for review", async () => {
    const prior = { ...envelope, pageKind: "prior_year_return", priorYearForm1040: { variant: "1040", totalTax: "100.00" } };
    for (const judge of [[{ priorYearForm1040: null }], [{}, envelope]]) {
      const { read } = await run({ a: [prior], b: [envelope], judge });
      expect(read.page?.priorYearForm1040).toBeUndefined();
      expect(read.page?.legibility).toBe("illegible");
    }
  });
  it.each([402, 429, 503])("stops after HTTP %i and preserves agreed records", async (status) => {
    const { calls, read } = await run({
      a: [{ ...wages, form1099Ints: [{ ...bank, box1Interest: "12" }] }],
      b: [wages],
      judge: [status, wages],
    });
    expect(calls).toHaveLength(3);
    expect(read.page?.legibility).toBe("illegible");
    expect(read.page?.w2s).toEqual(page(wages).w2s);
    expect(read.page?.form1099Ints).toBeUndefined();
  });
});

describe("disputed W-2 restoration", () => {
  it("aligns reordered employers across cosmetic name changes", async () => {
    const rows = (name: string, amount: string) => [
      { ...employer, payerOrEmployerName: name, box2FedWithheld: amount },
      { ...employer, payerOrEmployerName: "Beta", box2FedWithheld: amount },
    ];
    const a = { ...envelope, w2s: rows("ACME INC", "1.00") };
    const b = { ...envelope, w2s: rows("Acme Inc.", "2.00").reverse() };
    const { read, count } = await run({ a: [a], b: [b], judge: [{ w2s: b.w2s }] });
    expect(read.page?.w2s?.map((row) => row.payerOrEmployerName)).toEqual(["Acme Inc.", "Beta"]);
    expect(count(models.escalation)).toBe(1);
  });
  it.each([0, 2])("rejects %i copies of a single disputed code", async (n) => {
    const row = (amount: string, copies = 1) => ({ ...employer, box12: Array.from({ length: copies }, () => ({ code: "D", amount })) });
    const candidate = (amount: string) => ({ ...envelope, w2s: [row(amount)] });
    const patch = { w2s: [row("2.00", n)] };
    const { read } = await run({ a: [candidate("1.00")], b: [candidate("2.00")], judge: [patch, { ...envelope, ...patch }] });
    expect(read.page?.legibility).toBe("illegible");
  });
  it("accepts a valid 1099-K judge patch with agreed CA plus disputed CA and NV rows sharing the same amount", async () => {
    const kRow = (accountLast4: string, state: string, box1aGrossAmount: string) => ({
      payerOrEmployerName: "Synthetic Processor",
      accountLast4,
      state,
      box1aGrossAmount,
    });
    const agreedCa = kRow("1111", "CA", "1000.00");
    const disputedCa = kRow("2222", "CA", "1000.00");
    const disputedNv = kRow("3333", "NV", "1000.00");
    const a = { ...envelope, form1099Ks: [agreedCa, disputedCa, kRow("3333", "NV", "3000.00")] };
    const b = { ...envelope, form1099Ks: [agreedCa, kRow("2222", "CA", "2000.00"), disputedNv] };
    const { read } = await run({ a: [a], b: [b], judge: [{ form1099Ks: [disputedCa, disputedNv] }] });
    expect(read.page?.legibility).toBe("clear");
    expect(read.page?.form1099Ks).toEqual(page({ form1099Ks: [agreedCa, disputedCa, disputedNv] }).form1099Ks);
  });
});

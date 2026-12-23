import { describe, expect, it } from "vitest";
import type { SourceFormat } from "../../src/pipeline/dedupe.js";
import {
  accountsConflict,
  dropMatchedIncome,
  type IncomeEntry,
  type IncomeMatchOptions,
  payersCompatible,
  reconcileStructuredIncome,
} from "../../src/pipeline/structured-digest.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import type { Form1099Int } from "../../src/tax/core/schemas.js";
import type { ReturnOptions } from "../../src/ui/review/ReturnBar.js";
import { runLocalDeterministicIngest } from "../../src/ui/upload/local-ingest.js";
import { consolidatedCsv, dollars, incomeXlsx } from "../helpers/dedup-upload-fixtures.js";
import type { makeXlsx } from "../helpers/excel-fixtures.js";
import { runAsyncProperty, SeededRng } from "../helpers/property-harness.js";

const OPTIONS: ReturnOptions = { taxYear: 2025, filingStatus: "mfj", state: "NC", roundingMode: "cents" };
const XLSX_TYPE = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const csvFile = (name: string, text: string) => new File([text], name, { type: "text/csv" });
const xlsxFile = (name: string, bytes: ReturnType<typeof makeXlsx>) => new File([bytes], name, { type: XLSX_TYPE });

async function ingest(files: File[]) {
  const outcome = await runLocalDeterministicIngest(files, OPTIONS);
  if (outcome.kind !== "local") throw new Error("expected local ingest");
  return outcome.data;
}

const distinctSorted = (values: readonly number[]) => [...new Set(values)].sort((a, b) => a - b);

describe("same-format overlapping consolidated imports", () => {
  it("property: overlapping CSV 1099-INT and 1099-DIV uploads count each distinct record once", async () => {
    await runAsyncProperty({
      name: "overlapping consolidated csv uploads",
      runs: 8,
      baseSeed: 0xd0_0003,
      generate: (rng) => {
        const base = rng.int(10_000, 400_000);
        return { first: [base, base + 111], second: [base, base + 111, base + 222], payer: rng.pick(["Fidelity", "Schwab", "Vanguard"]) };
      },
      check: async ({ first, second, payer }) => {
        const rowsOf = (kind: "INT" | "DIV", amounts: readonly number[]) =>
          consolidatedCsv(
            kind,
            amounts.map((cents) => ({ payer, account: "", cents })),
          );
        const data = await ingest([
          csvFile(`${payer}_part1.csv`, `${rowsOf("INT", first)}\n\n${rowsOf("DIV", first)}`),
          csvFile(`${payer}_part2.csv`, `${rowsOf("INT", second)}\n\n${rowsOf("DIV", second)}`),
        ]);
        const union = distinctSorted([...first, ...second]);
        expect((data.taxInput.form1099Ints ?? []).map((int) => int.box1InterestCents).sort((a, b) => a - b)).toEqual(union);
        expect(sumSafeCents((data.taxInput.form1099Divs ?? []).map((div) => div.box1aOrdinaryDividendsCents))).toBe(sumSafeCents(union));
        expect(data.importWarnings.some((warning) => /repeat records from an earlier CSV or spreadsheet/.test(warning.message))).toBe(true);
      },
    });
  });

  it("property: overlapping XLSX 1099-INT and 1099-DIV uploads count each distinct record once", async () => {
    await runAsyncProperty({
      name: "overlapping consolidated xlsx uploads",
      runs: 6,
      baseSeed: 0xd0_0004,
      generate: (rng) => {
        const base = rng.int(10_000, 400_000);
        return { first: [base, base + 111], second: [base + 111, base + 222] };
      },
      check: async ({ first, second }) => {
        const data = await ingest([
          xlsxFile("Fidelity_a.xlsx", incomeXlsx("INT", first)),
          xlsxFile("Fidelity_b.xlsx", incomeXlsx("INT", second)),
          xlsxFile("Fidelity_c.xlsx", incomeXlsx("DIV", first)),
          xlsxFile("Fidelity_d.xlsx", incomeXlsx("DIV", second)),
        ]);
        const union = distinctSorted([...first, ...second]);
        expect((data.taxInput.form1099Ints ?? []).map((int) => int.box1InterestCents).sort((a, b) => a - b)).toEqual(union);
        expect((data.taxInput.form1099Divs ?? []).map((div) => div.box1aOrdinaryDividendsCents).sort((a, b) => a - b)).toEqual(union);
      },
    });
  });
});

describe("same-format import non-regression", () => {
  it("keeps identical rows inside one file and distinct account numbers across files", async () => {
    const twin = consolidatedCsv("INT", [
      { payer: "Fidelity", account: "", cents: 7_700 },
      { payer: "Fidelity", account: "", cents: 7_700 },
    ]);
    const accountA = consolidatedCsv("INT", [{ payer: "Fidelity", account: "111222333", cents: 9_900 }]);
    const accountB = consolidatedCsv("INT", [{ payer: "Fidelity", account: "444555666", cents: 9_900 }]);
    const data = await ingest([csvFile("twin.csv", twin), csvFile("acct-a.csv", accountA), csvFile("acct-b.csv", accountB)]);
    expect((data.taxInput.form1099Ints ?? []).map((int) => int.box1InterestCents).sort((a, b) => a - b)).toEqual([
      7_700, 7_700, 9_900, 9_900,
    ]);
  });

  it("keeps a CSV record and an XLSX record with the same amounts and warns about the cross-format overlap", async () => {
    const cents = 31_415;
    const data = await ingest([
      csvFile("Fidelity.csv", consolidatedCsv("INT", [{ payer: "Fidelity", account: "", cents }])),
      xlsxFile("Fidelity.xlsx", incomeXlsx("INT", cents)),
    ]);
    expect(data.taxInput.form1099Ints).toHaveLength(2);
    expect(
      data.importWarnings.some((warning) =>
        new RegExp(`Possible duplicate 1099-INT record for \\$${dollars(cents).replace(".", "\\.")}`).test(warning.message),
      ),
    ).toBe(true);
  });

  it("keeps same-payer records owned by the primary and the spouse", async () => {
    const base: Form1099Int = {
      id: "int-1",
      payer: "Fidelity",
      box1InterestCents: 5_000,
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    };
    const sink = { duplicatesDropped: 0, importWarnings: [] };
    const first = reconcileStructuredIncome([{ ...base, owner: "primary" }], [], "csv", sink, "a.csv");
    const second = reconcileStructuredIncome([{ ...base, id: "int-2", owner: "spouse" }], [], "csv", sink, "a.csv");
    const third = reconcileStructuredIncome([{ ...base, id: "int-3", owner: "spouse" }], [], "csv", sink, "a.csv");
    expect([first.ints.length, second.ints.length, third.ints.length, sink.duplicatesDropped]).toEqual([1, 1, 0, 1]);
  });

  it("never falsely matches unrelated banks or generic filenames", async () => {
    expect(payersCompatible("First Bank", "First Citizens Bank")).toBe(false);
    expect(payersCompatible("American Bank", "American Express")).toBe(false);
    expect(payersCompatible("Capital Group", "Capital One")).toBe(false);
    expect(payersCompatible("Union Bank", "Credit Union")).toBe(false);
    expect(payersCompatible("1099-int-1", "1099-int-2")).toBe(false);
    expect(payersCompatible("First National Bank", "First National Bank")).toBe(true);
    expect(payersCompatible("Unknown", "Unknown")).toBe(false);
    const data = await ingest([
      csvFile("1099-int-1.csv", consolidatedCsv("INT", [{ payer: "", account: "", cents: 4_200 }])),
      csvFile("1099-int-2.csv", consolidatedCsv("INT", [{ payer: "", account: "", cents: 4_200 }])),
      csvFile("interest_bank1.csv", consolidatedCsv("INT", [{ payer: "", account: "", cents: 6_300 }])),
      csvFile("interest_bank2.csv", consolidatedCsv("INT", [{ payer: "", account: "", cents: 6_300 }])),
    ]);
    expect((data.taxInput.form1099Ints ?? []).map((int) => int.box1InterestCents).sort((a, b) => a - b)).toEqual([
      4_200, 4_200, 6_300, 6_300,
    ]);
  });
});

function linearDropMatchedIncome<T>(
  incoming: readonly T[],
  pool: readonly IncomeEntry[],
  entryOf: (record: T) => IncomeEntry,
  options: IncomeMatchOptions = {},
): { kept: T[]; dropped: T[] } {
  const claimed = new Set<number>();
  const kept: T[] = [];
  const dropped: T[] = [];
  for (const record of incoming) {
    const entry = entryOf(record);
    const index = pool.findIndex(
      (candidate, position) =>
        !claimed.has(position) &&
        candidate.key === entry.key &&
        (!options.sameFormatOnly || candidate.format === entry.format) &&
        !accountsConflict(candidate.account, entry.account) &&
        payersCompatible(candidate.payer, entry.payer),
    );
    if (index < 0) {
      kept.push(record);
      continue;
    }
    claimed.add(index);
    dropped.push(record);
  }
  return { kept, dropped };
}

describe("indexed income deduplication pool", () => {
  it("handles same-amount collisions across distinct payers, full/masked/empty accounts, placeholders, and subset/superset names", () => {
    const entryOf = (item: IncomeEntry & { id: string }): IncomeEntry => item;
    const pool: IncomeEntry[] = [
      { key: "k1", payer: "Alpha Bank", account: "111222333", format: "csv" },
      { key: "k1", payer: "Beta Bank", account: "444555666", format: "csv" },
      { key: "k1", payer: "Vanguard Marketing", account: "999887766", format: "csv" },
      { key: "k1", payer: "Charles Schwab", account: "xx-4321", format: "csv" },
      { key: "k1", payer: "Fidelity", account: "", format: "csv" },
      { key: "k1", payer: "Unknown", account: "", format: "csv" },
      { key: "k1", payer: "Unknown Payer", account: "", format: "csv" },
      { key: "k1", payer: "First National Bank", account: "ira-main", format: "csv" },
      { key: "k1", payer: "Mercury Venus Earth Mars Jupiter Saturn Uranus", account: "777888999", format: "csv" },
    ];
    const incoming: (IncomeEntry & { id: string })[] = [
      { id: "distinct-payer", key: "k1", payer: "Gamma Bank", account: "111222333", format: "csv" },
      { id: "distinct-9digit", key: "k1", payer: "Alpha Bank", account: "111222334", format: "csv" },
      { id: "masked-4digit-hit", key: "k1", payer: "Vanguard", account: "7766", format: "csv" },
      { id: "superset-masked-hit", key: "k1", payer: "Charles Schwab Institutional Services", account: "55554321", format: "csv" },
      { id: "empty-account-hit", key: "k1", payer: "Fidelity", account: "123456789", format: "csv" },
      { id: "empty-account-second-kept", key: "k1", payer: "Fidelity", account: "123456789", format: "csv" },
      { id: "placeholder-unknown", key: "k1", payer: "Unknown", account: "", format: "csv" },
      { id: "placeholder-unknown-payer", key: "k1", payer: "Unknown Payer", account: "", format: "csv" },
      { id: "zero-token-exact", key: "k1", payer: "First National Bank", account: "IRA-MAIN", format: "csv" },
      { id: "zero-token-nondigit-conflict", key: "k1", payer: "First National Bank", account: "ira-alt", format: "csv" },
      { id: "long-payer-subset", key: "k1", payer: "Mercury Venus Earth Mars Jupiter Saturn", account: "8999", format: "csv" },
      { id: "wrong-format", key: "k1", payer: "Beta Bank", account: "444555666", format: "spreadsheet" },
    ];
    const result = dropMatchedIncome(incoming, pool, entryOf, { sameFormatOnly: true });
    const oracle = linearDropMatchedIncome(incoming, pool, entryOf, { sameFormatOnly: true });
    expect(result.kept.map((item) => item.id)).toEqual(oracle.kept.map((item) => item.id));
    expect(result.dropped.map((item) => item.id)).toEqual(oracle.dropped.map((item) => item.id));
    expect(result.dropped.map((item) => item.id)).toEqual([
      "masked-4digit-hit",
      "superset-masked-hit",
      "empty-account-hit",
      "placeholder-unknown-payer",
      "zero-token-exact",
      "long-payer-subset",
    ]);
  });

  it("property: matches linear pool.findIndex oracle across random keys, payers, accounts, and formats", () => {
    const rng = new SeededRng(0xd0_1001);
    const payers = [
      "",
      "Unknown",
      "Unknown Payer",
      "N/A",
      "Brokerage",
      "First National Bank",
      "First Bank",
      "Fidelity",
      "Fidelity Investments",
      "Vanguard",
      "Vanguard Marketing",
      "Charles Schwab",
      "Charles Schwab Institutional",
      "Alpha Beta Gamma Delta Epsilon Zeta Eta",
      "Alpha Beta Gamma Delta Epsilon Zeta",
      "Alpha Beta Gamma Delta Epsilon Zeta Eta Theta",
    ];
    const accounts = ["", "123456789", "999996789", "123450000", "6789", "789", "89", "9", "0000", "xx-6789", "ira-a", "IRA-A", "ira-b"];
    const formats: (SourceFormat | undefined)[] = ["csv", "spreadsheet", "txf", undefined];
    const keys = ["k0", "k1", "k2"];
    for (let run = 0; run < 40; run++) {
      const pool: IncomeEntry[] = Array.from({ length: rng.int(0, 35) }, () => ({
        key: rng.pick(keys),
        payer: rng.pick(payers),
        account: rng.pick(accounts),
        format: rng.pick(formats),
      }));
      const incoming = Array.from({ length: rng.int(0, 35) }, (_, idx) => ({
        id: `inc-${idx}`,
        key: rng.pick(keys),
        payer: rng.pick(payers),
        account: rng.pick(accounts),
        format: rng.pick(formats),
      }));
      for (const sameFormatOnly of [false, true]) {
        const actual = dropMatchedIncome(incoming, pool, (item) => item, { sameFormatOnly });
        const expected = linearDropMatchedIncome(incoming, pool, (item) => item, { sameFormatOnly });
        expect(actual.kept.map((item) => item.id)).toEqual(expected.kept.map((item) => item.id));
        expect(actual.dropped.map((item) => item.id)).toEqual(expected.dropped.map((item) => item.id));
      }
    }
  });

  it("drops repeats across three uploaded files without leaking claimed state between reconcileStructuredIncome calls", () => {
    const record = (id: string): Form1099Int => ({
      id,
      payer: "Fidelity",
      box1InterestCents: 12_345,
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    });
    const sink = { duplicatesDropped: 0, importWarnings: [] };
    const first = reconcileStructuredIncome([record("a1")], [], "csv", sink, "file1.csv");
    const second = reconcileStructuredIncome([record("b1")], [], "csv", sink, "file2.csv");
    const third = reconcileStructuredIncome([record("c1")], [], "csv", sink, "file3.csv");
    expect([first.ints.length, second.ints.length, third.ints.length, sink.duplicatesDropped]).toEqual([1, 0, 0, 2]);
  });

  it("scales linearly on 2,500+2,500 same-amount rows with distinct payers and distinct accounts", () => {
    const count = 2_500;
    const makeInt = (id: string, payer: string): Form1099Int => ({
      id,
      payer,
      box1InterestCents: 10_000,
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    });

    const alphaTag = (n: number): string => {
      let value = n;
      let tag = "";
      for (let step = 0; step < 4; step++) {
        tag = String.fromCharCode(97 + (value % 26)) + tag;
        value = Math.floor(value / 26);
      }
      return tag;
    };
    const distinctPayerSink = { duplicatesDropped: 0, importWarnings: [] };
    const batchA = Array.from({ length: count }, (_, i) => makeInt(`a-${i}`, `North${alphaTag(i)} Bank`));
    const batchB = Array.from({ length: count }, (_, i) => makeInt(`b-${i}`, `South${alphaTag(i)} Bank`));
    const payerStart = performance.now();
    const resA = reconcileStructuredIncome(batchA, [], "csv", distinctPayerSink, "payers-a.csv");
    const resB = reconcileStructuredIncome(batchB, [], "csv", distinctPayerSink, "payers-b.csv");
    const payerElapsedMs = performance.now() - payerStart;
    expect(resA.ints).toHaveLength(count);
    expect(resB.ints).toHaveLength(count);
    expect(distinctPayerSink.duplicatesDropped).toBe(0);
    expect(payerElapsedMs).toBeLessThan(2_000);

    const identities = new WeakMap<object, { account: string; payer: string }>();
    const acctSink = { duplicatesDropped: 0, importWarnings: [], tabularIncomeIdentities: identities };
    const acctBatchA = Array.from({ length: count }, (_, i) => {
      const rec = makeInt(`aa-${i}`, "Fidelity");
      identities.set(rec, { payer: "Fidelity", account: String(100_000_000 + i) });
      return rec;
    });
    const acctBatchB = Array.from({ length: count }, (_, i) => {
      const rec = makeInt(`ab-${i}`, "Fidelity");
      identities.set(rec, { payer: "Fidelity", account: String(200_000_000 + i) });
      return rec;
    });
    const acctStart = performance.now();
    const acctResA = reconcileStructuredIncome(acctBatchA, [], "csv", acctSink, "acct-a.csv");
    const acctResB = reconcileStructuredIncome(acctBatchB, [], "csv", acctSink, "acct-b.csv");
    const acctElapsedMs = performance.now() - acctStart;
    expect(acctResA.ints).toHaveLength(count);
    expect(acctResB.ints).toHaveLength(count);
    expect(acctSink.duplicatesDropped).toBe(0);
    expect(acctElapsedMs).toBeLessThan(2_000);
  });

  it("scales linearly on 5,000+5,000 shared-token payer supersets and >6-token subsets", () => {
    const count = 5_000;
    const alphaTag = (n: number): string => {
      let value = n;
      let tag = "";
      for (let step = 0; step < 4; step++) {
        tag = String.fromCharCode(97 + (value % 26)) + tag;
        value = Math.floor(value / 26);
      }
      return tag;
    };
    const poolDistinctAcct: IncomeEntry[] = Array.from({ length: count }, (_, i) => ({
      key: "k",
      payer: `Fidelity Branch${alphaTag(i)}`,
      account: String(100_000_000 + i),
    }));
    const incDistinctAcct: IncomeEntry[] = Array.from({ length: count }, (_, i) => ({
      key: "k",
      payer: "Fidelity",
      account: String(200_000_000 + i),
    }));
    const t0 = performance.now();
    const resDistinct = dropMatchedIncome(incDistinctAcct, poolDistinctAcct, (x) => x);
    expect(resDistinct.dropped).toHaveLength(0);
    expect(performance.now() - t0).toBeLessThan(2_000);

    const poolEmptyAcct: IncomeEntry[] = Array.from({ length: count }, (_, i) => ({
      key: "k",
      payer: `Fidelity Branch${alphaTag(i)}`,
      account: "",
    }));
    const incEmptyAcct: IncomeEntry[] = Array.from({ length: count }, () => ({ key: "k", payer: "Fidelity", account: "" }));
    const t1 = performance.now();
    const resEmpty = dropMatchedIncome(incEmptyAcct, poolEmptyAcct, (x) => x);
    expect(resEmpty.dropped).toHaveLength(count);
    expect(performance.now() - t1).toBeLessThan(2_000);

    const incLongSubset: IncomeEntry[] = Array.from({ length: count }, (_, i) => ({
      key: "k",
      payer: `Fidelity Alpha Beta Gamma Delta Epsilon Zeta${alphaTag(i)}`,
      account: "",
    }));
    const t2 = performance.now();
    const resLong = dropMatchedIncome(incLongSubset, poolEmptyAcct, (x) => x);
    expect(resLong.dropped).toHaveLength(0);
    expect(performance.now() - t2).toBeLessThan(2_000);
  });

  it("bounds 5,000 vs 5,000 unmatched 50-token payers while preserving exact >12-token matches", () => {
    const count = 5_000;
    const alphaTag = (n: number): string => {
      let value = n;
      let tag = "";
      for (let step = 0; step < 4; step++) {
        tag = String.fromCharCode(97 + (value % 26)) + tag;
        value = Math.floor(value / 26);
      }
      return tag;
    };
    const shared49 = Array.from({ length: 49 }, (_, i) => `tok${alphaTag(i)}`).join(" ");
    const pool: IncomeEntry[] = Array.from({ length: count }, (_, i) => ({
      key: "k",
      payer: `${shared49} pool${alphaTag(i)}`,
      account: "",
    }));
    const incoming: IncomeEntry[] = Array.from({ length: count }, (_, i) => ({
      key: "k",
      payer: `${shared49} inc${alphaTag(i)}`,
      account: "",
    }));
    const t0 = performance.now();
    const res = dropMatchedIncome(incoming, pool, (x) => x);
    expect(res.dropped).toHaveLength(0);
    expect(res.kept).toHaveLength(count);
    expect(performance.now() - t0).toBeLessThan(2_000);

    const exactReordered: IncomeEntry = { key: "k", payer: `pool${alphaTag(0)} ${shared49}`, account: "" };
    const exactRes = dropMatchedIncome([exactReordered], [pool[0] ?? exactReordered], (x) => x);
    expect(exactRes.dropped).toHaveLength(1);
    expect(exactRes.kept).toHaveLength(0);
  });

  it("bounds unmatched 2-token and 3-token superset queries via negative caching and scan budget without poisoning account matches", () => {
    const alphaTag = (n: number): string => {
      let value = n;
      let tag = "";
      for (let step = 0; step < 4; step++) {
        tag = String.fromCharCode(97 + (value % 26)) + tag;
        value = Math.floor(value / 26);
      }
      return tag;
    };
    const half = 2_500;
    const pool: IncomeEntry[] = [
      ...Array.from({ length: half }, (_, i) => ({ key: "k", payer: `Fidelity Alpha Branch${alphaTag(i)}`, account: "" })),
      ...Array.from({ length: half }, (_, i) => ({ key: "k", payer: `Schwab Beta Branch${alphaTag(i)}`, account: "" })),
    ];
    const incTwoToken: IncomeEntry[] = Array.from({ length: 5_000 }, () => ({ key: "k", payer: "Fidelity Schwab", account: "" }));
    const t0 = performance.now();
    const resTwo = dropMatchedIncome(incTwoToken, pool, (x) => x);
    expect(resTwo.dropped).toHaveLength(0);
    expect(performance.now() - t0).toBeLessThan(1_000);

    const incThreeToken: IncomeEntry[] = Array.from({ length: 5_000 }, () => ({ key: "k", payer: "Fidelity Alpha Schwab", account: "" }));
    const t1 = performance.now();
    const resThree = dropMatchedIncome(incThreeToken, pool, (x) => x);
    expect(resThree.dropped).toHaveLength(0);
    expect(performance.now() - t1).toBeLessThan(1_000);

    const groupA = Array.from({ length: 20 }, (_, i) => `gaa${alphaTag(i)}`);
    const groupB = Array.from({ length: 20 }, (_, i) => `gbb${alphaTag(i)}`);
    const budgetPool: IncomeEntry[] = [
      ...Array.from({ length: half }, (_, i) => ({ key: "k", payer: `${groupA.slice(0, 10).join(" ")} leafa${alphaTag(i)}`, account: "" })),
      ...Array.from({ length: half }, (_, i) => ({ key: "k", payer: `${groupB.slice(0, 10).join(" ")} leafb${alphaTag(i)}`, account: "" })),
    ];
    const distinctQueries: IncomeEntry[] = [];
    for (let a = 0; a < 10 && distinctQueries.length < 5_000; a++) {
      for (let b = 0; b < 10 && distinctQueries.length < 5_000; b++) {
        for (let c = b + 1; c < 10 && distinctQueries.length < 5_000; c++) {
          distinctQueries.push({ key: "k", payer: `${groupA[a]} ${groupB[b]} ${groupB[c]}`, account: "" });
        }
      }
    }
    const t2 = performance.now();
    const resBudget = dropMatchedIncome(distinctQueries, budgetPool, (x) => x);
    expect(resBudget.dropped).toHaveLength(0);
    expect(resBudget.kept).toHaveLength(distinctQueries.length);
    expect(performance.now() - t2).toBeLessThan(1_000);

    const acctRes = dropMatchedIncome(
      [
        { id: "miss-acct", key: "k", payer: "Fidelity Beta", account: "111111111" },
        { id: "hit-acct", key: "k", payer: "Fidelity Beta", account: "222222222" },
      ],
      [{ key: "k", payer: "Fidelity Beta Gamma", account: "222222222" }],
      (x) => x,
    );
    expect(acctRes.kept.map((x) => x.id)).toEqual(["miss-acct"]);
    expect(acctRes.dropped.map((x) => x.id)).toEqual(["hit-acct"]);
  });

  it("reuses the payer index across 200 files in reconcileStructuredIncome without leaking claimed state", () => {
    const fileCount = 200;
    const rowsPerFile = 50;
    const alphaTag = (n: number): string => {
      let value = n;
      let tag = "";
      for (let step = 0; step < 4; step++) {
        tag = String.fromCharCode(97 + (value % 26)) + tag;
        value = Math.floor(value / 26);
      }
      return tag;
    };
    const makeInt = (id: string, payer: string): Form1099Int => ({
      id,
      payer,
      box1InterestCents: 10_000,
      box3UsTreasuryInterestCents: 0,
      box4FedWithheldCents: 0,
      box8TaxExemptInterestCents: 0,
    });
    const sink = { duplicatesDropped: 0, importWarnings: [] };
    const firstFileRows: Form1099Int[] = [];
    const t0 = performance.now();
    for (let fileIdx = 0; fileIdx < fileCount; fileIdx++) {
      const batch = Array.from({ length: rowsPerFile }, (_, rowIdx) =>
        makeInt(`f${fileIdx}-r${rowIdx}`, `Payer${alphaTag(fileIdx * rowsPerFile + rowIdx)} Bank`),
      );
      if (fileIdx === 0) firstFileRows.push(...batch);
      const res = reconcileStructuredIncome(batch, [], "csv", sink, `file-${fileIdx}.csv`);
      expect(res.ints).toHaveLength(rowsPerFile);
    }
    expect(sink.duplicatesDropped).toBe(0);
    expect(performance.now() - t0).toBeLessThan(2_000);

    const repeat1 = reconcileStructuredIncome(
      firstFileRows.map((r, i) => ({ ...r, id: `rep1-${i}` })),
      [],
      "csv",
      sink,
      "repeat-1.csv",
    );
    const repeat2 = reconcileStructuredIncome(
      firstFileRows.map((r, i) => ({ ...r, id: `rep2-${i}` })),
      [],
      "csv",
      sink,
      "repeat-2.csv",
    );
    expect(repeat1.ints).toHaveLength(0);
    expect(repeat2.ints).toHaveLength(0);
    expect(sink.duplicatesDropped).toBe(rowsPerFile * 2);
  });
});

import * as fc from "fast-check";
import { expect, it } from "vitest";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import type { IncomeIdentity } from "../../src/parsers/income-identity.js";
import { ingestDocuments } from "../../src/pipeline/ingest.js";
import { mergeDraftBatch } from "../../src/pipeline/return-merge.js";
import { xlsxDoc } from "../helpers/dedup-upload-fixtures.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";

const offline = { decisionsConfig: { apiKey: "" }, extractorConfig: { apiKey: "" } };
const copies = fc.integer({ min: 1, max: 6 });

function csv(headers: string, account: string, count: number, label: string) {
  const header = "Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis,Form 8949 Box";
  const trade = `XYZ,01/10/2025,08/10/2025,140,100,A,${label},${account}`;
  return {
    filename: `${account}.csv`,
    mimeType: "text/csv" as const,
    brokerHint: "Fidelity",
    content: [`${header},${headers}`, ...Array<string>(count).fill(trade)].join("\n"),
  };
}

it.each(["Account,Account Number", "Account Name,Client Account ID"])("keeps repeated fills by explicit ID under %s", async (headers) => {
  await fc.assert(
    fc.asyncProperty(copies, copies, fc.boolean(), async (a, b, reverse) => {
      const first = csv(headers, "U123456", a, "Individual");
      const second = csv(headers, "U987654", b, "Individual");
      const docs = reverse ? [second, first] : [first, second];
      const result = await ingestDocuments([...docs, { ...first, filename: "again.csv" }], "csv", 2025, offline);
      const lots = result.taxInput.capitalLots ?? [];
      expect(lots).toHaveLength(a + b);
      expect(lots.filter((lot) => lot.accountId === "U123456")).toHaveLength(a);
      expect(lots.filter((lot) => lot.accountId === "U987654")).toHaveLength(b);
      expect(result.duplicatesDropped).toBe(a);
    }),
    { numRuns: 24 },
  );
});

it("matches overlapping verified CSV fills after a display name change", async () => {
  await fc.assert(
    fc.asyncProperty(copies, async (count) => {
      const file = (n: number, name: string) => csv("Account,Account Number", "U123456", n, name);
      const result = await ingestDocuments([file(count, "Personal"), file(count + 1, "Individual")], "csv", 2025, offline);
      expect(result.taxInput.capitalLots).toHaveLength(count + 1);
      expect(result.duplicatesDropped).toBe(count);
    }),
    { numRuns: 12 },
  );
});

it("preserves TXF detail multiplicity across copies and suppresses one exact file replay", async () => {
  await fc.assert(
    fc.asyncProperty(copies, copies, async (a, b) => {
      const fills = (copy: number, n: number) =>
        Array<string>(n).fill(`TD\nN321\nC${copy}\nL1\nPXYZ\nD01/10/2025\nD08/10/2025\n$100.00\n$140.00\n^`);
      const content = ["V042", "AFidelity", "D01/15/2026", "^", ...fills(1, a), ...fills(2, b)].join("\n");
      const doc = { filename: "fills.txf", mimeType: "application/x-txf" as const, content };
      const result = await ingestDocuments([doc, { ...doc, filename: "again.txf" }], "txf", 2025, offline);
      expect(result.taxInput.capitalLots).toHaveLength(a + b);
      expect(result.duplicatesDropped).toBe(a + b);
    }),
    { numRuns: 20 },
  );
});

it.each(["Account,Account Number", "Account Name,Client Account ID", "Account,Account No", "Account Name,Account ID"])(
  "applies the same explicit ID identity to spreadsheets under %s",
  async (headers) => {
    const sheet = (filename: string, id: string, name: string, count: number) => ({
      brokerHint: "Fidelity",
      ...xlsxDoc(
        filename,
        makeXlsx([
          {
            name: "Sales",
            rows: [
              ["Symbol", "Date Acquired", "Date Sold", "Proceeds", "Cost Basis", "Form 8949 Box", ...headers.split(",")],
              ...Array.from({ length: count }, () => ["XYZ", "01/10/2025", "08/10/2025", 140, 100, "A", name, id]),
            ],
          },
        ]),
      ),
    });
    await fc.assert(
      fc.asyncProperty(copies, copies, async (a, b) => {
        const docs = [
          sheet("first.xlsx", "U123456", "Individual", a),
          sheet("second.xlsx", "U987654", "Individual", b),
          sheet("renamed.xlsx", "U123456", "Personal", a),
        ];
        const result = await ingestDocuments(docs, "csv", 2025, offline);
        const ids = (result.taxInput.capitalLots ?? []).map((lot) => lot.accountId).sort();
        expect(ids).toEqual([...Array<string>(a).fill("U123456"), ...Array<string>(b).fill("U987654")]);
        expect(result.duplicatesDropped).toBe(a);
      }),
      { numRuns: 8 },
    );
  },
);

it("never substitutes a display name for a blank explicit ID", async () => {
  await fc.assert(
    fc.asyncProperty(copies, async (count) => {
      const file = csv("Account,Account Number", "", count, "Individual");
      const again = { ...file, filename: "again.csv", content: `${file.content}\n` };
      const result = await ingestDocuments([file, again], "csv", 2025, offline);
      expect(result.taxInput.capitalLots).toHaveLength(2 * count);
      expect(result.duplicatesDropped).toBe(0);
    }),
    { numRuns: 8 },
  );
});

it.each(["Account,Account Number", "Account,Account No", "Account,Client Account ID"])(
  "identifies consolidated 1099 income by explicit ID under %s",
  (headers) => {
    fc.assert(
      fc.property(fc.integer({ min: 100000, max: 999999 }), (number) => {
        const identities = new WeakMap<object, IncomeIdentity>();
        const content = [
          `1099-INT,Payer Name,Interest Income,Tax Year,${headers}`,
          `1099-INT,Example Bank,12.00,2025,Individual,U${number}`,
        ].join("\n");
        const parsed = parseCapitalCsv(content, "Fidelity", "consolidated.csv", { incomeIdentities: identities });
        const [form] = parsed.form1099Ints ?? [];
        expect(form && identities.get(form)?.account).toContain(String(number));
      }),
      { numRuns: 12 },
    );
  },
);

const placeholders = fc.constantFrom("—", "–", "-", "−", "―", "??", "N/A", "none", "unknown", "redacted", "missing", "unassigned");

const imported = (headers: string, id: string, count: number, name: string) =>
  ingestDocuments([csv(headers, id, count, name)], "csv", 2025, offline);

function restore(saved: Awaited<ReturnType<typeof imported>>, next: Awaited<ReturnType<typeof imported>>) {
  return mergeDraftBatch({ taxInput: saved.taxInput, audit: [], importWarnings: [], totalCostUsd: 0 }, { taxInput: next.taxInput });
}

it("never collapses two accounts that share a placeholder account number", async () => {
  await fc.assert(
    fc.asyncProperty(placeholders, copies, copies, async (placeholder, a, b) => {
      const docs = [
        csv("Account,Account Number", placeholder, a, "Personal"),
        { ...csv("Account,Account Number", placeholder, b, "Joint"), filename: "joint.csv" },
      ];
      const result = await ingestDocuments(docs, "csv", 2025, offline);
      const lots = result.taxInput.capitalLots ?? [];
      expect(lots).toHaveLength(a + b);
      expect(lots.filter((lot) => lot.accountId !== undefined)).toEqual([]);
      expect(result.duplicatesDropped).toBe(0);
    }),
    { numRuns: 30 },
  );
});

it("keeps both copies when an already stored account ID is a placeholder", async () => {
  await fc.assert(
    fc.asyncProperty(placeholders, copies, async (placeholder, count) => {
      const parsed = await imported("Account", "", count, "Individual");
      const lots = (parsed.taxInput.capitalLots ?? []).map((lot) => ({ ...lot, accountId: placeholder }));
      const saved = { ...parsed, taxInput: { ...parsed.taxInput, capitalLots: lots } };
      expect(restore(saved, saved).taxInput.capitalLots).toHaveLength(2 * count);
    }),
    { numRuns: 20 },
  );
});

it("warns about possible overlap between a saved account name and an imported account number", async () => {
  await fc.assert(
    fc.asyncProperty(copies, copies, fc.boolean(), async (a, b, numberSavedFirst) => {
      const named = await imported("Account", "", a, "Individual");
      const numbered = await imported("Account,Account Number", "U123456", b, "Individual");
      const merged = numberSavedFirst ? restore(numbered, named) : restore(named, numbered);
      expect(merged.taxInput.capitalLots).toHaveLength(a + b);
      const overlap = merged.importWarnings.filter((warning) => /may duplicate/.test(warning.message));
      expect(overlap).toHaveLength(1);
      expect(overlap[0]?.message.startsWith(`${Math.min(a, b)} lot(s)`)).toBe(true);
    }),
    { numRuns: 20 },
  );
});

it("raises no name overlap warning between two numbered accounts", async () => {
  await fc.assert(
    fc.asyncProperty(copies, copies, async (a, b) => {
      const first = await imported("Account,Account Number", "U123456", a, "Individual");
      const second = await imported("Account,Account Number", "U987654", b, "Individual");
      const merged = restore(first, second);
      expect(merged.taxInput.capitalLots).toHaveLength(a + b);
      expect(merged.importWarnings.filter((warning) => /may duplicate/.test(warning.message))).toEqual([]);
    }),
    { numRuns: 10 },
  );
});

it("treats a suffixed display name as a name rather than an account number", async () => {
  await fc.assert(
    fc.asyncProperty(copies, fc.integer({ min: 1, max: 99 }), fc.boolean(), async (count, suffix, reverse) => {
      const plain = await imported("Account", "", count, "Individual");
      const suffixed = await imported("Account", "", count, `Joint ${suffix}`);
      const numbered = await imported("Account,Account Number", "Z12-345678", count, "Individual");
      const warnings = (saved: typeof plain, next: typeof plain) =>
        restore(saved, next).importWarnings.filter((warning) => /may duplicate/.test(warning.message));
      expect(reverse ? warnings(suffixed, plain) : warnings(plain, suffixed)).toEqual([]);
      expect(reverse ? warnings(numbered, suffixed) : warnings(suffixed, numbered)).toHaveLength(1);
    }),
    { numRuns: 20 },
  );
});

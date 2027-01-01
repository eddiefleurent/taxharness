import { mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import type { McpToolCallResult } from "../../src/mcp/core/server.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { parseCapitalCsv, parseCapitalRows, readCsv } from "../../src/parsers/broker-csv.js";
import { importStructuredDocument } from "../../src/pipeline/structured-import.js";
import { maskAccountId } from "../../src/redaction/index.js";
import type { CapitalAcquisition, CapitalLot } from "../../src/tax/core/schemas.js";
import { previewWalletBasisForReturn } from "../../src/tax/investor-workflows.js";

const dirs: string[] = [];
function tempDir(): string {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-acquisitions-")));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const payloadOf = (result: McpToolCallResult) => z.record(z.string(), z.unknown()).parse(JSON.parse(result.content[0]?.text ?? "{}"));
const usd = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
const lastFour = fc.stringMatching(/^[0-9]{4}$/);
const DA_HEADER =
  "Payer Name,Account Number,1a Code for Digital Asset,1c Number of Units,1d Date Acquired,1e Date Sold or Disposed,1f Proceeds,1g Cost or Other Basis,Form 8949 Box";

const lot = (id: string, accountId: string, extra: Partial<CapitalLot> = {}): CapitalLot => ({
  id,
  source: "crypto",
  broker: "Coinbase",
  description: "BTC",
  symbol: "BTC",
  accountId,
  quantity: 1,
  term: "long",
  covered: false,
  reportedOn1099B: true,
  dateSold: "2025-06-01",
  proceedsCents: 500_000,
  costBasisCents: 0,
  washSaleDisallowedCents: 0,
  ...extra,
});
const buy = (id: string, accountId: string, extra: Partial<CapitalAcquisition> = {}): CapitalAcquisition => ({
  id,
  broker: "Coinbase",
  description: "BTC",
  symbol: "BTC",
  accountId,
  quantity: 1,
  dateAcquired: "2024-01-02",
  costBasisCents: 200_000,
  ...extra,
});

describe("1099-DA last-four account ids", () => {
  it("keeps the printed last four digits readable after masking", () => {
    fc.assert(
      fc.property(lastFour, fc.constantFrom("", "#", "# ", "-"), (digits, prefix) => {
        const csv = `${DA_HEADER}\nCoinbase,${prefix}${digits},BTC,1,,2025-06-01,5000.00,,H\n`;
        const accountId = parseCapitalCsv(csv, "Coinbase").capitalLots[0]?.accountId;
        expect(accountId).toBe(`****${digits}`);
        expect(maskAccountId(accountId ?? "")).toBe(`****${digits}`);
      }),
    );
  });

  it("matches masked and full forms of one account and hands back the submitted account ids", () => {
    fc.assert(
      fc.property(lastFour, fc.nat(2), fc.nat(2), fc.boolean(), (digits, sold, bought, split) => {
        const forms = [digits, `****${digits}`, `ACCT-${digits}`];
        const lots = [lot("sale", forms[sold] ?? "")];
        const buys = split
          ? [
              buy("b1", forms[bought] ?? "", { quantity: 0.5, costBasisCents: 80_000 }),
              buy("b2", forms[bought] ?? "", { quantity: 0.5, costBasisCents: 120_000 }),
            ]
          : [buy("b1", forms[bought] ?? "")];
        const preview = previewWalletBasisForReturn(lots, buys);
        expect(preview.basisAddedCents).toBe(200_000);
        expect(preview.shortfallCount).toBe(0);
        expect(preview.mismatchHint).toBeUndefined();
        expect(preview.lots).toHaveLength(split ? 2 : 1);
        for (const row of preview.lots) expect(row.accountId).toBe(forms[sold]);
        for (const row of preview.assignments) expect(row.wallet).toBe(`coinbase\0${forms[sold]?.toLowerCase()}`);
      }),
    );
  });

  it("does not guess when two full accounts at one broker share the last four, or when brokers differ", () => {
    fc.assert(
      fc.property(lastFour, (digits) => {
        const ambiguous = previewWalletBasisForReturn(
          [lot("sale", digits)],
          [buy("b1", `AAA-${digits}`), buy("b2", `BBB-${digits}`, { costBasisCents: 300_000 })],
        );
        expect(ambiguous.basisAddedCents).toBe(0);
        expect(ambiguous.lots[0]?.accountId).toBe(digits);
        const otherBroker = previewWalletBasisForReturn([lot("sale", digits)], [buy("b1", `****${digits}`, { broker: "Kraken" })]);
        expect(otherBroker.basisAddedCents).toBe(0);
        const fullyHidden = previewWalletBasisForReturn([lot("sale", "****")], [buy("b1", `ACCT-${digits}`)]);
        expect(fullyHidden.basisAddedCents).toBe(0);
      }),
    );
  });

  it("aligns accounts on returns that exclude spouse lots", () => {
    const spouse = lot("spouse", "ACCT-7781", { owner: "spouse" });
    const preview = previewWalletBasisForReturn([spouse, lot("mine", "****7781")], [buy("b1", "7781")], { excludesSpouse: true });
    expect(preview.basisAddedCents).toBe(200_000);
    expect(preview.lots[0]).toBe(spouse);
    expect(preview.lots[1]?.accountId).toBe("****7781");
  });
});

const purchase = fc.record({
  asset: fc.constantFrom("BTC", "ETH", "SOL"),
  milli: fc.integer({ min: 1, max: 5_000_000 }),
  cents: fc.integer({ min: 0, max: 90_000_000 }),
  day: fc.integer({ min: 1, max: 28 }),
  month: fc.integer({ min: 1, max: 12 }),
});
const headers = fc.record({
  date: fc.constantFrom("Date", "Date Acquired", "Purchase Date", "Timestamp"),
  asset: fc.constantFrom("Asset", "Symbol", "Description", "Coin"),
  quantity: fc.constantFrom("Quantity", "Units", "Quantity Acquired"),
  cost: fc.constantFrom("Cost Basis", "Total Cost", "Cost Basis (USD)"),
  wallet: fc.constantFrom("Wallet", "Exchange", "Broker"),
});
const two = (value: number) => String(value).padStart(2, "0");

describe("acquisition-only CSV", () => {
  it("reads every purchase to the cent and agrees between streamed and row input", () => {
    fc.assert(
      fc.property(headers, fc.array(purchase, { minLength: 1, maxLength: 8 }), fc.boolean(), (head, rows, usDates) => {
        const lines = rows.map((row) => {
          const date = usDates ? `${two(row.month)}/${two(row.day)}/2024` : `2024-${two(row.month)}-${two(row.day)}`;
          return [date, row.asset, (row.milli / 1000).toFixed(3), usd(row.cents), "Coinbase", "7781"].join(",");
        });
        const csv = [[head.date, head.asset, head.quantity, head.cost, head.wallet, "Account Number"].join(","), ...lines].join("\n");
        const parsed = parseCapitalCsv(csv, "export");
        expect(parsed.capitalLots).toEqual([]);
        expect(
          parsed.capitalAcquisitions?.map((row) => [
            row.description,
            row.quantity,
            row.costBasisCents,
            row.dateAcquired,
            row.broker,
            row.accountId,
          ]),
        ).toEqual(
          rows.map((row) => [row.asset, row.milli / 1000, row.cents, `2024-${two(row.month)}-${two(row.day)}`, "Coinbase", "****7781"]),
        );
        expect(new Set(parsed.capitalAcquisitions?.map((row) => row.id)).size).toBe(rows.length);
        expect(parseCapitalRows(readCsv(csv), "export")).toEqual(parsed);
      }),
    );
  });

  it("never reads a file with a sale or gain column as purchases", () => {
    fc.assert(
      fc.property(fc.constantFrom("Date Sold", "Sale Price", "Gain/Loss", "Trade Date", "Disposed At"), (column) => {
        const csv = `Date Acquired,Asset,Quantity,Total Cost,${column}\n2024-01-02,BTC,1,10.00,\n`;
        expect(() => parseCapitalCsv(csv, "export")).toThrow("missing required columns");
      }),
    );
    const sales = parseCapitalCsv("Description,Date Acquired,Date Sold,Proceeds,Cost Basis\nX,2024-01-02,2025-02-01,9.00,4.00\n", "b");
    expect(sales.capitalAcquisitions).toBeUndefined();
    expect(sales.capitalLots).toHaveLength(1);
  });

  it("imports only purchases and crypto income from a mixed ledger and reports each skipped row", () => {
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom("Buy", "Advanced Trade Buy", "Staking Reward", "Sell", "Send", "Receive", "Convert"), {
          minLength: 1,
          maxLength: 9,
        }),
        (types) => {
          const csv = ["Date,Type,Asset,Quantity,Total Cost", ...types.map((type) => `2024-03-04,${type},ETH,2,30.00`)].join("\n");
          const parsed = parseCapitalCsv(csv, "ledger");
          const kept = types.filter((type) => /Buy|Reward/.test(type)).length;
          expect(parsed.capitalAcquisitions).toHaveLength(kept);
          expect(parsed.warnings.filter((warning) => warning.includes("not a purchase"))).toHaveLength(types.length - kept);
          expect(parsed.warnings.filter((warning) => warning.includes("crypto income"))).toHaveLength(
            types.filter((type) => type === "Staking Reward").length,
          );
        },
      ),
    );
  });

  it("omits an absent cost and rejects unusable rows instead of dropping them", () => {
    const header = "Date Acquired,Asset,Quantity,Cost Basis\n";
    const missing = parseCapitalCsv(`${header}2024-01-02,BTC,1,\n`, "w");
    expect(missing.capitalAcquisitions?.[0]).not.toHaveProperty("costBasisCents");
    expect(missing.warnings.join()).toContain("missing cost basis");
    expect(parseCapitalCsv(`${header}2024-01-02,BTC,-1,5.00\n`, "w").capitalAcquisitions).toEqual([]);
    for (const row of ["nope,BTC,1,5.00", "2024-01-02,BTC,,5.00", "2024-01-02,BTC,1,-5.00", "2024-01-02,,1,5.00"]) {
      expect(() => parseCapitalCsv(`${header}${row}\n`, "w")).toThrow("CSV record 2");
    }
  });

  it("refuses purchases when the caller has nowhere to keep them", async () => {
    const content = "Date Acquired,Asset,Quantity,Cost Basis\n2024-01-02,BTC,1,5.00\n";
    const sink = {
      capitalLots: [],
      structured1099Ints: [],
      structured1099Divs: [],
      txfRecordCounts: new Map<string, number>(),
      duplicatesDropped: 0,
      importWarnings: [],
    };
    await expect(importStructuredDocument({ filename: "w.csv", mimeType: "text/csv", content }, 1, sink)).rejects.toThrow(
      "missing required columns",
    );
  });
});

describe("local ingest of purchases and 1099-DA sales", () => {
  const purchases =
    "Date Acquired,Asset,Quantity,Cost Basis,Exchange,Account Number\n2023-01-05,BTC,1,1000.00,Coinbase,ACCT-7781\n2024-02-05,BTC,1,2500.50,Coinbase,ACCT-7781\n";
  const sales = `${DA_HEADER}\nCoinbase,7781,BTC,2,,2025-06-01,9000.00,,H\n`;

  it("fills basis from both files, and a repeated ingest adds nothing", async () => {
    const root = tempDir();
    const files = tempDir();
    const paths = [join(files, "purchases.csv"), join(files, "sales.csv")];
    writeFileSync(paths[0] ?? "", purchases);
    writeFileSync(paths[1] ?? "", sales);
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "w", create: true, taxYear: 2025, filingStatus: "single", state: "none" },
      { root },
    );
    const preview = payloadOf(await dispatchLocalIngestFiles({ paths, workspace: "w", dryRun: true }, { root }));
    expect(preview.capitalAcquisitions).toMatchObject([{ accountId: "****7781" }, { accountId: "****7781" }]);

    const first = payloadOf(await dispatchLocalIngestFiles({ paths, workspace: "w" }, { root }));
    expect(first.counts).toMatchObject({ capitalLots: 1, capitalAcquisitions: 2 });
    expect(first.parsedCounts).toMatchObject({ capitalLots: 1, capitalAcquisitions: 2 });
    const again = payloadOf(await dispatchLocalIngestFiles({ paths, workspace: "w" }, { root }));
    expect(again.counts).toMatchObject({ capitalLots: 1, capitalAcquisitions: 2 });
    expect(again.duplicatesDropped).toBe(3);
    const repeatPreview = payloadOf(await dispatchLocalIngestFiles({ paths, workspace: "w", dryRun: true }, { root }));
    expect(repeatPreview).not.toHaveProperty("capitalAcquisitions");

    const filled = payloadOf(
      await dispatchLocalInvestorTool(
        "taxharness_fill_wallet_basis",
        { workspace: "w", apply: true, expectedRevision: again.revision },
        { root },
      ),
    );
    expect(filled).toMatchObject({ applied: true, basisAddedCents: 350_050, shortfalls: [] });
  });

  it("matches ingested accounts through the input-only tool", async () => {
    const file = join(tempDir(), "purchases.csv");
    writeFileSync(file, purchases);
    const { input } = payloadOf(
      await dispatchLocalIngestFiles({ paths: [file], taxYear: 2025, filingStatus: "single", state: "none", includeInput: true }),
    );
    const draft = { ...z.record(z.string(), z.unknown()).parse(input), capitalLots: [lot("sale", "7781", { quantity: 2 })] };
    expect(payloadOf(dispatchInvestorTool("taxharness_fill_wallet_basis", { input: draft }) ?? { content: [] })).toMatchObject({
      basisAddedCents: 350_050,
      shortfalls: [],
    });
  });

  it("drops overlapping purchases across files only when the account is verified", async () => {
    for (const [account, kept] of [
      ["ACCT-7781", 1],
      ["7781", 2],
    ] as const) {
      const dir = tempDir();
      const row = `2023-01-05,BTC,1,1000.00,Coinbase,${account}`;
      const paths = ["a.csv", "b.csv"].map((name, index) => {
        const path = join(dir, name);
        writeFileSync(path, `Date Acquired,Asset,Quantity,Cost Basis,Exchange,Account Number\n${row}${"\n".repeat(index + 1)}`);
        return path;
      });
      const payload = payloadOf(await dispatchLocalIngestFiles({ paths, taxYear: 2025 }));
      expect(payload.counts).toMatchObject({ capitalAcquisitions: kept });
      expect(JSON.stringify(payload.warnings)).toContain(kept === 1 ? "were dropped" : "kept them");
    }
  });
});

describe("purchases imported into a workspace one file at a time", () => {
  const csvOf = (account: string, cents: readonly number[], padding = "") =>
    `Date Acquired,Asset,Quantity,Cost Basis,Exchange,Account Number\n${cents
      .map((value) => `2023-01-05,BTC,1,${usd(value)},Coinbase,${account}`)
      .join("\n")}\n${padding}`;
  const costs = fc.array(fc.integer({ min: 1, max: 5_000_000 }), { minLength: 1, maxLength: 5 });
  const account = fc.constantFrom(
    { id: "ACCT-7781", verified: true },
    { id: "7781", verified: false },
    { id: "****7781", verified: false },
    { id: "", verified: false },
  );

  async function openWorkspace() {
    const root = tempDir();
    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "w", create: true, taxYear: 2025, filingStatus: "single", state: "none" },
      { root },
    );
    const dir = tempDir();
    return async (name: string, content: string, dryRun = false) => {
      const path = join(dir, name);
      writeFileSync(path, content);
      return payloadOf(await dispatchLocalIngestFiles({ paths: [path], workspace: "w", dryRun }, { root }));
    };
  }

  it("counts in a dry run every purchase that the import then adds", async () => {
    await fc.assert(
      fc.asyncProperty(account, costs, async ({ id }, cents) => {
        const ingest = await openWorkspace();
        const content = csvOf(id, cents);
        const preview = await ingest("a.csv", content, true);
        expect(preview).toMatchObject({ newCount: 0, otherRecordCount: cents.length });
        const applied = await ingest("a.csv", content);
        expect(applied.counts).toMatchObject({ capitalAcquisitions: cents.length });
        expect(await ingest("a.csv", content, true)).toMatchObject({ newCount: 0, otherRecordCount: 0 });
      }),
      { numRuns: 8 },
    );
  });

  it("keeps a later file's purchases unless the account is verified, and never adds a replayed file twice", async () => {
    await fc.assert(
      fc.asyncProperty(account, costs, async ({ id, verified }, cents) => {
        const ingest = await openWorkspace();
        await ingest("a.csv", csvOf(id, cents));
        const later = csvOf(id, cents, "\n");
        const added = verified ? 0 : cents.length;
        const preview = await ingest("b.csv", later, true);
        expect(preview.otherRecordCount).toBe(added);
        const applied = await ingest("b.csv", later);
        expect(applied.counts).toMatchObject({ capitalAcquisitions: cents.length + added });
        for (const payload of [preview, applied])
          expect(JSON.stringify(payload.warnings).includes("no verified account identifier")).toBe(!verified);
        for (const [name, content] of [
          ["a.csv", csvOf(id, cents)],
          ["b.csv", later],
        ] as const) {
          const replay = await ingest(name, content);
          expect(replay.counts).toMatchObject({ capitalAcquisitions: cents.length + added });
        }
      }),
      { numRuns: 12 },
    );
  });

  it("keeps a repeated verified purchase without an unverified-account warning", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom({ id: "ACCT-7781", verified: true }, { id: "****7781", verified: false }),
        fc.integer({ min: 1, max: 5_000_000 }),
        async ({ id, verified }, cents) => {
          const ingest = await openWorkspace();
          await ingest("a.csv", csvOf(id, [cents]));
          const later = csvOf(id, [cents, cents]);
          const preview = await ingest("b.csv", later, true);
          const applied = await ingest("b.csv", later);
          expect(preview.otherRecordCount).toBe(verified ? 1 : 2);
          expect(applied.counts).toMatchObject({ capitalAcquisitions: verified ? 2 : 3 });
          for (const payload of [preview, applied])
            expect(JSON.stringify(payload.warnings).includes("no verified account identifier")).toBe(!verified);
        },
      ),
      { numRuns: 8 },
    );
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { McpToolCallResult } from "../../src/mcp/core/server.js";
import type { IngestWarning } from "../../src/mcp/ingest/fs.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { dispatchLocalIngestFiles } from "../../src/mcp/ingest/tool.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import type { StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { parseIngestForm } from "../../src/server/ingest/ingest-form.js";
import { type CapitalLot, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { makeXlsx } from "../helpers/excel-fixtures.js";
import { makeZip, txfFile, txfRecord } from "../helpers/import-fixtures.js";

const warningList = z.array(z.object({ filename: z.string(), message: z.string() }));
const dirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-local-ingest-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  dirs.length = 0;
});

function payloadOf(result: McpToolCallResult): Record<string, unknown> {
  return JSON.parse(result.content[0]?.text ?? "{}");
}

const fidelityCsv = [
  "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
  'ACCT-1,"Fund, Alpha",FAAA,000001000,2024-01-10,2025-02-01,$100.00,$40.00,--,Long Term,Yes',
  'ACCT-1,"Fund, Beta",FBBB,000002000,2025-01-05,2025-03-01,$50.00,$80.00,--,Short Term,No',
].join("\n");

describe("structured ingest merge properties", () => {
  it("retains equal trades from distinct accounts and drops each exactly once on XLSX replay", async () => {
    const dir = tempDir();
    const path = join(dir, "private-name.xlsx");
    const baseInputPath = join(dir, "draft.json");
    const header = fidelityCsv.split("\n")[0]?.split(",") ?? [];
    const trade = ["Fund Gamma", "FGAM", "000003000", "2024-06-01", "2025-04-01", "$75.00", "$25.00", "--", "Long Term", "Yes"];
    const save = (accounts: string[]) =>
      writeFileSync(path, makeXlsx([{ name: "Realized Gain Loss", rows: [header, ...accounts.map((account) => [account, ...trade])] }]));
    save(["ACCT-111111"]);
    const first = payloadOf(await dispatchLocalIngestFiles({ paths: [path], taxYear: 2025, includeInput: true }));
    writeFileSync(baseInputPath, JSON.stringify(first.input));
    save(["ACCT-111111", "ACCT-222222"]);
    const second = payloadOf(await dispatchLocalIngestFiles({ paths: [path], baseInputPath, includeInput: true }));
    expect(second).toMatchObject({ counts: { capitalLots: 2 }, duplicatesDropped: 1 });
    expect(JSON.stringify(second.warnings)).not.toMatch(/ACCT|private-name|Gamma/);
    writeFileSync(baseInputPath, JSON.stringify(second.input));
    const replay = payloadOf(await dispatchLocalIngestFiles({ paths: [path], baseInputPath }));
    expect(replay).toMatchObject({ counts: { capitalLots: 2 }, duplicatesDropped: 2, warnings: [] });
  });
  it("deduplicates workspace TXF merges without emitting redundant cross-format warnings", async () => {
    const dir = tempDir();
    const wsRoot = join(dir, "workspaces");
    const txfPath = join(dir, "combined.txf");
    writeFileSync(
      txfPath,
      txfFile([
        txfRecord(287, ["PAlly Bank", "$450.00"]),
        txfRecord(286, ["PVanguard", "$800.00"]),
        txfRecord(323, ["PFund Alpha", "D01/10/2024", "D02/01/2025", "$400.00", "$1000.00"]),
      ]),
    );
    const opened = await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "txf-merge", create: true, taxYear: 2025, filingStatus: "single", state: "NC" },
      { root: wsRoot },
    );
    expect(opened.isError).toBeUndefined();

    const first = payloadOf(
      await dispatchLocalIngestFiles({ paths: [txfPath], workspace: "txf-merge", includeInput: true }, { root: wsRoot }),
    );
    expect(first.counts).toMatchObject({ form1099Ints: 1, form1099Divs: 1, capitalLots: 1 });
    expect(first.duplicatesDropped).toBe(0);
    expect(first.warnings).toEqual([]);

    const second = payloadOf(
      await dispatchLocalIngestFiles({ paths: [txfPath], workspace: "txf-merge", includeInput: true }, { root: wsRoot }),
    );
    expect(second.counts).toMatchObject({ form1099Ints: 1, form1099Divs: 1, capitalLots: 1 });
    expect(second.duplicatesDropped).toBe(3);
    expect(second.warnings).toEqual([]);
  });

  it("deduplicates repeated CSV baseInputPath merges and preserves legitimate duplicate multiplicity", async () => {
    const dir = tempDir();
    const csvPath = join(dir, "lots.csv");
    const basePath = join(dir, "base.json");
    writeFileSync(csvPath, fidelityCsv);

    const initial = payloadOf(await dispatchLocalIngestFiles({ paths: [csvPath], taxYear: 2025, includeInput: true }));
    writeFileSync(basePath, JSON.stringify(initial.input));

    const repeated = payloadOf(await dispatchLocalIngestFiles({ paths: [csvPath], baseInputPath: basePath, includeInput: true }));
    expect(repeated.counts).toMatchObject({ capitalLots: 2 });
    expect(repeated.duplicatesDropped).toBe(2);
    expect(repeated.warnings).toEqual([]);

    const multisetCsv = join(dir, "multiset.csv");
    const row = 'ACCT-1,"Fund, Alpha",FAAA,000001000,2024-01-10,2025-02-01,$100.00,$40.00,--,Long Term,Yes';
    const header =
      "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered";
    writeFileSync(multisetCsv, [header, row, row].join("\n"));

    const twoBase = payloadOf(await dispatchLocalIngestFiles({ paths: [multisetCsv], taxYear: 2025, includeInput: true }));
    expect(twoBase.counts).toMatchObject({ capitalLots: 2 });
    const twoBasePath = join(dir, "two-base.json");
    writeFileSync(twoBasePath, JSON.stringify(twoBase.input));

    writeFileSync(multisetCsv, [header, row, row, row].join("\n"));
    const mergedThree = payloadOf(await dispatchLocalIngestFiles({ paths: [multisetCsv], baseInputPath: twoBasePath, includeInput: true }));
    expect(mergedThree.counts).toMatchObject({ capitalLots: 3 });
    expect(mergedThree.duplicatesDropped).toBe(2);
    expect(mergedThree.warnings).toEqual([]);
  });

  it("emits cross-format duplicate warnings for single-call and incremental CSV plus TXF overlaps", async () => {
    const dir = tempDir();
    const wsRoot = join(dir, "workspaces");
    const csvPath = join(dir, "lots.csv");
    const txfPath = join(dir, "lots.txf");
    writeFileSync(
      csvPath,
      [
        "Account,Security Description,Symbol,CUSIP,Date Acquired,Date Sold,Proceeds,Cost Basis,Wash Sale Loss Disallowed,Term,Covered",
        'ACCT-1,"Fund Alpha",FAAA,000001000,2024-01-10,2025-02-01,$1000.00,$400.00,--,Long Term,Yes',
      ].join("\n"),
    );
    writeFileSync(txfPath, txfFile([txfRecord(323, ["PFund Alpha", "D01/10/2024", "D02/01/2025", "$400.00", "$1000.00"])]));

    const single = payloadOf(await dispatchLocalIngestFiles({ paths: [csvPath, txfPath], taxYear: 2025, includeInput: true }));
    expect(single.counts).toMatchObject({ capitalLots: 2 });
    expect(single.duplicatesDropped).toBe(0);
    const singleWarnings = warningList.parse(single.warnings);
    expect(singleWarnings.filter((w) => w.message.includes("Possible duplicate 1099-B"))).toHaveLength(1);

    await dispatchWorkspaceTool(
      "taxharness_workspace_open",
      { workspace: "cross-fmt", create: true, taxYear: 2025, filingStatus: "single", state: "NC" },
      { root: wsRoot },
    );
    await dispatchLocalIngestFiles({ paths: [csvPath], workspace: "cross-fmt" }, { root: wsRoot });
    const sale = txfRecord(323, ["PFund Alpha", "D01/10/2024", "D02/01/2025", "$400.00", "$1000.00"]);
    writeFileSync(txfPath, txfFile([sale, sale]));
    const incremental = payloadOf(
      await dispatchLocalIngestFiles({ paths: [txfPath], workspace: "cross-fmt", includeInput: true }, { root: wsRoot }),
    );
    expect(incremental.counts).toMatchObject({ capitalLots: 3 });
    expect(incremental.duplicatesDropped).toBe(0);
    const incWarnings = warningList.parse(incremental.warnings);
    const crossWarnings = incWarnings.filter((w) => w.message.includes("Possible duplicate 1099-B"));
    expect(crossWarnings).toHaveLength(1);
    expect(crossWarnings[0]?.message).toContain("TXF import");
    expect(crossWarnings[0]?.message).toContain("2 imported records");
    expect(crossWarnings[0]?.message).not.toMatch(/PDF|lots.txf|Fund Alpha|ACCT/);
    expect(crossWarnings[0]?.message).toContain("the existing draft");
  });

  it("fails cleanly through schema validation when baseInputPath contains malformed array elements", async () => {
    const dir = tempDir();
    const basePath = join(dir, "bad-base.json");
    const txfPath = join(dir, "lots.txf");
    writeFileSync(basePath, JSON.stringify({ taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: [{ bad: true }] }));
    writeFileSync(txfPath, txfFile([txfRecord(323, ["PFund Alpha", "D01/10/2024", "D02/01/2025", "$400.00", "$1000.00"])]));

    const result = await dispatchLocalIngestFiles({ paths: [txfPath], baseInputPath: basePath });
    expect(result.isError).toBe(true);
    expect(payloadOf(result).error).toBe("Merged TaxReturnInput is invalid.");
  });

  it("maps alternate-brokerage TXF codes 288-492 in parity with parseIngestForm and preserves v042 default", async () => {
    const dir = tempDir();
    const txfPath = join(dir, "alt-broker.txf");
    const txfContent = txfFile([
      txfRecord(287, ["PAlt Bank", "$1000.00"]),
      txfRecord(288, ["PAlt Bank", "$25.00"]),
      txfRecord(290, ["PAlt Bank", "$150.00"]),
      txfRecord(286, ["PAlt Broker", "$800.00"]),
      txfRecord(488, ["PAlt Broker", "$600.00"]),
      txfRecord(492, ["PAlt Broker", "$120.00"]),
    ]);
    writeFileSync(txfPath, txfContent);

    const altResult = await dispatchLocalIngestFiles({
      paths: [txfPath],
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      txfReferenceProfile: "alternate-brokerage",
      includeInput: true,
    });
    expect(altResult.isError).toBeUndefined();
    const altInput = TaxReturnInputSchema.parse(payloadOf(altResult).input);
    expect(altInput.form1099Ints).toHaveLength(1);
    expect(altInput.form1099Ints[0]).toMatchObject({
      box1InterestCents: 100_000,
      box2EarlyWithdrawalPenaltyCents: 2_500,
      box4FedWithheldCents: 15_000,
    });
    expect(altInput.form1099Divs).toHaveLength(1);
    expect(altInput.form1099Divs[0]).toMatchObject({
      box1aOrdinaryDividendsCents: 80_000,
      box1bQualifiedDividendsCents: 60_000,
      box4FedWithheldCents: 12_000,
    });

    const form = new FormData();
    form.set("taxYear", "2025");
    form.set("filingStatus", "single");
    form.set("state", "NC");
    form.set("txfReferenceProfile", "alternate-brokerage");
    form.append("files", new File([txfContent], "alt-broker.txf", { type: "application/x-txf" }));
    const parsedForm = await parseIngestForm(form);
    expect(parsedForm instanceof Response).toBe(false);
    if (!(parsedForm instanceof Response)) {
      expect(parsedForm.docs[0]?.txfReferenceProfile).toBe("alternate-brokerage");
    }

    const defaultResult = await dispatchLocalIngestFiles({
      paths: [txfPath],
      taxYear: 2025,
      filingStatus: "single",
      state: "NC",
      includeInput: true,
    });
    expect(defaultResult.isError).toBeUndefined();
    const defaultInput = TaxReturnInputSchema.parse(payloadOf(defaultResult).input);
    expect(defaultInput.form1099Ints).toHaveLength(2);
    const bankInt = defaultInput.form1099Ints.find((entry) => entry.payer === "Alt Bank");
    const brokerInt = defaultInput.form1099Ints.find((entry) => entry.payer === "Alt Broker");
    expect(bankInt).toMatchObject({
      box1InterestCents: 100_000,
      box3UsTreasuryInterestCents: 2_500,
      box9PrivateActivityBondInterestCents: 15_000,
    });
    expect(brokerInt).toMatchObject({ box1InterestCents: 12_000 });
    expect(defaultInput.form1099Divs).toHaveLength(1);
    expect(defaultInput.form1099Divs[0]).toMatchObject({ box1aOrdinaryDividendsCents: 80_000, box2aCapitalGainDistCents: 60_000 });
  });

  it("rejects invalid txfReferenceProfile values and keeps password-safety rejection for unknown arguments", async () => {
    const dir = tempDir();
    const txfPath = join(dir, "sample.txf");
    writeFileSync(txfPath, txfFile([txfRecord(287, ["PBank", "$100.00"])]));

    for (const invalid of ["invalid", "", 123, true, null]) {
      const res = await dispatchLocalIngestFiles({ paths: [txfPath], txfReferenceProfile: invalid });
      expect(res.isError).toBe(true);
      expect(String(payloadOf(res).error)).toContain("txfReferenceProfile");
    }

    const unknown = await dispatchLocalIngestFiles({ paths: [txfPath], password: "secret" });
    expect(unknown.isError).toBe(true);
    expect(payloadOf(unknown).error).toBe("Unexpected tool argument. Never send passwords in tool arguments.");
  });

  it("propagates txfReferenceProfile and sanitized ZIP skipped-member warnings in normal and dryRun modes", async () => {
    const dir = tempDir();
    const zipPath = join(dir, "bundle.zip");
    const basePath = join(dir, "base.json");
    const altDivTxf = txfFile([
      txfRecord(286, ["PAlt Broker", "$800.00"]),
      txfRecord(488, ["PAlt Broker", "$600.00"]),
      txfRecord(492, ["PAlt Broker", "$120.00"]),
    ]);
    writeFileSync(
      basePath,
      JSON.stringify({
        taxYear: 2025,
        filingStatus: "single",
        state: "NC",
        form1099Ints: [{ id: "int-1", owner: "primary", payer: "SecretSensitiveLabel", box1InterestCents: 100 }],
      }),
    );
    writeFileSync(
      zipPath,
      makeZip([
        { name: "broker.txf", content: altDivTxf },
        { name: "SecretSensitiveLabel-scan.png", content: new Uint8Array([0x89, 0x50, 0x4e, 0x47]) },
        { name: "notes.txt", content: "Not a Form 1040 return" },
      ]),
    );

    const normal = await dispatchLocalIngestFiles({
      paths: [zipPath],
      baseInputPath: basePath,
      txfReferenceProfile: "alternate-brokerage",
      includeInput: true,
    });
    expect(normal.isError).toBeUndefined();
    const normalPayload = payloadOf(normal);
    const normalInput = TaxReturnInputSchema.parse(normalPayload.input);
    expect(normalInput.form1099Ints).toHaveLength(1);
    expect(normalInput.form1099Divs).toHaveLength(1);
    expect(normalInput.form1099Divs[0]).toMatchObject({
      box1aOrdinaryDividendsCents: 80_000,
      box1bQualifiedDividendsCents: 60_000,
      box4FedWithheldCents: 12_000,
    });
    const normalWarnings = warningList.parse(normalPayload.warnings);
    expect(
      normalWarnings.some(
        (w) => w.filename === "bundle.zip/[redacted]-scan.png" && w.message.includes("Skipped image file in ZIP archive"),
      ),
    ).toBe(true);
    expect(
      normalWarnings.some((w) => w.filename === "bundle.zip/notes.txt" && w.message.includes("Skipped plain-text file in ZIP archive")),
    ).toBe(true);
    expect(normalWarnings.some((w) => w.filename.includes("SecretSensitiveLabel") || w.message.includes("SecretSensitiveLabel"))).toBe(
      false,
    );

    const dryRunAlt = await dispatchLocalIngestFiles({
      paths: [zipPath],
      baseInputPath: basePath,
      txfReferenceProfile: "alternate-brokerage",
      dryRun: true,
    });
    expect(dryRunAlt.isError).toBeUndefined();
    const dryRunAltPayload = payloadOf(dryRunAlt);
    expect(dryRunAltPayload.otherRecordCount).toBe(1);
    const dryRunWarnings = z.array(z.string()).parse(dryRunAltPayload.warnings);
    expect(dryRunWarnings.some((w) => w.includes("Skipped image file in ZIP archive"))).toBe(true);
    expect(dryRunWarnings.some((w) => w.includes("Skipped plain-text file in ZIP archive"))).toBe(true);
    expect(dryRunWarnings.some((w) => w.includes("SecretSensitiveLabel"))).toBe(false);

    const dryRunV042 = await dispatchLocalIngestFiles({ paths: [zipPath], baseInputPath: basePath, dryRun: true });
    expect(dryRunV042.isError).toBeUndefined();
    expect(payloadOf(dryRunV042).otherRecordCount).toBe(2);
  });
});

function makeLot(accountId: string, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id: overrides.id ?? "lot-1",
    source: "1099-b",
    broker: "Fidelity",
    description: "Fund Alpha",
    symbol: "FAAA",
    cusip: "000001000",
    accountId,
    dateAcquired: "2024-01-10",
    dateSold: "2025-02-01",
    proceedsCents: 100_000,
    costBasisCents: 40_000,
    washSaleDisallowedCents: 0,
    term: "long",
    covered: true,
    owner: "primary",
    ...overrides,
  };
}

function runMergeLots(existing: readonly CapitalLot[], incoming: readonly CapitalLot[]) {
  const warnings: IngestWarning[] = [];
  const sink: StructuredImportSink = {
    capitalLots: [...incoming],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map(),
    duplicatesDropped: 0,
    importWarnings: [],
  };
  const result = mergeStructuredIngest({ taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: [...existing] }, sink, warnings, {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
  });
  const lots = Array.isArray(result.merged.capitalLots) ? (result.merged.capitalLots as CapitalLot[]) : [];
  return { lots, duplicatesDropped: result.duplicatesDropped, warnings };
}

const digitChar = fc.constantFrom(..."0123456789");
const fourDigits = fc.array(digitChar, { minLength: 4, maxLength: 4 }).map((chars) => chars.join(""));
const unmaskedPrefix = fc.array(digitChar, { minLength: 4, maxLength: 8 }).map((chars) => chars.join(""));
const maskFormat = fc.constantFrom<(last4: string) => string>(
  (last4) => `****${last4}`,
  (last4) => `XXXX-${last4}`,
  (last4) => `...${last4}`,
  (last4) => `…${last4}`,
  (last4) => `•••• ${last4}`,
  (last4) => `####-${last4}`,
  (last4) => `Account ending in ${last4}`,
);

describe("symmetric masked capital lot matching in mergeStructuredIngest", () => {
  it("matches unmasked and masked capital lots symmetrically across ingestion orders and broker mask formats", () => {
    fc.assert(
      fc.property(unmaskedPrefix, fourDigits, maskFormat, (prefix, last4, formatMask) => {
        const unmasked = `${prefix}${last4}`;
        const masked = formatMask(last4);
        const unmaskedFirst = runMergeLots([makeLot(unmasked, { id: "base-1" })], [makeLot(masked, { id: "inc-1" })]);
        const maskedFirst = runMergeLots([makeLot(masked, { id: "base-1" })], [makeLot(unmasked, { id: "inc-1" })]);
        expect(unmaskedFirst.lots).toHaveLength(1);
        expect(unmaskedFirst.duplicatesDropped).toBe(1);
        expect(unmaskedFirst.warnings).toEqual([]);
        expect(maskedFirst.lots).toHaveLength(1);
        expect(maskedFirst.duplicatesDropped).toBe(1);
        expect(maskedFirst.warnings).toEqual([]);
      }),
      { numRuns: 50 },
    );

    const crossMask = runMergeLots([makeLot("XXXX-5678", { id: "base-1" })], [makeLot("...5678", { id: "inc-1" })]);
    expect(crossMask.lots).toHaveLength(1);
    expect(crossMask.duplicatesDropped).toBe(1);
    expect(crossMask.warnings).toEqual([]);
  });

  it("preserves multiset multiplicity symmetrically across unmasked and masked batches", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 4 }), fc.integer({ min: 1, max: 4 }), maskFormat, (baseCount, incomingCount, formatMask) => {
        const baseLots = Array.from({ length: baseCount }, (_, i) => makeLot("12345678", { id: `base-${i}` }));
        const incLots = Array.from({ length: incomingCount }, (_, i) => makeLot(formatMask("5678"), { id: `inc-${i}` }));
        const forward = runMergeLots(baseLots, incLots);
        const reverse = runMergeLots(incLots, baseLots);
        expect(forward.lots).toHaveLength(Math.max(baseCount, incomingCount));
        expect(forward.duplicatesDropped).toBe(Math.min(baseCount, incomingCount));
        expect(reverse.lots).toHaveLength(Math.max(baseCount, incomingCount));
        expect(reverse.duplicatesDropped).toBe(Math.min(baseCount, incomingCount));
      }),
      { numRuns: 30 },
    );
  });

  it("never collides distinct unmasked accounts sharing the same last 4 digits even when a masked lot is present", () => {
    fc.assert(
      fc.property(unmaskedPrefix, unmaskedPrefix, fourDigits, maskFormat, (prefixA, prefixB, last4, formatMask) => {
        fc.pre(prefixA !== prefixB);
        const acctA = `${prefixA}${last4}`;
        const acctB = `${prefixB}${last4}`;
        const masked = formatMask(last4);

        const twoUnmasked = runMergeLots([makeLot(acctA, { id: "a" })], [makeLot(acctB, { id: "b" })]);
        expect(twoUnmasked.lots).toHaveLength(2);
        expect(twoUnmasked.duplicatesDropped).toBe(0);

        const twoBaseOneMasked = runMergeLots([makeLot(acctA, { id: "a" }), makeLot(acctB, { id: "b" })], [makeLot(masked, { id: "m" })]);
        expect(twoBaseOneMasked.lots).toHaveLength(3);
        expect(twoBaseOneMasked.duplicatesDropped).toBe(0);

        const oneBaseMaskedIncomingOther = runMergeLots(
          [makeLot(acctA, { id: "a" }), makeLot(masked, { id: "m" })],
          [makeLot(acctB, { id: "b" })],
        );
        expect(oneBaseMaskedIncomingOther.lots).toHaveLength(3);
        expect(oneBaseMaskedIncomingOther.duplicatesDropped).toBe(0);

        const maskedBaseTwoUnmasked = runMergeLots(
          [makeLot(masked, { id: "m" })],
          [makeLot(acctA, { id: "a" }), makeLot(acctB, { id: "b" })],
        );
        expect(maskedBaseTwoUnmasked.lots).toHaveLength(3);
        expect(maskedBaseTwoUnmasked.duplicatesDropped).toBe(0);
      }),
      { numRuns: 30 },
    );
  });

  it("keeps zero-suffix redacted, tokenized, and corrected lots on exact keys while preserving corrected-lot superseding", () => {
    for (const nonFolding of ["****", "XXXX", "<acct_0123456789abcdef>"]) {
      const merged = runMergeLots([makeLot("12345678", { id: "base-1" })], [makeLot(nonFolding, { id: "inc-1" })]);
      expect(merged.lots).toHaveLength(2);
      expect(merged.duplicatesDropped).toBe(0);

      const reverse = runMergeLots([makeLot(nonFolding, { id: "base-1" })], [makeLot("12345678", { id: "inc-1" })]);
      expect(reverse.lots).toHaveLength(2);
      expect(reverse.duplicatesDropped).toBe(0);
    }

    const superseded = runMergeLots(
      [makeLot("12345678", { id: "base-1", proceedsCents: 100_000 })],
      [makeLot("12345678", { id: "inc-1", proceedsCents: 105_000, corrected: true })],
    );
    expect(superseded.lots).toHaveLength(1);
    expect(superseded.lots[0]).toMatchObject({ id: "inc-1", proceedsCents: 105_000, corrected: true });

    const supersededMasked = runMergeLots(
      [makeLot("12345678", { id: "base-1", proceedsCents: 100_000 })],
      [makeLot("****5678", { id: "inc-1", proceedsCents: 105_000, corrected: true })],
    );
    expect(supersededMasked.lots).toHaveLength(1);
    expect(supersededMasked.lots[0]).toMatchObject({ id: "inc-1", proceedsCents: 105_000, corrected: true });
    expect(supersededMasked.duplicatesDropped).toBe(0);

    const correctedMasked = runMergeLots(
      [makeLot("12345678", { id: "base-1", corrected: true })],
      [makeLot("****5678", { id: "inc-1", corrected: true })],
    );
    expect(correctedMasked.lots).toHaveLength(1);
    expect(correctedMasked.lots[0]).toMatchObject({ id: "inc-1", accountId: "****5678", corrected: true });
    expect(correctedMasked.duplicatesDropped).toBe(0);
  });
});

describe("masked account matching across preview, batch and distinct accounts", () => {
  const header = fidelityCsv.split("\n")[0] ?? "";
  const csvFor = (account: string) =>
    `${header}\n"${account}","Fund, Alpha",FAAA,000001000,2024-01-10,2025-02-01,$100.00,$40.00,--,Long Term,Yes`;

  it("reports the same new lot count in dryRun as the merge commits", async () => {
    await fc.assert(
      fc.asyncProperty(unmaskedPrefix, fourDigits, maskFormat, fc.boolean(), async (prefix, last4, formatMask, maskedIsIncoming) => {
        const spellings = [`${prefix}${last4}`, formatMask(last4)];
        const [onDraft = "", uploaded = ""] = maskedIsIncoming ? spellings : [...spellings].reverse();
        const dir = tempDir();
        const path = join(dir, "lots.csv");
        const baseInputPath = join(dir, "draft.json");
        writeFileSync(path, csvFor(onDraft));
        const first = payloadOf(await dispatchLocalIngestFiles({ paths: [path], taxYear: 2025, includeInput: true }));
        const draft = TaxReturnInputSchema.parse(first.input);
        const capitalLots = draft.capitalLots.map((lot) => ({ ...lot, accountId: onDraft }));
        writeFileSync(baseInputPath, JSON.stringify({ ...draft, capitalLots }));
        writeFileSync(path, csvFor(uploaded));
        const preview = payloadOf(await dispatchLocalIngestFiles({ paths: [path], baseInputPath, dryRun: true }));
        const committed = payloadOf(await dispatchLocalIngestFiles({ paths: [path], baseInputPath }));
        expect(preview).toMatchObject({ newCount: 0, onReturnCount: 1 });
        expect(committed).toMatchObject({ counts: { capitalLots: 1 }, duplicatesDropped: 1 });
      }),
      { numRuns: 12 },
    );
  });

  it("counts a sale once when masked and unmasked copies arrive in one batch", () => {
    fc.assert(
      fc.property(
        unmaskedPrefix,
        fourDigits,
        maskFormat,
        fc.integer({ min: 0, max: 3 }),
        fc.integer({ min: 1, max: 3 }),
        fc.integer({ min: 1, max: 3 }),
        fc.boolean(),
        (prefix, last4, formatMask, onDraft, fullCount, maskedCount, maskedFirst) => {
          const unmasked = `${prefix}${last4}`;
          const full = Array.from({ length: fullCount }, (_, i) => makeLot(unmasked, { id: `full-${i}` }));
          const masked = Array.from({ length: maskedCount }, (_, i) => makeLot(formatMask(last4), { id: `masked-${i}` }));
          const draft = Array.from({ length: onDraft }, (_, i) => makeLot(unmasked, { id: `draft-${i}` }));
          const merged = runMergeLots(draft, maskedFirst ? [...masked, ...full] : [...full, ...masked]);
          const expected = Math.max(onDraft, fullCount, maskedCount);
          expect(merged.lots).toHaveLength(expected);
          expect(merged.duplicatesDropped).toBe(onDraft + fullCount + maskedCount - expected);
          if (onDraft === 0 && fullCount >= maskedCount) expect(merged.lots.every((lot) => lot.accountId === unmasked)).toBe(true);
        },
      ),
      { numRuns: 50 },
    );
  });

  it("keeps both sales when full alphanumeric account ids contain an X", () => {
    const letters = fc.constantFrom(..."ABCDEFGH");
    fc.assert(
      fc.property(letters, letters, fourDigits, fc.constantFrom("ACCX", "#", "Acct #"), (first, second, digits, infix) => {
        fc.pre(first !== second);
        const left = makeLot(`${first}${infix}9${digits}`, { id: "left" });
        const right = makeLot(`${second}${infix}9${digits}`, { id: "right" });
        for (const merged of [runMergeLots([left], [right]), runMergeLots([], [left, right])]) {
          expect(merged.lots).toHaveLength(2);
          expect(merged.duplicatesDropped).toBe(0);
        }
      }),
      { numRuns: 30 },
    );
    const reported = runMergeLots([makeLot("ACCX1234", { id: "a" })], [makeLot("BCCX1234", { id: "b" })]);
    expect(reported.lots).toHaveLength(2);
  });

  it("matches a redacted short account id once, and never when two short ids could own it", () => {
    fc.assert(
      fc.property(fc.constantFrom("DEMO", "IRA", "JT"), (short) => {
        const redacted = makeLot("****", { id: "redacted" });
        const full = makeLot(short, { id: "full" });
        expect(runMergeLots([redacted], [full]).lots).toHaveLength(1);
        expect(runMergeLots([], [redacted, full]).lots).toHaveLength(1);
        expect(runMergeLots([redacted], [full, makeLot("ROTH", { id: "other" })]).lots).toHaveLength(3);
      }),
    );
  });
});

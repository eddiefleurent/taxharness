import assert from "node:assert/strict";
import { z } from "zod";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { HeadlessClient } from "./mcp-headless-client.js";

const federalSchema = z.object({
  agiCents: z.number().int(),
  qbiDeductionCents: z.number().int(),
  foreignTaxCreditCents: z.number().int(),
  totalTaxCents: z.number().int(),
  refundOrOwedCents: z.number().int(),
});

export async function householdExtended(client: HeadlessClient): Promise<void> {
  const workspace = "extended-capabilities";
  const baseProfile = { taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "wholeDollar" };
  const opened = await client.call("taxharness_workspace_open", { workspace, ...baseProfile });
  assert.equal(opened.revision, 1);

  const w2 = {
    id: "ext-w2",
    owner: "primary",
    employer: "Synthetic Tech Corp",
    box1WagesCents: 18_000_000,
    box2FedWithheldCents: 3_200_000,
    box12: [{ code: "V", amountCents: 500_000 }],
    box14Items: [{ code: "RSU", amountCents: 1_800_000 }],
  };
  const qbiTrade = {
    id: "ext-qbi-trade",
    name: "Synthetic Consulting",
    qbiCents: 4_000_000,
    w2WagesCents: 1_500_000,
    ubiaCents: 500_000,
    isSstb: false,
  };
  const rsuLot = {
    id: "ext-lot-rsu",
    owner: "primary",
    source: "1099-b",
    broker: "Synthetic Broker",
    description: "SYN RSU",
    dateAcquired: "2025-02-01",
    dateSold: "2025-06-01",
    quantity: 100,
    proceedsCents: 2_200_000,
    costBasisCents: 0,
    term: "short",
  };
  const rsuFact = {
    id: "ext-fact-rsu",
    lotId: "ext-lot-rsu",
    plan: "rsu",
    quantity: 100,
    actualCostCents: 0,
    acquisitionFmvCents: 1_800_000,
  };
  const cryptoLot = {
    id: "ext-lot-btc",
    owner: "primary",
    source: "crypto",
    broker: "Synthetic Exchange",
    accountId: "acct-1",
    description: "BTC",
    symbol: "BTC",
    dateSold: "2025-07-01",
    quantity: 1,
    proceedsCents: 6_000_000,
    costBasisCents: 0,
    term: "short",
    reportedOn1099B: true,
    covered: false,
  };
  const cryptoAcq = {
    id: "ext-acq-btc",
    broker: "Synthetic Exchange",
    accountId: "acct-1",
    description: "BTC",
    symbol: "BTC",
    dateAcquired: "2024-06-01",
    quantity: 1,
    costBasisCents: 4_000_000,
  };
  const washLossLot = {
    id: "ext-lot-wash",
    owner: "primary",
    source: "1099-b",
    broker: "Synthetic Broker",
    accountId: "taxable-1",
    description: "AAPL",
    symbol: "AAPL",
    dateAcquired: "2024-01-10",
    dateSold: "2025-03-10",
    quantity: 10,
    proceedsCents: 100_000,
    costBasisCents: 150_000,
    term: "long",
  };
  const washReplacement = {
    id: "ext-acq-wash",
    broker: "Synthetic Broker B",
    accountId: "taxable-2",
    description: "AAPL",
    symbol: "AAPL",
    dateAcquired: "2025-03-20",
    quantity: 10,
    costBasisCents: 102_000,
  };
  const form1099Div = {
    id: "ext-div",
    payer: "Synthetic Foreign Fund",
    box1aOrdinaryDividendsCents: 200_000,
    box1bQualifiedDividendsCents: 150_000,
    box7ForeignTaxPaidCents: 25_000,
  };

  const patched1 = await client.call("taxharness_workspace_patch", {
    workspace,
    expectedRevision: 1,
    operations: [
      { op: "set", field: "federalDependentCredits", value: { dependents: [] } },
      { op: "add", collection: "w2s", record: w2 },
      { op: "add", collection: "form1099Divs", record: form1099Div },
      { op: "add", collection: "qbiTrades", record: qbiTrade },
      { op: "set", field: "foreignPassiveIncomeCents", value: 200_000 },
      { op: "set", field: "foreignQualifiedDividendsAndLtcgCents", value: 150_000 },
      { op: "set", field: "isoBargainElementCents", value: 300_000 },
      { op: "set", field: "form2210", value: { priorYearTaxCents: 2_000_000, priorYearAgiCents: 14_000_000 } },
      { op: "add", collection: "capitalLots", record: rsuLot },
      { op: "add", collection: "equityCompFacts", record: rsuFact },
      { op: "add", collection: "capitalLots", record: cryptoLot },
      { op: "add", collection: "capitalLots", record: washLossLot },
      { op: "add", collection: "capitalAcquisitions", record: cryptoAcq },
      { op: "add", collection: "capitalAcquisitions", record: washReplacement },
    ],
  });
  assert.equal(patched1.revision, 2);

  const equityPreview = await client.call("taxharness_reconcile_equity_comp", { workspace });
  const equityParsed = z
    .object({
      applied: z.boolean(),
      fixes: z.array(z.object({ factId: z.string(), lotId: z.string(), correctBasisCents: z.number() })),
      totalDoubleTaxedCents: z.number(),
    })
    .parse(equityPreview);
  assert.equal(equityParsed.applied, false);
  assert.equal(equityParsed.fixes.length, 1);
  assert.equal(equityParsed.fixes[0]?.correctBasisCents, 1_800_000);
  assert.ok(equityParsed.totalDoubleTaxedCents > 0);

  const equityApplied = await client.call("taxharness_reconcile_equity_comp", { workspace, apply: true, expectedRevision: 2 });
  assert.equal(equityApplied.applied, true);
  assert.equal(equityApplied.revision, 3);

  const walletApplied = await client.call("taxharness_fill_wallet_basis", { workspace, apply: true, expectedRevision: 3 });
  const walletParsed = z.object({ applied: z.boolean(), basisAddedCents: z.number(), revision: z.number() }).parse(walletApplied);
  assert.equal(walletParsed.applied, true);
  assert.equal(walletParsed.basisAddedCents, 4_000_000);
  assert.equal(walletParsed.revision, 4);

  const washSales = await client.call("taxharness_inspect_wash_sales", { workspace });
  const washParsed = z
    .object({ appliedDisallowedCents: z.number(), chains: z.array(z.object({ securityKey: z.string(), links: z.array(z.unknown()) })) })
    .parse(washSales);
  assert.ok(washParsed.chains.length >= 1);

  const statusNow = await client.call("taxharness_workspace_status", { workspace, includeInput: true });
  const parsedInput = TaxReturnInputSchema.parse(statusNow.input);
  const expectedResult = calculateReturn(parsedInput);
  const calc = await client.call("taxharness_calculate", { workspace });
  const calcFed = federalSchema.parse(calc.federal);
  assert.equal(calcFed.qbiDeductionCents, expectedResult.federal.qbiDeductionCents);
  assert.ok(calcFed.qbiDeductionCents > 0);
  assert.equal(calcFed.foreignTaxCreditCents, expectedResult.federal.foreignTaxCreditCents);
  assert.ok(calcFed.foreignTaxCreditCents > 0);
  assert.equal(calcFed.agiCents, expectedResult.federal.agiCents);
  assert.equal(calcFed.totalTaxCents, expectedResult.federal.totalTaxCents);

  const receipts = await client.call("taxharness_receipts", { workspace });
  const receiptBundle = z
    .object({ taxYear: z.number(), receipts: z.array(z.object({ id: z.string(), amountCents: z.number() })) })
    .parse(receipts);
  assert.equal(receiptBundle.taxYear, 2025);
  assert.ok(receiptBundle.receipts.some((entry) => entry.id === "f1040.11" && entry.amountCents === expectedResult.federal.agiCents));
  assert.ok(receiptBundle.receipts.some((entry) => entry.id === "f1040.24" && entry.amountCents === expectedResult.federal.totalTaxCents));

  const diff = await client.call("taxharness_diff_returns", { before: { workspace, revision: 2 }, after: { workspace, revision: 4 } });
  const diffParsed = z.object({ lines: z.array(z.object({ line: z.string(), deltaCents: z.number() })) }).parse(diff);
  assert.ok(diffParsed.lines.some((entry) => entry.deltaCents !== 0));

  const gaps = await client.call("taxharness_check_gaps", { workspace });
  const gapsParsed = z
    .object({
      missingDocRadar: z.array(z.object({ id: z.string(), status: z.string() })).min(1),
      opportunities: z.array(z.object({ id: z.string() })),
    })
    .parse(gaps);
  assert.ok(gapsParsed.missingDocRadar.length >= 1);

  const transferSheet = await client.call("taxharness_transfer_sheet", { workspace });
  const sheetParsed = z
    .object({ taxYear: z.number(), lines: z.array(z.object({ form: z.string(), line: z.string(), amountCents: z.number() })).min(1) })
    .parse(transferSheet);
  assert.equal(sheetParsed.taxYear, 2025);
  assert.equal(
    sheetParsed.lines.find((line) => line.form === "Form 1040" && line.line === "11a")?.amountCents,
    expectedResult.federal.agiCents,
  );
}

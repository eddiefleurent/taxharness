import { describe, expect, it } from "vitest";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { collectCallerLabels } from "../../src/mcp/core/sanitize.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

describe("wallet-basis investor tool multi-account redaction at 100+ lots", () => {
  it("masks all account numbers across 120+ lots and multiple accounts in rows and shortfalls", () => {
    const primaryAccount = "ACCT-111122223333";
    const secondaryAccount = "ACCT-999988887777";
    const tertiaryAccount = "WALLET-555566664444";

    const lots: NonNullable<TaxReturnInputDraft["capitalLots"]> = [];
    const acquisitions: NonNullable<TaxReturnInputDraft["capitalAcquisitions"]> = [];

    for (let i = 0; i < 110; i += 1) {
      lots.push({
        id: `lot-primary-${i}`,
        source: "crypto",
        broker: "AlphaVault Exchange",
        accountId: primaryAccount,
        description: `BTC Sale Batch ${i}`,
        symbol: "BTC",
        quantity: 0.01,
        term: "short",
        covered: false,
        reportedOn1099B: true,
        dateSold: "2025-06-15",
        proceedsCents: 100_000,
        costBasisCents: 0,
      });
      acquisitions.push({
        id: `acq-primary-${i}`,
        broker: "AlphaVault Exchange",
        accountId: primaryAccount,
        description: `BTC Buy Batch ${i}`,
        symbol: "BTC",
        quantity: 0.01,
        dateAcquired: "2025-01-10",
        costBasisCents: 60_000,
      });
    }

    for (let i = 0; i < 15; i += 1) {
      lots.push({
        id: `lot-secondary-${i}`,
        source: "crypto",
        broker: "BetaCustody Secret",
        accountId: secondaryAccount,
        description: `ETH Sale Batch ${i}`,
        symbol: "ETH",
        quantity: 1,
        term: "short",
        covered: false,
        reportedOn1099B: true,
        dateSold: "2025-08-20",
        proceedsCents: 300_000,
        costBasisCents: 0,
      });
      acquisitions.push({
        id: `acq-secondary-${i}`,
        broker: "BetaCustody Secret",
        accountId: secondaryAccount,
        description: `ETH Buy Batch ${i}`,
        symbol: "ETH",
        quantity: 1,
        dateAcquired: "2025-02-10",
        costBasisCents: 200_000,
      });
    }

    lots.push({
      id: "lot-shortfall-tertiary",
      source: "crypto",
      broker: "GammaWallet Secret",
      accountId: tertiaryAccount,
      description: "SOL Unmatched Disposal",
      symbol: "SOL",
      quantity: 5,
      term: "short",
      covered: false,
      reportedOn1099B: true,
      dateSold: "2025-09-01",
      proceedsCents: 50_000,
      costBasisCents: 0,
    });

    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      capitalLots: lots,
      capitalAcquisitions: acquisitions,
    };

    const labels = new Set<string>();
    collectCallerLabels(input, labels);
    expect(labels.has(primaryAccount)).toBe(true);
    expect(labels.has(secondaryAccount)).toBe(true);
    expect(labels.has(tertiaryAccount)).toBe(true);
    expect(labels.has("BetaCustody Secret")).toBe(true);
    expect(labels.has("GammaWallet Secret")).toBe(true);

    const res = dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" });
    expect(res.isError).toBeFalsy();
    const serialized = JSON.stringify(res);

    expect(serialized).not.toContain(primaryAccount);
    expect(serialized).not.toContain(secondaryAccount);
    expect(serialized).not.toContain(tertiaryAccount);
    expect(serialized).not.toContain("11112222");
    expect(serialized).not.toContain("99998888");
    expect(serialized).not.toContain("55556666");
    expect(serialized).not.toContain("AlphaVault Exchange");
    expect(serialized).not.toContain("BetaCustody Secret");
    const parsed = JSON.parse(res.content[0]?.text ?? "{}") as { shortfalls: Array<{ wallet: string; assetKey: string }> };
    expect(parsed.shortfalls).toHaveLength(1);
    expect(parsed.shortfalls[0]?.wallet).toBe("GammaWallet Secret ****4444");
    expect(parsed.shortfalls[0]?.assetKey).toBe("SOL");
  });

  it("masks every account when distinct accounts exceed the label cap and descriptions repeat them", () => {
    const accounts = Array.from({ length: 400 }, (_, index) => `ACCT-${70_000_000 + index}`);
    const capitalLots = accounts.map((accountId, index) => ({
      id: `lot-${index}`,
      source: "crypto" as const,
      broker: `Hidden Custodian ${index}`,
      accountId,
      description: `Sale from ${accountId}`,
      quantity: 1,
      term: "short" as const,
      covered: false,
      reportedOn1099B: true,
      dateSold: "2025-06-15",
      proceedsCents: 100_000,
      costBasisCents: 0,
    }));
    const capitalAcquisitions = capitalLots
      .filter((_, index) => index % 2 === 0)
      .map(({ broker, accountId, description }, index) => ({
        id: `acq-${index}`,
        broker,
        accountId,
        description,
        quantity: 1,
        dateAcquired: "2025-01-10",
        costBasisCents: 60_000,
      }));
    const input: TaxReturnInputDraft = { taxYear: 2025, filingStatus: "single", state: "none", capitalLots, capitalAcquisitions };
    const result = dispatchInvestorTool("taxharness_fill_wallet_basis", { input });
    expect(result.isError).toBeFalsy();
    const serialized = JSON.stringify(result);
    expect(serialized).toContain("****0399");
    expect(accounts.filter((account) => serialized.includes(account) || serialized.includes(account.slice(5)))).toEqual([]);
    const parsed = JSON.parse(result.content[0]?.text ?? "{}") as {
      rows: Array<{ wallet?: string }>;
      shortfalls: Array<{ wallet: string; assetKey: string }>;
    };
    expect(parsed.rows.every((row) => !(row.wallet ?? "").includes("Hidden Custodian"))).toBe(true);
    expect(parsed.shortfalls.some((entry) => entry.wallet === "Hidden Custodian 399 ****0399")).toBe(true);
    expect(parsed.shortfalls.every((entry) => !entry.assetKey.includes("ACCT-"))).toBe(true);
  });
});

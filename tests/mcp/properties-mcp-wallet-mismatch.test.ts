import { describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { runProperty } from "../helpers/property-harness.js";

const WalletPayload = z.object({
  shortfallCount: z.number(),
  basisAddedCents: z.number(),
  mismatchHint: z.string().optional(),
  shortfalls: z.array(z.object({ wallet: z.string(), assetKey: z.string(), missingBasisAcquisitionId: z.string().optional() })),
});

const baseInput = (
  capitalLots: NonNullable<TaxReturnInputDraft["capitalLots"]>,
  capitalAcquisitions: NonNullable<TaxReturnInputDraft["capitalAcquisitions"]>,
): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "cents",
  federalDependentCredits: { dependents: [] },
  capitalLots,
  capitalAcquisitions,
});

describe("taxharness_fill_wallet_basis mismatch diagnostics", () => {
  it("emits a privacy-safe mismatchHint only when an unmatched shortfall matches an acquisition under a different broker or account", () => {
    runProperty({
      name: "wallet-basis-cross-wallet-mismatch-hint",
      runs: 40,
      baseSeed: 0x1099_da01,
      generate: (rng) => ({
        symbol: rng.pick(["BTC", "ETH", "SOL"]),
        mismatchKind: rng.pick(["broker", "account", "same-day", "after-sale", "same-wallet-nobasis", "other-asset", "matched"] as const),
        qty: rng.int(1, 5),
        proceeds: rng.cents(500, 50_000),
        basis: rng.cents(100, 20_000),
      }),
      check: ({ symbol, mismatchKind, qty, proceeds, basis }) => {
        const lotBroker = "Exchange Alpha Secret";
        const lotAccount = "acct-alpha-888";
        const otherBroker = "Ledger Vault Private";
        const otherAccount = "acct-vault-777";
        const acqSymbol = mismatchKind === "other-asset" ? "DOGE" : symbol;
        const acqBroker =
          mismatchKind === "broker" || mismatchKind === "same-day" || mismatchKind === "after-sale" ? otherBroker : lotBroker;
        const acqAccount = mismatchKind === "account" ? otherAccount : lotAccount;
        const dateAcquired = mismatchKind === "after-sale" ? "2025-12-15" : mismatchKind === "same-day" ? "2025-09-01" : "2025-01-10";
        const input = baseInput(
          [
            {
              id: "lot-1",
              owner: "primary",
              source: "crypto",
              broker: lotBroker,
              accountId: lotAccount,
              description: symbol,
              symbol,
              dateSold: "2025-09-01",
              quantity: qty,
              proceedsCents: proceeds,
              costBasisCents: 0,
              term: "short",
              reportedOn1099B: true,
              covered: false,
            },
          ],
          [
            {
              id: "acq-1",
              broker: acqBroker,
              accountId: acqAccount,
              description: acqSymbol,
              symbol: acqSymbol,
              dateAcquired,
              quantity: qty,
              ...(mismatchKind === "same-wallet-nobasis" ? {} : { costBasisCents: basis }),
            },
          ],
        );
        const result = dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" });
        expect(result.isError).toBeUndefined();
        const rawText = result.content[0]?.text ?? "{}";
        const payload = WalletPayload.parse(JSON.parse(rawText));
        const expectsHint = mismatchKind === "broker" || mismatchKind === "account" || mismatchKind === "same-day";
        expect(payload.mismatchHint !== undefined).toBe(expectsHint);
        if (expectsHint) {
          expect(payload.shortfallCount).toBeGreaterThan(0);
          expect(payload.mismatchHint).toContain("broker/wallet");
          for (const label of [lotBroker, lotAccount, otherBroker, otherAccount]) {
            expect(payload.mismatchHint).not.toContain(label);
          }
        }
        for (const secret of [lotAccount, otherBroker, otherAccount]) {
          expect(rawText).not.toContain(secret);
        }
        if (mismatchKind === "matched") {
          expect(rawText).not.toContain(lotBroker);
        } else {
          expect(payload.shortfalls[0]?.wallet).toBe(`${lotBroker} ****a888`);
          expect(payload.shortfalls[0]?.assetKey).toBe(symbol);
        }
      },
    });
  });

  it("mentions the wildcard in invalid fields errors from taxharness_template", () => {
    const result = dispatchToolCall("taxharness_template", { fields: [] });
    expect(result.isError).toBe(true);
    const body = z.object({ error: z.string() }).parse(JSON.parse(result.content[0]?.text ?? "{}"));
    expect(body.error).toContain('["*"]');
  });
});

import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { maskAccountId } from "../../src/redaction/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { runAsyncProperty, runProperty } from "../helpers/property-harness.js";

const roots: string[] = [];
const NOW = () => "2026-04-01T12:00:00.000Z";

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-wallet-ux-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

const ShortfallSchema = z.object({
  disposalId: z.string(),
  lotIndex: z.number(),
  rowId: z.string(),
  wallet: z.string(),
  assetKey: z.string(),
  microUnits: z.number(),
  proceedsCents: z.number(),
});

const WalletPayloadSchema = z.object({
  shortfallCount: z.number(),
  shortfalls: z.array(ShortfallSchema),
  skippedLots: z.array(z.object({ lotId: z.string(), reason: z.string(), message: z.string() })),
});

const BROKERS = ["Coinbase", "Kraken", "Robinhood Crypto", "Gemini", "Fidelity Crypto"] as const;
const PUBLIC_ASSETS = ["4H95J0R2X", "X9J9K872S", "20J63Z4N3", "BTC", "ETH", "SOL"] as const;

describe("taxharness_fill_wallet_basis shortfall UX and privacy boundary", () => {
  it("preserves non-PII broker names and public DTI/ticker assetKeys in shortfalls while masking only accountId last-4 across stateless and workspace modes", async () => {
    await runAsyncProperty({
      name: "shortfall broker and public assetKey preserved with masked account",
      runs: 30,
      baseSeed: 0x2027_0301,
      generate: (rng) => ({
        broker: rng.pick(BROKERS),
        asset: rng.pick(PUBLIC_ASSETS),
        accountStyle: rng.pick(["full", "already_masked", "short4", "none"] as const),
        digits: rng.digits(8),
        samePayerOn1099Int: rng.bool(0.5),
        proceeds: rng.cents(1_000, 5_000_000),
      }),
      check: async ({ broker, asset, accountStyle, digits, samePayerOn1099Int, proceeds }) => {
        const last4 = digits.slice(-4);
        const accountId =
          accountStyle === "full"
            ? `ACCT-${digits}`
            : accountStyle === "already_masked"
              ? `****${last4}`
              : accountStyle === "short4"
                ? last4
                : undefined;
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          ...(samePayerOn1099Int
            ? {
                form1099Ints: [
                  {
                    id: "int-1",
                    owner: "primary",
                    payer: broker,
                    box1InterestCents: 25_000,
                    box3UsTreasuryInterestCents: 0,
                    box4FedWithheldCents: 0,
                    box8TaxExemptInterestCents: 0,
                  },
                ],
              }
            : {}),
          capitalLots: [
            {
              id: "da-shortfall-1",
              source: "crypto",
              broker,
              ...(accountId !== undefined ? { accountId } : {}),
              description: asset,
              symbol: asset,
              quantity: 0.5,
              term: "short",
              covered: false,
              reportedOn1099B: true,
              dateSold: "2025-08-15",
              proceedsCents: proceeds,
              costBasisCents: 0,
            },
          ],
          capitalAcquisitions: [],
        };

        const expectedMasked = accountId !== undefined ? maskAccountId(accountId) : "";
        const expectedWallet = expectedMasked ? `${broker} ${expectedMasked}` : broker;

        const stateless = dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" });
        expect(stateless.isError).toBeUndefined();
        const statelessText = stateless.content[0]?.text ?? "{}";
        const statelessPayload = WalletPayloadSchema.parse(JSON.parse(statelessText));
        expect(statelessPayload.shortfallCount).toBe(1);
        expect(statelessPayload.shortfalls[0]?.wallet).toBe(expectedWallet);
        expect(statelessPayload.shortfalls[0]?.assetKey).toBe(asset);
        expect(statelessPayload.shortfalls[0]?.wallet).not.toContain("[redacted]");
        expect(statelessPayload.shortfalls[0]?.assetKey).not.toContain("[redacted]");
        if (accountStyle === "full") {
          expect(statelessText).not.toContain(`ACCT-${digits}`);
          expect(statelessText).not.toContain(digits);
        }

        const root = tempRoot();
        const opts = { root, now: NOW };
        await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws-ux", input }, opts);
        const ws = await dispatchLocalInvestorTool("taxharness_fill_wallet_basis", { workspace: "ws-ux", method: "fifo" }, opts);
        expect(ws.isError).toBeUndefined();
        const wsText = ws.content[0]?.text ?? "{}";
        const wsPayload = WalletPayloadSchema.parse(JSON.parse(wsText));
        expect(wsPayload.shortfalls[0]?.wallet).toBe(expectedWallet);
        expect(wsPayload.shortfalls[0]?.assetKey).toBe(asset);
        if (accountStyle === "full") {
          expect(wsText).not.toContain(`ACCT-${digits}`);
          expect(wsText).not.toContain(digits);
        }
      },
    });
  });

  it("still redacts SSNs, EINs, emails, employer/entity labels, and unmasked accountIds embedded in shortfall broker or fallback description", () => {
    runProperty({
      name: "shortfall privacy boundary redacts embedded PII",
      runs: 30,
      baseSeed: 0x2027_0302,
      generate: (rng) => ({
        employer: `${rng.pick(["Priyanka", "Oren", "Calloway", "Marisol"] as const)} ${rng.pick(["Meadows", "Hargrove", "Idris", "Kowalski"] as const)} LLC`,
        ssn: `${rng.int(100, 899)}-${rng.int(10, 99)}-${rng.int(1000, 9999)}`,
        ein: `${rng.int(10, 99)}-${rng.int(1000000, 9999999)}`,
        email: `tax${rng.int(10, 99)}@private-domain.test`,
        accountId: `ACCT-${rng.digits(10)}`,
      }),
      check: ({ employer, ssn, ein, email, accountId }) => {
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer, box1WagesCents: 10_000_000, box2FedWithheldCents: 1_500_000 }],
          capitalLots: [
            {
              id: "da-pii-1",
              source: "crypto",
              broker: `Coinbase ${employer} ${ssn} ${ein} ${email} ${accountId}`,
              accountId,
              description: `Token ${accountId} ${email} ${ssn}`,
              quantity: 1,
              term: "short",
              covered: false,
              reportedOn1099B: true,
              dateSold: "2025-07-10",
              proceedsCents: 200_000,
              costBasisCents: 0,
            },
          ],
          capitalAcquisitions: [],
        };

        const res = dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" });
        expect(res.isError).toBeUndefined();
        const rawText = res.content[0]?.text ?? "{}";
        const payload = WalletPayloadSchema.parse(JSON.parse(rawText));
        expect(payload.shortfallCount).toBe(1);
        for (const secret of [employer, ssn, ein, email, accountId, accountId.slice(5)]) {
          expect(rawText).not.toContain(secret);
        }
        expect(payload.shortfalls[0]?.wallet).toContain("Coinbase");
        expect(payload.shortfalls[0]?.wallet).toContain(maskAccountId(accountId));
      },
    });
  });

  it("keeps 1099-DA reportedOn1099B: false in skippedLots with Box I/L guidance while routing reportedOn1099B: true shortfalls with readable broker and DTI", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      capitalLots: [
        {
          id: "da-unreported",
          source: "crypto",
          broker: "Coinbase",
          accountId: "****7781",
          description: "Bitcoin",
          symbol: "4H95J0R2X",
          quantity: 0.5,
          term: "short",
          covered: false,
          reportedOn1099B: false,
          dateSold: "2025-08-15",
          proceedsCents: 2_500_000,
          costBasisCents: 0,
        },
        {
          id: "da-reported",
          source: "crypto",
          broker: "Coinbase",
          accountId: "****7781",
          description: "Bitcoin",
          symbol: "4H95J0R2X",
          quantity: 0.5,
          term: "short",
          covered: false,
          reportedOn1099B: true,
          dateSold: "2025-08-16",
          proceedsCents: 2_500_000,
          costBasisCents: 0,
        },
      ],
      capitalAcquisitions: [],
    };
    const res = dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" });
    expect(res.isError).toBeUndefined();
    const payload = WalletPayloadSchema.parse(JSON.parse(res.content[0]?.text ?? "{}"));
    expect(payload.skippedLots).toHaveLength(1);
    expect(payload.skippedLots[0]).toMatchObject({ lotId: "da-unreported", reason: "unreported_on_1099" });
    expect(payload.skippedLots[0]?.message).toContain("reportedOn1099B: true");
    expect(payload.skippedLots[0]?.message).toContain("Box I/L");
    expect(payload.shortfalls).toHaveLength(1);
    expect(payload.shortfalls[0]).toMatchObject({ disposalId: "da-reported", wallet: "Coinbase ****7781", assetKey: "4H95J0R2X" });
  });
});

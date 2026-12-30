import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { evaluateExportGate } from "../../src/export/export-gate.js";
import { dispatchInvestorTool } from "../../src/mcp/core/investor-tools.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchLocalInvestorTool } from "../../src/mcp/reasoning/investor.js";
import { dispatchWorkspaceTool } from "../../src/mcp/workspace/tools.js";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import { d } from "../../src/tax/core/index.js";
import type { CapitalLot, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";

const roots: string[] = [];
const NOW = () => "2026-04-01T12:00:00.000Z";

function tempRoot(): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "taxharness-r2-fixes-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
  roots.length = 0;
});

const SkippedLotSchema = z.object({ lotId: z.string(), lotIndex: z.number(), reason: z.string(), message: z.string() });

const WalletPayloadSchema = z.object({
  rows: z.array(z.unknown()),
  basisAddedCents: z.number(),
  shortfallCount: z.number(),
  skippedLots: z.array(SkippedLotSchema),
});

const GapsPayloadSchema = z.object({
  filingReadiness: z.string().optional(),
  missingDocRadar: z.array(z.object({ id: z.string(), status: z.string(), matchedCount: z.number() })),
  opportunities: z.array(z.object({ id: z.string(), status: z.string() })),
});

function baseDraft(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "none",
    roundingMode: "cents",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(80_000), box2FedWithheldCents: d(10_000) }],
  };
}

function parseJson<T>(res: { isError?: boolean; content: Array<{ text?: string }> }, schema: z.ZodType<T>): T {
  expect(res.isError).not.toBe(true);
  return schema.parse(JSON.parse(res.content[0]?.text ?? "{}"));
}

describe("taxharness_fill_wallet_basis skippedLots diagnostics", () => {
  it("reports missing symbol, quantity, covered: false, reportedOn1099B: true, and dateSold across combinations", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 100, max: 5_000_000 }),
        (hasSymbol, hasQuantity, covered, reportedOn1099B, hasDateSold, proceedsCents) => {
          const input: TaxReturnInputDraft = {
            ...baseDraft(),
            capitalLots: [
              {
                id: "crypto-import-1",
                source: "crypto",
                broker: "SecretCoin Exchange",
                accountId: "ACCT-987654321",
                description: "Crypto disposal from ACCT-987654321",
                ...(hasSymbol ? { symbol: "BTC" } : {}),
                ...(hasQuantity ? { quantity: 0.5 } : {}),
                term: "short",
                covered,
                reportedOn1099B,
                ...(hasDateSold ? { dateSold: "2025-07-15" } : {}),
                proceedsCents,
                costBasisCents: 0,
              },
            ],
            capitalAcquisitions: [
              {
                id: "acq-1",
                broker: "SecretCoin Exchange",
                accountId: "ACCT-987654321",
                description: "BTC buy",
                symbol: "BTC",
                quantity: 0.5,
                dateAcquired: "2025-01-10",
                costBasisCents: 1_000_000,
              },
            ],
          };

          const raw = dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" });
          const serialized = JSON.stringify(raw);
          expect(serialized).not.toContain("SecretCoin Exchange");
          expect(serialized).not.toContain("ACCT-987654321");

          const payload = parseJson(raw, WalletPayloadSchema);
          const expectedReasons = [
            ...(!hasSymbol ? ["missing_symbol"] : []),
            ...(!hasQuantity ? ["missing_quantity"] : []),
            ...(covered ? ["covered"] : []),
            ...(!reportedOn1099B ? ["unreported_on_1099"] : []),
            ...(!hasDateSold ? ["missing_date_sold"] : []),
          ];

          if (expectedReasons.length === 0) {
            expect(payload.skippedLots).toEqual([]);
            expect(payload.basisAddedCents).toBe(1_000_000);
          } else {
            expect(payload.skippedLots).toHaveLength(1);
            const entry = payload.skippedLots[0];
            expect(entry?.lotId).toBe("crypto-import-1");
            expect(entry?.lotIndex).toBe(0);
            expect(entry?.reason).toBe(expectedReasons.join(","));
            if (!hasSymbol) expect(entry?.message).toContain("capitalLots[].symbol");
            if (!hasQuantity) expect(entry?.message).toContain("capitalLots[].quantity");
            if (covered) expect(entry?.message).toContain("covered: false");
            if (!reportedOn1099B) {
              expect(entry?.message).toContain(
                "Only set reportedOn1099B: true if the broker reported proceeds to the IRS on Form 1099-DA (Box H/K)",
              );
              expect(entry?.message).toContain(
                "for unreported sales (Box I/L), patch costBasisCents and dateAcquired directly via taxharness_workspace_patch.",
              );
            }
            if (!hasDateSold) expect(entry?.message).toContain("capitalLots[].dateSold");
            if (!hasSymbol || !hasQuantity || covered || !hasDateSold) {
              expect(entry?.message).toContain("capitalAcquisitions");
            }
          }
        },
      ),
      { numRuns: 32 },
    );
  });

  it("returns skippedLots in workspace mode and omits spouse-excluded lots on MFS returns", async () => {
    const input: TaxReturnInputDraft = {
      ...baseDraft(),
      filingStatus: "mfs",
      capitalLots: [
        {
          id: "primary-skip",
          owner: "primary",
          source: "crypto",
          broker: "Exchange",
          description: "BTC sale",
          term: "short",
          covered: true,
          reportedOn1099B: false,
          dateSold: "2025-05-10",
          proceedsCents: d(12_000),
          costBasisCents: 0,
        },
        {
          id: "spouse-excluded",
          owner: "spouse",
          source: "crypto",
          broker: "Exchange",
          description: "ETH sale",
          term: "short",
          covered: true,
          reportedOn1099B: false,
          dateSold: "2025-05-10",
          proceedsCents: d(5_000),
          costBasisCents: 0,
        },
      ],
      capitalAcquisitions: [],
    };
    const root = tempRoot();
    const opts = { root, now: NOW };
    await dispatchWorkspaceTool("taxharness_workspace_open", { workspace: "ws-skip", input }, opts);
    const payload = parseJson(
      await dispatchLocalInvestorTool("taxharness_fill_wallet_basis", { workspace: "ws-skip" }, opts),
      WalletPayloadSchema,
    );
    expect(payload.rows).toEqual([]);
    expect(payload.skippedLots.map((entry) => entry.lotId)).toEqual(["primary-skip"]);
  });

  it("omits nonzero costBasisCents crypto lots even when dateAcquired is blank", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 5_000_000 }), fc.boolean(), (costBasisCents, covered) => {
        const input: TaxReturnInputDraft = {
          ...baseDraft(),
          capitalLots: [
            {
              id: "has-basis-blank-date",
              source: "crypto",
              broker: "Exchange",
              description: "BTC sale with known basis",
              term: "short",
              covered,
              reportedOn1099B: false,
              dateSold: "2025-07-15",
              proceedsCents: d(10_000),
              costBasisCents,
            },
          ],
          capitalAcquisitions: [],
        };
        const payload = parseJson(dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" }), WalletPayloadSchema);
        expect(payload.skippedLots).toEqual([]);
      }),
      { numRuns: 16 },
    );
  });

  it("distinguishes Box H/K from Box I/L when reportedOn1099B is false with no other blockers", () => {
    const input: TaxReturnInputDraft = {
      ...baseDraft(),
      capitalLots: [
        {
          id: "unreported-only",
          source: "crypto",
          broker: "Exchange",
          description: "BTC sale",
          symbol: "BTC",
          quantity: 1,
          term: "short",
          covered: false,
          reportedOn1099B: false,
          dateSold: "2025-07-15",
          proceedsCents: d(10_000),
          costBasisCents: 0,
        },
      ],
      capitalAcquisitions: [],
    };
    const payload = parseJson(dispatchInvestorTool("taxharness_fill_wallet_basis", { input, method: "fifo" }), WalletPayloadSchema);
    expect(payload.skippedLots).toHaveLength(1);
    expect(payload.skippedLots[0]?.reason).toBe("unreported_on_1099");
    expect(payload.skippedLots[0]?.message).toBe(
      "Only set reportedOn1099B: true if the broker reported proceeds to the IRS on Form 1099-DA (Box H/K); for unreported sales (Box I/L), patch costBasisCents and dateAcquired directly via taxharness_workspace_patch.",
    );
  });
});

describe("FORM_1099_DA_MISSING_BASIS on imported unreported crypto lots", () => {
  it("flags unreported crypto lots with positive proceeds, $0 basis, and missing dateAcquired and blocks filing", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 5_000_000 }),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        fc.boolean(),
        (proceedsCents, covered, hasDateAcquired, hasBasis, hasAcqId) => {
          const lot: CapitalLot = {
            id: "csv-da-1",
            source: "crypto",
            broker: "Wallet Import",
            description: "BTC disposal",
            symbol: "BTC",
            term: "short",
            covered,
            reportedOn1099B: false,
            ...(hasDateAcquired ? { dateAcquired: "2024-02-01" } : {}),
            dateSold: "2025-08-20",
            proceedsCents,
            costBasisCents: hasBasis ? 100 : 0,
            washSaleDisallowedCents: 0,
            ...(hasAcqId ? { basisAcquisitionId: "acq-1" } : {}),
          };
          const warnings = capitalWarnings([lot]).filter((warning) => warning.code === "FORM_1099_DA_MISSING_BASIS");
          const shouldFlag = !hasDateAcquired && !hasBasis && !hasAcqId;
          expect(warnings).toHaveLength(shouldFlag ? 1 : 0);

          const draft: TaxReturnInputDraft = { ...baseDraft(), capitalLots: [lot] };
          const result = calculateReturn(draft);
          const readiness = filingReadiness(draft, result);
          const gate = evaluateExportGate(draft, result);
          expect(result.invariants).toEqual([]);
          if (shouldFlag) {
            expect(readiness.status).toBe("draft");
            expect(readiness.reasons.map((r) => r.code)).toContain("FORM_1099_DA_MISSING_BASIS");
            expect(gate.ok).toBe(false);
          } else {
            expect(readiness.reasons.map((r) => r.code)).not.toContain("FORM_1099_DA_MISSING_BASIS");
          }
        },
      ),
      { numRuns: 32 },
    );
  });

  it("blocks export after importing a boxless crypto CSV row with $0 basis and blank date acquired", () => {
    const csv = [
      "Symbol,Digital Asset Name,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis",
      "BTC,Bitcoin,0.5,,2025-09-01,25000.00,0.00",
    ].join("\n");
    const parsed = parseCapitalCsv(csv, "Exchange", "crypto-wallet.csv");
    expect(parsed.capitalLots).toHaveLength(1);
    const lot = parsed.capitalLots[0];
    expect(lot?.reportedOn1099B).toBe(false);
    expect(lot?.dateAcquired).toBeUndefined();

    const draft: TaxReturnInputDraft = { ...baseDraft(), capitalLots: parsed.capitalLots };
    const result = calculateReturn(draft);
    const readiness = filingReadiness(draft, result);
    expect(result.invariants).toEqual([]);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.map((r) => r.code)).toContain("FORM_1099_DA_MISSING_BASIS");
  });

  it("remains invariant under input shuffling for mixed reported and unreported crypto lots", () => {
    const reported: CapitalLot = {
      id: "rep-1",
      source: "crypto",
      broker: "Coinbase",
      description: "ETH",
      symbol: "ETH",
      term: "short",
      covered: false,
      reportedOn1099B: true,
      dateSold: "2025-06-01",
      proceedsCents: d(4_000),
      costBasisCents: 0,
      washSaleDisallowedCents: 0,
    };
    const unreported: CapitalLot = {
      id: "csv-1",
      source: "crypto",
      broker: "Self-Custody",
      description: "SOL",
      symbol: "SOL",
      term: "short",
      covered: false,
      reportedOn1099B: false,
      dateSold: "2025-06-02",
      proceedsCents: d(2_000),
      costBasisCents: 0,
      washSaleDisallowedCents: 0,
    };
    const forward = capitalWarnings([reported, unreported]).map((w) => [w.code, w.message]);
    const reverse = capitalWarnings([unreported, reported]).map((w) => [w.code, w.message]);
    expect(reverse).toEqual(forward);
    expect(forward.filter(([code]) => code === "FORM_1099_DA_MISSING_BASIS")).toHaveLength(2);
  });

  it("excludes spouse unreported crypto lots from FORM_1099_DA_MISSING_BASIS when excludesSpouse is true", () => {
    const spouseLot: CapitalLot = {
      id: "spouse-unreported-1",
      owner: "spouse",
      source: "crypto",
      broker: "Self-Custody",
      description: "ETH sale",
      symbol: "ETH",
      term: "short",
      covered: false,
      reportedOn1099B: false,
      dateSold: "2025-08-01",
      proceedsCents: d(5_000),
      costBasisCents: 0,
      washSaleDisallowedCents: 0,
    };
    const primaryLot: CapitalLot = { ...spouseLot, id: "primary-unreported-1", owner: "primary" };

    const mfsWarnings = capitalWarnings([spouseLot, primaryLot], [], true).filter(
      (warning) => warning.code === "FORM_1099_DA_MISSING_BASIS",
    );
    expect(mfsWarnings).toHaveLength(1);
    expect(mfsWarnings[0]?.message).toContain("primary-unreported-1");
    expect(mfsWarnings[0]?.message).not.toContain("spouse-unreported-1");

    const spouseOnlyMfs = capitalWarnings([spouseLot], [], true).filter((warning) => warning.code === "FORM_1099_DA_MISSING_BASIS");
    expect(spouseOnlyMfs).toEqual([]);

    const mfjWarnings = capitalWarnings([spouseLot, primaryLot], [], false).filter(
      (warning) => warning.code === "FORM_1099_DA_MISSING_BASIS",
    );
    expect(mfjWarnings).toHaveLength(2);

    const mfsDraft: TaxReturnInputDraft = { ...baseDraft(), filingStatus: "mfs", capitalLots: [spouseLot] };
    const result = calculateReturn(mfsDraft);
    expect(result.invariants).toEqual([]);
    expect(filingReadiness(mfsDraft, result).reasons.map((r) => r.code)).not.toContain("FORM_1099_DA_MISSING_BASIS");
  });
});

describe("taxharness_check_gaps retirement activity detection for iraDeduction and seRetirement", () => {
  it("marks retirement_hsa present for any non-zero IRA or SE retirement and hsa_ira entered only for IRA", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("primaryTrad", "primaryRoth", "spouseTrad", "spouseRoth", "seEmployer", "seEmployee"),
        fc.integer({ min: 100, max: 700_000 }),
        (variant, amountCents) => {
          const isMfj = variant === "spouseTrad" || variant === "spouseRoth";
          const isSe = variant === "seEmployer" || variant === "seEmployee";
          const draft: TaxReturnInputDraft = {
            ...baseDraft(),
            filingStatus: isMfj ? "mfj" : "single",
            ...(variant === "primaryTrad" ? { iraDeduction: { primary: { traditionalContributionCents: amountCents } } } : {}),
            ...(variant === "primaryRoth" ? { iraDeduction: { primary: { rothContributionCents: amountCents } } } : {}),
            ...(variant === "spouseTrad" ? { iraDeduction: { spouse: { traditionalContributionCents: amountCents } } } : {}),
            ...(variant === "spouseRoth" ? { iraDeduction: { spouse: { rothContributionCents: amountCents } } } : {}),
            ...(variant === "seEmployer" ? { seRetirement: { planType: "sep_ira", employerContributionCents: amountCents } } : {}),
            ...(variant === "seEmployee" ? { seRetirement: { planType: "solo_401k", employeeDeferralCents: amountCents } } : {}),
          };
          const payload = parseJson(dispatchReasoningTool("taxharness_check_gaps", { input: draft }), GapsPayloadSchema);
          const radar = payload.missingDocRadar.find((entry) => entry.id === "retirement_hsa");
          const opp = payload.opportunities.find((entry) => entry.id === "hsa_ira");
          expect(radar?.status).toBe("present");
          expect(radar?.matchedCount).toBeGreaterThanOrEqual(1);
          expect(opp?.status).toBe(isSe ? "available" : "entered");
        },
      ),
      { numRuns: 30 },
    );
  });

  it("keeps retirement_hsa not_reported and hsa_ira available when IRA and SE retirement contributions are zero", () => {
    const draft: TaxReturnInputDraft = {
      ...baseDraft(),
      iraDeduction: { primary: { traditionalContributionCents: 0, rothContributionCents: 0 } },
      seRetirement: { planType: "sep_ira", employerContributionCents: 0, employeeDeferralCents: 0 },
    };
    const payload = parseJson(dispatchReasoningTool("taxharness_check_gaps", { input: draft }), GapsPayloadSchema);
    expect(payload.missingDocRadar.find((entry) => entry.id === "retirement_hsa")).toMatchObject({
      status: "not_reported",
      matchedCount: 0,
    });
    expect(payload.opportunities.find((entry) => entry.id === "hsa_ira")?.status).toBe("available");
  });
});

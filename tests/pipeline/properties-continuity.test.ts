import { mkdtempSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { generateValidatedFilingPacket } from "../../src/export/index.js";
import { dispatchInterview } from "../../src/mcp/core/interview-tool.js";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { dispatchWorkspaceTool, readWorkspaceInput } from "../../src/mcp/workspace/tools.js";
import { parsePriorYearCarryforward } from "../../src/parsers/carryforward.js";
import { CarryoverLedgerSchema, carryoverTotals, rollForward } from "../../src/tax/carryover-ledger.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const base = { taxYear: 2025, filingStatus: "mfj", state: "none" };
const bank = { id: "b", payer: "North Bank", box1InterestCents: 501 };
function advance(raw: unknown) {
  const data = TaxReturnInputSchema.parse(raw);
  const result = calculateReturn(data);
  const seed = rollForward(result, data);
  const next = TaxReturnInputSchema.parse(JSON.parse(JSON.stringify(seed)));
  return { f: result.federal, next, ledger: next.carryoverLedger!, totals: carryoverTotals(next.carryoverLedger!.entries) };
}
describe("Carryover continuity", () => {
  it("conserves each computed balance and keeps activity and taxpayer ownership", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1001, max: 250000 }), (n) => {
        const { f, next, totals } = advance({
          ...base,
          priorShortTermLossCarryforwardCents: n,
          priorLongTermLossCarryforwardCents: n + 1,
          priorQbiLossCarryforwardCents: n,
          priorQbiSstbLossCarryforwardCents: n - 1,
          priorYearAmtCreditCents: n,
          form8606: { priorBasisCents: n },
          spouseForm8606: { priorBasisCents: n + 1 },
          passiveActivities: [
            { id: "a", currentIncomeOrLossCents: -n },
            { id: "b", currentIncomeOrLossCents: -2 * n },
          ],
          scheduleA: { charitableCashCents: 5 * n, charitableNonCashCents: 4 * n },
          form4562: { assets: [{ costBasisCents: 10 * n, placedInServiceYear: 2025, recoveryPeriodYears: 5, section179ElectedCents: n }] },
          form6252: { sellingPriceCents: 4 * n, adjustedBasisCents: 2 * n, paymentsReceivedCurrentYearCents: n },
          foreignTaxCreditVintages: [
            { basket: "passive", taxYear: 2023, amountCents: n },
            { basket: "general", taxYear: 2022, amountCents: n + 2 },
          ],
          foreignPassiveIncomeCents: 0,
          foreignGeneralIncomeCents: 0,
        });
        expect(totals).toMatchObject({
          shortTerm: f.scheduleD.shortTermCapitalLossCarryforwardCents,
          longTerm: f.scheduleD.longTermCapitalLossCarryforwardCents,
          qbi: f.qbiLossCarryforwardOutCents,
          sstb: f.qbiSstbLossCarryforwardOutCents,
          amt: f.amtCreditCarryforwardOutCents,
          ira: n,
          spouseIra: n + 1,
          passive: sumSafeCents([n, 2 * n]),
          charityCash: f.scheduleA!.charitableCashCarryoverOutCents,
          charityNonCash: f.scheduleA!.charitableNonCashCarryoverOutCents,
          depreciation: f.form4562!.assets[0]!.remainingBasisCents,
          section179: f.form4562!.section179CarryforwardOutCents,
          installment: f.form6252!.remainingDeferredGainCents,
          ftcPassive: n,
          ftcGeneral: n + 2,
        });
        expect(next.passiveActivities?.map((a) => [a.id, a.priorSuspendedLossCents, a.currentIncomeOrLossCents])).toEqual([
          ["a", n, 0],
          ["b", 2 * n, 0],
        ]);
        expect(next.form6252).toMatchObject({
          priorYearPaymentsReceivedCents: n,
          paymentsReceivedCurrentYearCents: 0,
          isYearOfSale: false,
        });
        expect(next.form4562?.assets[0]?.priorDepreciationCents).toBe(sumSafeCents([10 * n, -totals.depreciation]));
        expect(calculateReturn(next).federal.form4562?.assets[0]?.macrsBasisCents).toBe(f.form4562!.assets[0]!.macrsBasisCents);
      }),
      { numRuns: 25 },
    );
  });
  it("preserves deferred replacement lots, not the original taxable sales", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 100000 }), (n) => {
        const common = { broker: "Broker", description: "ACME", symbol: "ACME", quantity: 10, accountType: "Taxable" };
        const { totals, next, ledger } = advance({
          ...base,
          capitalLots: [
            {
              ...common,
              id: "loss",
              source: "1099-b",
              accountId: "A",
              term: "short",
              covered: true,
              dateAcquired: "2025-06-01",
              dateSold: "2025-12-01",
              proceedsCents: 40000,
              costBasisCents: 40000 + n,
            },
          ],
          capitalAcquisitions: [{ ...common, id: "buy", accountId: "B", dateAcquired: "2025-12-15" }],
        });
        expect(totals.wash).toBe(n);
        expect(ledger.entries.find((r) => r.kind === "wash")?.wash).toMatchObject({ lossLotId: "loss", acquisitionId: "buy" });
        expect(next.capitalLots).toHaveLength(0);
      }),
      { numRuns: 12 },
    );
  });
  it("expires only past the final eligible year; never re-ages undated history", () => {
    const { ledger, next, totals } = advance({
      ...base,
      foreignPassiveIncomeCents: 0,
      foreignTaxCreditVintages: [
        { basket: "passive", taxYear: 2015, amountCents: 150 },
        { basket: "passive", taxYear: 2016, amountCents: 160 },
      ],
      carryoverLedger: {
        version: 1,
        sourceYear: 2024,
        entries: [2020, 2021].map((originYear) => ({ kind: "charityCash", amountCents: originYear, originYear, provenance: "calculated" })),
        provenance: "calculated",
        expectedDocuments: [],
        warnings: [],
      },
    });
    expect(totals.charityCash).toBe(2021);
    expect(next.foreignTaxCreditVintages).toEqual([{ basket: "passive", taxYear: 2016, amountCents: 160 }]);
    expect(ledger.warnings.join(" ")).toContain("Expired");
    expect(CarryoverLedgerSchema.safeParse({ ...ledger, version: 2 }).success).toBe(false);
    expect(() => advance(next)).toThrow();
    const legacy = parsePriorYearCarryforward({ schemaVersion: 1, priorYearAgiCents: 0, priorYearFederalTaxCents: 0 });
    expect(legacy.provenance).toBe("user_attested");
    expect(legacy.warnings.join(" ")).toContain("not confirmed zero");
  });
  it("creates a private separate draft and reconciles expected forms by issuer", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "continuity-")));
    const open = (args: Record<string, unknown>) => dispatchWorkspaceTool("taxharness_workspace_open", args, { root });
    try {
      expect((await open({ workspace: "old", input: { ...base, form1099Ints: [bank] } })).isError).toBeUndefined();
      const args = { workspace: "new", rollForwardFrom: "old" };
      const created = await open(args);
      expect(created.isError, created.content[0]?.text).toBeUndefined();
      expect(created.content[0]?.text).not.toContain(bank.payer);
      expect((await open(args)).isError).toBe(true);
      expect((await open({ ...args, workspace: "bad", input: base })).isError).toBe(true);
      const draft = readWorkspaceInput("new", root);
      if (!draft.ok) throw Error(draft.error);
      const next = TaxReturnInputSchema.parse(draft.input);
      expect(next.taxYear).toBe(2026);
      expect(next.form1099Ints).toEqual([]);
      expect(next.carryoverLedger?.provenance).toBe("user_attested");
      const revisions = join(root, "new", "revisions");
      expect(statSync(join(revisions, readdirSync(revisions)[0]!)).mode & 0o777).toBe(0o600);
      for (const [payer, result] of [
        ["Other", "missing"],
        ["  NORTH  BANK ", "matched"],
      ]) {
        const gaps = dispatchReasoningTool("taxharness_check_gaps", {
          input: { ...(draft.input as object), form1099Ints: [{ ...bank, payer }] },
        });
        expect(JSON.parse(gaps.content[0]!.text).expectedDocuments).toEqual([{ index: 0, form: "interest", result }]);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

it("keeps whole-dollar depreciation and deferred gain at next-year opening", () => {
  const { f, next } = advance({
    ...base,
    roundingMode: "wholeDollar",
    form6252: { sellingPriceCents: 1000049, adjustedBasisCents: 500050, paymentsReceivedCurrentYearCents: 100000 },
    form4562: { assets: [{ costBasisCents: 1000049, placedInServiceYear: 2025, recoveryPeriodYears: 5 }] },
  });
  const nextResult = calculateReturn(next).federal;
  expect(next.roundingMode).toBe("wholeDollar");
  expect(nextResult.form6252?.remainingDeferredGainCents).toBe(449900);
  expect(nextResult.form6252?.remainingDeferredGainCents).toBe(f.form6252?.remainingDeferredGainCents);
  expect(nextResult.form4562!.assets[0]!.depreciableBasisCents - nextResult.form4562!.assets[0]!.priorDepreciationCents).toBe(800000);
});
it("keeps current tax dated and never reclaims undated FTC in either basket", () => {
  for (const active of [false, true]) {
    const { f, next, ledger } = advance({
      ...base,
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 9000000, box2FedWithheldCents: 0 }],
      form1099Divs: [{ id: "d", payer: "Foreign fund", box1aOrdinaryDividendsCents: 500000, box7ForeignTaxPaidCents: 20000 }],
      foreignPassiveIncomeCents: active ? 500000 : 0,
      foreignGeneralIncomeCents: active ? 300000 : 0,
      foreignGeneralTaxPaidCents: 20000,
      priorForeignTaxCreditCarryforwardCents: 55000,
      priorForeignGeneralTaxCreditCarryforwardCents: 55000,
    });
    for (const [kind, form, basket] of [
      ["ftcPassive", f.form1116, "passive"],
      ["ftcGeneral", f.form1116General, "general"],
    ] as const) {
      const used = form!.allowedCreditCents;
      expect(used > 0).toBe(active);
      const date = Math.max(0, 20000 - used);
      const unknown = 55000 - Math.max(0, used - 20000);
      expect(ledger.entries.filter((r) => r.kind === kind).map((r) => [r.originYear, r.amountCents])).toEqual([
        [undefined, unknown],
        ...(date ? [[2025, date]] : []),
      ]);
      const recalc = calculateReturn({ ...next, foreignPassiveIncomeCents: 0, foreignGeneralIncomeCents: 0 }).federal;
      expect((basket === "general" ? recalc.form1116General : recalc.form1116)?.carryforwardOutCents ?? 0).toBe(date);
    }
  }
});
it("withholds ready status for an unreviewed rolled packet even without input", async () => {
  const { next } = advance({ ...base, roundingMode: "wholeDollar" });
  const result = calculateReturn({ ...next, federalDependentCredits: { dependents: [] } });
  const a = await generateValidatedFilingPacket(result);
  const b = await generateValidatedFilingPacket(result, { input: next });
  for (const packet of [a, b]) {
    expect(packet.readiness.status).toBe("draft");
    expect(packet.readiness.reasons.map((r) => r.code)).toContain("CARRYOVER_REVIEW");
  }
});

it("reports current documents independently from carried issuer reconciliation, without echoing issuers", () => {
  const ledger = { version: 1, sourceYear: 2025, entries: [], provenance: "calculated", warnings: [] };
  const docs = {
    form1099Ints: [bank],
    w2s: [
      { id: "w", owner: "primary", ownerUncertain: true, employer: "Synthetic Employer", box1WagesCents: 1000, box2FedWithheldCents: 0 },
    ],
  };
  for (const expectedDocuments of [[], [{ form: "interest", issuer: "Other Bank" }]]) {
    const result = dispatchInterview({ input: { ...base, taxYear: 2026, ...docs, carryoverLedger: { ...ledger, expectedDocuments } } });
    const encoded = result.content[0]!.text;
    expect(result.isError, encoded).toBeUndefined();
    const out = JSON.parse(encoded);
    expect(out.documents).toEqual([
      { index: 0, form: "primaryW2", result: "review" },
      { index: 1, form: "interest", result: "entered" },
    ]);
    expect(out.expectedDocuments).toEqual(expectedDocuments.map((row, index) => ({ index, form: row.form, result: "missing" })));
    for (const label of [bank.payer, "Other Bank", "Synthetic Employer"]) expect(encoded).not.toContain(label);
  }
});

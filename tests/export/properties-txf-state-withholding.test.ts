import { describe, expect, it } from "vitest";
import { buildTxfUnexportedManifest } from "../../src/export/federal/txf-unexported.js";
import { describeTxfCoverage } from "../../src/export/filing-plan/filing-plan.js";
import { ExportReconciliationError, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { dispatchExportToolCall } from "../../src/mcp/core/export-tools.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { enumerateStateWithholding } from "../../src/tax/states/state-withholding.js";
import { txfManualSteps } from "../../src/ui/shared/return-guide.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const YEARS: readonly TaxYear[] = [2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "mfs"];
const ROUNDING_MODES = ["cents", "wholeDollar"] as const;
const EMITTED_STATE_CODES = new Set([464, 511, 530, 533, 626, 563]);

function parseEmittedStateWithheldCents(txf: string): number {
  const chunks = txf
    .replace(/^\uFEFF/, "")
    .split(/^\^\s*$/m)
    .slice(1);
  let total = 0;
  for (const record of chunks) {
    if (!record.trim()) continue;
    let code = 0;
    let amount = 0;
    for (const rawLine of record.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("N")) code = Number(line.slice(1).trim());
      else if (line.startsWith("$")) {
        const match = /^(-?)(\d+)\.(\d{2})$/.exec(line.slice(1).trim());
        if (match) {
          const cents = Number(match[2]) * 100 + Number(match[3]);
          amount = match[1] === "-" ? -cents : cents;
        }
      }
    }
    if (EMITTED_STATE_CODES.has(code)) total += -amount;
  }
  return total;
}

function tamperTxfCodeAmount(txf: string, targetCode: number, deltaDollars: number): string {
  const lines = txf.split(/\r?\n/);
  let inTarget = false;
  let replaced = false;
  const out = lines.map((line) => {
    const trimmed = line.trim();
    if (trimmed === `N${targetCode}`) inTarget = true;
    else if (trimmed === "^") inTarget = false;
    else if (inTarget && !replaced && trimmed.startsWith("$")) {
      replaced = true;
      return `$${(Number(trimmed.slice(1)) - deltaDollars).toFixed(2)}`;
    }
    return line;
  });
  if (!replaced) throw new Error(`Expected TXF record for N${targetCode}`);
  return out.join("\r\n");
}

function w2Entry(
  id: string,
  owner: "primary" | "spouse",
  wagesCents: number,
  fedCents: number,
  stateCents: number,
  extra?: { state: string; wagesCents: number; withheldCents: number },
) {
  return {
    id,
    owner,
    employer: `${id} Co`,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: fedCents,
    box3SsWagesCents: wagesCents,
    state: "CA",
    box17StateWithheldCents: stateCents,
    ...(extra ? { additionalStates: [extra] } : {}),
  };
}

function ty2025CaNyReproDraft(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    partYearStates: [
      { state: "CA", residency: "full_year" },
      { state: "NY", residency: "nonresident", stateSourceIncomeCents: 2_000_000 },
    ],
    roundingMode: "wholeDollar",
    scheduleDRateGainConfirmed: true,
    federalDependentCredits: { dependents: [] },
    w2s: [w2Entry("w2-ca-ny", "primary", 12_000_000, 2_000_000, 600_000, { state: "NY", wagesCents: 2_000_000, withheldCents: 70_000 })],
    form1099Ints: [
      {
        id: "int-1",
        owner: "primary",
        payer: "First Bank",
        box1InterestCents: 400_000,
        state: "CA",
        box17StateWithholdingCents: 30_000,
        additionalStates: [{ state: "NY", withheldCents: 15_000 }],
      },
    ],
    form1099Divs: [
      {
        id: "div-1",
        owner: "primary",
        payer: "Index Fund",
        box1aOrdinaryDividendsCents: 500_000,
        box1bQualifiedDividendsCents: 300_000,
        state: "CA",
        box16StateWithholdingCents: 40_000,
        additionalStates: [{ state: "NY", withheldCents: 10_000 }],
      },
    ],
    form1099Gs: [
      {
        id: "g-1",
        owner: "primary",
        payerName: "EDD",
        box1UnemploymentCents: 350_000,
        box4FederalWithholdingCents: 35_000,
        state: "CA",
        box11StateWithholdingCents: 35_000,
        additionalStates: [{ state: "NY", withheldCents: 10_000 }],
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        owner: "primary",
        source: "1099-b",
        broker: "Vanguard",
        description: "VTI ETF",
        dateAcquired: "2022-01-15",
        dateSold: "2025-06-10",
        proceedsCents: 1_500_000,
        costBasisCents: 1_000_000,
        term: "long",
        covered: true,
        state: "CA",
        box16StateWithholdingCents: 30_000,
        additionalStates: [{ state: "NY", withheldCents: 10_000 }],
      },
    ],
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
  };
}

function allSixEmittedCodesDraft(): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    state: "CA",
    roundingMode: "cents",
    federalDependentCredits: { dependents: [] },
    w2s: [
      w2Entry("w2-p", "primary", 8_000_000, 1_000_000, 410_000, { state: "NY", wagesCents: 1_000_000, withheldCents: 25_000 }),
      w2Entry("w2-s", "spouse", 6_000_000, 800_000, 320_000),
    ],
    form1099Rs: [
      {
        id: "r-pension",
        owner: "primary",
        payer: "Pension Trust",
        box1GrossDistributionCents: 2_000_000,
        box2aTaxableAmountCents: 2_000_000,
        box4FedWithheldCents: 200_000,
        box7DistributionCode: "7",
        iraSepSimple: false,
        state: "CA",
        stateWithheldCents: 50_000,
        additionalStates: [{ state: "NY", withheldCents: 12_000 }],
      },
      {
        id: "r-ira",
        owner: "primary",
        payer: "IRA Custodian",
        box1GrossDistributionCents: 1_500_000,
        box2aTaxableAmountCents: 1_500_000,
        box4FedWithheldCents: 150_000,
        box7DistributionCode: "7",
        iraSepSimple: true,
        state: "CA",
        stateWithheldCents: 40_000,
      },
      {
        id: "r-simple",
        owner: "spouse",
        payer: "SIMPLE Custodian",
        box1GrossDistributionCents: 1_000_000,
        box2aTaxableAmountCents: 1_000_000,
        box4FedWithheldCents: 100_000,
        box7DistributionCode: "S",
        iraSepSimple: true,
        state: "CA",
        stateWithheldCents: 30_000,
      },
    ],
    form1099Miscs: [
      {
        id: "misc-1",
        owner: "primary",
        payer: "Royalty Co",
        box3OtherIncomeCents: 300_000,
        box4FedWithheldCents: 30_000,
        state: "CA",
        stateWithheldCents: 18_000,
        additionalStates: [{ state: "NY", withheldCents: 9_000 }],
      },
    ],
  };
}

function randomMultiStateDraft(rng: SeededRng): {
  draft: TaxReturnInputDraft;
  oracleTotalIncludedStateCents: number;
  oracleExpectedUnexportedStateCents: number;
} {
  const taxYear = rng.pick(YEARS);
  const filingStatus = rng.pick(STATUSES);
  const roundingMode = rng.pick(ROUNDING_MODES);
  const includesSpouse = filingStatus === "mfj";
  const amt = (max: number) => (rng.bool(0.65) ? rng.int(100, max) : 0);
  const own = (): "primary" | "spouse" => (rng.bool(0.4) ? "spouse" : "primary");
  let oracleTotal = 0;
  let oracleUnexported = 0;
  const track = (owner: "primary" | "spouse", primary: number, extra: number, primaryExported: boolean) => {
    if (!includesSpouse && owner === "spouse") return;
    oracleTotal += primary + extra;
    oracleUnexported += primaryExported ? extra : primary + extra;
  };
  const addRow = (state: string, withheldCents: number) => (withheldCents > 0 ? { additionalStates: [{ state, withheldCents }] } : {});

  const w2p1 = amt(150_000);
  const w2a1 = amt(40_000);
  track("primary", w2p1, w2a1, true);
  const w2o2 = own();
  const w2p2 = amt(120_000);
  const w2a2 = amt(35_000);
  track(w2o2, w2p2, w2a2, true);
  const ro = own();
  const rp = amt(40_000);
  const ra = amt(20_000);
  track(ro, rp, ra, true);
  const mo = own();
  const mp = amt(30_000);
  const ma = amt(15_000);
  track(mo, mp, ma, true);
  const no = own();
  const np = amt(25_000);
  const na = amt(10_000);
  track(no, np, na, false);
  const io = own();
  const ip = amt(20_000);
  const ia = amt(10_000);
  track(io, ip, ia, false);
  const dvO = own();
  const dvP = amt(25_000);
  const dvA = amt(10_000);
  track(dvO, dvP, dvA, false);
  const go = own();
  const gp = amt(30_000);
  const ga = amt(12_000);
  track(go, gp, ga, false);
  const ko = own();
  const kp = amt(20_000);
  const ka = amt(8_000);
  track(ko, kp, ka, false);
  const wgO = own();
  const wgP = amt(20_000);
  const wgA = amt(8_000);
  track(wgO, wgP, wgA, false);
  const lo = own();
  const lp = amt(25_000);
  const la = amt(10_000);
  track(lo, lp, la, false);

  const draft: TaxReturnInputDraft = {
    taxYear,
    filingStatus,
    state: "CA",
    roundingMode,
    scheduleDRateGainConfirmed: true,
    federalDependentCredits: { dependents: [] },
    w2s: [
      w2Entry(
        "w2-1",
        "primary",
        9_000_000,
        1_200_000,
        w2p1,
        w2a1 > 0 ? { state: "NY", wagesCents: 1_000_000, withheldCents: w2a1 } : undefined,
      ),
      w2Entry("w2-2", w2o2, 5_000_000, 600_000, w2p2, w2a2 > 0 ? { state: "NJ", wagesCents: 500_000, withheldCents: w2a2 } : undefined),
    ],
    form1099Rs: [
      {
        id: "r-1",
        owner: ro,
        payer: "Retire Trust",
        box1GrossDistributionCents: 1_000_000,
        box2aTaxableAmountCents: 1_000_000,
        box4FedWithheldCents: 100_000,
        box7DistributionCode: "7",
        iraSepSimple: rng.bool(0.5),
        state: "CA",
        stateWithheldCents: rp,
        ...addRow("NY", ra),
      },
    ],
    form1099Miscs: [
      {
        id: "misc-1",
        owner: mo,
        payer: "Misc LLC",
        box3OtherIncomeCents: 200_000,
        box4FedWithheldCents: 10_000,
        state: "CA",
        stateWithheldCents: mp,
        ...addRow("NY", ma),
      },
    ],
    form1099Necs: [
      {
        id: "nec-1",
        owner: no,
        payer: "Client LLC",
        box1NonemployeeCompensationCents: 400_000,
        box4FedWithheldCents: 0,
        state: "CA",
        stateWithheldCents: np,
        ...addRow("NY", na),
      },
    ],
    form1099Ints: [
      {
        id: "int-1",
        owner: io,
        payer: "Bank A",
        box1InterestCents: 150_000,
        state: "CA",
        box17StateWithholdingCents: ip,
        ...addRow("NY", ia),
      },
    ],
    form1099Divs: [
      {
        id: "div-1",
        owner: dvO,
        payer: "Fund A",
        box1aOrdinaryDividendsCents: 200_000,
        box1bQualifiedDividendsCents: 100_000,
        state: "CA",
        box16StateWithholdingCents: dvP,
        ...addRow("NY", dvA),
      },
    ],
    form1099Gs: [
      {
        id: "g-1",
        owner: go,
        payerName: "State EDD",
        box1UnemploymentCents: 250_000,
        box4FederalWithholdingCents: 25_000,
        state: "CA",
        box11StateWithholdingCents: gp,
        ...addRow("NY", ga),
      },
    ],
    form1099Ks: [
      {
        id: "k-1",
        owner: ko,
        payerName: "Processor",
        box1aGrossAmountCents: 300_000,
        box4FederalWithholdingCents: 20_000,
        state: "CA",
        box8StateWithholdingCents: kp,
        ...addRow("NY", ka),
      },
    ],
    formW2Gs: [
      {
        id: "w2g-1",
        owner: wgO,
        payerName: "Casino",
        box1GrossWinningsCents: 200_000,
        box4FederalWithholdingCents: 40_000,
        state: "CA",
        box15StateWithholdingCents: wgP,
        ...addRow("NY", wgA),
      },
    ],
    capitalLots: [
      {
        id: "lot-1",
        owner: lo,
        source: rng.bool(0.5) ? "1099-b" : "crypto",
        broker: "Broker",
        description: "ASSET",
        dateAcquired: "2022-01-10",
        dateSold: `${taxYear}-05-10`,
        proceedsCents: 600_000,
        costBasisCents: 400_000,
        term: "long",
        covered: true,
        state: "CA",
        box16StateWithholdingCents: lp,
        ...addRow("NY", la),
      },
    ],
  };

  return { draft, oracleTotalIncludedStateCents: oracleTotal, oracleExpectedUnexportedStateCents: oracleUnexported };
}

describe("TXF unexported state withholding tracking and reconciliation", () => {
  it("tracks all $2,500.00 unexported state withholding in TY2025 CA/NY reproduction across manifest, coverage, MCP, and Workbench", () => {
    const input = TaxReturnInputSchema.parse(ty2025CaNyReproDraft());
    const result = calculateReturn(input);
    const manifest = buildTxfUnexportedManifest(input, result);

    expect(manifest.totalUnexportedStateWithheldCents).toBe(250_000);
    const keys = manifest.items.map((item) => item.key);
    expect(keys).toContain("form-1099-int-state-withholding");
    expect(keys).toContain("form-1099-div-state-withholding");
    expect(keys).toContain("form-1099-g-state-withholding");
    expect(keys).toContain("form-1099-b-state-withholding");
    expect(keys).toContain("w2-additional-state-withholding");

    const txf = exportTxf(input, result);
    expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
    expect(parseEmittedStateWithheldCents(txf) + manifest.totalUnexportedStateWithheldCents).toBe(850_000);

    const coverage = describeTxfCoverage(input, result);
    expect(coverage.manualEntryNotices.length).toBeGreaterThanOrEqual(5);
    expect(coverage.manualEntryNotices.some((n) => n.includes("1099-INT") && n.includes("$450.00"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("1099-DIV") && n.includes("$500.00"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("1099-G") && n.includes("$450.00"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("1099-B / 1099-DA") && n.includes("$400.00"))).toBe(true);
    expect(coverage.manualEntryNotices.some((n) => n.includes("W-2 additional state") && n.includes("$700.00"))).toBe(true);

    const mcpResponse = dispatchExportToolCall("taxharness_txf", { input });
    expect(mcpResponse).not.toBeNull();
    expect(mcpResponse?.isError).toBeUndefined();
    const mcpPayload = mcpResponse?.structuredContent as {
      warnings: Array<{ code: string; message: string }>;
      manualEntryNotices: string[];
    };
    expect(mcpPayload.manualEntryNotices).toEqual(coverage.manualEntryNotices);
    expect(mcpPayload.warnings.some((w) => w.code === "TXF_UNEXPORTED_ITEMS")).toBe(true);

    const stepKeys = txfManualSteps(input, result, coverage).map((s) => s.key);
    expect(stepKeys).toContain("form-1099-int-state-withholding");
    expect(stepKeys).toContain("form-1099-div-state-withholding");
    expect(stepKeys).toContain("form-1099-g-state-withholding");
    expect(stepKeys).toContain("form-1099-b-state-withholding");
    expect(stepKeys).toContain("w2-additional-state-withholding");
  });

  it("fails reconcileTxfExport with total_state_withheld_mismatch when any emitted state withholding N-code is tampered", () => {
    const input = TaxReturnInputSchema.parse(allSixEmittedCodesDraft());
    const result = calculateReturn(input);
    const txf = exportTxf(input, result);
    expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

    for (const code of [464, 511, 530, 533, 626, 563]) {
      const tampered = tamperTxfCodeAmount(txf, code, 10);
      let caught: unknown;
      try {
        reconcileTxfExport(input, result, tampered);
      } catch (err) {
        caught = err;
      }
      expect(caught).toBeInstanceOf(ExportReconciliationError);
      const issues = (caught as ExportReconciliationError).issues;
      expect(issues.some((issue) => issue.code === "total_state_withheld_mismatch")).toBe(true);
    }
  });

  it("excludes spouse-owned forms when includesSpouse is false (MFS), matching state-withholding.ts", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfs",
      state: "CA",
      roundingMode: "cents",
      federalDependentCredits: { dependents: [] },
      w2s: [
        w2Entry("w2-p", "primary", 6_000_000, 700_000, 200_000, { state: "NY", wagesCents: 500_000, withheldCents: 15_000 }),
        w2Entry("w2-s", "spouse", 5_000_000, 600_000, 180_000, { state: "NY", wagesCents: 400_000, withheldCents: 22_000 }),
      ],
      form1099Ints: [
        { id: "int-p", owner: "primary", payer: "Bank P", box1InterestCents: 50_000, state: "CA", box17StateWithholdingCents: 5_000 },
        { id: "int-s", owner: "spouse", payer: "Bank S", box1InterestCents: 80_000, state: "CA", box17StateWithholdingCents: 9_000 },
      ],
      form1099Divs: [
        {
          id: "div-s",
          owner: "spouse",
          payer: "Fund S",
          box1aOrdinaryDividendsCents: 100_000,
          state: "CA",
          box16StateWithholdingCents: 11_000,
        },
      ],
      form1099Gs: [
        { id: "g-s", owner: "spouse", payerName: "EDD S", box1UnemploymentCents: 100_000, state: "CA", box11StateWithholdingCents: 12_000 },
      ],
      form1099Miscs: [
        {
          id: "misc-s",
          owner: "spouse",
          payer: "Misc S",
          box3OtherIncomeCents: 100_000,
          state: "CA",
          stateWithheldCents: 8_000,
          additionalStates: [{ state: "NY", withheldCents: 7_000 }],
        },
      ],
      capitalLots: [
        {
          id: "lot-s",
          owner: "spouse",
          source: "1099-b",
          broker: "Broker",
          description: "ETF",
          dateAcquired: "2022-01-01",
          dateSold: "2025-05-01",
          proceedsCents: 200_000,
          costBasisCents: 150_000,
          term: "long",
          covered: true,
          state: "CA",
          box16StateWithholdingCents: 6_000,
        },
      ],
    });
    const result = calculateReturn(input);
    const manifest = buildTxfUnexportedManifest(input, result);
    const txf = exportTxf(input, result);
    const canonicalCa = enumerateStateWithholding(input, "CA").reduce((s, e) => s + e.withheldCents, 0);
    const canonicalNy = enumerateStateWithholding(input, "NY").reduce((s, e) => s + e.withheldCents, 0);

    expect(manifest.includesSpouse).toBe(false);
    expect(manifest.totalUnexportedStateWithheldCents).toBe(20_000);
    expect(parseEmittedStateWithheldCents(txf) + manifest.totalUnexportedStateWithheldCents).toBe(canonicalCa + canonicalNy);
    expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
  });

  it("property: emitted TXF state withholding plus unexported manifest conserves total included input state withholding", () => {
    runProperty({
      name: "txf-state-withholding-conservation",
      baseSeed: 20250415,
      runs: 60,
      generate: (rng) => randomMultiStateDraft(rng),
      check: ({ draft, oracleTotalIncludedStateCents, oracleExpectedUnexportedStateCents }) => {
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const manifest = buildTxfUnexportedManifest(input, result);
        const coverage = describeTxfCoverage(input, result);
        const emittedStateCents = parseEmittedStateWithheldCents(txf);

        expect(manifest.totalUnexportedStateWithheldCents).toBe(oracleExpectedUnexportedStateCents);
        expect(emittedStateCents + manifest.totalUnexportedStateWithheldCents).toBe(oracleTotalIncludedStateCents);
        expect(manifest.items.reduce((sum, item) => sum + item.stateWithheldCents, 0)).toBe(manifest.totalUnexportedStateWithheldCents);
        if (oracleExpectedUnexportedStateCents > 0) {
          expect(coverage.manualEntryNotices.length).toBeGreaterThan(0);
          expect((coverage.unexportedItems ?? []).length).toBeGreaterThan(0);
        }
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
      },
    });
  });
});

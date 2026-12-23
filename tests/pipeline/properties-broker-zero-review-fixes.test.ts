import { describe, expect, it } from "vitest";
import { form8949AdjustmentCode } from "../../src/tax/core/capital-adjustments.js";
import {
  type CapitalAcquisition,
  type CapitalLot,
  type EquityCompFact,
  TaxReturnInputSchema,
  type W2,
} from "../../src/tax/core/schemas.js";
import { assignWalletBasis } from "../../src/tax/crypto-1099da-lots.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyEquityCompFixes, equityCompWarnings, reconcileEquityComp } from "../../src/tax/equity-comp-reconciler.js";
import { buildFederalLines } from "../../src/tax/provenance/line-provenance-federal.js";

const UNCONFIRMED = "EQUITY_COMP_W2_INCOME_UNCONFIRMED";

function lot(id: string, fields: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id,
    source: "1099-b",
    broker: "Morgan Stanley",
    accountId: "MS-1",
    description: "ACME",
    symbol: "ACME",
    quantity: 100,
    term: "short",
    covered: true,
    dateAcquired: "2025-03-15",
    dateSold: "2025-08-01",
    proceedsCents: 1_600_000,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    ...fields,
  };
}

function rsu(lotId: string, fields: Partial<EquityCompFact> = {}): EquityCompFact {
  return {
    id: `f-${lotId}`,
    lotId,
    plan: "rsu",
    acquiredDate: "2025-03-15",
    quantity: 100,
    actualCostCents: 0,
    acquisitionFmvCents: 1_500_000,
    ...fields,
  };
}

function w2(owner: "primary" | "spouse", memoCents = 0): W2 {
  const box14Items = memoCents > 0 ? [{ code: "RSU", amountCents: memoCents }] : [];
  return { id: `w2-${owner}`, owner, employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 0, box14Items } as W2;
}

function buy(id: string, day: string, quantity: number, costBasisCents: number): CapitalAcquisition {
  return { id, broker: "Coinbase", accountId: "main", description: "BTC", symbol: "BTC", quantity, dateAcquired: day, costBasisCents };
}

function sale(id: string, day: string, quantity: number): CapitalLot {
  return {
    id,
    source: "crypto",
    broker: "Coinbase",
    accountId: "main",
    description: "BTC sale",
    symbol: "BTC",
    quantity,
    term: "short",
    covered: false,
    reportedOn1099B: true,
    dateSold: day,
    proceedsCents: 300_000,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
  };
}

describe("Broker-Zero review fixes", () => {
  it("still asks for W-2 proof of RSU income on a lot it leaves alone because of a reported wash sale", () => {
    const input = {
      capitalLots: [lot("loss", { dateSold: "2025-03-01", washSaleDisallowedCents: 10_000 }), lot("rsu")],
      equityCompFacts: [rsu("rsu")],
      w2s: [w2("primary")],
    };
    expect(reconcileEquityComp(input).lots[0]).toMatchObject({ status: "skipped", reason: "wash_sale_reported" });
    expect(reconcileEquityComp(input).w2ShortfallCents.rsu).toBe(1_500_000);
  });

  it("matches RSU income to the owner's own W-2 and ignores spouse lots when spouse wages are left out", () => {
    const capitalLots = [lot("mine", { owner: "primary" }), lot("theirs", { owner: "spouse", costBasisCents: 1_500_000 })];
    const equityCompFacts = [rsu("mine"), rsu("theirs")];
    const joint = { capitalLots, equityCompFacts, w2s: [w2("primary"), w2("spouse", 3_000_000)] };
    expect(reconcileEquityComp(joint).w2ShortfallCents.rsu).toBe(1_500_000);
    const untagged = { ...joint, capitalLots: capitalLots.map(({ owner: _owner, ...rest }) => rest) };
    expect(reconcileEquityComp(untagged).w2ShortfallCents.rsu).toBe(0);
    const separate = { capitalLots, equityCompFacts, w2s: [w2("primary", 1_500_000)] };
    expect(reconcileEquityComp(separate).w2ShortfallCents.rsu).toBe(1_500_000);
    expect(equityCompWarnings(separate, true).filter((w) => w.code === UNCONFIRMED)).toEqual([]);
  });

  it("keeps the broker's other Form 8949 codes when it fixes an equity lot's basis", () => {
    const input = { capitalLots: [lot("rsu", { adjustmentCode: "BD" })], equityCompFacts: [rsu("rsu")], w2s: [] };
    const [fixed] = applyEquityCompFixes(input).capitalLots;
    expect(fixed?.basisReductionCents).toBeUndefined();
    expect(fixed?.adjustmentCode).toBe("D");
    expect(form8949AdjustmentCode(fixed!)).toBe("BD");
  });

  it("keeps Specific ID picks on a shortfall row that is split again, and reads only the map's own keys", () => {
    const options = { specificIds: { d: ["a", "b"] } };
    const first = assignWalletBasis([sale("d", "2025-03-01", 3)], [buy("a", "2025-01-10", 1, 20_000)], options);
    const withB = [buy("a", "2025-01-10", 1, 20_000), buy("b", "2025-01-11", 1, 30_000)];
    const second = assignWalletBasis(first.lots, withB, options);
    expect(second.shortfalls.map((s) => s.rowId)).toEqual(["d#lot-2#lot-2"]);
    const third = assignWalletBasis(second.lots, [...withB, buy("c", "2025-01-12", 1, 40_000)], options);
    expect(third.assignments).toEqual([]);
    expect(third.shortfalls.map((s) => s.rowId)).toEqual(["d#lot-2#lot-2"]);
    const odd = assignWalletBasis([sale("constructor", "2025-03-01", 1)], withB, { specificIds: {} });
    expect(odd.assignments.map((a) => a.acquisitionId)).toEqual(["a"]);
  });

  it("lists every basis change on Schedule D line 7 so the given facts add up to the line", () => {
    const parsed = TaxReturnInputSchema.parse({
      taxYear: 2025,
      capitalLots: [
        lot("cut", { proceedsCents: 100_000, costBasisCents: 80_000, basisReductionCents: 10_000 }),
        lot("espp", { proceedsCents: 100_000, costBasisCents: 80_000, esppOrdinaryIncomeCents: 5_000 }),
      ],
    });
    const result = calculateReturn(parsed);
    const line = buildFederalLines(parsed, result).find((l) => l.steps.some((s) => s.ruleId === "schedule-d.line7"));
    const step = line?.steps.find((s) => s.ruleId === "schedule-d.line7");
    const given = new Map(line?.given.map((f) => [f.id, f.amountCents ?? 0]));
    const total = (step?.from ?? []).reduce((sum, id) => sum + (given.get(id) ?? 0), 0);
    expect(step?.amountCents).toBe(45_000);
    expect(total).toBe(45_000);
  });

  it("fixes a lot whose broker export carried a zero adjustment with no code", () => {
    const input = { capitalLots: [lot("rsu", { adjustmentCents: 0 })], equityCompFacts: [rsu("rsu")], w2s: [] };
    expect(reconcileEquityComp(input).lots[0]).toMatchObject({ status: "fix", neededAdjustmentCents: -1_500_000 });
    const [fixed] = applyEquityCompFixes(input).capitalLots;
    expect(fixed?.adjustmentCents).toBeUndefined();
    expect(fixed?.esppOrdinaryIncomeCents).toBe(1_500_000);
  });

  it("warns about a wrong equity basis it leaves alone because of a wash sale", () => {
    const input = {
      capitalLots: [lot("loss", { dateSold: "2025-03-01", washSaleDisallowedCents: 10_000 }), lot("rsu")],
      equityCompFacts: [rsu("rsu")],
      w2s: [w2("primary", 1_500_000)],
    };
    const warnings = equityCompWarnings(input).filter((w) => w.code === "EQUITY_COMP_BASIS_MISMATCH");
    expect(warnings.map((w) => w.message.includes("lot rsu") && w.message.includes("not changed"))).toEqual([true]);
    const right = { ...input, capitalLots: [input.capitalLots[0]!, lot("rsu", { costBasisCents: 1_500_000 })] };
    expect(equityCompWarnings(right).filter((w) => w.code === "EQUITY_COMP_BASIS_MISMATCH")).toEqual([]);
  });

  it("treats an ESPP sale within a year of purchase as disqualifying even without a grant date", () => {
    const espp: EquityCompFact = {
      id: "f-espp",
      lotId: "espp",
      plan: "espp",
      acquiredDate: "2025-01-31",
      quantity: 100,
      actualCostCents: 850_000,
      acquisitionFmvCents: 1_000_000,
    };
    const input = {
      capitalLots: [lot("espp", { dateAcquired: "2025-01-31", dateSold: "2025-06-01", costBasisCents: 850_000 })],
      equityCompFacts: [espp],
      w2s: [],
    };
    expect(reconcileEquityComp(input).lots[0]).toMatchObject({ status: "fix", disposition: "disqualifying", ordinaryIncomeCents: 150_000 });
    const late = { ...input, capitalLots: [lot("espp", { dateAcquired: "2025-01-31", dateSold: "2026-06-01" })] };
    expect(reconcileEquityComp(late).lots[0]).toMatchObject({ status: "skipped", reason: "missing_dates" });
  });

  it("does not leave a one-unit crypto shortfall when buys add up to the sale before rounding", () => {
    const buys = [buy("a", "2025-01-10", 0.1234564, 20_000), buy("b", "2025-01-11", 0.1234564, 30_000)];
    const result = assignWalletBasis([sale("d", "2025-03-01", 0.2469128)], buys);
    expect(result.shortfalls).toEqual([]);
    expect(result.assignments.map((a) => a.acquisitionId)).toEqual(["a", "b"]);
    expect(result.assignments.reduce((sum, a) => sum + a.costBasisCents, 0)).toBe(50_000);
    const real = assignWalletBasis([sale("d", "2025-03-01", 0.25)], buys);
    expect(real.shortfalls.map((s) => s.microUnits)).toEqual([3_088]);
  });

  it("counts NSO income shown as Box 12 V on one W-2 and as a Box 14 memo on another", () => {
    const nso = (id: string): EquityCompFact => ({ ...rsu(id), plan: "nso", acquisitionFmvCents: 900_000 });
    const employerA = { ...w2("primary"), id: "a", box12: [{ code: "V", amountCents: 900_000 }] } as W2;
    const employerB = { ...w2("primary"), id: "b", box14Items: [{ code: "NSO", amountCents: 900_000 }] } as W2;
    const input = { capitalLots: [lot("x"), lot("y")], equityCompFacts: [nso("x"), nso("y")], w2s: [employerA, employerB] };
    expect(reconcileEquityComp(input).w2ShortfallCents.nso).toBe(0);
  });
});

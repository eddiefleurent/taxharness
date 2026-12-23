import { describe, expect, it } from "vitest";
import { mapForm8949Sheets } from "../../src/export/federal/irs-field-maps.js";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import { form8949AdjustmentCents, form8949AdjustmentCode, form8949GainLossCents } from "../../src/tax/core/capital-adjustments.js";
import { type CapitalAcquisition, type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { applyWashSaleChains } from "../../src/tax/wash-sale-chains.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAXABLE = { broker: "Schwab", accountId: "S-1", accountType: "Individual" };
const OTHER = { broker: "Fidelity", accountId: "F-2", accountType: "Brokerage" };
const IRA = { broker: "Fidelity", accountId: "F-9", accountType: "Roth IRA" };

function iso(day: number): string {
  return new Date(Date.UTC(2025, 0, 1) + day * 86_400_000).toISOString().slice(0, 10);
}

function lot(id: string, account: typeof TAXABLE, fields: Partial<CapitalLot>): CapitalLot {
  return {
    id,
    source: "1099-b",
    ...account,
    description: "ACME Corp",
    symbol: "ACME",
    term: "short",
    covered: true,
    quantity: 10,
    proceedsCents: 0,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    ...fields,
  };
}

function pair(rng: SeededRng, replacementAccount = OTHER): { loss: CapitalLot; replacement: CapitalLot; lossCents: number } {
  const sold = rng.int(40, 200);
  const lossCents = rng.int(1, 5_000_000);
  const proceedsCents = rng.int(0, 9_000_000);
  const loss = lot("loss", TAXABLE, {
    dateAcquired: iso(sold - rng.int(1, 30)),
    dateSold: iso(sold),
    proceedsCents,
    costBasisCents: proceedsCents + lossCents,
  });
  const replacementBasis = rng.int(1, 9_000_000);
  const replacement = lot("repl", replacementAccount, {
    dateAcquired: iso(sold + rng.int(-30, 30)),
    dateSold: iso(sold + rng.int(31, 120)),
    proceedsCents: rng.int(0, 9_000_000),
    costBasisCents: replacementBasis,
  });
  return { loss, replacement, lossCents };
}

function draft(lots: CapitalLot[], acquisitions: CapitalAcquisition[] = []): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    taxpayer: { firstName: "Pat", lastName: "Doe", age: 40 },
    w2s: [],
    capitalLots: lots,
    capitalAcquisitions: acquisitions,
    roundingMode: "cents",
  } as TaxReturnInputDraft;
}

describe("Broker-Zero wash-sale chain scope and reporting", () => {
  it("never chains crypto lots or lots identified only by description, but still chains the same pair with a symbol", () => {
    runProperty({
      name: "wash-chain-scope",
      runs: 200,
      baseSeed: 0x5c0_9e01,
      generate: (rng) => ({ ...pair(rng), mode: rng.pick(["crypto", "description", "symbol"] as const) }),
      check: ({ loss, replacement, lossCents, mode }) => {
        const strip = (l: CapitalLot): CapitalLot =>
          mode === "crypto" ? { ...l, source: "crypto" } : mode === "description" ? { ...l, symbol: undefined, cusip: undefined } : l;
        const chain = applyWashSaleChains([strip(loss), strip(replacement)]);
        if (mode === "symbol") {
          expect(chain.appliedDisallowedCents).toBe(lossCents);
          return;
        }
        expect(chain.links).toEqual([]);
        expect(chain.lots).toEqual([strip(loss), strip(replacement)]);
      },
    });
  });

  it("keeps the replacement's 1099-B basis in column (e) and moves the disallowed loss into a code B adjustment", () => {
    runProperty({
      name: "wash-chain-code-b",
      runs: 200,
      baseSeed: 0x5c0_9e02,
      generate: (rng) => pair(rng),
      check: ({ loss, replacement, lossCents }) => {
        const chain = applyWashSaleChains([loss, replacement]);
        const chained = chain.lots.find((l) => l.id === "repl")!;
        expect(chained.costBasisCents).toBe(replacement.costBasisCents);
        expect(chained.washBasisAdjustmentCents).toBe(lossCents);
        expect(form8949AdjustmentCode(chained)).toBe("B");
        expect(form8949AdjustmentCents(chained)).toBe(-lossCents);
        const gain = form8949GainLossCents(chained.proceedsCents, chained.costBasisCents, form8949AdjustmentCents(chained));
        expect(gain).toBe(replacement.proceedsCents - replacement.costBasisCents - lossCents);
        const result = calculateReturn(draft([loss, replacement]));
        expect(result.invariants).toEqual([]);
        const values = mapForm8949Sheets(draft([loss, replacement]), result).sheets.flatMap((sheet) =>
          [sheet.part1?.fields, sheet.part2?.fields].flatMap((fields) => Object.values(fields?.text ?? {})),
        );
        expect(values.filter((value) => value === "B")).toHaveLength(1);
        expect(values.filter((value) => value === "W")).toHaveLength(1);
        const usd = (cents: number) => (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        expect(values).toContain(usd(replacement.costBasisCents));
        expect(values).toContain(`(${usd(lossCents)})`);
      },
    });
  });

  it("keeps the advisory for losses the chain did not link and points the applied warning at the lot, not the wash field", () => {
    runProperty({
      name: "wash-chain-advisory",
      runs: 150,
      baseSeed: 0x5c0_9e03,
      generate: (rng) => ({ ...pair(rng), iraLoss: rng.bool() }),
      check: ({ loss, replacement, iraLoss }) => {
        const lossLot = iraLoss ? { ...loss, ...IRA } : loss;
        const codes = capitalWarnings([lossLot, replacement]);
        const applied = codes.filter((w) => w.code === "WASH_SALE_CHAIN_APPLIED");
        const advisory = codes.filter((w) => w.code === "CROSS_ACCOUNT_WASH_SALE_POSSIBLE");
        expect(applied).toHaveLength(iraLoss ? 0 : 1);
        expect(advisory).toHaveLength(iraLoss ? 1 : 0);
        for (const warning of applied) expect(warning.target).toEqual({ group: "capitalLots", index: 0 });
      },
    });
  });

  it("traces Form 1040 line 7 from the chained lots so each term's facts add up to Schedule D", () => {
    runProperty({
      name: "wash-chain-line7-trace",
      runs: 100,
      baseSeed: 0x5c0_9e04,
      generate: (rng) => ({ ...pair(rng), held: rng.pick([0, rng.int(301, 360), rng.int(370, 400)]) }),
      check: ({ loss, replacement, held }) => {
        const soldDay = (Date.parse(loss.dateSold!) - Date.UTC(2025, 0, 1)) / 86_400_000;
        const early: CapitalLot = { ...loss, dateAcquired: iso(soldDay - held), term: held > 366 ? "long" : "short" };
        if (held > 0) expect(early.dateAcquired! < loss.dateSold!).toBe(true);
        const input = TaxReturnInputSchema.parse(draft([held > 0 ? early : loss, replacement]));
        const result = calculateReturn(input);
        const line = buildReturnProvenance(input, result).federal.find((l) => l.form === "Form 1040" && l.line === "7a")!;
        const facts = new Map(line.given.map((f) => [f.id, f.amountCents ?? 0]));
        for (const step of line.steps.filter((s) => s.id.endsWith("short") || s.id.endsWith("long"))) {
          const sum = step.from.reduce((acc, id) => acc + (facts.get(id) ?? 0), 0);
          expect(sum).toBe(step.amountCents);
        }
      },
    });
  });
});

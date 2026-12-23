import { describe, expect, it } from "vitest";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import type { CapitalLot } from "../../src/tax/core/schemas.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const CODE = "CROSS_ACCOUNT_WASH_SALE_POSSIBLE";
const ACCOUNT_TYPES = ["IRA", "Roth IRA", "Taxable", "Brokerage", undefined] as const;
const SECURITIES = ["ACME", "GLOBX", "INITECH", "HOOLI"] as const;

interface Scenario {
  lots: CapitalLot[];
  economicCents: number;
  replacementAccountType: string | undefined;
}

function isoDay(offsetDays: number): string {
  return new Date(Date.UTC(2025, 5, 15 + offsetDays)).toISOString().slice(0, 10);
}

function scenario(rng: SeededRng, loss: boolean): Scenario {
  const proceedsCents = rng.int(1_000, 50_000_000);
  const adjustmentCents = loss ? -(proceedsCents + rng.int(1, 5_000_000)) : -rng.int(0, proceedsCents);
  const symbol = rng.pick(SECURITIES);
  const accountType = rng.pick(ACCOUNT_TYPES);
  const sale: CapitalLot = {
    id: "rsu-sale",
    source: "1099-b",
    broker: "Schwab",
    description: `${symbol} RSU`,
    symbol,
    accountId: "A-1",
    term: rng.pick(["short", "long"] as const),
    covered: true,
    dateAcquired: "2024-01-10",
    dateSold: isoDay(0),
    proceedsCents,
    costBasisCents: 0,
    washSaleDisallowedCents: 0,
    adjustmentCents,
    adjustmentCode: "B",
  };
  const replacement: CapitalLot = {
    id: "repl-buy",
    source: "1099-b",
    broker: "Fidelity",
    description: `${symbol} shares`,
    symbol,
    accountId: "B-2",
    ...(accountType ? { accountType } : {}),
    term: "short",
    covered: true,
    dateAcquired: isoDay(rng.int(-30, 30)),
    dateSold: isoDay(rng.int(60, 120)),
    proceedsCents: rng.int(1_000, 9_000_000),
    costBasisCents: rng.int(1_000, 9_000_000),
    washSaleDisallowedCents: 0,
  };
  return { lots: [sale, replacement], economicCents: proceedsCents + adjustmentCents, replacementAccountType: accountType };
}

const crossWarnings = (lots: CapitalLot[]) => capitalWarnings(lots).filter((warning) => warning.code === CODE);

describe("Code B adjustment cross-account wash-sale warning", () => {
  it("always warns when a Code B adjustment turns a $0-basis RSU sale into a real loss with a nearby replacement", () => {
    runProperty({
      name: "code-b-loss-warns",
      runs: 300,
      baseSeed: 0xb10551,
      generate: (rng) => scenario(rng, true),
      check: ({ lots, economicCents, replacementAccountType }) => {
        expect(economicCents).toBeLessThan(0);
        const warnings = crossWarnings(lots);
        expect(warnings.some((warning) => warning.message.includes("rsu-sale") && warning.message.includes("repl-buy"))).toBe(true);
        const ira = /\b(ira|roth)\b/i.test(replacementAccountType ?? "");
        for (const warning of warnings) expect(warning.message.includes("Rev. Rul. 2008-5")).toBe(ira);
      },
    });
  });

  it("never warns when the Code B adjustment still leaves a net economic gain or breakeven", () => {
    runProperty({
      name: "code-b-gain-silent",
      runs: 300,
      baseSeed: 0x6a1a5,
      generate: (rng) => scenario(rng, false),
      check: ({ lots, economicCents }) => {
        expect(economicCents).toBeGreaterThanOrEqual(0);
        expect(crossWarnings(lots)).toEqual([]);
      },
    });
  });

  it("stays silent for a loss when the replacement lot falls outside the 30-day window", () => {
    runProperty({
      name: "code-b-loss-outside-window",
      runs: 100,
      baseSeed: 0x30d4,
      generate: (rng) => {
        const base = scenario(rng, true);
        const offset = rng.bool() ? rng.int(31, 400) : -rng.int(31, 400);
        return { ...base, lots: [base.lots[0]!, { ...base.lots[1]!, dateAcquired: isoDay(offset) }] };
      },
      check: ({ lots }) => expect(crossWarnings(lots)).toEqual([]),
    });
  });
});

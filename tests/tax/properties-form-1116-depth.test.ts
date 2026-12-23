import { describe, expect, it } from "vitest";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { type FilingStatus, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const DIRECT_CAP_CENTS: Record<FilingStatus, number> = { single: 30_000, mfj: 60_000, mfs: 30_000, hoh: 30_000 };

function draft(
  status: FilingStatus,
  wagesCents: number,
  dividendCents: number,
  foreignTaxCents: number,
  foreignPassiveIncomeCents?: number,
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: status,
    roundingMode: "cents",
    w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
    form1099Divs: [
      {
        id: "d",
        payer: "P",
        box1aOrdinaryDividendsCents: dividendCents,
        box7ForeignTaxPaidCents: foreignTaxCents,
        ...(foreignPassiveIncomeCents !== undefined && { foreignPassiveIncomeCents }),
      },
    ],
  };
}

const codes = (result: ReturnType<typeof calculateReturn>) => result.warnings.map((w) => w.code);

describe("IRC 904(j) direct credit versus Form 1116", () => {
  it("keeps the direct credit at the smaller of tax paid and regular tax and flags the forfeited excess", () => {
    runProperty({
      name: "904(j) direct credit forfeiture",
      runs: 40,
      baseSeed: 0x904a,
      generate: (rng) => {
        const status = rng.pick(["single", "mfj", "mfs", "hoh"] as const);
        return { status, wages: rng.int(0, 60_000) * 100, dividends: rng.int(1, 4_000) * 100, paid: rng.int(1, DIRECT_CAP_CENTS[status]) };
      },
      check: ({ status, wages, dividends, paid }) => {
        const result = calculateReturn(draft(status, wages, dividends, paid));
        const regularTax = Math.max(0, result.federal.incomeTaxCents);
        const expectedCredit = Math.min(paid, regularTax);
        expect(result.federal.foreignTaxCreditCents).toBe(expectedCredit);
        expect(result.federal.foreignTaxCreditCarryforwardOutCents).toBe(0);
        expect(codes(result).includes("FTC_904J_CARRYOVER_FORFEITED")).toBe(paid > regularTax);
        expect(codes(result)).not.toContain("FTC_904J_ELECTION_AVAILABLE");
        expect(result.invariants).toEqual([]);
      },
    });
  });

  it("names the forfeited amount when foreign tax paid exceeds regular tax", () => {
    const result = calculateReturn(draft("single", 1_600_000, 100_000, 28_000));
    const regularTax = result.federal.incomeTaxCents;
    expect(regularTax).toBeGreaterThan(0);
    expect(regularTax).toBeLessThan(28_000);
    const warning = result.warnings.find((w) => w.code === "FTC_904J_CARRYOVER_FORFEITED");
    const dollars = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
    expect(warning?.message).toContain(dollars(28_000 - regularTax));
  });

  it("advises the election only when Form 1116 allows less than the capped direct credit and nothing carries in", () => {
    runProperty({
      name: "904(j) election advisory",
      runs: 40,
      baseSeed: 0x904b,
      generate: (rng) => {
        const status = rng.pick(["single", "mfj", "mfs", "hoh"] as const);
        const paid = rng.int(1, DIRECT_CAP_CENTS[status] * 2);
        const prior = rng.pick([0, 0, rng.int(1, 50_000)]);
        return { status, paid, prior, wages: rng.int(20_000, 120_000) * 100, foreignIncome: rng.int(1, 5_000) * 100 };
      },
      check: ({ status, paid, prior, wages, foreignIncome }) => {
        const result = calculateReturn({
          ...draft(status, wages, foreignIncome, paid, foreignIncome),
          priorForeignTaxCreditCarryforwardCents: prior,
        });
        const form1116 = result.federal.form1116;
        expect(form1116?.foreignTaxPaidCents).toBe(paid);
        const allowed = form1116?.allowedCreditCents ?? 0;
        expect(result.federal.foreignTaxCreditCents).toBe(allowed);
        const direct = Math.min(paid, Math.max(0, result.federal.incomeTaxCents));
        const advised = paid <= DIRECT_CAP_CENTS[status] && prior === 0 && direct > allowed;
        expect(codes(result).includes("FTC_904J_ELECTION_AVAILABLE")).toBe(advised);
        expect(codes(result)).not.toContain("FTC_904J_CARRYOVER_FORFEITED");
      },
    });
  });

  it("uses the $600 joint cap so $450 of tax is election-eligible for a joint return only", () => {
    const run = (status: FilingStatus) => calculateReturn(draft(status, 8_000_000, 20_000, 45_000, 20_000));
    expect(codes(run("mfj"))).toContain("FTC_904J_ELECTION_AVAILABLE");
    expect(codes(run("single"))).not.toContain("FTC_904J_ELECTION_AVAILABLE");
  });
});

describe("Form 1116 carryovers in the carryover ledger", () => {
  const branchInput = (vintageYear: number) =>
    TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: 9_000_000, box2FedWithheldCents: 0 }],
      foreignBranchIncomeCents: 0,
      foreignTaxCreditVintages: [{ basket: "foreign_branch", taxYear: vintageYear, amountCents: 7_777 }],
    });

  it("carries live foreign-branch vintages forward for ten years and drops older ones", () => {
    for (let vintageYear = 2013; vintageYear <= 2024; vintageYear++) {
      const input = branchInput(vintageYear);
      const next = rollForward(calculateReturn(input), input);
      const live = 2026 - vintageYear <= 10;
      const rows = next.carryoverLedger.entries.filter((r) => r.kind === "ftcForeignBranch");
      expect(rows.map((r) => [r.originYear, r.amountCents])).toEqual(live ? [[vintageYear, 7_777]] : []);
      expect(next.foreignTaxCreditVintages ?? []).toEqual(
        live ? [{ basket: "foreign_branch", taxYear: vintageYear, amountCents: 7_777 }] : [],
      );
    }
  });

  it("keeps the current-year excess forward in each basket and removes only the general-basket carryback", () => {
    runProperty({
      name: "Form 1116 ledger carryback",
      runs: 25,
      baseSeed: 0x1116,
      generate: (rng) => ({
        paid: rng.int(100_000, 900_000),
        priorExcess: rng.int(0, 600_000),
        branchPaid: rng.int(0, 300_000),
        income: rng.int(10_000, 200_000) * 100,
      }),
      check: ({ paid, priorExcess, branchPaid, income }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode: "cents",
          w2s: [{ id: "w", employer: "E", owner: "primary", box1WagesCents: income, box2FedWithheldCents: 0 }],
          foreignGeneralIncomeCents: 100_000,
          foreignGeneralTaxPaidCents: paid,
          foreignBranchIncomeCents: 100_000,
          foreignBranchTaxPaidCents: branchPaid,
          foreignGeneralCarryback: { priorTaxYear: 2024, eligible: true, priorExcessLimitationCents: priorExcess },
        });
        const result = calculateReturn(input);
        const next = rollForward(result, input);
        const general = result.federal.form1116General;
        const branch = result.federal.form1116ForeignBranch;
        const generalExcess = Math.max(0, paid - (general?.allowedCreditCents ?? 0));
        const carriedBack = Math.min(generalExcess, priorExcess);
        const regularTaxCapHit = (result.federal.form1116Baskets?.regularTaxCapAppliedCents ?? 0) > 0;
        const expectedGeneral = regularTaxCapHit ? generalExcess : generalExcess - carriedBack;
        const sumKind = (kind: string) =>
          next.carryoverLedger.entries.filter((r) => r.kind === kind && r.originYear === 2025).reduce((s, r) => s + r.amountCents, 0);
        expect(sumKind("ftcGeneral")).toBe(expectedGeneral);
        expect(sumKind("ftcForeignBranch")).toBe(Math.max(0, branchPaid - (branch?.allowedCreditCents ?? 0)));
        const noted = next.carryoverLedger.warnings.some((w) => w.includes("carried back to 2024"));
        expect(noted).toBe(!regularTaxCapHit && carriedBack > 0);
      },
    });
  });
});

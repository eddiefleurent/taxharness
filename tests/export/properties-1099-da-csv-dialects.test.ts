import { describe, expect, it } from "vitest";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import { assignWalletBasis, isMissingBasisDisposal } from "../../src/tax/crypto-1099da-lots.js";
import { reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { runProperty } from "../helpers/property-harness.js";

const ASSETS = ["BTC", "ETH", "SOL", "AVAX"] as const;

function centsToUsd(cents: number): string {
  const neg = cents < 0;
  const abs = Math.abs(cents);
  const whole = Math.floor(abs / 100);
  const frac = String(abs % 100).padStart(2, "0");
  return `${neg ? "-" : ""}${whole}.${frac}`;
}

function isoDate(dayOffset: number): string {
  return new Date(Date.UTC(2025, 0, 15 + dayOffset)).toISOString().slice(0, 10);
}

describe("Form 1099-DA boxless CSV dialect classification", () => {
  it("treats boxless Robinhood Crypto 1099-DA form CSV sales as reported H/K and wallet-basis eligible", () => {
    runProperty({
      name: "1099-da-robinhood-boxless-form",
      runs: 160,
      baseSeed: 0xda_7b0e,
      generate: (rng) => ({
        asset: rng.pick(ASSETS),
        longTerm: rng.bool(),
        dayOffset: rng.int(0, 60),
        proceedsCents: rng.int(10_000, 2_000_000),
        basisCents: rng.int(5_000, 1_500_000),
        blankBasis: rng.bool(),
        acquisitionCostCents: rng.int(5_000, 1_500_000),
      }),
      check: ({ asset, longTerm, dayOffset, proceedsCents, basisCents, blankBasis, acquisitionCostCents }) => {
        const dateAcquired = longTerm ? "2023-01-10" : "2025-01-10";
        const csv = [
          "1a Code for digital asset,1b Name of digital asset,1c Number of units,1d Date acquired,1e Date sold or disposed,1f Proceeds,1g Cost or other basis",
          [
            asset,
            `${asset} Token`,
            "2",
            dateAcquired,
            isoDate(dayOffset),
            centsToUsd(proceedsCents),
            blankBasis ? "" : centsToUsd(basisCents),
          ].join(","),
        ].join("\n");
        const parsed = parseCapitalCsv(csv, "Robinhood Crypto", "robinhood-crypto-1099-da.csv");
        expect(parsed.dialect).toBe("robinhood_crypto");
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        expect(lot.source).toBe("crypto");
        expect(lot.term).toBe(longTerm ? "long" : "short");
        expect(lot.quantity).toBe(2);
        expect(lot.covered).toBe(false);
        expect(lot.reportedOn1099B).toBeUndefined();
        expect(form8949Box(lot)).toBe(longTerm ? "K" : "H");
        expect(lot.costBasisCents).toBe(blankBasis ? 0 : basisCents);
        expect(isMissingBasisDisposal(lot)).toBe(blankBasis);

        const assigned = assignWalletBasis(
          [lot],
          [
            {
              id: "acq-robinhood",
              broker: "Robinhood Crypto",
              description: `${asset} purchase`,
              symbol: asset,
              quantity: 2,
              dateAcquired: longTerm ? "2022-06-01" : "2024-06-01",
              costBasisCents: acquisitionCostCents,
            },
          ],
        );
        expect(assigned.shortfalls).toEqual([]);
        if (blankBasis) {
          expect(assigned.assignments).toHaveLength(1);
          expect(assigned.assignments[0]).toMatchObject({ disposalId: lot.id, costBasisCents: acquisitionCostCents });
          const updated = assigned.lots[0]!;
          expect(updated.costBasisCents).toBe(acquisitionCostCents);
          expect(updated.basisAcquisitionId).toBe("acq-robinhood");
          expect(isMissingBasisDisposal(updated)).toBe(false);
          expect(reconcileForm1099DA(assigned.lots).missingBasisLots).toEqual([]);
        } else {
          expect(assigned.assignments).toEqual([]);
          expect(assigned.lots).toEqual([lot]);
        }
      },
    });
  });

  it("treats boxless Digital Asset Name wallet CSV sales as unreported I/L without broker missing-basis warnings", () => {
    runProperty({
      name: "1099-da-digital-asset-name-wallet",
      runs: 120,
      baseSeed: 0xda_11_7e,
      generate: (rng) => ({
        asset: rng.pick(ASSETS),
        longTerm: rng.bool(),
        dayOffset: rng.int(0, 60),
        proceedsCents: rng.int(10_000, 2_000_000),
      }),
      check: ({ asset, longTerm, dayOffset, proceedsCents }) => {
        const dateAcquired = longTerm ? "2023-01-10" : "2025-01-10";
        const csv = [
          "Symbol,Digital Asset Name,Quantity,Date Acquired,Date Sold,Proceeds,Cost Basis",
          [asset, `${asset} Token`, "1", dateAcquired, isoDate(dayOffset), centsToUsd(proceedsCents), "0.00"].join(","),
        ].join("\n");
        const parsed = parseCapitalCsv(csv, "Self-Custody", "crypto-wallet.csv");
        expect(parsed.capitalLots).toHaveLength(1);
        const lot = parsed.capitalLots[0]!;
        expect(lot.source).toBe("crypto");
        expect(lot.covered).toBe(false);
        expect(lot.reportedOn1099B).toBe(false);
        expect(form8949Box(lot)).toBe(longTerm ? "L" : "I");
        expect(isMissingBasisDisposal(lot)).toBe(false);
        expect(reconcileForm1099DA([lot]).missingBasisLots).toEqual([]);
        expect(capitalWarnings([lot]).filter((warning) => warning.code === "FORM_1099_DA_MISSING_BASIS")).toEqual([]);
      },
    });
  });
});

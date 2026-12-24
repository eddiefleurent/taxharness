import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents } from "../../src/ai/index.js";
import { reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile-txf.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { parseCapitalCsv } from "../../src/parsers/broker-csv.js";
import { reconcileNativeBrokerSales } from "../../src/pipeline/native-pdf/native-1099-b.js";
import { capitalWarnings } from "../../src/tax/capital-warnings.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type CapitalAcquisition, type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { assignWalletBasis, isMissingBasisDisposal } from "../../src/tax/crypto-1099da-lots.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { reconcileForm1099DA } from "../../src/tax/form-1099-da-reconcile.js";
import { form8949Box } from "../../src/tax/form-8949-boxes.js";
import { runProperty } from "../helpers/property-harness.js";

const ASSETS = ["BTC", "ETH", "SOL", "AVAX"] as const;
const REPORTED_BOXES = ["G", "H", "J", "K"] as const;
const UNREPORTED_BOXES = ["I", "L"] as const;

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

function build1099DaCsv(
  rows: readonly {
    asset: string;
    quantity: string;
    dateAcquired: string;
    dateSold: string;
    proceedsCents: number;
    basisCents: number | null;
    box: string;
  }[],
): string {
  const header = [
    "1a Code for digital asset",
    "1b Name of digital asset",
    "Quantity",
    "1d Date acquired",
    "1e Date sold or disposed",
    "1f Proceeds",
    "1g Cost or other basis",
    "Form 8949 Box",
  ];
  const body = rows.map((row) => [
    row.asset,
    `${row.asset} Token`,
    row.quantity,
    row.dateAcquired,
    row.dateSold,
    centsToUsd(row.proceedsCents),
    row.basisCents === null ? "" : centsToUsd(row.basisCents),
    `1099-DA Box ${row.box}`,
  ]);
  return [header.join(","), ...body.map((r) => r.join(","))].join("\n");
}

function nativePage(raw: Record<string, unknown>) {
  return normalizePageToCents(NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...raw })).page;
}

function independentBoxFor(term: "short" | "long", covered: boolean, reportedOn1099B?: boolean): string {
  if (reportedOn1099B === false) return term === "short" ? "I" : "L";
  if (covered) return term === "short" ? "G" : "J";
  return term === "short" ? "H" : "K";
}

function independentTxfCodeFor(term: "short" | "long", covered: boolean, reportedOn1099B?: boolean): string {
  if (reportedOn1099B === false) return term === "short" ? "N712" : "N714";
  if (covered) return term === "short" ? "N321" : "N323";
  return term === "short" ? "N711" : "N713";
}

describe("Form 1099-DA imported lot reconciliation and wallet basis alignment", () => {
  it("detects duplicates, proceeds mismatches, and missing basis on CSV-parsed 1099-DA and wallet lots", () => {
    runProperty({
      name: "1099-da-csv-parse-reconcile",
      runs: 250,
      baseSeed: 0xda_c571,
      generate: (rng) => ({
        asset: rng.pick(ASSETS),
        reportedBox: rng.pick(REPORTED_BOXES),
        walletBox: rng.pick(UNREPORTED_BOXES),
        dayOffset: rng.int(0, 180),
        proceedsCents: rng.int(5_000, 5_000_000),
        delta: rng.pick([-250, -101, -100, -1, 0, 1, 100, 101, 500, rng.int(-400, 400)]),
        missingBasis: rng.bool(0.5),
        basisCents: rng.int(1_000, 4_000_000),
      }),
      check: ({ asset, reportedBox, walletBox, dayOffset, proceedsCents, delta, missingBasis, basisCents }) => {
        const dateSold = isoDate(dayOffset);
        const walletProceedsCents = Math.max(100, sumSafeCents([proceedsCents, -delta]));
        const actualDiff = sumSafeCents([proceedsCents, -walletProceedsCents]);
        const isNoncoveredReported = reportedBox === "H" || reportedBox === "K";
        const brokerBasis = isNoncoveredReported && missingBasis ? null : basisCents;

        const brokerCsv = build1099DaCsv([
          { asset, quantity: "1.5", dateAcquired: "2024-01-10", dateSold, proceedsCents, basisCents: brokerBasis, box: reportedBox },
        ]);
        const walletCsv = build1099DaCsv([
          {
            asset,
            quantity: "1.5",
            dateAcquired: "2024-01-10",
            dateSold,
            proceedsCents: walletProceedsCents,
            basisCents: 0,
            box: walletBox,
          },
        ]);

        const brokerLots = parseCapitalCsv(brokerCsv, "Coinbase", "coinbase-1099-da.csv").capitalLots;
        const walletLots = parseCapitalCsv(walletCsv, "Self-Custody", "wallet.csv").capitalLots;
        expect(brokerLots).toHaveLength(1);
        expect(walletLots).toHaveLength(1);
        expect(brokerLots[0]!.reportedOn1099B).toBeUndefined();
        expect(walletLots[0]!.reportedOn1099B).toBe(false);

        const rec = reconcileForm1099DA([...brokerLots, ...walletLots]);
        if (Math.abs(actualDiff) <= 100) {
          expect(rec.duplicateDisposals).toHaveLength(1);
          expect(rec.proceedsMismatches).toHaveLength(0);
          expect(rec.duplicateDisposals[0]!.reportedLotId).toBe(brokerLots[0]!.id);
          expect(rec.duplicateDisposals[0]!.csvLotId).toBe(walletLots[0]!.id);
          expect(rec.duplicateDisposals[0]!.proceedsDiffCents).toBe(actualDiff);
          expect(rec.totalDuplicateProceedsCents).toBe(proceedsCents);
        } else {
          expect(rec.duplicateDisposals).toHaveLength(0);
          expect(rec.proceedsMismatches).toHaveLength(1);
          expect(rec.proceedsMismatches[0]!.reportedLotId).toBe(brokerLots[0]!.id);
          expect(rec.proceedsMismatches[0]!.csvLotId).toBe(walletLots[0]!.id);
          expect(rec.proceedsMismatches[0]!.proceedsDiffCents).toBe(actualDiff);
        }

        const expectMissingBasis = isNoncoveredReported && missingBasis;
        expect(isMissingBasisDisposal(brokerLots[0]!)).toBe(expectMissingBasis);
        expect(isMissingBasisDisposal(walletLots[0]!)).toBe(false);
        expect(rec.missingBasisLots).toHaveLength(expectMissingBasis ? 1 : 0);
        expect(rec.totalMissingBasisProceedsCents).toBe(expectMissingBasis ? proceedsCents : 0);
      },
    });
  });

  it("assigns wallet acquisition basis to CSV-parsed Box H and Box K zero-basis lots while leaving Box I and L untouched", () => {
    runProperty({
      name: "1099-da-csv-wallet-basis-assignment",
      runs: 200,
      baseSeed: 0xda_ba51,
      generate: (rng) => ({
        asset: rng.pick(ASSETS),
        reportedBox: rng.pick(["H", "K"] as const),
        unreportedBox: rng.pick(UNREPORTED_BOXES),
        dayOffset: rng.int(10, 200),
        proceedsCents: rng.int(10_000, 4_000_000),
        acqCostCents: rng.int(5_000, 3_000_000),
      }),
      check: ({ asset, reportedBox, unreportedBox, dayOffset, proceedsCents, acqCostCents }) => {
        const dateSold = isoDate(dayOffset);
        const csv = build1099DaCsv([
          { asset, quantity: "2", dateAcquired: "", dateSold, proceedsCents, basisCents: null, box: reportedBox },
          { asset, quantity: "1", dateAcquired: "", dateSold, proceedsCents: 50_000, basisCents: null, box: unreportedBox },
        ]);
        const parsedLots = parseCapitalCsv(csv, "Coinbase", "coinbase-1099-da.csv").capitalLots;
        expect(parsedLots).toHaveLength(2);
        const [reportedLot, unreportedLot] = parsedLots as [CapitalLot, CapitalLot];
        expect(reportedLot.reportedOn1099B).toBeUndefined();
        expect(unreportedLot.reportedOn1099B).toBe(false);
        expect(isMissingBasisDisposal(reportedLot)).toBe(true);
        expect(isMissingBasisDisposal(unreportedLot)).toBe(false);

        const acquisitions: CapitalAcquisition[] = [
          {
            id: "acq-wallet-1",
            broker: "Coinbase",
            description: `${asset} purchase`,
            symbol: asset,
            quantity: 3,
            dateAcquired: "2023-06-01",
            costBasisCents: sumSafeCents([acqCostCents, acqCostCents, acqCostCents]),
          },
        ];

        const assigned = assignWalletBasis(parsedLots, acquisitions);
        expect(assigned.assignments).toHaveLength(1);
        expect(assigned.assignments[0]!.disposalId).toBe(reportedLot.id);
        expect(assigned.assignments[0]!.costBasisCents).toBe(sumSafeCents([acqCostCents, acqCostCents]));
        expect(assigned.shortfalls).toHaveLength(0);

        const updatedReported = assigned.lots.find((l) => l.id === reportedLot.id)!;
        const updatedUnreported = assigned.lots.find((l) => l.id === unreportedLot.id)!;
        expect(updatedReported.costBasisCents).toBe(sumSafeCents([acqCostCents, acqCostCents]));
        expect(updatedReported.basisAcquisitionId).toBe("acq-wallet-1");
        expect(updatedUnreported.costBasisCents).toBe(0);
        expect(updatedUnreported.basisAcquisitionId).toBeUndefined();

        expect(reconcileForm1099DA(assigned.lots).missingBasisLots).toHaveLength(0);
      },
    });
  });

  it("reconciles and assigns wallet basis for native PDF 1099-DA lots produced by reconcileNativeBrokerSales", () => {
    runProperty({
      name: "1099-da-native-pdf-reconcile-and-basis",
      runs: 150,
      baseSeed: 0xda_9df1,
      generate: (rng) => ({
        asset: rng.pick(ASSETS),
        reportedBox: rng.pick(["H", "K"] as const),
        walletBox: rng.pick(UNREPORTED_BOXES),
        proceedsCents: rng.int(20_000, 3_000_000),
        delta: rng.pick([-200, -101, -50, 0, 50, 101, 300]),
        acqCostCents: rng.int(10_000, 2_000_000),
      }),
      check: ({ asset, reportedBox, walletBox, proceedsCents, delta, acqCostCents }) => {
        const walletProceedsCents = Math.max(100, sumSafeCents([proceedsCents, -delta]));
        const actualDiff = sumSafeCents([proceedsCents, -walletProceedsCents]);
        const term = reportedBox === "K" ? "long" : "short";
        const walletTerm = walletBox === "L" ? "long" : "short";
        const page = nativePage({
          capitalLots: [
            {
              source: "crypto",
              payerOrEmployerName: "Kraken",
              form8949Box: reportedBox,
              term,
              covered: false,
              reportedOn1099B: true,
              description: asset,
              quantity: "1",
              dateSold: "2025-07-15",
              proceeds: centsToUsd(proceedsCents),
              basis: "0.00",
            },
            {
              source: "crypto",
              payerOrEmployerName: "Kraken",
              form8949Box: walletBox,
              term: walletTerm,
              covered: false,
              reportedOn1099B: false,
              description: asset,
              quantity: "1",
              dateSold: "2025-07-15",
              proceeds: centsToUsd(walletProceedsCents),
              basis: "0.00",
            },
          ],
        });

        const lots = reconcileNativeBrokerSales([{ pageIndex: 0, page }], 0).kept.map((item) => item.lot);
        expect(lots).toHaveLength(2);
        const reportedLot = lots.find((l) => l.reportedOn1099B === undefined)!;
        const walletLot = lots.find((l) => l.reportedOn1099B === false)!;
        expect(reportedLot.reportedOn1099B).toBeUndefined();
        expect(walletLot.reportedOn1099B).toBe(false);

        const rec = reconcileForm1099DA(lots);
        if (Math.abs(actualDiff) <= 100) {
          expect(rec.duplicateDisposals).toHaveLength(1);
          expect(rec.proceedsMismatches).toHaveLength(0);
        } else {
          expect(rec.duplicateDisposals).toHaveLength(0);
          expect(rec.proceedsMismatches).toHaveLength(1);
        }
        expect(rec.missingBasisLots).toHaveLength(1);
        expect(rec.missingBasisLots[0]!.lotId).toBe(reportedLot.id);
        expect(isMissingBasisDisposal(reportedLot)).toBe(true);
        expect(isMissingBasisDisposal(walletLot)).toBe(false);

        const assigned = assignWalletBasis(lots, [
          {
            id: "pdf-acq-1",
            broker: "Kraken",
            description: asset,
            symbol: asset,
            quantity: 1,
            dateAcquired: "2023-05-01",
            costBasisCents: acqCostCents,
          },
        ]);
        expect(assigned.assignments).toHaveLength(1);
        expect(assigned.assignments[0]!.disposalId).toBe(reportedLot.id);
        expect(assigned.assignments[0]!.costBasisCents).toBe(acqCostCents);
        expect(reconcileForm1099DA(assigned.lots).missingBasisLots).toHaveLength(0);
      },
    });
  });

  it("agrees across form8949Box, reconcileForm1099DA, isMissingBasisDisposal, exportTxf, and reconcileTxfExport", () => {
    runProperty({
      name: "1099-da-cross-subsystem-classification-agreement",
      runs: 150,
      baseSeed: 0xda_a9ee,
      generate: (rng) => ({
        term: rng.pick(["short", "long"] as const),
        covered: rng.bool(0.5),
        reportedOn1099B: rng.pick([true, false, undefined] as const),
        proceedsCents: rng.int(1_000, 1_000_000),
      }),
      check: ({ term, covered, reportedOn1099B, proceedsCents }) => {
        const lot: CapitalLot = {
          id: "agree-lot-1",
          source: "crypto",
          broker: "Coinbase",
          description: "BTC",
          symbol: "BTC",
          term,
          covered,
          ...(reportedOn1099B !== undefined ? { reportedOn1099B } : {}),
          dateAcquired: term === "long" ? "2023-01-10" : "2025-01-10",
          dateSold: "2025-08-20",
          proceedsCents,
          costBasisCents: 0,
          washSaleDisallowedCents: 0,
        };
        const expectedReported = reportedOn1099B !== false;
        const expectedBox = independentBoxFor(term, covered, reportedOn1099B);
        const expectedMissingBasis = expectedReported && !covered;

        expect(form8949Box(lot)).toBe(expectedBox);
        expect(isMissingBasisDisposal(lot)).toBe(expectedMissingBasis);
        expect(reconcileForm1099DA([lot]).missingBasisLots).toHaveLength(expectedMissingBasis ? 1 : 0);

        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          capitalLots: [lot],
        };
        const result = calculateReturn(draft);
        const txf = exportTxf(TaxReturnInputSchema.parse(draft), result);
        expect(txf.split(/\r?\n/)).toContain(independentTxfCodeFor(term, covered, reportedOn1099B));
        expect(() => reconcileTxfExport(draft, result, txf)).not.toThrow();
      },
    });
  });

  it("reconciles boxless wallet history against a saved broker lot with explicit reportedOn1099B true", () => {
    runProperty({
      name: "1099-da-boxless-wallet-vs-saved-broker",
      runs: 200,
      baseSeed: 0xda_b0a1,
      generate: (rng) => ({
        asset: rng.pick(ASSETS),
        dayOffset: rng.int(0, 60),
        brokerProceedsCents: rng.int(10_000, 1_000_000),
        delta: rng.pick([-250, -101, -100, -50, 0, 50, 100, 101, 250, rng.int(-500, 500)]),
        reverse: rng.bool(),
      }),
      check: ({ asset, dayOffset, brokerProceedsCents, delta, reverse }) => {
        const walletProceedsCents = sumSafeCents([brokerProceedsCents, -delta]);
        const actualDiff = sumSafeCents([brokerProceedsCents, -walletProceedsCents]);
        const brokerLot: CapitalLot = {
          id: "broker-saved",
          source: "crypto",
          broker: "Coinbase",
          description: `${asset} Disposal`,
          symbol: asset,
          term: "short",
          covered: true,
          reportedOn1099B: true,
          dateAcquired: "2024-01-15",
          dateSold: isoDate(dayOffset),
          proceedsCents: brokerProceedsCents,
          costBasisCents: 1_000,
          washSaleDisallowedCents: 0,
        };
        const walletCsv = [
          "Description,Symbol,Date Acquired,Date Sold,Proceeds,Cost Basis",
          [`${asset} Disposal`, asset, "2024-01-15", isoDate(dayOffset), centsToUsd(walletProceedsCents), centsToUsd(1_000)].join(","),
        ].join("\n");
        const walletLot = parseCapitalCsv(walletCsv, "Self-Custody", "crypto-wallet.csv", { lotId: () => "wallet-csv" }).capitalLots[0]!;
        expect(walletLot.reportedOn1099B).toBe(false);
        const lots = reverse ? [walletLot, brokerLot] : [brokerLot, walletLot];
        const rec = reconcileForm1099DA(lots);
        const warnings = capitalWarnings(lots).filter(
          (warning) => warning.code === "FORM_1099_DA_DUPLICATE_DISPOSAL" || warning.code === "FORM_1099_DA_PROCEEDS_MISMATCH",
        );
        if (Math.abs(actualDiff) <= 100) {
          expect(rec.duplicateDisposals).toHaveLength(1);
          expect(rec.duplicateDisposals[0]).toMatchObject({
            reportedLotId: "broker-saved",
            csvLotId: "wallet-csv",
            proceedsDiffCents: actualDiff,
          });
          expect(rec.proceedsMismatches).toEqual([]);
          expect(warnings.map((warning) => warning.code)).toEqual(["FORM_1099_DA_DUPLICATE_DISPOSAL"]);
        } else {
          expect(rec.duplicateDisposals).toEqual([]);
          expect(rec.proceedsMismatches).toHaveLength(1);
          expect(rec.proceedsMismatches[0]).toMatchObject({
            reportedLotId: "broker-saved",
            csvLotId: "wallet-csv",
            proceedsDiffCents: actualDiff,
          });
          expect(warnings.map((warning) => warning.code)).toEqual(["FORM_1099_DA_PROCEEDS_MISMATCH"]);
        }
      },
    });
  });

  it("does not warn on a saved broker lot alongside a separate same-day broker-reported CSV sale", () => {
    runProperty({
      name: "1099-da-saved-broker-vs-broker-csv",
      runs: 240,
      baseSeed: 0xda_b0a2,
      generate: (rng) => ({
        asset: rng.pick(ASSETS),
        reportedBox: rng.pick(REPORTED_BOXES),
        dayOffset: rng.int(0, 60),
        brokerProceedsCents: rng.int(10_000, 1_000_000),
        delta: rng.pick([-250, -101, -100, -50, 0, 50, 100, 101, 250, rng.int(-500, 500)]),
        reverse: rng.bool(),
      }),
      check: ({ asset, reportedBox, dayOffset, brokerProceedsCents, delta, reverse }) => {
        const csvProceedsCents = Math.max(100, sumSafeCents([brokerProceedsCents, -delta]));
        const long = reportedBox === "J" || reportedBox === "K";
        const dateSold = isoDate(dayOffset);
        const csvLot = parseCapitalCsv(
          build1099DaCsv([
            {
              asset,
              quantity: "1",
              dateAcquired: long ? "2023-01-10" : "2025-01-10",
              dateSold,
              proceedsCents: csvProceedsCents,
              basisCents: 1_000,
              box: reportedBox,
            },
          ]),
          "Coinbase",
          "coinbase-1099-da.csv",
        ).capitalLots[0]!;
        expect(csvLot.reportedOn1099B).toBeUndefined();
        const savedLot: CapitalLot = {
          id: "broker-saved",
          source: "crypto",
          broker: "Coinbase",
          description: `${asset} Disposal`,
          symbol: asset,
          term: long ? "long" : "short",
          covered: reportedBox === "G" || reportedBox === "J",
          reportedOn1099B: true,
          dateAcquired: long ? "2023-01-10" : "2025-01-10",
          dateSold,
          proceedsCents: brokerProceedsCents,
          costBasisCents: 1_000,
          washSaleDisallowedCents: 0,
        };
        const lots = reverse ? [csvLot, savedLot] : [savedLot, csvLot];
        const rec = reconcileForm1099DA(lots);
        expect(rec.duplicateDisposals).toEqual([]);
        expect(rec.proceedsMismatches).toEqual([]);
        expect(rec.totalDuplicateProceedsCents).toBe(0);
        const warnings = capitalWarnings(lots).filter(
          (warning) => warning.code === "FORM_1099_DA_DUPLICATE_DISPOSAL" || warning.code === "FORM_1099_DA_PROCEEDS_MISMATCH",
        );
        expect(warnings).toEqual([]);
      },
    });
  });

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

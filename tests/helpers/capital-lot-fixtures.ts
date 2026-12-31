import type { CapitalLot } from "../../src/tax/core/schemas.js";

export function centsToUsd(cents: number): string {
  return `${Math.trunc(cents / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
}

export function sumCapitalLots(lots: readonly CapitalLot[]): [number, number, number] {
  return [lots.length, lots.reduce((sum, lot) => sum + lot.proceedsCents, 0), lots.reduce((sum, lot) => sum + lot.costBasisCents, 0)];
}

export function makeNativeLotRow(args: {
  source: "1099-b" | "crypto";
  payer: string;
  accountLast4: string;
  description: string;
  proceedsCents: number;
  basisCents: number;
  corrected?: boolean;
}) {
  return {
    source: args.source,
    payerOrEmployerName: args.payer,
    accountLast4: args.accountLast4,
    description: args.description,
    term: "long",
    covered: true,
    dateAcquired: "2022-01-10",
    dateSold: "2025-05-01",
    proceeds: centsToUsd(args.proceedsCents),
    basis: centsToUsd(args.basisCents),
    ...(args.corrected ? { corrected: true } : {}),
  };
}

export function makeSubmittedLotPage(
  sourcePath: string,
  pageNumber: number,
  pageKind: string,
  args: Parameters<typeof makeNativeLotRow>[0],
) {
  return { sourcePath, pageNumber, pageKind, capitalLots: [makeNativeLotRow(args)] };
}

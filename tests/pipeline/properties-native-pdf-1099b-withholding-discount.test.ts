import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { NativePageExtractionSchema, normalizePageToCents, verifyLotRowChecksums, verifyStatementTotals } from "../../src/ai/index.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { reconcileNativeBrokerSales } from "../../src/pipeline/native-pdf/native-1099-b.js";
import { collectNativePageWarnings } from "../../src/pipeline/native-pdf/native-page-warnings.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function usd(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

function normalizeNativePage(raw: Record<string, unknown>) {
  const parsed = NativePageExtractionSchema.parse({ pageKind: "tax_form", taxYear: 2025, legibility: "clear", ...raw });
  const normalized = normalizePageToCents(parsed);
  expect(normalized.issues).toEqual([]);
  return normalized.page;
}

function oracleForm1040Withholding(fedWithheldCents: number, stateWithheldCents: number) {
  return { federalWithheldCents: fedWithheldCents, stateWithheldCents };
}

function oracleForm8949CodeDGainLoss(
  proceedsCents: number,
  basisCents: number,
  washSaleCents: number,
  marketDiscountCents: number,
): number {
  return proceedsCents - basisCents + washSaleCents - marketDiscountCents;
}

async function submitNative(documents: Record<string, unknown>[]) {
  const result = await dispatchLocalSubmitExtraction({ taxYear: 2025, documents });
  expect(result.isError).toBeUndefined();
  return JSON.parse(result.content[0]?.text ?? "{}");
}

describe("property: native PDF Form 1099-B Box 4 withholding and Box 1f market discount", () => {
  it("preserves joint ownership even when the named recipient resolves to one spouse", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom("Ada Example", "Mina Example"),
        fc.integer({ min: 100, max: 120_000 }),
        (recipientName, proceedsCents) => {
          const page = normalizeNativePage({
            form1099BSummaries: [
              {
                payerOrEmployerName: "Synthetic Brokerage",
                recipientName,
                ownerHint: "joint",
                term: "long",
                covered: true,
                proceeds: usd(proceedsCents),
                basis: "0",
              },
            ],
          });
          const result = reconcileNativeBrokerSales([{ pageIndex: 0, page }], 0, false, {
            primaryNames: ["Ada Example"],
            spouseNames: ["Mina Example"],
          });
          expect(result.kept.map(({ lot }) => [lot.owner, lot.proceedsCents])).toEqual([["joint", proceedsCents]]);
        },
      ),
      { numRuns: 16 },
    );
  });

  it("preserves Box 4 federal and Box 16 state withholding on native PDF detail lots through calculateReturn", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 5_000_000 }),
        fc.integer({ min: 5_000, max: 5_000_000 }),
        fc.integer({ min: 1, max: 500_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.constantFrom("short" as const, "long" as const),
        (proceedsCents, basisCents, fedWithheldCents, stateWithheldCents, term) => {
          const box = term === "short" ? "A" : "D";
          const page = normalizeNativePage({
            capitalLots: [
              {
                payerOrEmployerName: "Synthetic Brokerage",
                accountLast4: "4321",
                form8949Box: box,
                description: "100 sh SYNTH",
                dateAcquired: term === "short" ? "2025-01-15" : "2023-01-15",
                dateSold: "2025-07-20",
                term,
                covered: true,
                source: "1099-b",
                proceeds: usd(proceedsCents),
                basis: usd(basisCents),
                fedWithheld: usd(fedWithheldCents),
                ...(stateWithheldCents > 0 ? { states: [{ state: "NC", stateTaxWithheld: usd(stateWithheldCents) }] } : {}),
              },
            ],
          });

          const reconciled = reconcileNativeBrokerSales([{ pageIndex: 0, page }], 0);
          expect(reconciled.mismatches.size).toBe(0);
          expect(reconciled.kept).toHaveLength(1);
          const lot = reconciled.kept[0]?.lot;
          expect(lot?.box4FedWithheldCents).toBe(fedWithheldCents);
          expect(lot?.box16StateWithholdingCents ?? 0).toBe(stateWithheldCents);

          const taxResult = calculateReturn(
            TaxReturnInputSchema.parse({
              taxYear: 2025,
              filingStatus: "single",
              state: "NC",
              roundingMode: "cents",
              capitalLots: reconciled.kept.map((entry) => entry.lot),
            }),
          );
          const expected = oracleForm1040Withholding(fedWithheldCents, stateWithheldCents);
          expect(taxResult.federal.totalWithheldCents).toBe(expected.federalWithheldCents);
          expect(taxResult.state.withholdingCents).toBe(expected.stateWithheldCents);
        },
      ),
      { numRuns: 50, seed: 0x1099b401 },
    );
  });

  it("preserves Box 4 federal withholding on summary-only native PDF 1099-B rows through calculateReturn and MCP submit", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 10_000, max: 2_000_000 }),
        fc.integer({ min: 5_000, max: 2_000_000 }),
        fc.integer({ min: 1, max: 250_000 }),
        fc.constantFrom("short" as const, "long" as const),
        async (proceedsCents, basisCents, fedWithheldCents, term) => {
          const box = term === "short" ? "A" : "D";
          const response = await submitNative([
            {
              documentId: "broker-summary-only",
              pageNumber: 1,
              form1099BSummaries: [
                {
                  payerOrEmployerName: "Synthetic Brokerage",
                  accountLast4: "9876",
                  form8949Box: box,
                  term,
                  covered: true,
                  proceeds: usd(proceedsCents),
                  basis: usd(basisCents),
                  fedWithheld: usd(fedWithheldCents),
                },
              ],
            },
          ]);

          expect(response.draft.capitalLots).toHaveLength(1);
          expect(response.draft.capitalLots[0]?.box4FedWithheldCents).toBe(fedWithheldCents);
          expect(response.warnings).toEqual([]);

          const taxResult = calculateReturn(
            TaxReturnInputSchema.parse({ ...response.draft, filingStatus: "single", state: "NC", roundingMode: "cents" }),
          );
          expect(taxResult.federal.totalWithheldCents).toBe(fedWithheldCents);
        },
      ),
      { numRuns: 20, seed: 0x1099b402 },
    );
  });

  it("reconciles Form 1099-B summary gain/loss with Box 1f accrued market discount without false mismatches and catches genuine errors", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 2_000_000 }),
        fc.integer({ min: 5_000, max: 2_000_000 }),
        fc.integer({ min: 0, max: 100_000 }),
        fc.integer({ min: 1, max: 100_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        (proceedsCents, basisCents, washSaleCents, marketDiscountCents, errorDeltaCents) => {
          const expectedGainCents = oracleForm8949CodeDGainLoss(proceedsCents, basisCents, washSaleCents, marketDiscountCents);
          const matchingPage = normalizeNativePage({
            form1099BSummaries: [
              {
                payerOrEmployerName: "Bond Broker",
                accountLast4: "5555",
                form8949Box: "D",
                term: "long",
                covered: true,
                proceeds: usd(proceedsCents),
                basis: usd(basisCents),
                washSale: usd(washSaleCents),
                marketDiscount: usd(marketDiscountCents),
                gainLoss: usd(expectedGainCents),
              },
            ],
          });
          const matchingCheck = verifyStatementTotals([{ pageIndex: 0, page: matchingPage }]);
          expect(matchingCheck.mismatches.has(0)).toBe(false);
          expect(matchingCheck.reasons.get(0)).toBeUndefined();

          const mismatchedPage = normalizeNativePage({
            form1099BSummaries: [
              {
                payerOrEmployerName: "Bond Broker",
                accountLast4: "5555",
                form8949Box: "D",
                term: "long",
                covered: true,
                proceeds: usd(proceedsCents),
                basis: usd(basisCents),
                washSale: usd(washSaleCents),
                marketDiscount: usd(marketDiscountCents),
                gainLoss: usd(expectedGainCents + errorDeltaCents),
              },
            ],
          });
          const mismatchedCheck = verifyStatementTotals([{ pageIndex: 0, page: mismatchedPage }]);
          expect(mismatchedCheck.mismatches.has(0)).toBe(true);
          expect([...(mismatchedCheck.reasons.get(0) ?? [])]).toContain("gain/loss");
        },
      ),
      { numRuns: 60, seed: 0x1099b1f1 },
    );
  });

  it("verifies Box 1f accrued market discount on native PDF detail lots and whole-dollar rounded statements", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 20_000 }),
        fc.integer({ min: 50, max: 20_000 }),
        fc.integer({ min: 0, max: 1_000 }),
        fc.integer({ min: 1, max: 1_000 }),
        fc.integer({ min: 1, max: 5_000 }),
        (proceedsDollars, basisDollars, washDollars, discountDollars, wrongDeltaCents) => {
          const proceedsCents = proceedsDollars * 100;
          const basisCents = basisDollars * 100;
          const washSaleCents = washDollars * 100;
          const marketDiscountCents = discountDollars * 100;
          const exactGainCents = oracleForm8949CodeDGainLoss(proceedsCents, basisCents, washSaleCents, marketDiscountCents);

          const detailPage = normalizeNativePage({
            capitalLots: [
              {
                payerOrEmployerName: "Bond Broker",
                accountLast4: "7777",
                form8949Box: "D",
                description: "US Corp Bond 2029",
                dateAcquired: "2022-03-10",
                dateSold: "2025-08-15",
                term: "long",
                covered: true,
                source: "1099-b",
                proceeds: usd(proceedsCents),
                basis: usd(basisCents),
                washSale: usd(washSaleCents),
                marketDiscount: usd(marketDiscountCents),
                gainLoss: usd(exactGainCents),
              },
            ],
          });
          const checksum = verifyLotRowChecksums(detailPage.capitalLots ?? []);
          expect(checksum.allRowsChecked).toBe(true);
          expect(checksum.failingIndices).toEqual([]);

          const badDetailPage = normalizeNativePage({
            capitalLots: [
              {
                payerOrEmployerName: "Bond Broker",
                accountLast4: "7777",
                form8949Box: "D",
                description: "US Corp Bond 2029",
                dateAcquired: "2022-03-10",
                dateSold: "2025-08-15",
                term: "long",
                covered: true,
                source: "1099-b",
                proceeds: usd(proceedsCents),
                basis: usd(basisCents),
                washSale: usd(washSaleCents),
                marketDiscount: usd(marketDiscountCents),
                gainLoss: usd(exactGainCents + wrongDeltaCents),
              },
            ],
          });
          expect(verifyLotRowChecksums(badDetailPage.capitalLots ?? []).failingIndices).toEqual([0]);

          const roundedSummaryPage = normalizeNativePage({
            form1099BSummaries: [
              {
                payerOrEmployerName: "Bond Broker",
                accountLast4: "7777",
                form8949Box: "D",
                term: "long",
                covered: true,
                wholeDollar: true,
                proceeds: usd(proceedsCents),
                basis: usd(basisCents),
                washSale: usd(washSaleCents),
                marketDiscount: usd(marketDiscountCents),
                gainLoss: usd(exactGainCents + 100),
              },
            ],
          });
          const roundedCheck = verifyStatementTotals([{ pageIndex: 0, page: roundedSummaryPage }]);
          expect(roundedCheck.mismatches.has(0)).toBe(false);
          expect(roundedCheck.rounded.has(0)).toBe(true);
        },
      ),
      { numRuns: 50, seed: 0x1099b1f2 },
    );
  });

  it("flags manual review when a detail 1099-B lot reports Box 1f market discount so overstated capital gain is never silently imported", async () => {
    const lotRow = {
      payerOrEmployerName: "Bond Broker",
      accountLast4: "8888",
      form8949Box: "D",
      description: "Bond with accrued market discount",
      dateAcquired: "2022-01-10",
      dateSold: "2025-06-15",
      term: "long",
      covered: true,
      source: "1099-b",
      proceeds: "100.00",
      basis: "80.00",
      marketDiscount: "5.00",
      gainLoss: "15.00",
    };

    const page = normalizeNativePage({ capitalLots: [lotRow] });
    expect(verifyLotRowChecksums(page.capitalLots ?? []).failingIndices).toEqual([]);
    const warnings = collectNativePageWarnings(page, 2025);
    expect(warnings.map((warning) => warning.code)).toEqual(["broker_summary_unapplied"]);

    const response = await submitNative([{ documentId: "bond-detail-discount", pageNumber: 1, capitalLots: [lotRow] }]);
    expect(response.draft.capitalLots).toHaveLength(1);
    expect(response.warnings).toEqual([expect.objectContaining({ pageNumber: 1, code: "broker_summary_unapplied" })]);

    const voidedPage = normalizeNativePage({ capitalLots: [{ ...lotRow, voided: true }] });
    expect(collectNativePageWarnings(voidedPage, 2025)).toEqual([]);
  });
});

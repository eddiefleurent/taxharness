import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import type { IngestWarning } from "../../src/mcp/ingest/fs.js";
import { mergeStructuredIngest } from "../../src/mcp/ingest/merge.js";
import { previewBrokerImport } from "../../src/pipeline/broker-import-preview.js";
import type { StructuredImportSink } from "../../src/pipeline/structured-import.js";
import { type CapitalLot, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function makeLot(accountId: string, overrides: Partial<CapitalLot> = {}): CapitalLot {
  return {
    id: overrides.id ?? "lot-1",
    source: "1099-b",
    broker: "Fidelity",
    description: "Fund Alpha",
    symbol: "FAAA",
    cusip: "000001000",
    accountId,
    dateAcquired: "2024-01-10",
    dateSold: "2025-02-01",
    proceedsCents: 100_000,
    costBasisCents: 40_000,
    washSaleDisallowedCents: 0,
    term: "long",
    covered: true,
    owner: "primary",
    ...overrides,
  };
}

function runMergeLots(existing: readonly CapitalLot[], incoming: readonly CapitalLot[]) {
  const warnings: IngestWarning[] = [];
  const sink: StructuredImportSink = {
    capitalLots: [...incoming],
    structured1099Ints: [],
    structured1099Divs: [],
    txfRecordCounts: new Map(),
    duplicatesDropped: 0,
    importWarnings: [],
  };
  const result = mergeStructuredIngest({ taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: [...existing] }, sink, warnings, {
    taxYear: 2025,
    filingStatus: "single",
    state: "NC",
  });
  const lots = Array.isArray(result.merged.capitalLots) ? (result.merged.capitalLots as CapitalLot[]) : [];
  return { lots, duplicatesDropped: result.duplicatesDropped, warnings };
}

const digitChar = fc.constantFrom(..."0123456789");
const fourDigits = fc.array(digitChar, { minLength: 4, maxLength: 4 }).map((chars) => chars.join(""));
const unmaskedPrefix = fc.array(digitChar, { minLength: 4, maxLength: 8 }).map((chars) => chars.join(""));
const maskFormat = fc.constantFrom<(last4: string) => string>(
  (last4) => `****${last4}`,
  (last4) => `XXXX-${last4}`,
  (last4) => `...${last4}`,
  (last4) => `…${last4}`,
  (last4) => `•••• ${last4}`,
  (last4) => `####-${last4}`,
  (last4) => `Account ending in ${last4}`,
);

describe("masked lot matching edge cases", () => {
  it("keeps both sales when an account id has embedded XX with more than four visible digits", () => {
    const digits = fc.array(digitChar, { minLength: 1, maxLength: 3 }).map((chars) => chars.join(""));
    fc.assert(
      fc.property(digits, fourDigits, fc.constantFrom("XX", "**", "..."), (leading, last4, marker) => {
        const left = makeLot(`${leading}${marker}34${last4}`, { id: "left" });
        const right = makeLot(`YY34${last4}`, { id: "right" });
        for (const merged of [runMergeLots([left], [right]), runMergeLots([], [left, right])]) {
          expect(merged.lots).toHaveLength(2);
          expect(merged.duplicatesDropped).toBe(0);
        }
      }),
      { numRuns: 30 },
    );
    const exact = runMergeLots([makeLot("12XX345678", { id: "a" })], [makeLot("YY345678", { id: "b" })]);
    expect(exact.lots).toHaveLength(2);
    expect(exact.duplicatesDropped).toBe(0);
  });

  it("recognizes wallet-filled crypto disposals in preview when account ids differ only by masking", async () => {
    const csv = [
      "1a Code for digital asset,1b Name of digital asset,1c Number of units,Date Sold,Proceeds,Cost Basis,Box",
      "BTC,BTC,2,2025-06-16,2000.00,,H",
    ].join("\n");
    const file = { name: "exchange-1099da.csv", bytes: new TextEncoder().encode(csv) };
    const calc = async (draft: TaxReturnInputDraft) => calculateReturn(TaxReturnInputSchema.parse(draft));
    const initial = await previewBrokerImport([file], { taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: [] }, calc);
    expect(initial.lots).toHaveLength(1);
    const baseLot = initial.lots[0];
    if (!baseLot) throw new Error("expected initial preview lot");

    await fc.assert(
      fc.asyncProperty(unmaskedPrefix, fourDigits, maskFormat, fc.boolean(), async (prefix, last4, formatMask, maskedOnReturn) => {
        const unmasked = `${prefix}${last4}`;
        const masked = formatMask(last4);
        const existingAccount = maskedOnReturn ? masked : unmasked;
        const incomingAccount = maskedOnReturn ? unmasked : masked;
        const splitLots: CapitalLot[] = [
          {
            ...baseLot,
            id: `${baseLot.id}#lot-1`,
            accountId: existingAccount,
            quantity: 1,
            dateAcquired: "2025-01-10",
            proceedsCents: 100_000,
            costBasisCents: 40_000,
            basisAcquisitionId: "acq-1",
          },
          {
            ...baseLot,
            id: `${baseLot.id}#lot-2`,
            accountId: existingAccount,
            quantity: 1,
            dateAcquired: "2025-01-20",
            proceedsCents: 100_000,
            costBasisCents: 50_000,
            basisAcquisitionId: "acq-2",
          },
        ];
        const preview = await previewBrokerImport(
          [
            {
              name: "exchange-1099da.csv",
              bytes: new TextEncoder().encode(
                [
                  "1a Code for digital asset,1b Name of digital asset,1c Number of units,Date Sold,Proceeds,Cost Basis,Box,Account",
                  `BTC,BTC,2,2025-06-16,2000.00,,H,${incomingAccount}`,
                ].join("\n"),
              ),
            },
          ],
          { taxYear: 2025, filingStatus: "single", state: "NC", capitalLots: splitLots },
          calc,
        );
        expect(preview.rows).toHaveLength(1);
        expect(preview.rows[0]?.status).toBe("on_return");
        expect(preview.newCount).toBe(0);
        expect(preview.onReturnCount).toBe(1);
      }),
      { numRuns: 12 },
    );
  });
});

import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { parseCapitalCsv } from "../../src/parsers/index.js";
import { AuditInputSchema, assignWalletBasis, form8949Box } from "../../src/tax/index.js";

const BOX_EXPECTATIONS = {
  G: { term: "short", covered: true, reportedOn1099B: true },
  H: { term: "short", covered: false, reportedOn1099B: true },
  I: { term: "short", covered: false, reportedOn1099B: false },
  J: { term: "long", covered: true, reportedOn1099B: true },
  K: { term: "long", covered: false, reportedOn1099B: true },
  L: { term: "long", covered: false, reportedOn1099B: false },
} as const;

type DigitalAssetBox = keyof typeof BOX_EXPECTATIONS;
const BOXES = Object.keys(BOX_EXPECTATIONS) as DigitalAssetBox[];
const PAYER_PREFIXES = ["Coinbase", "Kraken", "Acme Digital Assets", "Northwind Exchange"] as const;
const PAYER_ARB = fc
  .tuple(fc.constantFrom(...PAYER_PREFIXES), fc.integer({ min: 1, max: 99_999 }))
  .map(([prefix, suffix]) => `${prefix} ${suffix}`);

describe("1099-DA CSV payer and box parsing", () => {
  it("maps PAYER NAME 1 to broker and 1099-DA boxes to exact Form 8949 reporting status", () => {
    fc.assert(
      fc.property(
        PAYER_ARB,
        fc.array(fc.constantFrom(...BOXES), { minLength: 1, maxLength: 6 }),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 0, max: 99 }),
        (payerName, boxes, proceedsCents, dateDay) => {
          const acquired = (box: DigitalAssetBox) => (box === "J" || box === "K" || box === "L" ? "2023-02-15" : "2025-01-15");
          const rows = boxes.map((box, index) => [
            payerName,
            box,
            "Bitcoin",
            "0.25",
            acquired(box),
            "2025-11-20",
            ((proceedsCents + index * 100 + dateDay) / 100).toFixed(2),
            ((proceedsCents + index * 37) / 100).toFixed(2),
          ]);
          const csv = [
            [
              "PAYER NAME 1",
              "1099-DA BOX",
              "1b NAME OF DIGITAL ASSET",
              "1c NUMBER OF UNITS",
              "1d DATE ACQUIRED",
              "1e DATE SOLD OR DISPOSED OF",
              "1f PROCEEDS",
              "1g COST OR OTHER BASIS",
            ].join(","),
            ...rows.map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(",")),
          ].join("\n");
          const result = parseCapitalCsv(csv, "crypto-1099da-2025", "crypto-1099da-2025.csv");
          expect(result.capitalLots).toHaveLength(boxes.length);
          for (const [index, box] of boxes.entries()) {
            const lot = result.capitalLots[index]!;
            const expected = BOX_EXPECTATIONS[box];
            expect(lot.broker).toBe(payerName);
            expect(lot.broker).not.toBe("crypto-1099da-2025");
            expect(lot.source).toBe("crypto");
            expect(lot.term).toBe(expected.term);
            expect(lot.covered).toBe(expected.covered);
            expect(lot.reportedOn1099B).toBe(expected.reportedOn1099B);
            expect(form8949Box(lot)).toBe(box);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it("accepts standard payer-name aliases and ignores a trading venue Exchange column", () => {
    for (const alias of ["PAYER NAME", "BROKER"]) {
      const csv = [
        `${alias},1099-DA BOX,Description,Date Acquired,Date Sold,Proceeds,Cost Basis`,
        `Alias Payer,${alias === "BROKER" ? "H" : "G"},Bitcoin,2025-01-02,2025-06-01,100.00,60.00`,
      ].join("\n");
      const lot = parseCapitalCsv(csv, "crypto-1099da-2025", "crypto-1099da-2025.csv").capitalLots[0]!;
      expect(lot.broker).toBe("Alias Payer");
      expect(form8949Box(lot)).toBe(alias === "BROKER" ? "H" : "G");
    }
    const csv = [
      "Exchange,1099-DA BOX,Description,Date Acquired,Date Sold,Proceeds,Cost Basis",
      "NASDAQ,K,Bitcoin,2023-01-02,2025-06-01,100.00,60.00",
    ].join("\n");
    const lot = parseCapitalCsv(csv, "Coinbase", "coinbase-1099-da.csv").capitalLots[0]!;
    expect(lot.broker).toBe("Coinbase");
    expect(form8949Box(lot)).toBe("K");
  });

  it("keeps an explicit Coinbase broker hint over PAYER NAME 1 so wallet basis still matches", () => {
    const csv = [
      "PAYER NAME 1,1a Code for digital asset,1b Name of digital asset,Quantity,1d Date acquired,1e Date sold or disposed,1f Proceeds,1g Cost or other basis,1099-DA BOX",
      '"COINBASE, INC.",BTC,Bitcoin,1,2024-01-10,2025-07-15,1000.00,0.00,H',
    ].join("\n");
    const disposal = parseCapitalCsv(csv, "Coinbase", "coinbase-1099-da.csv").capitalLots[0]!;
    expect(disposal.broker).toBe("Coinbase");
    const result = assignWalletBasis(
      [disposal],
      [
        {
          id: "acq-1",
          broker: "Coinbase",
          description: "BTC",
          symbol: "BTC",
          quantity: 1,
          dateAcquired: "2024-01-10",
          costBasisCents: 60_000,
        },
      ],
    );
    expect(result.assignments).toHaveLength(1);
    expect(result.assignments[0]!.costBasisCents).toBe(60_000);
    expect(result.shortfalls).toEqual([]);
  });

  it("maps Form 1099-DA Box 2 header aliases to covered status and Form 8949 boxes G/H/J/K", () => {
    const box2Headers = [
      "2 Basis reported to IRS",
      "Basis reported to IRS (2)",
      "Box 2 Basis reported to IRS",
      "2 Check if basis reported to IRS",
    ] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...box2Headers),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        (header, isLongTerm, isCovered, proceedsCents, costBasisCents) => {
          const dateAcquired = isLongTerm ? "2023-03-10" : "2025-02-10";
          const csv = [
            `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,${header}`,
            `Bitcoin,${dateAcquired},2025-11-20,${(proceedsCents / 100).toFixed(2)},${(costBasisCents / 100).toFixed(2)},${isCovered ? "Yes" : "No"}`,
          ].join("\n");
          const result = parseCapitalCsv(csv, "Brokerage", "lots.csv");
          expect(result.capitalLots).toHaveLength(1);
          const lot = result.capitalLots[0]!;
          const expectedBox = isLongTerm ? (isCovered ? "J" : "K") : isCovered ? "G" : "H";
          expect(lot.source).toBe("crypto");
          expect(lot.term).toBe(isLongTerm ? "long" : "short");
          expect(lot.covered).toBe(isCovered);
          expect(lot.proceedsCents).toBe(proceedsCents);
          expect(lot.costBasisCents).toBe(costBasisCents);
          expect(form8949Box(lot)).toBe(expectedBox);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("maps Form 1099-DA Box 9 header aliases to inverted covered status and Form 8949 boxes G/H/J/K", () => {
    const box9Headers = [
      "9 Noncovered security",
      "9 Noncovered",
      "Box 9 Noncovered security",
      "9 Check if digital asset is a noncovered security",
    ] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...box9Headers),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        (header, isLongTerm, isNoncovered, proceedsCents, costBasisCents) => {
          const dateAcquired = isLongTerm ? "2023-04-12" : "2025-03-12";
          const csv = [
            `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,${header}`,
            `Ethereum,${dateAcquired},2025-10-15,${(proceedsCents / 100).toFixed(2)},${(costBasisCents / 100).toFixed(2)},${isNoncovered ? "Yes" : "No"}`,
          ].join("\n");
          const result = parseCapitalCsv(csv, "Brokerage", "lots.csv");
          expect(result.capitalLots).toHaveLength(1);
          const lot = result.capitalLots[0]!;
          const expectedCovered = !isNoncovered;
          const expectedBox = isLongTerm ? (expectedCovered ? "J" : "K") : expectedCovered ? "G" : "H";
          expect(lot.source).toBe("crypto");
          expect(lot.term).toBe(isLongTerm ? "long" : "short");
          expect(lot.covered).toBe(expectedCovered);
          expect(lot.proceedsCents).toBe(proceedsCents);
          expect(lot.costBasisCents).toBe(costBasisCents);
          expect(form8949Box(lot)).toBe(expectedBox);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("maps Form 1099-DA Box 6 Gain or loss headers to holding-period term and Form 8949 boxes G/H/J/K", () => {
    const box6Headers = ["6 Gain or loss", "Box 6 Gain or loss"] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...box6Headers),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        (header, isLongTerm, isCovered, proceedsCents, costBasisCents) => {
          const termLabel = isLongTerm ? "Long-term" : "Short-term";
          const csv = [
            `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,${header},2 Basis reported to IRS`,
            `Bitcoin,,2025-11-20,${(proceedsCents / 100).toFixed(2)},${(costBasisCents / 100).toFixed(2)},${termLabel},${isCovered ? "Yes" : "No"}`,
          ].join("\n");
          const result = parseCapitalCsv(csv, "Brokerage", "lots.csv");
          expect(result.capitalLots).toHaveLength(1);
          const lot = result.capitalLots[0]!;
          const expectedBox = isLongTerm ? (isCovered ? "J" : "K") : isCovered ? "G" : "H";
          expect(lot.source).toBe("crypto");
          expect(lot.term).toBe(isLongTerm ? "long" : "short");
          expect(lot.covered).toBe(isCovered);
          expect(lot.proceedsCents).toBe(proceedsCents);
          expect(lot.costBasisCents).toBe(costBasisCents);
          expect(form8949Box(lot)).toBe(expectedBox);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("forces missing basis to noncovered and applies Box 2 precedence with Box 9 fallback", () => {
    fc.assert(
      fc.property(
        fc.boolean(),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        fc.constantFrom("Yes", "No", ""),
        fc.constantFrom("Yes", "No"),
        (isLongTerm, proceedsCents, costBasisCents, box2Cell, box9Cell) => {
          const dateAcquired = isLongTerm ? "2023-01-15" : "2025-01-15";
          const proceedsStr = (proceedsCents / 100).toFixed(2);
          const basisStr = (costBasisCents / 100).toFixed(2);
          const csv = [
            "Description,Date Acquired,Date Sold,Proceeds,Cost Basis,2 Basis reported to IRS,9 Noncovered security",
            `Solana,${dateAcquired},2025-09-20,${proceedsStr},,${box2Cell},${box9Cell}`,
            `Solana,${dateAcquired},2025-09-20,${proceedsStr},${basisStr},${box2Cell},${box9Cell}`,
          ].join("\n");
          const result = parseCapitalCsv(csv, "Brokerage", "lots.csv");
          expect(result.capitalLots).toHaveLength(2);
          const missingBasisLot = result.capitalLots[0]!;
          expect(missingBasisLot.source).toBe("crypto");
          expect(missingBasisLot.covered).toBe(false);
          expect(missingBasisLot.proceedsCents).toBe(proceedsCents);
          expect(missingBasisLot.costBasisCents).toBe(0);
          expect(form8949Box(missingBasisLot)).toBe(isLongTerm ? "K" : "H");

          const pricedLot = result.capitalLots[1]!;
          const expectedCovered = box2Cell !== "" ? box2Cell === "Yes" : box9Cell === "No";
          const expectedBox = isLongTerm ? (expectedCovered ? "J" : "K") : expectedCovered ? "G" : "H";
          expect(pricedLot.source).toBe("crypto");
          expect(pricedLot.covered).toBe(expectedCovered);
          expect(pricedLot.proceedsCents).toBe(proceedsCents);
          expect(pricedLot.costBasisCents).toBe(costBasisCents);
          expect(form8949Box(pricedLot)).toBe(expectedBox);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("maps Form 1099-B Box 12 header aliases to 1099-b covered status and Form 8949 boxes A/B/D/E", () => {
    const box12Headers = ["12 Basis reported to IRS", "Box 12 Basis reported to IRS"] as const;
    fc.assert(
      fc.property(
        fc.constantFrom(...box12Headers),
        fc.boolean(),
        fc.boolean(),
        fc.integer({ min: 100, max: 500_000 }),
        fc.integer({ min: 100, max: 500_000 }),
        (header, isLongTerm, isCovered, proceedsCents, costBasisCents) => {
          const dateAcquired = isLongTerm ? "2023-03-10" : "2025-02-10";
          const csv = [
            `Description,Date Acquired,Date Sold,Proceeds,Cost Basis,${header}`,
            `AAPL,${dateAcquired},2025-11-20,${(proceedsCents / 100).toFixed(2)},${(costBasisCents / 100).toFixed(2)},${isCovered ? "Yes" : "No"}`,
          ].join("\n");
          const result = parseCapitalCsv(csv, "Brokerage", "lots.csv");
          expect(result.capitalLots).toHaveLength(1);
          const lot = result.capitalLots[0]!;
          const expectedBox = isLongTerm ? (isCovered ? "D" : "E") : isCovered ? "A" : "B";
          expect(lot.source).toBe("1099-b");
          expect(lot.term).toBe(isLongTerm ? "long" : "short");
          expect(lot.covered).toBe(isCovered);
          expect(lot.proceedsCents).toBe(proceedsCents);
          expect(lot.costBasisCents).toBe(costBasisCents);
          expect(form8949Box(lot)).toBe(expectedBox);
        },
      ),
      { numRuns: 40 },
    );
  });
});

const mdTemplates = ["f1040x", "states/md_502x"].every((key) => existsSync(`assets/forms/2025/${key}.pdf`));

function mdInput(interestDollars: number) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state: "MD",
    mdCounty: "Montgomery",
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Example Payroll LLC",
        box1WagesCents: 7_500_000,
        box2FedWithheldCents: 1_300_000,
        state: "MD",
        box16StateWagesCents: 7_500_000,
        box17StateWithheldCents: 420_000,
      },
    ],
    form1099Ints: interestDollars > 0 ? [{ id: "i1", payer: "Example Bank", box1InterestCents: interestDollars * 100 }] : [],
  });
}

describe("MD Form 502X amendment warnings", () => {
  it.skipIf(!mdTemplates && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
    "taxharness_amend_return emits each MD_502X warning at most once",
    async () => {
      await fc.assert(
        fc.asyncProperty(
          fc.integer({ min: 0, max: 8_000 }),
          fc.integer({ min: 200, max: 8_000 }),
          fc.integer({ min: 0, max: 2_000 }),
          async (originalInterestDollars, deltaDollars, priorPaidDollars) => {
            const root = realpathSync(mkdtempSync(join(tmpdir(), "md-502x-warnings-")));
            try {
              const original = mdInput(originalInterestDollars);
              const corrected = mdInput(originalInterestDollars + deltaDollars);
              const result = await amendReturn({
                input: corrected,
                amendment: {
                  original,
                  previouslyAdjusted: false,
                  paidCents: 0,
                  overpaymentCents: 0,
                  statePayments: { MD: { paidCents: priorPaidDollars * 100, overpaymentCents: 0 } },
                  reason: "income",
                  confirmed: true,
                },
                packet: true,
                outputDir: root,
              });
              expect(result.isError).toBeUndefined();
              const statePackets = (result.structuredContent?.statePackets ?? []) as Array<{ code: string; warnings: string[] }>;
              const mdPacket = statePackets.find((item) => item.code === "MD");
              expect(mdPacket?.code).toBe("MD");
              const warnings = mdPacket?.warnings ?? [];
              expect(new Set(warnings).size).toBe(warnings.length);
              const mdWarnings = warnings.filter((warning) => warning.startsWith("MD_502X_"));
              expect(mdWarnings.length).toBeGreaterThan(0);
              const codes = mdWarnings.map((warning) => warning.split(":")[0]);
              expect(new Set(codes).size).toBe(codes.length);
              expect(codes).toContain("MD_502X_LINE10_CORRECTED_MANUAL");
              expect(codes).toContain("MD_502X_ORIGINAL_FILING_STATUS");
            } finally {
              rmSync(root, { recursive: true, force: true });
            }
          },
        ),
        { numRuns: 3 },
      );
    },
    120_000,
  );
});

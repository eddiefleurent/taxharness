import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { parseCapitalCsv } from "../../src/parsers/index.js";
import { AuditInputSchema, form8949Box } from "../../src/tax/index.js";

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

  it("accepts standard payer-name aliases", () => {
    for (const alias of ["PAYER NAME", "BROKER", "EXCHANGE"]) {
      const csv = [
        `${alias},1099-DA BOX,Description,Date Acquired,Date Sold,Proceeds,Cost Basis`,
        `Alias Payer,${alias === "BROKER" ? "H" : alias === "EXCHANGE" ? "K" : "G"},Bitcoin,2025-01-02,2025-06-01,100.00,60.00`,
      ].join("\n");
      const lot = parseCapitalCsv(csv, "crypto-1099da-2025", "crypto-1099da-2025.csv").capitalLots[0]!;
      expect(lot.broker).toBe("Alias Payer");
      expect(form8949Box(lot)).toBe(alias === "BROKER" ? "H" : alias === "EXCHANGE" ? "K" : "G");
    }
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

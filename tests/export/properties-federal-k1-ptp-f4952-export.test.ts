import { describe, expect, it } from "vitest";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { mapScheduleEFields } from "../../src/export/federal/f1040se-fields.js";
import { mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { FORM_8995_FIELDS, mapForm8995Fields } from "../../src/export/federal/f8995-fields.js";
import { FORM_8995A_FIELDS, mapForm8995AFields } from "../../src/export/federal/f8995a-fields.js";
import { parseExportInput } from "../../src/export/parse-export-input.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import { parseAmountCents } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

function oracleRoundHalfUpDollars(cents: number, wholeDollar: boolean): bigint {
  const big = BigInt(cents);
  if (!wholeDollar) return big;
  const neg = big < 0n;
  const mag = neg ? -big : big;
  const rounded = ((mag + 50n) / 100n) * 100n;
  return neg && rounded !== 0n ? -rounded : rounded;
}

function oracleTwentyPercent(cents: bigint, wholeDollar: boolean): bigint {
  if (cents <= 0n) return 0n;
  if (wholeDollar) {
    return ((cents + 250n) / 500n) * 100n;
  }
  return (cents + 2n) / 5n;
}

function parsed(text: Record<string, string>, field: string): bigint {
  const val = parseAmountCents(text[field]);
  if (val === null) throw new Error(`Unparseable field ${field}: ${text[field]}`);
  return val;
}

describe("federal export K-1 spouse scoping, PTP QBI lines, and Schedule D line 20", () => {
  it("property: excludes spouse legacy K-1s on non-MFJ returns in Schedule E and Form 8582 without index shift or divergence", () => {
    runProperty({
      name: "spouse legacy K-1 exclusion on non-MFJ returns",
      runs: 30,
      baseSeed: 20250401,
      generate: (rng) => ({
        filingStatus: rng.pick(["single", "mfs", "hoh"] as const),
        primaryLossDollars: rng.int(1_000, 20_000),
        primaryIncomeDollars: rng.int(500, 15_000),
        spouseIncomeDollars: rng.int(1_000, 30_000),
        spouseFirst: rng.bool(),
      }),
      check: ({ filingStatus, primaryLossDollars, primaryIncomeDollars, spouseIncomeDollars, spouseFirst }) => {
        const primaryK1 = {
          entityName: "Primary LP",
          entityType: "P" as const,
          owner: "primary" as const,
          passiveIncomeCents: primaryIncomeDollars * 100,
          passiveLossCents: primaryLossDollars * 100,
          nonpassiveIncomeCents: 0,
          nonpassiveLossCents: 0,
          section179Cents: 0,
          priorSuspendedLossCents: 0,
          disposedInFull: false,
        };
        const spouseK1 = {
          entityName: "Spouse LP",
          entityType: "P" as const,
          owner: "spouse" as const,
          passiveIncomeCents: spouseIncomeDollars * 100,
          passiveLossCents: 0,
          nonpassiveIncomeCents: spouseIncomeDollars * 100,
          nonpassiveLossCents: 0,
          section179Cents: 0,
          priorSuspendedLossCents: 0,
          disposedInFull: false,
        };
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus,
          w2s: [{ id: "w1", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00, owner: "primary" }],
          k1s: spouseFirst ? [spouseK1, primaryK1] : [primaryK1, spouseK1],
        });
        const result = calculateReturn(input);
        const expanded = parseExportInput(input);
        const directSe = mapScheduleEFields(input, result);
        const expandedSe = mapScheduleEFields(expanded, result);
        const direct8582 = mapForm8582Fields(input, result);
        const expanded8582 = mapForm8582Fields(expanded, result);

        expect(directSe.divergence).toBeUndefined();
        expect(expandedSe.divergence).toBeUndefined();
        expect(direct8582.divergence).toBeUndefined();
        expect(expanded8582.divergence).toBeUndefined();
        expect(Object.values(directSe.text)).not.toContain("Spouse LP");
        expect(Object.values(expandedSe.text)).not.toContain("Spouse LP");
        expect(Object.values(direct8582.text)).not.toContain("Spouse LP");
        expect(Object.values(expanded8582.text)).not.toContain("Spouse LP");

        reconcileOfficialPdfFields(input, result, {
          supportingForms: { f1040se: expandedSe, ...(Object.keys(expanded8582.text).length > 0 ? { f8582: expanded8582 } : {}) },
        });
      },
    });
  });

  it("property: Form 8995 includes K-1 PTP income on lines 6, 8, and 9 and reconciles with line 15", () => {
    runProperty({
      name: "Form 8995 PTP income",
      runs: 30,
      baseSeed: 20250402,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        reitCents: rng.bool(0.6) ? rng.int(100, 5_000_00) : 0,
        primaryPtpCents: rng.int(1_000_00, 15_000_00),
        spousePtpCents: rng.bool(0.5) ? rng.int(100, 8_000_00) : 0,
      }),
      check: ({ roundingMode, reitCents, primaryPtpCents, spousePtpCents }) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          w2s: [{ id: "w1", employer: "Co", box1WagesCents: 80_000_00, box2FedWithheldCents: 10_000_00, owner: "primary" }],
          ...(reitCents > 0
            ? {
                form1099Divs: [
                  {
                    id: "d1",
                    payer: "REIT Fund",
                    owner: "primary",
                    box1aOrdinaryDividendsCents: reitCents,
                    box1bQualifiedDividendsCents: 0,
                    box2aCapitalGainDistCents: 0,
                    section199aDividendsCents: reitCents,
                    exemptInterestDividendsCents: 0,
                    box4FedWithheldCents: 0,
                    box7ForeignTaxPaidCents: 0,
                  },
                ],
              }
            : {}),
          k1s: [
            {
              entityName: "Primary PTP",
              entityType: "P",
              owner: "primary",
              nonpassiveIncomeCents: primaryPtpCents,
              qbi: { trade: false, qbiCents: 0, isSstb: false, materialParticipation: false, ptpCents: primaryPtpCents },
            },
            ...(spousePtpCents > 0
              ? [
                  {
                    entityName: "Spouse PTP",
                    entityType: "P" as const,
                    owner: "spouse" as const,
                    nonpassiveIncomeCents: spousePtpCents,
                    qbi: { trade: false, qbiCents: 0, isSstb: false, materialParticipation: false, ptpCents: spousePtpCents },
                  },
                ]
              : []),
          ],
        });
        const result = calculateReturn(input);
        const mapped = mapForm8995Fields(parseExportInput(input), result);
        const expectedReitBase = oracleRoundHalfUpDollars(reitCents, wholeDollar) + BigInt(primaryPtpCents);
        const expectedRoundedBase = oracleRoundHalfUpDollars(Number(expectedReitBase), wholeDollar);
        const expectedComponent = oracleTwentyPercent(expectedReitBase, wholeDollar);

        expect(mapped.divergence).toBeUndefined();
        expect(parsed(mapped.text, FORM_8995_FIELDS.line6ReitDividends)).toBe(expectedRoundedBase);
        expect(parsed(mapped.text, FORM_8995_FIELDS.line8TotalReit)).toBe(expectedRoundedBase);
        expect(parsed(mapped.text, FORM_8995_FIELDS.line9ReitComponent)).toBe(expectedComponent);
        expect(parsed(mapped.text, FORM_8995_FIELDS.line10CombinedBeforeLimit)).toBe(expectedComponent);
        expect(parsed(mapped.text, FORM_8995_FIELDS.line15QbiDeduction)).toBe(expectedComponent);
        reconcileOfficialPdfFields(input, result, { supportingForms: { f8995: mapped } });
      },
    });
  });

  it("property: Form 8995-A includes K-1 PTP income on lines 28, 30, and 31 and avoids FORM_8995A_MISMATCH", () => {
    runProperty({
      name: "Form 8995-A PTP income",
      runs: 30,
      baseSeed: 20250403,
      generate: (rng) => ({
        roundingMode: rng.pick(ROUNDING_MODES),
        reitCents: rng.bool(0.6) ? rng.int(100, 5_000_00) : 0,
        primaryPtpCents: rng.int(1_000_00, 15_000_00),
      }),
      check: ({ roundingMode, reitCents, primaryPtpCents }) => {
        const wholeDollar = roundingMode === "wholeDollar";
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "single",
          roundingMode,
          w2s: [{ id: "w1", employer: "Co", box1WagesCents: 300_000_00, box2FedWithheldCents: 60_000_00, owner: "primary" }],
          ...(reitCents > 0
            ? {
                form1099Divs: [
                  {
                    id: "d1",
                    payer: "REIT Fund",
                    owner: "primary",
                    box1aOrdinaryDividendsCents: reitCents,
                    box1bQualifiedDividendsCents: 0,
                    box2aCapitalGainDistCents: 0,
                    section199aDividendsCents: reitCents,
                    exemptInterestDividendsCents: 0,
                    box4FedWithheldCents: 0,
                    box7ForeignTaxPaidCents: 0,
                  },
                ],
              }
            : {}),
          k1s: [
            {
              entityName: "Primary PTP",
              entityType: "P",
              owner: "primary",
              nonpassiveIncomeCents: primaryPtpCents,
              qbi: { trade: false, qbiCents: 0, isSstb: false, materialParticipation: false, ptpCents: primaryPtpCents },
            },
          ],
        });
        const result = calculateReturn(input);
        const mapped = mapForm8995AFields(parseExportInput(input), result);
        const expectedReitBase = oracleRoundHalfUpDollars(reitCents, wholeDollar) + BigInt(primaryPtpCents);
        const expectedRoundedBase = oracleRoundHalfUpDollars(Number(expectedReitBase), wholeDollar);
        const expectedComponent = oracleTwentyPercent(expectedReitBase, wholeDollar);

        expect(mapped.divergence).toBeUndefined();
        expect(parsed(mapped.text, FORM_8995A_FIELDS.line28ReitDividends)).toBe(expectedRoundedBase);
        expect(parsed(mapped.text, FORM_8995A_FIELDS.line30TotalReit)).toBe(expectedRoundedBase);
        expect(parsed(mapped.text, FORM_8995A_FIELDS.line31ReitComponent)).toBe(expectedComponent);
        expect(parsed(mapped.text, FORM_8995A_FIELDS.line32CombinedBeforeLimit)).toBe(expectedComponent);
        expect(parsed(mapped.text, FORM_8995A_FIELDS.line39TotalQbiDeduction)).toBe(expectedComponent);
        reconcileOfficialPdfFields(input, result, { supportingForms: { f8995a: mapped } });
      },
    });
  });

  it("sets Schedule D line 20 to No when Form 4952 is triggered or lines 18/19 are nonzero", () => {
    const withForm4952 = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00, owner: "primary" }],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 2_000_00, box4FedWithheldCents: 0, owner: "primary" }],
      capitalLots: [
        {
          id: "l1",
          description: "Stock",
          term: "long",
          covered: true,
          dateAcquired: "2020-01-01",
          dateSold: "2025-06-01",
          proceedsCents: 20_000_00,
          costBasisCents: 10_000_00,
          washSaleDisallowedCents: 0,
          source: "1099-b",
          broker: "B",
          owner: "primary",
        },
      ],
      investmentInterestExpenseCents: 1_500_00,
    });
    const res4952 = calculateReturn(withForm4952);
    const sd4952 = mapScheduleDFields(withForm4952, res4952);
    expect(sd4952.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(false);
    expect(sd4952.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesNo]).toBe(true);
    expect(sd4952.warnings).toEqual([]);
    reconcileOfficialPdfFields(withForm4952, res4952, { scheduleD: sd4952 });

    const withRate28 = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      w2s: [{ id: "w1", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00, owner: "primary" }],
      form1099Divs: [
        {
          id: "d1",
          payer: "Fund",
          owner: "primary",
          box1aOrdinaryDividendsCents: 1_000_00,
          box1bQualifiedDividendsCents: 0,
          box2aCapitalGainDistCents: 5_000_00,
          box2dCollectiblesGainCents: 2_000_00,
          section199aDividendsCents: 0,
          exemptInterestDividendsCents: 0,
          box4FedWithheldCents: 0,
          box7ForeignTaxPaidCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "l1",
          description: "Stock",
          term: "long",
          covered: true,
          dateAcquired: "2020-01-01",
          dateSold: "2025-06-01",
          proceedsCents: 20_000_00,
          costBasisCents: 10_000_00,
          washSaleDisallowedCents: 0,
          source: "1099-b",
          broker: "B",
          owner: "primary",
        },
      ],
    });
    const resRate28 = calculateReturn(withRate28);
    const sdRate28 = mapScheduleDFields(withRate28, resRate28);
    expect(sdRate28.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(false);
    expect(sdRate28.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesNo]).toBe(true);
    reconcileOfficialPdfFields(withRate28, resRate28, { scheduleD: sdRate28 });
  });
});

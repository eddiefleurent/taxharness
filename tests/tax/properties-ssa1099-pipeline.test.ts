import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { diffNativePages } from "../../src/ai/native-pdf/native-pdf-diff.js";
import { normalizePageToCents } from "../../src/ai/native-pdf/native-pdf-money.js";
import { promoteRecordPageKind } from "../../src/ai/native-pdf/native-pdf-page-kind.js";
import { NativePageExtractionSchema } from "../../src/ai/native-pdf/native-pdf-schema.js";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { createBlankReturnInput } from "../../src/ui/draft/return-state.js";

const formatDollars = (cents: number): string => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;

describe("SSA-1099 native-pdf -> pipeline -> tax engine -> merge properties", () => {
  it("extracts SSA-1099 Box 5 and Box 6 into input.ssa1099s and feeds taxable benefits and withholding", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100_000, max: 5_000_000 }),
        fc.integer({ min: 0, max: 1_000_000 }),
        fc.integer({ min: 0, max: 15_000_000 }),
        fc.constantFrom("primary" as const, "spouse" as const),
        (box5Cents, box6RawCents, wagesCents, owner) => {
          const box6Cents = Math.min(box6RawCents, box5Cents);
          const rawPage = NativePageExtractionSchema.parse({
            pageKind: "tax_form",
            taxYear: 2025,
            legibility: "clear",
            ssa1099s: [
              {
                ownerHint: owner,
                recipientName: owner === "spouse" ? "Spouse Taxpayer" : "Primary Taxpayer",
                box5NetBenefits: formatDollars(box5Cents),
                box6VoluntaryTaxWithheld: formatDollars(box6Cents),
              },
            ],
          });
          const { page, issues } = normalizePageToCents(rawPage);
          expect(issues).toEqual([]);
          const promoted = promoteRecordPageKind({ ...page, pageKind: "blank" });
          expect(promoted.pageKind).toBe("tax_form");
          expect(promoted.formTypes).toContain("SSA-1099");

          const batches = nativePageRecords(page, "native-0-0", undefined, "mfj");
          const ssaBatch = batches.find((b) => b.kind === "ssa_1099");
          expect(ssaBatch?.records).toEqual([
            {
              box5NetBenefitsCents: box5Cents,
              box6FederalTaxWithheldCents: box6Cents,
              recipient: owner,
              recipientName: owner === "spouse" ? "Spouse Taxpayer" : "Primary Taxpayer",
              ownerHint: owner,
            },
          ]);

          const baseInput = createBlankReturnInput({ taxYear: 2025, filingStatus: "mfj", state: "CA", roundingMode: "cents" });
          const withW2 = {
            ...baseInput,
            w2s:
              wagesCents > 0
                ? [
                    {
                      id: "w2-1",
                      owner: "primary" as const,
                      ownerUncertain: false,
                      employer: "Acme",
                      box1WagesCents: wagesCents,
                      box2FedWithheldCents: 0,
                      box3SsWagesCents: wagesCents,
                      socialSecurityTaxWithheldCents: 0,
                      box5MedicareWagesCents: wagesCents,
                      box6MedicareWithheldCents: 0,
                    },
                  ]
                : [],
            ssa1099s: ssaBatch!.records,
          };
          const withoutSs = calculateReturn({ ...withW2, ssa1099s: [] });
          const withSs = calculateReturn(withW2);

          expect(withSs.federal.totalWithheldCents - withoutSs.federal.totalWithheldCents).toBe(box6Cents);
          expect(withSs.federal.socialSecurityGrossCents).toBe(box5Cents);
          const taxableSs = withSs.federal.socialSecurityTaxableCents ?? 0;
          expect(taxableSs).toBeGreaterThanOrEqual(0);
          expect(taxableSs).toBeLessThanOrEqual(Math.ceil(box5Cents * 0.85));
          if (wagesCents >= 6_000_000) {
            expect(taxableSs).toBeGreaterThan(0);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("detects A/B disputes on SSA-1099 Box 5 and Box 6 and agrees when identical", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000, max: 4_000_000 }),
        fc.integer({ min: 10_000, max: 4_000_000 }),
        fc.integer({ min: 0, max: 500_000 }),
        (box5A, box5B, box6) => {
          const makePage = (b5: number, b6: number) =>
            normalizePageToCents(
              NativePageExtractionSchema.parse({
                pageKind: "tax_form",
                taxYear: 2025,
                legibility: "clear",
                ssa1099s: [{ box5NetBenefits: formatDollars(b5), box6VoluntaryTaxWithheld: formatDollars(b6) }],
              }),
            ).page;

          const pageA = makePage(box5A, box6);
          const pageB = makePage(box5B, box6);
          expect(diffNativePages(pageA, pageA)).toEqual([]);
          if (box5A !== box5B) {
            expect(diffNativePages(pageA, pageB)).toContain("ssa1099s (printed amounts)");
          } else {
            expect(diffNativePages(pageA, pageB)).toEqual([]);
          }
        },
      ),
      { numRuns: 25 },
    );
  });

  it("dedupes identical SSA-1099s and merges batches without clobbering existing entries", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 50_000, max: 3_000_000 }),
        fc.integer({ min: 50_000, max: 3_000_000 }),
        fc.integer({ min: 0, max: 300_000 }),
        (primaryBenefits, spouseBenefits, withheld) => {
          const primaryRow = {
            box5NetBenefitsCents: primaryBenefits,
            box6FederalTaxWithheldCents: withheld,
            recipient: "primary" as const,
          };
          const spouseRow = { box5NetBenefitsCents: spouseBenefits, box6FederalTaxWithheldCents: 0, recipient: "spouse" as const };

          const deduped = dedupeExtractedRecords({
            w2s: [],
            form1099Ints: [],
            form1099Divs: [],
            ssa1099s: [primaryRow, { ...primaryRow }, spouseRow],
          });
          expect(deduped.ssa1099s).toEqual([primaryRow, spouseRow]);
          expect(deduped.duplicatesDropped).toBe(1);

          const baseInput = {
            ...createBlankReturnInput({ taxYear: 2025, filingStatus: "mfj", state: "CA", roundingMode: "cents" }),
            ssa1099s: [primaryRow],
          };
          const merged = mergeIngestBatch(
            {
              taxInput: baseInput,
              audit: [],
              importSources: {
                files: [new File(["a"], "ssa-primary.pdf")],
                records: {
                  w2s: {},
                  form1099Ints: {},
                  form1099Divs: {},
                  capitalLots: {},
                  ssa1099s: { 0: { uploadIndex: 0, physicalPage: 1 } },
                },
              },
              importWarnings: [],
              totalCostUsd: 0,
            },
            {
              taxInput: {
                ...createBlankReturnInput({ taxYear: 2025, filingStatus: "mfj", state: "CA", roundingMode: "cents" }),
                ssa1099s: [{ ...primaryRow }, spouseRow],
              },
              audit: [],
              files: [new File(["b"], "ssa-spouse.pdf")],
              records: {
                w2s: {},
                form1099Ints: {},
                form1099Divs: {},
                capitalLots: {},
                ssa1099s: { 0: { uploadIndex: 0, physicalPage: 1 }, 1: { uploadIndex: 0, physicalPage: 2 } },
              },
              importWarnings: [],
              totalCostUsd: 0,
            },
          );
          expect(merged.taxInput.ssa1099s).toEqual([primaryRow, spouseRow]);
          expect(merged.stats.recordsAdded).toBe(1);
          expect(merged.stats.duplicatesSkipped).toBe(1);
          expect(merged.importSources?.records?.ssa1099s?.[0]).toEqual({ uploadIndex: 0, physicalPage: 1 });
          expect(merged.importSources?.records?.ssa1099s?.[1]).toEqual({ uploadIndex: 1, physicalPage: 2 });
        },
      ),
      { numRuns: 20 },
    );
  });
});

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { acroFormYearPipeline } from "../../src/export/acroform-year-registry.js";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapForm10402026Fields } from "../../src/export/federal/f1040-fields-2026.js";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { countForm8949Sheets, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { FORM_8995_FIELDS, mapForm8995Fields } from "../../src/export/federal/f8995-fields.js";
import { FORM_8995A_FIELDS, mapForm8995AFields } from "../../src/export/federal/f8995a-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { ExportReconciliationError, reconcileOfficialPdfFields, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { treasuryObligationCentsOf } from "../../src/export/states/state-field-map-kit.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { buildWorkpaperBundle } from "../../src/export/workpaper/workpaper-bundle.js";
import { verifyWorkpaperBundle } from "../../src/export/workpaper/workpaper-verify.js";
import { readCanonicalZip, writeCanonicalZip } from "../../src/export/workpaper/workpaper-zip.js";
import { parseTxf } from "../../src/parsers/txf.js";
import type { CapitalLot, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function lot(
  id: string,
  owner: "primary" | "spouse",
  term: "short" | "long",
  covered: boolean,
  proceedsCents: number,
  costBasisCents: number,
  description: string,
  source: "1099-b" | "crypto" = "1099-b",
): CapitalLot {
  return { id, owner, source, broker: "Broker", description, term, covered, proceedsCents, costBasisCents, washSaleDisallowedCents: 0 };
}

interface WireRecord {
  code: number;
  amounts: string[];
}

function wireRecords(txf: string): WireRecord[] {
  const records: WireRecord[] = [];
  for (const chunk of txf.split("\r\n^\r\n").slice(1)) {
    let code = 0;
    const amounts: string[] = [];
    for (const line of chunk.trim().split("\r\n")) {
      if (line.startsWith("N")) code = Number(line.slice(1).trim());
      else if (line.startsWith("$")) amounts.push(line.slice(1));
    }
    records.push({ code, amounts });
  }
  return records;
}

function wireAmount(cents: number): string {
  const sign = cents < 0 ? "-" : "";
  const abs = Math.abs(cents);
  return `${sign}${Math.floor(abs / 100)}.${String(abs % 100).padStart(2, "0")}`;
}

const baseReturn = (overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft => ({
  taxYear: 2025,
  filingStatus: "single",
  roundingMode: "cents",
  state: "none",
  w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: 8_000_000, box2FedWithheldCents: 500_000 }],
  ...overrides,
});

function zipEntries(zip: Uint8Array) {
  const read = readCanonicalZip(zip);
  if (!read.ok) throw new Error(read.error);
  return [...read.entries];
}

function tamperManifest(zip: Uint8Array, mutate: (manifest: Record<string, unknown>) => void): Uint8Array {
  const entries = zipEntries(zip);
  const manifestEntry = entries.find((entry) => entry.path === "manifest.json");
  if (!manifestEntry) throw new Error("missing manifest.json");
  const manifest = JSON.parse(new TextDecoder().decode(manifestEntry.bytes)) as Record<string, unknown>;
  mutate(manifest);
  manifestEntry.bytes = new TextEncoder().encode(`${JSON.stringify(manifest)}\n`);
  return writeCanonicalZip(entries);
}

describe("export audit round 4", () => {
  it("Property: spouse crypto sets digital assets only on joint returns", () => {
    for (const [filingStatus, qualifyingSurvivingSpouse, joint] of [
      ["single", false, false],
      ["mfs", false, false],
      ["mfj", false, true],
      ["mfj", true, false],
    ] as const) {
      for (const taxYear of [2025, 2026] as const) {
        const input = TaxReturnInputSchema.parse(
          baseReturn({
            taxYear,
            filingStatus,
            qualifyingSurvivingSpouse,
            capitalLots: [lot("s", "spouse", "short", true, 10000, 0, "Coin", "crypto")],
          }),
        );
        const result = calculateReturn(input);
        const yearPipeline = acroFormYearPipeline(taxYear);
        const mapped = yearPipeline.mapForm1040Fields(input, result);
        expect(mapped.checkboxes[yearPipeline.form1040.fields.digitalAssetsYes]).toBe(joint);
        expect(() => reconcileOfficialPdfFields(input, result, { form1040: mapped })).not.toThrow();
      }
    }
  });

  it("Property: PDF Form 8949 and Schedule D exclude spouse capital lots on non-joint returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single", "mfs", "hoh"),
        fc.integer({ min: 100, max: 50_000 }),
        fc.integer({ min: 100, max: 50_000 }),
        (filingStatus, primaryDollars, spouseDollars) => {
          const primaryCents = primaryDollars * 100;
          const draft = baseReturn({
            filingStatus,
            capitalLots: [
              lot("p", "primary", "short", true, primaryCents, 0, "PRIMARY PDF LOT"),
              lot("s", "spouse", "long", true, spouseDollars * 100, 0, "SPOUSE PDF LOT"),
            ],
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const sheets = mapForm8949Sheets(draft, result).sheets;
          expect(JSON.stringify(sheets)).toContain("PRIMARY PDF LOT");
          expect(JSON.stringify(sheets)).not.toContain("SPOUSE PDF LOT");
          expect(countForm8949Sheets(draft)).toBe(1);
          const scheduleD = mapScheduleDFields(draft, result);
          expect(scheduleD.text[SCHEDULE_D_FIELDS.line1bGainLoss]).toBe(formatIrsDollarString(primaryCents, "cents"));
          expect(scheduleD.text[SCHEDULE_D_FIELDS.line8bGainLoss]).toBeUndefined();
          expect(() => reconcileOfficialPdfFields(draft, result, { form8949Sheets: sheets, scheduleD })).not.toThrow();
        },
      ),
      { numRuns: 25 },
    );
    const joint = baseReturn({
      filingStatus: "mfj",
      capitalLots: [
        lot("p", "primary", "short", true, 100_000, 0, "PRIMARY JOINT LOT"),
        lot("s", "spouse", "long", true, 200_000, 0, "SPOUSE JOINT LOT"),
      ],
    });
    const jointResult = calculateReturn(TaxReturnInputSchema.parse(joint));
    expect(JSON.stringify(mapForm8949Sheets(joint, jointResult).sheets)).toContain("SPOUSE JOINT LOT");
    expect(mapScheduleDFields(joint, jointResult).text[SCHEDULE_D_FIELDS.line8bGainLoss]).toBe("2,000.00");
  });

  it("Property: TXF export and reconciliation exclude spouse capital lots on non-joint returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single", "mfs", "hoh"),
        fc.integer({ min: 100, max: 50_000 }),
        fc.integer({ min: 100, max: 50_000 }),
        (filingStatus, primaryDollars, spouseDollars) => {
          const draft = baseReturn({
            filingStatus,
            capitalLots: [
              lot("p", "primary", "short", true, primaryDollars * 100, 0, "PRIMARYTXFLOT"),
              lot("s", "spouse", "long", true, spouseDollars * 100, 0, "SPOUSETXFLOT"),
            ],
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const txf = exportTxf(input, result);
          expect(txf).toContain("PRIMARYTXFLOT");
          expect(txf).not.toContain("SPOUSETXFLOT");
          expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
        },
      ),
      { numRuns: 25 },
    );
  });

  it("Property: TXF reconciliation applies the Form 8815 savings-bond interest exclusion", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 100, max: 40000 }),
        fc.constantFrom("wholeDollar" as const, "cents" as const),
        (cents, roundingMode) => {
          const input = TaxReturnInputSchema.parse(
            baseReturn({
              roundingMode,
              form1099Ints: [{ id: "i", payer: "Treasury Bank", box1InterestCents: 0, box3UsTreasuryInterestCents: cents }],
              form8815: {
                totalProceedsCents: cents,
                interestRedeemedCents: cents,
                qualifiedHigherEducationExpensesCents: cents,
                ownerAge24BeforeIssue: true,
              },
            }),
          );
          const result = calculateReturn(input);
          expect(result.federal.form8815?.appliedExclusionCents ?? 0).toBeGreaterThan(0);
          const txf = exportTxf(input, result);
          expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
        },
      ),
      { numRuns: 25 },
    );
  });

  it("Property: Form 8995 and Form 8995-A exclude spouse 1099-DIV REIT dividends on non-joint returns", () => {
    for (const variant of ["8995", "8995a"] as const) {
      fc.assert(
        fc.property(
          fc.constantFrom("single", "mfs", "hoh", "mfj"),
          fc.integer({ min: 1, max: 5_000 }),
          fc.integer({ min: 1, max: 5_000 }),
          (filingStatus, primaryDollars, spouseDollars) => {
            const primaryCents = primaryDollars * 100;
            const spouseCents = spouseDollars * 100;
            const wages = variant === "8995" ? 8_000_000 : 52_000_000;
            const draft = baseReturn({
              filingStatus,
              w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: wages, box2FedWithheldCents: 0 }],
              qbiTrades: [
                { id: "t1", name: "Trade One", qbiCents: 2_500_000, w2WagesCents: 5_000_000, ubiaCents: 5_000_000 },
                { id: "t2", name: "Trade Two", qbiCents: 1_500_000, w2WagesCents: 5_000_000, ubiaCents: 5_000_000 },
              ],
              form1099Divs: [
                {
                  id: "d-primary",
                  payer: "Primary REIT",
                  owner: "primary",
                  box1aOrdinaryDividendsCents: primaryCents,
                  section199aDividendsCents: primaryCents,
                },
                {
                  id: "d-spouse",
                  payer: "Spouse REIT",
                  owner: "spouse",
                  box1aOrdinaryDividendsCents: spouseCents,
                  section199aDividendsCents: spouseCents,
                },
              ],
            });
            const input = TaxReturnInputSchema.parse(draft);
            const result = calculateReturn(input);
            expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
            expect(Boolean(result.federal.qbiAboveThreshold)).toBe(variant === "8995a");
            const expected = filingStatus === "mfj" ? primaryCents + spouseCents : primaryCents;
            if (variant === "8995") {
              const mapped = mapForm8995Fields(input, result);
              expect(mapped.text[FORM_8995_FIELDS.line6ReitDividends]).toBe(formatIrsDollarString(expected, "cents"));
              expect(mapped.text[FORM_8995_FIELDS.line8TotalReit]).toBe(formatIrsDollarString(expected, "cents"));
            } else {
              const mapped = mapForm8995AFields(input, result);
              expect(mapped.divergence).toBeUndefined();
              expect(mapped.text[FORM_8995A_FIELDS.line28ReitDividends]).toBe(formatIrsDollarString(expected, "cents"));
              expect(mapped.text[FORM_8995A_FIELDS.line30TotalReit]).toBe(formatIrsDollarString(expected, "cents"));
            }
          },
        ),
        { numRuns: 15 },
      );
    }
  });

  it("Property: state Treasury obligation helper excludes spouse 1099-INT and 1099-DIV on non-joint returns", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("single", "mfs", "hoh", "mfj"),
        fc.boolean(),
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        fc.integer({ min: 1, max: 10_000 }),
        (filingStatus, qualifyingSurvivingSpouse, primaryInt, spouseInt, primaryDiv, spouseDiv) => {
          const qss = filingStatus === "mfj" && qualifyingSurvivingSpouse;
          const draft: TaxReturnInputDraft = {
            taxYear: 2025,
            filingStatus,
            ...(qss ? { qualifyingSurvivingSpouse: true } : {}),
            state: "OR",
            form1099Ints: [
              { id: "p", payer: "Primary Bank", owner: "primary", box1InterestCents: 0, box3UsTreasuryInterestCents: primaryInt * 100 },
              { id: "s", payer: "Spouse Bank", owner: "spouse", box1InterestCents: 0, box3UsTreasuryInterestCents: spouseInt * 100 },
            ],
            form1099Divs: [
              {
                id: "pd",
                payer: "Primary Fund",
                owner: "primary",
                box1aOrdinaryDividendsCents: 0,
                usTreasuryDividendCents: primaryDiv * 100,
              },
              { id: "sd", payer: "Spouse Fund", owner: "spouse", box1aOrdinaryDividendsCents: 0, usTreasuryDividendCents: spouseDiv * 100 },
            ],
          };
          const includesSpouse = filingStatus === "mfj" && !qss;
          expect(treasuryObligationCentsOf(draft)).toBe(
            (includesSpouse ? primaryInt + spouseInt : primaryInt) * 100 + (includesSpouse ? primaryDiv + spouseDiv : primaryDiv) * 100,
          );
        },
      ),
      { numRuns: 25 },
    );
  });

  it("Property: TXF emits depreciation N340 separately from other Schedule E expenses N341", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        (depreciationDollars, otherDollars, expensesDollars) => {
          const depreciationCents = depreciationDollars * 100;
          const otherCents = otherDollars * 100;
          const expensesCents = expensesDollars * 100;
          const input = TaxReturnInputSchema.parse(
            baseReturn({
              scheduleEProperties: [
                {
                  id: "prop",
                  propertyType: "1",
                  rentsReceivedCents: depreciationCents + otherCents + expensesCents,
                  depreciationCents,
                  otherExpensesCents: otherCents,
                  expensesCents,
                },
              ],
            }),
          );
          const result = calculateReturn(input);
          const txf = exportTxf(input, result);
          expect(() => reconcileTxfExport(input, result, txf.replace("N340", "N341"))).toThrow(ExportReconciliationError);
          const records = wireRecords(txf);
          expect(records.find((record) => record.code === 340)?.amounts).toEqual([wireAmount(-depreciationCents)]);
          expect(records.find((record) => record.code === 341)?.amounts).toEqual([wireAmount(-(otherCents + expensesCents))]);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("Property: TXF emits 1099-INT Box 9 as N290 and 1099-DIV Box 3 as N647", () => {
    fc.assert(
      fc.property(fc.integer({ min: 1, max: 50_000 }), fc.integer({ min: 1, max: 50_000 }), (pabDollars, nondividendDollars) => {
        const pabCents = pabDollars * 100;
        const nondividendCents = nondividendDollars * 100;
        const input = TaxReturnInputSchema.parse(
          baseReturn({
            form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 0, box9PrivateActivityBondInterestCents: pabCents }],
            form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 0, box3NondividendDistributionsCents: nondividendCents }],
          }),
        );
        const result = calculateReturn(input);
        const txf = exportTxf(input, result);
        const parsed = parseTxf(txf);
        expect(parsed.form1099Ints[0]?.box9PrivateActivityBondInterestCents).toBe(pabCents);
        expect(parsed.form1099Divs[0]?.box3NondividendDistributionsCents).toBe(nondividendCents);
        for (const code of ["N290", "N647"]) {
          expect(() => reconcileTxfExport(input, result, txf.replace(code, "N999"))).toThrow(ExportReconciliationError);
        }
        const records = wireRecords(txf);
        expect(records.find((record) => record.code === 290)?.amounts).toEqual([wireAmount(pabCents)]);
        expect(records.find((record) => record.code === 647)?.amounts).toEqual([wireAmount(nondividendCents)]);
      }),
      { numRuns: 25 },
    );
  });

  it("Property: Form 1040 readback reconciles line 1e, line 1i, and remaining checkboxes", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("cents", "wholeDollar"),
        fc.integer({ min: 1, max: 5_000 }),
        fc.integer({ min: 1, max: 5_000 }),
        (roundingMode, careDollars, combatDollars) => {
          const careCents = careDollars * 100;
          const combatCents = combatDollars * 100;
          const draft = baseReturn({
            roundingMode,
            w2s: [
              {
                id: "w",
                owner: "primary",
                employer: "Acme",
                box1WagesCents: 100_000_000,
                box2FedWithheldCents: 5_000_000,
                box12: [{ code: "Q", amountCents: combatCents }],
              },
            ],
            employerDependentCareBenefitsCents: careCents,
            dependentCareQualifyingPersons: 1,
            includeCombatPayInEarnedIncome: true,
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const mapped = mapForm1040Fields(draft, result);
          expect(mapped.text[FORM_1040_FIELDS.line1eDependentCareBenefits]).toBe(formatIrsDollarString(careCents, roundingMode));
          expect(mapped.text[FORM_1040_FIELDS.line1iCombatPayElection]).toBe(formatIrsDollarString(combatCents, roundingMode));
          expect(() => reconcileOfficialPdfFields(draft, result, { form1040: mapped })).not.toThrow();
          for (const field of [FORM_1040_FIELDS.line1eDependentCareBenefits, FORM_1040_FIELDS.line1iCombatPayElection]) {
            const tampered = { ...mapped, text: { ...mapped.text, [field]: "999,999.99" } };
            expect(() => reconcileOfficialPdfFields(draft, result, { form1040: tampered }), field).toThrow(ExportReconciliationError);
          }
        },
      ),
      { numRuns: 20 },
    );
    const checkboxCases: TaxReturnInputDraft[] = [
      baseReturn({
        filingStatus: "mfs",
        mfsLivedApartAllYear: true,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 1_000_000, box6FederalTaxWithheldCents: 0 }],
      }),
      baseReturn({ capitalLots: [lot("c", "primary", "short", true, 100_000, 0, "CRYPTO LOT", "crypto")] }),
      baseReturn({ form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 50_000, box2aCapitalGainDistCents: 10_000 }] }),
    ];
    const checkboxFields = [
      FORM_1040_FIELDS.line6dMfsLivedApart,
      FORM_1040_FIELDS.digitalAssetsYes,
      FORM_1040_FIELDS.digitalAssetsNo,
      FORM_1040_FIELDS.line7bScheduleDNotRequired,
    ];
    for (const draft of checkboxCases) {
      const input = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(input);
      const mapped = mapForm1040Fields(draft, result);
      expect(() => reconcileOfficialPdfFields(draft, result, { form1040: mapped })).not.toThrow();
      for (const field of checkboxFields) {
        const tampered = { ...mapped, checkboxes: { ...mapped.checkboxes, [field]: mapped.checkboxes[field] !== true } };
        expect(() => reconcileOfficialPdfFields(draft, result, { form1040: tampered }), field).toThrow(ExportReconciliationError);
      }
    }
  });

  it("Property: Schedule D readback reconciliation covers every mapped field and checkbox", () => {
    fc.assert(
      fc.property(
        fc.constantFrom("cents", "wholeDollar"),
        fc.integer({ min: 100, max: 50_000 }),
        fc.integer({ min: 100, max: 50_000 }),
        fc.integer({ min: 100, max: 50_000 }),
        (roundingMode, shortGainDollars, longGainDollars, dividendGainDollars) => {
          const draft = baseReturn({
            roundingMode,
            capitalLots: [
              lot("s", "primary", "short", true, 100_000 + shortGainDollars * 100, 100_000, "SHORT LOT"),
              lot("l", "primary", "long", true, 100_000 + longGainDollars * 100, 100_000, "LONG LOT"),
            ],
            form1099Divs: [
              {
                id: "d",
                payer: "Fund",
                box1aOrdinaryDividendsCents: dividendGainDollars * 100,
                box2aCapitalGainDistCents: dividendGainDollars * 100,
              },
            ],
            priorShortTermLossCarryforwardCents: 1_000,
            priorLongTermLossCarryforwardCents: 1_000,
          });
          const input = TaxReturnInputSchema.parse(draft);
          const result = calculateReturn(input);
          const mapped = mapScheduleDFields(draft, result);
          expect(() => reconcileOfficialPdfFields(draft, result, { scheduleD: mapped })).not.toThrow();
          for (const [field, value] of Object.entries(mapped.text)) {
            const replacement = value === "999,999.99" ? "0.01" : "999,999.99";
            const tampered = { ...mapped, text: { ...mapped.text, [field]: replacement } };
            expect(() => reconcileOfficialPdfFields(draft, result, { scheduleD: tampered }), field).toThrow(ExportReconciliationError);
          }
          for (const [field] of Object.entries(mapped.checkboxes)) {
            const tampered = { ...mapped, checkboxes: { ...mapped.checkboxes, [field]: mapped.checkboxes[field] !== true } };
            expect(() => reconcileOfficialPdfFields(draft, result, { scheduleD: tampered }), field).toThrow(ExportReconciliationError);
          }
        },
      ),
      { numRuns: 30 },
    );
  });

  it("Property: workpaper verification rejects tampered omitted reasons and redaction summaries", () => {
    const omittedBuilt = buildWorkpaperBundle(
      baseReturn({
        taxYear: 2026,
        w2s: [{ id: "w", owner: "primary", employer: "Acme", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
      }),
      { mode: "full" },
    );
    expect(omittedBuilt.ok).toBe(true);
    if (!omittedBuilt.ok) return;
    const omittedManifest = JSON.parse(
      new TextDecoder().decode(zipEntries(omittedBuilt.zip).find((entry) => entry.path === "manifest.json")?.bytes),
    ) as { omitted: Array<{ path: string; reason: string }> };
    expect(omittedManifest.omitted).toEqual([{ path: "carryover-ledger.json", reason: "not_rollable" }]);
    expect(verifyWorkpaperBundle(omittedBuilt.zip).ok).toBe(true);
    const omittedTampered = tamperManifest(omittedBuilt.zip, (manifest) => {
      const omitted = manifest.omitted as Array<{ path: string; reason: string }>;
      omitted[0]!.reason = "tampered_reason";
    });
    const omittedReport = verifyWorkpaperBundle(omittedTampered);
    expect(omittedReport.ok).toBe(false);
    expect(omittedReport.error).toBe("derived_artifact_drift");

    const redactedBuilt = buildWorkpaperBundle(
      baseReturn({
        w2s: [{ id: "w", owner: "primary", employer: "Northwind Holdings LLC", box1WagesCents: 8_500_000, box2FedWithheldCents: 900_000 }],
      }),
      { mode: "redacted" },
    );
    expect(redactedBuilt.ok).toBe(true);
    if (!redactedBuilt.ok) return;
    const redactedManifest = JSON.parse(
      new TextDecoder().decode(zipEntries(redactedBuilt.zip).find((entry) => entry.path === "manifest.json")?.bytes),
    ) as { redaction: Record<string, number> };
    const originalOrganization = redactedManifest.redaction.organization ?? 0;
    expect(verifyWorkpaperBundle(redactedBuilt.zip).ok).toBe(true);
    const redactionTampered = tamperManifest(redactedBuilt.zip, (manifest) => {
      const redaction = manifest.redaction as Record<string, number>;
      redaction.organization = (redaction.organization ?? 0) + 1;
    });
    const redactionReport = verifyWorkpaperBundle(redactionTampered);
    expect(redactionReport.ok).toBe(false);
    expect(redactionReport.error).toBe("derived_artifact_drift");
    expect(originalOrganization).toBeGreaterThan(0);
  });

  it("Property: Form 1040 line 1i export and reconciliation match EIC combat pay election precedence (2025-2026)", () => {
    fc.assert(
      fc.property(
        fc.record({
          taxYear: fc.constantFrom(2025 as const, 2026 as const),
          filingStatus: fc.constantFrom("single" as const, "mfj" as const, "mfs" as const),
          roundingMode: fc.constantFrom("cents" as const, "wholeDollar" as const),
          owner: fc.constantFrom("primary" as const, "spouse" as const),
          combatDollars: fc.integer({ min: 100, max: 5_000 }),
          topLevel: fc.constantFrom(undefined, true, false),
          nested: fc.constantFrom(undefined, true, false),
        }),
        ({ taxYear, filingStatus, roundingMode, owner, combatDollars, topLevel, nested }) => {
          const combatCents = combatDollars * 100;
          const draft = baseReturn({
            taxYear,
            filingStatus,
            roundingMode,
            w2s: [
              {
                id: "w",
                owner,
                employer: "Acme",
                box1WagesCents: 1_000_000,
                box2FedWithheldCents: 0,
                box12: [{ code: "Q", amountCents: combatCents }],
              },
            ],
            ...(topLevel === undefined ? {} : { includeCombatPayInEarnedIncome: topLevel }),
            ...(nested === undefined ? {} : { earnedIncomeCredit: { qualifyingChildrenCount: 1, electNontaxableCombatPay: nested } }),
          });
          const result = calculateReturn(draft);
          const pipeline = acroFormYearPipeline(taxYear).form1040;
          const mapped = taxYear === 2026 ? mapForm10402026Fields(draft, result) : mapForm1040Fields(draft, result);
          const line1i = pipeline.fields.line1iCombatPayElection;
          const includedOwner = filingStatus === "mfj" || owner !== "spouse";
          const elected = topLevel === true || (topLevel === undefined && nested === true);
          const expectedCents = elected && includedOwner ? combatCents : 0;
          const eicEffective = result.federal.earnedIncomeCredit?.effectiveEarnedIncomeCents;
          if (eicEffective !== undefined) {
            expect(eicEffective).toBe((includedOwner ? 1_000_000 : 0) + expectedCents);
          }
          expect(mapped.text[line1i]).toBe(expectedCents > 0 ? formatIrsDollarString(expectedCents, roundingMode) : undefined);
          expect(() => reconcileOfficialPdfFields(draft, result, { form1040: mapped })).not.toThrow();
          if (expectedCents > 0) {
            const { [line1i]: _omitted, ...withoutLine1i } = mapped.text;
            expect(() => reconcileOfficialPdfFields(draft, result, { form1040: { ...mapped, text: withoutLine1i } })).toThrow(
              ExportReconciliationError,
            );
          } else {
            const fabricated = { ...mapped, text: { ...mapped.text, [line1i]: formatIrsDollarString(combatCents, roundingMode) } };
            expect(() => reconcileOfficialPdfFields(draft, result, { form1040: fabricated })).toThrow(ExportReconciliationError);
          }
        },
      ),
      { numRuns: 80 },
    );
  });
});

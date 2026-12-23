import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/index.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_DIR = resolve("assets/forms/2025");
const PDF_KEYS = [
  "f1040",
  "f1040s1",
  "f1040s2",
  "f1040s3",
  "f1040sc",
  "f1040se",
  "f1040sse",
  "f4137",
  "f4562",
  "f8582",
  "f8839",
  "f8919",
  "f8958",
  "f8995",
  "f8995a",
] as const;
const HAS_PDFS = PDF_KEYS.every((key) => existsSync(resolve(FORM_DIR, `${key}.pdf`)));

function parseAndCalc(overrides: Partial<TaxReturnInputDraft>, roundingMode: RoundingMode) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode,
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: 160_000_00, box2FedWithheldCents: 30_000_00 }],
    ...overrides,
  });
  return { input, result: calculateReturn(input) };
}

describe("Real 2025 IRS PDF strict overflow round-trip for all eight federal forms", () => {
  it.skipIf(!HAS_PDFS)(
    "fills and strictly reconciles real 2025 IRS PDFs with overflow continuations and extra copies across all eight forms",
    async () => {
      const templates: OfficialIrsTemplates = {};
      for (const key of PDF_KEYS) templates[key] = new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));

      const packetA = parseAndCalc(
        {
          scheduleCNetProfitCents: 20_000_00,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 8_000_00 }],
          passiveActivities: Array.from({ length: 7 }, (_, i) => ({
            id: `p${i + 1}`,
            name: `Property ${i + 1}`,
            currentIncomeOrLossCents: -3_000_00,
            priorSuspendedLossCents: 0,
            activeRentalParticipation: true,
          })),
          form4562: {
            assets: [
              ...[1, 2, 3].map((n) => ({
                description: `Gear ${n}`,
                activity: "scheduleC" as const,
                costBasisCents: 5_000_00,
                recoveryPeriodYears: 5 as const,
                placedInServiceYear: 2025,
                section179ElectedCents: 2_000_00,
              })),
              ...["2025-01-10", "2025-04-10", "2025-08-10"].map((date, idx) => ({
                description: `Rental ${idx + 1}`,
                activity: "scheduleE" as const,
                costBasisCents: 100_000_00,
                recoveryPeriodYears: 27.5 as const,
                placedInServiceDate: date,
              })),
            ],
          },
          qbiTrades: Array.from({ length: 6 }, (_, i) => ({
            id: `t${i + 1}`,
            name: `Trade ${i + 1}`,
            qbiCents: 3_000_00,
            w2WagesCents: 0,
            ubiaCents: 0,
            isSstb: false,
            materialParticipation: true,
          })),
          form4137: {
            employers: Array.from({ length: 6 }, (_, i) => ({
              employerName: `Cafe ${i + 1}`,
              owner: "primary" as const,
              cashTipsReceivedCents: 500_00,
              tipsReportedToEmployerCents: 100_00,
            })),
          },
          form8919: {
            employers: Array.from({ length: 6 }, (_, i) => ({
              employerName: `Firm ${i + 1}`,
              owner: "primary" as const,
              reasonCode: "G" as const,
              totalWagesCents: 600_00,
            })),
          },
          adoptionCredit: { children: [1, 2, 3, 4].map((i) => ({ id: `Child ${i}`, qualifiedExpensesCents: 4_000_00 })) },
        },
        "wholeDollar",
      );
      const filledA = await fillOfficialIrsForms(packetA.input, packetA.result, templates, { strict: true });
      for (const key of ["f4562", "f8582", "f8995", "f4137", "f8919", "f8839"] as const) {
        expect(filledA.attachedForms).toContain(key);
        const bytes = filledA.forms[key];
        expect(bytes).toBeInstanceOf(Uint8Array);
        if (bytes) {
          const doc = await PDFDocument.load(bytes);
          expect(doc.getPageCount()).toBeGreaterThan(1);
        }
      }

      const packetB = parseAndCalc(
        {
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 230_000_00, box2FedWithheldCents: 50_000_00 }],
          qbiTrades: Array.from({ length: 4 }, (_, i) => ({
            id: `a${i + 1}`,
            name: `Above Trade ${i + 1}`,
            qbiCents: 20_000_00,
            w2WagesCents: 15_000_00,
            ubiaCents: 0,
            isSstb: false,
          })),
        },
        "wholeDollar",
      );
      const filledB = await fillOfficialIrsForms(packetB.input, packetB.result, templates, { strict: true });
      expect(filledB.attachedForms).toContain("f8995a");
      expect((await PDFDocument.load(filledB.forms.f8995a ?? new Uint8Array())).getPageCount()).toBe(4);

      const packetC = parseAndCalc(
        {
          filingStatus: "mfs",
          state: "CA",
          form8958: {
            spouseAllocationConfirmed: true,
            wages: { label: "Co", totalCents: 320_000_00, taxpayerCents: 160_000_00, spouseCents: 160_000_00 },
            taxesWithheld: { label: "Co", totalCents: 60_000_00, taxpayerCents: 30_000_00, spouseCents: 30_000_00 },
            otherItems: Array.from({ length: 15 }, (_, i) => ({
              label: `Item ${i + 1}`,
              totalCents: 1_000_00,
              taxpayerCents: 500_00,
              spouseCents: 500_00,
            })),
          },
        },
        "wholeDollar",
      );
      const filledC = await fillOfficialIrsForms(packetC.input, packetC.result, templates, { strict: true });
      expect(filledC.attachedForms).toContain("f8958");
      const base8958Pages = (await PDFDocument.load(templates.f8958 ?? new Uint8Array())).getPageCount();
      expect((await PDFDocument.load(filledC.forms.f8958 ?? new Uint8Array())).getPageCount()).toBe(base8958Pages + 1);
    },
    30_000,
  );
});

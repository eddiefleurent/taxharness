import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsFormKey, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_5329_FIELDS, SCHEDULE_2_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { generateValidatedFilingPacket, packetReadiness } from "../../src/export/filing-pack.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { ROUNDING_MODES } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const REQUIRED_KEYS: readonly OfficialIrsFormKey[] = [
  "f1040",
  "f1040sb",
  "f1040sd",
  "f8949",
  "f1040s1",
  "f1040s2",
  "f1040s3",
  "f1116",
  "f2210",
  "f5329",
  "f8582",
  "f8889",
  "f8959",
  "f8960",
];
const HAS_TEMPLATES = REQUIRED_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));

function loadTemplates(): OfficialIrsTemplates {
  return Object.fromEntries(
    REQUIRED_KEYS.map((key) => [key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${key}.pdf`)))]),
  ) as OfficialIrsTemplates;
}

function parseCents(text: string | undefined): bigint {
  if (!text) return 0n;
  const neg = text.startsWith("-") || text.startsWith("(");
  const [whole = "0", frac = ""] = text.replace(/[-(),]/g, "").split(".");
  const cents = BigInt(whole || "0") * 100n + BigInt(`${frac}00`.slice(0, 2));
  return neg ? -cents : cents;
}

describe.skipIf(!HAS_TEMPLATES)("Form 5329 coded Part I and Part IX missed RMD AcroForm export", () => {
  let templates: OfficialIrsTemplates;
  beforeAll(() => {
    templates = loadTemplates();
  });

  it("populates coded Part I (09 and multi-code 99), clears manual exception step, and fills Part IX 52a-55 reconciled to Schedule 2 Line 8", async () => {
    for (const roundingMode of ROUNDING_MODES) {
      const input: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        primaryAge: 42,
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 95_000_00, box2FedWithheldCents: 14_000_00 }],
        form1099Rs: [
          {
            id: "r1",
            payer: "Vanguard IRA",
            box1GrossDistributionCents: 12_000_00,
            box2aTaxableAmountCents: 12_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "09",
          },
          {
            id: "r2",
            payer: "Fidelity IRA",
            box1GrossDistributionCents: 6_000_00,
            box2aTaxableAmountCents: 6_000_00,
            box7DistributionCode: "1",
            iraSepSimple: true,
            earlyDistributionExceptionCode: "19",
            birthOrAdoptionChildCount: 1,
          },
        ],
        form5329: {
          primaryRmd: {
            requiredMinimumDistributionCents: 10_000_00,
            actualDistributionCents: 4_000_00,
            timelyCorrectedWithinTwoYears: true,
            reasonableCauseWaiverCents: 0,
          },
        },
      };
      const parsed = TaxReturnInputSchema.parse(input);
      const result = calculateReturn(parsed);
      expect(result.invariants).toEqual([]);
      expect(result.federal.form5329?.primary.partOne.line2ExceptionCode).toBe("99");
      expect(result.federal.form5329?.primary.partOne.line4AdditionalTaxCents).toBe(300_00);
      expect(result.federal.form5329?.primary.partNine.line55AdditionalTaxCents).toBe(600_00);

      const packet = await generateValidatedFilingPacket(result, { input: parsed, officialTemplates: templates });
      expect(packet.attachedForms).toContain("f5329");
      expect(packet.attachedForms).toContain("f1040s2");
      expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);
      const manualCodes = packetReadiness(parsed, result, packet).manualSteps.map((s) => s.code);
      expect(manualCodes.includes("FORM_5329_EXCEPTION_CODE")).toBe(false);

      const filled = await fillOfficialIrsForms(parsed, result, templates);
      const f5329Doc = await PDFDocument.load(filled.forms.f5329!, { parseSpeed: ParseSpeeds.Fastest });
      const f5329 = f5329Doc.getForm();
      expect(f5329.getTextField(FORM_5329_FIELDS.line2ExceptionCode).getText()).toBe("99");
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line1EarlyDistributions).getText())).toBe(18_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line2ExcludedAmount).getText())).toBe(15_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line4AdditionalTax).getText())).toBe(300_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line52aRmdTimely).getText())).toBe(10_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line53aDistributedTimely).getText())).toBe(4_000_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line54aTaxTimely).getText())).toBe(600_00n);
      expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line55TotalRmdTax).getText())).toBe(600_00n);

      const s2Doc = await PDFDocument.load(filled.forms.f1040s2!, { parseSpeed: ParseSpeeds.Fastest });
      expect(parseCents(s2Doc.getForm().getTextField(SCHEDULE_2_FIELDS.line8AdditionalRetirementTax).getText())).toBe(900_00n);

      const transfer = buildFilingTransferSheet(result);
      expect(transfer.some((row) => row.form === "Form 5329" && row.line === "55 (Sch 2 L8)")).toBe(true);

      const bundle = buildCalculationReceipts(parsed, result);
      const line24 = bundle.receipts.find((row) => row.id === "f1040.24");
      expect(line24?.amountCents).toBe(result.federal.totalTaxCents);
      expect(line24?.steps.at(-1)?.amountCents).toBe(result.federal.totalTaxCents);
      expect(line24?.inputs.some((item) => item.label.includes("Missed RMD") && item.amountCents === 600_00)).toBe(true);
    }
  }, 30_000);

  it("fills Part IX Lines 52b, 53b, 54b, and 55 for standard 25% missed RMD with no Part I activity", async () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      primaryAge: 75,
      w2s: [{ id: "w1", owner: "primary", employer: "Pension Co", box1WagesCents: 60_000_00, box2FedWithheldCents: 8_000_00 }],
      form5329: {
        primaryRmd: {
          requiredMinimumDistributionCents: 20_000_00,
          actualDistributionCents: 12_000_00,
          timelyCorrectedWithinTwoYears: false,
          reasonableCauseWaiverCents: 0,
        },
      },
    });
    const result = calculateReturn(input);
    const packet = await generateValidatedFilingPacket(result, { input, officialTemplates: templates });
    expect(packet.attachedForms).toContain("f5329");
    expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);

    const filled = await fillOfficialIrsForms(input, result, templates);
    const f5329Doc = await PDFDocument.load(filled.forms.f5329!, { parseSpeed: ParseSpeeds.Fastest });
    const f5329 = f5329Doc.getForm();
    expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line52bRmdOther).getText())).toBe(20_000_00n);
    expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line53bDistributedOther).getText())).toBe(12_000_00n);
    expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line54bTaxOther).getText())).toBe(2_000_00n);
    expect(parseCents(f5329.getTextField(FORM_5329_FIELDS.line55TotalRmdTax).getText())).toBe(2_000_00n);
  }, 30_000);
});

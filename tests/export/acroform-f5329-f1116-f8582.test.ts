import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsFormKey, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import {
  FORM_1040_FIELDS,
  FORM_1116_FIELDS,
  FORM_2210_FIELDS,
  FORM_5329_FIELDS,
  FORM_8582_FIELDS,
  form8582PartFiveRow,
  form8582PartFourRow,
  mapForm1116Fields,
  SCHEDULE_2_FIELDS,
  SCHEDULE_3_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { planSupportingForms } from "../../src/export/federal/supporting-forms.js";
import { generateValidatedFilingPacket, packetReadiness } from "../../src/export/filing-pack.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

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
function fieldCents(form: ReturnType<PDFDocument["getForm"]>, name: string): bigint {
  return parseCents(form.getTextField(name).getText());
}

describe.skipIf(!HAS_TEMPLATES)("Form 5329, Form 1116, Form 8582, and Form 2210 Box E official 2025 AcroForm export", () => {
  let templates: OfficialIrsTemplates;
  beforeAll(() => {
    templates = loadTemplates();
  });

  it.concurrent.each(ROUNDING_MODES)(
    "fills Form 5329 Part I & Part VII (%s) and reconciles to Schedule 2 Line 8",
    async (roundingMode) => {
      const mfjInput: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "mfj",
        roundingMode,
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [
          {
            id: "p",
            owner: "primary",
            employer: "P",
            box1WagesCents: 95_000_00,
            box2FedWithheldCents: 14_000_00,
            box12: [{ code: "W", amountCents: 2_000_00 }],
          },
          {
            id: "s",
            owner: "spouse",
            employer: "S",
            box1WagesCents: 65_000_00,
            box2FedWithheldCents: 8_000_00,
            box12: [{ code: "W", amountCents: 3_500_00 }],
          },
        ],
        form1099Rs: [
          { id: "r1", owner: "primary", payer: "PlanP", box1GrossDistributionCents: 4_000_00, box7DistributionCode: "1" },
          {
            id: "r1e",
            owner: "primary",
            payer: "PlanPEx",
            box1GrossDistributionCents: 1_500_00,
            box7DistributionCode: "1",
            earlyDistributionException: true,
          },
          {
            id: "r2",
            owner: "spouse",
            payer: "PlanS",
            box1GrossDistributionCents: 2_000_00,
            box7DistributionCode: "S",
            iraSepSimple: true,
          },
        ],
        hsa: {
          coverage: "self",
          eligibleMonths: 12,
          directContributionsCents: 1_500_00,
          priorYearExcessHsaCents: 2_000_00,
          yearEndAccountValueCents: 5_000_00,
          spouseCoverage: "self",
          spouseEligibleMonths: 6,
          spouseDirectContributionsCents: 1_000_00,
          spouseYearEndAccountValueCents: 1_800_00,
        },
        form1099SAs: [{ owner: "primary", box1GrossDistributionCents: 900_00, qualifiedMedicalExpensesCents: 200_00 }],
      };

      const result = calculateReturn(mfjInput);
      const packet = await generateValidatedFilingPacket(result, { input: mfjInput, officialTemplates: templates });
      expect(packet.attachedForms).toContain("f5329");
      expect(packet.attachedForms).toContain("f1040s2");
      expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);

      const filled = await fillOfficialIrsForms(mfjInput, result, templates);
      const standalone = await PDFDocument.load(filled.forms.f5329!, { parseSpeed: ParseSpeeds.Fastest });
      expect(standalone.getPageCount()).toBe(6);

      const merged = (await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      const F = FORM_5329_FIELDS;
      const hsa = result.federal.hsa!;

      expect(fieldCents(merged, `f5329.${F.line1EarlyDistributions}`)).toBe(550_000n);
      expect(fieldCents(merged, `f5329.${F.line2ExcludedAmount}`)).toBe(150_000n);
      expect(fieldCents(merged, `f5329.${F.line3SubjectToTax}`)).toBe(400_000n);
      expect(fieldCents(merged, `f5329.${F.line4AdditionalTax}`)).toBe(40_000n);

      expect(fieldCents(merged, `f5329.${F.line42PriorYearExcess}`)).toBe(200_000n);
      expect(fieldCents(merged, `f5329.${F.line44HsaDistributions}`)).toBe(70_000n);
      expect(fieldCents(merged, `f5329.${F.line43UnusedLimit}`)).toBe(BigInt(hsa.primary.priorYearExcessAbsorbedCents));
      expect(fieldCents(merged, `f5329.${F.line45TotalReductions}`)).toBe(
        BigInt(hsa.primary.priorYearExcessAbsorbedCents + hsa.primary.taxableDistributionCents),
      );
      expect(fieldCents(merged, `f5329.${F.line48TotalExcess}`)).toBe(BigInt(hsa.primary.excessContributionCents));
      expect(fieldCents(merged, `f5329.${F.line49AdditionalTax}`)).toBe(BigInt(hsa.primary.excessContributionExciseCents));

      expect(fieldCents(merged, `f5329_spouse.${F.line1EarlyDistributions}`)).toBe(200_000n);
      expect(fieldCents(merged, `f5329_spouse.${F.line4AdditionalTax}`)).toBe(50_000n);
      expect(fieldCents(merged, `f5329_spouse.${F.line47CurrentYearExcess}`)).toBe(BigInt(hsa.spouse!.excessContributionCents));
      expect(fieldCents(merged, `f5329_spouse.${F.line49AdditionalTax}`)).toBe(BigInt(hsa.spouse!.excessContributionExciseCents));

      const totalF5329Tax =
        fieldCents(merged, `f5329.${F.line4AdditionalTax}`) +
        fieldCents(merged, `f5329.${F.line49AdditionalTax}`) +
        fieldCents(merged, `f5329_spouse.${F.line4AdditionalTax}`) +
        fieldCents(merged, `f5329_spouse.${F.line49AdditionalTax}`);
      const sch2Line8 = fieldCents(merged, `f1040s2.${SCHEDULE_2_FIELDS.line8AdditionalRetirementTax}`);
      expect(totalF5329Tax).toBe(sch2Line8);

      const readiness = packetReadiness(mfjInput, result, packet);
      const codes = readiness.manualSteps.map((s) => s.code);
      expect(codes).not.toContain("FORM_5329_PART_VII_HSA");
      expect(codes).not.toContain("SCHEDULE_2_LINE_23");
      expect(codes).toContain("FORM_5329_SPOUSE_IDENTITY");
      expect(codes).toContain("FORM_5329_EXCEPTION_CODE");

      const { f5329: _omit5329, ...withoutF5329 } = templates;
      const missingPacket = await generateValidatedFilingPacket(result, { input: mfjInput, officialTemplates: withoutF5329 });
      expect(missingPacket.attachedForms).not.toContain("f5329");
      const missingCodes = packetReadiness(mfjInput, result, missingPacket).manualSteps.map((s) => s.code);
      expect(missingCodes).toContain("FORM_5329_PART_VII_HSA");
      expect(missingCodes).toContain("SCHEDULE_2_LINE_23");
    },
    60_000,
  );

  it.concurrent.each(ROUNDING_MODES)(
    "fills Form 1116 (%s) and reconciles to Schedule 3 Line 1",
    async (roundingMode) => {
      const plainInput: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 85_000_49, box2FedWithheldCents: 14_000_00 }],
        form1099Divs: [
          {
            id: "d",
            payer: "IntlFund",
            box1aOrdinaryDividendsCents: 12_000_50,
            box1bQualifiedDividendsCents: 0,
            box7ForeignTaxPaidCents: 1_200_49,
            foreignPassiveIncomeCents: 12_000_50,
          },
        ],
      };
      const plainResult = calculateReturn(plainInput);
      expect(plainResult.federal.form1116!.qdcgAdjustmentApplied).toBe(false);
      const plainPacket = await generateValidatedFilingPacket(plainResult, { input: plainInput, officialTemplates: templates });
      expect(plainPacket.attachedForms).toContain("f1116");
      expect(plainPacket.attachedForms).toContain("f1040s3");
      expect(plainPacket.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);

      const plainForm = (await PDFDocument.load(plainPacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      const F = FORM_1116_FIELDS;
      const pf = plainResult.federal.form1116!;
      expect(plainForm.getCheckBox(`f1116.${F.categoryPassive}`).isChecked()).toBe(true);
      expect(plainForm.getCheckBox(`f1116.${F.partTwoPaid}`).isChecked()).toBe(true);
      expect(plainForm.getCheckBox(`f1116.${F.partTwoAccrued}`).isChecked()).toBe(false);
      expect(plainForm.getTextField(`f1116.${F.countryColA}`).getText()).toBe("RIC");
      expect(fieldCents(plainForm, `f1116.${F.line1aTotal}`)).toBe(BigInt(pf.foreignPassiveIncomeCents));
      expect(fieldCents(plainForm, `f1116.${F.line3dColA}`)).toBe(BigInt(pf.foreignPassiveIncomeCents));
      expect(fieldCents(plainForm, `f1116.${F.line3gColA}`)).toBe(BigInt(pf.allocatedDeductionCents));
      expect(fieldCents(plainForm, `f1116.${F.line7NetForeignIncome}`)).toBe(BigInt(pf.netForeignPassiveIncomeCents));
      expect(fieldCents(plainForm, `f1116.${F.line18WorldwideTaxableIncome}`)).toBe(BigInt(pf.worldwideTaxableIncomeCents));
      expect(fieldCents(plainForm, `f1116.${F.line20UsTax}`)).toBe(fieldCents(plainForm, `f1040.${FORM_1040_FIELDS.line16Tax}`));
      expect(fieldCents(plainForm, `f1116.${F.line35ForeignTaxCredit}`)).toBe(
        fieldCents(plainForm, `f1040s3.${SCHEDULE_3_FIELDS.line1ForeignTaxCredit}`),
      );

      const plainReadiness = packetReadiness(plainInput, plainResult, plainPacket);
      expect(plainReadiness.manualSteps.some((s) => s.code === "FORM_1116_ATTACHMENT_REQUIRED")).toBe(false);

      const { f1116: _omit1116, ...withoutF1116 } = templates;
      const missingPacket = await generateValidatedFilingPacket(plainResult, { input: plainInput, officialTemplates: withoutF1116 });
      expect(missingPacket.attachedForms).not.toContain("f1116");
      expect(
        packetReadiness(plainInput, plainResult, missingPacket).manualSteps.some((s) => s.code === "FORM_1116_ATTACHMENT_REQUIRED"),
      ).toBe(true);
    },
    60_000,
  );

  it.concurrent("fills Form 1116 with QDCG adjustment, skips direct-credit returns, and guards against divergence", async () => {
    const qdcgInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w",
          owner: "primary",
          employer: "E",
          box1WagesCents: 480_000_00,
          box2FedWithheldCents: 140_000_00,
          box5MedicareWagesCents: 480_000_00,
          box6MedicareWithheldCents: 6_960_00,
        },
      ],
      form1099Divs: [
        {
          id: "d",
          payer: "IntlQualFund",
          box1aOrdinaryDividendsCents: 90_000_00,
          box1bQualifiedDividendsCents: 80_000_00,
          box7ForeignTaxPaidCents: 22_000_00,
          foreignPassiveIncomeCents: 90_000_00,
          foreignQualifiedDividendsAndLtcgCents: 80_000_00,
        },
      ],
    };
    const qdcgResult = calculateReturn(qdcgInput);
    const qf = qdcgResult.federal.form1116!;
    expect(qf.qdcgAdjustmentApplied).toBe(true);
    expect(qf.adjustedForeignPassiveIncomeCents).toBeLessThan(qf.foreignPassiveIncomeCents);
    expect(qf.adjustedWorldwideTaxableIncomeCents).toBeLessThan(qf.worldwideTaxableIncomeCents);
    expect(qf.carryforwardOutCents).toBeGreaterThan(0);

    const qdcgFilled = await fillOfficialIrsForms(qdcgInput, qdcgResult, templates);
    expect(qdcgFilled.attachedForms).toContain("f1116");
    const qForm = (await PDFDocument.load(qdcgFilled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    const F = FORM_1116_FIELDS;
    expect(parseCents(qForm.getTextField(`f1116.${F.line1aTotal}`).getText())).toBe(BigInt(qf.foreignPassiveIncomeCents));
    expect(parseCents(qForm.getTextField(`f1116.${F.line3dColA}`).getText())).toBe(BigInt(qf.foreignPassiveIncomeCents));
    expect(parseCents(qForm.getTextField(`f1116.${F.line16Adjustments}`).getText())).toBe(
      BigInt(qf.adjustedForeignPassiveIncomeCents - qf.foreignPassiveIncomeCents),
    );
    expect(parseCents(qForm.getTextField(`f1116.${F.line17NetForeignIncome}`).getText())).toBe(BigInt(qf.netForeignPassiveIncomeCents));
    expect(parseCents(qForm.getTextField(`f1116.${F.line18WorldwideTaxableIncome}`).getText())).toBe(
      BigInt(qf.adjustedWorldwideTaxableIncomeCents),
    );
    expect(parseCents(qForm.getTextField(`f1116.${F.line35ForeignTaxCredit}`).getText())).toBe(BigInt(qf.allowedCreditCents));
    expect(qdcgFilled.manualSteps.some((s) => s.code === "FORM_1116_CARRYOVER_RECORDS")).toBe(true);

    const directInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 85_000_00, box2FedWithheldCents: 14_000_00 }],
      form1099Divs: [{ id: "d", payer: "SmallIntl", box1aOrdinaryDividendsCents: 2_000_00, box7ForeignTaxPaidCents: 200_00 }],
    };
    const directFilled = await fillOfficialIrsForms(directInput, calculateReturn(directInput), templates);
    expect(directFilled.attachedForms).not.toContain("f1116");

    const parsedQdcg = TaxReturnInputSchema.parse(qdcgInput);
    const divergedResult = {
      ...qdcgResult,
      federal: { ...qdcgResult.federal, foreignTaxCreditCents: qdcgResult.federal.foreignTaxCreditCents + 100 },
    };
    const divergedFields = mapForm1116Fields(parsedQdcg, divergedResult);
    expect(divergedFields.divergence?.code).toBe("FORM_1116_RECONCILIATION_MISMATCH");
    const divergedPlan = planSupportingForms(qdcgInput, divergedResult, templates);
    expect(divergedPlan.attached.has("f1116")).toBe(false);
  }, 60_000);

  it.concurrent.each(ROUNDING_MODES)(
    "fills Form 8582 for scalar phase-out (%s) and clears FORM_8582_REQUIRED when attached",
    async (roundingMode) => {
      const scalarInput: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode,
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 120_000_49, box2FedWithheldCents: 22_000_00 }],
        scheduleEOrdinaryIncomeCents: -22_000_50,
        priorYearSuspendedPassiveLossCents: 6_000_49,
        scheduleEActiveRentalParticipation: true,
      };
      const scalarResult = calculateReturn(scalarInput);
      expect(scalarResult.federal.passiveLossDisallowedCents).toBeGreaterThan(0);

      const packet = await generateValidatedFilingPacket(scalarResult, { input: scalarInput, officialTemplates: templates });
      expect(packet.attachedForms).toContain("f8582");
      expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);

      const form = (await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      const F = FORM_8582_FIELDS;
      const l1b = parseCents(form.getTextField(`f8582.${F.line1bActiveLoss}`).getText());
      const l1c = parseCents(form.getTextField(`f8582.${F.line1cActivePriorLoss}`).getText());
      const l1d = parseCents(form.getTextField(`f8582.${F.line1dActiveNet}`).getText());
      const l5 = parseCents(form.getTextField(`f8582.${F.line5MagiLimit}`).getText());
      const l6 = parseCents(form.getTextField(`f8582.${F.line6Magi}`).getText());
      const l7 = parseCents(form.getTextField(`f8582.${F.line7MagiExcess}`).getText());
      const l9 = parseCents(form.getTextField(`f8582.${F.line9SpecialAllowance}`).getText());
      const l11 = parseCents(form.getTextField(`f8582.${F.line11TotalLossesAllowed}`).getText());

      expect(l1d).toBe(-(l1b + l1c));
      expect(l5).toBe(15_000_000n);
      expect(l7).toBe(l5 - l6);
      expect(l9).toBe(BigInt(scalarResult.federal.passiveLossAllowedCents));
      expect(l11).toBe(BigInt(scalarResult.federal.passiveLossAllowedCents));
      expect(l1b + l1c - l11).toBe(BigInt(scalarResult.federal.passiveLossDisallowedCents));

      expect(packetReadiness(scalarInput, scalarResult, packet).manualSteps.some((s) => s.code === "FORM_8582_REQUIRED")).toBe(false);

      const { f8582: _omit8582, ...withoutF8582 } = templates;
      const missingPacket = await generateValidatedFilingPacket(scalarResult, { input: scalarInput, officialTemplates: withoutF8582 });
      expect(missingPacket.attachedForms).not.toContain("f8582");
      expect(packetReadiness(scalarInput, scalarResult, missingPacket).manualSteps.some((s) => s.code === "FORM_8582_REQUIRED")).toBe(true);
    },
    60_000,
  );

  it.concurrent("fills Form 8582 for multi-activity disposition and skips exempt rentals", async () => {
    const multiInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 130_000_00, box2FedWithheldCents: 18_000_00 }],
      passiveActivities: [
        {
          id: "r1",
          name: "Oak St Rental",
          currentIncomeOrLossCents: -18_000_00,
          priorSuspendedLossCents: 4_000_00,
          activeRentalParticipation: true,
        },
        {
          id: "lp1",
          name: "Limited Partnership",
          currentIncomeOrLossCents: -7_000_00,
          priorSuspendedLossCents: 3_000_00,
          activeRentalParticipation: false,
        },
        {
          id: "sold",
          name: "Disposed Duplex",
          currentIncomeOrLossCents: -5_000_00,
          priorSuspendedLossCents: 8_000_00,
          activeRentalParticipation: true,
          disposedInFull: true,
        },
      ],
    };
    const multiResult = calculateReturn(multiInput);
    const multiFilled = await fillOfficialIrsForms(multiInput, multiResult, templates);
    expect(multiFilled.attachedForms).toContain("f8582");
    const mForm = (await PDFDocument.load(multiFilled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    const F = FORM_8582_FIELDS;
    expect(mForm.getTextField(`f8582.${form8582PartFourRow(0).name}`).getText()).toBe("Oak St Rental");
    expect(mForm.getTextField(`f8582.${form8582PartFiveRow(0).name}`).getText()).toBe("Limited Partnership");
    expect(parseCents(mForm.getTextField(`f8582.${F.line1dActiveNet}`).getText())).toBe(-2_200_000n);
    expect(parseCents(mForm.getTextField(`f8582.${F.line2dOtherNet}`).getText())).toBe(-1_000_000n);
    expect(parseCents(mForm.getTextField(`f8582.${F.line6Magi}`).getText())).toBe(11_700_000n);
    expect(parseCents(mForm.getTextField(`f8582.${F.line9SpecialAllowance}`).getText())).toBe(1_650_000n);
    expect(parseCents(mForm.getTextField(`f8582.${F.line11TotalLossesAllowed}`).getText())).toBe(1_650_000n);
    expect(BigInt(multiResult.federal.passiveLossAllowedCents)).toBe(2_950_000n);
    expect(BigInt(multiResult.federal.passiveLossDisallowedCents)).toBe(1_550_000n);

    const exemptRentalInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 80_000_00, box2FedWithheldCents: 10_000_00 }],
      scheduleEOrdinaryIncomeCents: -10_000_00,
      scheduleEActiveRentalParticipation: true,
    };
    const exemptFilled = await fillOfficialIrsForms(exemptRentalInput, calculateReturn(exemptRentalInput), templates);
    expect(exemptFilled.attachedForms).not.toContain("f8582");
  }, 60_000);

  it.concurrent.each(ROUNDING_MODES)(
    "triggers Form 2210 and checks Part II Box E (%s) when filing status switches joint/separate",
    async (roundingMode) => {
      const boxEInput: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "mfs",
        roundingMode,
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 120_000_49, box2FedWithheldCents: 14_000_00 }],
        form2210: {
          priorYearFilingStatus: "mfj",
          priorYearTaxCents: 26_000_00,
          priorYearAgiCents: 140_000_00,
          priorYearJointTaxAllocationRatio: 0.5,
        },
      };
      const result = calculateReturn(boxEInput);
      expect(result.federal.form2210!.boxETriggered).toBe(true);
      expect(result.federal.form2210!.deMinimisExempt).toBe(false);

      const packet = await generateValidatedFilingPacket(result, { input: boxEInput, officialTemplates: templates });
      expect(packet.attachedForms).toContain("f2210");
      expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);

      const form = (await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      const F = FORM_2210_FIELDS;
      expect(form.getCheckBox(`f2210.${F.boxE}`).isChecked()).toBe(true);
      expect(form.getCheckBox(`f2210.${F.boxC}`).isChecked()).toBe(false);
      expect(form.getCheckBox(`f2210.${F.boxD}`).isChecked()).toBe(false);
      expect(parseCents(form.getTextField(`f2210.${F.line8PriorYearThreshold}`).getText())).toBe(
        BigInt(result.federal.form2210!.priorYearThresholdCents),
      );
      expect(parseCents(form.getTextField(`f2210.${F.line9RequiredAnnualPayment}`).getText())).toBe(
        BigInt(result.federal.form2210!.requiredAnnualPaymentCents),
      );

      const { f2210: _omit2210, ...withoutF2210 } = templates;
      const missingPacket = await generateValidatedFilingPacket(result, { input: boxEInput, officialTemplates: withoutF2210 });
      expect(missingPacket.attachedForms).not.toContain("f2210");
      expect(missingPacket.manualSteps.some((s) => s.code === "FORM_2210_REQUIRED")).toBe(true);
    },
    60_000,
  );

  it.concurrent("skips Form 2210 Box E attachment when de minimis exempt", async () => {
    const deMinimisBoxE: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfs",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 120_000_00, box2FedWithheldCents: 25_000_00 }],
      form2210: {
        priorYearFilingStatus: "mfj",
        priorYearTaxCents: 26_000_00,
        priorYearAgiCents: 140_000_00,
        priorYearJointTaxAllocationRatio: 0.5,
      },
    };
    const deMinimisResult = calculateReturn(deMinimisBoxE);
    expect(deMinimisResult.federal.form2210!.boxETriggered).toBe(true);
    expect(deMinimisResult.federal.form2210!.deMinimisExempt).toBe(true);
    const deMinimisFilled = await fillOfficialIrsForms(deMinimisBoxE, deMinimisResult, templates);
    expect(deMinimisFilled.attachedForms).not.toContain("f2210");
  }, 60_000);

  it("reconciles Form 5329, Form 1116, Form 8582, and Form 2210 Box E across randomized inputs", () => {
    runProperty({
      name: "Form 5329, 1116, 8582, and 2210 Box E reconciliation",
      runs: 120,
      baseSeed: 85_820,
      generate: (rng: SeededRng): TaxReturnInputDraft => {
        const filingStatus = rng.pick(["single", "mfj", "hoh", "mfs"] as const);
        const wages = rng.int(50_000_00, 320_000_00);
        const foreignDiv = rng.int(2_000_00, 45_000_00);
        const foreignQual = rng.int(0, foreignDiv);
        return {
          taxYear: 2025,
          filingStatus,
          roundingMode: rng.pick(ROUNDING_MODES),
          state: "none",
          federalDependentCredits: {
            primaryTin: "work_ssn",
            ...(filingStatus === "mfj" ? { spouseTin: "work_ssn" as const } : {}),
            specialSituations: false,
            dependents: [],
          },
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: rng.int(5_000_00, 50_000_00) }],
          form1099Divs: rng.bool(0.6)
            ? [
                {
                  id: "d",
                  payer: "Fund",
                  box1aOrdinaryDividendsCents: foreignDiv,
                  box1bQualifiedDividendsCents: foreignQual,
                  box7ForeignTaxPaidCents: rng.int(400_00, 6_000_00),
                  foreignPassiveIncomeCents: foreignDiv,
                  ...(rng.bool(0.5) ? { foreignQualifiedDividendsAndLtcgCents: foreignQual } : {}),
                },
              ]
            : [],
          form1099Rs: rng.bool(0.5)
            ? [
                {
                  id: "r",
                  owner: "primary",
                  payer: "Plan",
                  box1GrossDistributionCents: rng.int(1_000_00, 15_000_00),
                  box7DistributionCode: rng.pick(["1", "S"] as const),
                  earlyDistributionException: rng.bool(0.25),
                },
              ]
            : [],
          hsa: rng.bool(0.5)
            ? {
                coverage: "self",
                eligibleMonths: rng.pick([6, 12] as const),
                directContributionsCents: rng.int(1_000_00, 6_000_00),
                priorYearExcessHsaCents: rng.bool(0.5) ? rng.int(100_00, 2_000_00) : 0,
                yearEndAccountValueCents: rng.int(500_00, 8_000_00),
              }
            : undefined,
          scheduleEOrdinaryIncomeCents: rng.bool(0.6) ? -rng.int(5_000_00, 40_000_00) : 0,
          priorYearSuspendedPassiveLossCents: rng.bool(0.4) ? rng.int(500_00, 10_000_00) : 0,
          scheduleEActiveRentalParticipation: rng.bool(0.75),
          scheduleEMfsLivedApartAllYear: filingStatus === "mfs" && rng.bool(0.5),
          form2210: rng.bool(0.5)
            ? {
                priorYearFilingStatus: filingStatus === "mfj" ? "single" : "mfj",
                priorYearTaxCents: rng.int(2_000_00, 30_000_00),
                priorYearAgiCents: rng.int(60_000_00, 180_000_00),
                priorYearJointTaxAllocationRatio: 0.5,
              }
            : undefined,
        };
      },
      check: (input) => {
        const result = calculateReturn(input);
        const plan = planSupportingForms(input, result, templates);
        for (const entry of plan.attach) {
          expect(entry.values.divergence).toBeUndefined();
        }
        const readiness = packetReadiness(input, result, { attachedForms: [...plan.attached], manualSteps: plan.manualSteps });
        const codes = readiness.manualSteps.map((s) => s.code);
        if (plan.attached.has("f1116")) expect(codes).not.toContain("FORM_1116_ATTACHMENT_REQUIRED");
        if (plan.attached.has("f8582")) expect(codes).not.toContain("FORM_8582_REQUIRED");
        if (plan.attached.has("f5329")) expect(codes).not.toContain("FORM_5329_PART_VII_HSA");
        const f1116 = plan.attach.find((a) => a.key === "f1116")?.values;
        if (f1116) {
          expect(parseCents(f1116.text[FORM_1116_FIELDS.line35ForeignTaxCredit])).toBe(BigInt(result.federal.foreignTaxCreditCents));
        }
        const f8582 = plan.attach.find((a) => a.key === "f8582")?.values;
        if (f8582 && parseCents(f8582.text[FORM_8582_FIELDS.line3CombinedNet]) < 0n) {
          const totalLoss =
            parseCents(f8582.text[FORM_8582_FIELDS.line1bActiveLoss]) +
            parseCents(f8582.text[FORM_8582_FIELDS.line1cActivePriorLoss]) +
            parseCents(f8582.text[FORM_8582_FIELDS.line2bOtherLoss]) +
            parseCents(f8582.text[FORM_8582_FIELDS.line2cOtherPriorLoss]);
          const allowed = parseCents(f8582.text[FORM_8582_FIELDS.line11TotalLossesAllowed]);
          expect(totalLoss - allowed).toBe(BigInt(result.federal.passiveLossDisallowedCents));
        }
        const f2210 = plan.attach.find((a) => a.key === "f2210")?.values;
        if (f2210 && result.federal.form2210) {
          expect(f2210.checkboxes[FORM_2210_FIELDS.boxE]).toBe(
            !result.federal.form2210.deMinimisExempt && result.federal.form2210.boxETriggered,
          );
        }
      },
    });
  });
});

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsFormKey, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { form2210Triggered } from "../../src/export/federal/f2210-fields.js";
import {
  FORM_1040_FIELDS,
  FORM_2210_FIELDS,
  FORM_8889_FIELDS,
  SCHEDULE_1_FIELDS,
  SCHEDULE_2_FIELDS,
} from "../../src/export/federal/irs-field-maps.js";
import { SUPPORTING_FORM_KEYS } from "../../src/export/federal/supporting-forms.js";
import { buildFilingTransferSheet, generateValidatedFilingPacket, packetReadiness } from "../../src/export/filing-pack.js";
import { ExportReconciliationError, reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const REQUIRED_KEYS: readonly OfficialIrsFormKey[] = ["f1040", "f1040sb", "f1040sd", "f8949", "f1040s1", "f1040s2", "f2210", "f8889"];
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
  const cents = BigInt(whole) * 100n + BigInt(`${frac}00`.slice(0, 2));
  return neg ? -cents : cents;
}

describe.skipIf(!HAS_TEMPLATES)("Form 2210 and Form 8889 official 2025 AcroForm PDF export", () => {
  let templates: OfficialIrsTemplates;
  beforeAll(() => {
    templates = loadTemplates();
  });

  it("attaches Form 2210 and populates Form 1040 line 38 for plain Part III penalties, respects letIrsCalculatePenalty, fills Box C and Box D when they reduce penalty, and emits manual steps when template is missing", async () => {
    const plainPenaltyInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 110_000_49, box2FedWithheldCents: 2_000_00 }],
      form2210: {
        priorYearTaxCents: 18_000_50,
        priorYearAgiCents: 160_000_00,
        penaltyTiming: {
          installmentDueDates: ["2025-04-15", "2025-06-16", "2025-09-15", "2026-01-15"],
          estimatedPayments: [{ date: "2025-09-15", amountCents: 1_500_50 }],
          ratePeriods: [{ startDate: "2025-04-01", annualRateBasisPoints: 700 }],
          asOfDate: "2026-04-15",
        },
      },
    };
    const plainResult = calculateReturn(plainPenaltyInput);
    const plainPacket = await generateValidatedFilingPacket(plainResult, { input: plainPenaltyInput, officialTemplates: templates });
    expect(plainPacket.attachedForms).toContain("f2210");
    expect(packetReadiness(plainPenaltyInput, plainResult, plainPacket).manualSteps.some((s) => s.code === "FORM_2210_DATED_PENALTY")).toBe(
      false,
    );
    const plainMerged = (await PDFDocument.load(plainPacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    const plainPenalty = plainResult.federal.form2210!.estimatedPenaltyCents!;
    expect(plainPenalty > 0).toBe(true);
    expect(parseCents(plainMerged.getTextField(`f2210.${FORM_2210_FIELDS.line19Penalty}`).getText())).toBe(BigInt(plainPenalty));
    expect(parseCents(plainMerged.getTextField(`f1040.${FORM_1040_FIELDS.line38EstimatedTaxPenalty}`).getText())).toBe(
      BigInt(plainPenalty),
    );
    expect(parseCents(plainMerged.getTextField(`f1040.${FORM_1040_FIELDS.line37AmountOwed}`).getText())).toBe(
      BigInt(Math.max(0, plainPenalty - plainResult.federal.refundOrOwedCents)),
    );

    const irsBilledInput: TaxReturnInputDraft = {
      ...plainPenaltyInput,
      form2210: { ...plainPenaltyInput.form2210!, letIrsCalculatePenalty: true },
    };
    const irsBilledResult = calculateReturn(irsBilledInput);
    const irsBilledPacket = await generateValidatedFilingPacket(irsBilledResult, { input: irsBilledInput, officialTemplates: templates });
    expect(irsBilledPacket.attachedForms).not.toContain("f2210");
    const irsBilledForm = (await PDFDocument.load(irsBilledPacket.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    expect(parseCents(irsBilledForm.getTextField(`f1040.${FORM_1040_FIELDS.line38EstimatedTaxPenalty}`).getText())).toBe(0n);

    for (const roundingMode of ROUNDING_MODES) {
      const input: TaxReturnInputDraft = {
        ...plainPenaltyInput,
        roundingMode,
        form2210: { ...plainPenaltyInput.form2210!, quarterlyWithholdingCents: [2_000_00, 0, 0, 0] },
      };
      const result = calculateReturn(input);
      const packet = await generateValidatedFilingPacket(result, { input, officialTemplates: templates });
      expect(packet.attachedForms).toContain("f2210");
      expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);
      const filled = await fillOfficialIrsForms(input, result, templates);
      const f2210Bytes = filled.forms.f2210;
      expect(f2210Bytes !== undefined).toBe(true);
      const standalone = (await PDFDocument.load(f2210Bytes!, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      const merged = (await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      const F = FORM_2210_FIELDS;
      const f22 = result.federal.form2210!;

      expect(parseCents(standalone.getTextField(F.line1TaxAfterCredits).getText())).toBe(
        parseCents(merged.getTextField(`f1040.${FORM_1040_FIELDS.line22TaxAfterCredits}`).getText()),
      );
      expect(parseCents(merged.getTextField(`f2210.${F.line4CurrentYearTax}`).getText())).toBe(BigInt(f22.currentYearTaxCents));
      expect(parseCents(merged.getTextField(`f2210.${F.line9RequiredAnnualPayment}`).getText())).toBe(
        BigInt(f22.requiredAnnualPaymentCents),
      );
      expect(merged.getCheckBox(`f2210.${F.nextYes}`).isChecked()).toBe(true);
      expect(merged.getCheckBox(`f2210.${F.nextNo}`).isChecked()).toBe(false);
      expect(merged.getCheckBox(`f2210.${F.boxC}`).isChecked()).toBe(false);
      expect(merged.getCheckBox(`f2210.${F.boxD}`).isChecked()).toBe(true);
      expect(parseCents(merged.getTextField(`f2210.${F.line19Penalty}`).getText())).toBe(BigInt(f22.estimatedPenaltyCents!));
      expect(parseCents(merged.getTextField(`f1040.${FORM_1040_FIELDS.line38EstimatedTaxPenalty}`).getText())).toBe(
        BigInt(f22.estimatedPenaltyCents!),
      );
      expect(parseCents(merged.getTextField(`f1040.${FORM_1040_FIELDS.line37AmountOwed}`).getText())).toBe(
        BigInt(Math.max(0, f22.estimatedPenaltyCents! - result.federal.refundOrOwedCents)),
      );
      for (let i = 0; i < 4; i++) {
        const inst = f22.installments![i]!;
        expect(parseCents(merged.getTextField(`f2210.${F.partThree.line10Required[i]!}`).getText())).toBe(BigInt(inst.requiredCents));
        expect(parseCents(merged.getTextField(`f2210.${F.partThree.line11Paid[i]!}`).getText())).toBe(BigInt(inst.paidCents));
        const l16 = parseCents(merged.getTextField(`f2210.${F.partThree.line16CarryoverShortfall[i]!}`).getText());
        const l17 = parseCents(merged.getTextField(`f2210.${F.partThree.line17Underpayment[i]!}`).getText());
        expect(l16 + l17).toBe(BigInt(inst.underpaymentCents));
      }
      const readiness = packetReadiness(input, result, packet);
      expect(readiness.manualSteps.some((s) => s.code === "FORM_2210_DATED_PENALTY")).toBe(false);
    }

    const aiInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 140_000_00, box2FedWithheldCents: 8_000_00 }],
      form1099Necs: [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 40_000_00 }],
      form2210: {
        priorYearTaxCents: 30_000_00,
        priorYearAgiCents: 170_000_00,
        quarterlyEstimatedPaymentsCents: [0, 0, 5_000_00, 12_000_00],
        quarterlyWithholdingCents: [2_000_00, 2_000_00, 2_000_00, 2_000_00],
        annualizedTaxCents: [4_000_00, 8_000_00, 18_000_00, 28_000_00],
      },
    };
    const aiResult = calculateReturn(aiInput);
    const aiFilled = await fillOfficialIrsForms(aiInput, aiResult, templates);
    const aiForm = (await PDFDocument.load(aiFilled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    expect(aiForm.getCheckBox(`f2210.${FORM_2210_FIELDS.boxC}`).isChecked()).toBe(true);
    expect(aiForm.getCheckBox(`f2210.${FORM_2210_FIELDS.boxD}`).isChecked()).toBe(false);
    for (let i = 0; i < 4; i++) {
      expect(parseCents(aiForm.getTextField(`f2210.${FORM_2210_FIELDS.scheduleAi.line27Installment[i]!}`).getText())).toBe(
        parseCents(aiForm.getTextField(`f2210.${FORM_2210_FIELDS.partThree.line10Required[i]!}`).getText()),
      );
    }

    const uselessBoxesInput: TaxReturnInputDraft = {
      ...aiInput,
      form2210: {
        priorYearTaxCents: 30_000_00,
        priorYearAgiCents: 170_000_00,
        quarterlyEstimatedPaymentsCents: [0, 0, 5_000_00, 12_000_00],
        quarterlyWithholdingCents: [0, 0, 0, 8_000_00],
        annualizedTaxCents: [100_000_00, 200_000_00, 300_000_00, 400_000_00],
      },
    };
    const uselessFilled = await fillOfficialIrsForms(uselessBoxesInput, calculateReturn(uselessBoxesInput), templates);
    expect(uselessFilled.attachedForms).not.toContain("f2210");

    const { f2210: _omitted, ...withoutF2210 } = templates;
    const missingTemplatePacket = await generateValidatedFilingPacket(aiResult, { input: aiInput, officialTemplates: withoutF2210 });
    expect(missingTemplatePacket.attachedForms).not.toContain("f2210");
    expect(missingTemplatePacket.manualSteps.some((s) => s.code === "FORM_2210_REQUIRED")).toBe(true);
    const missingPlainPacket = await generateValidatedFilingPacket(plainResult, {
      input: plainPenaltyInput,
      officialTemplates: withoutF2210,
    });
    expect(missingPlainPacket.attachedForms).not.toContain("f2210");
    expect(missingPlainPacket.manualSteps.some((s) => s.code === "FORM_2210_REQUIRED")).toBe(true);
    expect(
      packetReadiness(plainPenaltyInput, plainResult, missingPlainPacket).manualSteps.some((s) => s.code === "FORM_2210_DATED_PENALTY"),
    ).toBe(true);
  }, 30_000);

  it("fills single and MFJ two-spouse Form 8889 copies and reconciles with Schedule 1 and Schedule 2", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "p",
          owner: "primary",
          employer: "P",
          box1WagesCents: 90_000_00,
          box2FedWithheldCents: 12_000_00,
          box12: [{ code: "W", amountCents: 1_500_00 }],
        },
        {
          id: "s",
          owner: "spouse",
          employer: "S",
          box1WagesCents: 70_000_00,
          box2FedWithheldCents: 9_000_00,
          box12: [{ code: "W", amountCents: 1_000_00 }],
        },
      ],
      hsa: {
        coverage: "family",
        eligibleMonths: 12,
        age55OrOlder: true,
        directContributionsCents: 2_000_00,
        priorYearExcessHsaCents: 300_00,
        spouseCoverage: "family",
        spouseEligibleMonths: 12,
        spouseAge55OrOlder: true,
        spouseDirectContributionsCents: 1_800_00,
        primaryFamilyLimitCents: 5_000_00,
      },
      form1099SAs: [
        { owner: "primary", box1GrossDistributionCents: 1_400_00, rolloverCents: 200_00, qualifiedMedicalExpensesCents: 500_00 },
        { owner: "spouse", box1GrossDistributionCents: 900_00, qualifiedMedicalExpensesCents: 400_00, additionalTaxException: true },
      ],
    };
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, templates);
    expect(filled.attachedForms).toEqual(["f1040s1", "f1040s2", "f8889"]);
    expect(filled.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);

    const standalone = await PDFDocument.load(filled.forms.f8889!, { parseSpeed: ParseSpeeds.Fastest });
    expect(standalone.getPageCount()).toBe(2);
    const merged = (await PDFDocument.load(filled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
    const F = FORM_8889_FIELDS;
    const hsa = result.federal.hsa!;

    expect(merged.getCheckBox(`f8889.${F.line1Family}`).isChecked()).toBe(true);
    expect(merged.getCheckBox(`f8889.${F.line1SelfOnly}`).isChecked()).toBe(false);
    expect(parseCents(merged.getTextField(`f8889.${F.line6DividedLimit}`).getText())).toBe(500_000n);
    expect(parseCents(merged.getTextField(`f8889.${F.line7CatchUp}`).getText())).toBe(100_000n);
    expect(parseCents(merged.getTextField(`f8889.${F.line8TotalLimit}`).getText())).toBe(BigInt(hsa.primary.annualLimitCents));
    expect(parseCents(merged.getTextField(`f8889.${F.line13Deduction}`).getText())).toBe(BigInt(hsa.primary.deductionCents));
    expect(parseCents(merged.getTextField(`f8889.${F.line14bExcludedDistributions}`).getText())).toBe(20_000n);
    expect(parseCents(merged.getTextField(`f8889.${F.line16TaxableDistributions}`).getText())).toBe(
      BigInt(hsa.primary.taxableDistributionCents),
    );

    expect(parseCents(merged.getTextField(`f8889_spouse.${F.line6DividedLimit}`).getText())).toBe(355_000n);
    expect(parseCents(merged.getTextField(`f8889_spouse.${F.line7CatchUp}`).getText())).toBe(100_000n);
    expect(parseCents(merged.getTextField(`f8889_spouse.${F.line13Deduction}`).getText())).toBe(BigInt(hsa.spouse!.deductionCents));
    expect(merged.getCheckBox(`f8889_spouse.${F.line17aException}`).isChecked()).toBe(true);
    expect(parseCents(merged.getTextField(`f8889_spouse.${F.line17bAdditionalTax}`).getText())).toBe(0n);

    expect(parseCents(merged.getTextField(`f1040s1.${SCHEDULE_1_FIELDS.line13HsaDeduction}`).getText())).toBe(BigInt(hsa.deductionCents));
    expect(parseCents(merged.getTextField(`f1040s1.${SCHEDULE_1_FIELDS.line8fForm8889}`).getText())).toBe(
      BigInt(hsa.primary.taxableDistributionCents + hsa.spouse!.taxableDistributionCents),
    );
    expect(parseCents(merged.getTextField(`f1040s2.${SCHEDULE_2_FIELDS.line17cHsaDistributionTax}`).getText())).toBe(
      BigInt(hsa.primary.distributionAdditionalTaxCents + hsa.spouse!.distributionAdditionalTaxCents),
    );
    const readiness = packetReadiness(input, result, filled);
    expect(readiness.manualSteps.some((s) => s.code === "FORM_8889_HSA_DETAILS")).toBe(false);
    expect(readiness.manualSteps.some((s) => s.code === "FORM_8889_SPOUSE_IDENTITY")).toBe(true);

    for (const [coverage, spouseCoverage] of [
      ["family", "self"],
      ["self", "family"],
    ] as const) {
      const mixedInput: TaxReturnInputDraft = {
        ...input,
        form1099SAs: [],
        hsa: {
          coverage,
          eligibleMonths: 12,
          directContributionsCents: 2_000_00,
          spouseCoverage,
          spouseEligibleMonths: 12,
          spouseDirectContributionsCents: 1_800_00,
        },
      };
      const mixedFilled = await fillOfficialIrsForms(mixedInput, calculateReturn(mixedInput), templates);
      const mixedForm = (await PDFDocument.load(mixedFilled.pdf, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      expect(mixedForm.getCheckBox(`f8889.${F.line1Family}`).isChecked()).toBe(true);
      expect(mixedForm.getCheckBox(`f8889.${F.line1SelfOnly}`).isChecked()).toBe(false);
      expect(mixedForm.getCheckBox(`f8889_spouse.${F.line1Family}`).isChecked()).toBe(true);
      expect(mixedForm.getCheckBox(`f8889_spouse.${F.line1SelfOnly}`).isChecked()).toBe(false);
    }
  }, 30_000);

  it("skips Form 2210 when de minimis exempt or withholding meets safe harbor", async () => {
    runProperty({
      name: "Form 2210 trigger boundary",
      runs: 60,
      baseSeed: 55_000,
      generate: (rng: SeededRng): TaxReturnInputDraft => ({
        taxYear: 2025,
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "E",
            box1WagesCents: rng.int(40_000_00, 140_000_00),
            box2FedWithheldCents: rng.int(0, 30_000_00),
          },
        ],
        form2210: { priorYearTaxCents: rng.int(2_000_00, 25_000_00), priorYearAgiCents: 100_000_00 },
      }),
      check: (input) => {
        const result = calculateReturn(input);
        const f22 = result.federal.form2210!;
        const coveredByWithholding = f22.deMinimisExempt || result.federal.totalWithheldCents >= f22.requiredAnnualPaymentCents;
        expect(SUPPORTING_FORM_KEYS.includes("f2210")).toBe(true);
        if (coveredByWithholding) {
          expect(f22.safeHarborMet).toBe(true);
        }
      },
    });
    const exemptInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 60_000_00, box2FedWithheldCents: 4_500_00 }],
      form2210: { priorYearTaxCents: 4_000_00, priorYearAgiCents: 60_000_00 },
    };
    const filled = await fillOfficialIrsForms(exemptInput, calculateReturn(exemptInput), templates);
    expect(filled.attachedForms).toEqual([]);
  });

  it("maps and reconciles Form 1040 line 38, line 37, transfer sheet, and Form 2210 attachment across all five filing statuses and rounding modes", () => {
    const statuses = ["single", "mfj", "mfs", "hoh", "qss"] as const;
    runProperty({
      name: "Form 1040 line 38 and Form 2210 attachment oracle",
      runs: 50,
      baseSeed: 55_400,
      generate: (rng: SeededRng) => ({
        status: statuses[rng.int(0, statuses.length - 1)]!,
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(120_000, 260_000) * 100 + rng.int(0, 99),
        withheldCents: rng.int(0, 3_000) * 100 + rng.int(0, 99),
        latePaymentCents: rng.int(0, 2_000) * 100 + rng.int(0, 99),
        letIrsCalculatePenalty: rng.bool(),
      }),
      check: ({ status, roundingMode, wagesCents, withheldCents, latePaymentCents, letIrsCalculatePenalty }) => {
        const input: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: status === "qss" ? "mfj" : status,
          qualifyingSurvivingSpouse: status === "qss" ? true : undefined,
          spouseItemizes: status === "mfs" ? false : undefined,
          roundingMode,
          state: "none",
          federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: withheldCents }],
          form2210: {
            priorYearTaxCents: 60_000_00,
            priorYearAgiCents: 200_000_00,
            letIrsCalculatePenalty: letIrsCalculatePenalty ? true : undefined,
            penaltyTiming: {
              estimatedPayments: latePaymentCents > 0 ? [{ date: "2026-01-10", amountCents: latePaymentCents }] : [],
              asOfDate: "2026-04-15",
            },
          },
        };
        const result = calculateReturn(input);
        const penalty = result.federal.form2210?.estimatedPenaltyCents ?? 0;
        expect(penalty > 0).toBe(true);
        const expectedTriggered = !letIrsCalculatePenalty;
        expect(form2210Triggered(input as Parameters<typeof form2210Triggered>[0], result)).toBe(expectedTriggered);

        const mapped = mapForm1040Fields(input, result, expectedTriggered ? new Set(["f2210"]) : new Set());
        const expectedOwed = Math.max(
          0,
          result.federal.totalTaxCents - result.federal.totalPaymentsCents + (letIrsCalculatePenalty ? 0 : penalty),
        );
        expect(parseCents(mapped.text[FORM_1040_FIELDS.line37AmountOwed])).toBe(BigInt(expectedOwed));
        expect(parseCents(mapped.text[FORM_1040_FIELDS.line38EstimatedTaxPenalty])).toBe(letIrsCalculatePenalty ? 0n : BigInt(penalty));

        const sheet = buildFilingTransferSheet(result);
        const line38Row = sheet.find((row) => row.form === "Form 1040" && row.line === "38");
        expect(line38Row?.amountCents).toBe(letIrsCalculatePenalty ? undefined : penalty);

        reconcileOfficialPdfFields(input, result, { form1040: mapped, transferSheet: sheet });

        const tampered = {
          ...mapped,
          text: {
            ...mapped.text,
            [FORM_1040_FIELDS.line38EstimatedTaxPenalty]: letIrsCalculatePenalty ? "100" : String(Math.round(penalty / 100) + 1),
          },
        };
        expect(() => reconcileOfficialPdfFields(input, result, { form1040: tampered })).toThrow(ExportReconciliationError);
      },
    });
  });
});

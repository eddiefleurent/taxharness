import { describe, expect, it } from "vitest";
import { parseFiledDollarCents } from "../../src/export/acroform-to-filed-packet.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule12026Fields, SCHEDULE_1_2026_FIELDS } from "../../src/export/federal/f1040s1-fields-2026.js";
import { mapSchedule2Fields, SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapSchedule22026Fields, SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { mapSchedule3Fields, SCHEDULE_3_FIELDS } from "../../src/export/federal/f1040s3-fields.js";
import { mapSchedule32026Fields, SCHEDULE_3_2026_FIELDS } from "../../src/export/federal/f1040s3-fields-2026.js";
import type { FormFieldValues } from "../../src/export/field-format.js";
import { ExportReconciliationError, reconcileTransferSheet } from "../../src/export/reconcile/runtime-reconcile.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { reconcileTransferSheetAgainstSchedules } from "../../src/export/reconcile/runtime-reconcile-transfer-schedules.js";
import { buildFilingTransferSheet, type FilingLine } from "../../src/export/transfer-sheet.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty } from "../helpers/property-harness.js";

const parsed = (text: Record<string, string>, field: string): number => {
  const raw = text[field];
  return raw === undefined ? 0 : (parseFiledDollarCents(raw) ?? 0);
};

const rowCents = (sheet: readonly FilingLine[], form: string, line: string): number =>
  sheet.find((row) => row.form === form && row.line === line)?.amountCents ?? 0;

const hasRow = (sheet: readonly FilingLine[], form: string, line: string): boolean =>
  sheet.some((row) => row.form === form && row.line === line);

describe("Transfer Sheet year-aware schedule parity and supporting breakdowns", () => {
  it("matches Schedule 1 AcroForm lines 8a, 8z, 16, 17, 20 and Part II sum to Form 1040 Line 10 for 2025 and 2026", () => {
    runProperty({
      name: "transfer-sheet-schedule1-parity",
      runs: 40,
      baseSeed: 2025_2026_1,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        wagesCents: rng.int(40_000, 70_000) * 100 + rng.int(0, 99),
        seProfitCents: rng.int(25_000, 50_000) * 100 + rng.int(0, 99),
        nolCarryCents: rng.int(4_000, 12_000) * 100,
        miscOtherCents: rng.int(500, 3_000) * 100 + rng.int(0, 99),
        sepCents: rng.int(1_500, 4_000) * 100,
        seHealthCents: rng.int(1_500, 4_000) * 100,
        iraCents: rng.int(1_000, 5_000) * 100,
      }),
      check: (c) => {
        const draft: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: "single",
          roundingMode: c.roundingMode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: c.wagesCents, box2FedWithheldCents: 10_000_00 }],
          scheduleCNetProfitCents: c.seProfitCents,
          form1099Miscs: [{ id: "m1", payer: "Misc", box3OtherIncomeCents: c.miscOtherCents }],
          nolCarryforward: { pre2018CarryforwardCents: 0, post2017CarryforwardCents: c.nolCarryCents },
          seRetirement: { planType: "sep_ira", owner: "primary", employerContributionCents: c.sepCents, employeeDeferralCents: 0 },
          seHealthInsurance: { owner: "primary", premiumsPaidCents: c.seHealthCents },
          iraDeduction: { primary: { traditionalContributionCents: c.iraCents, coveredByWorkplacePlan: false } },
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 2_000_00 },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const sheet = buildFilingTransferSheet(result);
        const s1 = c.taxYear === 2026 ? mapSchedule12026Fields(input, result) : mapSchedule1Fields(input, result);
        const F = c.taxYear === 2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS;

        expect(rowCents(sheet, "Form 1040", "Sch 1 L8a")).toBeLessThan(0);
        expect(Math.abs(rowCents(sheet, "Form 1040", "Sch 1 L8a"))).toBe(parsed(s1.text, F.line8aNetOperatingLoss));
        expect(rowCents(sheet, "Form 1040", "Sch 1 L8z")).toBe(parsed(s1.text, F.line8zOtherIncome));
        expect(rowCents(sheet, "Form 1040", "Sch 1 L13")).toBe(parsed(s1.text, F.line13HsaDeduction));
        expect(rowCents(sheet, "Form 1040", "Sch 1 L13")).toBe(rowCents(sheet, "Form 8889", "13 (Sch 1 L13)"));
        expect(rowCents(sheet, "Form 1040", "Sch 1 L16")).toBe(parsed(s1.text, F.line16SeRetirement));
        expect(rowCents(sheet, "Form 1040", "Sch 1 L17")).toBe(parsed(s1.text, F.line17SeHealthInsurance));
        expect(rowCents(sheet, "Form 1040", "Sch 1 L20")).toBe(parsed(s1.text, F.line20IraDeduction));
        expect(rowCents(sheet, "Form 1040", "10")).toBe(parsed(s1.text, F.line26Adjustments));

        const partTwoSum = sumSafeCents([
          rowCents(sheet, "Form 1040", "Sch 1 L11"),
          rowCents(sheet, "Form 1040", "Sch 1 L12"),
          rowCents(sheet, "Form 1040", "Sch 1 L13"),
          rowCents(sheet, "Form 1040", "Sch 1 L14"),
          rowCents(sheet, "Form 1040", "Sch 1 L15"),
          rowCents(sheet, "Form 1040", "Sch 1 L16"),
          rowCents(sheet, "Form 1040", "Sch 1 L17"),
          rowCents(sheet, "Form 1040", "Sch 1 L18"),
          rowCents(sheet, "Form 1040", "Sch 1 L20"),
          rowCents(sheet, "Form 1040", "Sch 1 L21"),
          rowCents(sheet, "Form 1040", "Sch 1 L24f"),
          rowCents(sheet, "Form 1040", "Sch 1 L24h"),
          rowCents(sheet, "Form 1040", "Sch 1 L24i"),
          rowCents(sheet, "Form 1040", "Sch 1 L24j"),
          rowCents(sheet, "Form 1040", "Sch 1 L24z"),
        ]);
        expect(partTwoSum).toBe(rowCents(sheet, "Form 1040", "10"));
        expect(() => reconcileTransferSheet(result, sheet, { f1040s1: s1 })).not.toThrow();

        const driftedS1 = { ...s1, text: { ...s1.text, [F.line16SeRetirement]: "1.00" } };
        expect(() => reconcileTransferSheet(result, sheet, { f1040s1: driftedS1 })).toThrow(ExportReconciliationError);
      },
    });
  });

  it("matches 2025 and 2026 Schedule 2 AcroForm mappers with year-specific line numbers and Form 1040 Line 23", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const roundingMode of ROUNDING_MODES) {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "MegaCorp",
              box1WagesCents: 220_000_00,
              box2FedWithheldCents: 50_000_00,
              box5MedicareWagesCents: 220_000_00,
              box6MedicareWithheldCents: 3_370_00,
              box12: [{ code: "A", amountCents: 180_00 }],
            },
          ],
          scheduleCNetProfitCents: 40_000_00,
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 35_000_00, box4FedWithheldCents: 0 }],
          form1099Rs: [
            {
              id: "r1",
              payer: "IRA",
              owner: "primary",
              iraSepSimple: true,
              box1GrossDistributionCents: 2_000_00,
              box2aTaxableAmountCents: 2_000_00,
              box4FedWithheldCents: 0,
              box7DistributionCode: "1",
            },
          ],
          form1099Qs: [
            {
              id: "q1",
              owner: "primary",
              accountType: "529",
              box1GrossDistributionCents: 5_000_00,
              box2EarningsCents: 1_500_00,
              box3BasisCents: 3_500_00,
              qualifiedEducationExpensesCents: 0,
            },
          ],
          form1099SAs: [
            {
              id: "sa1",
              owner: "primary",
              box1GrossDistributionCents: 1_000_00,
              qualifiedMedicalExpensesCents: 400_00,
              distributionCode: "1",
            },
          ],
          form4137: { employers: [{ employerName: "Cafe", cashTipsReceivedCents: 1_200_00, tipsReportedToEmployerCents: 200_00 }] },
          form8919: { employers: [{ employerName: "GigCo", reasonCode: "G", totalWagesCents: 3_000_00 }] },
          scheduleH: { cashWagesCents: 6_000_00, federalIncomeTaxWithheldCents: 200_00 },
          hsa: { coverage: "self", eligibleMonths: 12, directContributionsCents: 5_500_00, lastMonthRuleFailureCents: 800_00 },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const sheet = buildFilingTransferSheet(result);

        if (taxYear === 2026) {
          const s2 = mapSchedule22026Fields(input, result);
          const F = SCHEDULE_2_2026_FIELDS;
          expect(rowCents(sheet, "Form 1040", "Sch 2 L4")).toBe(parsed(s2.text, F.line4SelfEmploymentTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L5")).toBe(parsed(s2.text, F.line5AdditionalRetirementTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L6")).toBe(parsed(s2.text, F.line6NetInvestmentIncomeTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L11")).toBe(parsed(s2.text, F.line11AdditionalMedicareSeTax));
          expect(rowCents(sheet, "Form 8889", "17b (Sch 2 L13c)")).toBe(parsed(s2.text, F.line13cHsaDistributionTax));
          expect(rowCents(sheet, "Form 8889", "21 (Sch 2 L13d)")).toBe(parsed(s2.text, F.line13dHsaEligibilityTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L16a")).toBe(parsed(s2.text, F.line16aForm4137Tax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L16b")).toBe(parsed(s2.text, F.line16bForm8919Tax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L17a")).toBe(parsed(s2.text, F.line17aHouseholdEmploymentTaxes));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L17b")).toBe(parsed(s2.text, F.line17bAdditionalMedicareWageTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L17c")).toBe(parsed(s2.text, F.line17cUncollectedFicaTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L18")).toBe(parsed(s2.text, F.line18ExcessContributionsTax));
          expect(rowCents(sheet, "Form 1040", "23")).toBe(parsed(s2.text, F.line21TotalOtherTaxes));

          const sum2026 = sumSafeCents([
            rowCents(sheet, "Form 1040", "Sch 2 L4"),
            rowCents(sheet, "Form 1040", "Sch 2 L5"),
            rowCents(sheet, "Form 1040", "Sch 2 L6"),
            rowCents(sheet, "Form 1040", "Sch 2 L11"),
            rowCents(sheet, "Form 8889", "17b (Sch 2 L13c)"),
            rowCents(sheet, "Form 8889", "21 (Sch 2 L13d)"),
            rowCents(sheet, "Form 1040", "Sch 2 L16a"),
            rowCents(sheet, "Form 1040", "Sch 2 L16b"),
            rowCents(sheet, "Form 1040", "Sch 2 L17a"),
            rowCents(sheet, "Form 1040", "Sch 2 L17b"),
            rowCents(sheet, "Form 1040", "Sch 2 L17c"),
            rowCents(sheet, "Form 1040", "Sch 2 L18"),
          ]);
          expect(sum2026).toBe(rowCents(sheet, "Form 1040", "23"));
          expect(hasRow(sheet, "Form 1040", "Sch 2 L8")).toBe(false);
          expect(hasRow(sheet, "Form 1040", "Sch 2 L13")).toBe(false);
          expect(hasRow(sheet, "Form 8889", "17b (Sch 2 L17c)")).toBe(false);
          expect(hasRow(sheet, "Form 8889", "21 (Sch 2 L17d)")).toBe(false);
          expect(() => reconcileTransferSheet(result, sheet, { f1040s2: s2 })).not.toThrow();

          const stale2025Sheet: FilingLine[] = [
            ...sheet,
            { form: "Form 1040", line: "Sch 2 L8", label: "Stale 2025 label", amountCents: 100 },
          ];
          expect(() => reconcileTransferSheet(result, stale2025Sheet, { f1040s2: s2 })).toThrow(ExportReconciliationError);

          const driftedS2 = { ...s2, text: { ...s2.text, [F.line17aHouseholdEmploymentTaxes]: "1.00" } };
          expect(() => reconcileTransferSheet(result, sheet, { f1040s2: driftedS2 })).toThrow(ExportReconciliationError);
        } else {
          const s2 = mapSchedule2Fields(input, result);
          const F = SCHEDULE_2_FIELDS;
          expect(rowCents(sheet, "Form 1040", "Sch 2 L4")).toBe(parsed(s2.text, F.line4SelfEmploymentTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L5")).toBe(parsed(s2.text, F.line5Form4137Tax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L6")).toBe(parsed(s2.text, F.line6Form8919Tax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L8")).toBe(parsed(s2.text, F.line8AdditionalRetirementTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L9")).toBe(parsed(s2.text, F.line9HouseholdEmploymentTaxes));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L11")).toBe(parsed(s2.text, F.line11AdditionalMedicareTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L12")).toBe(parsed(s2.text, F.line12NetInvestmentIncomeTax));
          expect(rowCents(sheet, "Form 1040", "Sch 2 L13")).toBe(parsed(s2.text, F.line13UncollectedFicaTax));
          expect(rowCents(sheet, "Form 8889", "17b (Sch 2 L17c)")).toBe(parsed(s2.text, F.line17cHsaDistributionTax));
          expect(rowCents(sheet, "Form 8889", "21 (Sch 2 L17d)")).toBe(parsed(s2.text, F.line17dHsaEligibilityTax));
          expect(rowCents(sheet, "Form 1040", "23")).toBe(parsed(s2.text, F.line21TotalOtherTaxes));

          const sum2025 = sumSafeCents([
            rowCents(sheet, "Form 1040", "Sch 2 L4"),
            rowCents(sheet, "Form 1040", "Sch 2 L5"),
            rowCents(sheet, "Form 1040", "Sch 2 L6"),
            rowCents(sheet, "Form 1040", "Sch 2 L8"),
            rowCents(sheet, "Form 1040", "Sch 2 L9"),
            rowCents(sheet, "Form 1040", "Sch 2 L11"),
            rowCents(sheet, "Form 1040", "Sch 2 L12"),
            rowCents(sheet, "Form 1040", "Sch 2 L13"),
            rowCents(sheet, "Form 8889", "17b (Sch 2 L17c)"),
            rowCents(sheet, "Form 8889", "21 (Sch 2 L17d)"),
          ]);
          expect(sum2025).toBe(rowCents(sheet, "Form 1040", "23"));
          expect(() => reconcileTransferSheet(result, sheet, { f1040s2: s2 })).not.toThrow();

          const driftedS2 = { ...s2, text: { ...s2.text, [F.line8AdditionalRetirementTax]: "1.00" } };
          expect(() => reconcileTransferSheet(result, sheet, { f1040s2: driftedS2 })).toThrow(ExportReconciliationError);
        }
      }
    }
  });

  it("matches Schedule 3 Lines 5a, 5b, 6g, and 11 against official Schedule 3 mappers for 2025 and 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const roundingMode of ROUNDING_MODES) {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode,
          state: "none",
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Co1",
              box1WagesCents: 130_000_00,
              box2FedWithheldCents: 20_000_00,
              socialSecurityTaxWithheldCents: 8_060_00,
            },
            {
              id: "w2",
              owner: "primary",
              employer: "Co2",
              box1WagesCents: 90_000_00,
              box2FedWithheldCents: 15_000_00,
              socialSecurityTaxWithheldCents: 5_580_00,
            },
          ],
          form5695:
            taxYear === 2025
              ? { solarElectricCostCents: 10_000_00, insulationAndAirSealingCostCents: 2_000_00 }
              : { priorYearCarryforwardCents: 3_000_00 },
          form8396: { mortgageInterestPaidCents: 10_000_00, certificateCreditRatePercent: 20 },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const sheet = buildFilingTransferSheet(result);
        const s3 = taxYear === 2026 ? mapSchedule32026Fields(input, result) : mapSchedule3Fields(input, result);
        const F = taxYear === 2026 ? SCHEDULE_3_2026_FIELDS : SCHEDULE_3_FIELDS;

        expect(rowCents(sheet, "Form 1040", "Sch 3 L5a")).toBe(parsed(s3.text, F.line5aResidentialCleanEnergyCredit));
        expect(rowCents(sheet, "Form 1040", "Sch 3 L5a")).toBeGreaterThan(0);
        if (taxYear === 2025) {
          expect(rowCents(sheet, "Form 1040", "Sch 3 L5b")).toBe(
            parsed(s3.text, SCHEDULE_3_FIELDS.line5bEnergyEfficientHomeImprovementCredit),
          );
          expect(rowCents(sheet, "Form 1040", "Sch 3 L5b")).toBeGreaterThan(0);
        } else {
          expect(hasRow(sheet, "Form 1040", "Sch 3 L5b")).toBe(false);
        }
        expect(rowCents(sheet, "Form 1040", "Sch 3 L6g")).toBe(parsed(s3.text, F.line6gMortgageInterestCredit));
        expect(rowCents(sheet, "Form 1040", "Sch 3 L6g")).toBeGreaterThan(0);
        expect(rowCents(sheet, "Form 1040", "Sch 3 L11")).toBe(parsed(s3.text, F.line11ExcessSocialSecurity));
        expect(rowCents(sheet, "Form 1040", "Sch 3 L11")).toBeGreaterThan(0);
        expect(rowCents(sheet, "Form 1040", "20")).toBe(parsed(s3.text, F.line8NonrefundableCredits));
        expect(rowCents(sheet, "Form 1040", "31")).toBe(parsed(s3.text, F.line15OtherPayments));
        expect(() => reconcileTransferSheet(result, sheet, { f1040s3: s3 })).not.toThrow();

        const driftedS3 = { ...s3, text: { ...s3.text, [F.line11ExcessSocialSecurity]: "1.00" } };
        expect(() => reconcileTransferSheet(result, sheet, { f1040s3: driftedS3 })).toThrow(ExportReconciliationError);
      }
    }
  });

  it("reconciles Schedule 1 line 18 from the federal result across filing statuses and spouse-owned 1099-INT penalties", () => {
    runProperty({
      name: "transfer-sheet-schedule1-line18-owner-scope",
      runs: 48,
      baseSeed: 2025_2026_18,
      generate: (rng) => ({
        taxYear: rng.pick([2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfs", "hoh", "mfj"] as const),
        roundingMode: rng.pick(ROUNDING_MODES),
        primaryPenaltyCents: rng.bool(0.8) ? rng.int(1, 5000) * 100 + rng.int(0, 99) : 0,
        spousePenaltyCents: rng.bool(0.8) ? rng.int(1, 5000) * 100 + rng.int(0, 99) : 0,
        wagesCents: rng.int(50_000, 90_000) * 100,
      }),
      check: (c) => {
        const draft: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: c.filingStatus,
          roundingMode: c.roundingMode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: c.wagesCents, box2FedWithheldCents: 0 }],
          form1099Ints: [
            {
              id: "p1",
              payer: "Primary Bank",
              owner: "primary",
              box1InterestCents: 5_000,
              box2EarlyWithdrawalPenaltyCents: c.primaryPenaltyCents,
            },
            {
              id: "s1",
              payer: "Spouse Bank",
              owner: "spouse",
              box1InterestCents: 7_000,
              box2EarlyWithdrawalPenaltyCents: c.spousePenaltyCents,
            },
          ],
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const unrounded = c.filingStatus === "mfj" ? c.primaryPenaltyCents + c.spousePenaltyCents : c.primaryPenaltyCents;
        const expected = c.roundingMode === "wholeDollar" ? Math.floor((unrounded + 50) / 100) * 100 : unrounded;
        expect(result.federal.earlyWithdrawalPenaltyCents).toBe(expected);
        const sheet = buildFilingTransferSheet(result);
        const s1 = c.taxYear === 2026 ? mapSchedule12026Fields(input, result) : mapSchedule1Fields(input, result);
        const F = c.taxYear === 2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS;
        expect(rowCents(sheet, "Form 1040", "Sch 1 L18")).toBe(expected);
        expect(parsed(s1.text, F.line18EarlyWithdrawalPenalty)).toBe(expected);
        expect(() => reconcileOfficialPdfFields(draft, result, { transferSheet: sheet, supportingForms: { f1040s1: s1 } })).not.toThrow();
      },
    });
  });

  it("validates Form 8889 Schedule 1 line 8f cent sums during reconciliation", () => {
    const result = calculateReturn(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", w2s: [] }),
    );
    runProperty({
      name: "transfer-sheet-schedule1-line8f-safe-sum",
      runs: 96,
      baseSeed: 8889_8,
      generate: (rng) => ({ a: Number.MAX_SAFE_INTEGER - rng.int(0, 2000), b: rng.int(0, 4000) }),
      check: (c) => {
        const total = BigInt(c.a) + BigInt(c.b);
        const safe = total <= BigInt(Number.MAX_SAFE_INTEGER);
        let observed: number | undefined;
        const compare = (_form: FormFieldValues, field: string, amount: number) => {
          if (field === SCHEDULE_1_FIELDS.line8fForm8889) observed = amount;
        };
        const run = () =>
          reconcileTransferSheetAgainstSchedules(
            result,
            new Map([
              ["Form 8889::16 (Sch 1 L8f)", c.a],
              ["Form 8889::20 (Sch 1 L8f)", c.b],
            ]),
            { f1040s1: { text: {}, checkboxes: {}, warnings: [] } },
            compare,
          );
        if (safe) {
          expect(run).not.toThrow();
          expect(observed).toBe(Number(total));
        } else {
          expect(run).toThrow(RangeError);
        }
      },
    });
  });

  it("emits and reconciles Transfer Sheet breakdowns for Forms 5695, 8396, 6781, 8615, 8958, 982, 1099-Q, and Schedule H", () => {
    const checkFormBreakdown = (draft: TaxReturnInputDraft, expectedRows: readonly (readonly [string, string])[]) => {
      const input = TaxReturnInputSchema.parse(draft);
      const result = calculateReturn(input);
      const sheet = buildFilingTransferSheet(result);
      expect(() => reconcileTransferSheet(result, sheet)).not.toThrow();
      for (const [form, line] of expectedRows) {
        expect(hasRow(sheet, form, line)).toBe(true);
        const withoutRow = sheet.filter((row) => !(row.form === form && row.line === line));
        expect(() => reconcileTransferSheet(result, withoutRow)).toThrow(ExportReconciliationError);
      }
    };

    const mode: RoundingMode = "cents";
    checkFormBreakdown(
      {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: mode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00 }],
        form5695: { solarElectricCostCents: 10_000_00, insulationAndAirSealingCostCents: 2_000_00 },
        form8396: { mortgageInterestPaidCents: 10_000_00, certificateCreditRatePercent: 20 },
        form6781: { contracts: [{ description: "ES Futures", gainCents: 10_000_00, lossCents: 2_000_00 }] },
        scheduleH: { cashWagesCents: 6_000_00, federalIncomeTaxWithheldCents: 200_00 },
        form982: {
          canceledDebtCents: 12_000_00,
          insolvency: true,
          liabilitiesBeforeDischargeCents: 50_000_00,
          assetsFmvBeforeDischargeCents: 42_000_00,
          nolReductionCents: 4_000_00,
        },
        form1099Qs: [
          {
            id: "q1",
            owner: "primary",
            accountType: "529",
            box1GrossDistributionCents: 5_000_00,
            box2EarningsCents: 1_500_00,
            box3BasisCents: 3_500_00,
            qualifiedEducationExpensesCents: 0,
          },
        ],
      },
      [
        ["Form 5695", "13"],
        ["Form 5695", "15 (Sch 3 L5a)"],
        ["Form 5695", "32 (Sch 3 L5b)"],
        ["Form 8396", "3"],
        ["Form 8396", "9 (Sch 3 L6g)"],
        ["Form 6781", "7"],
        ["Form 6781", "8 (Sch D L4)"],
        ["Form 6781", "9 (Sch D L11)"],
        ["Schedule H", "2"],
        ["Schedule H", "4"],
        ["Schedule H", "7"],
        ["Schedule H", "24"],
        ["Schedule H", "26 (Sch 2 L9)"],
        ["Form 982", "2"],
        ["Form 982", "Taxable"],
        ["Form 982", "Part II"],
        ["Form 1099-Q", "Box 1"],
        ["Form 1099-Q", "Taxable (Sch 1 L8z)"],
        ["Form 1099-Q", "Addl Tax (Sch 2 L8)"],
      ],
    );

    checkFormBreakdown(
      {
        taxYear: 2026,
        filingStatus: "single",
        roundingMode: mode,
        state: "none",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00 }],
        form5695: { priorYearCarryforwardCents: 5_000_00 },
        scheduleH: { cashWagesCents: 6_000_00, federalIncomeTaxWithheldCents: 200_00 },
        form1099Qs: [
          {
            id: "q1",
            owner: "primary",
            accountType: "529",
            box1GrossDistributionCents: 5_000_00,
            box2EarningsCents: 1_500_00,
            box3BasisCents: 3_500_00,
            qualifiedEducationExpensesCents: 0,
          },
        ],
      },
      [
        ["Form 5695", "1"],
        ["Form 5695", "3 (Sch 3 L5a)"],
        ["Schedule H", "26 (Sch 2 L17a)"],
        ["Form 1099-Q", "Addl Tax (Sch 2 L5)"],
      ],
    );

    checkFormBreakdown(
      {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: mode,
        state: "none",
        form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 25_000_00, box4FedWithheldCents: 0 }],
        form8615: { childSubjectToKiddieTax: true, parentFilingStatus: "mfj", parentTaxableIncomeCents: 150_000_00 },
      },
      [
        ["Form 8615", "5"],
        ["Form 8615", "13"],
        ["Form 8615", "18 (1040 L16)"],
      ],
    );

    checkFormBreakdown(
      {
        taxYear: 2025,
        filingStatus: "mfs",
        roundingMode: mode,
        state: "CA",
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 80_000_00, box2FedWithheldCents: 10_000_00 }],
        form8958: {
          spouseAllocationConfirmed: true,
          wages: { totalCents: 160_000_00, taxpayerCents: 80_000_00, spouseCents: 80_000_00 },
          taxesWithheld: { totalCents: 20_000_00, taxpayerCents: 10_000_00, spouseCents: 10_000_00 },
        },
      },
      [
        ["Form 8958", "Total"],
        ["Form 8958", "Taxpayer"],
        ["Form 8958", "Spouse"],
      ],
    );
  });
});

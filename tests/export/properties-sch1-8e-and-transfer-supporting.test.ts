import { describe, expect, it } from "vitest";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapSchedule12026Fields, SCHEDULE_1_2026_FIELDS } from "../../src/export/federal/f1040s1-fields-2026.js";
import { mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { mapForm8829Fields } from "../../src/export/federal/f8829-fields.js";
import { FORM_8853_FIELDS, form8853Triggered, mapForm8853Fields } from "../../src/export/federal/f8853-fields.js";
import { mapForm8915FFields } from "../../src/export/federal/f8915f-fields.js";
import { reconcileOfficialPdfFields } from "../../src/export/reconcile/runtime-reconcile-pdf.js";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { buildFilingTransferSheet, type FilingLine } from "../../src/export/transfer-sheet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { parseUsdCents } from "../helpers/export-8283-8915f-8853-helpers.js";
import { runProperty } from "../helpers/property-harness.js";

function dollars(amount: number): number {
  return Math.round(amount * 100);
}

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w2-1", owner: "primary", employer: "Acme Corp", box1WagesCents: dollars(85_000), box2FedWithheldCents: dollars(12_000) }],
    ...overrides,
  };
}

function findLine(sheet: readonly FilingLine[], form: string, line: string): FilingLine | undefined {
  return sheet.find((entry) => entry.form === form && entry.line === line);
}

function expectReconcileCode(fn: () => void, expectedCode: string): void {
  let caught: unknown;
  try {
    fn();
  } catch (err) {
    caught = err;
  }
  expect(caught).toBeInstanceOf(ExportReconciliationError);
  if (caught instanceof ExportReconciliationError) {
    expect(caught.issues.some((issue) => issue.code === expectedCode)).toBe(true);
  }
}

describe("Schedule 1 Line 8e routing and Transfer Sheet supporting rows (Forms 8853, 8829, 8915-F)", () => {
  it("routes $150,000 Form 8853 taxable excess to Schedule 1 Line 8e without Line 8z bleed in 2025 and 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const input = TaxReturnInputSchema.parse(
        baseDraft({
          taxYear,
          acceleratedDeathBenefits: {
            grossBenefitsReceivedCents: dollars(192_000),
            illnessStatus: "chronically_ill",
            qualifiedLongTermCareCostsCents: dollars(42_000),
            reimbursementsCents: 0,
            certifiedDays: 100,
            isPerDiem: false,
            viaticalSettlementProviderLicensed: true,
            form1099LtcReceived: true,
          },
        }),
      );
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);

      const s1Fields = taxYear === 2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS;
      const mappedS1 = taxYear === 2026 ? mapSchedule12026Fields(input, result) : mapSchedule1Fields(input, result);
      const mapped8853 = mapForm8853Fields(input, result);
      const sheet = buildFilingTransferSheet(result);

      expect(mappedS1.divergence).toBeUndefined();
      expect(mapped8853.divergence).toBeUndefined();
      expect(parseUsdCents(mappedS1.text[s1Fields.line8eForm8853])).toBe(15_000_000n);
      expect(mappedS1.text[s1Fields.line8zOtherIncome]).toBeUndefined();
      expect(mappedS1.text[s1Fields.line8zDescription]).toBeUndefined();

      expect(findLine(sheet, "Form 1040", "Sch 1 L8e")?.amountCents).toBe(dollars(150_000));
      expect(findLine(sheet, "Form 1040", "Sch 1 L8z")).toBeUndefined();
      expect(findLine(sheet, "Form 8853", "20")?.amountCents).toBe(dollars(192_000));
      expect(findLine(sheet, "Form 8853", "25")?.amountCents).toBe(dollars(42_000));
      expect(findLine(sheet, "Form 8853", "26 (Sch 1 L8e)")?.amountCents).toBe(dollars(150_000));

      reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040s1: mappedS1, f8853: mapped8853 } });

      const tamperedSheet = sheet.map((row) =>
        row.form === "Form 8853" && row.line === "26 (Sch 1 L8e)" ? { ...row, amountCents: row.amountCents + 100 } : row,
      );
      expectReconcileCode(
        () => reconcileOfficialPdfFields(input, result, { transferSheet: tamperedSheet, supportingForms: { f1040s1: mappedS1 } }),
        "form8853_mismatch",
      );
    }
  });

  it("property: Form 8853 taxable excess routes to Schedule 1 Line 8e and reconciles with independent per-diem oracle", () => {
    runProperty({
      name: "Schedule 1 Line 8e and Form 8853 Transfer Sheet parity",
      runs: 40,
      baseSeed: 0x8853_08e1,
      generate: (rng) => ({
        taxYear: (rng.bool() ? 2025 : 2026) as 2025 | 2026,
        grossDollars: rng.int(10_000, 220_000),
        costsDollars: rng.int(0, 60_000),
        reimburseDollars: rng.int(0, 10_000),
        days: rng.int(10, 200),
        isPerDiem: rng.bool(),
        licensed: rng.int(0, 4) > 0,
        miscDollars: rng.bool() ? 0 : rng.int(250, 12_000),
      }),
      check: ({ taxYear, grossDollars, costsDollars, reimburseDollars, days, isPerDiem, licensed, miscDollars }) => {
        const input = TaxReturnInputSchema.parse(
          baseDraft({
            taxYear,
            form1099Miscs: miscDollars > 0 ? [{ id: "misc-1", payer: "Other Payer", box3OtherIncomeCents: dollars(miscDollars) }] : [],
            acceleratedDeathBenefits: {
              grossBenefitsReceivedCents: dollars(grossDollars),
              illnessStatus: "chronically_ill",
              qualifiedLongTermCareCostsCents: dollars(costsDollars),
              reimbursementsCents: dollars(reimburseDollars),
              certifiedDays: days,
              isPerDiem,
              viaticalSettlementProviderLicensed: licensed,
              form1099LtcReceived: true,
            },
          }),
        );
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);

        const dailyCap = taxYear === 2026 ? 43_000n : 42_000n;
        const grossCents = BigInt(grossDollars) * 100n;
        const perDiemCents = BigInt(days) * dailyCap;
        const costsCents = BigInt(costsDollars) * 100n;
        const reimburseCents = BigInt(reimburseDollars) * 100n;
        const baseCap = isPerDiem ? (perDiemCents > costsCents ? perDiemCents : costsCents) : costsCents;
        const netLimit = licensed ? (baseCap > reimburseCents ? baseCap - reimburseCents : 0n) : 0n;
        const expectedExcluded = grossCents < netLimit ? grossCents : netLimit;
        const expectedTaxable = grossCents - expectedExcluded;
        const expectedMiscCents = BigInt(miscDollars) * 100n;

        const s1Fields = taxYear === 2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS;
        const mappedS1 = taxYear === 2026 ? mapSchedule12026Fields(input, result) : mapSchedule1Fields(input, result);
        const mapped8853 = mapForm8853Fields(input, result);
        const sheet = buildFilingTransferSheet(result);

        expect(parseUsdCents(mappedS1.text[s1Fields.line8eForm8853])).toBe(expectedTaxable);
        if (miscDollars === 0) {
          expect(mappedS1.text[s1Fields.line8zOtherIncome]).toBeUndefined();
          expect(mappedS1.text[s1Fields.line8zDescription]).toBeUndefined();
          expect(findLine(sheet, "Form 1040", "Sch 1 L8z")).toBeUndefined();
        } else {
          expect(parseUsdCents(mappedS1.text[s1Fields.line8zOtherIncome])).toBe(expectedMiscCents);
          expect(mappedS1.text[s1Fields.line8zDescription]).toBe("Form 1099-MISC other income");
          expect(BigInt(findLine(sheet, "Form 1040", "Sch 1 L8z")?.amountCents ?? 0)).toBe(expectedMiscCents);
        }

        if (expectedTaxable > 0n) {
          expect(BigInt(findLine(sheet, "Form 1040", "Sch 1 L8e")?.amountCents ?? 0)).toBe(expectedTaxable);
        } else {
          expect(findLine(sheet, "Form 1040", "Sch 1 L8e")).toBeUndefined();
        }

        expect(BigInt(findLine(sheet, "Form 8853", "20")?.amountCents ?? -1)).toBe(grossCents);
        expect(BigInt(findLine(sheet, "Form 8853", "25")?.amountCents ?? -1)).toBe(netLimit);
        expect(BigInt(findLine(sheet, "Form 8853", "26 (Sch 1 L8e)")?.amountCents ?? -1)).toBe(expectedTaxable);

        reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040s1: mappedS1, f8853: mapped8853 } });
      },
    });
  });

  it("emits Form 8829 Line 36 and Line 43 ($2,400 operating carryover) in Transfer Sheet and reconciles", () => {
    const input = TaxReturnInputSchema.parse(
      baseDraft({
        scheduleCNetProfitCents: dollars(2_000),
        homeOffice: {
          method: "regular",
          owner: "primary",
          squareFeet: 200,
          totalHomeSquareFeet: 1_000,
          indirectUtilitiesCents: dollars(22_000),
        },
      }),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);

    const sheet = buildFilingTransferSheet(result);
    const mapped8829 = mapForm8829Fields(input, result);
    expect(mapped8829.divergence).toBeUndefined();

    expect(findLine(sheet, "Form 8829", "36 (Sch C L30)")?.amountCents).toBe(dollars(2_000));
    expect(findLine(sheet, "Form 8829", "43 (Carryfwd)")?.amountCents).toBe(dollars(2_400));
    expect(findLine(sheet, "Form 8829", "44 (Carryfwd)")).toBeUndefined();

    const mappedSc = mapScheduleCFields(input, result);
    reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040sc: mappedSc, f8829: mapped8829 } });

    const tamperedSheet = sheet.map((row) =>
      row.form === "Form 8829" && row.line === "43 (Carryfwd)" ? { ...row, amountCents: row.amountCents + 100 } : row,
    );
    expectReconcileCode(
      () =>
        reconcileOfficialPdfFields(input, result, {
          transferSheet: tamperedSheet,
          supportingForms: { f1040sc: mappedSc, f8829: mapped8829 },
        }),
      "form8829_mismatch",
    );
  });

  it("property: Form 8829 regular method emits Line 36/43/44 Transfer Sheet rows while simplified method emits none", () => {
    runProperty({
      name: "Form 8829 Transfer Sheet regular vs simplified parity",
      runs: 35,
      baseSeed: 0x8829_3643,
      generate: (rng) => ({
        isRegular: rng.bool(),
        grossReceiptsDollars: rng.int(500, 10_000),
        directUtilitiesDollars: rng.int(500, 6_000),
        directDepreciationDollars: rng.bool() ? 0 : rng.int(300, 4_000),
        squareFeet: rng.int(100, 300),
      }),
      check: ({ isRegular, grossReceiptsDollars, directUtilitiesDollars, directDepreciationDollars, squareFeet }) => {
        const input = TaxReturnInputSchema.parse(
          baseDraft({
            scheduleCNetProfitCents: dollars(grossReceiptsDollars),
            homeOffice: isRegular
              ? {
                  method: "regular",
                  owner: "primary",
                  squareFeet,
                  totalHomeSquareFeet: 1_000,
                  directUtilitiesCents: dollars(directUtilitiesDollars),
                  depreciationAllowableCents: dollars(directDepreciationDollars),
                }
              : { method: "simplified", owner: "primary", squareFeet },
          }),
        );
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const sheet = buildFilingTransferSheet(result);

        if (!isRegular) {
          expect(sheet.filter((row) => row.form === "Form 8829")).toEqual([]);
          reconcileOfficialPdfFields(input, result, { transferSheet: sheet });
          return;
        }

        const tentativeProfit = dollars(grossReceiptsDollars);
        const operatingTotal = dollars(directUtilitiesDollars);
        const operatingAllowed = Math.min(operatingTotal, tentativeProfit);
        const operatingCarryover = operatingTotal - operatingAllowed;
        const limitAfterOperating = tentativeProfit - operatingAllowed;
        const depreciationTotal = dollars(directDepreciationDollars);
        const depreciationAllowed = Math.min(depreciationTotal, limitAfterOperating);
        const depreciationCarryover = depreciationTotal - depreciationAllowed;
        const expectedDeduction = operatingAllowed + depreciationAllowed;

        expect(findLine(sheet, "Form 8829", "36 (Sch C L30)")?.amountCents).toBe(expectedDeduction);
        if (operatingCarryover > 0) {
          expect(findLine(sheet, "Form 8829", "43 (Carryfwd)")?.amountCents).toBe(operatingCarryover);
        } else {
          expect(findLine(sheet, "Form 8829", "43 (Carryfwd)")).toBeUndefined();
        }
        if (depreciationCarryover > 0) {
          expect(findLine(sheet, "Form 8829", "44 (Carryfwd)")?.amountCents).toBe(depreciationCarryover);
        } else {
          expect(findLine(sheet, "Form 8829", "44 (Carryfwd)")).toBeUndefined();
        }

        const mapped8829 = mapForm8829Fields(input, result);
        const mappedSc = mapScheduleCFields(input, result);
        reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040sc: mappedSc, f8829: mapped8829 } });
      },
    });
  });

  it("property: Form 8915-F Transfer Sheet rows match form5329 disaster totals and independent 3-year spread oracle", () => {
    runProperty({
      name: "Form 8915-F Transfer Sheet parity for primary and spouse copies",
      runs: 35,
      baseSeed: 0x8915_f001,
      generate: (rng) => ({
        isMfj: rng.bool(),
        primaryGrossDollars: rng.int(1_500, 30_000),
        primaryElectOut: rng.bool(),
        includeSpouse: rng.bool(),
        spouseGrossDollars: rng.int(1_500, 30_000),
        spouseElectOut: rng.bool(),
      }),
      check: ({ isMfj, primaryGrossDollars, primaryElectOut, includeSpouse, spouseGrossDollars, spouseElectOut }) => {
        const hasSpouse = isMfj && includeSpouse;
        const form1099Rs = [
          {
            id: "r-primary",
            owner: "primary" as const,
            payer: "Primary 401k",
            box1GrossDistributionCents: dollars(primaryGrossDollars),
            box2aTaxableAmountCents: dollars(primaryGrossDollars),
            box7DistributionCode: "1",
            iraSepSimple: false,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
            electOutOfThreeYearDisasterSpread: primaryElectOut,
          },
          ...(hasSpouse
            ? [
                {
                  id: "r-spouse",
                  owner: "spouse" as const,
                  payer: "Spouse IRA",
                  box1GrossDistributionCents: dollars(spouseGrossDollars),
                  box2aTaxableAmountCents: dollars(spouseGrossDollars),
                  box7DistributionCode: "1",
                  iraSepSimple: true,
                  qualifiedDisasterRecoveryDistribution: true,
                  disasterId: "DR-4827-NC",
                  electOutOfThreeYearDisasterSpread: spouseElectOut,
                },
              ]
            : []),
        ];
        const input = TaxReturnInputSchema.parse(baseDraft({ filingStatus: isMfj ? "mfj" : "single", form1099Rs }));
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const sheet = buildFilingTransferSheet(result);
        const mapped8915f = mapForm8915FFields(input, result);
        expect(mapped8915f.divergence).toBeUndefined();

        const oracleFor = (grossDollars: number, electOut: boolean) => {
          const qualifiedDollars = Math.min(grossDollars, 22_000);
          const qualifiedCents = dollars(qualifiedDollars);
          const currentYearCents = electOut ? qualifiedCents : dollars(Math.floor((qualifiedDollars + 1) / 3));
          const deferredCents = qualifiedCents - currentYearCents;
          return { qualifiedCents, currentYearCents, deferredCents };
        };

        const pOracle = oracleFor(primaryGrossDollars, primaryElectOut);
        expect(findLine(sheet, "Form 8915-F", "6")?.amountCents).toBe(pOracle.qualifiedCents);
        expect(findLine(sheet, "Form 8915-F", "Current Yr")?.amountCents).toBe(pOracle.currentYearCents);
        if (pOracle.deferredCents > 0) {
          expect(findLine(sheet, "Form 8915-F", "Deferred")?.amountCents).toBe(pOracle.deferredCents);
        } else {
          expect(findLine(sheet, "Form 8915-F", "Deferred")).toBeUndefined();
        }

        if (hasSpouse) {
          const sOracle = oracleFor(spouseGrossDollars, spouseElectOut);
          expect(findLine(sheet, "Form 8915-F (Spouse)", "6")?.amountCents).toBe(sOracle.qualifiedCents);
          expect(findLine(sheet, "Form 8915-F (Spouse)", "Current Yr")?.amountCents).toBe(sOracle.currentYearCents);
          if (sOracle.deferredCents > 0) {
            expect(findLine(sheet, "Form 8915-F (Spouse)", "Deferred")?.amountCents).toBe(sOracle.deferredCents);
          } else {
            expect(findLine(sheet, "Form 8915-F (Spouse)", "Deferred")).toBeUndefined();
          }
          expect(result.federal.form5329?.totalDisasterDistributionCents).toBe(pOracle.qualifiedCents + sOracle.qualifiedCents);
          expect(result.federal.form5329?.totalDisasterDeferredIncomeCents).toBe(pOracle.deferredCents + sOracle.deferredCents);
        } else {
          expect(sheet.filter((row) => row.form === "Form 8915-F (Spouse)")).toEqual([]);
          expect(result.federal.form5329?.totalDisasterDistributionCents).toBe(pOracle.qualifiedCents);
          expect(result.federal.form5329?.totalDisasterDeferredIncomeCents).toBe(pOracle.deferredCents);
        }

        const f8915fCopies = [mapped8915f, ...(mapped8915f.extraCopies ?? []).map((copy) => copy.values)];
        reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f8915f: f8915fCopies } });
      },
    });
  });

  it("reports Form 8853 Line 25 as the uncapped $60,000 limit when qualified costs exceed $10,000 gross benefits", () => {
    const input = TaxReturnInputSchema.parse(
      baseDraft({
        taxYear: 2025,
        acceleratedDeathBenefits: {
          grossBenefitsReceivedCents: dollars(10_000),
          illnessStatus: "chronically_ill",
          qualifiedLongTermCareCostsCents: dollars(60_000),
          reimbursementsCents: 0,
          certifiedDays: 100,
          isPerDiem: false,
          viaticalSettlementProviderLicensed: true,
          form1099LtcReceived: true,
        },
      }),
    );
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);

    const mappedS1 = mapSchedule1Fields(input, result);
    const mapped8853 = mapForm8853Fields(input, result);
    const sheet = buildFilingTransferSheet(result);

    expect(mapped8853.divergence).toBeUndefined();
    expect(parseUsdCents(mapped8853.text[FORM_8853_FIELDS.line25PerDiemLimitation])).toBe(6_000_000n);
    expect(parseUsdCents(mapped8853.text[FORM_8853_FIELDS.line26TaxablePayments])).toBe(0n);
    expect(findLine(sheet, "Form 8853", "20")?.amountCents).toBe(dollars(10_000));
    expect(findLine(sheet, "Form 8853", "25")?.amountCents).toBe(dollars(60_000));
    expect(findLine(sheet, "Form 8853", "26 (Sch 1 L8e)")?.amountCents).toBe(0);
    expect(findLine(sheet, "Form 1040", "Sch 1 L8e")).toBeUndefined();
    expect(findLine(sheet, "Form 1040", "Sch 1 L8z")).toBeUndefined();

    reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040s1: mappedS1, f8853: mapped8853 } });

    const cappedTransferSheet = sheet.map((row) =>
      row.form === "Form 8853" && row.line === "25" ? { ...row, amountCents: dollars(10_000) } : row,
    );
    expectReconcileCode(
      () =>
        reconcileOfficialPdfFields(input, result, {
          transferSheet: cappedTransferSheet,
          supportingForms: { f1040s1: mappedS1, f8853: mapped8853 },
        }),
      "form8853_mismatch",
    );

    const cappedPdf8853 = { ...mapped8853, text: { ...mapped8853.text, [FORM_8853_FIELDS.line25PerDiemLimitation]: "10,000" } };
    expectReconcileCode(
      () =>
        reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040s1: mappedS1, f8853: cappedPdf8853 } }),
      "line_mismatch",
    );
  });

  it("keeps taxable accelerated death benefits from an unlicensed provider on Schedule 1 Line 8z when Form 8853 is not generated", () => {
    for (const taxYear of [2025, 2026] as const) {
      for (const illnessStatus of ["terminally_ill", "none"] as const) {
        const input = TaxReturnInputSchema.parse(
          baseDraft({
            taxYear,
            acceleratedDeathBenefits: {
              grossBenefitsReceivedCents: dollars(50_000),
              illnessStatus,
              qualifiedLongTermCareCostsCents: 0,
              reimbursementsCents: 0,
              certifiedDays: 0,
              isPerDiem: false,
              viaticalSettlementProviderLicensed: false,
              form1099LtcReceived: true,
            },
          }),
        );
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        expect(form8853Triggered(input, result)).toBe(false);

        const s1Fields = taxYear === 2026 ? SCHEDULE_1_2026_FIELDS : SCHEDULE_1_FIELDS;
        const mappedS1 = taxYear === 2026 ? mapSchedule12026Fields(input, result) : mapSchedule1Fields(input, result);
        const sheet = buildFilingTransferSheet(result);

        expect(mappedS1.divergence).toBeUndefined();
        expect(mappedS1.text[s1Fields.line8eForm8853]).toBeUndefined();
        expect(parseUsdCents(mappedS1.text[s1Fields.line8zOtherIncome])).toBe(5_000_000n);
        expect(findLine(sheet, "Form 1040", "Sch 1 L8e")).toBeUndefined();
        expect(findLine(sheet, "Form 1040", "Sch 1 L8z")?.amountCents).toBe(dollars(50_000));
        expect(sheet.filter((row) => row.form === "Form 8853")).toEqual([]);

        reconcileOfficialPdfFields(input, result, { transferSheet: sheet, supportingForms: { f1040s1: mappedS1 } });
      }
    }
  });

  it("reports form8915f_mismatch when a Form 8915-F Transfer Sheet row is tampered", () => {
    const input = TaxReturnInputSchema.parse(
      baseDraft({
        form1099Rs: [
          {
            id: "r-dis-tamper",
            owner: "primary",
            payer: "Employer 401k",
            box1GrossDistributionCents: dollars(18_000),
            box2aTaxableAmountCents: dollars(18_000),
            box7DistributionCode: "1",
            iraSepSimple: false,
            qualifiedDisasterRecoveryDistribution: true,
            disasterId: "DR-4827-NC",
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const sheet = buildFilingTransferSheet(result);
    const tamperedSheet = sheet.map((row) =>
      row.form === "Form 8915-F" && row.line === "Deferred" ? { ...row, amountCents: row.amountCents + 100 } : row,
    );
    expectReconcileCode(() => reconcileOfficialPdfFields(input, result, { transferSheet: tamperedSheet }), "form8915f_mismatch");
  });
});

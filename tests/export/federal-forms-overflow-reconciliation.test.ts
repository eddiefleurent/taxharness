import { describe, expect, it } from "vitest";
import { mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { FORM_4137_FIELDS, form4137EmployerRowFields, mapForm4137Fields } from "../../src/export/federal/f4137-fields.js";
import {
  FORM_4562_FIELDS,
  form4562GdsRealRowFields,
  form4562Section179RowFields,
  mapForm4562Fields,
} from "../../src/export/federal/f4562-fields.js";
import { FORM_8582_FIELDS, form8582PartFiveRow, form8582PartFourRow, mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { FORM_8839_FIELDS, mapForm8839Fields } from "../../src/export/federal/f8839-fields.js";
import { FORM_8919_FIELDS, form8919FirmRowFields, mapForm8919Fields } from "../../src/export/federal/f8919-fields.js";
import { form8958OtherItemRowFields, mapForm8958Fields } from "../../src/export/federal/f8958-fields.js";
import { FORM_8995_FIELDS, form8995TradeRowFields, mapForm8995Fields } from "../../src/export/federal/f8995-fields.js";
import {
  FORM_8995A_FIELDS,
  form8995aPartOneRowFields,
  form8995aPartTwoColFields,
  mapForm8995AFields,
} from "../../src/export/federal/f8995a-fields.js";
import type { SupportingFormFields } from "../../src/export/federal/supporting-kit.js";
import {
  ExportReconciliationError,
  type FormFieldValues,
  reconcileOfficialPdfFields,
  renderContinuationStatements,
} from "../../src/export/index.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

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

function asCopies(mapped: SupportingFormFields): FormFieldValues[] {
  return [mapped, ...(mapped.extraCopies ?? []).map((copy) => copy.values)];
}

describe("Federal forms continuation statements and multi-copy reconciliation", () => {
  for (const mode of MODES) {
    describe(`roundingMode=${mode}`, () => {
      it("Form 8582: handles non-overflow (3), exact boundary (5), and overflow (7 active rentals + 6 other passive) with strict reconciliation", async () => {
        const makeProps = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({
            id: `p${idx + 1}`,
            name: `Property ${idx + 1}`,
            currentIncomeOrLossCents: -3_000_00,
            priorSuspendedLossCents: 0,
            activeRentalParticipation: true,
          }));

        const small = parseAndCalc({ passiveActivities: makeProps(3) }, mode);
        const smallMapped = mapForm8582Fields(small.input, small.result);
        expect(smallMapped.divergence).toBeUndefined();
        expect(smallMapped.continuations).toBeUndefined();
        reconcileOfficialPdfFields(small.input, small.result, { supportingForms: { f8582: asCopies(smallMapped) } });

        const exactBoundary = parseAndCalc({ passiveActivities: makeProps(5) }, mode);
        const boundaryMapped = mapForm8582Fields(exactBoundary.input, exactBoundary.result);
        expect(boundaryMapped.divergence).toBeUndefined();
        expect(boundaryMapped.continuations).toBeUndefined();
        expect(boundaryMapped.text[form8582PartFourRow(4).name]).toBe("Property 5");
        reconcileOfficialPdfFields(exactBoundary.input, exactBoundary.result, { supportingForms: { f8582: asCopies(boundaryMapped) } });

        const sevenActive = parseAndCalc(
          {
            passiveActivities: [
              ...makeProps(7),
              ...Array.from({ length: 6 }, (_, idx) => ({
                id: `o${idx + 1}`,
                name: `Partnership ${idx + 1}`,
                currentIncomeOrLossCents: -1_000_37,
                priorSuspendedLossCents: 200_19,
                activeRentalParticipation: false,
              })),
            ],
          },
          mode,
        );
        const mapped = mapForm8582Fields(sevenActive.input, sevenActive.result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.manualSteps).toEqual([]);
        expect(mapped.text[form8582PartFourRow(0).name]).toBe("Property 1");
        expect(mapped.text[form8582PartFourRow(3).name]).toBe("Property 4");
        expect(mapped.text[form8582PartFourRow(4).name]).toContain("Additional activities (3)");
        expect(mapped.text[form8582PartFourRow(4).netLoss]).toBe(mode === "wholeDollar" ? "9,000" : "9,000.00");
        expect(mapped.text[FORM_8582_FIELDS.partFourTotalLoss]).toBe(mode === "wholeDollar" ? "21,000" : "21,000.00");
        expect(mapped.text[form8582PartFiveRow(4).name]).toContain("Additional activities (2)");
        expect(mapped.continuations?.map((c) => c.partLabel.split(" - ")[0])).toEqual(
          expect.arrayContaining(["Part IV", "Part V", "Part VII", "Part VIII"]),
        );
        const listed = mapped.continuations?.find((c) => c.partLabel.startsWith("Part VIII"))?.rows.map((r) => r[0]);
        expect(listed).toHaveLength(9);
        expect(mapped.continuations?.[0]?.rows.map((r) => r[0])).toEqual(["Property 5", "Property 6", "Property 7"]);
        expect(mapped.continuations?.[1]?.rows.map((r) => r[0])).toEqual(["Partnership 5", "Partnership 6"]);

        reconcileOfficialPdfFields(sevenActive.input, sevenActive.result, { supportingForms: { f8582: asCopies(mapped) } });
        const contDoc = await renderContinuationStatements(mapped.continuations ?? []);
        expect(contDoc.getPageCount()).toBeGreaterThanOrEqual(2);
      });

      it("Form 8958: validates up to 64 otherItems and handles non-overflow (5), boundary (12), and overflow (15) with zero duplicate steps", () => {
        const makeOther = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({
            label: `Community Item ${idx + 1}`,
            totalCents: 1_000_66,
            taxpayerCents: 500_33,
            spouseCents: 500_33,
          }));
        const make8958Draft = (count: number): Partial<TaxReturnInputDraft> => ({
          filingStatus: "mfs",
          state: "CA",
          form8958: {
            spouseAllocationConfirmed: true,
            wages: { label: "Employer", totalCents: 160_000_00, taxpayerCents: 80_000_00, spouseCents: 80_000_00 },
            otherItems: makeOther(count),
          },
        });

        const small = parseAndCalc(make8958Draft(5), mode);
        const smallMapped = mapForm8958Fields(small.input, small.result);
        expect(smallMapped.continuations).toBeUndefined();
        reconcileOfficialPdfFields(small.input, small.result, { supportingForms: { f8958: asCopies(smallMapped) } });

        const boundary = parseAndCalc(make8958Draft(12), mode);
        const boundaryMapped = mapForm8958Fields(boundary.input, boundary.result);
        expect(boundaryMapped.continuations).toBeUndefined();
        expect(boundaryMapped.text[form8958OtherItemRowFields(11).description]).toBe("Community Item 12");
        reconcileOfficialPdfFields(boundary.input, boundary.result, { supportingForms: { f8958: asCopies(boundaryMapped) } });

        const overflow = parseAndCalc(make8958Draft(15), mode);
        const mapped = mapForm8958Fields(overflow.input, overflow.result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.manualSteps).toEqual([]);
        expect(mapped.text[form8958OtherItemRowFields(10).description]).toBe("Community Item 11");
        expect(mapped.text[form8958OtherItemRowFields(11).description]).toContain("Additional other items (4)");
        expect(mapped.continuations?.length).toBe(1);
        expect(mapped.continuations?.[0]?.rows.map((r) => r[0])).toEqual([
          "Community Item 12",
          "Community Item 13",
          "Community Item 14",
          "Community Item 15",
        ]);
        reconcileOfficialPdfFields(overflow.input, overflow.result, { supportingForms: { f8958: asCopies(mapped) } });

        const max64 = TaxReturnInputSchema.safeParse({
          taxYear: 2025,
          filingStatus: "mfs",
          roundingMode: mode,
          state: "CA",
          form8958: { spouseAllocationConfirmed: true, otherItems: makeOther(64) },
        });
        expect(max64.success).toBe(true);
      });

      it("Form 4562: handles boundary (2) and overflow (3 Section 179 assets + 3 27.5-year real-property months) with strict reconciliation", () => {
        const boundary = parseAndCalc(
          {
            scheduleCNetProfitCents: 200_000_00,
            form4562: {
              assets: [
                {
                  description: "Laptop 1",
                  activity: "scheduleC",
                  costBasisCents: 4_000_45,
                  recoveryPeriodYears: 5,
                  placedInServiceYear: 2025,
                  section179ElectedCents: 2_000_45,
                },
                {
                  description: "Laptop 2",
                  activity: "scheduleC",
                  costBasisCents: 4_000_45,
                  recoveryPeriodYears: 5,
                  placedInServiceYear: 2025,
                  section179ElectedCents: 2_000_45,
                },
                {
                  description: "Rental A",
                  activity: "scheduleE",
                  costBasisCents: 100_000_00,
                  recoveryPeriodYears: 27.5,
                  placedInServiceDate: "2025-02-15",
                },
                {
                  description: "Rental B",
                  activity: "scheduleE",
                  costBasisCents: 120_000_00,
                  recoveryPeriodYears: 27.5,
                  placedInServiceDate: "2025-06-15",
                },
              ],
            },
          },
          mode,
        );
        const boundaryMapped = mapForm4562Fields(boundary.input, boundary.result);
        expect(boundaryMapped.divergence).toBeUndefined();
        expect(boundaryMapped.continuations).toBeUndefined();
        reconcileOfficialPdfFields(boundary.input, boundary.result, {
          supportingForms: { f1040sc: [mapScheduleCFields(boundary.input, boundary.result)], f4562: asCopies(boundaryMapped) },
        });

        const overflow = parseAndCalc(
          {
            scheduleCNetProfitCents: 200_000_00,
            form4562: {
              assets: [
                ...[1, 2, 3].map((n) => ({
                  description: `Equipment ${n}`,
                  activity: "scheduleC" as const,
                  costBasisCents: 8_000_37,
                  recoveryPeriodYears: 5 as const,
                  placedInServiceYear: 2025,
                  section179ElectedCents: 3_000_37,
                })),
                ...["2025-01-10", "2025-04-10", "2025-08-10"].map((date, idx) => ({
                  description: `Rental ${idx + 1}`,
                  activity: "scheduleE" as const,
                  costBasisCents: 100_000_33,
                  recoveryPeriodYears: 27.5 as const,
                  placedInServiceDate: date,
                })),
              ],
            },
          },
          mode,
        );
        const mapped = mapForm4562Fields(overflow.input, overflow.result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[form4562Section179RowFields(0).description]).toBe("Equipment 1");
        expect(mapped.text[form4562Section179RowFields(1).description]).toContain("Additional section 179 property (2)");
        expect(mapped.text[form4562GdsRealRowFields(27.5, 0).monthYear]).toBe("01/2025");
        expect(mapped.text[form4562GdsRealRowFields(27.5, 1).monthYear]).toBe("Various");
        expect(mapped.continuations?.length).toBe(2);
        expect(mapped.continuations?.[0]?.rows.length).toBe(2);
        expect(mapped.continuations?.[1]?.rows.length).toBe(2);
        reconcileOfficialPdfFields(overflow.input, overflow.result, {
          supportingForms: { f1040sc: [mapScheduleCFields(overflow.input, overflow.result)], f4562: asCopies(mapped) },
        });
      });

      it("Form 8995: handles boundary (5) and overflow (6 trades) with continuation and strict reconciliation", () => {
        const makeTrades = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({
            id: `t${idx + 1}`,
            name: `Trade ${idx + 1}`,
            qbiCents: 4_000_33,
            w2WagesCents: 0,
            ubiaCents: 0,
            isSstb: false,
            materialParticipation: true,
          }));
        const lowWage = [
          { id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 8_000_00 },
        ];

        const boundary = parseAndCalc({ w2s: lowWage, qbiTrades: makeTrades(5) }, mode);
        const boundaryMapped = mapForm8995Fields(boundary.input, boundary.result);
        expect(boundaryMapped.divergence).toBeUndefined();
        expect(boundaryMapped.continuations).toBeUndefined();
        reconcileOfficialPdfFields(boundary.input, boundary.result, { supportingForms: { f8995: asCopies(boundaryMapped) } });

        const overflow = parseAndCalc({ w2s: lowWage, qbiTrades: makeTrades(6) }, mode);
        const mapped = mapForm8995Fields(overflow.input, overflow.result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.text[form8995TradeRowFields(3).name]).toBe("Trade 4");
        expect(mapped.text[form8995TradeRowFields(4).name]).toContain("Additional trades or businesses (2)");
        expect(mapped.continuations?.length).toBe(1);
        expect(mapped.continuations?.[0]?.rows.map((r) => r[0])).toEqual(["Trade 5", "Trade 6"]);
        reconcileOfficialPdfFields(overflow.input, overflow.result, { supportingForms: { f8995: asCopies(mapped) } });
      });

      it("Form 8995-A: handles boundary (3) and multi-copy overflow (4 trades) while preserving grand totals on primary copy", () => {
        const makeTrades = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({
            id: `a${idx + 1}`,
            name: `Above Trade ${idx + 1}`,
            qbiCents: 20_000_35,
            w2WagesCents: 15_000_25,
            ubiaCents: 0,
            isSstb: false,
          }));
        const highWage = [
          { id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: 230_000_00, box2FedWithheldCents: 50_000_00 },
        ];

        const boundary = parseAndCalc({ w2s: highWage, qbiTrades: makeTrades(3) }, mode);
        const boundaryMapped = mapForm8995AFields(boundary.input, boundary.result);
        expect(boundaryMapped.divergence).toBeUndefined();
        expect(boundaryMapped.extraCopies).toBeUndefined();
        reconcileOfficialPdfFields(boundary.input, boundary.result, { supportingForms: { f8995a: asCopies(boundaryMapped) } });

        const overflow = parseAndCalc({ w2s: highWage, qbiTrades: makeTrades(4) }, mode);
        const mapped = mapForm8995AFields(overflow.input, overflow.result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.extraCopies?.length).toBe(1);
        expect(mapped.text[form8995aPartOneRowFields(2).name]).toBe("Above Trade 3");
        expect(mapped.extraCopies?.[0]?.values.text[form8995aPartOneRowFields(0).name]).toBe("Above Trade 4");
        expect(mapped.extraCopies?.[0]?.values.text[FORM_8995A_FIELDS.line16TotalQbiComponent]).toBeUndefined();
        expect(mapped.extraCopies?.[0]?.values.text[FORM_8995A_FIELDS.line39TotalQbiDeduction]).toBeUndefined();
        reconcileOfficialPdfFields(overflow.input, overflow.result, { supportingForms: { f8995a: asCopies(mapped) } });
      });

      it("Form 4137 and Form 8919: handle boundary (5) and overflow (6 employers / 6 firms) with continuations and strict reconciliation", () => {
        const makeTipEmployers = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({
            employerName: `Cafe ${idx + 1}`,
            owner: "primary" as const,
            cashTipsReceivedCents: 1_000_40,
            tipsReportedToEmployerCents: 200_30,
          }));
        const tipBoundary = parseAndCalc({ form4137: { employers: makeTipEmployers(5) } }, mode);
        const tipBoundaryMapped = mapForm4137Fields(tipBoundary.input, tipBoundary.result);
        expect(tipBoundaryMapped.continuations).toBeUndefined();
        reconcileOfficialPdfFields(tipBoundary.input, tipBoundary.result, { supportingForms: { f4137: asCopies(tipBoundaryMapped) } });

        const tipOverflow = parseAndCalc({ form4137: { employers: makeTipEmployers(6) } }, mode);
        const tipMapped = mapForm4137Fields(tipOverflow.input, tipOverflow.result);
        expect(tipMapped.divergence).toBeUndefined();
        expect(tipMapped.text[form4137EmployerRowFields(4).employerName]).toContain("Additional employers (2)");
        expect(tipMapped.continuations?.length).toBe(1);
        expect(tipMapped.continuations?.[0]?.rows.map((r) => r[0])).toEqual(["Cafe 5", "Cafe 6"]);
        reconcileOfficialPdfFields(tipOverflow.input, tipOverflow.result, { supportingForms: { f4137: asCopies(tipMapped) } });

        const makeFirms = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({
            employerName: `Firm ${idx + 1}`,
            owner: "primary" as const,
            reasonCode: idx % 2 === 0 ? ("G" as const) : ("H" as const),
            totalWagesCents: 1_200_45,
          }));
        const firmBoundary = parseAndCalc({ form8919: { employers: makeFirms(5) } }, mode);
        const firmBoundaryMapped = mapForm8919Fields(firmBoundary.input, firmBoundary.result);
        expect(firmBoundaryMapped.continuations).toBeUndefined();
        reconcileOfficialPdfFields(firmBoundary.input, firmBoundary.result, { supportingForms: { f8919: asCopies(firmBoundaryMapped) } });

        const firmOverflow = parseAndCalc({ form8919: { employers: makeFirms(6) } }, mode);
        const firmMapped = mapForm8919Fields(firmOverflow.input, firmOverflow.result);
        expect(firmMapped.divergence).toBeUndefined();
        expect(firmMapped.text[form8919FirmRowFields(4).firmName]).toContain("Additional firms (2)");
        expect(firmMapped.text[form8919FirmRowFields(4).reasonCode]).toBe("VAR");
        expect(firmMapped.continuations?.length).toBe(1);
        expect(firmMapped.continuations?.[0]?.rows.map((r) => r[0])).toEqual(["Firm 5", "Firm 6"]);
        reconcileOfficialPdfFields(firmOverflow.input, firmOverflow.result, { supportingForms: { f8919: asCopies(firmMapped) } });
      });

      it("Form 8839: handles boundary (3) and multi-copy overflow (4 children) with grand totals on primary copy", () => {
        const makeChildren = (count: number) =>
          Array.from({ length: count }, (_, idx) => ({ id: `Child ${idx + 1}`, qualifiedExpensesCents: 5_000_33 }));
        const dollarText = (dollars: string) => (mode === "wholeDollar" ? dollars : `${dollars}.00`);
        const boundary = parseAndCalc({ adoptionCredit: { children: makeChildren(3) } }, mode);
        const boundaryMapped = mapForm8839Fields(boundary.input, boundary.result);
        expect(boundaryMapped.divergence).toBeUndefined();
        expect(boundaryMapped.extraCopies).toBeUndefined();
        expect(FORM_8839_FIELDS.line11bRefundablePerChild.map((field) => boundaryMapped.text[field])).toEqual(
          Array.from({ length: 3 }, () => dollarText("5,000")),
        );
        expect(boundaryMapped.text[FORM_8839_FIELDS.line11cRefundableTotal]).toBe(dollarText("15,000"));
        expect(boundaryMapped.text[FORM_8839_FIELDS.line13RefundableCredit]).toBe(dollarText("15,000"));
        reconcileOfficialPdfFields(boundary.input, boundary.result, { supportingForms: { f8839: asCopies(boundaryMapped) } });

        const overflow = parseAndCalc({ adoptionCredit: { children: makeChildren(4) } }, mode);
        const mapped = mapForm8839Fields(overflow.input, overflow.result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.extraCopies?.length).toBe(1);
        expect(mapped.text[FORM_8839_FIELDS.line11cRefundableTotal]).toBe(dollarText("20,000"));
        expect(mapped.text[FORM_8839_FIELDS.line13RefundableCredit]).toBe(dollarText("20,000"));
        expect(mapped.extraCopies?.[0]?.values.text[FORM_8839_FIELDS.line11bRefundablePerChild[0] as string]).toBe(dollarText("5,000"));
        expect(mapped.extraCopies?.[0]?.values.text[FORM_8839_FIELDS.line12TotalAfterPhaseout]).toBeUndefined();
        expect(mapped.extraCopies?.[0]?.values.text[FORM_8839_FIELDS.line18NonrefundableCredit]).toBeUndefined();
        reconcileOfficialPdfFields(overflow.input, overflow.result, { supportingForms: { f8839: asCopies(mapped) } });
      });
    });
  }

  it("reconciler rejects dropped rows, missing Form 8958 continuation, and multi-copy sum tampering", () => {
    const f8582Case = parseAndCalc(
      {
        passiveActivities: Array.from({ length: 7 }, (_, idx) => ({
          id: `p${idx + 1}`,
          name: `Property ${idx + 1}`,
          currentIncomeOrLossCents: -3_000_00,
          priorSuspendedLossCents: 0,
          activeRentalParticipation: true,
        })),
      },
      "wholeDollar",
    );
    const f8582Mapped = mapForm8582Fields(f8582Case.input, f8582Case.result);
    const tampered8582: FormFieldValues = { ...f8582Mapped, text: { ...f8582Mapped.text, [form8582PartFourRow(4).netLoss]: "3,000" } };
    expect(() => reconcileOfficialPdfFields(f8582Case.input, f8582Case.result, { supportingForms: { f8582: [tampered8582] } })).toThrow(
      ExportReconciliationError,
    );

    const f8958Case = parseAndCalc(
      {
        filingStatus: "mfs",
        state: "CA",
        form8958: {
          spouseAllocationConfirmed: true,
          otherItems: Array.from({ length: 15 }, (_, idx) => ({
            label: `Item ${idx + 1}`,
            totalCents: 1_000_00,
            taxpayerCents: 500_00,
            spouseCents: 500_00,
          })),
        },
      },
      "wholeDollar",
    );
    const f8958Mapped = mapForm8958Fields(f8958Case.input, f8958Case.result);
    const missingCont8958: FormFieldValues = { text: f8958Mapped.text, checkboxes: f8958Mapped.checkboxes, warnings: [] };
    expect(() => reconcileOfficialPdfFields(f8958Case.input, f8958Case.result, { supportingForms: { f8958: [missingCont8958] } })).toThrow(
      ExportReconciliationError,
    );

    const f8995aCase = parseAndCalc(
      {
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 230_000_00, box2FedWithheldCents: 50_000_00 }],
        qbiTrades: Array.from({ length: 4 }, (_, idx) => ({
          id: `t${idx + 1}`,
          name: `Trade ${idx + 1}`,
          qbiCents: 20_000_00,
          w2WagesCents: 15_000_00,
          ubiaCents: 0,
          isSstb: false,
        })),
      },
      "wholeDollar",
    );
    const f8995aMapped = mapForm8995AFields(f8995aCase.input, f8995aCase.result);
    expect(() => reconcileOfficialPdfFields(f8995aCase.input, f8995aCase.result, { supportingForms: { f8995a: [f8995aMapped] } })).toThrow(
      ExportReconciliationError,
    );

    const f4562Case = parseAndCalc(
      {
        scheduleCNetProfitCents: 200_000_00,
        form4562: {
          assets: [1, 2, 3].map((n) => ({
            description: `Asset ${n}`,
            activity: "scheduleC",
            costBasisCents: 10_000_00,
            recoveryPeriodYears: 5,
            placedInServiceYear: 2025,
            section179ElectedCents: 5_000_00,
          })),
        },
      },
      "wholeDollar",
    );
    const f4562Mapped = mapForm4562Fields(f4562Case.input, f4562Case.result);
    const tampered4562: FormFieldValues = { ...f4562Mapped, text: { ...f4562Mapped.text, [FORM_4562_FIELDS.line8TotalElected]: "10,000" } };
    expect(() =>
      reconcileOfficialPdfFields(f4562Case.input, f4562Case.result, {
        supportingForms: { f1040sc: [mapScheduleCFields(f4562Case.input, f4562Case.result)], f4562: [tampered4562] },
      }),
    ).toThrow(ExportReconciliationError);

    const f8995Case = parseAndCalc(
      {
        w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 50_000_00, box2FedWithheldCents: 8_000_00 }],
        qbiTrades: Array.from({ length: 6 }, (_, idx) => ({
          id: `t${idx + 1}`,
          name: `Trade ${idx + 1}`,
          qbiCents: 4_000_00,
          w2WagesCents: 0,
          ubiaCents: 0,
          isSstb: false,
          materialParticipation: true,
        })),
      },
      "wholeDollar",
    );
    const f8995Mapped = mapForm8995Fields(f8995Case.input, f8995Case.result);
    const tampered8995: FormFieldValues = { ...f8995Mapped, text: { ...f8995Mapped.text, [FORM_8995_FIELDS.line2TotalQbi]: "20,000" } };
    expect(() => reconcileOfficialPdfFields(f8995Case.input, f8995Case.result, { supportingForms: { f8995: [tampered8995] } })).toThrow(
      ExportReconciliationError,
    );

    const f4137Case = parseAndCalc(
      {
        form4137: {
          employers: Array.from({ length: 6 }, (_, idx) => ({
            employerName: `Cafe ${idx + 1}`,
            owner: "primary",
            cashTipsReceivedCents: 1_000_00,
            tipsReportedToEmployerCents: 0,
          })),
        },
      },
      "wholeDollar",
    );
    const f4137Mapped = mapForm4137Fields(f4137Case.input, f4137Case.result);
    const tampered4137: FormFieldValues = {
      ...f4137Mapped,
      text: { ...f4137Mapped.text, [FORM_4137_FIELDS.line2CashTipsReceived]: "5,000" },
    };
    expect(() => reconcileOfficialPdfFields(f4137Case.input, f4137Case.result, { supportingForms: { f4137: [tampered4137] } })).toThrow(
      ExportReconciliationError,
    );

    const f8919Case = parseAndCalc(
      {
        form8919: {
          employers: Array.from({ length: 6 }, (_, idx) => ({
            employerName: `Firm ${idx + 1}`,
            owner: "primary",
            reasonCode: "G",
            totalWagesCents: 1_000_00,
          })),
        },
      },
      "wholeDollar",
    );
    const f8919Mapped = mapForm8919Fields(f8919Case.input, f8919Case.result);
    const tampered8919: FormFieldValues = { ...f8919Mapped, text: { ...f8919Mapped.text, [FORM_8919_FIELDS.line6TotalWages]: "5,000" } };
    expect(() => reconcileOfficialPdfFields(f8919Case.input, f8919Case.result, { supportingForms: { f8919: [tampered8919] } })).toThrow(
      ExportReconciliationError,
    );

    const f8839Case = parseAndCalc(
      { adoptionCredit: { children: [1, 2, 3, 4].map((i) => ({ id: `Kid ${i}`, qualifiedExpensesCents: 5_000_00 })) } },
      "wholeDollar",
    );
    const f8839Mapped = mapForm8839Fields(f8839Case.input, f8839Case.result);
    expect(() => reconcileOfficialPdfFields(f8839Case.input, f8839Case.result, { supportingForms: { f8839: [f8839Mapped] } })).toThrow(
      ExportReconciliationError,
    );
    const f8839Copies = asCopies(f8839Mapped);
    const tamperedCapPrimary: FormFieldValues = {
      ...f8839Copies[0]!,
      text: {
        ...f8839Copies[0]!.text,
        [FORM_8839_FIELDS.line11bRefundablePerChild[0] as string]: "6,000",
        [FORM_8839_FIELDS.line11bRefundablePerChild[1] as string]: "4,000",
      },
    };
    expect(() =>
      reconcileOfficialPdfFields(f8839Case.input, f8839Case.result, {
        supportingForms: { f8839: [tamperedCapPrimary, ...f8839Copies.slice(1)] },
      }),
    ).toThrow(
      expect.objectContaining({
        issues: [{ scope: "supporting", code: "cap_exceeded", field: FORM_8839_FIELDS.line11bRefundablePerChild[0] }],
      }),
    );
    const tamperedLine14Primary: FormFieldValues = {
      ...f8839Copies[0]!,
      text: { ...f8839Copies[0]!.text, [FORM_8839_FIELDS.line14NonrefundableCurrentYear]: "14,000" },
    };
    expect(() =>
      reconcileOfficialPdfFields(f8839Case.input, f8839Case.result, {
        supportingForms: { f8839: [tamperedLine14Primary, ...f8839Copies.slice(1)] },
      }),
    ).toThrow(ExportReconciliationError);
    expect(f8995aMapped.text[form8995aPartTwoColFields(0).line15QbiComponent]).toBe("4,000");
  });
});

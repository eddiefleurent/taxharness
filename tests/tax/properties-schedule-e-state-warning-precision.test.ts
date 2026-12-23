import { describe, expect, it } from "vitest";
import { mapScheduleEFields } from "../../src/export/federal/f1040se-fields.js";
import { FORM_8582_FIELDS, mapForm8582Fields } from "../../src/export/federal/f8582-fields.js";
import { mapVtIn111Fields } from "../../src/export/states/de-vt-field-maps.js";
import { mapMs80105Fields } from "../../src/export/states/ms-field-map.js";
import { ScheduleEPropertyInputSchema, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { applyScheduleEDepreciation } from "../../src/tax/form-8582-depreciation.js";

const d = (dollars: number): number => dollars * 100;
const prop = (overrides: Record<string, unknown> = {}) => ScheduleEPropertyInputSchema.parse({ ...overrides });
const wages = (dollars: number, owner: "primary" | "spouse" = "primary") => [
  { id: `w-${owner}`, owner, employer: "Employer", box1WagesCents: d(dollars), box2FedWithheldCents: 0 },
];

function run(overrides: Partial<TaxReturnInputDraft> = {}) {
  const result = calculateReturn(
    TaxReturnInputSchema.parse({ taxYear: 2026, filingStatus: "single", roundingMode: "cents", state: "none", ...overrides }),
  );
  expect(result.invariants).toEqual([]);
  return result;
}

const bonusAsset = (overrides: Record<string, unknown> = {}) => ({
  activity: "scheduleE" as const,
  costBasisCents: 0,
  placedInServiceDate: "2026-01-10",
  recoveryPeriodYears: 5 as const,
  bonusEligible: true,
  ...overrides,
});

describe("Form 4562 Schedule E depreciation routing edge cases", () => {
  it("single rental plus one royalty: unlinked depreciation uses the single-property max rule on the rental", () => {
    const result = run({
      w2s: wages(50_000),
      scheduleEProperties: [
        prop({ rentsReceivedCents: d(30_000), depreciationCents: d(5_000) }),
        prop({ propertyType: "6", royaltiesReceivedCents: d(10_000) }),
      ],
      form4562: { assets: [bonusAsset({ costBasisCents: d(20_000) })] },
    });
    expect(result.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(false);
    expect(result.federal.form8582?.activities).toHaveLength(1);
    expect(result.federal.form8582?.activities[0]?.netScheduleECents).toBe(d(30_000) - d(20_000));
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(20_000));
  });

  it("single rental plus royalty: manual depreciation above linked plus pool is not reduced", () => {
    const result = run({
      w2s: wages(50_000),
      scheduleEProperties: [
        prop({ rentsReceivedCents: d(30_000), depreciationCents: d(25_000) }),
        prop({ propertyType: "6", royaltiesReceivedCents: d(10_000) }),
      ],
      form4562: { assets: [bonusAsset({ costBasisCents: d(20_000) })] },
    });
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(30_000 - 25_000 + 10_000));
  });

  it("royalty-only properties: unlinked depreciation routes through additional rental with a warning, royalties untouched", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: wages(50_000),
      scheduleEProperties: [
        prop({ propertyType: "6", royaltiesReceivedCents: d(30_000) }),
        prop({ propertyType: "6", royaltiesReceivedCents: d(10_000) }),
      ],
      form4562: { assets: [bonusAsset({ costBasisCents: d(20_000) })] },
    });
    const applied = applyScheduleEDepreciation(input, calculateReturn(input).federal.form4562, 0);
    expect(applied.passiveInput.scheduleEProperties?.map((p) => p.depreciationCents)).toEqual([0, 0]);
    expect(applied.additionalRentalCents).toBe(-d(20_000));
    expect(applied.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(true);

    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.warnings.some((w) => w.code === "FORM_4562_SCHEDULE_E_UNLINKED_DEPRECIATION")).toBe(true);
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(40_000) - d(20_000));
    expect(result.federal.passiveLossDisallowedCents).toBe(0);
    const mapped = mapScheduleEFields(input, result);
    expect(mapped.divergence).toBeUndefined();
  });

  it("whole-dollar scalar Form 8582 PDF matches the engine when scalar income and depreciation are not whole dollars", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: wages(200_000),
      scheduleEOrdinaryIncomeCents: -10_049,
      scheduleEActiveRentalParticipation: true,
      form4562: { assets: [bonusAsset({ costBasisCents: 800_049 })] },
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const expectedRentalCents = -810_000;
    expect(result.federal.passiveLossDisallowedCents).toBe(-expectedRentalCents);
    const mapped = mapForm8582Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text["topmostSubform[0].Page1[0].f1_4[0]"]).toBe("8,100");
    expect(mapped.text[FORM_8582_FIELDS.line3CombinedNet]).toBe("-8,100");
  });

  it("scalar Schedule E PDF path includes Form 4562 unrouted depreciation and reconciles lines 21/22/41 with Form 8582", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      w2s: wages(200_000),
      scheduleEOrdinaryIncomeCents: d(30_000),
      scheduleEActiveRentalParticipation: true,
      form4562: { assets: [bonusAsset({ costBasisCents: d(50_000) })] },
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    expect(result.federal.passiveLossDisallowedCents).toBe(d(20_000));
    expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(0);

    const mappedE = mapScheduleEFields(input, result);
    expect(mappedE.divergence).toBeUndefined();
    expect(mappedE.text["topmostSubform[0].Page1[0].Table_Expenses[0].Line21[0].f1_89[0]"]).toBe("-20,000.00");
    expect(mappedE.text["topmostSubform[0].Page1[0].Table_Expenses[0].Line22[0].f1_92[0]"]).toBeUndefined();
    expect(mappedE.text["topmostSubform[0].Page3[0].f3_4[0]"]).toBe("0.00");

    const mapped8582 = mapForm8582Fields(input, result);
    expect(mapped8582.divergence).toBeUndefined();
    expect(mapped8582.text["topmostSubform[0].Page1[0].f1_4[0]"]).toBe("20,000.00");
    expect(mapped8582.text[FORM_8582_FIELDS.line3CombinedNet]).toBe("-20,000.00");
  });

  it("commercial (4) and land (5) property types are excluded from section 280A proration; royalties (6) stay royalties", () => {
    const days = { fairRentalDays: 100, personalUseDays: 100 };
    for (const propertyType of ["4", "5"] as const) {
      const result = run({
        w2s: wages(50_000),
        scheduleEProperties: [prop({ propertyType, rentsReceivedCents: d(20_000), repairsCents: d(5_000), ...days })],
      });
      expect(result.federal.scheduleEOrdinaryIncomeCents).toBe(d(15_000));
    }
    const royalty = run({
      w2s: wages(50_000),
      scheduleEProperties: [prop({ propertyType: "6", royaltiesReceivedCents: d(20_000), repairsCents: d(5_000), ...days })],
    });
    expect(royalty.federal.scheduleEOrdinaryIncomeCents).toBe(d(15_000));
    expect(royalty.federal.form8582?.activities ?? []).toHaveLength(0);
  });
});

function stateInput(state: "VT" | "MS", extra: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state,
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: 450_000,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 50_000 },
    ...extra,
  });
}

function stateRowOf(result: ReturnType<typeof calculateReturn>) {
  return result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0]! : result.state;
}

describe("VT and MS resident form warning precision", () => {
  it("VT IN-111 does not warn VT_CREDITS_BUNDLED for a pure self-employed child-care contribution", () => {
    const input = stateInput("VT", { scheduleCNetProfitCents: 5_000_000, scheduleCOwner: "primary" });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const rs = stateRowOf(result);
    expect(rs.lines.find((l) => l.line === "21")?.amountCents ?? 0).toBeGreaterThan(0);
    expect(result.federal.earnedIncomeCreditCents ?? 0).toBe(0);
    expect(result.federal.childAndDependentCareCreditCents ?? 0).toBe(0);
    const m = mapVtIn111Fields(input, rs, result);
    expect(m.warnings.some((w) => w.includes("VT_CREDITS_BUNDLED"))).toBe(false);
  });

  it("MS 80-105 warns MS_MFJ_COLUMN_A_BUNDLED only when MFJ spouse income lands in Column A", () => {
    const spouseW2 = {
      id: "w-spouse",
      owner: "spouse" as const,
      employer: "Spouse Employer",
      box1WagesCents: d(20_000),
      box2FedWithheldCents: 0,
      state: "MS" as const,
      box16StateWagesCents: d(20_000),
      box17StateWithheldCents: 0,
    };
    const mfjInput = stateInput("MS", { filingStatus: "mfj", w2s: [...stateInput("MS").w2s!, spouseW2] });
    const mfjResult = calculateReturn(mfjInput);
    expect(mfjResult.invariants).toEqual([]);
    const mfjMapped = mapMs80105Fields(mfjInput, stateRowOf(mfjResult), mfjResult);
    expect(mfjMapped.warnings.some((w) => w.includes("MS_MFJ_COLUMN_A_BUNDLED"))).toBe(true);

    const singleEarnerInput = stateInput("MS", { filingStatus: "mfj" });
    const singleEarnerResult = calculateReturn(singleEarnerInput);
    expect(
      mapMs80105Fields(singleEarnerInput, stateRowOf(singleEarnerResult), singleEarnerResult).warnings.some((w) =>
        w.includes("MS_MFJ_COLUMN_A_BUNDLED"),
      ),
    ).toBe(false);

    const singleInput = stateInput("MS", { w2s: [...stateInput("MS").w2s!, spouseW2] });
    const singleResult = calculateReturn(singleInput);
    expect(
      mapMs80105Fields(singleInput, stateRowOf(singleResult), singleResult).warnings.some((w) => w.includes("MS_MFJ_COLUMN_A_BUNDLED")),
    ).toBe(false);
  });

  it("MS 80-105 warns MS_MFJ_COLUMN_A_BUNDLED for spouse NEC, spouse Schedule C business, and spouse investment/1099-R income on MFJ", () => {
    const warns = (extra: Partial<TaxReturnInputDraft>): boolean => {
      const input = stateInput("MS", { filingStatus: "mfj", ...extra });
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      return mapMs80105Fields(input, stateRowOf(result), result).warnings.some((w) => w.includes("MS_MFJ_COLUMN_A_BUNDLED"));
    };
    expect(
      warns({ form1099Necs: [{ id: "nec-spouse", payer: "Client Co", owner: "spouse", box1NonemployeeCompensationCents: d(15_000) }] }),
    ).toBe(true);
    expect(warns({ scheduleCBusinesses: [{ owner: "spouse", grossReceiptsCents: d(20_000) }] })).toBe(true);
    expect(warns({ form1099Ints: [{ id: "int-spouse", payer: "Bank", owner: "spouse", box1InterestCents: d(5_000) }] })).toBe(true);
    expect(
      warns({
        form1099Rs: [
          {
            id: "r-spouse",
            payer: "Pension Co",
            owner: "spouse",
            box1GrossDistributionCents: d(10_000),
            box2aTaxableAmountCents: d(10_000),
            box7DistributionCode: "7",
          },
        ],
      }),
    ).toBe(true);
    expect(warns({})).toBe(false);
  });
});

describe("Scalar Schedule E wholeDollar 1099-MISC + Form 4562 parity and extra MS spouse triggers", () => {
  it("rounds 1099-MISC rents to whole dollars before subtracting Form 4562 unrouted depreciation on Schedule E PDF", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2026,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w2-1", owner: "primary", employer: "Co", box1WagesCents: d(50_000), box2FedWithheldCents: 0 }],
      form1099Miscs: [{ id: "misc-1", payer: "Renter", box1RentsCents: 50 }],
      scheduleEActiveRentalParticipation: true,
      form4562: { assets: [bonusAsset({ costBasisCents: d(8_000) })] },
    });
    const r = calculateReturn(input);
    const se = mapScheduleEFields(input, r);
    expect(r.federal.scheduleEOrdinaryIncomeCents).toBe(-799_900);
    expect(se.divergence).toBeUndefined();
    expect(se.text["topmostSubform[0].Page1[0].Table_Expenses[0].Line21[0].f1_89[0]"]).toBe("-7,999");
    expect(se.text["topmostSubform[0].Page3[0].f3_4[0]"]).toBe("-7,999");
  });

  it("triggers MS_MFJ_COLUMN_A_BUNDLED for spouse 1099-Q, 1099-SA, Form 4137, Form 8919, and 1099-INT box 3 on MFJ only", () => {
    const cases: Partial<TaxReturnInputDraft>[] = [
      {
        form1099Qs: [
          {
            owner: "spouse",
            accountType: "529",
            box1GrossDistributionCents: d(5_000),
            box2EarningsCents: d(1_000),
            box3BasisCents: d(4_000),
          },
        ],
      },
      { form1099SAs: [{ owner: "spouse", box1GrossDistributionCents: d(2_000), qualifiedMedicalExpensesCents: 0 }] },
      { form4137: { owner: "spouse", cashTipsReceivedCents: d(1_000), tipsReportedToEmployerCents: 0 } },
      { form8919: { owner: "spouse", reasonCode: "G", totalWagesCents: d(3_000) } },
      { form1099Ints: [{ id: "int-t", owner: "spouse", payer: "Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(1_500) }] },
    ];
    for (const extra of cases) {
      const mfjInput = stateInput("MS", { filingStatus: "mfj", ...extra });
      const mfjResult = calculateReturn(mfjInput);
      expect(
        mapMs80105Fields(mfjInput, stateRowOf(mfjResult), mfjResult).warnings.some((w) => w.startsWith("MS_MFJ_COLUMN_A_BUNDLED")),
      ).toBe(true);
      const singleInput = stateInput("MS", { filingStatus: "single", ...extra });
      const singleResult = calculateReturn(singleInput);
      expect(
        mapMs80105Fields(singleInput, stateRowOf(singleResult), singleResult).warnings.some((w) => w.startsWith("MS_MFJ_COLUMN_A_BUNDLED")),
      ).toBe(false);
    }
  });
});

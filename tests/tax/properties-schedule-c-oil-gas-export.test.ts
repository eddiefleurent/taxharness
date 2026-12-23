import { describe, expect, it } from "vitest";
import { scheduleCTriggered } from "../../src/export/federal/f1040sc-fields.js";
import {
  ExportReconciliationError,
  type FormFieldValues,
  formatIrsDollarString,
  mapScheduleCFields,
  reconcileOfficialPdfFields,
  SCHEDULE_C_FIELDS,
  SCHEDULE_C_PART_V_ROWS,
} from "../../src/export/index.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { TAX_YEARS, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

function allCopies(mapped: ReturnType<typeof mapScheduleCFields>): FormFieldValues[] {
  return [
    {
      text: mapped.text,
      checkboxes: mapped.checkboxes,
      warnings: mapped.warnings,
      ...(mapped.continuations && { continuations: mapped.continuations }),
    },
    ...(mapped.extraCopies?.map((copy) => copy.values) ?? []),
  ];
}

describe("Schedule C resolved safe-harbors, oil-and-gas, and reconciliation export", () => {
  it("renders a $2,000 de minimis safe harbor in Part V, Line 48, Line 27b, Line 28, and Line 31 without divergence", () => {
    const { input, result } = parseAndCalc({
      scheduleCBusinesses: [
        {
          owner: "primary",
          principalBusiness: "Design Studio",
          businessName: "Pixel Craft LLC",
          grossReceiptsCents: d(50_000),
          deMinimisSafeHarbor: {
            hasApplicableFinancialStatement: false,
            electSafeHarbor: true,
            items: [{ description: "Laptop", unitCostCents: d(2_000), quantity: 1 }],
          },
        },
      ],
    });

    expect(result.federal.scheduleCNetProfitCents).toBe(d(48_000));
    const mapped = mapScheduleCFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.extraCopies).toBeUndefined();
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[0].desc]).toBe("De minimis safe harbor (Reg. 1.263(a)-1(f))");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[0].amount]).toBe("2,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line48TotalOtherExpenses]).toBe("2,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line27bOtherExpenses]).toBe("2,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line28TotalExpenses]).toBe("2,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line29TentativeProfit]).toBe("48,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("48,000.00");

    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1040sc: allCopies(mapped) } })).not.toThrow();
  });

  it("property: business travel, phone/internet, work clothes, IRC 263A(h) creative expenses, and Augusta rule project resolved Schedule C lines", () => {
    runProperty({
      name: "schedule-c-safe-harbors-pdf-projection",
      runs: 35,
      baseSeed: 0x5c4a_2026,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        grossReceiptsCents: rng.cents(60_000, 180_000, false),
        flatTravelCents: rng.cents(0, 1_500, true),
        airfareCents: rng.cents(300, 2_500, true),
        lodgingCents: rng.cents(200, 2_000, true),
        flatUtilitiesCents: rng.cents(0, 1_000, true),
        phoneAnnualCents: rng.cents(400, 1_800, true),
        phonePct: rng.int(10, 100),
        internetAnnualCents: rng.cents(500, 1_500, true),
        internetPct: rng.int(10, 100),
        workClothesCents: rng.cents(150, 900, true),
        creativeCents: rng.cents(500, 4_000, true),
        otherExpenseCents: rng.cents(100, 1_200, true),
        augustaDays: rng.int(3, 12),
      }),
      check: (g) => {
        const { input, result } = parseAndCalc({
          taxYear: g.taxYear,
          scheduleCBusinesses: [
            {
              owner: "primary",
              businessName: "Creative Works",
              grossReceiptsCents: g.grossReceiptsCents,
              travelCents: g.flatTravelCents,
              utilitiesCents: g.flatUtilitiesCents,
              creativeExpenses263AhCents: g.creativeCents,
              otherExpenses: [{ description: "Studio software", amountCents: g.otherExpenseCents }],
              businessTravel: {
                airfareCents: g.airfareCents,
                lodgingCents: g.lodgingCents,
                awayFromTaxHome: true,
                primarilyBusiness: true,
              },
              phoneInternet: {
                phoneAnnualCents: g.phoneAnnualCents,
                phoneBusinessUsePercent: g.phonePct,
                internetAnnualCents: g.internetAnnualCents,
                internetBusinessUsePercent: g.internetPct,
              },
              workClothes: { costCents: g.workClothesCents, requiredForWork: true, notSuitableForEverydayWear: true },
              augustaRule: {
                daysRented: g.augustaDays,
                dailyFairMarketRentCents: d(1_000),
                linkedScheduleEPropertyIndex: 0,
                fairMarketRateDocumented: true,
                bonaFideBusinessMeetings: true,
              },
            },
          ],
          scheduleEProperties: [
            {
              address: "Primary Residence",
              propertyType: "1",
              fairRentalDays: g.augustaDays,
              personalUseDays: 365 - g.augustaDays,
              rentsReceivedCents: g.augustaDays * d(1_000),
            },
          ],
        });

        const oracleTravel = g.flatTravelCents + g.airfareCents + g.lodgingCents;
        const oraclePhone = Number((BigInt(g.phoneAnnualCents) * BigInt(g.phonePct) * 2n + 100n) / 200n);
        const oracleInternet = Number((BigInt(g.internetAnnualCents) * BigInt(g.internetPct) * 2n + 100n) / 200n);
        const oracleUtilities = g.flatUtilitiesCents + oraclePhone + oracleInternet;
        const oracleOther = g.otherExpenseCents + g.creativeCents + g.workClothesCents;
        const oracleTotalExp = oracleTravel + oracleUtilities + oracleOther;
        const oracleNet = g.grossReceiptsCents - oracleTotalExp;

        const mapped = mapScheduleCFields(input, result);
        expect(mapped.divergence).toBeUndefined();
        expect(mapped.extraCopies).toBeUndefined();
        expect(result.federal.scheduleCNetProfitCents).toBe(oracleNet);
        const scKey = (f25: string, n26: number) => (g.taxYear >= 2026 ? `topmostSubform[0].Page1[0].f1_${n26}[0]` : f25);
        const partVDesc = (idx: 0 | 1 | 2) =>
          g.taxYear >= 2026 ? `topmostSubform[0].Page2[0].f2_${15 + idx * 2}[0]` : SCHEDULE_C_PART_V_ROWS[idx].desc;
        expect(mapped.text[scKey(SCHEDULE_C_FIELDS.line20bRentOtherProperty, 36)]).toBeUndefined();
        expect(mapped.text[scKey(SCHEDULE_C_FIELDS.line24aTravel, 40)]).toBe(formatIrsDollarString(oracleTravel, "cents"));
        expect(mapped.text[scKey(SCHEDULE_C_FIELDS.line25Utilities, 42)]).toBe(formatIrsDollarString(oracleUtilities, "cents"));
        expect(mapped.text[partVDesc(0)]).toBe("Studio software");
        expect(mapped.text[partVDesc(1)]).toBe("Qualified creative expenses (IRC 263A(h))");
        expect(mapped.text[partVDesc(2)]).toBe("Specialized work clothes and uniforms (IRC 162)");
        if (g.taxYear === 2025) {
          expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1040sc: allCopies(mapped) } })).not.toThrow();
        }
      },
    });
  });

  it("attaches a populated Schedule C copy for a standalone oil-and-gas working-interest well with Line 31 equal to 3,500.00", () => {
    const { input, result } = parseAndCalc({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(80_000), box2FedWithheldCents: d(12_000) }],
      oilGasBreaks: {
        properties: [
          {
            propertyName: "Permian Basin Well #1",
            isWorkingInterest: true,
            limitedLiability: false,
            grossIncomeCents: d(10_000),
            operatingExpensesCents: d(1_000),
            intangibleDrillingCostsCents: d(4_000),
            costDepletionCents: d(500),
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        ],
      },
    });

    expect(result.federal.hasScheduleCActivity).toBe(true);
    expect(result.federal.scheduleCNetProfitCents).toBe(d(3_500));
    expect(scheduleCTriggered(input, result)).toBe(true);

    const mapped = mapScheduleCFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_C_FIELDS.lineCBusinessName]).toBe("Permian Basin Well #1");
    expect(mapped.text[SCHEDULE_C_FIELDS.line1GrossReceipts]).toBe("10,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line12Depletion]).toBe("1,500.00");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[0].desc]).toBe("Oil and gas operating expenses");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[0].amount]).toBe("1,000.00");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[1].desc]).toBe("Intangible drilling costs (IRC 263(c))");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[1].amount]).toBe("4,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line48TotalOtherExpenses]).toBe("5,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line27bOtherExpenses]).toBe("5,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line28TotalExpenses]).toBe("6,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line29TentativeProfit]).toBe("3,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("3,500.00");
    expect(mapped.checkboxes[SCHEDULE_C_FIELDS.materialParticipationYes]).toBe(true);
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1040sc: allCopies(mapped) } })).not.toThrow();
  });

  it("marks hasScheduleCActivity true for break-even standalone wells, requires manual at-risk review on losses, and excludes non-working royalties", () => {
    const breakEven = parseAndCalc({
      oilGasBreaks: {
        properties: [
          { propertyName: "Break-Even Well", isWorkingInterest: true, grossIncomeCents: d(5_000), operatingExpensesCents: d(5_000) },
        ],
      },
    });
    expect(breakEven.result.federal.scheduleCNetProfitCents).toBe(0);
    expect(breakEven.result.federal.hasScheduleCActivity).toBe(true);
    const beMapped = mapScheduleCFields(breakEven.input, breakEven.result);
    expect(beMapped.divergence).toBeUndefined();
    expect(beMapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("0.00");
    expect(() =>
      reconcileOfficialPdfFields(breakEven.input, breakEven.result, { supportingForms: { f1040sc: allCopies(beMapped) } }),
    ).not.toThrow();

    const lossAtRisk = parseAndCalc({
      oilGasBreaks: {
        properties: [
          {
            propertyName: "General Working Well",
            isWorkingInterest: true,
            limitedLiability: false,
            grossIncomeCents: d(2_000),
            intangibleDrillingCostsCents: d(6_000),
          },
          {
            propertyName: "LLC Working Well",
            isWorkingInterest: true,
            limitedLiability: true,
            grossIncomeCents: d(1_000),
            operatingExpensesCents: d(3_000),
          },
        ],
      },
    });
    const lossMapped = mapScheduleCFields(lossAtRisk.input, lossAtRisk.result);
    expect(lossMapped.manualSteps.some((step) => step.code === "SCHEDULE_C_OIL_GAS_AT_RISK")).toBe(true);
    expect(lossMapped.divergence).toBeUndefined();
    expect(lossMapped.checkboxes[SCHEDULE_C_FIELDS.line32aAllAtRisk]).toBeUndefined();
    expect(lossMapped.checkboxes[SCHEDULE_C_FIELDS.line32bSomeNotAtRisk]).toBeUndefined();
    expect(lossMapped.extraCopies?.[0]?.values.checkboxes[SCHEDULE_C_FIELDS.line32bSomeNotAtRisk]).toBeUndefined();
    expect(lossMapped.extraCopies?.[0]?.values.checkboxes[SCHEDULE_C_FIELDS.line32aAllAtRisk]).toBeUndefined();
    expect(() =>
      reconcileOfficialPdfFields(lossAtRisk.input, lossAtRisk.result, { supportingForms: { f1040sc: allCopies(lossMapped) } }),
    ).not.toThrow();

    const royaltyOnly = parseAndCalc({
      oilGasBreaks: {
        properties: [
          { propertyName: "Royalty Mineral Tract", isWorkingInterest: false, grossIncomeCents: d(8_000), costDepletionCents: d(600) },
        ],
      },
    });
    expect(royaltyOnly.result.federal.scheduleCNetProfitCents).toBe(0);
    expect(royaltyOnly.result.federal.hasScheduleCActivity).toBeUndefined();
    expect(scheduleCTriggered(royaltyOnly.input, royaltyOnly.result)).toBe(false);
    expect(Object.keys(mapScheduleCFields(royaltyOnly.input, royaltyOnly.result).text)).toHaveLength(0);
  });

  it("applies attached biz.oilGas depletion to Line 12 and IDC to Part V on the owning Schedule C copy", () => {
    const { input, result } = parseAndCalc({
      filingStatus: "mfj",
      w2s: [{ id: "w1", owner: "primary", employer: "Corp", box1WagesCents: d(100_000), box2FedWithheldCents: d(15_000) }],
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Basin Drilling Ops",
          grossReceiptsCents: d(90_000),
          depletionCents: d(200),
          suppliesCents: d(3_000),
          otherExpenses: [{ description: "Field telemetry", amountCents: d(800) }],
          oilGas: {
            propertyName: "Attached Well A",
            isWorkingInterest: true,
            grossIncomeCents: d(20_000),
            intangibleDrillingCostsCents: d(10_000),
            costDepletionCents: d(1_000),
            isIndependentProducer: true,
            percentageDepletionRatePercent: 15,
          },
        },
      ],
    });

    const attached = result.federal.oilGasBreaks?.properties[0];
    expect(attached?.source).toBe("schedule_c");
    expect(attached?.owner).toBe("primary");
    expect(attached?.businessIndex).toBe(0);
    expect(attached?.allowedDepletionCents).toBe(d(3_000));
    expect(attached?.idcDeductionCents).toBe(d(10_000));

    const mapped = mapScheduleCFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_C_FIELDS.line12Depletion]).toBe("3,200.00");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[0].desc]).toBe("Field telemetry");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[1].desc]).toBe("Intangible drilling costs (IRC 263(c))");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[1].amount]).toBe("10,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line27bOtherExpenses]).toBe("10,800.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line28TotalExpenses]).toBe("17,000.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("73,000.00");
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1040sc: allCopies(mapped) } })).not.toThrow();
  });

  it("produces no phantom scalar Schedule C copy when combining itemized safe-harbor businesses with 1099-NEC scalar income", () => {
    const withNec = parseAndCalc({
      form1099Necs: [{ id: "nec1", owner: "primary", payer: "Client A", box1NonemployeeCompensationCents: d(12_000) }],
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Advisory Practice",
          grossReceiptsCents: d(50_000),
          deMinimisSafeHarbor: {
            hasApplicableFinancialStatement: false,
            electSafeHarbor: true,
            items: [{ description: "Monitor", unitCostCents: d(1_500), quantity: 1 }],
          },
        },
      ],
    });
    const mappedWithNec = mapScheduleCFields(withNec.input, withNec.result);
    expect(mappedWithNec.divergence).toBeUndefined();
    expect(mappedWithNec.extraCopies).toHaveLength(1);
    expect(mappedWithNec.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("12,000.00");
    expect(mappedWithNec.extraCopies?.[0]?.suffix).toBe("primary_biz1");
    expect(mappedWithNec.extraCopies?.[0]?.values.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("48,500.00");
    expect(() =>
      reconcileOfficialPdfFields(withNec.input, withNec.result, { supportingForms: { f1040sc: allCopies(mappedWithNec) } }),
    ).not.toThrow();

    const zeroNec = parseAndCalc({
      form1099Necs: [{ id: "nec2", owner: "primary", payer: "Client B", box1NonemployeeCompensationCents: 0 }],
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Advisory Practice",
          grossReceiptsCents: d(50_000),
          deMinimisSafeHarbor: {
            hasApplicableFinancialStatement: false,
            electSafeHarbor: true,
            items: [{ description: "Monitor", unitCostCents: d(1_500), quantity: 1 }],
          },
        },
      ],
    });
    const mappedZeroNec = mapScheduleCFields(zeroNec.input, zeroNec.result);
    expect(mappedZeroNec.divergence).toBeUndefined();
    expect(mappedZeroNec.extraCopies).toBeUndefined();
    expect(mappedZeroNec.text[SCHEDULE_C_FIELDS.lineCBusinessName]).toBe("Advisory Practice");
    expect(mappedZeroNec.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("48,500.00");
    expect(() =>
      reconcileOfficialPdfFields(zeroNec.input, zeroNec.result, { supportingForms: { f1040sc: allCopies(mappedZeroNec) } }),
    ).not.toThrow();
  });

  it("preserves Part V overflow continuation when resolved safe-harbor and creative items exceed nine rows", () => {
    const { input, result } = parseAndCalc({
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Overflow Studio",
          grossReceiptsCents: d(100_000),
          creativeExpenses263AhCents: d(1_000),
          deMinimisSafeHarbor: {
            hasApplicableFinancialStatement: false,
            electSafeHarbor: true,
            items: [{ description: "Camera", unitCostCents: d(1_500), quantity: 1 }],
          },
          otherExpenses: Array.from({ length: 8 }, (_, idx) => ({ description: `Expense ${idx + 1}`, amountCents: d(100 * (idx + 1)) })),
        },
      ],
    });

    const mapped = mapScheduleCFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[8].desc]).toBe("Other expenses (see attached statement)");
    expect(mapped.text[SCHEDULE_C_PART_V_ROWS[8].amount]).toBe("2,500.00");
    expect(mapped.continuations).toHaveLength(1);
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: { f1040sc: allCopies(mapped) } })).not.toThrow();
  });

  it("fails fast in reconcileSupportingForms when Schedule C omits Line 27b, mismatches Line 28, or detaches", () => {
    const { input, result } = parseAndCalc({
      scheduleCBusinesses: [
        {
          owner: "primary",
          businessName: "Pixel Craft LLC",
          grossReceiptsCents: d(50_000),
          deMinimisSafeHarbor: {
            hasApplicableFinancialStatement: false,
            electSafeHarbor: true,
            items: [{ description: "Laptop", unitCostCents: d(2_000), quantity: 1 }],
          },
        },
      ],
    });
    const mapped = mapScheduleCFields(input, result);
    const baseCopy = allCopies(mapped)[0];
    if (!baseCopy) throw new Error("Missing Schedule C");

    const detachedIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, {}, detachedIssues, input);
    expect(detachedIssues.some((i) => i.code === "missing_copy" && i.field === "f1040sc")).toBe(true);
    expect(() => reconcileOfficialPdfFields(input, result, { supportingForms: {} })).toThrow(ExportReconciliationError);

    const omitted27bText = { ...baseCopy.text };
    delete omitted27bText[SCHEDULE_C_FIELDS.line27bOtherExpenses];
    const omitted27bIssues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(result, { f1040sc: [{ ...baseCopy, text: omitted27bText }] }, omitted27bIssues, input);
    expect(omitted27bIssues.some((i) => i.field === SCHEDULE_C_FIELDS.line27bOtherExpenses)).toBe(true);
    expect(omitted27bIssues.some((i) => i.field === SCHEDULE_C_FIELDS.line28TotalExpenses)).toBe(true);

    const mismatched28Issues: Parameters<typeof reconcileSupportingForms>[2] = [];
    reconcileSupportingForms(
      result,
      { f1040sc: [{ ...baseCopy, text: { ...baseCopy.text, [SCHEDULE_C_FIELDS.line28TotalExpenses]: "1,500.00" } }] },
      mismatched28Issues,
      input,
    );
    expect(mismatched28Issues.some((i) => i.field === SCHEDULE_C_FIELDS.line28TotalExpenses)).toBe(true);
    expect(mismatched28Issues.some((i) => i.field === SCHEDULE_C_FIELDS.line29TentativeProfit)).toBe(true);
  });
});

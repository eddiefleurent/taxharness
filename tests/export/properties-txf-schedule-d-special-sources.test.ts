import { describe, expect, it } from "vitest";
import { isScheduleDNotRequired, isScheduleDTriggered, printedScheduleD } from "../../src/export/federal/capital-form-amounts.js";
import { mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { FORM_8949_TOTAL_FIELDS, mapForm8949Sheets } from "../../src/export/federal/f8949-fields.js";
import { ExportReconciliationError, reconcileOfficialPdfFields, reconcileTxfExport } from "../../src/export/reconcile/runtime-reconcile.js";
import { buildFilingTransferSheet } from "../../src/export/transfer-sheet.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { buildWorkpaperBundle } from "../../src/export/workpaper/workpaper-bundle.js";
import { app } from "../../src/server/app.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number) => dollars * 100;

function roundMode(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const neg = cents < 0;
  const rounded = Math.floor((Math.abs(cents) + 50) / 100) * 100;
  return neg && rounded !== 0 ? -rounded : rounded;
}

function baseDraft(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: d(85_000), box2FedWithheldCents: d(35_000) }],
    form1099Divs: [{ id: "d1", payer: "Vanguard", box1aOrdinaryDividendsCents: d(600), box2aCapitalGainDistCents: d(1_200) }],
    capitalLots: [
      {
        id: "st1",
        source: "1099-b",
        broker: "Broker",
        description: "SHORT LOT",
        term: "short",
        covered: true,
        dateAcquired: "2025-01-10",
        dateSold: "2025-06-15",
        proceedsCents: 3_000_40,
        costBasisCents: 2_000_10,
      },
      {
        id: "lt1",
        source: "1099-b",
        broker: "Broker",
        description: "LONG LOT",
        term: "long",
        covered: true,
        dateAcquired: "2022-03-01",
        dateSold: "2025-08-20",
        proceedsCents: 5_000_60,
        costBasisCents: 3_500_20,
      },
    ],
    ...overrides,
  };
}

function assertTxfAndWorkpaperOk(draft: TaxReturnInputDraft, label: string) {
  const input = TaxReturnInputSchema.parse(draft);
  const result = calculateReturn(input);
  expect(result.invariants, label).toEqual([]);
  const txf = exportTxf(input, result);
  expect(() => reconcileTxfExport(input, result, txf), label).not.toThrow();
  const bundle = buildWorkpaperBundle(input, { mode: "full" });
  expect(bundle.ok, label).toBe(true);
  if (bundle.ok) {
    expect(
      bundle.manifest.entries.some((entry) => entry.path === "export.txf"),
      label,
    ).toBe(true);
    expect(
      bundle.manifest.omitted.some((entry) => entry.reason === "txf_reconciliation_failed"),
      label,
    ).toBe(false);
  }
  return { input, result, txf };
}

describe("property: TXF and Schedule D reconciliation across special capital gain/loss sources", () => {
  it("reconciles TXF and includes export.txf in workpaper bundles for every special Schedule D source", () => {
    const cases: Array<{ name: string; overrides: Partial<TaxReturnInputDraft>; expectField: string }> = [
      {
        name: "form6252 long-term installment sale",
        expectField: "form6252LongTermGainCents",
        overrides: {
          form6252: {
            isYearOfSale: true,
            term: "long",
            propertyType: "capital",
            sellingPriceCents: d(200_000),
            adjustedBasisCents: d(100_000),
            paymentsReceivedCurrentYearCents: d(40_000),
          },
        },
      },
      {
        name: "form6252 short-term installment sale",
        expectField: "form6252ShortTermGainCents",
        overrides: {
          form6252: {
            isYearOfSale: true,
            term: "short",
            propertyType: "capital",
            sellingPriceCents: d(100_000),
            adjustedBasisCents: d(60_000),
            paymentsReceivedCurrentYearCents: d(25_000),
          },
        },
      },
      {
        name: "form8824 long-term like-kind exchange",
        expectField: "form8824LongTermGainCents",
        overrides: {
          form8824: {
            propertyType: "capital",
            term: "long",
            isRealProperty: true,
            relinquishedBasisCents: d(100_000),
            likeKindFmvReceivedCents: d(180_000),
            cashBootReceivedCents: d(20_000),
          },
        },
      },
      {
        name: "form6781 section 1256 gain",
        expectField: "form6781LongTermGainLossCents",
        overrides: { form6781: { contracts: [{ description: "ES Futures", lossCents: 0, gainCents: d(10_000) }] } },
      },
      {
        name: "form6781 section 1256 loss",
        expectField: "form6781ShortTermGainLossCents",
        overrides: { form6781: { contracts: [{ description: "NQ Futures", lossCents: d(8_000), gainCents: 0 }] } },
      },
      {
        name: "section 1231 with partial lookback recapture",
        expectField: "form4797Section1231GainLossCents",
        overrides: { form4797Section1231GainCents: d(18_000), priorNonrecapturedSection1231LossCents: d(6_000) },
      },
      {
        name: "pass-through s-corp and partnership basis gains",
        expectField: "passThroughBasisLongTermGainCents",
        overrides: {
          sCorpBases: [
            {
              id: "sb1",
              entityName: "Alpha S-Corp",
              beginningStockBasisCents: d(5_000),
              distributionsCents: d(12_000),
              stockHeldOverOneYear: true,
            },
          ],
          partnershipBases: [
            {
              id: "pb1",
              entityName: "Beta LP",
              beginningBasisCents: d(2_000),
              distributionsCents: d(5_500),
              interestHeldOverOneYear: false,
            },
          ],
        },
      },
      {
        name: "section 1244 excess capital loss overflow",
        expectField: "section1244LongTermLossCents",
        overrides: {
          section1244: {
            losses: [
              { description: "Startup Preferred", term: "long", proceedsCents: 0, costBasisCents: d(62_000) },
              { description: "Startup Common", term: "short", proceedsCents: 0, costBasisCents: d(5_000) },
            ],
          },
        },
      },
      {
        name: "involuntary conversion gain",
        expectField: "involuntaryConversionLongTermGainCents",
        overrides: {
          involuntaryConversion: {
            propertyType: "business_or_investment",
            term: "long",
            insuranceOrCondemnationProceedsCents: d(150_000),
            adjustedBasisCents: d(90_000),
            replacementPropertyCostCents: d(130_000),
            electDeferral: true,
          },
        },
      },
      {
        name: "special capital losses worthless securities and bad debt",
        expectField: "capitalLossSpecialLongTermLossCents",
        overrides: {
          worthlessSecurities: [{ description: "Failed Co", costBasisCents: d(4_000), term: "long" }],
          nonbusinessBadDebts: [{ debtorName: "Debtor", description: "Loan", basisCents: d(2_500) }],
        },
      },
      {
        name: "form 4684 personal casualty gain",
        expectField: "form4684LongTermGainCents",
        overrides: {
          form4684: {
            sectionAEvents: [
              {
                description: "Insured Theft",
                federallyDeclaredDisaster: false,
                isQualifiedDisasterLoss: false,
                properties: [
                  {
                    description: "Collectible",
                    dateAcquired: "2020-01-01",
                    costOrAdjustedBasisCents: d(10_000),
                    insuranceOrReimbursementCents: d(16_000),
                    fmvBeforeCents: d(16_000),
                    fmvAfterCents: 0,
                  },
                ],
              },
            ],
            sectionBEvents: [],
          },
        },
      },
      {
        name: "qof inclusion event",
        expectField: "qofInclusionLongTermGainCents",
        overrides: {
          opportunityZones: {
            beginningHoldings: [],
            currentYearDeferrals: [],
            inclusionEvents: [
              {
                qofEin: "84-1111111",
                dateAcquired: "2022-05-01",
                description: "QOF Inclusion",
                shortTermDeferredGainCents: d(1_500),
                longTermDeferredGainCents: d(4_500),
              },
            ],
            endingHoldings: [],
          },
        },
      },
      {
        name: "form 4684 section B business casualty gain via section 1231",
        expectField: "form4797Section1231GainLossCents",
        overrides: {
          form4797Section1231GainCents: d(4_000),
          priorNonrecapturedSection1231LossCents: d(2_000),
          form4684: {
            sectionAEvents: [],
            sectionBEvents: [
              {
                description: "Warehouse Equipment",
                holdingPeriod: "long",
                propertyCategory: "business",
                profitMotivated: true,
                costOrAdjustedBasisCents: d(15_000),
                insuranceOrReimbursementCents: d(25_000),
                fmvBeforeCents: d(25_000),
                fmvAfterCents: 0,
              },
            ],
          },
        },
      },
      {
        name: "charitable gift annuity bargain sale gain",
        expectField: "giftAnnuityLongTermGainCents",
        overrides: {
          scheduleA: {
            charitableGiftAnnuity: {
              propertyType: "appreciated_property",
              transferFmvCents: d(100_000),
              annuityPresentValueCents: d(40_000),
              adjustedBasisCents: d(20_000),
              longTermCapitalGainProperty: true,
            },
          },
        },
      },
    ];

    for (const mode of ["cents", "wholeDollar"] as const) {
      for (const testCase of cases) {
        const { input, result } = assertTxfAndWorkpaperOk(
          baseDraft({ roundingMode: mode, ...testCase.overrides }),
          `${testCase.name} (${mode})`,
        );
        const val = Reflect.get(result.federal.scheduleD, testCase.expectField);
        expect(typeof val === "number" && val !== 0, `${testCase.name} (${mode})`).toBe(true);
        const printed = printedScheduleD(input, result.federal);
        expect(printed.line7Cents, `${testCase.name} (${mode}) line7`).toBe(result.federal.scheduleD.netShortTermGainLossCents);
        expect(printed.line15Cents, `${testCase.name} (${mode}) line15`).toBe(result.federal.scheduleD.netLongTermGainLossCents);
      }
    }
  });

  it("reconciles randomized combinations of Section 1231 recapture, Form 6781, Form 6252, and pass-through gains across rounding modes", () => {
    runProperty({
      name: "txf-special-schedule-d-combinations",
      runs: 60,
      baseSeed: 0x5c4ed001,
      generate: (rng) => ({
        mode: rng.pick<RoundingMode>(["cents", "wholeDollar"]),
        sec1231Gain: rng.int(0, 40_000) * 100 + rng.int(0, 99),
        prior1231Loss: rng.int(0, 50_000) * 100 + rng.int(0, 99),
        f6781Net: rng.int(-20_000, 20_000) * 100,
        sCorpExcess: rng.int(0, 15_000) * 100 + rng.int(0, 99),
        partnerExcess: rng.int(0, 15_000) * 100 + rng.int(0, 99),
        f6252Payment: rng.int(5_000, 25_000) * 100,
        worthlessBasis: rng.int(0, 8_000) * 100,
      }),
      check: ({ mode, sec1231Gain, prior1231Loss, f6781Net, sCorpExcess, partnerExcess, f6252Payment, worthlessBasis }) => {
        const draft = baseDraft({
          roundingMode: mode,
          form4797Section1231GainCents: sec1231Gain,
          priorNonrecapturedSection1231LossCents: prior1231Loss,
          form6781:
            f6781Net !== 0
              ? { contracts: [{ description: "Futures", gainCents: Math.max(0, f6781Net), lossCents: Math.max(0, -f6781Net) }] }
              : undefined,
          sCorpBases:
            sCorpExcess > 0
              ? [
                  {
                    id: "sb",
                    entityName: "S Corp",
                    beginningStockBasisCents: d(1_000),
                    distributionsCents: d(1_000) + sCorpExcess,
                    stockHeldOverOneYear: false,
                  },
                ]
              : [],
          partnershipBases:
            partnerExcess > 0
              ? [
                  {
                    id: "pb",
                    entityName: "Partner LP",
                    beginningBasisCents: d(1_000),
                    distributionsCents: d(1_000) + partnerExcess,
                    interestHeldOverOneYear: true,
                  },
                ]
              : [],
          form6252: {
            isYearOfSale: true,
            term: "long",
            propertyType: "capital",
            sellingPriceCents: d(100_000),
            adjustedBasisCents: d(50_000),
            paymentsReceivedCurrentYearCents: f6252Payment,
          },
          worthlessSecurities: worthlessBasis > 0 ? [{ description: "Dead Co", costBasisCents: worthlessBasis, term: "short" }] : [],
        });
        const { result } = assertTxfAndWorkpaperOk(draft, "random-combo");
        const rSec1231 = roundMode(sec1231Gain, mode);
        const rPrior = roundMode(prior1231Loss, mode);
        const expected1231ScheduleD = Math.max(0, rSec1231 - Math.min(Math.max(0, rSec1231), rPrior));
        expect(result.federal.scheduleD.form4797Section1231GainLossCents).toBe(expected1231ScheduleD);
      },
    });
  });

  it("returns HTTP 200 on POST /api/export/txf for ready returns with special Schedule D sources", async () => {
    const readyDrafts: Array<{ name: string; draft: TaxReturnInputDraft }> = [
      {
        name: "form6252",
        draft: baseDraft({
          roundingMode: "wholeDollar",
          form6252: {
            isYearOfSale: true,
            term: "long",
            propertyType: "capital",
            sellingPriceCents: d(200_000),
            adjustedBasisCents: d(100_000),
            paymentsReceivedCurrentYearCents: d(50_000),
          },
        }),
      },
      {
        name: "form8824",
        draft: baseDraft({
          roundingMode: "wholeDollar",
          form8824: {
            propertyType: "capital",
            term: "long",
            isRealProperty: true,
            relinquishedBasisCents: d(100_000),
            likeKindFmvReceivedCents: d(150_000),
            cashBootReceivedCents: d(25_000),
          },
        }),
      },
      {
        name: "form6781",
        draft: baseDraft({
          roundingMode: "wholeDollar",
          form6781: { contracts: [{ description: "CL Futures", lossCents: 0, gainCents: d(12_000) }] },
        }),
      },
      {
        name: "section1231-recapture",
        draft: baseDraft({
          roundingMode: "wholeDollar",
          scheduleDRateGainConfirmed: true,
          form4797Section1231GainCents: d(15_000),
          priorNonrecapturedSection1231LossCents: d(5_000),
        }),
      },
      {
        name: "section1244-overflow",
        draft: baseDraft({
          roundingMode: "wholeDollar",
          section1244: { losses: [{ description: "Startup Stock", term: "long", proceedsCents: 0, costBasisCents: d(65_000) }] },
        }),
      },
    ];

    for (const { name, draft } of readyDrafts) {
      const response = await app.request("http://localhost/api/export/txf", {
        method: "POST",
        headers: { "content-type": "application/json", "x-taxharness-request": "1", origin: "http://localhost" },
        body: JSON.stringify(draft),
      });
      expect(response.status, name).toBe(200);
      const body = await response.text();
      expect(body.startsWith("V042\r\n"), name).toBe(true);
    }
  });

  it("still throws ExportReconciliationError when emitted Form 8949 lots, 1099-DIV cap gains, or K-1 cap gains are dropped or tampered with", () => {
    const draft = baseDraft({
      form6781: { contracts: [{ description: "ES Futures", lossCents: 0, gainCents: d(10_000) }] },
      form4797Section1231GainCents: d(12_000),
      priorNonrecapturedSection1231LossCents: d(4_000),
      k1ShortTermCapitalGainCents: d(1_500),
      k1LongTermCapitalGainCents: d(2_500),
    });
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    const txf = exportTxf(input, result);
    expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();

    const tamperedLot = txf.replace("$3000.40", "$3001.40");
    expect(tamperedLot).not.toBe(txf);
    expect(() => reconcileTxfExport(input, result, tamperedLot)).toThrow(ExportReconciliationError);

    const droppedLot = txf.replace(/TD\r\nN321[\s\S]*?\r\n\^\r\n/, "");
    expect(droppedLot).not.toBe(txf);
    expect(() => reconcileTxfExport(input, result, droppedLot)).toThrow(ExportReconciliationError);

    const tamperedDiv = txf.replace("$1200.00", "$1205.00");
    expect(tamperedDiv).not.toBe(txf);
    expect(() => reconcileTxfExport(input, result, tamperedDiv)).toThrow(ExportReconciliationError);

    const tamperedK1St = txf.replace("N453\r\nL1\r\n$1500.00", "N453\r\nL1\r\n$1501.00");
    expect(tamperedK1St).not.toBe(txf);
    expect(() => reconcileTxfExport(input, result, tamperedK1St)).toThrow(ExportReconciliationError);

    const tamperedK1Lt = txf.replace("N454\r\nL1\r\n$2500.00", "N454\r\nL1\r\n$2501.00");
    expect(tamperedK1Lt).not.toBe(txf);
    expect(() => reconcileTxfExport(input, result, tamperedK1Lt)).toThrow(ExportReconciliationError);
  });

  it("triggers Schedule D and clears Form 1040 Line 7b when 1099-DIV reports box 2b unrecaptured 1250 or box 2d 28% gain", () => {
    for (const extra of [{ box2bUnrecap1250GainCents: d(800) }, { box2dCollectiblesGainCents: d(600) }] as const) {
      const input = TaxReturnInputSchema.parse(
        baseDraft({
          capitalLots: [],
          form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: d(500), box2aCapitalGainDistCents: d(2_000), ...extra }],
        }),
      );
      const result = calculateReturn(input);
      expect(result.invariants).toEqual([]);
      expect(isScheduleDTriggered(input, result)).toBe(true);
      expect(isScheduleDNotRequired(input, result)).toBe(false);
    }
  });

  it("places pass-through basis gains on Schedule D Lines 3 and 10 matching the pass-through transfer sheet and reconciles PDF and TXF", () => {
    runProperty({
      name: "printed-schedule-d-pass-through-basis",
      runs: 40,
      baseSeed: 0x7203_0731,
      generate: (rng) => ({
        mode: rng.pick<RoundingMode>(["cents", "wholeDollar"]),
        stExcess: rng.int(100, 20_000) * 100 + rng.int(0, 99),
        ltExcess: rng.int(100, 20_000) * 100 + rng.int(0, 99),
        includeUnreportedLots: rng.bool(),
      }),
      check: ({ mode, stExcess, ltExcess, includeUnreportedLots }) => {
        const draft = baseDraft({
          roundingMode: mode,
          capitalLots: includeUnreportedLots
            ? [
                {
                  id: "u-st",
                  source: "1099-b",
                  broker: "Broker",
                  description: "BOX C LOT",
                  term: "short",
                  covered: false,
                  reportedOn1099B: false,
                  dateAcquired: "2025-02-01",
                  dateSold: "2025-07-01",
                  proceedsCents: 1_500_40,
                  costBasisCents: 1_000_20,
                },
                {
                  id: "u-lt",
                  source: "1099-b",
                  broker: "Broker",
                  description: "BOX F LOT",
                  term: "long",
                  covered: false,
                  reportedOn1099B: false,
                  dateAcquired: "2022-02-01",
                  dateSold: "2025-07-01",
                  proceedsCents: 2_500_60,
                  costBasisCents: 1_500_10,
                },
              ]
            : [],
          form1099Divs: [],
          sCorpBases: [
            {
              id: "sb",
              entityName: "PassThrough S-Corp",
              beginningStockBasisCents: d(2_000),
              distributionsCents: d(2_000) + stExcess,
              stockHeldOverOneYear: false,
            },
          ],
          partnershipBases: [
            {
              id: "pb",
              entityName: "PassThrough LP",
              beginningBasisCents: d(3_000),
              distributionsCents: d(3_000) + ltExcess,
              interestHeldOverOneYear: true,
            },
          ],
        });
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const expectedSt = roundMode(stExcess, mode);
        const expectedLt = roundMode(ltExcess, mode);
        const expectedStLot = includeUnreportedLots ? roundMode(1_500_40, mode) - roundMode(1_000_20, mode) : 0;
        const expectedLtLot = includeUnreportedLots ? roundMode(2_500_60, mode) - roundMode(1_500_10, mode) : 0;
        const printed = printedScheduleD(input, result.federal);
        expect(printed.line3.totals.gainLossCents).toBe(expectedSt + expectedStLot);
        expect(printed.line4Cents).toBe(0);
        expect(printed.line7Cents).toBe(result.federal.scheduleD.netShortTermGainLossCents);
        expect(printed.line10.totals.gainLossCents).toBe(expectedLt + expectedLtLot);
        expect(printed.line11Cents).toBe(0);
        expect(printed.line15Cents).toBe(result.federal.scheduleD.netLongTermGainLossCents);
        expect(isScheduleDTriggered(input, result)).toBe(true);

        const transferLines = buildFilingTransferSheet(result);
        const ptLine3 = transferLines.find((row) => row.form === "Schedule D (pass-through)" && row.line === "3");
        const ptLine10 = transferLines.find((row) => row.form === "Schedule D (pass-through)" && row.line === "10");
        expect(ptLine3?.amountCents).toBe(expectedSt);
        expect(ptLine10?.amountCents).toBe(expectedLt);

        const form1040 = mapForm1040Fields(input, result);
        const scheduleD = mapScheduleDFields(input, result);
        const { sheets: form8949Sheets } = mapForm8949Sheets(input, result);
        const fmt = (cents: number) =>
          mode === "wholeDollar"
            ? (cents / 100).toLocaleString("en-US")
            : (cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
        expect(scheduleD.text[SCHEDULE_D_FIELDS.line4Form6252And8824ShortTerm]).toBeUndefined();
        expect(scheduleD.text[SCHEDULE_D_FIELDS.line11Form4797]).toBeUndefined();
        expect(scheduleD.text[SCHEDULE_D_FIELDS.line3GainLoss]).toBe(fmt(expectedSt + expectedStLot));
        expect(scheduleD.text[SCHEDULE_D_FIELDS.line10GainLoss]).toBe(fmt(expectedLt + expectedLtLot));
        const boxCSheet = form8949Sheets.find((s) => s.part1?.box === "C")?.part1;
        const boxFSheet = form8949Sheets.find((s) => s.part2?.box === "F")?.part2;
        expect(boxCSheet?.fields.text[FORM_8949_TOTAL_FIELDS.part1Proceeds]).toBe(scheduleD.text[SCHEDULE_D_FIELDS.line3Proceeds]);
        expect(boxCSheet?.fields.text[FORM_8949_TOTAL_FIELDS.part1Basis]).toBe(scheduleD.text[SCHEDULE_D_FIELDS.line3Basis]);
        expect(boxCSheet?.fields.text[FORM_8949_TOTAL_FIELDS.part1GainLoss]).toBe(scheduleD.text[SCHEDULE_D_FIELDS.line3GainLoss]);
        expect(boxFSheet?.fields.text[FORM_8949_TOTAL_FIELDS.part2Proceeds]).toBe(scheduleD.text[SCHEDULE_D_FIELDS.line10Proceeds]);
        expect(boxFSheet?.fields.text[FORM_8949_TOTAL_FIELDS.part2Basis]).toBe(scheduleD.text[SCHEDULE_D_FIELDS.line10Basis]);
        expect(boxFSheet?.fields.text[FORM_8949_TOTAL_FIELDS.part2GainLoss]).toBe(scheduleD.text[SCHEDULE_D_FIELDS.line10GainLoss]);
        expect(() =>
          reconcileOfficialPdfFields(input, result, { transferSheet: transferLines, form1040, scheduleD, form8949Sheets }),
        ).not.toThrow();
        const txf = exportTxf(input, result);
        expect(() => reconcileTxfExport(input, result, txf)).not.toThrow();
      },
    });
  });
});

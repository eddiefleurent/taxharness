import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapSchedule1Fields } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleFFields, SCHEDULE_F_FIELDS } from "../../src/export/federal/f1040sf-fields.js";
import { mapScheduleJFields, SCHEDULE_J_FIELDS } from "../../src/export/federal/f1040sj-fields.js";
import { mapScheduleSeFields, SCHEDULE_SE_FIELDS } from "../../src/export/federal/f1040sse-fields.js";
import { planSupportingForms, SUPPORTING_FORMS } from "../../src/export/federal/supporting-forms.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { reconcileSupportingForms } from "../../src/export/reconcile/runtime-reconcile-supporting.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateScheduleJ } from "../../src/tax/farm-schedule.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SUPPORTING_FORMS as TAX_SUPPORTING_FORMS } from "../../src/tax/supporting-forms.js";

function evalReturn(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode: "cents", state: "none", ...draft });
  return { input, result: calculateReturn(input) };
}

function oracleBracketTaxCents(incomeCents: number, edgesDollars: readonly number[], rates: readonly number[]): number {
  let remaining = Math.max(0, incomeCents);
  let prev = 0;
  let total = 0;
  for (let i = 0; i < rates.length && remaining > 0; i++) {
    const edge = edgesDollars[i];
    const rate = rates[i] ?? 0;
    const cap = edge !== undefined ? Math.round(edge * 100) : Number.POSITIVE_INFINITY;
    const width = cap === Number.POSITIVE_INFINITY ? remaining : Math.max(0, cap - prev);
    const slice = Math.min(remaining, width);
    total += slice * Math.round(rate * 100);
    remaining -= slice;
    prev = cap;
  }
  return Math.round(total / 100);
}

function oracleLtcgTaxCents(
  taxableCents: number,
  ltcgCents: number,
  ordinaryEdgesDollars: readonly number[],
  ltcgEdgesDollars: readonly [number, number],
): number {
  const ordinaryRates = [0.1, 0.12, 0.22, 0.24, 0.32, 0.35, 0.37];
  const pref = Math.min(Math.max(0, taxableCents), Math.max(0, ltcgCents));
  const ord = Math.max(0, taxableCents - pref);
  const ordTax = oracleBracketTaxCents(ord, ordinaryEdgesDollars, ordinaryRates);
  const zeroCap = Math.round(ltcgEdgesDollars[0] * 100);
  const fifteenCap = Math.round(ltcgEdgesDollars[1] * 100);
  const at0 = Math.min(pref, Math.max(0, zeroCap - ord));
  const at15 = Math.min(pref - at0, Math.max(0, fifteenCap - (ord + at0)));
  const at20 = Math.max(0, pref - at0 - at15);
  return Math.min(
    oracleBracketTaxCents(taxableCents, ordinaryEdgesDollars, ordinaryRates),
    ordTax + Math.round((at15 * 15 + at20 * 20) / 100),
  );
}

describe("Schedule F and IRC 175 soil and water conservation expenses", () => {
  it("caps IRC 175 conservation expenses at 25% of gross farm income and carries forward the exact excess", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 10_000_00, max: 300_000_00 }),
        fc.integer({ min: 0, max: 100_000_00 }),
        fc.integer({ min: 0, max: 30_000_00 }),
        fc.integer({ min: 0, max: 50_000_00 }),
        (raisedSales, conservation, priorCarry, otherExpenses) => {
          const { input, result } = evalReturn({
            scheduleF: {
              raisedProductsSalesCents: raisedSales,
              conservationExpensesCents: conservation,
              priorConservationCarryforwardCents: priorCarry,
              otherFarmExpensesCents: otherExpenses,
            },
          });
          const sf = result.federal.scheduleF;
          expect(sf !== undefined).toBe(true);
          if (!sf) return;
          const cap = Math.round(raisedSales / 4);
          const totalPool = conservation + priorCarry;
          const expectedDed = Math.min(totalPool, cap);
          const expectedCarry = totalPool - expectedDed;
          expect(sf.line9GrossIncomeCents).toBe(raisedSales);
          expect(sf.line12ConservationDeductionCents).toBe(expectedDed);
          expect(sf.conservationCarryforwardOutCents).toBe(expectedCarry);
          expect(sf.line34NetFarmProfitCents).toBe(raisedSales - expectedDed - otherExpenses);
          expect(result.invariants).toEqual([]);
          expect(mapSchedule1Fields(input, result).divergence).toBeUndefined();
          if (result.federal.seTaxCents > 0) {
            const seMapped = mapScheduleSeFields(input, result);
            expect(seMapped.divergence).toBeUndefined();
            const expectedFarm = formatIrsDollarString(sf.line34NetFarmProfitCents, "cents");
            expect(seMapped.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBe(expectedFarm);
            expect(seMapped.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBeUndefined();
            expect(seMapped.text[SCHEDULE_SE_FIELDS.line3Combined]).toBe(expectedFarm);
          }
          expect(SUPPORTING_FORMS.f1040sf.triggered(input, result)).toBe(true);
        },
      ),
      { numRuns: 40 },
    );
  });

  it("checks line 36a or 36b on Schedule F PDF according to allInvestmentAtRisk when farm has a net loss", () => {
    const atRisk = evalReturn({
      scheduleF: { raisedProductsSalesCents: 10_000_00, otherFarmExpensesCents: 25_000_00, allInvestmentAtRisk: true },
    });
    const atRiskFields = mapScheduleFFields(atRisk.input, atRisk.result);
    expect(atRiskFields.checkboxes[SCHEDULE_F_FIELDS.line36aAllAtRisk]).toBe(true);
    expect(atRiskFields.checkboxes[SCHEDULE_F_FIELDS.line36bSomeNotAtRisk]).toBeUndefined();

    const notAtRisk = evalReturn({
      scheduleF: { raisedProductsSalesCents: 10_000_00, otherFarmExpensesCents: 25_000_00, allInvestmentAtRisk: false },
    });
    const notAtRiskFields = mapScheduleFFields(notAtRisk.input, notAtRisk.result);
    expect(notAtRiskFields.checkboxes[SCHEDULE_F_FIELDS.line36bSomeNotAtRisk]).toBe(true);
    expect(notAtRiskFields.checkboxes[SCHEDULE_F_FIELDS.line36aAllAtRisk]).toBeUndefined();
  });

  it("computes accrual Part III lines 37-50, leaves Cash Part I blank, and flows Line 50 into IRC 175 cap, Schedule 1, and Schedule SE", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 20_000_00, max: 200_000_00 }),
        fc.integer({ min: 0, max: 15_000_00 }),
        fc.integer({ min: 0, max: 25_000_00 }),
        fc.integer({ min: 0, max: 25_000_00 }),
        fc.integer({ min: 0, max: 25_000_00 }),
        fc.integer({ min: 0, max: 30_000_00 }),
        (sales, otherInc, begInv, purchases, endInv, expenses) => {
          const { input, result } = evalReturn({
            scheduleF: {
              principalCropOrActivity: "Grain",
              activityCode: "111100",
              accountingMethod: "accrual",
              accrualPartIII: {
                salesCents: sales,
                otherIncomeCents: otherInc,
                beginningInventoryCents: begInv,
                costOfPurchasesCents: purchases,
                endingInventoryCents: endInv,
              },
              conservationExpensesCents: 10_000_00,
              otherFarmExpensesCents: expenses,
            },
          });
          const sf = result.federal.scheduleF;
          expect(sf !== undefined).toBe(true);
          if (!sf?.partIII) return;
          const line44 = sales + otherInc;
          const line47 = begInv + purchases;
          const line49 = line47 - endInv;
          const line50 = line44 - line49;
          const expectedCap = line50 > 0 ? Math.round(line50 / 4) : 0;
          const expectedCons = Math.min(10_000_00, expectedCap);
          const expectedNet = line50 - expectedCons - expenses;

          expect(sf.partIII.line44SubtotalIncomeCents).toBe(line44);
          expect(sf.partIII.line47TotalInventoryCents).toBe(line47);
          expect(sf.partIII.line49CostOfProductsSoldCents).toBe(line49);
          expect(sf.partIII.line50GrossIncomeCents).toBe(line50);
          expect(sf.line9GrossIncomeCents).toBe(line50);
          expect(sf.conservationCapCents).toBe(expectedCap);
          expect(sf.line34NetFarmProfitCents).toBe(expectedNet);
          expect(result.invariants).toEqual([]);

          const mapped = mapScheduleFFields(input, result);
          expect(mapped.divergence).toBeUndefined();
          expect(mapped.checkboxes[SCHEDULE_F_FIELDS.accountingAccrual]).toBe(true);
          expect(mapped.checkboxes[SCHEDULE_F_FIELDS.accountingCash]).toBeUndefined();
          expect(mapped.text[SCHEDULE_F_FIELDS.line1aPurchasedLivestockSales]).toBeUndefined();
          expect(mapped.text[SCHEDULE_F_FIELDS.line2RaisedSales]).toBeUndefined();
          expect(mapped.text[SCHEDULE_F_FIELDS.line9GrossIncome]).toBeUndefined();
          expect(mapped.text[SCHEDULE_F_FIELDS.line50GrossIncome] !== undefined).toBe(true);

          const issues: ExportReconciliationIssue[] = [];
          reconcileSupportingForms(result, { f1040sf: mapped, f1040s1: mapSchedule1Fields(input, result) }, issues, input);
          expect(issues).toEqual([]);
        },
      ),
      { numRuns: 30 },
    );
  });

  it("routes Schedule F profit/loss to Schedule SE Line 1a, nonfarm profit to Line 2, and combined profit to Line 3", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: -30_000_00, max: 80_000_00 }),
        fc.integer({ min: 0, max: 80_000_00 }),
        (farmNetCents, nonfarmProfitCents) => {
          fc.pre(farmNetCents + nonfarmProfitCents >= 1_000_00);
          const farmSalesCents = farmNetCents >= 0 ? farmNetCents + 10_000_00 : 10_000_00;
          const farmExpensesCents = farmNetCents >= 0 ? 10_000_00 : 10_000_00 - farmNetCents;
          const { input, result } = evalReturn({
            scheduleF: { raisedProductsSalesCents: farmSalesCents, otherFarmExpensesCents: farmExpensesCents },
            scheduleCNetProfitCents: nonfarmProfitCents,
          });
          const seMapped = mapScheduleSeFields(input, result);
          expect(seMapped.divergence).toBeUndefined();
          expect(seMapped.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBe(
            farmNetCents !== 0 ? formatIrsDollarString(farmNetCents, "cents") : undefined,
          );
          expect(seMapped.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBe(
            nonfarmProfitCents !== 0 ? formatIrsDollarString(nonfarmProfitCents, "cents") : undefined,
          );
          expect(seMapped.text[SCHEDULE_SE_FIELDS.line3Combined]).toBe(formatIrsDollarString(farmNetCents + nonfarmProfitCents, "cents"));
        },
      ),
      { numRuns: 40 },
    );

    const clergyAndFarm = evalReturn({
      scheduleF: { raisedProductsSalesCents: 30_000_00 },
      scheduleCBusinesses: [{ owner: "primary", principalBusiness: "Ministry & Consulting", grossReceiptsCents: 60_000_00 }],
      clergyTax: { owner: "primary", housingAllowanceCents: 12_000_00, form4361Approved: true, ministerialScheduleCProfitCents: 40_000_00 },
    });
    const clergySe = mapScheduleSeFields(clergyAndFarm.input, clergyAndFarm.result);
    expect(clergySe.divergence).toBeUndefined();
    expect(clergySe.text[SCHEDULE_SE_FIELDS.line1aFarmProfit]).toBe("30,000.00");
    expect(clergySe.text[SCHEDULE_SE_FIELDS.line2NetProfit]).toBe("20,000.00");
    expect(clergySe.text[SCHEDULE_SE_FIELDS.line3Combined]).toBe("50,000.00");
  });

  it("emits a divergence reason and marks readiness draft when accrual Schedule F omits Part III inputs", () => {
    const { input, result } = evalReturn({
      roundingMode: "wholeDollar",
      scheduleF: { accountingMethod: "accrual", raisedProductsSalesCents: 60_000_00, otherFarmExpensesCents: 15_000_00 },
    });
    const plan = planSupportingForms(input, result, { f1040sf: new Uint8Array([1]) });
    expect(plan.attached.has("f1040sf")).toBe(false);
    expect(plan.reasons.some((r) => r.code === "SCHEDULE_F_ACCRUAL_PART_III_MISSING")).toBe(true);
    const readiness = filingReadiness(input, result, plan.reasons);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "SCHEDULE_F_ACCRUAL_PART_III_MISSING")).toBe(true);
  });
});

describe("Schedule J farm income averaging (IRC 1301)", () => {
  it("never increases income tax above regular bracket tax and triggers Schedule J when beneficial", () => {
    const spike = evalReturn({
      scheduleF: { raisedProductsSalesCents: 220_000_00, otherFarmExpensesCents: 40_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 120_000_00,
        baseYear1TaxableIncomeCents: 10_000_00,
        baseYear1TaxCents: 1_000_00,
        baseYear2TaxableIncomeCents: 12_000_00,
        baseYear2TaxCents: 1_220_00,
        baseYear3TaxableIncomeCents: 15_000_00,
        baseYear3TaxCents: 1_568_00,
      },
    });
    const sj = spike.result.federal.scheduleJ;
    expect(sj !== undefined).toBe(true);
    if (!sj) return;
    expect(sj.applied).toBe(true);
    expect(sj.taxSavingsCents).toBeGreaterThan(0);
    expect(sj.line23ScheduleJTaxCents).toBeLessThan(sj.regularIncomeTaxCents);
    expect(spike.result.federal.incomeTaxCents).toBe(sj.line23ScheduleJTaxCents);
    expect(SUPPORTING_FORMS.f1040sj.triggered(spike.input, spike.result)).toBe(true);
    expect(spike.result.invariants).toEqual([]);

    const noBenefit = evalReturn({
      scheduleF: { raisedProductsSalesCents: 40_000_00, otherFarmExpensesCents: 10_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 10_000_00,
        baseYear1TaxableIncomeCents: 400_000_00,
        baseYear1TaxCents: 112_000_00,
        baseYear2TaxableIncomeCents: 400_000_00,
        baseYear2TaxCents: 110_000_00,
        baseYear3TaxableIncomeCents: 400_000_00,
        baseYear3TaxCents: 108_000_00,
      },
    });
    expect(noBenefit.result.federal.scheduleJ?.applied).toBe(false);
    expect(noBenefit.result.federal.scheduleJ?.taxSavingsCents).toBe(0);
    expect(SUPPORTING_FORMS.f1040sj.triggered(noBenefit.input, noBenefit.result)).toBe(false);
    const jEntry = TAX_SUPPORTING_FORMS.find((form) => form.formCode === "J");
    expect(jEntry?.hasPdfFieldMap).toBe(true);
    expect(jEntry?.isRequired(spike.result.federal)).toBe(true);
    expect(jEntry?.isRequired(noBenefit.result.federal)).toBe(false);
  });

  it("computes Line 4 with preferential capital gain rates ($3,795.42 on 2025 single reproduction) and allocates explicitly elected farm gains", () => {
    const { input, result } = evalReturn({
      scheduleF: { raisedProductsSalesCents: 150_000_00 },
      capitalLots: [
        {
          id: "ltcg-1",
          source: "1099-b",
          broker: "Broker",
          description: "Long-term farm land",
          dateAcquired: "2020-01-01",
          dateSold: "2025-06-01",
          term: "long",
          proceedsCents: 100_000_00,
          costBasisCents: 0,
        },
      ],
      scheduleJ: {
        electedFarmIncomeCents: 136_814_08,
        electedCapitalGainCents: 26_347_18,
        baseYear1TaxableIncomeCents: 20_000_00,
        baseYear1TaxCents: 2_194_50,
        baseYear2TaxableIncomeCents: 20_000_00,
        baseYear2TaxCents: 2_180_00,
        baseYear3TaxableIncomeCents: 20_000_00,
        baseYear3TaxCents: 2_168_00,
      },
    });
    const sj = result.federal.scheduleJ;
    expect(sj !== undefined).toBe(true);
    if (!sj) return;
    expect(sj.line3AdjustedTaxableIncomeCents).toBe(73_652_82);
    expect(sj.line4CurrentYearTaxCents).toBe(3_795_42);
    expect(sj.line2bElectedCapitalGainCents).toBe(26_347_18);
    expect(sj.applied).toBe(true);
    const pdfFields = mapScheduleJFields(input, result);
    expect(pdfFields.text[SCHEDULE_J_FIELDS.line2bElectedCapitalGain]).toBe("26,347.18");
    expect(pdfFields.text[SCHEDULE_J_FIELDS.line2cElectedUnrecapturedSection1250Gain]).toBeUndefined();
  });

  it("applies preferential capital gain rates to Line 4 and base-year Lines 8, 12, and 16 with explicit Line 2b/2c and base-year gains", () => {
    const ordinary2025Single = [11_925, 48_475, 103_350, 197_300, 250_525, 626_350];
    const ltcg2025Single: [number, number] = [48_350, 533_400];
    const ordinary2022Single = [10_275, 41_775, 89_075, 170_050, 215_950, 539_900];
    const ltcg2022Single: [number, number] = [41_675, 459_750];

    fc.assert(
      fc.property(
        fc.integer({ min: 40_000_00, max: 140_000_00 }),
        fc.integer({ min: 10_000_00, max: 90_000_00 }),
        fc.integer({ min: 0, max: 30_000_00 }),
        fc.integer({ min: 5_000_00, max: 40_000_00 }),
        (farmProfit, ltcg, electedCapGainRaw, base1Ltcg) => {
          const electedFarm = Math.min(farmProfit, 90_000_00);
          const electedCapGain = Math.min(electedCapGainRaw, ltcg, electedFarm);
          const { result } = evalReturn({
            scheduleF: { raisedProductsSalesCents: farmProfit },
            capitalLots: [
              {
                id: "cap-1",
                source: "1099-b",
                broker: "Broker",
                description: "Stock",
                dateAcquired: "2020-01-01",
                dateSold: "2025-07-01",
                term: "long",
                proceedsCents: ltcg,
                costBasisCents: 0,
              },
            ],
            scheduleJ: {
              electedFarmIncomeCents: electedFarm,
              electedCapitalGainCents: electedCapGain,
              baseYear1TaxableIncomeCents: base1Ltcg + 15_000_00,
              baseYear1TaxCents: 1_500_00,
              baseYear1NetCapitalGainCents: base1Ltcg,
              baseYear2TaxableIncomeCents: 15_000_00,
              baseYear2TaxCents: 1_500_00,
              baseYear3TaxableIncomeCents: 15_000_00,
              baseYear3TaxCents: 1_500_00,
            },
          });
          const sj = result.federal.scheduleJ;
          expect(sj !== undefined).toBe(true);
          if (!sj) return;
          expect(sj.line2bElectedCapitalGainCents).toBe(Math.min(electedCapGain, sj.line2aElectedFarmIncomeCents));
          expect(result.federal.ordinaryTaxCents + result.federal.preferentialTaxCents).toBe(result.federal.incomeTaxCents);
          const remainingLtcg = Math.max(0, ltcg - sj.line2bElectedCapitalGainCents);
          const expectedLine4 = oracleLtcgTaxCents(sj.line3AdjustedTaxableIncomeCents, remainingLtcg, ordinary2025Single, ltcg2025Single);
          expect(sj.line4CurrentYearTaxCents).toBe(expectedLine4);
          const oneThirdCap = Math.round(sj.line2bElectedCapitalGainCents / 3);
          const expectedBase1 = oracleLtcgTaxCents(
            sj.baseYears[0].combinedTaxableIncomeCents,
            base1Ltcg + oneThirdCap,
            ordinary2022Single,
            ltcg2022Single,
          );
          expect(sj.baseYears[0].recomputedTaxCents).toBe(expectedBase1);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("isolates Form 6251 AMT from Schedule J savings under IRC 55(c)(2) while anchoring Form 1040 Line 16 and Form 8801 to Schedule J tax", () => {
    const { result } = evalReturn({
      scheduleF: { raisedProductsSalesCents: 300_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 240_000_00,
        baseYear1TaxableIncomeCents: 20_000_00,
        baseYear1TaxCents: 2_200_00,
        baseYear2TaxableIncomeCents: 20_000_00,
        baseYear2TaxCents: 2_200_00,
        baseYear3TaxableIncomeCents: 20_000_00,
        baseYear3TaxCents: 2_200_00,
      },
    });
    expect(result.federal.amtCents).toBe(0);
    expect(result.federal.form6251).toBeUndefined();
    expect(result.federal.incomeTaxCents).toBe(48_967_75);
    expect(result.federal.scheduleJ?.applied).toBe(true);
    expect(result.federal.scheduleJ?.line23ScheduleJTaxCents).toBe(48_967_75);

    const withPriorAmtCredit = evalReturn({
      scheduleF: { raisedProductsSalesCents: 300_000_00 },
      priorYearAmtCreditCents: 5_000_00,
      scheduleJ: {
        electedFarmIncomeCents: 240_000_00,
        baseYear1TaxableIncomeCents: 20_000_00,
        baseYear1TaxCents: 2_200_00,
        baseYear2TaxableIncomeCents: 20_000_00,
        baseYear2TaxCents: 2_200_00,
        baseYear3TaxableIncomeCents: 20_000_00,
        baseYear3TaxCents: 2_200_00,
      },
    });
    expect(withPriorAmtCredit.result.federal.amtCents).toBe(0);
    expect(withPriorAmtCredit.result.federal.form6251?.form8801NetRegularTaxCents).toBe(48_967_75);
  });

  it("uses statutory 2019-2021 base-year brackets on 2022-2024 returns without approximation warnings and keeps 2024 filing readiness ready", () => {
    const input2024 = TaxReturnInputSchema.parse({
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Co",
          box1WagesCents: 120_000_00,
          box2FedWithheldCents: 50_000_00,
          box3SsWagesCents: 120_000_00,
        },
      ],
      scheduleF: { raisedProductsSalesCents: 90_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 90_000_00,
        baseYear1TaxableIncomeCents: 20_000_00,
        baseYear1TaxCents: 2_206_00,
        baseYear2TaxableIncomeCents: 20_000_00,
        baseYear2TaxCents: 2_195_00,
        baseYear3TaxableIncomeCents: 20_000_00,
        baseYear3TaxCents: 2_180_00,
      },
    });
    const res2024 = calculateReturn(input2024);
    const sj2024 = res2024.federal.scheduleJ;
    expect(sj2024 !== undefined).toBe(true);
    if (!sj2024) return;
    expect(sj2024.baseYears[0].baseYearNumber).toBe(2021);
    expect(sj2024.baseYears[0].rateYearUsed).toBe(2021);
    expect(sj2024.baseYears[0].recomputedTaxCents).toBe(6_749_00);
    expect(res2024.warnings.some((w) => w.code === "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED")).toBe(false);
    expect(filingReadiness(input2024, res2024).status).toBe("ready");

    const res2022 = evalReturn({
      taxYear: 2022,
      scheduleF: { raisedProductsSalesCents: 180_000_00 },
      scheduleJ: {
        electedFarmIncomeCents: 120_000_00,
        baseYear1TaxableIncomeCents: 20_000_00,
        baseYear1TaxCents: 2_206_00,
        baseYear2TaxableIncomeCents: 20_000_00,
        baseYear2TaxCents: 2_202_50,
        baseYear3TaxableIncomeCents: 20_000_00,
        baseYear3TaxCents: 2_201_00,
      },
    });
    expect(res2022.result.federal.scheduleJ?.baseYears.map((b) => b.rateYearUsed)).toEqual([2019, 2020, 2021]);
    expect(res2022.result.warnings.some((w) => w.code === "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED")).toBe(false);
  });

  it("blocks filing readiness with a manual step if an unsupported base year falls back to clamped brackets", () => {
    const baseInput = TaxReturnInputSchema.parse({
      taxYear: 2022,
      filingStatus: "single",
      roundingMode: "cents",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 150_000_00, box2FedWithheldCents: 40_000_00 }],
      scheduleJ: {
        electedFarmIncomeCents: 90_000_00,
        baseYear1TaxableIncomeCents: 20_000_00,
        baseYear1TaxCents: 2_200_00,
        baseYear2TaxableIncomeCents: 20_000_00,
        baseYear2TaxCents: 2_200_00,
        baseYear3TaxableIncomeCents: 20_000_00,
        baseYear3TaxCents: 2_200_00,
      },
    });
    const baseResult = calculateReturn(baseInput);
    const params2022 = taxParamsFor(2022, "single", false);
    const syntheticParams = { ...params2022, taxYear: 2021 };
    const evalSynthetic = calculateScheduleJ(
      baseInput.scheduleJ,
      baseResult.federal.taxableIncomeCents,
      baseResult.federal.incomeTaxCents,
      syntheticParams,
      "cents",
      makeLineMath("cents"),
    );
    expect(evalSynthetic !== undefined).toBe(true);
    if (!evalSynthetic) return;
    expect(evalSynthetic.result.baseYears[0].baseYearNumber).toBe(2018);
    expect(evalSynthetic.result.baseYears[0].rateYearUsed).toBe(2019);
    expect(evalSynthetic.warnings.map((w) => w.code)).toContain("SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED");
    const clampedResult = {
      ...baseResult,
      warnings: [...baseResult.warnings, ...evalSynthetic.warnings],
      warningSources: {
        federal: [...(baseResult.warningSources?.federal ?? []), ...evalSynthetic.warnings],
        multiState: baseResult.warningSources?.multiState ?? [],
      },
    };
    const readiness = filingReadiness(baseInput, clampedResult);
    expect(readiness.status).toBe("draft");
    expect(readiness.reasons.some((r) => r.code === "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED")).toBe(true);
    expect(readiness.manualSteps.some((s) => s.code === "SCHEDULE_J_PRE_2022_BASE_RATE_APPROXIMATED")).toBe(true);
  });
});

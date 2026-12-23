import { describe, expect, it } from "vitest";
import { printedScheduleD } from "../../src/export/federal/capital-form-amounts.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { mapScheduleDFields, SCHEDULE_D_FIELDS } from "../../src/export/federal/f1040sd-fields.js";
import { FORM_8959_FIELDS, mapForm8959Fields } from "../../src/export/federal/f8959-fields.js";
import { exportTxf } from "../../src/export/txf/txf-export.js";
import { form8949AdjustmentCents, form8949GainLossCents } from "../../src/tax/core/capital-adjustments.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { FILING_STATUSES, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { needsEarnedIncomeCreditReview } from "../../src/tax/earned-income-credit-review.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness, form1040ManualSteps } from "../../src/tax/family-filing-readiness.js";
import { AGED_ADDITIONAL, dollars, EIC_CHILDLESS_OTHER, wage } from "../helpers/properties-tax-export-state-helpers.js";
import { ROUNDING_MODES, runProperty, TAX_YEARS } from "../helpers/property-harness.js";

describe("federal return properties", () => {
  it("adds the per-year age-65 additional standard deduction for every filing status, MFS included", () => {
    runProperty({
      name: "aged additional standard deduction",
      runs: 160,
      baseSeed: 0xf201,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        wages: rng.int(1, 6_000_000),
        primary: rng.bool(),
        spouse: rng.bool(),
      }),
      check: ({ taxYear, filingStatus, wages, primary, spouse }) => {
        const base = calculateReturn({ taxYear, filingStatus, state: "none", w2s: [wage(wages)] });
        const agedDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state: "none",
          w2s: [wage(wages)],
          obbbDeductions: { primaryAge65OrOlder: primary, spouseAge65OrOlder: spouse },
        };
        const aged = calculateReturn(agedDraft);
        const married = filingStatus === "mfj" || filingStatus === "mfs";
        const per = married ? AGED_ADDITIONAL[taxYear].married : AGED_ADDITIONAL[taxYear].unmarried;
        const boxes = (primary ? 1 : 0) + (filingStatus === "mfj" && spouse ? 1 : 0);
        expect(aged.federal.deductionUsed).toBe("standard");
        expect(aged.federal.deductionCents).toBe(base.federal.deductionCents + boxes * per);
        expect(aged.invariants).toEqual([]);
        const steps = familyFilingReadiness(agedDraft, aged).manualSteps.map((step) => step.code);
        expect(steps).not.toContain("FORM_1040_AGE_65_BOXES");
      },
    });
  });

  it("routes a net section 1231 loss to Schedule 1 line 4 and only a gain to Schedule D line 11", () => {
    runProperty({
      name: "section 1231 split",
      runs: 120,
      baseSeed: 0xf202,
      generate: (rng) => ({ mode: rng.pick(ROUNDING_MODES), wages: rng.int(0, 20_000_000), section1231: rng.int(-5_000_000, 5_000_000) }),
      check: ({ mode, wages, section1231 }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          roundingMode: mode,
          state: "none",
          w2s: [wage(wages)],
          form4797Section1231GainCents: section1231,
        };
        const result = calculateReturn(draft);
        const line = makeLineMath(mode).line;
        const rounded = line(section1231);
        const f = result.federal;
        expect(f.scheduleD.form4797Section1231GainLossCents).toBe(Math.max(0, rounded));
        expect(f.form4797OrdinaryLossCents).toBe(Math.min(0, rounded));
        expect(f.totalIncomeCents).toBe(line(wages) + rounded);
        const input = TaxReturnInputSchema.parse(draft);
        expect(dollars(mapSchedule1Fields(input, result).text[SCHEDULE_1_FIELDS.line4OtherGainsLosses])).toBe(Math.min(0, rounded));
        expect(printedScheduleD(input, result.federal).line11Cents).toBe(Math.max(0, rounded));
      },
    });
  });

  it("applies the passive rental allowance only to rents and adds 1099-MISC royalties afterward", () => {
    runProperty({
      name: "Form 8582 rental-only netting",
      runs: 150,
      baseSeed: 0xf203,
      generate: (rng) => ({
        wages: rng.int(0, 25_000_000),
        rentalLoss: rng.int(1, 6_000_000),
        rents: rng.int(0, 2_000_000),
        royalties: rng.int(0, 6_000_000),
      }),
      check: ({ wages, rentalLoss, rents, royalties }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [wage(wages)],
          scheduleEOrdinaryIncomeCents: -rentalLoss,
          form1099Miscs: [{ id: "m", payer: "Payer", box1RentsCents: rents, box2RoyaltiesCents: royalties }],
        });
        const rental = rents - rentalLoss;
        const allowance = Math.min(2_500_000, Math.max(0, Math.floor((15_000_000 - wages - royalties + 1) / 2)));
        const deductible = rental >= 0 ? 0 : Math.min(-rental, allowance);
        expect(result.federal.scheduleEOrdinaryIncomeCents).toBe((rental >= 0 ? rental : -deductible) + royalties);
        expect(result.federal.passiveLossDisallowedCents).toBe(rental >= 0 ? 0 : -rental - deductible);
      },
    });
  });

  it("emits attachment steps for Schedule C, Schedule E, Form 8582, and Form 8995", () => {
    runProperty({
      name: "income schedule manual steps",
      runs: 120,
      baseSeed: 0xf204,
      generate: (rng) => ({
        scheduleC: rng.bool() ? rng.int(-3_000_000, 9_000_000) : 0,
        scheduleE: rng.bool() ? rng.int(-6_000_000, 6_000_000) : 0,
        wages: rng.int(0, 30_000_000),
      }),
      check: ({ scheduleC, scheduleE, wages }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          w2s: [wage(wages)],
          scheduleCNetProfitCents: scheduleC,
          scheduleEOrdinaryIncomeCents: scheduleE,
        });
        const f = result.federal;
        const codes = form1040ManualSteps(0, f).map((step) => step.code);
        expect(codes.includes("SCHEDULE_C_REQUIRED")).toBe(f.scheduleCNetProfitCents !== 0);
        expect(codes.includes("SCHEDULE_E_REQUIRED")).toBe(f.scheduleEOrdinaryIncomeCents !== 0 || f.passiveLossDisallowedCents > 0);
        expect(codes.includes("FORM_8582_REQUIRED")).toBe(f.passiveLossDisallowedCents > 0);
        expect(codes.includes("FORM_8995_REQUIRED")).toBe(f.qbiDeductionCents > 0 || f.qbiLossCarryforwardOutCents > 0);
      },
    });
  });

  it("exports TXF basis so proceeds minus basis plus wash equals the engine's Form 8949 gain", () => {
    runProperty({
      name: "TXF non-wash adjustment parity",
      runs: 150,
      baseSeed: 0xf205,
      generate: (rng) => ({
        proceeds: rng.int(0, 5_000_000),
        basis: rng.int(0, 5_000_000),
        wash: rng.bool() ? rng.int(0, 900_000) : 0,
        espp: rng.bool() ? rng.int(0, 900_000) : undefined,
        explicit: rng.bool(0.3) ? { adjustmentCents: rng.int(-900_000, 900_000), adjustmentCode: rng.pick(["B", "W", "BW", "O"]) } : {},
      }),
      check: ({ proceeds, basis, wash, espp, explicit }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2025,
          capitalLots: [
            {
              id: "l",
              source: "1099-b",
              broker: "Broker",
              description: "Asset",
              term: "long",
              proceedsCents: proceeds,
              costBasisCents: basis,
              washSaleDisallowedCents: wash,
              ...(espp !== undefined && { esppOrdinaryIncomeCents: espp }),
              ...explicit,
            },
          ],
        });
        const lot = input.capitalLots[0]!;
        const record = exportTxf(input)
          .split("\r\n^\r\n")
          .find((chunk) => chunk.startsWith("TD"))!;
        const amounts = record
          .split("\r\n")
          .filter((row) => row.startsWith("$"))
          .map((row) => dollars(row.slice(1)));
        const [txfBasis, txfProceeds, txfWash = 0] = amounts as [number, number, number?];
        expect(txfProceeds - txfBasis + txfWash).toBe(
          form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot)),
        );
      },
    });
  });

  it("computes Additional Medicare Tax as Form 8959 line 7 plus line 13 in both rounding modes", () => {
    runProperty({
      name: "Form 8959 split rounding",
      runs: 150,
      baseSeed: 0xf206,
      generate: (rng) => ({
        mode: rng.pick(ROUNDING_MODES),
        status: rng.pick(FILING_STATUSES),
        wages: rng.int(0, 40_000_000),
        se: rng.int(0, 40_000_000),
      }),
      check: ({ mode, status, wages, se }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: status,
          roundingMode: mode,
          state: "none",
          w2s: [{ ...wage(wages), box6MedicareWithheldCents: 0 }],
          scheduleCNetProfitCents: se,
        };
        const result = calculateReturn(draft);
        const fields = mapForm8959Fields(TaxReturnInputSchema.parse(draft), result);
        const line7 = dollars(fields.text[FORM_8959_FIELDS.line7WageTax]);
        const line13 = dollars(fields.text[FORM_8959_FIELDS.line13SelfEmploymentTax]);
        expect(result.federal.additionalMedicareTaxCents).toBe(line7 + line13);
        expect(fields.divergence).toBeUndefined();
      },
    });
  });

  it("excludes a spouse-owned Schedule C from every non-joint return", () => {
    runProperty({
      name: "non-joint spouse Schedule C",
      runs: 100,
      baseSeed: 0xf207,
      generate: (rng) => ({
        status: rng.pick(["single", "hoh", "mfs"] as const),
        profit: rng.int(-5_000_000, 20_000_000),
        wages: rng.int(0, 9_000_000),
      }),
      check: ({ status, profit, wages }) => {
        const result = calculateReturn({
          taxYear: 2025,
          filingStatus: status,
          state: "none",
          w2s: [wage(wages)],
          scheduleCNetProfitCents: profit,
          scheduleCOwner: "spouse",
        });
        const f = result.federal;
        expect([f.scheduleCNetProfitCents, f.seTaxCents, f.deductibleHalfSeTaxCents, f.qbiDeductionCents]).toEqual([0, 0, 0, 0]);
      },
    });
  });

  it("applies EITC review limits and the cents Tax Table gate for every supported year", () => {
    runProperty({
      name: "all-year EITC review and cents gate",
      runs: 150,
      baseSeed: 0xf208,
      generate: (rng) => ({ taxYear: rng.pick(TAX_YEARS), mode: rng.pick(ROUNDING_MODES), offset: rng.int(-1_500_000, 1_500_000) }),
      check: ({ taxYear, mode, offset }) => {
        const wages = Math.max(1, EIC_CHILDLESS_OTHER[taxYear] + offset);
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode: mode,
          state: "none",
          w2s: [wage(wages)],
          federalDependentCredits: { primaryTin: "work_ssn", dependents: [] },
        };
        const result = calculateReturn(draft);
        expect(needsEarnedIncomeCreditReview(draft, result)).toBe(result.federal.agiCents < EIC_CHILDLESS_OTHER[taxYear]);
        const codes = familyFilingReadiness(draft, result).reasons.map((reason) => reason.code);
        expect(codes.includes("CENTS_ESTIMATE")).toBe(mode === "cents");
      },
    });
  });

  it("builds whole-dollar Schedule D lines 7 and 15 from the rounded per-box rows", () => {
    runProperty({
      name: "Schedule D per-box totals",
      runs: 120,
      baseSeed: 0xf209,
      generate: (rng) => ({
        lots: Array.from({ length: rng.int(1, 8) }, (_, index) => ({
          id: `lot-${index}`,
          source: rng.pick(["1099-b", "crypto"] as const),
          broker: "Broker",
          description: "Asset",
          term: rng.pick(["short", "long"] as const),
          covered: rng.bool(),
          reportedOn1099B: rng.bool(0.8),
          proceedsCents: rng.int(0, 900_000),
          costBasisCents: rng.int(0, 900_000),
        })),
      }),
      check: ({ lots }) => {
        const draft: TaxReturnInputDraft = { taxYear: 2025, roundingMode: "wholeDollar", state: "none", capitalLots: lots };
        const result = calculateReturn(draft);
        const text = mapScheduleDFields(draft, result).text;
        const rows = (keys: readonly string[]) => keys.reduce((sum, key) => sum + dollars(text[key]), 0);
        const line7 = rows([SCHEDULE_D_FIELDS.line1bGainLoss, SCHEDULE_D_FIELDS.line2GainLoss, SCHEDULE_D_FIELDS.line3GainLoss]);
        const line15 = rows([SCHEDULE_D_FIELDS.line8bGainLoss, SCHEDULE_D_FIELDS.line9GainLoss, SCHEDULE_D_FIELDS.line10GainLoss]);
        expect(dollars(text[SCHEDULE_D_FIELDS.line7NetShortTerm])).toBe(line7);
        expect(dollars(text[SCHEDULE_D_FIELDS.line15NetLongTerm])).toBe(line15);
        expect(result.federal.scheduleD.netShortTermGainLossCents).toBe(line7);
        expect(result.federal.scheduleD.netLongTermGainLossCents).toBe(line15);
      },
    });
  });

  it("never auto-answers Schedule D line 20 when section 1231 or K-1 long-term gain may carry 25%/28% gain", () => {
    runProperty({
      name: "Schedule D line 20 rate-gain gate",
      runs: 100,
      baseSeed: 0xf20a,
      generate: (rng) => ({
        gain: rng.int(1, 9_000_000),
        section1231: rng.bool() ? rng.int(1, 900_000) : 0,
        k1: rng.bool() ? rng.int(1, 900_000) : 0,
      }),
      check: ({ gain, section1231, k1 }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          state: "none",
          form4797Section1231GainCents: section1231,
          k1LongTermCapitalGainCents: k1,
          capitalLots: [
            { id: "l", source: "1099-b", broker: "Broker", description: "Asset", term: "long", proceedsCents: gain, costBasisCents: 0 },
          ],
        };
        const result = calculateReturn(draft);
        const fields = mapScheduleDFields(draft, result);
        const review = section1231 > 0 || k1 > 0;
        expect(fields.checkboxes[SCHEDULE_D_FIELDS.line20ZeroCollectiblesYes]).toBe(!review);
        expect(fields.warnings.length > 0).toBe(review);
        const codes = familyFilingReadiness(draft, result).reasons.map((reason) => reason.code);
        expect(codes.includes("SCHEDULE_D_RATE_GAIN_REVIEW")).toBe(review);
      },
    });
  });
});

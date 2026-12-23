import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { isScheduleDTriggered, printedScheduleD } from "../../src/export/federal/capital-form-amounts.js";
import { mapSchedule1Fields, SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { FORM_4684_FIELDS, mapForm4684Fields } from "../../src/export/federal/f4684-fields.js";
import { FORM_4797_FIELDS, form4797Triggered, mapForm4797Fields } from "../../src/export/federal/f4797-fields.js";
import { reconcileBusinessInvestorBreaks } from "../../src/export/reconcile/runtime-reconcile-breaks.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm4684, calculateForm4684Income, finalizeForm4684Deductions } from "../../src/tax/form-4684.js";

function baseInput(overrides: Record<string, unknown> = {}) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 0 }],
    ...overrides,
  });
}

describe("Form 4684 Section A personal casualty gains to Schedule D and AGI", () => {
  it("routes a $100,000 Section A personal casualty gain on $100,000 wages to Schedule D and raises AGI to $200,000", () => {
    const wagesOnly = calculateReturn(baseInput());
    const withGain = calculateReturn(
      baseInput({
        form4684: {
          sectionAEvents: [
            {
              description: "Wildfire Insurance Gain",
              federallyDeclaredDisaster: true,
              properties: [
                { description: "Personal Residence", costOrAdjustedBasisCents: 200_000_00, insuranceOrReimbursementCents: 300_000_00 },
              ],
            },
          ],
        },
      }),
    );

    expect(withGain.federal.form4684?.line15NetPersonalGainCents).toBe(100_000_00);
    expect(withGain.federal.form4684?.line15LongTermPersonalGainCents).toBe(100_000_00);
    expect(withGain.federal.form4684?.line15ShortTermPersonalGainCents).toBe(0);
    expect(withGain.federal.scheduleD.form4684LongTermGainCents).toBe(100_000_00);
    expect(withGain.federal.scheduleD.netLongTermGainLossCents).toBe(100_000_00);
    expect(withGain.federal.scheduleD.allowableCapitalGainLossCents).toBe(100_000_00);
    expect(withGain.federal.agiCents).toBe(200_000_00);
    expect(withGain.federal.totalTaxCents).toBeGreaterThan(wagesOnly.federal.totalTaxCents);
    expect(withGain.federal.preferentialTaxCents).toBeGreaterThan(0);

    const parsed = baseInput({
      form4684: {
        sectionAEvents: [
          {
            description: "Wildfire Insurance Gain",
            federallyDeclaredDisaster: true,
            properties: [
              { description: "Personal Residence", costOrAdjustedBasisCents: 200_000_00, insuranceOrReimbursementCents: 300_000_00 },
            ],
          },
        ],
      },
    });
    expect(isScheduleDTriggered(parsed, withGain)).toBe(true);
    expect(printedScheduleD(parsed, withGain.federal).line11Cents).toBe(100_000_00);

    const f4684Fields = mapForm4684Fields(parsed, withGain);
    const issues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(withGain, { f4684: [f4684Fields] }, issues);
    expect(issues).toEqual([]);
  });

  it("classifies Section A personal casualty gains as short-term or long-term using acquisition and disaster dates", () => {
    const shortTermInput = baseInput({
      form4684: {
        sectionAEvents: [
          {
            description: "Short-Term Storm",
            disasterDate: "2025-06-01",
            federallyDeclaredDisaster: true,
            properties: [
              {
                description: "Boat",
                dateAcquired: "2024-06-01",
                costOrAdjustedBasisCents: 20_000_00,
                insuranceOrReimbursementCents: 50_000_00,
              },
            ],
          },
        ],
      },
    });
    const stRes = calculateReturn(shortTermInput);
    expect(stRes.federal.form4684?.line15ShortTermPersonalGainCents).toBe(30_000_00);
    expect(stRes.federal.form4684?.line15LongTermPersonalGainCents).toBe(0);
    expect(stRes.federal.scheduleD.form4684ShortTermGainCents).toBe(30_000_00);
    expect(stRes.federal.scheduleD.netShortTermGainLossCents).toBe(30_000_00);
    expect(stRes.federal.agiCents).toBe(130_000_00);
    expect(stRes.federal.preferentialTaxCents).toBe(0);
    expect(printedScheduleD(shortTermInput, stRes.federal).line4Cents).toBe(30_000_00);

    const mixedInput = baseInput({
      form4684: {
        sectionAEvents: [
          {
            description: "Mixed Holding Period Event",
            disasterDate: "2025-08-15",
            federallyDeclaredDisaster: true,
            properties: [
              {
                description: "Short-Term Asset",
                dateAcquired: "2025-01-10",
                costOrAdjustedBasisCents: 10_000_00,
                insuranceOrReimbursementCents: 30_000_00,
              },
              {
                description: "Long-Term Asset",
                dateAcquired: "2020-01-10",
                costOrAdjustedBasisCents: 10_000_00,
                insuranceOrReimbursementCents: 70_000_00,
              },
              {
                description: "Damaged Shed",
                costOrAdjustedBasisCents: 20_100_00,
                insuranceOrReimbursementCents: 0,
                fmvBeforeCents: 20_100_00,
                fmvAfterCents: 0,
              },
            ],
          },
        ],
      },
    });
    const mixedRes = calculateReturn(mixedInput);
    expect(mixedRes.federal.form4684?.line13TotalPersonalGainsCents).toBe(80_000_00);
    expect(mixedRes.federal.form4684?.line14TotalPersonalLossesCents).toBe(20_000_00);
    expect(mixedRes.federal.form4684?.line15NetPersonalGainCents).toBe(60_000_00);
    expect(mixedRes.federal.form4684?.line15ShortTermPersonalGainCents).toBe(15_000_00);
    expect(mixedRes.federal.form4684?.line15LongTermPersonalGainCents).toBe(45_000_00);
    expect(mixedRes.federal.scheduleD.netShortTermGainLossCents).toBe(15_000_00);
    expect(mixedRes.federal.scheduleD.netLongTermGainLossCents).toBe(45_000_00);
    expect(mixedRes.federal.agiCents).toBe(160_000_00);
  });

  it("coordinates IRC 1033 involuntary conversion deferral so deferred gains are not double-counted", () => {
    const res = calculateReturn(
      baseInput({
        involuntaryConversion: {
          propertyType: "other_personal",
          isFederallyDeclaredDisaster: true,
          conversionYear: 2025,
          insuranceOrCondemnationProceedsCents: 150_000_00,
          adjustedBasisCents: 100_000_00,
          replacementPropertyCostCents: 150_000_00,
          electDeferral: true,
          term: "long",
        },
        form4684: {
          sectionAEvents: [
            {
              description: "Deferred Disaster Gain",
              federallyDeclaredDisaster: true,
              properties: [
                { description: "Personal Asset", costOrAdjustedBasisCents: 100_000_00, insuranceOrReimbursementCents: 150_000_00 },
              ],
            },
          ],
        },
      }),
    );

    expect(res.federal.involuntaryConversion?.deferredGainCents).toBe(50_000_00);
    expect(res.federal.form4684?.line13TotalPersonalGainsCents).toBe(0);
    expect(res.federal.form4684?.line15NetPersonalGainCents).toBe(0);
    expect(res.federal.scheduleD.allowableCapitalGainLossCents).toBe(0);
    expect(res.federal.agiCents).toBe(100_000_00);
  });
});

describe("Form 4684 and IRC 1033 involuntary conversion report one property's gain once", () => {
  it("counts the recognized gain once for any partial deferral, IRC 121 exclusion, or business Section B overlap", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1_000, max: 50_000 }),
        fc.integer({ min: 1, max: 50_000 }),
        fc.integer({ min: 0, max: 120_000 }),
        fc.integer({ min: 0, max: 60_000 }),
        fc.constantFrom("other_personal", "principal_residence", "business_or_investment"),
        (basisDollars, gainDollars, replacementDollars, exclusionDollars, propertyType) => {
          const basisCents = basisDollars * 100;
          const proceedsCents = (basisDollars + gainDollars) * 100;
          const exclusionCents = propertyType === "principal_residence" ? exclusionDollars * 100 : 0;
          const taxableGainCents = Math.max(0, gainDollars * 100 - exclusionCents);
          const reinvestShortfallCents = Math.max(0, proceedsCents - exclusionCents - replacementDollars * 100);
          const expectedRecognizedCents = replacementDollars === 0 ? 0 : Math.min(taxableGainCents, reinvestShortfallCents);
          const property = { costOrAdjustedBasisCents: basisCents, insuranceOrReimbursementCents: proceedsCents };
          const form4684 =
            propertyType === "business_or_investment"
              ? { sectionBEvents: [{ holdingPeriod: "long", propertyCategory: "business", profitMotivated: true, ...property }] }
              : { sectionAEvents: [{ federallyDeclaredDisaster: true, properties: [property] }] };
          const res = calculateReturn(
            baseInput({
              involuntaryConversion: {
                propertyType,
                insuranceOrCondemnationProceedsCents: proceedsCents,
                adjustedBasisCents: basisCents,
                replacementPropertyCostCents: replacementDollars * 100,
                ...(propertyType === "principal_residence" && { irc121ExclusionCents: exclusionCents }),
                electDeferral: true,
                term: "long",
              },
              form4684,
            }),
          );
          expect(res.federal.involuntaryConversion?.recognizedGainCents).toBe(expectedRecognizedCents);
          expect(res.federal.form4684?.line15NetPersonalGainCents ?? 0).toBe(0);
          expect(res.federal.form4684?.sectionBLine39LongTermNetGainCents ?? 0).toBe(0);
          expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(expectedRecognizedCents);
          expect(res.federal.agiCents).toBe(100_000_00 + expectedRecognizedCents);
        },
      ),
      { numRuns: 40 },
    );
  });
});

describe("Form 4684 Section B business and income-producing netting to Form 4797, Schedule D, and AGI", () => {
  it("routes a $100,000 Section B long-term business loss on $150,000 wages to Form 4797 ordinary loss and lowers AGI to $50,000", () => {
    const input = baseInput({
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 150_000_00, box2FedWithheldCents: 0 }],
      form4684: {
        sectionBEvents: [
          {
            description: "Warehouse Equipment Fire",
            costOrAdjustedBasisCents: 100_000_00,
            insuranceOrReimbursementCents: 0,
            fmvBeforeCents: 100_000_00,
            fmvAfterCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "long",
            propertyCategory: "business",
            profitMotivated: true,
          },
        ],
      },
    });
    const res = calculateReturn(input);

    expect(res.federal.form4684?.sectionBLine38aNetLongTermBusinessCents).toBe(-100_000_00);
    expect(res.federal.form4684?.sectionBLine39LongTermNetGainCents).toBe(0);
    expect(res.federal.form4797OrdinaryLossCents).toBe(-100_000_00);
    expect(res.federal.agiCents).toBe(50_000_00);

    expect(form4797Triggered(input, res)).toBe(true);
    const f4684Fields = mapForm4684Fields(input, res);
    const f4797Fields = mapForm4797Fields(input, res);
    const s1Fields = mapSchedule1Fields(input, res);
    expect(f4684Fields.text[FORM_4684_FIELDS.line38aLongTermBusiness]).toBe("-100,000.00");
    expect(f4797Fields.text[FORM_4797_FIELDS.line14]).toBe("-100,000.00");
    expect(f4797Fields.text[FORM_4797_FIELDS.line17]).toBe("-100,000.00");
    expect(s1Fields.text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe("-100,000.00");

    const issues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(res, { f4684: [f4684Fields], f4797: [f4797Fields] }, issues);
    expect(issues).toEqual([]);
  });

  it("routes a $50,000 Section B long-term business gain on $100,000 wages through Section 1231 to Schedule D and raises AGI to $150,000", () => {
    const input = baseInput({
      form4684: {
        sectionBEvents: [
          {
            description: "Insured Commercial Building",
            costOrAdjustedBasisCents: 100_000_00,
            insuranceOrReimbursementCents: 150_000_00,
            holdingPeriod: "long",
            propertyCategory: "business",
            profitMotivated: true,
          },
        ],
      },
    });
    const res = calculateReturn(input);

    expect(res.federal.form4684?.sectionBLine36LongTermGainsCents).toBe(50_000_00);
    expect(res.federal.form4684?.sectionBLine39LongTermNetGainCents).toBe(50_000_00);
    expect(res.federal.form4797OrdinaryLossCents).toBe(0);
    expect(res.federal.scheduleD.form4797Section1231GainLossCents).toBe(50_000_00);
    expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(50_000_00);
    expect(res.federal.agiCents).toBe(150_000_00);

    const f4684Fields = mapForm4684Fields(input, res);
    expect(f4684Fields.text[FORM_4684_FIELDS.line36TotalLongTermGains]).toBe("50,000.00");
    expect(f4684Fields.text[FORM_4684_FIELDS.line39LongTermNetGain]).toBe("50,000.00");
    const issues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(res, { f4684: [f4684Fields] }, issues);
    expect(issues).toEqual([]);
  });

  it("routes $50,000 Section B short-term business gain or loss to Form 4797 ordinary income, Schedule 1 Line 4, and AGI", () => {
    const gainInput = baseInput({
      form4684: {
        sectionBEvents: [
          {
            description: "Short-Term Business Gain",
            costOrAdjustedBasisCents: 20_000_00,
            insuranceOrReimbursementCents: 70_000_00,
            holdingPeriod: "short",
            propertyCategory: "business",
            profitMotivated: true,
          },
        ],
      },
    });
    const gainRes = calculateReturn(gainInput);
    expect(gainRes.federal.form4684?.sectionBLine31NetShortTermCents).toBe(50_000_00);
    expect(gainRes.federal.form4797OrdinaryLossCents).toBe(50_000_00);
    expect(gainRes.federal.agiCents).toBe(150_000_00);
    expect(mapSchedule1Fields(gainInput, gainRes).text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe("50,000.00");
    const gain4684Fields = mapForm4684Fields(gainInput, gainRes);
    const gain4797Fields = mapForm4797Fields(gainInput, gainRes);
    expect(gain4684Fields.text[FORM_4684_FIELDS.line30ColC]).toBe("50,000.00");
    expect(gain4684Fields.text[FORM_4684_FIELDS.line31NetShortTermBusiness]).toBe("50,000.00");
    expect(gain4797Fields.text[FORM_4797_FIELDS.line14]).toBe("50,000.00");

    const lossInput = baseInput({
      form4684: {
        sectionBEvents: [
          {
            description: "Short-Term Business Loss",
            costOrAdjustedBasisCents: 50_000_00,
            insuranceOrReimbursementCents: 0,
            fmvBeforeCents: 50_000_00,
            fmvAfterCents: 0,
            isTotalLossOrTheft: true,
            holdingPeriod: "short",
            propertyCategory: "business",
            profitMotivated: true,
          },
        ],
      },
    });
    const lossRes = calculateReturn(lossInput);
    expect(lossRes.federal.form4684?.sectionBLine31NetShortTermCents).toBe(-50_000_00);
    expect(lossRes.federal.form4797OrdinaryLossCents).toBe(-50_000_00);
    expect(lossRes.federal.agiCents).toBe(50_000_00);
    expect(mapSchedule1Fields(lossInput, lossRes).text[SCHEDULE_1_FIELDS.line4OtherGainsLosses]).toBe("-50,000.00");

    const issues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(gainRes, { f4684: [gain4684Fields], f4797: [gain4797Fields] }, issues);
    expect(issues).toEqual([]);
  });

  it("matches independent statutory oracle for Section B long-term netting, Section 1231 coordination, and Schedule A Line 16 omission", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 120_000_00 }),
        fc.integer({ min: 0, max: 120_000_00 }),
        fc.integer({ min: 0, max: 120_000_00 }),
        fc.integer({ min: -100_000_00, max: 100_000_00 }),
        (ltGainCents, ltBizLossCents, ltIncomeLossCents, other1231Cents) => {
          const sectionBEvents: Record<string, unknown>[] = [];
          if (ltGainCents > 0) {
            sectionBEvents.push({
              description: "LT Business Gain",
              costOrAdjustedBasisCents: 10_000_00,
              insuranceOrReimbursementCents: 10_000_00 + ltGainCents,
              holdingPeriod: "long",
              propertyCategory: "business",
              profitMotivated: true,
            });
          }
          if (ltBizLossCents > 0) {
            sectionBEvents.push({
              description: "LT Business Loss",
              costOrAdjustedBasisCents: ltBizLossCents,
              insuranceOrReimbursementCents: 0,
              fmvBeforeCents: ltBizLossCents,
              fmvAfterCents: 0,
              isTotalLossOrTheft: true,
              holdingPeriod: "long",
              propertyCategory: "business",
              profitMotivated: true,
            });
          }
          if (ltIncomeLossCents > 0) {
            sectionBEvents.push({
              description: "LT Income-Producing Loss",
              costOrAdjustedBasisCents: ltIncomeLossCents,
              insuranceOrReimbursementCents: 0,
              fmvBeforeCents: ltIncomeLossCents,
              fmvAfterCents: 0,
              isTotalLossOrTheft: true,
              holdingPeriod: "long",
              propertyCategory: "income_producing",
              profitMotivated: true,
            });
          }
          if (sectionBEvents.length === 0) return;

          const input = baseInput({
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 200_000_00, box2FedWithheldCents: 0 }],
            form4797Section1231GainCents: other1231Cents,
            form4684: { sectionBEvents },
          });
          const res = calculateReturn(input);
          const f4684 = res.federal.form4684;
          expect(f4684 !== undefined).toBe(true);
          if (!f4684) return;

          const totalLtLosses = ltBizLossCents + ltIncomeLossCents;
          const lossesExceedGains = totalLtLosses > ltGainCents;
          const expectedLine38a = lossesExceedGains ? ltGainCents - ltBizLossCents : 0;
          const expectedLine38b = lossesExceedGains ? ltIncomeLossCents : 0;
          const expectedLine39 = lossesExceedGains ? 0 : ltGainCents - totalLtLosses;
          const net1231 = other1231Cents + expectedLine39;
          const expectedSchedD1231 = Math.max(0, net1231);
          const expectedOrdinary4797 = Math.min(0, net1231) + expectedLine38a;

          expect(f4684.sectionBLine36LongTermGainsCents).toBe(ltGainCents);
          expect(f4684.sectionBLine37LongTermLossesCents).toBe(totalLtLosses);
          expect(f4684.sectionBLine38aNetLongTermBusinessCents).toBe(expectedLine38a);
          expect(f4684.sectionBLine38bLongTermScheduleALine16Cents).toBe(expectedLine38b);
          expect(f4684.sectionBLine39LongTermNetGainCents).toBe(expectedLine39);
          expect(f4684.sectionBScheduleALine16LossCents).toBe(expectedLine38b);
          expect(res.federal.scheduleD.form4797Section1231GainLossCents).toBe(expectedSchedD1231);
          expect(res.federal.form4797OrdinaryLossCents).toBe(expectedOrdinary4797);
          expect(res.federal.agiCents).toBe(200_000_00 + expectedSchedD1231 + expectedOrdinary4797);
        },
      ),
      { numRuns: 80 },
    );
  });
});

describe("Form 4684 two-pass AGI ordering, warning deduplication, and wrapper compatibility", () => {
  it("computes the 10% AGI floor for a Section A regular disaster loss from AGI reduced by a Section B business loss", () => {
    const res = calculateReturn(
      baseInput({
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 150_000_00, box2FedWithheldCents: 0 }],
        scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 10_000_00 },
        form4684: {
          sectionAEvents: [
            {
              description: "Federal Flood",
              femaDisasterCode: "DR-4800",
              federallyDeclaredDisaster: true,
              isQualifiedDisasterLoss: false,
              properties: [
                {
                  description: "Home",
                  costOrAdjustedBasisCents: 200_000_00,
                  insuranceOrReimbursementCents: 0,
                  fmvBeforeCents: 200_000_00,
                  fmvAfterCents: 170_000_00,
                },
              ],
            },
          ],
          sectionBEvents: [
            {
              description: "Business Truck Loss",
              costOrAdjustedBasisCents: 100_000_00,
              insuranceOrReimbursementCents: 0,
              fmvBeforeCents: 100_000_00,
              fmvAfterCents: 0,
              isTotalLossOrTheft: true,
              holdingPeriod: "long",
              propertyCategory: "business",
              profitMotivated: true,
            },
          ],
        },
      }),
    );

    expect(res.federal.agiCents).toBe(50_000_00);
    expect(res.federal.form4684?.line16RemainingPersonalLossCents).toBe(29_900_00);
    expect(res.federal.form4684?.line17AgiFloorCents).toBe(5_000_00);
    expect(res.federal.form4684?.scheduleALine15CasualtyLossCents).toBe(24_900_00);
  });

  it("emits each Form 4684 warning once per return and preserves calculateForm4684 wrapper compatibility", () => {
    const parsed = baseInput({
      form4684: {
        sectionAEvents: [
          {
            description: "Non-Federal Storm",
            federallyDeclaredDisaster: false,
            irc139ReliefCents: 1_000_00,
            insuranceIncludesIrc139Relief: true,
            properties: [
              {
                description: "Car",
                costOrAdjustedBasisCents: 20_000_00,
                insuranceOrReimbursementCents: 2_000_00,
                fmvBeforeCents: 20_000_00,
                fmvAfterCents: 5_000_00,
              },
            ],
          },
        ],
        sectionBEvents: [
          {
            description: "Non-Profit Scam",
            costOrAdjustedBasisCents: 10_000_00,
            fmvBeforeCents: 10_000_00,
            fmvAfterCents: 0,
            profitMotivated: false,
          },
        ],
      },
    });
    const res = calculateReturn(parsed);

    expect(res.warnings.filter((w) => w.code === "IRC_139_RELIEF_EXCLUDED_FROM_INSURANCE")).toHaveLength(1);
    expect(res.warnings.filter((w) => w.code === "FORM_4684_NON_FEDERALLY_DECLARED_LIMITED")).toHaveLength(1);
    expect(res.warnings.filter((w) => w.code === "FORM_4684_SECTION_B_PROFIT_MOTIVE_REQUIRED")).toHaveLength(1);

    const params = taxParamsFor(2025, "single", false);
    const math = makeLineMath("cents");
    const wrapped = calculateForm4684(parsed.form4684, 100_000_00, params, math);
    const preAgi = calculateForm4684Income(parsed.form4684, params, math);
    if (!wrapped || !preAgi) {
      throw new Error("Expected Form 4684 evaluations for populated Form 4684 input");
    }
    expect(wrapped.result).toEqual(finalizeForm4684Deductions(preAgi.result, 100_000_00, math));
    expect(wrapped.warnings).toEqual(preAgi.warnings);
  });
});

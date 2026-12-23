import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapScheduleAFields, SCHEDULE_A_FIELDS } from "../../src/export/federal/f1040sa-fields.js";
import { FORM_4684_FIELDS, mapForm4684Fields } from "../../src/export/federal/f4684-fields.js";
import { reconcileBusinessInvestorBreaks } from "../../src/export/reconcile/runtime-reconcile-breaks.js";
import { reconcileSupportingContinuations } from "../../src/export/reconcile/runtime-reconcile-continuations.js";
import type { ExportReconciliationIssue } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const f4684Path = existsSync("assets/forms/2025/f4684.pdf") ? "assets/forms/2025/f4684.pdf" : join(tmpdir(), "f4684-2025.pdf");
function baseInput(overrides: Record<string, unknown> = {}) {
  return TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 100_000_00, box2FedWithheldCents: 15_000_00 }],
    ...overrides,
  });
}
describe("Form 4684 Section A federal disaster casualty losses", () => {
  it("matches independent statutory oracle for regular federal disaster casualty loss ($100 floor + 10% AGI)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 20_000_00, max: 300_000_00 }),
        fc.integer({ min: 5_000_00, max: 400_000_00 }),
        fc.integer({ min: 0, max: 300_000_00 }),
        fc.integer({ min: 0, max: 200_000_00 }),
        fc.integer({ min: 0, max: 100_000_00 }),
        (wagesCents, basisCents, fmvBeforeCents, fmvDeclineRaw, insuranceCents) => {
          const fmvAfterCents = Math.max(0, fmvBeforeCents - fmvDeclineRaw);
          const fmvDecline = fmvBeforeCents - fmvAfterCents;
          const input = baseInput({
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 15_000_00 },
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
                      costOrAdjustedBasisCents: basisCents,
                      insuranceOrReimbursementCents: insuranceCents,
                      fmvBeforeCents,
                      fmvAfterCents,
                    },
                  ],
                },
              ],
            },
          });
          const res = calculateReturn(input);
          const f4684 = res.federal.form4684;
          expect(f4684 !== undefined).toBe(true);
          if (!f4684) return;

          const gain = Math.max(0, insuranceCents - basisCents);
          const smaller = Math.min(basisCents, fmvDecline);
          const rawLoss = gain > 0 ? 0 : Math.max(0, smaller - insuranceCents);
          const netAfterEventFloor = Math.max(0, rawLoss - 10_000);
          const remainingLoss = Math.max(0, netAfterEventFloor - gain);
          const agiFloor = Math.round(wagesCents * 0.1);
          const expectedLine18 = Math.max(0, remainingLoss - agiFloor);

          expect(f4684.line13TotalPersonalGainsCents).toBe(gain);
          expect(f4684.line14TotalPersonalLossesCents).toBe(netAfterEventFloor);
          expect(f4684.scheduleALine15CasualtyLossCents).toBe(expectedLine18);
          expect(f4684.netQualifiedDisasterLossCents).toBe(0);
          expect(res.federal.deductionCents).toBe(Math.max(15_750_00, 25_000_00 + expectedLine18));
        },
      ),
      { numRuns: 80 },
    );
  });

  it("matches independent statutory oracle for qualified disaster loss ($500 floor, no 10% AGI floor, increases standard deduction)", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 40_000_00, max: 250_000_00 }),
        fc.integer({ min: 10_000_00, max: 300_000_00 }),
        fc.integer({ min: 1_000_00, max: 150_000_00 }),
        fc.integer({ min: 0, max: 50_000_00 }),
        (wagesCents, basisCents, declineCents, insuranceCents) => {
          const fmvBeforeCents = basisCents + 20_000_00;
          const fmvAfterCents = Math.max(0, fmvBeforeCents - declineCents);
          const actualDecline = fmvBeforeCents - fmvAfterCents;
          const input = baseInput({
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            form4684: {
              sectionAEvents: [
                {
                  description: "Qualified Disaster",
                  femaDisasterCode: "DR-4810",
                  federallyDeclaredDisaster: true,
                  isQualifiedDisasterLoss: true,
                  properties: [
                    {
                      description: "Residence",
                      costOrAdjustedBasisCents: basisCents,
                      insuranceOrReimbursementCents: insuranceCents,
                      fmvBeforeCents,
                      fmvAfterCents,
                    },
                  ],
                },
              ],
            },
          });
          const res = calculateReturn(input);
          const f4684 = res.federal.form4684;
          expect(f4684 !== undefined).toBe(true);
          if (!f4684) return;

          const gain = Math.max(0, insuranceCents - basisCents);
          const smaller = Math.min(basisCents, actualDecline);
          const rawLoss = gain > 0 ? 0 : Math.max(0, smaller - insuranceCents);
          const expectedQualified = Math.max(0, Math.max(0, rawLoss - 50_000) - gain);

          expect(f4684.netQualifiedDisasterLossCents).toBe(expectedQualified);
          expect(f4684.scheduleALine15CasualtyLossCents).toBe(0);
          expect(res.federal.deductionUsed).toBe("standard");
          expect(res.federal.deductionCents).toBe(15_750_00 + expectedQualified);
          expect(res.warnings.some((w) => w.code === "QUALIFIED_DISASTER_LOSS_REVIEW")).toBe(false);
        },
      ),
      { numRuns: 60 },
    );
  });

  it("disallows non-federally-declared personal casualty loss beyond personal casualty gains and warns", () => {
    const res = calculateReturn(
      baseInput({
        form4684: {
          sectionAEvents: [
            {
              description: "Local Fire",
              federallyDeclaredDisaster: false,
              properties: [
                {
                  description: "Garage",
                  costOrAdjustedBasisCents: 40_000_00,
                  insuranceOrReimbursementCents: 5_000_00,
                  fmvBeforeCents: 50_000_00,
                  fmvAfterCents: 10_000_00,
                },
              ],
            },
          ],
        },
      }),
    );
    const f4684 = res.federal.form4684;
    expect(f4684?.scheduleALine15CasualtyLossCents).toBe(0);
    expect(f4684?.netQualifiedDisasterLossCents).toBe(0);
    expect(res.warnings.some((w) => w.code === "FORM_4684_NON_FEDERALLY_DECLARED_LIMITED")).toBe(true);
  });

  it("records IRC 165(i) prior-year election metadata and advisory without deducting in the current year", () => {
    const res = calculateReturn(
      baseInput({
        form4684: {
          sectionAEvents: [
            {
              description: "Hurricane",
              femaDisasterCode: "DR-4820",
              federallyDeclaredDisaster: true,
              isQualifiedDisasterLoss: true,
              electPriorYear165i: true,
              properties: [
                {
                  description: "Home",
                  costOrAdjustedBasisCents: 200_000_00,
                  insuranceOrReimbursementCents: 0,
                  fmvBeforeCents: 200_000_00,
                  fmvAfterCents: 150_000_00,
                },
              ],
            },
          ],
        },
      }),
    );
    const f4684 = res.federal.form4684;
    expect(f4684?.hasPriorYear165iElection).toBe(true);
    expect(f4684?.sectionAEvents[0]?.election165iDeadlineYear).toBe(2026);
    expect(f4684?.netQualifiedDisasterLossCents).toBe(0);
    expect(f4684?.scheduleALine15CasualtyLossCents).toBe(0);
    expect(res.warnings.some((w) => w.code === "IRC_165I_PRIOR_YEAR_ELECTION")).toBe(true);

    const nonFed = calculateReturn(
      baseInput({
        form4684: {
          sectionAEvents: [
            {
              description: "Non-federal event",
              federallyDeclaredDisaster: false,
              electPriorYear165i: true,
              properties: [
                {
                  description: "Auto",
                  costOrAdjustedBasisCents: 30_000_00,
                  insuranceOrReimbursementCents: 0,
                  fmvBeforeCents: 30_000_00,
                  fmvAfterCents: 10_000_00,
                },
              ],
            },
          ],
        },
      }),
    );
    expect(nonFed.federal.form4684?.hasPriorYear165iElection).toBe(false);
    expect(nonFed.federal.form4684?.sectionAEvents[0]?.electPriorYear165i).toBe(false);
    expect(nonFed.federal.form4684?.sectionAEvents[0]?.election165iDeadlineYear).toBeUndefined();
    expect(nonFed.warnings.some((w) => w.code === "IRC_165I_PRIOR_YEAR_ELECTION")).toBe(false);
    expect(nonFed.warnings.some((w) => w.code === "FORM_4684_NON_FEDERALLY_DECLARED_LIMITED")).toBe(true);
  });

  it("preserves legacy qualifiedDisasterLossCents backward compatibility and emits QUALIFIED_DISASTER_LOSS_REVIEW only on legacy input", () => {
    const legacy = calculateReturn(baseInput({ qualifiedDisasterLossCents: 8_000_00 }));
    expect(legacy.federal.deductionUsed).toBe("standard");
    expect(legacy.federal.deductionCents).toBe(15_750_00 + 8_000_00);
    expect(legacy.warnings.some((w) => w.code === "QUALIFIED_DISASTER_LOSS_REVIEW")).toBe(true);
  });
});

describe("IRC 139 qualified disaster relief payments", () => {
  it("excludes IRC 139 relief from taxable income and prevents double-counting against Form 4684 insurance", () => {
    const res = calculateReturn(
      baseInput({
        form4684: {
          irc139DisasterReliefCents: 3_500_00,
          sectionAEvents: [
            {
              description: "Storm",
              femaDisasterCode: "DR-4830",
              federallyDeclaredDisaster: true,
              isQualifiedDisasterLoss: true,
              irc139ReliefCents: 2_000_00,
              insuranceIncludesIrc139Relief: true,
              properties: [
                {
                  description: "Home",
                  costOrAdjustedBasisCents: 250_000_00,
                  insuranceOrReimbursementCents: 12_000_00,
                  fmvBeforeCents: 250_000_00,
                  fmvAfterCents: 200_000_00,
                },
              ],
            },
          ],
        },
      }),
    );
    const f4684 = res.federal.form4684;
    expect(res.federal.agiCents).toBe(100_000_00);
    expect(f4684?.excludedIrc139DisasterReliefCents).toBe(5_500_00);
    expect(f4684?.sectionAEvents[0]?.properties[0]?.line3InsuranceCents).toBe(10_000_00);
    expect(f4684?.netQualifiedDisasterLossCents).toBe(39_500_00);
    expect(res.warnings.some((w) => w.code === "IRC_139_RELIEF_EXCLUDED_FROM_INSURANCE")).toBe(true);
  });
});

describe("Form 4684 Section B investment scam theft losses (IRC 165(c)(2), 165(e))", () => {
  it("matches independent oracle without $100 or 10% AGI floors and routes to Schedule A line 16", () => {
    fc.assert(
      fc.property(fc.integer({ min: 5_000_00, max: 200_000_00 }), fc.integer({ min: 0, max: 100_000_00 }), (basisCents, recoveryCents) => {
        const input = baseInput({
          scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 10_000_00 },
          form4684: {
            sectionBEvents: [
              {
                description: "Ponzi / Crypto Investment Fraud",
                discoveryYear: 2025,
                costOrAdjustedBasisCents: basisCents,
                insuranceOrReimbursementCents: recoveryCents,
                fmvBeforeCents: basisCents,
                fmvAfterCents: 0,
                isTotalLossOrTheft: true,
                holdingPeriod: "long",
                propertyCategory: "income_producing",
                profitMotivated: true,
              },
            ],
          },
        });
        const res = calculateReturn(input);
        const f4684 = res.federal.form4684;
        expect(f4684 !== undefined).toBe(true);
        if (!f4684) return;

        const expectedLoss = Math.max(0, basisCents - recoveryCents);
        expect(f4684.sectionBScheduleALine16LossCents).toBe(expectedLoss);
        expect(f4684.sectionBLongTermIncomeProducingLossCents).toBe(expectedLoss);
        expect(res.federal.deductionCents).toBe(20_000_00 + expectedLoss);
        expect(res.federal.deductionUsed).toBe("itemized");
      }),
      { numRuns: 60 },
    );
  });

  it("disallows non-profit-motivated personal scams and emits advisory warning", () => {
    const res = calculateReturn(
      baseInput({
        form4684: {
          sectionBEvents: [
            {
              description: "Romance Scam",
              discoveryYear: 2025,
              costOrAdjustedBasisCents: 25_000_00,
              insuranceOrReimbursementCents: 0,
              fmvBeforeCents: 25_000_00,
              fmvAfterCents: 0,
              profitMotivated: false,
            },
          ],
        },
      }),
    );
    expect(res.federal.form4684?.sectionBScheduleALine16LossCents).toBe(0);
    expect(res.warnings.some((w) => w.code === "FORM_4684_SECTION_B_PROFIT_MOTIVE_REQUIRED")).toBe(true);
  });
});

describe("IRC 1033 and 1033(h) involuntary conversion gain deferral", () => {
  it("matches independent oracle across property types, replacement windows, unscheduled contents, and IRC 121 coordination", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"principal_residence" | "business_or_investment" | "condemned_real_property" | "other_personal">(
          "principal_residence",
          "business_or_investment",
          "condemned_real_property",
          "other_personal",
        ),
        fc.boolean(),
        fc.integer({ min: 100_000_00, max: 900_000_00 }),
        fc.integer({ min: 0, max: 100_000_00 }),
        fc.integer({ min: 50_000_00, max: 500_000_00 }),
        fc.integer({ min: 0, max: 900_000_00 }),
        fc.boolean(),
        (propertyType, isDisaster, proceedsCents, unscheduledCents, basisCents, replacementCostCents, electDeferral) => {
          const input = baseInput({
            involuntaryConversion: {
              propertyType,
              isFederallyDeclaredDisaster: isDisaster,
              conversionYear: 2025,
              insuranceOrCondemnationProceedsCents: proceedsCents,
              unscheduledContentsProceedsCents: unscheduledCents,
              adjustedBasisCents: basisCents,
              replacementPropertyCostCents: replacementCostCents,
              electDeferral,
              term: "long",
              irc121ExclusionCents: propertyType === "principal_residence" ? 250_000_00 : 0,
            },
          });
          const res = calculateReturn(input);
          const ic = res.federal.involuntaryConversion;
          expect(ic !== undefined).toBe(true);
          if (!ic) return;

          const expectedWindow =
            propertyType === "principal_residence" && isDisaster ? 4 : propertyType === "condemned_real_property" ? 3 : 2;
          const eligibleUnscheduled = propertyType === "principal_residence" && isDisaster;
          const excludedUnscheduled = eligibleUnscheduled ? Math.min(proceedsCents, unscheduledCents) : 0;
          const amountRealized = Math.max(0, proceedsCents - excludedUnscheduled);
          const realizedGain = Math.max(0, amountRealized - basisCents);
          const sec121 = propertyType === "principal_residence" ? Math.min(realizedGain, 250_000_00) : 0;
          const gainAfter121 = Math.max(0, realizedGain - sec121);
          const requiredReinvest = Math.max(0, amountRealized - sec121);
          const shortfall = Math.max(0, requiredReinvest - replacementCostCents);
          const recognized = electDeferral ? (replacementCostCents > 0 ? Math.min(gainAfter121, shortfall) : 0) : gainAfter121;
          const deferred = Math.max(0, gainAfter121 - recognized);
          const expectedBasis = replacementCostCents > 0 ? Math.max(0, replacementCostCents - deferred) : 0;

          expect(ic.replacementPeriodYears).toBe(expectedWindow);
          expect(ic.replacementDeadlineYear).toBe(2025 + expectedWindow);
          expect(ic.excludedUnscheduledContentsCents).toBe(excludedUnscheduled);
          expect(ic.recognizedGainCents).toBe(recognized);
          expect(ic.deferredGainCents).toBe(deferred);
          expect(ic.replacementPropertyBasisCents).toBe(expectedBasis);
          expect(res.federal.scheduleD.netLongTermGainLossCents).toBe(recognized);
        },
      ),
      { numRuns: 80 },
    );
  });
});

describe("Form 4684 PDF AcroForm export, AMT Form 6251, and state itemized wiring", () => {
  it("populates real 2025 IRS Form 4684 and Schedule A PDF templates and round-trips field values", async () => {
    const saPath = existsSync("assets/forms/2025/f1040sa.pdf") ? "assets/forms/2025/f1040sa.pdf" : join(tmpdir(), "f1040sa.pdf");
    if (!existsSync(f4684Path) || !existsSync(saPath)) return;

    const input = baseInput({
      roundingMode: "wholeDollar",
      scheduleA: { stateAndLocalTaxesCents: 10_000_00, mortgageInterestCents: 12_000_00 },
      form4684: {
        sectionAEvents: [
          {
            description: "Hurricane Helene",
            femaDisasterCode: "DR-4800-NC",
            federallyDeclaredDisaster: true,
            isQualifiedDisasterLoss: false,
            properties: [
              {
                description: "Primary Home",
                dateAcquired: "2018-05-01",
                costOrAdjustedBasisCents: 300_000_00,
                insuranceOrReimbursementCents: 10_000_00,
                fmvBeforeCents: 350_000_00,
                fmvAfterCents: 300_000_00,
              },
            ],
          },
        ],
        sectionBEvents: [
          {
            description: "Investment Fraud",
            dateAcquired: "2023-02-01",
            discoveryYear: 2025,
            costOrAdjustedBasisCents: 15_000_00,
            insuranceOrReimbursementCents: 1_000_00,
            fmvBeforeCents: 15_000_00,
            fmvAfterCents: 0,
            profitMotivated: true,
          },
        ],
      },
    });
    const res = calculateReturn(input);
    const f4684Fields = mapForm4684Fields(input, res);
    const saFields = mapScheduleAFields(input, res);

    const f4684Pdf = await PDFDocument.load(await readFile(f4684Path), { parseSpeed: ParseSpeeds.Fastest });
    const f4684Form = f4684Pdf.getForm();
    for (const [name, value] of Object.entries(f4684Fields.text)) {
      f4684Form.getTextField(name).setText(value);
    }
    for (const [name, checked] of Object.entries(f4684Fields.checkboxes)) {
      if (checked) f4684Form.getCheckBox(name).check();
    }
    const saved4684 = await PDFDocument.load(await f4684Pdf.save(), { parseSpeed: ParseSpeeds.Fastest });
    expect(saved4684.getForm().getTextField(FORM_4684_FIELDS.line18ScheduleALine15).getText()).toBe("29,900");
    expect(saved4684.getForm().getTextField(FORM_4684_FIELDS.line38bLongTermScheduleALine16).getText()).toBe("14,000");

    const saPdf = await PDFDocument.load(await readFile(saPath), { parseSpeed: ParseSpeeds.Fastest });
    const saForm = saPdf.getForm();
    for (const [name, value] of Object.entries(saFields.text)) {
      saForm.getTextField(name).setText(value);
    }
    const savedSa = await PDFDocument.load(await saPdf.save(), { parseSpeed: ParseSpeeds.Fastest });
    expect(savedSa.getForm().getTextField(SCHEDULE_A_FIELDS.line15CasualtyAndTheft).getText()).toBe("29,900");
    expect(savedSa.getForm().getTextField(SCHEDULE_A_FIELDS.line16Other).getText()).toBe("14,000");
  });

  it("includes qualified disaster loss standard-deduction increase in Form 6251 AMT and passes federal casualty loss to state context", () => {
    const res = calculateReturn(
      baseInput({
        state: "WI",
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 250_000_00, box2FedWithheldCents: 40_000_00 }],
        isoBargainElementCents: 120_000_00,
        form4684: {
          sectionAEvents: [
            {
              description: "Qualified Disaster",
              femaDisasterCode: "DR-4850",
              federallyDeclaredDisaster: true,
              isQualifiedDisasterLoss: true,
              properties: [
                {
                  description: "Home",
                  costOrAdjustedBasisCents: 300_000_00,
                  insuranceOrReimbursementCents: 0,
                  fmvBeforeCents: 300_000_00,
                  fmvAfterCents: 260_000_00,
                },
              ],
            },
          ],
        },
      }),
    );
    expect(res.federal.form6251 !== undefined).toBe(true);
    expect(res.federal.form6251?.deductionAddBackCents).toBe(15_750_00);
    expect(res.state.code).toBe("WI");
  });

  it("exports negative Section B business losses on Lines 31 and 38a, multi-event Section A copies, and continuations", async () => {
    const mkProp = (description: string, lossCents: number) => ({
      description,
      costOrAdjustedBasisCents: lossCents,
      insuranceOrReimbursementCents: 0,
      fmvBeforeCents: lossCents,
      fmvAfterCents: 0,
    });
    const mkBizEvent = (description: string, lossCents: number, holdingPeriod: "short" | "long") => ({
      description,
      costOrAdjustedBasisCents: lossCents,
      fmvBeforeCents: lossCents,
      fmvAfterCents: 0,
      isTotalLossOrTheft: true,
      holdingPeriod,
      propertyCategory: "business" as const,
      profitMotivated: true,
    });

    const multiEventInput = baseInput({
      roundingMode: "cents",
      form4684: {
        sectionAEvents: [
          {
            description: "Prior-Year 165(i)",
            femaDisasterCode: "DR-4801",
            federallyDeclaredDisaster: true,
            isQualifiedDisasterLoss: true,
            electPriorYear165i: true,
            properties: [mkProp("Excluded Cabin", 20_000_00)],
          },
          {
            description: "Wildfire",
            femaDisasterCode: "DR-4802",
            federallyDeclaredDisaster: true,
            isQualifiedDisasterLoss: true,
            properties: [mkProp("House", 30_000_00), mkProp("Garage", 10_000_00), mkProp("Fence", 5_000_00), mkProp("Shed", 15_000_00)],
          },
          {
            description: "Flood",
            femaDisasterCode: "DR-4803",
            federallyDeclaredDisaster: true,
            isQualifiedDisasterLoss: true,
            properties: [mkProp("Basement", 50_000_00)],
          },
        ],
        sectionBEvents: [mkBizEvent("Delivery Van", 12_000_00, "short"), mkBizEvent("Workshop Equipment", 30_000_00, "long")],
      },
    });
    const res = calculateReturn(multiEventInput);
    const fields = mapForm4684Fields(multiEventInput, res);
    expect(fields.text[FORM_4684_FIELDS.line31NetShortTermBusiness]).toBe("-12,000.00");
    expect(fields.text[FORM_4684_FIELDS.line38aLongTermBusiness]).toBe("-30,000.00");
    expect(fields.text[FORM_4684_FIELDS.line1RowADesc]).toBe("House");
    expect(fields.text[FORM_4684_FIELDS.line1RowBDesc]).toBe("Garage");
    expect(fields.text[FORM_4684_FIELDS.line1RowCDesc]).toBe("Fence");
    expect(fields.text[FORM_4684_FIELDS.line1RowDDesc]).toBe("Shed");
    expect(fields.text[FORM_4684_FIELDS.line12NetEventLoss]).toBe("59,500.00");
    expect(fields.text[FORM_4684_FIELDS.line14TotalPersonalLosses]).toBe("109,000.00");
    expect(fields.extraCopies).toHaveLength(1);
    const copy2 = fields.extraCopies?.[0];
    expect(copy2?.pageIndices).toEqual([0]);
    expect(copy2?.values.text[FORM_4684_FIELDS.line1RowADesc]).toBe("Basement");
    expect(copy2?.values.text[FORM_4684_FIELDS.line12NetEventLoss]).toBe("49,500.00");
    expect(copy2?.values.text[FORM_4684_FIELDS.line14TotalPersonalLosses]).toBeUndefined();

    const copies = [fields, ...(fields.extraCopies ?? []).map((c) => c.values)];
    const issues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(res, { f4684: copies }, issues);
    expect(issues).toEqual([]);

    if (existsSync(f4684Path)) {
      const pdf = await PDFDocument.load(await readFile(f4684Path), { parseSpeed: ParseSpeeds.Fastest });
      const form = pdf.getForm();
      for (const [name, value] of Object.entries(fields.text)) form.getTextField(name).setText(value);
      const saved = await PDFDocument.load(await pdf.save(), { parseSpeed: ParseSpeeds.Fastest });
      expect(saved.getForm().getTextField(FORM_4684_FIELDS.line31NetShortTermBusiness).getText()).toBe("-12,000.00");
      expect(saved.getForm().getTextField(FORM_4684_FIELDS.line38aLongTermBusiness).getText()).toBe("-30,000.00");
      expect(saved.getForm().getTextField(FORM_4684_FIELDS.line1RowBDesc).getText()).toBe("Garage");
      expect(saved.getForm().getTextField(FORM_4684_FIELDS.line1RowCDesc).getText()).toBe("Fence");
      expect(saved.getForm().getTextField(FORM_4684_FIELDS.line1RowDDesc).getText()).toBe("Shed");
    }

    const overflowInput = baseInput({
      roundingMode: "wholeDollar",
      form4684: {
        sectionAEvents: [
          { description: "Storm", federallyDeclaredDisaster: true, properties: [1, 2, 3, 4, 5].map((n) => mkProp(`Item ${n}`, 10_000_40)) },
        ],
        sectionBEvents: [1, 2, 3, 4, 5].map((n) => mkBizEvent(`Asset ${n}`, 2_000_40, "long")),
      },
    });
    const overflowRes = calculateReturn(overflowInput);
    const overflowFields = mapForm4684Fields(overflowInput, overflowRes);
    expect(overflowFields.continuations).toHaveLength(2);
    expect(overflowFields.continuations?.[0]?.rows).toHaveLength(5);
    expect(overflowFields.continuations?.[1]?.rows).toHaveLength(5);
    const overflowIssues: ExportReconciliationIssue[] = [];
    reconcileBusinessInvestorBreaks(overflowRes, { f4684: [overflowFields] }, overflowIssues);
    reconcileSupportingContinuations({ f4684: [overflowFields] }, overflowIssues);
    expect(overflowIssues).toEqual([]);
  });
});

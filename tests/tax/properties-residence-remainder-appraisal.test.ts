import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { EXPORT_BLOCKED_ERROR, evaluateExportGate } from "../../src/export/export-gate.js";
import {
  FORM_8283_FIELDS,
  FORM_8283_SECTION_A_ROWS,
  FORM_8283_SECTION_B_ROWS,
  form8283Triggered,
  mapForm8283Fields,
} from "../../src/export/federal/f8283-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { calculateSpecializedCharitableGifts, specializedCharitableWarnings } from "../../src/tax/core/charitable-gifts.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  type FilingStatus,
  type RoundingMode,
  ScheduleAInputSchema,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { SCHEDULE_A_ANCHOR, warningAnchor } from "../../src/ui/shared/review-targets.js";

const YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const APPRAISAL_THRESHOLD_CENTS = 500_000;
const SECTION_A_THRESHOLD_CENTS = 50_000;

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  return Math.floor((cents + 50) / 100) * 100;
}

function baseDraft(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  roundingMode: RoundingMode = "wholeDollar",
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
    state: "none",
    roundingMode,
    w2s: [
      { id: "w1", employer: "Acme Corp", owner: "primary", box1WagesCents: wagesCents, box2FedWithheldCents: Math.floor(wagesCents / 3) },
    ],
    electItemized: true,
    federalDependentCredits: {
      primaryTin: "work_ssn",
      spouseTin: "work_ssn",
      specialSituations: false,
      dependents:
        filingStatus === "hoh" ? [{ age: 8, tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true }] : [],
    },
  };
}

describe("IRC 170(f)(3)(B)(i) and 170(f)(11)(C) residence remainder qualified appraisal gate", () => {
  it("property: enforces $5,000 appraisal gate across 2022-2026, filing statuses, rounding modes, and holding periods", () => {
    const amountArb = fc.oneof(
      fc.integer({ min: 0, max: 499_999 }),
      fc.constantFrom(500_000, 500_001, 500_049, 500_050, 500_100),
      fc.integer({ min: 500_101, max: 4_000_000 }),
    );
    fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.constantFrom(...STATUSES),
        fc.constantFrom<RoundingMode>("cents", "wholeDollar"),
        fc.constantFrom<"true" | "false" | "omitted">("true", "false", "omitted"),
        fc.boolean(),
        amountArb,
        amountArb,
        fc.oneof(fc.constant(0), fc.integer({ min: 100_000, max: 5_000_000 })),
        (year, status, roundingMode, appraisalMode, heldLongTerm, certifiedCents, basisCents, propertyFmvCents) => {
          const certRounded = roundLine(certifiedCents, roundingMode);
          const fmvRounded = roundLine(propertyFmvCents, roundingMode);
          const basisRounded = roundLine(basisCents, roundingMode);
          const effectiveVal = fmvRounded > 0 ? Math.min(certRounded, fmvRounded) : certRounded;
          const rawCandidate = heldLongTerm ? effectiveVal : Math.min(effectiveVal, basisRounded);
          const effectiveAppraised = appraisalMode === "true";
          const isDisallowed = !effectiveAppraised && rawCandidate > APPRAISAL_THRESHOLD_CENTS;
          const expectedAllowed = isDisallowed ? 0 : rawCandidate;

          const wagesCents = 15_000_000;
          const charitableFloorCents = year === 2026 ? roundLine(Math.floor((wagesCents * 5) / 1000), roundingMode) : 0;
          const expectedDeductible = Math.max(0, expectedAllowed - charitableFloorCents);

          const draft: TaxReturnInputDraft = {
            ...baseDraft(year, status, wagesCents, roundingMode),
            scheduleA: {
              stateAndLocalTaxesCents: 1_000_000,
              mortgageInterestCents: 3_000_000,
              residenceRemainder: {
                certifiedRemainderValueCents: certifiedCents,
                propertyFmvCents,
                adjustedBasisCents: basisCents,
                heldLongTerm,
                ...(appraisalMode === "omitted" ? {} : { qualifiedAppraisalObtained: appraisalMode === "true" }),
              },
            },
          };
          const parsed = TaxReturnInputSchema.parse(draft);
          expect(parsed.scheduleA?.residenceRemainder?.qualifiedAppraisalObtained).toBe(effectiveAppraised);

          const res = calculateReturn(parsed);
          expect(res.invariants).toStrictEqual([]);

          const spec = res.federal.scheduleA?.specializedCharity;
          expect(spec?.residenceRemainder30Cents).toBe(heldLongTerm ? expectedAllowed : 0);
          expect(spec?.residenceRemainder50Cents).toBe(heldLongTerm ? 0 : expectedAllowed);
          expect(res.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(expectedDeductible);
          expect(res.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(0);

          const warningCodes = res.warnings.map((w) => w.code);
          expect(warningCodes.includes("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED")).toBe(isDisallowed);
          expect(warningCodes.includes("CHARITABLE_FORM_8283_APPRAISAL_REVIEW")).toBe(
            !isDisallowed && expectedAllowed > APPRAISAL_THRESHOLD_CENTS,
          );
          expect(warningCodes.includes("CHARITABLE_FORM_8283_SECTION_A_REVIEW")).toBe(
            !isDisallowed && expectedAllowed > SECTION_A_THRESHOLD_CENTS && expectedAllowed <= APPRAISAL_THRESHOLD_CENTS,
          );

          const readiness = filingReadiness(parsed, res);
          expect(readiness.reasons.some((r) => r.code === "RESIDENCE_REMAINDER_APPRAISAL_REQUIRED")).toBe(isDisallowed);
          if (roundingMode === "wholeDollar" && status !== "mfs") {
            expect(readiness.status).toBe(isDisallowed ? "draft" : "ready");
          }

          const mapped = mapForm8283Fields(parsed, res);
          if (isDisallowed || expectedDeductible <= SECTION_A_THRESHOLD_CENTS) {
            expect(form8283Triggered(parsed, res)).toBe(false);
            expect(Object.keys(mapped.text)).toStrictEqual([]);
          } else {
            expect(form8283Triggered(parsed, res)).toBe(true);
            if (expectedAllowed <= APPRAISAL_THRESHOLD_CENTS) {
              expect(mapped.text[FORM_8283_SECTION_A_ROWS[0].method]).toBe(effectiveAppraised ? "Qualified appraisal" : "Actuarial / FMV");
              expect(mapped.text[FORM_8283_SECTION_B_ROWS[0].deductionClaimed]).toBeUndefined();
            } else {
              expect(mapped.checkboxes[FORM_8283_FIELDS.line2dRealEstate]).toBe(true);
              expect(mapped.text[FORM_8283_SECTION_B_ROWS[0].deductionClaimed]).toBe(formatIrsDollarString(expectedAllowed, roundingMode));
            }
          }
        },
      ),
      { numRuns: 90 },
    );
  });

  it("enforces exact $5,000 vs $5,000.01 boundary in cents mode, whole-dollar rounding boundary, short-term basis cap, and undefined fail-closed", () => {
    const evalExact = (
      certifiedCents: number,
      basisCents: number,
      heldLongTerm: boolean,
      qualifiedAppraisalObtained: boolean,
      roundingMode: RoundingMode,
    ) =>
      calculateReturn({
        ...baseDraft(2025, "single", 30_000_000, roundingMode),
        scheduleA: {
          stateAndLocalTaxesCents: 1_000_000,
          mortgageInterestCents: 2_000_000,
          residenceRemainder: {
            certifiedRemainderValueCents: certifiedCents,
            propertyFmvCents: 10_000_000,
            adjustedBasisCents: basisCents,
            heldLongTerm,
            qualifiedAppraisalObtained,
          },
        },
      });

    const at5000 = evalExact(500_000, 5_000_000, true, false, "cents");
    expect(at5000.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(500_000);
    expect(at5000.warnings.map((w) => w.code)).not.toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");

    const over5000 = evalExact(500_001, 5_000_000, true, false, "cents");
    expect(over5000.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(over5000.warnings.map((w) => w.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");

    const wholeDollarBelow = evalExact(500_049, 5_000_000, true, false, "wholeDollar");
    expect(wholeDollarBelow.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(500_000);
    expect(wholeDollarBelow.warnings.map((w) => w.code)).not.toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");

    const wholeDollarAbove = evalExact(500_050, 5_000_000, true, false, "wholeDollar");
    expect(wholeDollarAbove.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(wholeDollarAbove.warnings.map((w) => w.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");

    const shortTermBasisAtCap = evalExact(1_200_000, 500_000, false, false, "cents");
    expect(shortTermBasisAtCap.federal.scheduleA?.specializedCharity.residenceRemainder50Cents).toBe(500_000);
    expect(shortTermBasisAtCap.warnings.map((w) => w.code)).not.toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");

    const shortTermBasisOverCap = evalExact(1_200_000, 500_001, false, false, "cents");
    expect(shortTermBasisOverCap.federal.scheduleA?.specializedCharity.residenceRemainder50Cents).toBe(0);
    expect(shortTermBasisOverCap.warnings.map((w) => w.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");

    const omittedAppraisalDraft: TaxReturnInputDraft = {
      ...baseDraft(2025, "single", 30_000_000, "wholeDollar"),
      scheduleA: {
        stateAndLocalTaxesCents: 1_000_000,
        mortgageInterestCents: 2_000_000,
        residenceRemainder: {
          certifiedRemainderValueCents: 1_500_000,
          propertyFmvCents: 10_000_000,
          adjustedBasisCents: 6_000_000,
          heldLongTerm: true,
        },
      },
    };
    const omittedParsed = TaxReturnInputSchema.parse(omittedAppraisalDraft);
    expect(omittedParsed.scheduleA?.residenceRemainder?.qualifiedAppraisalObtained).toBe(false);
    const omittedRes = calculateReturn(omittedParsed);
    expect(omittedRes.invariants).toStrictEqual([]);
    expect(omittedRes.federal.scheduleA?.specializedCharity.residenceRemainder30Cents).toBe(0);
    expect(omittedRes.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
    expect(omittedRes.warnings.map((w) => w.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");
    expect(filingReadiness(omittedParsed, omittedRes).status).toBe("draft");

    const parsedScheduleA = ScheduleAInputSchema.parse({
      residenceRemainder: {
        certifiedRemainderValueCents: 600_000,
        propertyFmvCents: 1_000_000,
        adjustedBasisCents: 400_000,
        heldLongTerm: true,
      },
    });
    expect(parsedScheduleA.residenceRemainder?.qualifiedAppraisalObtained).toBe(false);
    const unparsedUndefined = {
      ...parsedScheduleA,
      residenceRemainder: { ...parsedScheduleA.residenceRemainder!, qualifiedAppraisalObtained: undefined as unknown as boolean },
    };
    const math = makeLineMath("cents");
    const directBd = calculateSpecializedCharitableGifts(unparsedUndefined, taxParamsFor(2025, "single"), math);
    expect(directBd.residenceRemainder30Cents).toBe(0);
    expect(directBd.residenceRemainder50Cents).toBe(0);
    const directWarns = specializedCharitableWarnings(unparsedUndefined, math);
    expect(directWarns.map((w) => w.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");
  });

  it("property: disallowed unappraised gifts produce zero AGI carryforward while appraised gifts respect 30%/50% limits and roll forward", () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...YEARS),
        fc.boolean(),
        fc.integer({ min: 600_000, max: 8_000_000 }),
        (year, heldLongTerm, remainderCents) => {
          const wagesCents = 10_000_000;
          const makeInput = (qualifiedAppraisalObtained: boolean) =>
            TaxReturnInputSchema.parse({
              ...baseDraft(year, "single", wagesCents, "cents"),
              scheduleA: {
                stateAndLocalTaxesCents: 1_000_000,
                mortgageInterestCents: 1_500_000,
                residenceRemainder: {
                  certifiedRemainderValueCents: remainderCents,
                  propertyFmvCents: 20_000_000,
                  adjustedBasisCents: remainderCents,
                  heldLongTerm,
                  qualifiedAppraisalObtained,
                },
              },
            });

          const unappraisedInput = makeInput(false);
          const unappraisedRes = calculateReturn(unappraisedInput);
          expect(unappraisedRes.invariants).toStrictEqual([]);
          expect(unappraisedRes.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(0);
          expect(unappraisedRes.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(0);
          if (year < 2026) {
            const unappraisedRolled = rollForward(unappraisedRes, unappraisedInput);
            expect(unappraisedRolled.carryoverLedger.entries.filter((e) => e.kind === "charityNonCash")).toStrictEqual([]);
          }

          const appraisedInput = makeInput(true);
          const appraisedRes = calculateReturn(appraisedInput);
          expect(appraisedRes.invariants).toStrictEqual([]);
          const floorCents = year === 2026 ? 50_000 : 0;
          const afterFloor = Math.max(0, remainderCents - floorCents);
          const agiLimitCents = heldLongTerm ? 3_000_000 : 5_000_000;
          const expectedDeductible = Math.min(afterFloor, agiLimitCents);
          const expectedCarryover = afterFloor > expectedDeductible ? remainderCents - expectedDeductible : 0;
          expect(appraisedRes.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(expectedDeductible);
          expect(appraisedRes.federal.scheduleA?.charitableNonCashCarryoverOutCents).toBe(expectedCarryover);
          if (year < 2026) {
            const appraisedRolled = rollForward(appraisedRes, appraisedInput);
            const carried = appraisedRolled.carryoverLedger.entries.find((e) => e.kind === "charityNonCash" && e.originYear === year);
            expect(carried?.amountCents ?? 0).toBe(expectedCarryover);
          }
        },
      ),
      { numRuns: 40 },
    );
  });

  it("blocks export gate with HTTP 422 even with reviewedWarnings or standard deduction fallback, preserves sibling gifts on Form 8283, and routes anchor to Schedule A", async () => {
    const standardFallbackDraft: TaxReturnInputDraft = {
      ...baseDraft(2025, "single", 10_000_000, "wholeDollar"),
      electItemized: false,
      scheduleA: {
        residenceRemainder: {
          certifiedRemainderValueCents: 2_500_000,
          propertyFmvCents: 10_000_000,
          adjustedBasisCents: 6_000_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: false,
        },
      },
    };
    const fallbackRes = calculateReturn(standardFallbackDraft);
    expect(fallbackRes.invariants).toStrictEqual([]);
    expect(fallbackRes.federal.deductionUsed).toBe("standard");
    expect(fallbackRes.warnings.map((w) => w.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");
    expect(warningAnchor("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED", standardFallbackDraft)).toBe(SCHEDULE_A_ANCHOR);

    const gate = evaluateExportGate(standardFallbackDraft, fallbackRes);
    expect(gate.ok).toBe(false);
    if (!gate.ok) {
      expect(gate.response.status).toBe(422);
      const body = await gate.response.json();
      expect(body.error).toBe(EXPORT_BLOCKED_ERROR);
      expect(body.reasons.map((r: { code: string }) => r.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");
    }

    const bypassAttempt: TaxReturnInputDraft = { ...standardFallbackDraft, reviewedWarnings: ["RESIDENCE_REMAINDER_APPRAISAL_REQUIRED"] };
    expect(TaxReturnInputSchema.safeParse(bypassAttempt).success).toBe(true);
    const bypassGate = evaluateExportGate(bypassAttempt, fallbackRes);
    expect(bypassGate.ok).toBe(false);
    expect(bypassGate.readiness.status).toBe("draft");
    expect(bypassGate.readiness.reasons.map((r) => r.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");

    const combinedInput = TaxReturnInputSchema.parse({
      ...baseDraft(2025, "single", 30_000_000, "wholeDollar"),
      scheduleA: {
        stateAndLocalTaxesCents: 1_000_000,
        mortgageInterestCents: 2_000_000,
        charitableNonCashCents: 100_000,
        residenceRemainder: {
          certifiedRemainderValueCents: 1_500_000,
          propertyFmvCents: 10_000_000,
          adjustedBasisCents: 5_000_000,
          heldLongTerm: true,
          qualifiedAppraisalObtained: false,
        },
      },
    });
    const combinedRes = calculateReturn(combinedInput);
    expect(combinedRes.federal.scheduleA?.charitableNonCashDeductibleCents).toBe(100_000);
    expect(combinedRes.warnings.map((w) => w.code)).toContain("RESIDENCE_REMAINDER_APPRAISAL_REQUIRED");
    expect(combinedRes.warnings.map((w) => w.code)).toContain("CHARITABLE_FORM_8283_SECTION_A_REVIEW");
    expect(combinedRes.warnings.map((w) => w.code)).not.toContain("CHARITABLE_FORM_8283_APPRAISAL_REVIEW");
    const combinedMapped = mapForm8283Fields(combinedInput, combinedRes);
    expect(combinedMapped.text[FORM_8283_SECTION_A_ROWS[0].description]).toBe("Noncash charitable contributions (Schedule A, line 12)");
    expect(combinedMapped.text[FORM_8283_SECTION_A_ROWS[1].description]).toBeUndefined();
    expect(combinedMapped.text[FORM_8283_SECTION_B_ROWS[0].description]).toBeUndefined();
  });

  it("property: disallowing unappraised residence remainders over $5,000 flows cleanly into state tax calculations (CA, NY, VA, MN)", () => {
    fc.assert(
      fc.property(
        fc.constantFrom<"CA" | "NY" | "VA" | "MN">("CA", "NY", "VA", "MN"),
        fc.constantFrom<TaxYear>(2022, 2023, 2024, 2025),
        fc.integer({ min: 800_000, max: 3_000_000 }),
        (state, year, remainderCents) => {
          const wagesCents = 25_000_000;
          const makeStateDraft = (mode: "none" | "unappraised" | "appraised"): TaxReturnInputDraft => ({
            ...baseDraft(year, "single", wagesCents, "wholeDollar"),
            state,
            w2s: [
              {
                id: "w1",
                employer: "State Corp",
                owner: "primary",
                state,
                box1WagesCents: wagesCents,
                box2FedWithheldCents: 6_000_000,
                box3SsWagesCents: 16_000_000,
                box16StateWagesCents: wagesCents,
                box17StateWithheldCents: 1_500_000,
              },
            ],
            scheduleA: {
              stateAndLocalTaxesCents: 1_000_000,
              mortgageInterestCents: 2_500_000,
              ...(mode === "none"
                ? {}
                : {
                    residenceRemainder: {
                      certifiedRemainderValueCents: remainderCents,
                      propertyFmvCents: 20_000_000,
                      adjustedBasisCents: 10_000_000,
                      heldLongTerm: true,
                      qualifiedAppraisalObtained: mode === "appraised",
                    },
                  }),
            },
          });

          const baseline = calculateReturn(makeStateDraft("none"));
          const unappraised = calculateReturn(makeStateDraft("unappraised"));
          const appraised = calculateReturn(makeStateDraft("appraised"));

          expect(unappraised.invariants).toStrictEqual([]);
          expect(appraised.invariants).toStrictEqual([]);
          expect(unappraised.state.taxableIncomeCents).toBe(baseline.state.taxableIncomeCents);
          expect(unappraised.state.totalTaxCents).toBe(baseline.state.totalTaxCents);
          expect(appraised.state.taxableIncomeCents).toBeLessThan(unappraised.state.taxableIncomeCents);
          expect(appraised.state.totalTaxCents).toBeLessThan(unappraised.state.totalTaxCents);
        },
      ),
      { numRuns: 24 },
    );
  });
});

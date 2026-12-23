import { describe, expect, it } from "vitest";
import { mapSchedule22026Fields, SCHEDULE_2_2026_FIELDS } from "../../src/export/federal/f1040s2-fields-2026.js";
import { FORM_8959_FIELDS, mapForm8959Fields } from "../../src/export/federal/f8959-fields.js";
import { FORM_8959_2026_FIELDS, mapForm89592026Fields } from "../../src/export/federal/f8959-fields-2026.js";
import { FORM_8960_FIELDS, mapForm8960Fields } from "../../src/export/federal/f8960-fields.js";
import { formatIrsDollarString } from "../../src/export/field-format.js";
import { type RoundingMode, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { warningReadinessPolicy } from "../../src/tax/core/warning-readiness-policy.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];
const YEARS = [2025, 2026] as const;
const STATUSES = ["single", "mfj", "mfs", "hoh"] as const;
const THRESHOLDS = { single: 20_000_000, hoh: 20_000_000, mfj: 25_000_000, mfs: 12_500_000 } as const;

function roundLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const abs = Math.abs(cents);
  const rounded = Math.floor((abs + 50) / 100) * 100;
  return cents < 0 ? -rounded : rounded;
}

function roundRational(num: bigint, den: bigint, mode: RoundingMode): number {
  const neg = num < 0n;
  const abs = neg ? -num : num;
  const rounded = mode === "wholeDollar" ? Number(((abs + 50n * den) / (100n * den)) * 100n) : Number((2n * abs + den) / (2n * den));
  return neg ? -rounded : rounded;
}

function formatted(cents: number, mode: RoundingMode): string {
  return formatIrsDollarString(cents, mode);
}

describe("Round 4 federal tax audit fixes", () => {
  it("property: a blank railroad Box 5 never duplicates RRTA compensation as Medicare wages", () => {
    for (const taxYear of YEARS) {
      const input = TaxReturnInputSchema.parse({
        taxYear,
        filingStatus: "single",
        state: "none",
        w2s: [
          {
            id: "rail",
            owner: "primary",
            employer: "Railroad",
            box1WagesCents: 30_000_000,
            box2FedWithheldCents: 0,
            rrtaCompensationCents: 30_000_000,
          },
        ],
      });
      const result = calculateReturn(input);
      expect(result.federal.additionalMedicareTaxCents).toBe(90_000);
      const fields = taxYear === 2026 ? mapForm89592026Fields(input, result) : mapForm8959Fields(input, result);
      expect(fields.divergence).toBeUndefined();
      const total = taxYear === 2026 ? FORM_8959_2026_FIELDS.line12TotalWageAndRrtaTax : FORM_8959_FIELDS.line18TotalTax;
      expect(fields.text[total]).toBe(formatted(90_000, input.roundingMode));
    }
  });

  it("property: RRTA compensation is taxed separately from Medicare wages and survives Form 4137/8919 wage recomputation", () => {
    runProperty({
      name: "RRTA Additional Medicare Tax split and Form 8959/2026 Schedule 2 mapping",
      runs: 100,
      baseSeed: 0x5254_4131,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        status: rng.pick(STATUSES),
        mode: rng.pick(MODES),
        wagesCents: rng.int(0, 300_000) * 100,
        rrtaCents: rng.int(0, 300_000) * 100,
        otherWagesCents: rng.int(0, 50_000) * 100,
        tipsCents: rng.int(0, 10_000) * 100,
        form8919Cents: rng.int(0, 20_000) * 100,
      }),
      check: ({ taxYear, status, mode, wagesCents, rrtaCents, otherWagesCents, tipsCents, form8919Cents }) => {
        const draft = {
          taxYear,
          filingStatus: status,
          roundingMode: mode,
          state: "none",
          w2s: [
            {
              id: "rail",
              owner: "primary" as const,
              employer: "Railroad",
              box1WagesCents: wagesCents,
              box5MedicareWagesCents: wagesCents,
              box2FedWithheldCents: 0,
              rrtaCompensationCents: rrtaCents,
            },
            {
              id: "other",
              owner: "primary" as const,
              employer: "Other",
              box1WagesCents: otherWagesCents,
              box5MedicareWagesCents: otherWagesCents,
              box2FedWithheldCents: 0,
            },
          ],
          form4137: { cashTipsReceivedCents: tipsCents, owner: "primary" as const },
          form8919: { totalWagesCents: form8919Cents, reasonCode: "A" as const, owner: "primary" as const },
        };
        const input = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(input);
        const threshold = THRESHOLDS[status];
        const medicareWages = roundLine(wagesCents + otherWagesCents, mode);
        const rrtaCompensation = roundLine(rrtaCents, mode);
        const extraWages = roundLine(tipsCents, mode) + roundLine(form8919Cents, mode);
        const wageTax = roundRational(BigInt(Math.max(0, medicareWages + extraWages - threshold)) * 9n, 1_000n, mode);
        const rrtaTax = roundRational(BigInt(Math.max(0, rrtaCompensation - threshold)) * 9n, 1_000n, mode);
        expect(result.federal.additionalMedicareTaxCents).toBe(wageTax + rrtaTax);
        if (taxYear === 2026) {
          const fields = mapForm89592026Fields(input, result);
          expect(fields.divergence).toBeUndefined();
          expect(fields.text[FORM_8959_2026_FIELDS.line12TotalWageAndRrtaTax]).toBe(formatted(wageTax + rrtaTax, mode));
          if (rrtaCompensation > 0) {
            expect(fields.text[FORM_8959_2026_FIELDS.line8RrtaCompensation]).toBe(formatted(rrtaCompensation, mode));
            expect(fields.text[FORM_8959_2026_FIELDS.line9RrtaThreshold]).toBe(formatted(threshold, mode));
            expect(fields.text[FORM_8959_2026_FIELDS.line10RrtaExcess]).toBe(formatted(Math.max(0, rrtaCompensation - threshold), mode));
            expect(fields.text[FORM_8959_2026_FIELDS.line11RrtaTax]).toBe(formatted(rrtaTax, mode));
          }
          if (wageTax + rrtaTax > 0) {
            const s2 = mapSchedule22026Fields(input, result);
            expect(s2.divergence).toBeUndefined();
            expect(s2.text[SCHEDULE_2_2026_FIELDS.line17bAdditionalMedicareWageTax]).toBe(formatted(wageTax + rrtaTax, mode));
          }
        } else {
          const fields = mapForm8959Fields(input, result);
          expect(fields.divergence).toBeUndefined();
          expect(fields.text[FORM_8959_FIELDS.line18TotalTax]).toBe(formatted(wageTax + rrtaTax, mode));
          if (rrtaCompensation > 0) {
            expect(fields.text[FORM_8959_FIELDS.line14RrtaCompensation]).toBe(formatted(rrtaCompensation, mode));
            expect(fields.text[FORM_8959_FIELDS.line15RrtaThreshold]).toBe(formatted(threshold, mode));
            expect(fields.text[FORM_8959_FIELDS.line17RrtaTax]).toBe(formatted(rrtaTax, mode));
          }
        }
      },
    });
  });

  it("property: 2026 Section 68 limits Form 8960 lines 9a/9b proportionally while pre-2026 is unchanged", () => {
    runProperty({
      name: "Form 8960 Section 68 allocable deduction scaling",
      runs: 60,
      baseSeed: 0x3839_3630,
      generate: (rng) => ({
        taxYear: rng.pick(YEARS),
        mode: rng.pick(MODES),
        wagesDollars: rng.int(900_000, 1_300_000),
        interestDollars: rng.int(120_000, 300_000),
        investmentInterestDollars: rng.int(5_000, 20_000),
        stateTaxDollars: rng.int(1_000, 5_000),
      }),
      check: ({ taxYear, mode, wagesDollars, interestDollars, investmentInterestDollars, stateTaxDollars }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear,
          filingStatus: "single",
          state: "none",
          roundingMode: mode,
          w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: wagesDollars * 100, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: interestDollars * 100 }],
          scheduleA: {
            stateAndLocalTaxesCents: stateTaxDollars * 100,
            niitAllocableStateTaxCents: stateTaxDollars * 100,
            investmentInterest: { expensesCents: investmentInterestDollars * 100 },
          },
          electItemized: true,
        });
        const result = calculateReturn(input);
        const scheduleA = result.federal.scheduleA;
        if (!scheduleA) throw new Error("Expected Schedule A result");
        expect(result.federal.deductionUsed).toBe("itemized");
        const rawInvestment = investmentInterestDollars * 100;
        const rawState = stateTaxDollars * 100;
        const allocable = rawInvestment + rawState;
        const itemizedAfter = scheduleA.itemizedDeductionsCents;
        const expectedAllowed = taxYear >= 2026 ? Math.min(allocable, itemizedAfter) : allocable;
        const expectedAllowedInvestment =
          allocable > 0 && expectedAllowed < allocable
            ? Math.min(rawInvestment, roundRational(BigInt(expectedAllowed) * BigInt(rawInvestment), BigInt(allocable), mode))
            : rawInvestment;
        const expectedAllowedState = expectedAllowed - expectedAllowedInvestment;
        if (taxYear < 2026) {
          expect(scheduleA.section68ReductionCents).toBe(0);
        } else {
          expect(scheduleA.section68ReductionCents).toBeGreaterThan(0);
          expect(expectedAllowed).toBeLessThan(allocable);
        }
        expect(scheduleA.niitAllowedInvestmentInterestCents).toBe(expectedAllowedInvestment);
        expect(scheduleA.niitAllowedStateLocalForeignTaxCents).toBe(expectedAllowedState);
        const niiCents = interestDollars * 100 - expectedAllowedInvestment - expectedAllowedState;
        const expectedNiit = roundRational(BigInt(Math.max(0, niiCents)) * 38n, 1_000n, mode);
        expect(result.federal.niitCents).toBe(expectedNiit);
        const form = mapForm8960Fields(input, result);
        expect(form.divergence).toBeUndefined();
        expect(form.text[FORM_8960_FIELDS.line9aInvestmentInterest]).toBe(formatted(expectedAllowedInvestment, mode));
        expect(form.text[FORM_8960_FIELDS.line9bStateLocalForeignTax]).toBe(formatted(expectedAllowedState, mode));
        expect(form.text[FORM_8960_FIELDS.line17Tax]).toBe(formatted(expectedNiit, mode));
      },
    });
  });

  it("property: 2026 state-declared disaster losses use the $100 floor and 10% AGI floor without federal-only credits", () => {
    runProperty({
      name: "Form 4684 Section A state-declared disaster eligibility",
      runs: 50,
      baseSeed: 0x3136_3548,
      generate: (rng) => ({
        basisCents: rng.int(20_000, 200_000) * 100,
        declineCents: rng.int(5_000, 250_000) * 100,
        agiCents: rng.int(40_000, 400_000) * 100,
      }),
      check: ({ basisCents, declineCents, agiCents }) => {
        const input = TaxReturnInputSchema.parse({
          taxYear: 2026,
          filingStatus: "single",
          state: "none",
          roundingMode: "cents",
          w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: agiCents, box2FedWithheldCents: 0 }],
          form4684: {
            sectionAEvents: [
              {
                description: "State declared storm",
                federallyDeclaredDisaster: false,
                stateDeclaredDisaster: true,
                isQualifiedDisasterLoss: true,
                electPriorYear165i: true,
                properties: [
                  {
                    description: "Home",
                    costOrAdjustedBasisCents: basisCents,
                    insuranceOrReimbursementCents: 0,
                    fmvBeforeCents: basisCents,
                    fmvAfterCents: Math.max(0, basisCents - declineCents),
                  },
                ],
              },
            ],
          },
        });
        const result = calculateReturn(input);
        const form = result.federal.form4684;
        if (!form) throw new Error("Expected Form 4684 result");
        const event = form.sectionAEvents[0];
        if (!event) throw new Error("Expected Form 4684 event");
        const rawLoss = Math.min(basisCents, declineCents);
        const line12 = Math.max(0, rawLoss - 10_000);
        const line16 = line12;
        const agiFloor = roundRational(BigInt(agiCents), 10n, "cents");
        const expectedLine18 = Math.max(0, line16 - agiFloor);
        expect(event.stateDeclaredDisaster).toBe(true);
        expect(event.isQualifiedDisasterLoss).toBe(false);
        expect(event.electPriorYear165i).toBe(false);
        expect(event.line11EventFloorCents).toBe(rawLoss > 0 ? 10_000 : 0);
        expect(event.line12NetEventLossCents).toBe(line12);
        expect(form.line14TotalPersonalLossesCents).toBe(line12);
        expect(form.netQualifiedDisasterLossCents).toBe(0);
        expect(form.line16RemainingPersonalLossCents).toBe(line16);
        expect(form.line17AgiFloorCents).toBe(agiFloor);
        expect(form.scheduleALine15CasualtyLossCents).toBe(expectedLine18);
        expect(result.warnings.some((warning) => warning.code === "FORM_4684_NON_FEDERALLY_DECLARED_LIMITED")).toBe(false);
        expect(result.warnings.some((warning) => warning.code === "IRC_165I_PRIOR_YEAR_ELECTION")).toBe(false);

        const pre2026 = calculateReturn({ ...input, taxYear: 2025 });
        const preForm = pre2026.federal.form4684;
        if (!preForm) throw new Error("Expected pre-2026 Form 4684 result");
        expect(preForm.line14TotalPersonalLossesCents).toBe(0);
        expect(preForm.netQualifiedDisasterLossCents).toBe(0);
        expect(preForm.scheduleALine15CasualtyLossCents).toBe(0);
        expect(pre2026.warnings.some((warning) => warning.code === "FORM_4684_NON_FEDERALLY_DECLARED_LIMITED")).toBe(true);
      },
    });
  });

  it("classifies Form 8606 pro-rata warnings as advisory", () => {
    expect(warningReadinessPolicy("FORM_8606_PRO_RATA_TAXABLE_CONVERSION")?.disposition).toBe("advisory");
    expect(warningReadinessPolicy("SPOUSE_FORM_8606_PRO_RATA_TAXABLE_CONVERSION")?.disposition).toBe("advisory");
  });
});

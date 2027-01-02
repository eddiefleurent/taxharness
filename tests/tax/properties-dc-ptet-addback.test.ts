import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { ExportReconciliationError } from "../../src/export/reconcile/runtime-reconcile-shared.js";
import { DC_D40_FIELDS, mapDcD40Fields } from "../../src/export/states/id-dc-mt-field-maps.js";
import { mapDcD40FieldsPyNr } from "../../src/export/states/pynr-mi-dc-field-maps.js";
import { planStatePdfExports, reconcileStateReadback } from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dollarsOf = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");
const wholeDollars = (cents: number): number => Math.round(cents / 100);
const roundHalfUpDiv = (num: bigint, den: bigint): number => Number((2n * num + den) / (2n * den));
function dcIndependentBracketTaxCents(taxableCents: number): number {
  if (taxableCents <= 25_000_000) {
    return 350_000 + roundHalfUpDiv(BigInt(taxableCents - 6_000_000) * 850n, 10_000n);
  }
  return 1_965_000 + roundHalfUpDiv(BigInt(taxableCents - 25_000_000) * 925n, 10_000n);
}

describe("TY2026+ DC PTET add-back properties: part-year, spouse attribution, and Form D-40 export", () => {
  it("taxes confirmed part-year DC add-back at exact DC bracket rate for both source-income and ratio inputs", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 12_000_000, max: 18_000_000 }),
        fc.integer({ min: 100, max: 250 }),
        fc.integer({ min: 100_000, max: 1_500_000 }),
        fc.integer({ min: 40, max: 75 }),
        (sourceCents, residentDays, mdPtetCents, ratioPct) => {
          const makeDraft = (ptetCents: number, mode: "source" | "ratio"): TaxReturnInputDraft => ({
            taxYear: 2026,
            filingStatus: "single",
            roundingMode: "cents",
            state: "DC",
            w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
            k1s: [
              {
                entityName: "Chesapeake LP",
                entityType: "P",
                nonpassiveIncomeCents: 10_000_000,
                ptetElections: ptetCents > 0 ? [{ state: "MD", entityPtetPaidCents: ptetCents, ownerCreditCents: 0 }] : [],
              },
            ],
            partYearStates: [
              {
                state: "DC",
                residency: "part_year",
                residentDays,
                ...(mode === "source" ? { stateSourceIncomeCents: sourceCents } : { apportionmentRatio: ratioPct / 100 }),
                otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 10_000_000 }],
              },
              { state: "MD", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
            ],
          });

          const srcBase = calculateReturn(makeDraft(0, "source")).stateReturns?.find((r) => r.code === "DC");
          const srcDraft = makeDraft(mdPtetCents, "source");
          const srcCalc = calculateReturn(srcDraft);
          const srcWith = srcCalc.stateReturns?.find((r) => r.code === "DC");
          expect(srcWith?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
          expect((srcWith?.taxableIncomeCents ?? 0) - (srcBase?.taxableIncomeCents ?? 0)).toBe(mdPtetCents);
          expect((srcWith?.apportionedTaxBeforeCreditsCents ?? 0) - (srcBase?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(
            dcIndependentBracketTaxCents(srcWith?.taxableIncomeCents ?? 0) - dcIndependentBracketTaxCents(srcBase?.taxableIncomeCents ?? 0),
          );
          expect(srcWith?.lines.find((line) => line.line === "Line 8")?.amountCents).toBe(sourceCents + mdPtetCents);
          expect(srcWith?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(mdPtetCents);
          expect(srcWith?.outOfStatePtetAddbackCents).toBe(mdPtetCents);

          const pyPlan = planStatePdfExports(srcDraft, srcCalc).find((p) => p.code === "DC");
          const pySpec = pyPlan?.specs[0];
          expect(pySpec?.key).toBe("dc_d40");
          if (pyPlan && pySpec) {
            const pyMapped = mapDcD40FieldsPyNr(srcDraft, pyPlan.stateReturn, srcCalc, pyPlan.residency);
            expect(
              Math.abs(
                dollarsOf(pyMapped.text, DC_D40_FIELDS.federalAgi) +
                  dollarsOf(pyMapped.text, DC_D40_FIELDS.additionsOther) -
                  dollarsOf(pyMapped.text, DC_D40_FIELDS.additionsTotal),
              ),
            ).toBeLessThanOrEqual(1);
            expect(
              Math.abs(
                dollarsOf(pyMapped.text, DC_D40_FIELDS.additionsTotal) -
                  dollarsOf(pyMapped.text, DC_D40_FIELDS.subtractionsTotal) -
                  dollarsOf(pyMapped.text, DC_D40_FIELDS.dcAgi),
              ),
            ).toBeLessThanOrEqual(1);
            expect(dollarsOf(pyMapped.text, DC_D40_FIELDS.additionsOther)).toBeGreaterThanOrEqual(wholeDollars(mdPtetCents));
            expect(() =>
              reconcileStateReadback(
                pySpec,
                { text: pyMapped.text, checkboxes: pyMapped.checkboxes, radios: pyMapped.radios ?? {}, warnings: pyMapped.warnings },
                srcDraft,
                pyPlan.stateReturn,
                srcCalc,
                pyPlan.residency,
              ),
            ).not.toThrow();
          }

          const ratBase = calculateReturn(makeDraft(0, "ratio")).stateReturns?.find((r) => r.code === "DC");
          const ratWith = calculateReturn(makeDraft(mdPtetCents, "ratio")).stateReturns?.find((r) => r.code === "DC");
          const expectedIncluded = Math.round(((30_000_000 + mdPtetCents) * ratioPct) / 100) - Math.round((30_000_000 * ratioPct) / 100);
          expect(ratWith?.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
          expect((ratWith?.taxableIncomeCents ?? 0) - (ratBase?.taxableIncomeCents ?? 0)).toBe(expectedIncluded);
          expect((ratWith?.apportionedTaxBeforeCreditsCents ?? 0) - (ratBase?.apportionedTaxBeforeCreditsCents ?? 0)).toBe(
            dcIndependentBracketTaxCents(ratWith?.taxableIncomeCents ?? 0) - dcIndependentBracketTaxCents(ratBase?.taxableIncomeCents ?? 0),
          );
          expect(ratWith?.lines.find((line) => line.line === "PTET-OOS-ADD")?.amountCents).toBe(expectedIncluded);
          expect(ratWith?.outOfStatePtetAddbackCents).toBe(expectedIncluded);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("attributes primary and spouse MD PTET add-backs to each owner's bracket in DC combined-separate tax", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 30_000_000, max: 38_000_000 }),
        fc.integer({ min: 11_000_000, max: 18_000_000 }),
        fc.integer({ min: 100_000, max: 1_500_000 }),
        fc.integer({ min: 100_000, max: 1_500_000 }),
        fc.integer({ min: 100_000, max: 1_000_000 }),
        (primaryWagesCents, spouseWagesCents, primaryPtetCents, spousePtetCents, njSpousePtetCents) => {
          const makeJointDraft = (pPtet: number, sPtet: number, njPtet = 0): TaxReturnInputDraft => ({
            taxYear: 2026,
            filingStatus: "mfj",
            roundingMode: "cents",
            state: "DC",
            w2s: [
              {
                id: "w1",
                owner: "primary",
                employer: "Primary Co",
                state: "DC",
                box1WagesCents: primaryWagesCents,
                box2FedWithheldCents: 0,
              },
              { id: "w2", owner: "spouse", employer: "Spouse Co", state: "DC", box1WagesCents: spouseWagesCents, box2FedWithheldCents: 0 },
            ],
            k1s: [
              {
                entityName: "Primary MD LP",
                entityType: "P",
                owner: "primary",
                nonpassiveIncomeCents: 3_000_000,
                ptetElections: pPtet > 0 ? [{ state: "MD", entityPtetPaidCents: pPtet, ownerCreditCents: 0 }] : [],
              },
              {
                entityName: "Spouse MD LP",
                entityType: "P",
                owner: "spouse",
                nonpassiveIncomeCents: 3_000_000,
                ptetElections: [
                  ...(sPtet > 0 ? [{ state: "MD" as const, entityPtetPaidCents: sPtet, ownerCreditCents: 0 }] : []),
                  ...(njPtet > 0 ? [{ state: "NJ" as const, entityPtetPaidCents: njPtet, ownerCreditCents: 0 }] : []),
                ],
              },
            ],
            partYearStates: [
              { state: "DC", residency: "full_year", otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 6_000_000 }] },
              { state: "MD", residency: "nonresident", stateSourceIncomeCents: 6_000_000 },
            ],
          });

          const base = calculateReturn(makeJointDraft(0, 0)).stateReturns?.find((r) => r.code === "DC");
          const spouseOnly = calculateReturn(makeJointDraft(0, spousePtetCents, njSpousePtetCents)).stateReturns?.find(
            (r) => r.code === "DC",
          );
          const primaryOnly = calculateReturn(makeJointDraft(primaryPtetCents, 0)).stateReturns?.find((r) => r.code === "DC");
          const both = calculateReturn(makeJointDraft(primaryPtetCents, spousePtetCents, njSpousePtetCents)).stateReturns?.find(
            (r) => r.code === "DC",
          );
          const primaryBaseTaxable = primaryWagesCents + 6_000_000 - 3_000_000;
          const spouseBaseTaxable = spouseWagesCents;
          const baseOracle = dcIndependentBracketTaxCents(primaryBaseTaxable) + dcIndependentBracketTaxCents(spouseBaseTaxable);
          expect(base?.apportionedTaxBeforeCreditsCents).toBe(baseOracle);
          expect(spouseOnly?.apportionedTaxBeforeCreditsCents).toBe(
            dcIndependentBracketTaxCents(primaryBaseTaxable) + dcIndependentBracketTaxCents(spouseBaseTaxable + spousePtetCents),
          );
          expect(primaryOnly?.apportionedTaxBeforeCreditsCents).toBe(
            dcIndependentBracketTaxCents(primaryBaseTaxable + primaryPtetCents) + dcIndependentBracketTaxCents(spouseBaseTaxable),
          );
          expect(both?.apportionedTaxBeforeCreditsCents).toBe(
            dcIndependentBracketTaxCents(primaryBaseTaxable + primaryPtetCents) +
              dcIndependentBracketTaxCents(spouseBaseTaxable + spousePtetCents),
          );
          expect(both?.outOfStatePtetAddbackCents).toBe(primaryPtetCents + spousePtetCents);
        },
      ),
      { numRuns: 24 },
    );
  });

  it("foots full-year DC Form D-40 Lines 4-16 with PTET add-back and optional DC subtractions and rejects dropped additions", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 15_000_000, max: 35_000_000 }),
        fc.integer({ min: 100_000, max: 2_000_000 }),
        fc.integer({ min: 0, max: 1_500_000 }),
        (wagesCents, mdPtetCents, treasuryCents) => {
          const draft: TaxReturnInputDraft = {
            taxYear: 2026,
            filingStatus: "single",
            roundingMode: "wholeDollar",
            state: "DC",
            w2s: [{ id: "w1", owner: "primary", employer: "Capitol Co", state: "DC", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
            form1099Ints:
              treasuryCents > 0
                ? [
                    {
                      id: "i1",
                      owner: "primary",
                      payer: "TreasuryDirect",
                      box1InterestCents: treasuryCents,
                      box3UsTreasuryInterestCents: treasuryCents,
                      box4FedWithheldCents: 0,
                    },
                  ]
                : [],
            k1s: [
              {
                entityName: "Chesapeake LP",
                entityType: "P",
                nonpassiveIncomeCents: 10_000_000,
                ptetElections: [{ state: "MD", entityPtetPaidCents: mdPtetCents, ownerCreditCents: 0 }],
              },
            ],
            partYearStates: [
              { state: "DC", residency: "full_year", otherStateCredits: [{ otherState: "MD", doubleTaxedIncomeCents: 10_000_000 }] },
              { state: "MD", residency: "nonresident", stateSourceIncomeCents: 10_000_000 },
            ],
          };
          const result = calculateReturn(draft);
          const plan = planStatePdfExports(draft, result).find((p) => p.code === "DC");
          const spec = plan?.specs[0];
          expect(spec?.key).toBe("dc_d40");
          if (!plan || !spec) return;
          const mapped = mapDcD40Fields(draft, plan.stateReturn, result);
          const fedAgiDollars = dollarsOf(mapped.text, DC_D40_FIELDS.federalAgi);
          const addOtherDollars = dollarsOf(mapped.text, DC_D40_FIELDS.additionsOther);
          const addTotalDollars = dollarsOf(mapped.text, DC_D40_FIELDS.additionsTotal);
          const subTotalDollars = dollarsOf(mapped.text, DC_D40_FIELDS.subtractionsTotal);
          const dcAgiDollars = dollarsOf(mapped.text, DC_D40_FIELDS.dcAgi);
          expect(addOtherDollars).toBe(wholeDollars(mdPtetCents));
          expect(fedAgiDollars + addOtherDollars).toBe(addTotalDollars);
          expect(addTotalDollars - subTotalDollars).toBe(dcAgiDollars);
          expect(mapped.warnings.some((w) => w.startsWith("DC_SCHEDULE_I_REQUIRED:"))).toBe(true);
          expect(() =>
            reconcileStateReadback(
              spec,
              { text: mapped.text, checkboxes: mapped.checkboxes, radios: mapped.radios ?? {}, warnings: mapped.warnings },
              draft,
              plan.stateReturn,
              result,
              plan.residency,
            ),
          ).not.toThrow();
          let caught: unknown;
          try {
            reconcileStateReadback(
              spec,
              {
                text: { ...mapped.text, [DC_D40_FIELDS.additionsOther]: "0", [DC_D40_FIELDS.additionsTotal]: String(fedAgiDollars) },
                checkboxes: mapped.checkboxes,
                radios: mapped.radios ?? {},
                warnings: mapped.warnings,
              },
              draft,
              plan.stateReturn,
              result,
              plan.residency,
            );
          } catch (error) {
            caught = error;
          }
          expect(caught).toBeInstanceOf(ExportReconciliationError);
          if (caught instanceof ExportReconciliationError) {
            expect(caught.issues.some((issue) => issue.code === "arithmetic_mismatch")).toBe(true);
          }
        },
      ),
      { numRuns: 24 },
    );
  });

  it("keeps D-40 Line 6 additions at zero when federal AGI is negative, DC AGI floors at zero, and there is no PTET add-back", () => {
    fc.assert(
      fc.property(fc.integer({ min: 100, max: 5_000_000 }), fc.integer({ min: 1, max: 364 }), (lossCents, residentDays) => {
        const expectedFedDollars = -Math.floor((lossCents + 50) / 100);
        const fullYearDraft: TaxReturnInputDraft = {
          taxYear: 2026,
          filingStatus: "single",
          roundingMode: "cents",
          state: "DC",
          scheduleCNetProfitCents: -lossCents,
        };
        const fullYearResult = calculateReturn(fullYearDraft);
        expect(fullYearResult.federal.agiCents).toBe(-lossCents);
        const fullYearPlan = planStatePdfExports(fullYearDraft, fullYearResult).find((p) => p.code === "DC");
        const fullYearSpec = fullYearPlan?.specs[0];
        expect(fullYearSpec?.key).toBe("dc_d40");
        if (fullYearPlan && fullYearSpec) {
          const mapped = mapDcD40Fields(fullYearDraft, fullYearPlan.stateReturn, fullYearResult);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.federalAgi)).toBe(expectedFedDollars);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.additionsOther)).toBe(0);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.additionsTotal)).toBe(expectedFedDollars);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.subtractionsTotal)).toBe(0);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.dcAgi)).toBe(0);
          expect(mapped.warnings.some((w) => w.startsWith("DC_SCHEDULE_I_REQUIRED:"))).toBe(false);
          expect(() =>
            reconcileStateReadback(
              fullYearSpec,
              { text: mapped.text, checkboxes: mapped.checkboxes, radios: mapped.radios ?? {}, warnings: mapped.warnings },
              fullYearDraft,
              fullYearPlan.stateReturn,
              fullYearResult,
              fullYearPlan.residency,
            ),
          ).not.toThrow();
        }

        const partYearDraft: TaxReturnInputDraft = {
          taxYear: 2026,
          filingStatus: "single",
          roundingMode: "cents",
          state: "DC",
          scheduleCNetProfitCents: -lossCents,
          partYearStates: [{ state: "DC", residency: "part_year", residentDays, stateSourceIncomeCents: 0 }],
        };
        const partYearResult = calculateReturn(partYearDraft);
        expect(partYearResult.federal.agiCents).toBe(-lossCents);
        const partYearPlan = planStatePdfExports(partYearDraft, partYearResult).find((p) => p.code === "DC");
        const partYearSpec = partYearPlan?.specs[0];
        expect(partYearSpec?.key).toBe("dc_d40");
        if (partYearPlan && partYearSpec) {
          const mapped = mapDcD40FieldsPyNr(partYearDraft, partYearPlan.stateReturn, partYearResult, partYearPlan.residency);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.federalAgi)).toBe(expectedFedDollars);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.additionsOther)).toBe(0);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.additionsTotal)).toBe(expectedFedDollars);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.subtractionsTotal)).toBe(0);
          expect(dollarsOf(mapped.text, DC_D40_FIELDS.dcAgi)).toBe(0);
          expect(mapped.warnings.some((w) => w.startsWith("DC_SCHEDULE_I_REQUIRED:"))).toBe(false);
          expect(mapped.warnings.some((w) => w.startsWith("DC_PY_SOURCE_EXCEEDS_FEDERAL_AGI:"))).toBe(false);
          expect(() =>
            reconcileStateReadback(
              partYearSpec,
              { text: mapped.text, checkboxes: mapped.checkboxes, radios: mapped.radios ?? {}, warnings: mapped.warnings },
              partYearDraft,
              partYearPlan.stateReturn,
              partYearResult,
              partYearPlan.residency,
            ),
          ).not.toThrow();
        }
      }),
      { numRuns: 24 },
    );
  });
});

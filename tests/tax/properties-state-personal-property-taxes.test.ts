import { describe, expect, it } from "vitest";
import { mapAz140NrFields, mapAz140PyFields } from "../../src/export/states/az-pynr-field-maps.js";
import { AZ_140_FIELDS, mapAz140Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import { STATE_RADIO_CHECKS } from "../../src/export/states/state-reconcile-selections.js";
import { d } from "../../src/tax/core/params-years.js";
import type { StateCode, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const w2 = (cents: number) => [{ id: "w1", owner: "primary" as const, employer: "Co", box1WagesCents: cents, box2FedWithheldCents: 0 }];

function baseDraft(state: StateCode, overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return { state, taxYear: 2025, filingStatus: "single", roundingMode: "cents", ...overrides };
}

describe("State itemized personal property taxes (Schedule A Line 5c)", () => {
  it("reduces taxable income and tax for NY, AL, and AR without federal SALT cap", () => {
    runProperty({
      name: "uncapped conforming states deduct personalPropertyTaxesCents",
      runs: 30,
      baseSeed: 510,
      generate: (r) => ({ state: r.pick(["NY", "AL", "AR"] as const), personalPropertyCents: r.int(100_000, 450_000) }),
      check: (g) => {
        const scheduleABase = {
          stateAndLocalTaxesCents: d(40_000),
          mortgageInterestCents: d(15_000),
          realEstateTaxesCents: d(12_000),
          charitableCashCents: d(3_000),
        };
        const withoutPp = calculateReturn(
          baseDraft(g.state, { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...scheduleABase, personalPropertyTaxesCents: 0 } }),
        );
        const withPp = calculateReturn(
          baseDraft(g.state, {
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...scheduleABase, personalPropertyTaxesCents: g.personalPropertyCents },
          }),
        );
        expect(withoutPp.state.taxableIncomeCents - withPp.state.taxableIncomeCents).toBe(g.personalPropertyCents);
        expect(withPp.state.totalTaxCents).toBeLessThan(withoutPp.state.totalTaxCents);
      },
    });
  });

  it("caps combined real estate and personal property taxes at federal SALT cap in DE, MD, and MS", () => {
    runProperty({
      name: "SALT-capped states cap combined real estate + personal property taxes",
      runs: 40,
      baseSeed: 511,
      generate: (r) => ({
        state: r.pick(["DE", "MD", "MS"] as const),
        realEstateCents: r.int(500_000, 1_200_000),
        personalPropertyCents: r.int(100_000, 400_000),
      }),
      check: (g) => {
        const capCents = d(10_000);
        const run = (personalPropertyTaxesCents: number) =>
          calculateReturn(
            baseDraft(g.state, {
              taxYear: 2024,
              w2s: w2(d(120_000)),
              electItemized: true,
              scheduleA: {
                mortgageInterestCents: d(18_000),
                realEstateTaxesCents: g.realEstateCents,
                personalPropertyTaxesCents,
                charitableCashCents: d(4_000),
              },
            }),
          );
        const withoutPp = run(0);
        const withPp = run(g.personalPropertyCents);
        const expectedExtra = Math.min(g.realEstateCents + g.personalPropertyCents, capCents) - Math.min(g.realEstateCents, capCents);
        expect(withoutPp.state.taxableIncomeCents - withPp.state.taxableIncomeCents).toBe(expectedExtra);
        if (expectedExtra >= d(100)) {
          expect(withPp.state.totalTaxCents).toBeLessThan(withoutPp.state.totalTaxCents);
        } else if (expectedExtra > 0) {
          expect(withPp.state.totalTaxCents).toBeLessThanOrEqual(withoutPp.state.totalTaxCents);
        } else {
          expect(withPp.state.totalTaxCents).toBe(withoutPp.state.totalTaxCents);
        }
      },
    });
  });

  it("ME includes personal property taxes under non-medical cap without leaking into exempt medical bucket", () => {
    const belowCapBase = { mortgageInterestCents: d(12_000), realEstateTaxesCents: d(6_000), charitableCashCents: d(2_000) };
    const belowWithout = calculateReturn(
      baseDraft("ME", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...belowCapBase, personalPropertyTaxesCents: 0 } }),
    );
    const belowWith = calculateReturn(
      baseDraft("ME", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...belowCapBase, personalPropertyTaxesCents: d(3_000) } }),
    );
    expect(belowWithout.state.taxableIncomeCents - belowWith.state.taxableIncomeCents).toBe(d(3_000));
    expect(belowWith.state.totalTaxCents).toBeLessThan(belowWithout.state.totalTaxCents);

    const aboveCapBase = {
      medicalExpensesCents: d(15_000),
      mortgageInterestCents: d(30_000),
      realEstateTaxesCents: d(15_000),
      charitableCashCents: d(5_000),
    };
    const aboveWithout = calculateReturn(
      baseDraft("ME", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...aboveCapBase, personalPropertyTaxesCents: 0 } }),
    );
    const aboveWith = calculateReturn(
      baseDraft("ME", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...aboveCapBase, personalPropertyTaxesCents: d(3_500) } }),
    );
    expect(aboveWith.state.taxableIncomeCents).toBe(aboveWithout.state.taxableIncomeCents);
    expect(aboveWith.state.totalTaxCents).toBe(aboveWithout.state.totalTaxCents);
  });

  it("HI includes personal property taxes and subjects them to itemized phaseout rather than medical exemption", () => {
    const lowAgiBase = { mortgageInterestCents: d(14_000), realEstateTaxesCents: d(4_000), charitableCashCents: d(2_000) };
    const lowWithout = calculateReturn(
      baseDraft("HI", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...lowAgiBase, personalPropertyTaxesCents: 0 } }),
    );
    const lowWith = calculateReturn(
      baseDraft("HI", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...lowAgiBase, personalPropertyTaxesCents: d(3_000) } }),
    );
    expect(lowWithout.state.taxableIncomeCents - lowWith.state.taxableIncomeCents).toBe(d(3_000));
    expect(lowWith.state.totalTaxCents).toBeLessThan(lowWithout.state.totalTaxCents);

    const highAgiBase = { medicalExpensesCents: d(50_000), mortgageInterestCents: d(5_000), realEstateTaxesCents: d(2_000) };
    const highWithout = calculateReturn(
      baseDraft("HI", { w2s: w2(d(600_000)), electItemized: true, scheduleA: { ...highAgiBase, personalPropertyTaxesCents: 0 } }),
    );
    const highWith = calculateReturn(
      baseDraft("HI", { w2s: w2(d(600_000)), electItemized: true, scheduleA: { ...highAgiBase, personalPropertyTaxesCents: d(4_000) } }),
    );
    const highDelta = highWithout.state.taxableIncomeCents - highWith.state.taxableIncomeCents;
    expect(highDelta).toBe(d(800));
  });

  it("does not double-count personal property taxes in KS or GA", () => {
    runProperty({
      name: "KS and GA count personalPropertyTaxesCents at most once",
      runs: 30,
      baseSeed: 512,
      generate: (r) => ({ personalPropertyCents: r.int(50_000, 400_000) }),
      check: (g) => {
        const ksScheduleA = { mortgageInterestCents: d(12_000), realEstateTaxesCents: d(8_000) };
        const ksWithout = calculateReturn(
          baseDraft("KS", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...ksScheduleA, personalPropertyTaxesCents: 0 } }),
        );
        const ksWith = calculateReturn(
          baseDraft("KS", {
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...ksScheduleA, personalPropertyTaxesCents: g.personalPropertyCents },
          }),
        );
        expect(ksWithout.state.taxableIncomeCents - ksWith.state.taxableIncomeCents).toBe(g.personalPropertyCents);

        const gaBelowCapScheduleA = { mortgageInterestCents: d(14_000), stateAndLocalTaxesCents: d(2_000), realEstateTaxesCents: d(3_000) };
        const gaBelowWithout = calculateReturn(
          baseDraft("GA", {
            taxYear: 2024,
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...gaBelowCapScheduleA, personalPropertyTaxesCents: 0 },
          }),
        );
        const gaBelowWith = calculateReturn(
          baseDraft("GA", {
            taxYear: 2024,
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...gaBelowCapScheduleA, personalPropertyTaxesCents: g.personalPropertyCents },
          }),
        );
        expect(gaBelowWithout.state.taxableIncomeCents - gaBelowWith.state.taxableIncomeCents).toBe(g.personalPropertyCents);

        const gaAtCapScheduleA = { mortgageInterestCents: d(14_000), stateAndLocalTaxesCents: d(6_000), realEstateTaxesCents: d(6_000) };
        const gaAtCapWithout = calculateReturn(
          baseDraft("GA", {
            taxYear: 2024,
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...gaAtCapScheduleA, personalPropertyTaxesCents: 0 },
          }),
        );
        const gaAtCapWith = calculateReturn(
          baseDraft("GA", {
            taxYear: 2024,
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...gaAtCapScheduleA, personalPropertyTaxesCents: g.personalPropertyCents },
          }),
        );
        expect(gaAtCapWith.state.taxableIncomeCents).toBe(gaAtCapWithout.state.taxableIncomeCents);
      },
    });
  });

  it("keeps statutory exclusion for NC and includes personal property tax under SALT and $17k caps for OK", () => {
    runProperty({
      name: "NC excludes and OK Schedule 511-D includes personalPropertyTaxesCents",
      runs: 30,
      baseSeed: 513,
      generate: (r) => ({ personalPropertyCents: r.int(50_000, 400_000) }),
      check: (g) => {
        const ncBase = { mortgageInterestCents: d(10_000), realEstateTaxesCents: d(5_000), charitableCashCents: d(4_000) };
        const ncWithout = calculateReturn(
          baseDraft("NC", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...ncBase, personalPropertyTaxesCents: 0 } }),
        );
        const ncWith = calculateReturn(
          baseDraft("NC", {
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...ncBase, personalPropertyTaxesCents: g.personalPropertyCents },
          }),
        );
        expect(ncWith.state.taxableIncomeCents).toBe(ncWithout.state.taxableIncomeCents);
        expect(ncWith.state.totalTaxCents).toBe(ncWithout.state.totalTaxCents);

        const okBase = { mortgageInterestCents: d(10_000), realEstateTaxesCents: d(4_000), charitableCashCents: d(3_000) };
        const okWithout = calculateReturn(
          baseDraft("OK", { w2s: w2(d(90_000)), electItemized: true, scheduleA: { ...okBase, personalPropertyTaxesCents: 0 } }),
        );
        const okWith = calculateReturn(
          baseDraft("OK", {
            w2s: w2(d(90_000)),
            electItemized: true,
            scheduleA: { ...okBase, personalPropertyTaxesCents: g.personalPropertyCents },
          }),
        );
        const expectedExtra = Math.min(d(3_000), g.personalPropertyCents);
        expect(okWithout.state.taxableIncomeCents - okWith.state.taxableIncomeCents).toBe(expectedExtra);
        expect(okWith.state.totalTaxCents).toBeLessThan(okWithout.state.totalTaxCents);
      },
    });
  });

  it("AZ exports (reconcile selections, Form 140, Form 140PY, Form 140NR) match az.ts when personal property tax tips into itemizing", () => {
    const azScheduleA = {
      mortgageInterestCents: d(12_000),
      realEstateTaxesCents: d(2_000),
      personalPropertyTaxesCents: d(3_500),
      charitableCashCents: d(1_000),
    };
    const fullYearDraft = baseDraft("AZ", { w2s: w2(d(90_000)), scheduleA: azScheduleA });
    const fullYearResult = calculateReturn(fullYearDraft);
    const expectedAzItemized = d(18_500);
    expect(fullYearResult.state.taxableIncomeCents).toBe(d(90_000) - expectedAzItemized);

    const az140Mapped = mapAz140Fields(fullYearDraft, fullYearResult.state, fullYearResult);
    expect(az140Mapped.text[AZ_140_FIELDS.deduction]).toBe("18500");
    expect(az140Mapped.text[AZ_140_FIELDS.charitableAddOn]).toBe("0");
    expect(az140Mapped.radios["Itemized/Standard"]).toBe("Itemized");

    const az140RadioCheck = STATE_RADIO_CHECKS.az_140?.find((c) => c.field === "Itemized/Standard");
    expect(az140RadioCheck?.expected(fullYearDraft, fullYearResult.state, fullYearResult)).toBe("Itemized");

    const pyResidency = { state: "AZ" as const, residency: "part_year" as const, stateIncomeCents: d(45_000) };
    const pyDraft = baseDraft("AZ", { w2s: w2(d(90_000)), scheduleA: azScheduleA, partYearStates: [pyResidency] });
    const pyResult = calculateReturn(pyDraft);
    const pyMapped = mapAz140PyFields(pyDraft, pyResult.state, pyResult, pyResidency);
    expect(pyMapped.radios?.["Itemized/Standard"]).toBe("Choice1");
    const az140PyRadioCheck = STATE_RADIO_CHECKS.az_140py?.find((c) => c.field === "Itemized/Standard");
    expect(az140PyRadioCheck?.expected(pyDraft, pyResult.state, pyResult)).toBe("Choice1");

    const nrResidency = { state: "AZ" as const, residency: "nonresident" as const, stateIncomeCents: d(45_000) };
    const nrDraft = baseDraft("AZ", { w2s: w2(d(90_000)), scheduleA: azScheduleA, partYearStates: [nrResidency] });
    const nrResult = calculateReturn(nrDraft);
    const nrMapped = mapAz140NrFields(nrDraft, nrResult.state, nrResult, nrResidency);
    expect(nrMapped.radios?.["Itemized/Standard"]).toBe("Itemized");
    const az140NrRadioCheck = STATE_RADIO_CHECKS.az_140nr?.find((c) => c.field === "Itemized/Standard");
    expect(az140NrRadioCheck?.expected(nrDraft, nrResult.state, nrResult)).toBe("Itemized");
  });
});

import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { mapToPolicyEngineRich } from "../../scripts/oracles/mapper.js";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

function w2(id: string, owner: "primary" | "spouse", box1WagesCents: number) {
  return { id, owner, employer: "Test Corp", box1WagesCents, box2FedWithheldCents: 0 };
}

function oneChildDependent() {
  return {
    federalDependentCredits: {
      dependents: [{ age: 10, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const }],
      primaryTin: "work_ssn" as const,
      specialSituations: false,
    },
    earnedIncomeCredit: {
      qualifyingChildrenCount: 1,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
    },
  };
}

describe("PolicyEngine 2025 senior_ss & self_employed tax-law fixes", () => {
  it("MD Form 502: Line 22 EIC applies before Form 502CR Senior Tax Credit and Worksheet 21A subtracts Line 21 tax", () => {
    for (const status of ["hoh", "qss"] as const) {
      const draft: TaxReturnInputDraft = {
        taxYear: 2025,
        state: "MD",
        filingStatus: status === "qss" ? "mfj" : "hoh",
        ...(status === "qss" ? { qualifyingSurvivingSpouse: true } : {}),
        primaryAge: 67,
        w2s: [w2("w1", "primary", d(30_000))],
        ssa1099s: [{ box5NetBenefitsCents: d(28_000), recipient: "primary" }],
        ...oneChildDependent(),
      };
      const result = calculateReturn(draft);
      expect(result.state?.totalTaxCents).toBe(0);
      expect(result.state?.refundableCreditsCents ?? 0).toBe(0);
    }

    fc.assert(
      fc.property(fc.integer({ min: 15_000, max: 35_000 }), (wagesDollars) => {
        const senior = calculateReturn({
          taxYear: 2025,
          state: "MD",
          filingStatus: "hoh",
          primaryAge: 67,
          w2s: [w2("w1", "primary", d(wagesDollars))],
          ...oneChildDependent(),
        });
        const fedEic = senior.federal.earnedIncomeCreditCents ?? 0;
        const line21 = senior.state?.lines.find((line) => line.line === "21")?.amountCents ?? 0;
        const expectedRefundable = Math.max(0, Math.round(fedEic * 0.45) - line21);
        expect(Math.abs((senior.state?.refundableCreditsCents ?? 0) - expectedRefundable)).toBeLessThanOrEqual(1);
      }),
      { numRuns: 30 },
    );
  });

  it("OK Form 511: EITC uses 2020 federal parameters and credits prorate by OK AGI / Federal AGI", () => {
    const hohSenior = calculateReturn({
      taxYear: 2025,
      state: "OK",
      filingStatus: "hoh",
      primaryAge: 67,
      w2s: [w2("w1", "primary", d(30_000))],
      ssa1099s: [{ box5NetBenefitsCents: d(28_000), recipient: "primary" }],
      ...oneChildDependent(),
    });
    expect(hohSenior.state?.refundableCreditsCents ?? 0).toBe(0);
    expect(hohSenior.state?.totalTaxCents).toBe(43_214);

    const lowIncomeHoh = calculateReturn({
      taxYear: 2025,
      state: "OK",
      filingStatus: "hoh",
      w2s: [w2("w1", "primary", d(15_000))],
      ...oneChildDependent(),
    });
    const expected2020OkEitc = Math.round(358_400 * 0.05);
    expect(lowIncomeHoh.state?.refundableCreditsCents ?? 0).toBeGreaterThanOrEqual(expected2020OkEitc);

    fc.assert(
      fc.property(fc.integer({ min: 28_000, max: 45_000 }), fc.integer({ min: 15_000, max: 35_000 }), (wagesDollars, ssDollars) => {
        const withSs = calculateReturn({
          taxYear: 2025,
          state: "OK",
          filingStatus: "hoh",
          w2s: [w2("w1", "primary", d(wagesDollars))],
          ssa1099s: [{ box5NetBenefitsCents: d(ssDollars), recipient: "primary" }],
          ...oneChildDependent(),
        });
        const withoutSs = calculateReturn({
          taxYear: 2025,
          state: "OK",
          filingStatus: "hoh",
          w2s: [w2("w1", "primary", d(wagesDollars))],
          ...oneChildDependent(),
        });
        const fedAgi = withSs.federal.agiCents;
        const okAgi = fedAgi - (withSs.federal.socialSecurityTaxableCents ?? 0);
        if (okAgi > 0 && okAgi < fedAgi && fedAgi <= d(100_000)) {
          expect(withSs.state?.totalTaxCents ?? 0).toBeGreaterThan(withoutSs.state?.totalTaxCents ?? 0);
        }
      }),
      { numRuns: 25 },
    );
  });

  it("NY Form IT-213: QSS uses $75,000 phaseout threshold, matching HoH and strictly below MFJ above $75,000", () => {
    const qssSe = calculateReturn({
      taxYear: 2025,
      state: "NY",
      filingStatus: "mfj",
      qualifyingSurvivingSpouse: true,
      scheduleCNetProfitCents: d(95_000),
      scheduleCOwner: "primary",
      ...oneChildDependent(),
    });
    const nyCreditLine = qssSe.state?.lines.find((line) => line.label.toLowerCase().includes("empire state child credit"));
    expect(nyCreditLine?.amountCents).toBe(11_550);

    fc.assert(
      fc.property(fc.integer({ min: 76_000, max: 94_000 }), (wagesDollars) => {
        const qss = calculateReturn({
          taxYear: 2025,
          state: "NY",
          filingStatus: "mfj",
          qualifyingSurvivingSpouse: true,
          w2s: [w2("w1", "primary", d(wagesDollars))],
          ...oneChildDependent(),
        });
        const mfj = calculateReturn({
          taxYear: 2025,
          state: "NY",
          filingStatus: "mfj",
          w2s: [w2("w1", "primary", d(wagesDollars))],
          ...oneChildDependent(),
        });
        const qssEscc = qss.state?.lines.find((line) => line.label.toLowerCase().includes("empire state child credit"))?.amountCents ?? 0;
        const mfjEscc = mfj.state?.lines.find((line) => line.label.toLowerCase().includes("empire state child credit"))?.amountCents ?? 0;
        expect(mfjEscc).toBe(d(330));
        expect(qssEscc).toBeLessThan(mfjEscc);
      }),
      { numRuns: 20 },
    );
  });

  it("MA Form 1: QSS stays mapped to Single ($4,400 exemption) per M.G.L. ch. 62 § 3(B)(b)(1A)", () => {
    fc.assert(
      fc.property(fc.integer({ min: 30_000, max: 150_000 }), (wagesDollars) => {
        const qss = calculateReturn({
          taxYear: 2025,
          state: "MA",
          filingStatus: "mfj",
          qualifyingSurvivingSpouse: true,
          w2s: [w2("w1", "primary", d(wagesDollars))],
          ...oneChildDependent(),
        });
        const single = calculateReturn({
          taxYear: 2025,
          state: "MA",
          filingStatus: "single",
          w2s: [w2("w1", "primary", d(wagesDollars))],
          ...oneChildDependent(),
        });
        expect(qss.state?.totalTaxCents).toBe(single.state?.totalTaxCents);
      }),
      { numRuns: 25 },
    );
  });

  it("AR Form AR1000F Status 4: evaluates Additional Qualified Credit ($60) per spouse independently", () => {
    const mfjSe = calculateReturn({
      taxYear: 2025,
      state: "AR",
      filingStatus: "mfj",
      scheduleCNetProfitCents: d(95_000),
      scheduleCOwner: "primary",
      w2s: [w2("w2-s", "spouse", d(25_000))],
    });
    expect(mfjSe.state?.totalTaxCents).toBe(355_100);

    const mfjSenior = calculateReturn({
      taxYear: 2025,
      state: "AR",
      filingStatus: "mfj",
      primaryAge: 67,
      spouseAge: 67,
      w2s: [w2("w1", "primary", d(30_000)), w2("w2", "spouse", d(15_000))],
      ssa1099s: [
        { box5NetBenefitsCents: d(28_000), recipient: "primary" },
        { box5NetBenefitsCents: d(18_000), recipient: "spouse" },
      ],
    });
    expect(mfjSenior.state?.totalTaxCents).toBe(56_800);

    fc.assert(
      fc.property(fc.integer({ min: 60_000, max: 120_000 }), fc.integer({ min: 25_000, max: 28_500 }), (primaryDollars, spouseDollars) => {
        const mfj = calculateReturn({
          taxYear: 2025,
          state: "AR",
          filingStatus: "mfj",
          w2s: [w2("w1", "primary", d(primaryDollars)), w2("w2", "spouse", d(spouseDollars))],
        });
        const primarySingle = calculateReturn({
          taxYear: 2025,
          state: "AR",
          filingStatus: "single",
          w2s: [w2("w1", "primary", d(primaryDollars))],
        });
        const spouseSingle = calculateReturn({
          taxYear: 2025,
          state: "AR",
          filingStatus: "single",
          w2s: [w2("w2", "primary", d(spouseDollars))],
        });
        expect(mfj.state?.totalTaxCents).toBe((primarySingle.state?.totalTaxCents ?? 0) + (spouseSingle.state?.totalTaxCents ?? 0));
      }),
      { numRuns: 20 },
    );
  });

  it("PolicyEngine rich mapper sets cohabitating_spouses for MFS and zeroes SALT when scheduleA is omitted", () => {
    const mfsDefault = mapToPolicyEngineRich(
      { taxYear: 2025, state: "MT", filingStatus: "mfs", primaryAge: 67, w2s: [w2("w1", "primary", d(30_000))] },
      1,
    );
    expect("input" in mfsDefault).toBe(true);
    if ("input" in mfsDefault) {
      expect(mfsDefault.input.situation.tax_units.filer.cohabitating_spouses).toEqual({ 2025: true });
      expect(mfsDefault.input.situation.tax_units.filer.state_and_local_sales_or_income_tax).toEqual({ 2025: 0 });
    }

    const mfsApart = mapToPolicyEngineRich(
      {
        taxYear: 2025,
        state: "MT",
        filingStatus: "mfs",
        mfsLivedApartAllYear: true,
        primaryAge: 67,
        w2s: [w2("w1", "primary", d(30_000))],
      },
      2,
    );
    expect("input" in mfsApart).toBe(true);
    if ("input" in mfsApart) {
      expect(mfsApart.input.situation.tax_units.filer.cohabitating_spouses).toEqual({ 2025: false });
    }
  });
});

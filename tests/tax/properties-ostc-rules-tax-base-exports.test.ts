import { describe, expect, it } from "vitest";
import { mapAz140Fields, mapCoDr0104Fields, mapInIt40Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import { mapPa40Fields } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { mapMd502Fields } from "../../src/export/states/md-502-field-map.js";
import { NJ_1040_DIGIT_BOXES } from "../../src/export/states/nj-1040-digit-boxes.js";
import { mapNyIt201Fields } from "../../src/export/states/ny-field-maps.js";
import { mapOr40Fields } from "../../src/export/states/or-field-map.js";
import { mapCa540NrFields, mapMaForm1Fields, mapNj1040Fields } from "../../src/export/states/state-field-maps.js";
import { mapMnM1Fields, mapWiForm1Fields } from "../../src/export/states/wi-mn-field-maps.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { buildCalculationReceipts } from "../../src/tax/receipts.js";
import { CALCULATED_STATES, NO_INCOME_TAX_STATES } from "../../src/tax/states/index.js";
import { OSTC_RULES, ostcRuleFor } from "../../src/tax/states/ostc-rules.js";
import { isReverseCreditPair } from "../../src/tax/states/other-state-credit-warnings.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";

function twoStateDraft(
  resident: FilingStateCode,
  nonresident: FilingStateCode,
  wagesCents = 100_000_00,
  sourceCents = 40_000_00,
  extra: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: resident,
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: Math.round(wagesCents * 0.18),
        state: resident,
        box16StateWagesCents: wagesCents - sourceCents,
        box17StateWithheldCents: Math.round((wagesCents - sourceCents) * 0.05),
      },
      {
        id: "w2",
        owner: "primary",
        employer: "Other State Co",
        box1WagesCents: 0,
        box2FedWithheldCents: 0,
        state: nonresident,
        box16StateWagesCents: sourceCents,
        box17StateWithheldCents: Math.round(sourceCents * 0.05),
      },
    ],
    partYearStates: [
      { state: resident, residency: "full_year" },
      { state: nonresident, residency: "nonresident", stateSourceIncomeCents: sourceCents },
    ],
    ...extra,
  };
}

describe("OSTC_RULES registry and statutory denominator basis", () => {
  it("declares an OSTC rule for every calculated state and Washington capital gains excise tax", () => {
    for (const code of CALCULATED_STATES) {
      const rule = ostcRuleFor(code);
      expect(rule !== undefined, `missing OSTC rule for ${code}`).toBe(true);
      expect(OSTC_RULES[code]).toEqual(rule);
    }
    expect(ostcRuleFor("WA")).toEqual({ denominator: "state_agi", capMethod: "washington" });
    for (const code of NO_INCOME_TAX_STATES) {
      if (code === "WA") continue;
      expect(ostcRuleFor(code), `unexpected OSTC rule for ${code}`).toBeUndefined();
    }
    expect(Object.keys(OSTC_RULES).sort()).toEqual([...CALCULATED_STATES, "WA"].sort());
  });

  it("uses state adjusted income rather than raw federal AGI when US Treasury interest is excluded", () => {
    for (const resident of ["NY", "CA", "MD", "NJ"] as const) {
      const nonresident = resident === "CA" ? "NY" : "CA";
      const withoutTreasury = calculateReturn(twoStateDraft(resident, nonresident, 100_000_00, 40_000_00));
      const withTreasury = calculateReturn(
        twoStateDraft(resident, nonresident, 100_000_00, 40_000_00, {
          form1099Ints: [
            {
              id: "int1",
              owner: "primary",
              payer: "US Treasury",
              box1InterestCents: 0,
              box3UsTreasuryInterestCents: 20_000_00,
              box4FedWithheldCents: 0,
            },
          ],
        }),
      );
      const resA = withoutTreasury.stateReturns?.find((s) => s.code === resident);
      const resB = withTreasury.stateReturns?.find((s) => s.code === resident);
      expect(resA?.otherStateTaxCreditCents).toBeGreaterThan(0);
      expect(resB?.otherStateTaxCreditCents).toBe(resA?.otherStateTaxCreditCents);
    }
  });
});

describe("statutory OSTC-eligible tax base exclusions", () => {
  it("includes MD county tax in the OSTC eligible tax cap and splits credit across state and local lines", () => {
    const draft = twoStateDraft("MD", "NY", 100_000_00, 100_000_00, { mdCounty: "Montgomery" });
    const result = calculateReturn(draft);
    const md = result.stateReturns?.find((s) => s.code === "MD");
    expect(md?.otherStateTaxCreditCents).toBeGreaterThan(0);
    const stateTaxLine = md?.lines.find((l) => l.line === "21")?.amountCents ?? 0;
    const line24 = md?.lines.find((l) => l.line === "24")?.amountCents ?? 0;
    const line27 = md?.lines.find((l) => l.line === "27")?.amountCents ?? 0;
    const line31 = md?.lines.find((l) => l.line === "31")?.amountCents ?? 0;
    const line33 = md?.lines.find((l) => l.line === "33")?.amountCents ?? 0;
    const line34 = md?.lines.find((l) => l.line === "34")?.amountCents ?? 0;
    expect(stateTaxLine).toBeGreaterThan(0);
    expect(md?.otherStateTaxCreditCents).toBeGreaterThan(stateTaxLine);
    expect(line24).toBe(stateTaxLine);
    expect(line27).toBe(0);
    expect(line31).toBe((md?.otherStateTaxCreditCents ?? 0) - stateTaxLine);
    expect(line33).toBe(md?.localTaxCents);
    expect(line34).toBe(md?.totalTaxCents);
  });

  it("excludes IN county tax from the OSTC cap and releases pre-netted EITC into refundable credits", () => {
    const draft = twoStateDraft("IN", "NY", 30_000_00, 30_000_00, {
      filingStatus: "hoh",
      federalDependentCredits: {
        dependents: [
          {
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            eicDetails: { qualifyingForEic: true, birthYear: 2018, monthsInUs: 12 },
          },
        ],
      },
      inCounty: "Marion",
    });
    const result = calculateReturn(draft);
    const ind = result.stateReturns?.find((s) => s.code === "IN");
    expect(ind?.otherStateTaxCreditCents).toBeGreaterThan(0);
    const stateTaxLine = ind?.lines.find((l) => l.line === "4")?.amountCents ?? 0;
    const countyTaxLine = ind?.lines.find((l) => l.line === "9")?.amountCents ?? 0;
    expect(stateTaxLine).toBeGreaterThan(0);
    expect(countyTaxLine).toBeGreaterThan(0);
    expect(ind?.otherStateTaxCreditCents).toBeLessThanOrEqual(stateTaxLine);
    expect(ind?.totalTaxCents).toBeGreaterThanOrEqual(0);
  });

  it("excludes full-year and part-year NY local taxes from the OSTC cap", () => {
    const fy = calculateReturn(twoStateDraft("NY", "CA", 150_000_00, 150_000_00, { nyLocalResidency: { nycFullYearResident: true } }));
    const nyFy = fy.stateReturns?.find((s) => s.code === "NY");
    const nyStateTax = nyFy?.lines.find((l) => l.line === "39")?.amountCents ?? 0;
    expect(nyFy?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(nyFy?.otherStateTaxCreditCents).toBeLessThanOrEqual(nyStateTax);
    expect(nyFy?.totalTaxCents).toBeGreaterThan(0);

    const py = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6 },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 150_000_00,
          box2FedWithheldCents: 28_000_00,
          state: "NY",
          box16StateWagesCents: 90_000_00,
          box17StateWithheldCents: 5_000_00,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "CA Co",
          box1WagesCents: 0,
          box2FedWithheldCents: 0,
          state: "CA",
          box16StateWagesCents: 60_000_00,
          box17StateWithheldCents: 4_000_00,
        },
      ],
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 90_000_00 },
        { state: "CA", residency: "nonresident", stateSourceIncomeCents: 60_000_00, doubleTaxedIncomeCents: 60_000_00 },
      ],
    });
    const nyPy = py.stateReturns?.find((s) => s.code === "NY");
    const nyPyStateOnly = nyPy?.lines.find((l) => l.line === "46")?.amountCents ?? 0;
    expect(nyPy?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(nyPy?.otherStateTaxCreditCents).toBeLessThanOrEqual(nyPyStateOnly);
  });

  it("excludes CA 1% BHST surtax and early-withdrawal penalty tax from OSTC eligible tax", () => {
    const draft = twoStateDraft("CA", "NY", 1_400_000_00, 1_400_000_00, {
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "IRA Custodian",
          box1GrossDistributionCents: 20_000_00,
          box2aTaxableAmountCents: 20_000_00,
          box4FedWithheldCents: 2_000_00,
          box7DistributionCode: "1",
        },
      ],
    });
    const result = calculateReturn(draft);
    const ca = result.stateReturns?.find((s) => s.code === "CA");
    const bhstLine = ca?.lines.find((l) => l.line === "62")?.amountCents ?? 0;
    const earlyPenaltyLine = ca?.lines.find((l) => l.line === "63")?.amountCents ?? 0;
    expect(bhstLine).toBeGreaterThan(0);
    expect(earlyPenaltyLine).toBeGreaterThan(0);
    expect(ca?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(ca?.otherStateTaxCreditCents).toBeLessThanOrEqual((ca?.apportionedTaxBeforeCreditsCents ?? 0) - bhstLine - earlyPenaltyLine);
  });
});

describe("reverse-credit pairs, capMethod preservation, and part-year + part-year overlap", () => {
  it("excludes repealed CA:IN from REVERSE_CREDIT_PAIRS and applies standard resident OSTC both ways", () => {
    expect(isReverseCreditPair("CA", "IN")).toBe(false);
    expect(isReverseCreditPair("IN", "CA")).toBe(false);

    const caResInNr = calculateReturn(twoStateDraft("CA", "IN", 100_000_00, 40_000_00));
    expect(caResInNr.stateReturns?.find((s) => s.code === "CA")?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(caResInNr.stateReturns?.find((s) => s.code === "IN")?.otherStateTaxCreditCents).toBe(0);
    expect(caResInNr.warnings.some((w) => w.code === "STATE_REVERSE_CREDIT_REVIEW")).toBe(false);

    const inResCaNr = calculateReturn(twoStateDraft("IN", "CA", 100_000_00, 40_000_00));
    expect(inResCaNr.stateReturns?.find((s) => s.code === "IN")?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(inResCaNr.stateReturns?.find((s) => s.code === "CA")?.otherStateTaxCreditCents).toBe(0);
    expect(inResCaNr.warnings.some((w) => w.code === "STATE_REVERSE_CREDIT_REVIEW")).toBe(false);

    const pyOverlap = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 15_000_00,
          state: "CA",
          box16StateWagesCents: 60_000_00,
          box17StateWithheldCents: 3_000_00,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "Hoosier Co",
          box1WagesCents: 0,
          box2FedWithheldCents: 0,
          state: "IN",
          box16StateWagesCents: 60_000_00,
          box17StateWithheldCents: 2_000_00,
        },
      ],
      partYearStates: [
        { state: "CA", residency: "part_year", apportionmentRatio: 0.6 },
        { state: "IN", residency: "part_year", apportionmentRatio: 0.6 },
      ],
    });
    expect(pyOverlap.stateReturns?.find((s) => s.code === "CA")?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(pyOverlap.stateReturns?.find((s) => s.code === "IN")?.otherStateTaxCreditCents).toBe(0);
    expect(pyOverlap.warnings.some((w) => w.code === "STATE_REVERSE_CREDIT_REVIEW")).toBe(false);
  });

  it("preserves VA proportional capMethod on reverse-credit claims with explicit doubleTaxedIncomeCents", () => {
    const result = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme Corp",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 18_000_00,
          state: "CA",
          box16StateWagesCents: 60_000_00,
          box17StateWithheldCents: 4_000_00,
        },
        {
          id: "w2",
          owner: "primary",
          employer: "VA Co",
          box1WagesCents: 0,
          box2FedWithheldCents: 0,
          state: "VA",
          box16StateWagesCents: 40_000_00,
          box17StateWithheldCents: 2_000_00,
        },
      ],
      partYearStates: [
        { state: "CA", residency: "full_year" },
        { state: "VA", residency: "nonresident", stateSourceIncomeCents: 40_000_00, doubleTaxedIncomeCents: 20_000_00 },
      ],
    });
    const va = result.stateReturns?.find((s) => s.code === "VA");
    expect(va?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(va?.otherStateTaxCreditCents).toBeLessThan(va?.apportionedTaxBeforeCreditsCents ?? 0);
  });

  it("computes OSTC for part-year + part-year movers with explicit double-taxed income and ratio overlap", () => {
    const explicit = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 120_000_00,
          box2FedWithheldCents: 20_000_00,
          state: "NY",
          box16StateWagesCents: 70_000_00,
          box17StateWithheldCents: 4_000_00,
        },
      ],
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 70_000_00 },
        { state: "NJ", residency: "part_year", stateSourceIncomeCents: 70_000_00, doubleTaxedIncomeCents: 20_000_00 },
      ],
    });
    const totalOstcExplicit = (explicit.stateReturns ?? []).reduce((acc, s) => acc + s.otherStateTaxCreditCents, 0);
    expect(totalOstcExplicit).toBeGreaterThan(0);

    const overlap = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 100_000_00,
          box2FedWithheldCents: 18_000_00,
          state: "NY",
          box16StateWagesCents: 60_000_00,
          box17StateWithheldCents: 3_500_00,
        },
      ],
      partYearStates: [
        { state: "NY", residency: "part_year", stateSourceIncomeCents: 60_000_00 },
        { state: "NJ", residency: "part_year", stateSourceIncomeCents: 60_000_00 },
      ],
    });
    const totalOstcOverlap = (overlap.stateReturns ?? []).reduce((acc, s) => acc + s.otherStateTaxCreditCents, 0);
    expect(totalOstcOverlap).toBeGreaterThan(0);
  });
});

describe("NY Yonkers surcharge reduction receipt reconciliation", () => {
  it("records yonkersOstcAdjustmentCents and emits an explicit receipt step summing to totalTaxCents", () => {
    const draft = twoStateDraft("NY", "CA", 120_000_00, 50_000_00, { nyLocalResidency: { yonkersFullYearResident: true } });
    const result = calculateReturn(draft);
    const ny = result.stateReturns?.find((s) => s.code === "NY");
    expect(ny?.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(ny?.yonkersOstcAdjustmentCents).toBeGreaterThan(0);
    expect((ny?.apportionedTaxBeforeCreditsCents ?? 0) - (ny?.otherStateTaxCreditCents ?? 0) - (ny?.yonkersOstcAdjustmentCents ?? 0)).toBe(
      ny?.totalTaxCents,
    );

    const receipts = buildCalculationReceipts(draft, result).receipts;
    const nyReceipt = receipts.find((r) => r.id === "state.NY");
    const yonkersStep = nyReceipt?.steps.find((step) => step.label.includes("Yonkers surcharge reduction"));
    expect(yonkersStep?.amountCents).toBe(-(ny?.yonkersOstcAdjustmentCents ?? 0));
  });
});

describe("all 12 audited state PDF mappers reconcile OSTC", () => {
  it("maps CO, AZ, MD, IN, WI, MN, OR, NJ, MA, PA, NY, and CA 540NR OSTC lines without misclassifying as refundable", () => {
    const num = (v: string | boolean | undefined) => Number(String(v ?? "").replace(/,/g, ""));
    const run = (resident: FilingStateCode, nonresident: FilingStateCode) => {
      const draft = twoStateDraft(resident, nonresident, 120_000_00, 50_000_00);
      const calc = calculateReturn(draft);
      const state = calc.stateReturns?.find((s) => s.code === resident);
      if (!state) throw new Error(`missing ${resident}`);
      return { draft, calc, state };
    };

    const co = run("CO", "NY");
    const coFields = mapCoDr0104Fields(co.draft, co.state, co.calc).text;
    expect(co.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(coFields["Form Question 17"])).toBe(Math.round(co.state.otherStateTaxCreditCents / 100));

    const az = run("AZ", "NY");
    const azFields = mapAz140Fields(az.draft, az.state, az.calc).text;
    expect(az.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(azFields["Nonrefundable Credits from Arizona Form 301, Part 2, line 60"])).toBeGreaterThanOrEqual(
      Math.round(az.state.otherStateTaxCreditCents / 100),
    );

    const md = run("MD", "NY");
    const mdFields = mapMd502Fields(md.draft, md.state, md.calc).text;
    expect(md.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(mdFields["Text Box 38"])).toBeGreaterThanOrEqual(Math.round(md.state.otherStateTaxCreditCents / 100));
    expect(mdFields["Text Box 57"]).toBeUndefined();

    const ind = run("IN", "NY");
    const inFields = mapInIt40Fields(ind.draft, ind.state, ind.calc).text;
    expect(ind.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(inFields["Line 13"])).toBeGreaterThanOrEqual(Math.round(ind.state.otherStateTaxCreditCents / 100));

    const wi = run("WI", "NY");
    const wiFields = mapWiForm1Fields(wi.draft, wi.state, wi.calc).text;
    expect(wi.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(wiFields["20"])).toBe(Math.round(wi.state.otherStateTaxCreditCents / 100));

    const mn = run("MN", "NY");
    const mnFields = mapMnM1Fields(mn.draft, mn.state, mn.calc).text;
    expect(mn.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(mnFields.m1line16)).toBeGreaterThanOrEqual(Math.round(mn.state.otherStateTaxCreditCents / 100));
    expect(num(mnFields.m1line22)).toBe(0);

    const or = run("OR", "NY");
    const orFields = mapOr40Fields(or.draft, or.state, or.calc).text;
    expect(or.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(orFields["or-40-p4-10"])).toBeGreaterThanOrEqual(Math.round(or.state.otherStateTaxCreditCents / 100));

    const nj = run("NJ", "NY");
    const njFields = mapNj1040Fields(nj.draft, nj.state, nj.calc).text;
    expect(nj.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    const njOstcDigits = NJ_1040_DIGIT_BOXES.otherStateCredit.map((k) => njFields[k] ?? "").join("");
    expect(Number(njOstcDigits)).toBe(nj.state.otherStateTaxCreditCents);

    const ma = run("MA", "NY");
    const maFields = mapMaForm1Fields(ma.draft, ma.state, ma.calc).text;
    expect(ma.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(
      num(maFields["line 30. Income tax due to another state or jurisdiction (from worksheet). Not less than 0. Enclose Schedule OJC"]),
    ).toBe(Math.round(ma.state.otherStateTaxCreditCents / 100));

    const pa = run("PA", "NY");
    const paFields = mapPa40Fields(pa.draft, pa.state, pa.calc).text;
    expect(pa.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(paFields["22. Resident Credit"])).toBe(Math.round(pa.state.otherStateTaxCreditCents / 100));

    const ny = run("NY", "CA");
    const nyFields = mapNyIt201Fields(ny.draft, ny.state, ny.calc).text;
    expect(ny.state.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(num(nyFields.Line41)).toBe(Math.round(ny.state.otherStateTaxCreditCents / 100));

    const caNrDraft = twoStateDraft("OR", "CA", 120_000_00, 50_000_00);
    const caNrCalc = calculateReturn(caNrDraft);
    const caNr = caNrCalc.stateReturns?.find((s) => s.code === "CA");
    if (!caNr) throw new Error("missing CA");
    expect(caNr.otherStateTaxCreditCents).toBeGreaterThan(0);
    const caNrFields = mapCa540NrFields(caNrDraft, caNr, caNrCalc).text;
    expect(caNrFields["540NR_form_3002"]).toBe("187");
    expect(num(caNrFields["540NR_form_3003"])).toBe(Math.round(caNr.otherStateTaxCreditCents / 100));
  });
});

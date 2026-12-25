import { describe, expect, it } from "vitest";
import { MD_505_FIELDS, mapMd505Fields } from "../../src/export/states/az-md-pynr-field-maps.js";
import {
  mapNyIt201Fields,
  mapNyIt203Fields,
  NY_IT201_LOCAL_FIELDS,
  NY_IT203_LOCAL_FIELDS,
} from "../../src/export/states/state-field-maps.js";
import { IA_1040_FIELDS, mapIa1040Fields } from "../../src/export/states/ut-ia-ks-field-maps.js";
import { d, sumSafeCents } from "../../src/tax/core/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema, W2Schema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { summarizeMultiStateReturns } from "../../src/tax/states/client.js";
import { runProperty } from "../helpers/property-harness.js";

const whole = (cents: number): string => String(Math.round(cents / 100));

function baseW2(
  state: string,
  wagesCents: number,
  extra: Partial<{
    box17StateWithheldCents: number;
    box18LocalWagesCents: number;
    box19LocalWithheldCents: number;
    box20LocalityName: string;
    box19NycWithheldCents: number;
    box19YonkersWithheldCents: number;
  }> = {},
) {
  return {
    id: `w-${state}`,
    owner: "primary" as const,
    employer: "Acme Corp",
    state,
    box1WagesCents: wagesCents,
    box2FedWithheldCents: d(10_000),
    box16StateWagesCents: wagesCents,
    box17StateWithheldCents: extra.box17StateWithheldCents ?? d(2_000),
    ...(extra.box18LocalWagesCents !== undefined ? { box18LocalWagesCents: extra.box18LocalWagesCents } : {}),
    ...(extra.box19LocalWithheldCents !== undefined ? { box19LocalWithheldCents: extra.box19LocalWithheldCents } : {}),
    ...(extra.box20LocalityName !== undefined ? { box20LocalityName: extra.box20LocalityName } : {}),
    ...(extra.box19NycWithheldCents !== undefined ? { box19NycWithheldCents: extra.box19NycWithheldCents } : {}),
    ...(extra.box19YonkersWithheldCents !== undefined ? { box19YonkersWithheldCents: extra.box19YonkersWithheldCents } : {}),
  };
}

describe("Apportionment localTaxCents isolation and MultiStateSummary", () => {
  it("property: IN, NY, and MD non-full-year returns never inherit full-year localTaxCents", () => {
    const inInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "IL",
      inCounty: "Marion",
      w2s: [baseW2("IL", d(60_000)), baseW2("IN", d(40_000))],
      partYearStates: [
        { state: "IL", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: d(40_000) },
      ],
    };
    const inResult = calculateReturn(inInput);
    expect(inResult.invariants).toEqual([]);
    const inRow = inResult.stateReturns?.find((r) => r.code === "IN");
    expect(inRow?.localTaxCents).toBe(0);
    expect(inRow?.lines.find((l) => l.line === "9")).toBeUndefined();

    const nyInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NJ",
      nyLocalResidency: { nycFullYearResident: true, useTaxCents: 0 },
      w2s: [baseW2("NJ", d(50_000)), baseW2("NY", d(50_000))],
      partYearStates: [
        { state: "NJ", residency: "full_year" },
        { state: "NY", residency: "nonresident", apportionmentRatio: 0.5, stateSourceIncomeCents: d(50_000) },
      ],
    };
    const nyResult = calculateReturn(nyInput);
    expect(nyResult.invariants).toEqual([]);
    const nyRow = nyResult.stateReturns?.find((r) => r.code === "NY");
    expect(nyRow?.localTaxCents).toBe(0);

    const mdRecipInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "VA",
      mdCounty: "Montgomery",
      w2s: [baseW2("VA", d(60_000)), baseW2("MD", d(40_000))],
      partYearStates: [
        { state: "VA", residency: "full_year" },
        { state: "MD", residency: "nonresident", apportionmentRatio: 0.4, stateSourceIncomeCents: d(40_000) },
      ],
    };
    const mdRecipResult = calculateReturn(mdRecipInput);
    expect(mdRecipResult.invariants).toEqual([]);
    const mdRecipRow = mdRecipResult.stateReturns?.find((r) => r.code === "MD");
    expect(mdRecipRow?.taxableIncomeCents).toBe(0);
    expect(mdRecipRow?.totalTaxCents).toBe(0);
    expect(mdRecipRow?.localTaxCents).toBe(0);

    const mdInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "DE",
      mdCounty: "Montgomery",
      w2s: [baseW2("DE", d(60_000)), baseW2("MD", d(40_000))],
      partYearStates: [
        { state: "DE", residency: "full_year" },
        { state: "MD", residency: "nonresident", apportionmentRatio: 0.4, stateSourceIncomeCents: d(40_000) },
      ],
    };
    const mdResult = calculateReturn(mdInput);
    expect(mdResult.invariants).toEqual([]);
    const mdRow = mdResult.stateReturns?.find((r) => r.code === "MD");
    const expectedSpecialNrCents = Math.round(((mdRow?.taxableIncomeCents ?? 0) * 225) / 10_000);
    expect(expectedSpecialNrCents).toBeGreaterThan(0);
    expect(mdRow?.localTaxCents).toBe(expectedSpecialNrCents);

    const summary = summarizeMultiStateReturns(mdResult.stateReturns ?? []);
    expect(summary.totalLocalTaxCents).toBe(sumSafeCents((mdResult.stateReturns ?? []).map((row) => row.localTaxCents ?? 0)));
    expect(summary.totalLocalTaxCents).toBe(expectedSpecialNrCents);
  });
});

describe("Maryland Form 505 Special Nonresident Tax and Form 502 Local Credits", () => {
  it("property: MD Form 505 computes 2.25% Special Nonresident Tax on mdTaxableCents and exports Line 32b", () => {
    runProperty({
      name: "MD Form 505 2.25% Special Nonresident Tax",
      runs: 25,
      baseSeed: 0x505_0001,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        wagesCents: rng.cents(d(30_000), d(300_000)),
        ratio: rng.pick([0.25, 0.45, 0.6, 0.8] as const),
      }),
      check: ({ taxYear, wagesCents, ratio }) => {
        const input: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "MD",
          w2s: [baseW2("MD", wagesCents, { box17StateWithheldCents: d(4_000) })],
          partYearStates: [{ state: "MD", residency: "nonresident", apportionmentRatio: ratio }],
        };
        const result = calculateReturn(input);
        expect(result.invariants).toEqual([]);
        const mdRow = result.stateReturns?.find((r) => r.code === "MD");
        expect(mdRow?.formName).toBe("Form 505");
        const taxable = mdRow?.taxableIncomeCents ?? 0;
        const expectedSurtax = Math.round((taxable * 225) / 10_000);
        const bracketLine = mdRow?.lines.find((l) => l.line === "505NR 16")?.amountCents ?? 0;
        const capGainLine = mdRow?.lines.find((l) => l.line === "32d")?.amountCents ?? 0;
        expect(mdRow?.localTaxCents).toBe(expectedSurtax);
        expect(mdRow?.lines.find((l) => l.line === "32b")?.amountCents).toBe(expectedSurtax);
        expect(mdRow?.totalTaxCents).toBe(bracketLine + expectedSurtax + capGainLine);
        const mapped = mapMd505Fields(input, mdRow!, result);
        expect(mapped.text[MD_505_FIELDS.surtax32b]).toBe(whole(expectedSurtax));
        expect(mapped.text[MD_505_FIELDS.totalTax32e]).toBe(whole(mdRow!.totalTaxCents));
      },
    });
  });

  it("MD Form 502 resident Local EITC and Poverty Level Credits reduce local tax without going negative", () => {
    const eitcInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      roundingMode: "cents",
      state: "MD",
      mdCounty: "Montgomery",
      federalDependentCredits: { dependents: [{ age: 5, qualifyingChildUnder17: true, tin: "work_ssn" }] },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      w2s: [baseW2("MD", d(22_000), { box17StateWithheldCents: d(500) })],
    };
    const eitcResult = calculateReturn(eitcInput);
    expect(eitcResult.invariants).toEqual([]);
    const line28 = eitcResult.state.lines.find((l) => l.line === "28")?.amountCents ?? 0;
    const line29 = eitcResult.state.lines.find((l) => l.line === "29")?.amountCents ?? 0;
    expect(line28).toBeGreaterThan(0);
    expect(line29).toBeGreaterThan(0);
    expect(eitcResult.state.localTaxCents).toBeGreaterThanOrEqual(0);
    expect(eitcResult.state.localTaxCents).toBeLessThan(line28);

    const povertyInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "MD",
      mdCounty: "Montgomery",
      w2s: [baseW2("MD", d(12_000), { box17StateWithheldCents: d(200) })],
    };
    const povertyResult = calculateReturn(povertyInput);
    expect(povertyResult.invariants).toEqual([]);
    const povGross = povertyResult.state.lines.find((l) => l.line === "28")?.amountCents ?? 0;
    const povCredit = povertyResult.state.lines.find((l) => l.line === "30")?.amountCents ?? 0;
    expect(povGross).toBeGreaterThan(0);
    expect(povCredit).toBeGreaterThan(0);
    expect(povertyResult.state.localTaxCents).toBe(0);
  });
});

describe("Iowa IA 1040 school district and EMS surtax", () => {
  it("emits IA_LOCAL_SURTAX_NOT_INCLUDED when unset and reconciles localSurtax, totalStateLocal, and overpayment when set", () => {
    const unsetInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "IA",
      w2s: [baseW2("IA", d(80_000), { box17StateWithheldCents: d(4_000) })],
    };
    const unsetResult = calculateReturn(unsetInput);
    expect(unsetResult.invariants).toEqual([]);
    expect(unsetResult.state.warnings.map((w) => w.code)).toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");

    const setInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IA",
      iaSchoolDistrictCode: "1737",
      iaSchoolDistrictSurtaxRate: 0.1,
      iaEmsSurtaxRate: 0.01,
      w2s: [baseW2("IA", d(80_000), { box17StateWithheldCents: d(4_000) })],
    };
    const setResult = calculateReturn(setInput);
    expect(setResult.invariants).toEqual([]);
    expect(setResult.state.warnings.map((w) => w.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    const iaTax = setResult.state.lines.find((l) => l.line === "4")?.amountCents ?? 0;
    const exCredit = setResult.state.lines.find((l) => l.line === "4a")?.amountCents ?? 0;
    const stateAfterEx = Math.max(0, iaTax - exCredit);
    const expectedSurtax = Math.round((stateAfterEx * 11) / 100);
    expect(setResult.state.localTaxCents).toBe(expectedSurtax);
    expect(setResult.state.lines.find((l) => l.line === "19")?.amountCents).toBe(expectedSurtax);
    expect(setResult.state.totalTaxCents).toBe(stateAfterEx + expectedSurtax);

    const mapped = mapIa1040Fields(setInput, setResult.state, setResult);
    const centsOf = (field: string) => Number(mapped.text[field]) * 100 + Number(mapped.text[`${field} (cents)`]);
    expect(centsOf(IA_1040_FIELDS.localSurtax)).toBe(expectedSurtax);
    expect(centsOf(IA_1040_FIELDS.totalStateLocal)).toBe(stateAfterEx + expectedSurtax);
    expect(centsOf(IA_1040_FIELDS.overpayment)).toBe(
      Math.max(0, centsOf(IA_1040_FIELDS.totalPayments) - centsOf(IA_1040_FIELDS.totalStateLocal)),
    );
    expect(centsOf(IA_1040_FIELDS.overpayment)).toBe(setResult.state.refundCents);
  });

  it("exempts IA nonresidents from school district/EMS surtax and applies surtax to IA part-year apportioned tax", () => {
    const baseNr: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "MN",
      w2s: [baseW2("MN", d(60_000)), baseW2("IA", d(40_000))],
      partYearStates: [
        { state: "MN", residency: "full_year" },
        { state: "IA", residency: "nonresident", apportionmentRatio: 0.4, stateSourceIncomeCents: d(40_000) },
      ],
    };
    const nrUnset = calculateReturn(baseNr);
    const nrWithoutRates = calculateReturn({ ...baseNr, iaSchoolDistrictSurtaxRate: 0, iaEmsSurtaxRate: 0 });
    const nrWithRates = calculateReturn({ ...baseNr, iaSchoolDistrictSurtaxRate: 0.1, iaEmsSurtaxRate: 0.01 });
    expect(nrUnset.invariants).toEqual([]);
    expect(nrWithRates.invariants).toEqual([]);
    const iaNrUnset = nrUnset.stateReturns?.find((r) => r.code === "IA");
    const iaNrZero = nrWithoutRates.stateReturns?.find((r) => r.code === "IA");
    const iaNrWith = nrWithRates.stateReturns?.find((r) => r.code === "IA");
    expect(iaNrUnset?.warnings.map((w) => w.code)).not.toContain("IA_LOCAL_SURTAX_NOT_INCLUDED");
    expect(iaNrUnset?.localTaxCents).toBe(0);
    expect(iaNrWith?.localTaxCents).toBe(0);
    expect(iaNrWith?.totalTaxCents).toBe(iaNrZero?.totalTaxCents);
    expect(iaNrWith?.lines.find((l) => l.line === "19")).toBeUndefined();

    const pyResult = calculateReturn({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IA",
      iaSchoolDistrictCode: "1737",
      iaSchoolDistrictSurtaxRate: 0.1,
      iaEmsSurtaxRate: 0.01,
      w2s: [baseW2("IA", d(40_000)), baseW2("MN", d(60_000))],
      partYearStates: [
        { state: "IA", residency: "part_year", apportionmentRatio: 0.4, stateSourceIncomeCents: d(40_000) },
        { state: "MN", residency: "part_year", apportionmentRatio: 0.6, stateSourceIncomeCents: d(60_000) },
      ],
    });
    expect(pyResult.invariants).toEqual([]);
    const iaPy = pyResult.stateReturns?.find((r) => r.code === "IA");
    const apportionedStateTax = iaPy?.lines.find((l) => l.line === "Tax")?.amountCents ?? 0;
    const expectedPySurtax = Math.round((apportionedStateTax * 11) / 100);
    expect(expectedPySurtax).toBeGreaterThan(0);
    expect(iaPy?.localTaxCents).toBe(expectedPySurtax);
    expect(iaPy?.lines.find((l) => l.line === "19")?.amountCents).toBe(expectedPySurtax);
    expect(iaPy?.totalTaxCents).toBe(apportionedStateTax + expectedPySurtax);
  });
});

describe("Indiana IT-40PNR nonresident county tax", () => {
  it("ignores inCounty for nonresidents unless inNonresidentWorkCounty is set and returns localTaxCents explicitly", () => {
    const withoutWorkCounty: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "cents",
      state: "IL",
      inCounty: "Marion",
      w2s: [baseW2("IL", d(50_000)), baseW2("IN", d(50_000))],
      partYearStates: [
        { state: "IL", residency: "full_year" },
        { state: "IN", residency: "nonresident", stateSourceIncomeCents: d(50_000) },
      ],
    };
    const r1 = calculateReturn(withoutWorkCounty);
    const in1 = r1.stateReturns?.find((r) => r.code === "IN");
    expect(in1?.localTaxCents).toBe(0);
    expect(in1?.lines.find((l) => l.line === "9")).toBeUndefined();

    const withWorkCounty: TaxReturnInputDraft = { ...withoutWorkCounty, inNonresidentWorkCounty: "Hamilton" };
    const r2 = calculateReturn(withWorkCounty);
    const in2 = r2.stateReturns?.find((r) => r.code === "IN");
    const expectedHamilton = Math.round(((in2?.taxableIncomeCents ?? 0) * 11_000) / 1_000_000);
    expect(in2?.localTaxCents).toBe(expectedHamilton);
    expect(in2?.lines.find((l) => l.line === "9")?.amountCents).toBe(expectedHamilton);
  });
});

describe("NY IT-201 and IT-203 local AcroForm PDF export", () => {
  it("populates IT-201 lines 47-59 and 69-70 and IT-203 local lines without NY_LOCAL_LINES_NOT_EXPORTED", () => {
    const it201Input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      nyLocalResidency: { nycFullYearResident: true, useTaxCents: d(120) },
      earnedIncomeCredit: { qualifyingChildrenCount: 1, meetsAgeAndResidencyRules: true },
      federalDependentCredits: { dependents: [{ age: 6, qualifyingChildUnder17: true, tin: "work_ssn" }] },
      w2s: [baseW2("NY", d(25_000), { box17StateWithheldCents: d(500), box19NycWithheldCents: d(600) })],
    };
    const it201Result = calculateReturn(it201Input);
    const mapped201 = mapNyIt201Fields(it201Input, it201Result.state, it201Result);
    expect(mapped201.warnings.some((w) => w.includes("NY_LOCAL_LINES_NOT_EXPORTED"))).toBe(false);
    expect(Number(mapped201.text[NY_IT201_LOCAL_FIELDS.nycTaxableIncome])).toBeGreaterThan(0);
    expect(Number(mapped201.text[NY_IT201_LOCAL_FIELDS.totalLocalTaxes])).toBeGreaterThan(0);
    expect(mapped201.text[NY_IT201_LOCAL_FIELDS.useTax]).toBe("120");
    expect(Number(mapped201.text[NY_IT201_LOCAL_FIELDS.nycSchoolCreditFixed])).toBe(63);
    expect(Number(mapped201.text[NY_IT201_LOCAL_FIELDS.nycEic])).toBeGreaterThan(0);

    const it203Input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      partYearStates: [{ state: "NY", residency: "part_year", apportionmentRatio: 0.5 }],
      nyLocalResidency: { nycPartYearResident: true, nycMonthsResident: 6, nycPartYearTaxableIncomeCents: d(60_000), useTaxCents: 0 },
      w2s: [baseW2("NY", d(120_000), { box17StateWithheldCents: d(3_000), box19NycWithheldCents: d(1_500) })],
    };
    const it203Result = calculateReturn(it203Input);
    const nyRow = it203Result.stateReturns?.find((r) => r.code === "NY");
    const mapped203 = mapNyIt203Fields(it203Input, nyRow!, it203Result, { state: "NY", residency: "part_year", apportionmentRatio: 0.5 });
    expect(mapped203.warnings.some((w) => w.includes("NY_LOCAL_LINES_NOT_EXPORTED"))).toBe(false);
    expect(Number(mapped203.text[NY_IT203_LOCAL_FIELDS.nycPartYearTax])).toBeGreaterThan(0);
    expect(Number(mapped203.text[NY_IT203_LOCAL_FIELDS.totalLocalTaxes])).toBeGreaterThan(0);
    expect(mapped203.text[NY_IT203_LOCAL_FIELDS.nycWithholding]).toBe("1500");

    const it201PyLocalInput: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "NY",
      nyLocalResidency: {
        nycPartYearResident: true,
        nycMonthsResident: 6,
        nycPartYearTaxableIncomeCents: d(50_000),
        yonkersPartYearResident: true,
        yonkersMonthsResident: 6,
        yonkersPartYearNetStateTaxCents: d(2_000),
        useTaxCents: 0,
      },
      w2s: [baseW2("NY", d(100_000), { box17StateWithheldCents: d(5_000) })],
    };
    const it201PyLocalResult = calculateReturn(it201PyLocalInput);
    const mapped201Py = mapNyIt201Fields(it201PyLocalInput, it201PyLocalResult.state, it201PyLocalResult);
    expect(mapped201Py.text[NY_IT201_LOCAL_FIELDS.nycTaxableIncome]).toBeUndefined();
    expect(Number(mapped201Py.text[NY_IT201_LOCAL_FIELDS.nycPartYearTax])).toBeGreaterThan(0);
    expect(mapped201Py.text[NY_IT201_LOCAL_FIELDS.yonkersResidentSurcharge]).toBeUndefined();
    expect(Number(mapped201Py.text[NY_IT201_LOCAL_FIELDS.yonkersPartYearSurcharge])).toBeGreaterThan(0);
  });
});

describe("W-2 generic Box 18/19/20 withholding and MI/KY/DE/AL local warnings", () => {
  it("parses generic Box 18/19/20 alongside NYC/Yonkers fields and credits Box 19 in MD and IN", () => {
    const parsed = W2Schema.parse(
      baseW2("MD", d(90_000), {
        box18LocalWagesCents: d(90_000),
        box19LocalWithheldCents: d(2_500),
        box20LocalityName: "Montgomery",
        box19NycWithheldCents: d(100),
        box19YonkersWithheldCents: d(50),
      }),
    );
    expect(parsed.box18LocalWagesCents).toBe(d(90_000));
    expect(parsed.box19LocalWithheldCents).toBe(d(2_500));
    expect(parsed.box20LocalityName).toBe("Montgomery");
    expect(parsed.box19NycWithheldCents).toBe(d(100));
    expect(parsed.box19YonkersWithheldCents).toBe(d(50));

    const mdRes = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "MD",
        mdCounty: "Montgomery",
        w2s: [baseW2("MD", d(90_000), { box17StateWithheldCents: d(4_000), box19LocalWithheldCents: d(2_500) })],
      }),
    );
    expect(mdRes.state.localWithholdingCents).toBe(d(2_500));
    expect(mdRes.state.refundCents - mdRes.state.amountOwedCents).toBe(mdRes.state.withholdingCents + d(2_500) - mdRes.state.totalTaxCents);

    const inRes = calculateReturn(
      TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "IN",
        inCounty: "Marion",
        w2s: [baseW2("IN", d(90_000), { box17StateWithheldCents: d(2_700), box19LocalWithheldCents: d(1_800) })],
      }),
    );
    expect(inRes.state.localWithholdingCents).toBe(d(1_800));
    expect(inRes.state.refundCents - inRes.state.amountOwedCents).toBe(inRes.state.withholdingCents + d(1_800) - inRes.state.totalTaxCents);
  });

  it("emits advisory local-tax warnings for MI, KY, DE, and AL", () => {
    const cases: Array<readonly ["MI" | "KY" | "DE" | "AL", string]> = [
      ["MI", "MI_LOCAL_INCOME_TAX"],
      ["KY", "KY_LOCAL_INCOME_TAX"],
      ["DE", "DE_LOCAL_INCOME_TAX"],
      ["AL", "AL_LOCAL_INCOME_TAX"],
    ];
    for (const [state, expectedCode] of cases) {
      const result = calculateReturn({ taxYear: 2025, filingStatus: "single", state, w2s: [baseW2(state, d(75_000))] });
      expect(result.invariants).toEqual([]);
      expect(result.state.warnings.map((w) => w.code)).toContain(expectedCode);
    }
  });
});

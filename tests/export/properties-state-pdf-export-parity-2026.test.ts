import { describe, expect, it } from "vitest";
import { AZ_140NR_FIELDS, AZ_140PY_FIELDS, mapAz140NrFields, mapAz140PyFields } from "../../src/export/states/az-md-pynr-field-maps.js";
import { AZ_140_FIELDS, mapAz140Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import { DC_D40_FIELDS, mapDcD40Fields } from "../../src/export/states/id-dc-mt-field-maps.js";
import { mapMi1040Fields } from "../../src/export/states/il-pa-oh-ga-mi-field-maps.js";
import { LA_IT540_FIELDS, mapLaIt540Fields } from "../../src/export/states/la-ky-or-field-maps.js";
import { mi1040FieldsForYear, miExemptionAmounts } from "../../src/export/states/mi-year-amounts.js";
import { mapMnM1FieldsPyNr } from "../../src/export/states/pynr-mn-ut-field-maps.js";
import { MN_M1NR_FIELDS, mapMnM1NrFields } from "../../src/export/states/pynr-wi-mn-ut-field-maps.js";
import { planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { MN_M1_FIELDS, mapMnM1Fields, mapWiForm1Fields, WI_FORM1_FIELDS } from "../../src/export/states/wi-mn-field-maps.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

type Draft = TaxReturnInputDraft;

const whole = (cents: number): string => String(Math.round(cents / 100));
const num = (text: Record<string, string>, field: string): number => Number(text[field] ?? "0");

function makeInput(state: StateCode, taxYear: TaxYear, wagesCents: number, extra: Partial<Draft> = {}): Draft {
  return TaxReturnInputSchema.parse({
    taxYear,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: wagesCents,
        box2FedWithheldCents: 0,
        state,
        box16StateWagesCents: wagesCents,
        box17StateWithheldCents: 100_000,
      },
    ],
    stateEstimatedPaymentsCents: { [state]: 0 },
    ...extra,
  });
}

function stateOf(result: ReturnType<typeof calculateReturn>) {
  return (result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns[0] : result.state)!;
}

const childDep = (age: number) => ({ age, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" as const });

const scheduleAWithCharitable = (cashCents: number) => ({
  stateAndLocalTaxesCents: 0,
  mortgageInterestCents: 0,
  realEstateTaxesCents: 0,
  personalPropertyTaxesCents: 0,
  charitableCashCents: cashCents,
  charitableNonCashCents: 0,
  medicalExpensesCents: 0,
  otherItemizedCents: 0,
});

function bracketTaxDollars(
  taxableDollars: number,
  edges: readonly number[],
  rates: readonly number[] = [0.035, 0.044, 0.053, 0.0765],
): number {
  let remaining = taxableDollars;
  let lower = 0;
  let taxDollars = 0;
  for (let i = 0; i < rates.length; i++) {
    const edge = edges[i];
    const width = edge === undefined ? Number.POSITIVE_INFINITY : edge - lower;
    const inBand = Math.min(remaining, width);
    if (inBand <= 0) break;
    taxDollars += inBand * (rates[i] ?? 0);
    remaining -= inBand;
    lower = edge ?? lower;
  }
  return taxDollars;
}

describe("DC D-40 subtraction and credit export parity", () => {
  it.each([2025, 2026] as const)("prints refunds on line 9, unemployment on line 13 and no child credit on line 29 in %i", (year) => {
    const input = makeInput("DC", year, 4_000_000, {
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(8)] },
      form1099Gs: [
        { id: "g", owner: "primary", box1UnemploymentCents: 600_000, box2StateLocalRefundCents: 150_000, box4FederalWithholdingCents: 0 },
      ],
      priorYearStateRefundWorksheet: {
        itemizedDeductions: true,
        itemizedExcessOverStandardCents: 900_000,
        saltPaidCents: 800_000,
        saltCapCents: 1_000_000,
      },
    });
    const result = calculateReturn(input);
    const state = stateOf(result);
    const mapped = mapDcD40Fields(input, state, result);
    const F = DC_D40_FIELDS;
    expect([F.stateRefund, F.unemployment, F.otherSubtractions, F.subtractionsTotal, F.dcAgi].map((f) => num(mapped.text, f))).toEqual([
      1_500, 6_000, 0, 7_500, 40_000,
    ]);
    expect(mapped.text[F.refundableCreditsLine29]).toBe("0");
    expect(num(mapped.text, F.totalPayments) - num(mapped.text, F.totalTax)).toBe(
      Number(whole(state.refundCents)) - Number(whole(state.amountOwedCents)),
    );
  });
});

describe("AZ Form 140 blind and charitable add-on export parity", () => {
  it("maps the $1,500 blind exemption and foots AZ AGI to taxable income in 2025 and 2026", () => {
    for (const taxYear of [2025, 2026] as const) {
      const blindInput = makeInput("AZ", taxYear, 6_000_000, { primaryAge: 40, primaryBlind: true });
      const blindResult = calculateReturn(blindInput);
      const blindState = stateOf(blindResult);
      const mapped = mapAz140Fields(blindInput, blindState, blindResult);
      const F = AZ_140_FIELDS;
      expect(mapped.text[F.blindCount], `${taxYear}`).toBe("1");
      expect(mapped.text[F.blindExemption], `${taxYear}`).toBe("1500");
      expect(num(mapped.text, F.azAgi) - num(mapped.text, F.deduction) - num(mapped.text, F.charitableAddOn), `${taxYear}`).toBe(
        num(mapped.text, F.taxableIncome),
      );
      expect(
        num(mapped.text, F.beforeExemptions) - num(mapped.text, F.seniorExemption) - num(mapped.text, F.blindExemption),
        `${taxYear}`,
      ).toBe(num(mapped.text, F.azAgi));
      const plainResult = calculateReturn(makeInput("AZ", taxYear, 6_000_000, { primaryAge: 40 }));
      expect(whole(plainResult.state.taxableIncomeCents), `${taxYear}`).toBe(String(Number(whole(blindState.taxableIncomeCents)) + 1500));
    }
  });

  it("maps the charitable standard-deduction add-on (34% in 2025, capped in 2026) on Line 44", () => {
    const cases = [
      { taxYear: 2025 as const, filingStatus: "single" as const, cashCents: 1_000_000, expected: "3400" },
      { taxYear: 2026 as const, filingStatus: "single" as const, cashCents: 500_000, expected: "1000" },
      { taxYear: 2026 as const, filingStatus: "mfj" as const, cashCents: 500_000, expected: "2000" },
    ];
    for (const { taxYear, filingStatus, cashCents, expected } of cases) {
      const input = makeInput("AZ", taxYear, 8_000_000, { filingStatus, scheduleA: scheduleAWithCharitable(cashCents) });
      const result = calculateReturn(input);
      const s = stateOf(result);
      const mapped = mapAz140Fields(input, s, result);
      const F = AZ_140_FIELDS;
      expect(mapped.text[F.charitableAddOn], `${taxYear} ${filingStatus}`).toBe(expected);
      expect(mapped.checkboxes[F.charitableCheckbox], `${taxYear} ${filingStatus}`).toBe(true);
      expect(num(mapped.text, F.azAgi) - num(mapped.text, F.deduction) - num(mapped.text, F.charitableAddOn)).toBe(
        num(mapped.text, F.taxableIncome),
      );
      const plain = calculateReturn(makeInput("AZ", taxYear, 8_000_000, { filingStatus }));
      expect(Number(whole(plain.state.taxableIncomeCents)) - Number(whole(s.taxableIncomeCents))).toBe(Number(expected));
    }
  });

  it("uses Arizona itemized (capped taxes, no medical floor) and the charitable add-on only with the standard deduction for Line 43/44", () => {
    const withTaxes = (stateAndLocalTaxesCents: number) => ({
      ...scheduleAWithCharitable(500_000),
      stateAndLocalTaxesCents,
      medicalExpensesCents: 0,
    });
    const saltHeavy = withTaxes(1_000_000);
    const saltInput = makeInput("AZ", 2025, 8_000_000, { scheduleA: saltHeavy });
    const saltResult = calculateReturn(saltInput);
    const saltMapped = mapAz140Fields(saltInput, stateOf(saltResult), saltResult);
    const F = AZ_140_FIELDS;
    expect(saltMapped.text[F.deduction]).toBe("15750");
    expect(saltMapped.text[F.charitableAddOn]).toBe("1700");
    expect(saltMapped.checkboxes[F.charitableCheckbox]).toBe(true);
    expect(num(saltMapped.text, F.azAgi) - num(saltMapped.text, F.deduction) - num(saltMapped.text, F.charitableAddOn)).toBe(
      num(saltMapped.text, F.taxableIncome),
    );
    expect(saltMapped.warnings.some((warning) => warning.startsWith("AZ_CHARITABLE_ITEMIZED_BUNDLED:"))).toBe(false);

    const taxedInput = makeInput("AZ", 2025, 8_000_000, { scheduleA: withTaxes(3_000_000) });
    const taxedResult = calculateReturn(taxedInput);
    const taxedMapped = mapAz140Fields(taxedInput, stateOf(taxedResult), taxedResult);
    expect(taxedMapped.text[F.deduction]).toBe("35000");
    expect(taxedMapped.text[F.charitableAddOn]).toBe("0");
    expect(num(taxedMapped.text, F.taxableIncome)).toBe(45_000);

    const medicalHeavy = { ...scheduleAWithCharitable(500_000), medicalExpensesCents: 2_000_000 };
    const medInput = makeInput("AZ", 2025, 8_000_000, { scheduleA: medicalHeavy });
    const medResult = calculateReturn(medInput);
    const medMapped = mapAz140Fields(medInput, stateOf(medResult), medResult);
    expect(medMapped.text[F.deduction]).toBe("25000");
    expect(medMapped.text[F.charitableAddOn]).toBe("0");
    expect(medMapped.checkboxes[F.charitableCheckbox]).toBe(false);
    expect(medMapped.warnings.some((warning) => warning.startsWith("AZ_CHARITABLE_ITEMIZED_BUNDLED:"))).toBe(true);
    expect(num(medMapped.text, F.azAgi) - num(medMapped.text, F.deduction) - num(medMapped.text, F.charitableAddOn)).toBe(
      num(medMapped.text, F.taxableIncome),
    );
  });

  it("rounds the 2025 34% charitable add-on once through line math for $101.47", () => {
    const input = makeInput("AZ", 2025, 8_000_000, { scheduleA: scheduleAWithCharitable(10_147) });
    const result = calculateReturn(input);
    const mapped = mapAz140Fields(input, stateOf(result), result);
    expect(mapped.text[AZ_140_FIELDS.charitableAddOn]).toBe("34");
    const plain = calculateReturn(makeInput("AZ", 2025, 8_000_000));
    expect(Number(whole(plain.state.taxableIncomeCents)) - Number(whole(stateOf(result).taxableIncomeCents))).toBe(34);

    const pyInput = makeInput("AZ", 2025, 8_000_000, {
      scheduleA: scheduleAWithCharitable(10_147),
      partYearStates: [{ state: "AZ" as const, residency: "part_year" as const, apportionmentRatio: 0.5, residentDays: 182 }],
    });
    const pyResult = calculateReturn(pyInput);
    const pyMapped = mapAz140PyFields(pyInput, stateOf(pyResult), pyResult, pyInput.partYearStates?.[0]);
    expect(pyMapped.text[AZ_140PY_FIELDS.charitableAddOn54]).toBe("34");
  });

  it("maps blind and charitable amounts on Form 140PY (part-year) and Form 140NR (nonresident)", () => {
    const pyInput = makeInput("AZ", 2025, 8_000_000, {
      primaryBlind: true,
      scheduleA: scheduleAWithCharitable(400_000),
      partYearStates: [{ state: "AZ" as const, residency: "part_year" as const, apportionmentRatio: 0.5, residentDays: 182 }],
    });
    const pyResult = calculateReturn(pyInput);
    const pyState = stateOf(pyResult);
    expect(pyState.formName).toBe("Form 140PY");
    const pyMapped = mapAz140PyFields(pyInput, pyState, pyResult, pyInput.partYearStates?.[0]);
    const PF = AZ_140PY_FIELDS;
    expect(pyMapped.text[PF.blindExemption47]).toBe("1500");
    expect(pyMapped.text["9"]).toBe("1");
    expect(pyMapped.text[PF.charitableAddOn54]).toBe("1360");
    expect(pyMapped.checkboxes[PF.charitableCheckbox54C]).toBe(true);
    expect(pyMapped.text[PF.exemptionsTotal50]).toBe("1500");
    expect(pyMapped.text[PF.exemptionsProrated51]).toBe("750");
    expect(num(pyMapped.text, PF.deduction53) + num(pyMapped.text, PF.charitableAddOn54)).toBe(
      Number(whole(pyState.lines.find((row) => row.line === "34")?.amountCents ?? 0)),
    );
    expect(num(pyMapped.text, PF.azAgi52) - num(pyMapped.text, PF.deduction53) - num(pyMapped.text, PF.charitableAddOn54)).toBe(
      num(pyMapped.text, PF.taxableIncome55),
    );

    const nrInput = makeInput("AZ", 2025, 8_000_000, {
      primaryBlind: true,
      scheduleA: scheduleAWithCharitable(400_000),
      partYearStates: [{ state: "AZ" as const, residency: "nonresident" as const, apportionmentRatio: 0.5 }],
    });
    const nrResult = calculateReturn(nrInput);
    const nrState = stateOf(nrResult);
    expect(nrState.formName).toBe("Form 140NR");
    const nrMapped = mapAz140NrFields(nrInput, nrState, nrResult, nrInput.partYearStates?.[0]);
    const NF = AZ_140NR_FIELDS;
    expect(nrMapped.text[NF.blindExemption48]).toBe("1500");
    expect(nrMapped.text["9"]).toBe("1");
    expect(nrMapped.text[NF.charitableAddOn54]).toBe("680");
    expect(nrMapped.checkboxes[NF.charitableCheckbox54C]).toBe(true);
    expect(nrMapped.text[NF.exemptionsTotal50]).toBe("1500");
    expect(nrMapped.text[NF.exemptionsProrated51]).toBe("750");
    expect(num(nrMapped.text, NF.deduction53) + num(nrMapped.text, NF.charitableAddOn54)).toBe(
      Number(whole(nrState.lines.find((row) => row.line === "34")?.amountCents ?? 0)),
    );
    expect(num(nrMapped.text, NF.azAgi52) - num(nrMapped.text, NF.deduction53) - num(nrMapped.text, NF.charitableAddOn54)).toBe(
      num(nrMapped.text, NF.taxableIncome55),
    );
  });
});

describe("MI MI-1040 year-aware exemption and Line 9b export parity", () => {
  it("uses year-aware personal and blind special exemptions with Line 9b populated for 2022-2026", () => {
    const cases = [
      { taxYear: 2022 as const, personal: "5000", special: "2900", allowance: "7900" },
      { taxYear: 2023 as const, personal: "5400", special: "3100", allowance: "8500" },
      { taxYear: 2024 as const, personal: "5600", special: "3300", allowance: "8900" },
      { taxYear: 2025 as const, personal: "5800", special: "3400", allowance: "9200" },
      { taxYear: 2026 as const, personal: "5900", special: "3500", allowance: "9400" },
    ];
    for (const { taxYear, personal, special, allowance } of cases) {
      const input = makeInput("MI", taxYear, 7_000_000, { primaryBlind: true });
      expect(miExemptionAmounts(input).specialCents, `${taxYear}`).toBe(Number(special) * 100);
      expect(miExemptionAmounts(input).allowanceCents, `${taxYear}`).toBe(Number(allowance) * 100);
      const result = calculateReturn(input);
      const s = stateOf(result);
      const mapped = mapMi1040Fields(input, s, result);
      const F = mi1040FieldsForYear(taxYear);
      if (taxYear === 2026) {
        expect(mapped.text["9b. Number of individuals who qualify for a special exemption multiplied by $3500"]).toBe(special);
        expect(mapped.text["9b. Number of individuals who qualify for a special exemption"]).toBe("1");
        expect(mapped.text["15. Exemptions allowance. Enter amount from line 9f or Schedule NR, line 19"]).toBe(allowance);
      } else {
        expect(mapped.text["Line 9b"], `${taxYear}`).toBe(special);
        expect(mapped.text["Line 9b Numbers"], `${taxYear}`).toBe("1");
        expect(mapped.text["Line 15"], `${taxYear}`).toBe(allowance);
      }
      expect(mapped.text[F.exemptionAmount], `${taxYear}`).toBe(personal);
      expect(mapped.text[F.specialExemption], `${taxYear}`).toBe(special);
      expect(mapped.text[F.specialExemptionCount], `${taxYear}`).toBe("1");
      expect(mapped.text[F.exemptionAllowance], `${taxYear}`).toBe(allowance);
      expect(num(mapped.text, F.totalIncome) - num(mapped.text, F.subtractions), `${taxYear}`).toBe(num(mapped.text, F.incomeSubjectToTax));
      expect(num(mapped.text, F.incomeSubjectToTax) - num(mapped.text, F.exemptionAllowance), `${taxYear}`).toBe(
        num(mapped.text, F.taxableIncome),
      );
      expect(num(mapped.text, F.totalPayments) - num(mapped.text, F.totalTaxLiability), `${taxYear}`).toBe(
        Number(whole(s.refundCents)) - Number(whole(s.amountOwedCents)),
      );
    }
  });
});

describe("LA IT-540 year-aware standard deduction and tax export parity", () => {
  it.each([
    { taxYear: 2022 as const, filingStatus: "single" as const, expected: "4500", expectedTax: "1886" },
    { taxYear: 2022 as const, filingStatus: "mfj" as const, expected: "9000", expectedTax: "1521" },
    { taxYear: 2023 as const, filingStatus: "single" as const, expected: "4500", expectedTax: "1886" },
    { taxYear: 2023 as const, filingStatus: "mfj" as const, expected: "9000", expectedTax: "1521" },
    { taxYear: 2024 as const, filingStatus: "single" as const, expected: "4500", expectedTax: "1886" },
    { taxYear: 2024 as const, filingStatus: "mfj" as const, expected: "9000", expectedTax: "1521" },
    { taxYear: 2025 as const, filingStatus: "single" as const, expected: "12500", expectedTax: "1425" },
    { taxYear: 2025 as const, filingStatus: "mfj" as const, expected: "25000", expectedTax: "1050" },
    { taxYear: 2026 as const, filingStatus: "single" as const, expected: "12838", expectedTax: "1415" },
    { taxYear: 2026 as const, filingStatus: "mfj" as const, expected: "25676", expectedTax: "1030" },
  ])("maps $expected std ded and $expectedTax tax for $taxYear $filingStatus", ({ taxYear, filingStatus, expected, expectedTax }) => {
    const input = makeInput("LA", taxYear, 6_000_000, { filingStatus });
    const result = calculateReturn(input);
    const s = stateOf(result);
    const mapped = mapLaIt540Fields(input, s, result);
    const F = LA_IT540_FIELDS;
    expect(mapped.text[F.standardDeduction]).toBe(expected);
    expect(mapped.text[F.tax]).toBe(expectedTax);
    expect(mapped.text[F.tax]).toBe(whole(s.totalTaxCents));
    expect(num(mapped.text, F.federalAgi) - num(mapped.text, F.standardDeduction)).toBe(num(mapped.text, F.taxableIncome));
  });
});

describe("WI Form 1 2026 bracket export parity", () => {
  it("computes gross tax from the 2026 edges for single, MFJ and MFS", () => {
    const cases = [
      { filingStatus: "single" as const, wagesCents: 40_000_000, edges: [15_110, 51_950, 332_720] },
      { filingStatus: "mfj" as const, wagesCents: 50_000_000, edges: [20_150, 69_260, 443_630] },
      { filingStatus: "mfs" as const, wagesCents: 30_000_000, edges: [10_080, 34_630, 221_820] },
    ];
    for (const { filingStatus, wagesCents, edges } of cases) {
      const input = makeInput("WI", 2026, wagesCents, { filingStatus });
      const result = calculateReturn(input);
      const s = stateOf(result);
      const mapped = mapWiForm1Fields(input, s, result);
      const taxableDollars = Number(whole(s.taxableIncomeCents));
      const wiText = mapped.text as Record<string, string>;
      expect(wiText[WI_FORM1_FIELDS.tax], filingStatus).toBe(String(Math.round(bracketTaxDollars(taxableDollars, edges))));
      expect(wiText[WI_FORM1_FIELDS.taxableIncome], filingStatus).toBe(whole(s.taxableIncomeCents));
      expect(num(mapped.text, WI_FORM1_FIELDS.totalPayments) - num(mapped.text, WI_FORM1_FIELDS.totalTax)).toBe(
        Number(whole(s.refundCents)) - Number(whole(s.amountOwedCents)),
      );
    }
  });
});

describe("WI Form 1 2022-2023 rates and QSS/HoH bracket export parity", () => {
  it("prints the 2022 and 2023 Tax Table amounts for single", () => {
    const cases = [
      { taxYear: 2022 as const, wagesCents: 8_000_000, taxable: "75101", tax: "3675" },
      { taxYear: 2023 as const, wagesCents: 5_000_000, taxable: "40362", tax: "1766" },
    ];
    for (const { taxYear, wagesCents, taxable, tax } of cases) {
      const input = makeInput("WI", taxYear, wagesCents, { filingStatus: "single" });
      const result = calculateReturn(input);
      const wiText = mapWiForm1Fields(input, stateOf(result), result).text as Record<string, string>;
      expect(wiText[WI_FORM1_FIELDS.taxableIncome], `${taxYear}`).toBe(taxable);
      expect(wiText[WI_FORM1_FIELDS.tax], `${taxYear}`).toBe(tax);
    }
  });

  it("uses the 50% pre-2024 child care credit for Wisconsin Form 1", () => {
    for (const taxYear of [2022, 2023] as const) {
      const input = makeInput("WI", taxYear, 12_000_000, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(5)] },
        dependentCareExpensesCents: 1_500_000,
        dependentCareQualifyingPersons: 1,
      });
      const result = calculateReturn(input);
      const s = stateOf(result);
      const mapped = mapWiForm1Fields(input, s, result);
      expect(mapped.text[WI_FORM1_FIELDS.cdccCredit], `${taxYear}`).toBe("300");
    }
  });

  it("maps HoH and QSS through the single edges at HoH amounts", () => {
    const edges = [15_110, 51_950, 332_720];
    const hohInput = makeInput("WI", 2026, 5_000_000, { filingStatus: "hoh" });
    const qssInput = makeInput("WI", 2026, 5_000_000, { filingStatus: "mfj", qualifyingSurvivingSpouse: true });
    const hohResult = calculateReturn(hohInput);
    const qssResult = calculateReturn(qssInput);
    const hohState = stateOf(hohResult);
    const qssState = stateOf(qssResult);
    expect(whole(qssState.taxableIncomeCents)).toBe(whole(hohState.taxableIncomeCents));
    for (const [input, result, s] of [
      [hohInput, hohResult, hohState],
      [qssInput, qssResult, qssState],
    ] as const) {
      const mapped = mapWiForm1Fields(input, s, result);
      const wiText = mapped.text as Record<string, string>;
      expect(wiText[WI_FORM1_FIELDS.tax]).toBe(String(Math.round(bracketTaxDollars(Number(whole(s.taxableIncomeCents)), edges))));
      expect(wiText[WI_FORM1_FIELDS.taxableIncome]).toBe(whole(s.taxableIncomeCents));
    }
  });
});

describe("MN M1 blind add-on and dependent exemption phaseout export parity", () => {
  it("includes the blind add-on in the Line 4 deduction for 2025 and 2026", () => {
    const cases = [
      { taxYear: 2025 as const, expectedDeduction: "16950" },
      { taxYear: 2026 as const, expectedDeduction: "17300" },
    ];
    for (const { taxYear, expectedDeduction } of cases) {
      const input = makeInput("MN", taxYear, 8_000_000, { primaryBlind: true });
      const result = calculateReturn(input);
      const s = stateOf(result);
      const mapped = mapMnM1Fields(input, s, result);
      expect(mapped.text[MN_M1_FIELDS.deduction], `${taxYear}`).toBe(expectedDeduction);
      expect(num(mapped.text, MN_M1_FIELDS.fedAgi) - num(mapped.text, MN_M1_FIELDS.totalSubtractions)).toBe(
        num(mapped.text, MN_M1_FIELDS.taxableIncome),
      );
    }
  });

  it("phases out the dependent exemption from the statutory 2025/2026 starts", () => {
    const cases = [
      { taxYear: 2025 as const, expectedExemption: "4264" },
      { taxYear: 2026 as const, expectedExemption: "4558" },
    ];
    for (const { taxYear, expectedExemption } of cases) {
      const input = makeInput("MN", taxYear, 26_000_000, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10)] },
      });
      const result = calculateReturn(input);
      const s = stateOf(result);
      const mapped = mapMnM1Fields(input, s, result);
      expect(mapped.text[MN_M1_FIELDS.exemptions], `${taxYear}`).toBe(expectedExemption);
      expect(num(mapped.text, MN_M1_FIELDS.fedAgi) - num(mapped.text, MN_M1_FIELDS.totalSubtractions)).toBe(
        num(mapped.text, MN_M1_FIELDS.taxableIncome),
      );
    }
  });

  it("uses the 2022 and 2023 dependent exemption amounts", () => {
    const cases = [
      { taxYear: 2022 as const, expectedExemption: "4450" },
      { taxYear: 2023 as const, expectedExemption: "4800" },
    ];
    for (const { taxYear, expectedExemption } of cases) {
      const input = makeInput("MN", taxYear, 8_000_000, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10)] },
      });
      const result = calculateReturn(input);
      const mapped = mapMnM1Fields(input, stateOf(result), result);
      expect(mapped.text[MN_M1_FIELDS.exemptions], `${taxYear}`).toBe(expectedExemption);
    }
  });

  it("flows the blind-inclusive apportioned tax through Schedule M1NR", () => {
    const input = makeInput("MN", 2025, 12_000_000, {
      primaryBlind: true,
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10)] },
      partYearStates: [{ state: "MN", residency: "nonresident", apportionmentRatio: 0.5 }],
    });
    const result = calculateReturn(input);
    const s = stateOf(result);
    const plan = planStatePdfExports(input, result).find((entry) => entry.code === "MN");
    const mapped = mapMnM1NrFields(input, s, result, plan?.residency);
    const apportionedLine = s.lines.find((row) => row.line === "M1NR 32")?.amountCents ?? 0;
    expect(apportionedLine).toBeGreaterThan(0);
    expect(mapped.text[MN_M1NR_FIELDS.apportionedTax]).toBe(whole(apportionedLine));
    expect(Number(mapped.text[MN_M1NR_FIELDS.ratio])).toBeGreaterThan(0.49);
    expect(Number(mapped.text[MN_M1NR_FIELDS.ratio])).toBeLessThanOrEqual(0.5);
  });

  it("phases out 2022-2024 dependent exemptions from statutory filing-status starts on Form M1 and Schedule M1NR", () => {
    const mfj2024 = makeInput("MN", 2024, 34_000_000, {
      filingStatus: "mfj",
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10), childDep(8)] },
    });
    const mfj2024Res = calculateReturn(mfj2024);
    const mfj2024Mapped = mapMnM1Fields(mfj2024, stateOf(mfj2024Res), mfj2024Res);
    expect(mfj2024Mapped.text[MN_M1_FIELDS.exemptions]).toBe("10100");
    expect(num(mfj2024Mapped.text, MN_M1_FIELDS.fedAgi) - num(mfj2024Mapped.text, MN_M1_FIELDS.totalSubtractions)).toBe(
      num(mfj2024Mapped.text, MN_M1_FIELDS.taxableIncome),
    );
    const cases = [
      { taxYear: 2022 as const, filingStatus: "single" as const, wages: 21_105_000, expected: "4272" },
      { taxYear: 2022 as const, filingStatus: "mfj" as const, wages: 30_905_000, expected: "4450" },
      { taxYear: 2022 as const, filingStatus: "hoh" as const, wages: 26_005_000, expected: "4361" },
      { taxYear: 2022 as const, filingStatus: "mfs" as const, wages: 15_577_500, expected: "4361" },
      { taxYear: 2023 as const, filingStatus: "single" as const, wages: 22_315_000, expected: "4704" },
      { taxYear: 2023 as const, filingStatus: "mfj" as const, wages: 33_095_000, expected: "4800" },
      { taxYear: 2023 as const, filingStatus: "hoh" as const, wages: 27_830_000, expected: "4704" },
      { taxYear: 2023 as const, filingStatus: "mfs" as const, wages: 16_672_500, expected: "4704" },
      { taxYear: 2024 as const, filingStatus: "single" as const, wages: 23_505_000, expected: "4949" },
      { taxYear: 2024 as const, filingStatus: "mfj" as const, wages: 35_135_000, expected: "4949" },
      { taxYear: 2024 as const, filingStatus: "hoh" as const, wages: 29_320_000, expected: "4949" },
      { taxYear: 2024 as const, filingStatus: "mfs" as const, wages: 17_567_500, expected: "4949" },
    ];
    for (const c of cases) {
      const input = makeInput("MN", c.taxYear, c.wages, {
        filingStatus: c.filingStatus,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10)] },
      });
      const result = calculateReturn(input);
      const mapped = mapMnM1Fields(input, stateOf(result), result);
      expect(mapped.text[MN_M1_FIELDS.exemptions], `${c.taxYear} ${c.filingStatus}`).toBe(c.expected);
      expect(num(mapped.text, MN_M1_FIELDS.fedAgi) - num(mapped.text, MN_M1_FIELDS.totalSubtractions)).toBe(
        num(mapped.text, MN_M1_FIELDS.taxableIncome),
      );
    }
    const pyNrInput = makeInput("MN", 2024, 34_000_000, {
      filingStatus: "mfj",
      federalDependentCredits: { primaryTin: "work_ssn", dependents: [childDep(10), childDep(8)] },
      partYearStates: [{ state: "MN", residency: "part_year", apportionmentRatio: 0.5 }],
    });
    const pyNrResult = calculateReturn(pyNrInput);
    const pyNrState = stateOf(pyNrResult);
    const pyNrPlan = planStatePdfExports(pyNrInput, pyNrResult).find((entry) => entry.code === "MN");
    const pyNrMapped = mapMnM1FieldsPyNr(pyNrInput, pyNrState, pyNrResult, pyNrPlan?.residency);
    expect(pyNrMapped.text[MN_M1_FIELDS.exemptions]).toBe("10100");
    expect(
      num(pyNrMapped.text, MN_M1_FIELDS.apportionedWorldwide) -
        num(pyNrMapped.text, MN_M1_FIELDS.deduction) -
        num(pyNrMapped.text, MN_M1_FIELDS.exemptions),
    ).toBe(num(pyNrMapped.text, MN_M1_FIELDS.taxableIncome));
  });
});

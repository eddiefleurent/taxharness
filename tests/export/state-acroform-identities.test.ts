import { PDFDocument, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { FORM_1040_FIELDS, FORM_8949_TOTAL_FIELDS, SCHEDULE_B_FIELDS, SCHEDULE_D_FIELDS } from "../../src/export/federal/irs-field-maps.js";
import { generateValidatedFilingPacket } from "../../src/export/filing-pack.js";
import { nj1040AcroformUnsafe, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import {
  CA_540_FIELDS,
  CA_540NR_FIELDS,
  MA_FORM1_FIELDS,
  mapCa540Fields,
  mapCa540NrFields,
  mapMaForm1Fields,
  mapNcD400Fields,
  mapNj1040Fields,
  mapNyIt201Fields,
  mapNyIt203Fields,
  mapVa760Fields,
  NC_D400_FIELDS,
  NJ_1040_DIGIT_BOXES,
  NY_IT201_FIELDS,
  NY_IT203_FIELDS,
  VA_760_FIELDS,
} from "../../src/export/states/state-field-maps.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn, type TaxCalculationResult } from "../../src/tax/engine.js";
import type { StateReturnResult } from "../../src/tax/states/types.js";

async function makeSyntheticTemplate(label: string, fields: string[] = []): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([612, 792]);
  page.drawText(label, { x: 40, y: 740, size: 12, font });
  const form = doc.getForm();
  fields.forEach((name, idx) => {
    form.createTextField(name).addToPage(page, { x: 40, y: 690 - idx * 24, width: 180, height: 18 });
  });
  return doc.save();
}

async function makeFederalSyntheticTemplates(): Promise<OfficialIrsTemplates> {
  return {
    f1040: await makeSyntheticTemplate("F1040", Object.values(FORM_1040_FIELDS)),
    f1040sb: await makeSyntheticTemplate("SCHB", [SCHEDULE_B_FIELDS.part1Line4TaxableInterest]),
    f1040sd: await makeSyntheticTemplate("SCHD", Object.values(SCHEDULE_D_FIELDS)),
    f8949: await makeSyntheticTemplate("F8949", [FORM_8949_TOTAL_FIELDS.part1Proceeds, FORM_8949_TOTAL_FIELDS.part2Proceeds]),
  };
}

function makeStateInput(
  state: NonNullable<TaxReturnInputDraft["state"]>,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state: state === "none" ? undefined : state,
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: 450_000,
      },
    ],
    stateEstimatedPaymentsCents: state === "none" ? {} : { [state]: 50_000 },
    ...overrides,
  };
}

function wholeDollars(cents: number): string {
  return String(Math.round(cents / 100));
}

function engineLineCents(s: StateReturnResult, line: string): number {
  const row = s.lines.find((item) => item.line === line);
  if (!row) throw new Error(`Missing engine line ${line}`);
  return row.amountCents;
}

function onlyState(result: TaxCalculationResult): StateReturnResult {
  return result.stateReturns?.[0] ?? result.state;
}

function syntheticState(overrides: Partial<StateReturnResult> = {}): StateReturnResult {
  return {
    code: "CA",
    name: "California",
    status: "calculated",
    formName: "Form 540",
    taxableIncomeCents: 8_000_000,
    totalTaxCents: 80_000,
    withholdingCents: 100_000,
    estimatedPaymentsCents: 50_000,
    refundableCreditsCents: 12_300,
    refundCents: 82_300,
    amountOwedCents: 0,
    lines: [],
    warnings: [],
    ...overrides,
  };
}

function njBoxesCents(text: Record<string, string>, boxes: readonly string[]): bigint {
  const digits = boxes.map((box) => text[box] ?? "").join("");
  return BigInt(digits === "" ? "0" : digits);
}

describe("state AcroForm mapper tax identities", () => {
  it("CA 540NR maps Line 19 worldwide taxable income separately from Line 35 CA taxable income", () => {
    const input = TaxReturnInputSchema.parse(
      makeStateInput("CA", {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 12_500_000,
            box2FedWithheldCents: 1_800_000,
            state: "CA",
            box16StateWagesCents: 6_300_000,
            box17StateWithheldCents: 320_000,
          },
        ],
        stateEstimatedPaymentsCents: { CA: 50_000 },
        partYearStates: [
          {
            state: "CA",
            residency: "part_year",
            startDate: "2025-07-01",
            endDate: "2025-12-31",
            residentDays: 184,
            apportionmentRatio: 0.50411,
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const s = onlyState(result);
    const worldwideCents = engineLineCents(s, "19");
    const caCents = engineLineCents(s, "35");
    expect(caCents).toBe(s.taxableIncomeCents);
    expect(worldwideCents).toBeGreaterThan(caCents);

    const mapped = mapCa540NrFields(input, s, result, input.partYearStates?.[0]);
    expect(mapped.text[CA_540NR_FIELDS.totalTaxableIncome]).toBe(wholeDollars(worldwideCents));
    expect(mapped.text[CA_540NR_FIELDS.caTaxableIncome]).toBe(wholeDollars(caCents));
    expect(mapped.text[CA_540NR_FIELDS.ratioWhole]).toBe("0");
    expect(mapped.text[CA_540NR_FIELDS.ratioFrac]).toBe("5041");
  });

  it("CA 540NR falls back to CA taxable income for Line 19 when the engine Line 19 is absent", () => {
    const result = calculateReturn(TaxReturnInputSchema.parse(makeStateInput("CA")));
    const s = syntheticState();
    const mapped = mapCa540NrFields(makeStateInput("CA"), s, result);
    expect(mapped.text[CA_540NR_FIELDS.totalTaxableIncome]).toBe(wholeDollars(s.taxableIncomeCents));
    expect(mapped.text[CA_540NR_FIELDS.caTaxableIncome]).toBe(wholeDollars(s.taxableIncomeCents));
  });

  it("CA 540NR maps Line 50 CDCC and Line 62/63 totals for CDCC-only, OSTC-only, and combined credits", () => {
    const input = makeStateInput("CA");
    const result = calculateReturn(TaxReturnInputSchema.parse(input));
    const cdccLine = { line: "41", label: "CA CDCC", amountCents: 12_900 };
    const ostcLine = { line: "Credit", label: "OSTC", amountCents: 50_000 };
    const F = CA_540NR_FIELDS;
    const pick = (s: StateReturnResult) => {
      const t = mapCa540NrFields(input, s, result).text;
      return [t[F.cdccCredit], t[F.line58CreditAmount], t[F.totalCredits], t[F.taxAfterCredits]];
    };
    expect(pick(syntheticState({ lines: [cdccLine] }))).toEqual(["129", undefined, "129", "800"]);
    expect(pick(syntheticState({ lines: [ostcLine] }))).toEqual([undefined, "500", "500", "800"]);
    expect(pick(syntheticState({ lines: [cdccLine, ostcLine] }))).toEqual(["129", "500", "629", "800"]);
  });

  it("includes refundable credits in total payments on every state form so payments minus tax equals refund minus owed", () => {
    const result = calculateReturn(TaxReturnInputSchema.parse(makeStateInput("CA")));
    const input = makeStateInput("CA");
    const s = syntheticState();
    const expectIdentity = (text: Record<string, string>, fields: { payments: string; tax: string; refund: string; owed: string }) => {
      expect(text[fields.payments]).toBe("1623");
      const balance = Number(text[fields.payments]) - Number(text[fields.tax]);
      expect(balance).toBe(Number(text[fields.refund]) - Number(text[fields.owed]));
    };

    expectIdentity(mapCa540Fields(input, s, result).text, {
      payments: CA_540_FIELDS.totalPayments,
      tax: CA_540_FIELDS.totalTax,
      refund: CA_540_FIELDS.refund,
      owed: CA_540_FIELDS.amountOwed,
    });
    expectIdentity(mapCa540NrFields(input, s, result).text, {
      payments: CA_540NR_FIELDS.totalPayments,
      tax: CA_540NR_FIELDS.totalTax,
      refund: CA_540NR_FIELDS.refund,
      owed: CA_540NR_FIELDS.amountOwed,
    });
    expectIdentity(mapNcD400Fields(input, s, result).text, {
      payments: NC_D400_FIELDS.totalPayments,
      tax: NC_D400_FIELDS.totalTax,
      refund: NC_D400_FIELDS.refund,
      owed: NC_D400_FIELDS.amountDue,
    });
    expectIdentity(mapNyIt201Fields(input, s, result).text, {
      payments: NY_IT201_FIELDS.totalPayments,
      tax: NY_IT201_FIELDS.totalTax,
      refund: NY_IT201_FIELDS.refund,
      owed: NY_IT201_FIELDS.amountOwed,
    });
    expectIdentity(mapNyIt203Fields(input, s, result).text, {
      payments: NY_IT203_FIELDS.totalPayments,
      tax: NY_IT203_FIELDS.totalTax,
      refund: NY_IT203_FIELDS.refund,
      owed: NY_IT203_FIELDS.amountOwed,
    });
    expectIdentity(mapVa760Fields(input, s, result).text, {
      payments: VA_760_FIELDS.totalPayments,
      tax: VA_760_FIELDS.netTax,
      refund: VA_760_FIELDS.refund,
      owed: VA_760_FIELDS.amountOwed,
    });
    expectIdentity(mapMaForm1Fields(input, s, result).text, {
      payments: MA_FORM1_FIELDS.totalPayments,
      tax: MA_FORM1_FIELDS.totalTaxLine37,
      refund: MA_FORM1_FIELDS.refund,
      owed: MA_FORM1_FIELDS.taxDue,
    });

    const njText = mapNj1040Fields(input, s, result).text;
    const njPayments = njBoxesCents(njText, NJ_1040_DIGIT_BOXES.totalPayments);
    expect(njPayments).toBe(162_300n);
    expect(njPayments - njBoxesCents(njText, NJ_1040_DIGIT_BOXES.tax)).toBe(
      njBoxesCents(njText, NJ_1040_DIGIT_BOXES.refund) - njBoxesCents(njText, NJ_1040_DIGIT_BOXES.balanceDue),
    );
  });

  it("CA low-income refundable CalEITC/YCTC flows into Form 540 total payments from the real engine", () => {
    const input = TaxReturnInputSchema.parse(
      makeStateInput("CA", {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 2_000_000,
            box2FedWithheldCents: 100_000,
            state: "CA",
            box16StateWagesCents: 2_000_000,
            box17StateWithheldCents: 50_000,
          },
        ],
        stateEstimatedPaymentsCents: { CA: 0 },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [{ qualifyingChildUnder17: true, age: 4 }],
        },
      }),
    );
    const result = calculateReturn(input);
    const s = onlyState(result);
    expect(s.refundableCreditsCents ?? 0).toBeGreaterThan(0);

    const mapped = mapCa540Fields(input, s, result);
    const expectedPayments = s.withholdingCents + s.estimatedPaymentsCents + (s.refundableCreditsCents ?? 0);
    expect(mapped.text[CA_540_FIELDS.totalPayments]).toBe(wholeDollars(expectedPayments));
    expect(Number(mapped.text[CA_540_FIELDS.totalPayments]) - Number(mapped.text[CA_540_FIELDS.totalTax])).toBe(
      Number(mapped.text[CA_540_FIELDS.refund]) - Number(mapped.text[CA_540_FIELDS.amountOwed]),
    );
  });

  it("NY low-income refundable EITC flows into IT-201 total payments from the real engine", () => {
    const input = TaxReturnInputSchema.parse(
      makeStateInput("NY", {
        filingStatus: "hoh",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 1_800_000,
            box2FedWithheldCents: 100_000,
            state: "NY",
            box16StateWagesCents: 1_800_000,
            box17StateWithheldCents: 20_000,
          },
        ],
        stateEstimatedPaymentsCents: { NY: 0 },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [{ qualifyingChildUnder17: true, age: 8 }],
        },
      }),
    );
    const result = calculateReturn(input);
    const s = onlyState(result);
    expect(s.refundableCreditsCents ?? 0).toBeGreaterThan(0);

    const mapped = mapNyIt201Fields(input, s, result);
    const expectedPayments = s.withholdingCents + s.estimatedPaymentsCents + (s.refundableCreditsCents ?? 0);
    expect(mapped.text[NY_IT201_FIELDS.totalPayments]).toBe(wholeDollars(expectedPayments));
    expect(mapped.text[NY_IT201_FIELDS.nyAgi]).toBe(wholeDollars(engineLineCents(s, "33")));
  });

  it("NJ negative federal AGI clamps gross income digit boxes to zero instead of flipping the sign", () => {
    for (const roundingMode of ["wholeDollar", "cents"] as const) {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "NJ",
        roundingMode,
        scheduleCNetProfitCents: -5_000_000,
      });
      const result = calculateReturn(input);
      expect(result.federal.agiCents).toBe(-5_000_000);

      const mapped = mapNj1040Fields(input, onlyState(result), result);
      expect(njBoxesCents(mapped.text, NJ_1040_DIGIT_BOXES.grossIncome)).toBe(0n);
      for (const box of NJ_1040_DIGIT_BOXES.grossIncome) {
        expect(mapped.text[box] ?? "0").toBe("0");
      }
    }
  });

  it("NJ-1040 Line 29 maps engine gross income including the Treasury-dividend subtraction, not federal AGI", () => {
    const input = TaxReturnInputSchema.parse(
      makeStateInput("NJ", {
        form1099Divs: [
          {
            id: "div-nj",
            payer: "Synthetic Brokerage",
            box1aOrdinaryDividendsCents: 2_000_000,
            box1bQualifiedDividendsCents: 0,
            usTreasuryDividendCents: 500_000,
          },
        ],
      }),
    );
    const result = calculateReturn(input);
    const s = onlyState(result);
    const grossCents = engineLineCents(s, "29");
    expect(grossCents).toBeLessThan(result.federal.agiCents);

    const mapped = mapNj1040Fields(input, s, result);
    expect(njBoxesCents(mapped.text, NJ_1040_DIGIT_BOXES.grossIncome)).toBe(BigInt(wholeDollars(grossCents)) * 100n);
  });

  it("NY IT-201 and VA 760 state AGI lines subtract U.S. Treasury interest like the engine", () => {
    const treasuryInt = [
      { id: "i1", payer: "Bank", box1InterestCents: 800_000, box3UsTreasuryInterestCents: 500_000, box4FedWithheldCents: 0 },
    ];

    const nyInput = TaxReturnInputSchema.parse(makeStateInput("NY", { form1099Ints: treasuryInt }));
    const nyResult = calculateReturn(nyInput);
    const nyState = onlyState(nyResult);
    expect(engineLineCents(nyState, "33")).toBeLessThan(nyResult.federal.agiCents);
    const nyMapped = mapNyIt201Fields(nyInput, nyState, nyResult);
    expect(nyMapped.text[NY_IT201_FIELDS.federalAgi]).toBe(wholeDollars(nyResult.federal.agiCents));
    expect(nyMapped.text[NY_IT201_FIELDS.nyAgi]).toBe(wholeDollars(engineLineCents(nyState, "33")));

    const vaInput = TaxReturnInputSchema.parse(makeStateInput("VA", { form1099Ints: treasuryInt }));
    const vaResult = calculateReturn(vaInput);
    const vaState = onlyState(vaResult);
    expect(engineLineCents(vaState, "9")).toBeLessThan(vaResult.federal.agiCents);
    const vaMapped = mapVa760Fields(vaInput, vaState, vaResult);
    expect(vaMapped.text[VA_760_FIELDS.federalAgi]).toBe(wholeDollars(vaResult.federal.agiCents));
    expect(vaMapped.text[VA_760_FIELDS.vaAgi]).toBe(wholeDollars(engineLineCents(vaState, "9")));
  });

  it("VA 760 PDF lines 26-28 and 33-36 satisfy pre-use-tax and post-use-tax identities", () => {
    const scenario = (withheld: number, estimated: number, prior: number, extension: number, useTax: number) => {
      const input = TaxReturnInputSchema.parse(
        makeStateInput("VA", {
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic Employer",
              box1WagesCents: 2_868_000,
              box2FedWithheldCents: 0,
              state: "VA",
              box16StateWagesCents: 2_868_000,
              box17StateWithheldCents: withheld,
            },
          ],
          stateEstimatedPaymentsCents: { VA: estimated },
          statePriorYearAppliedCents: { VA: prior },
          stateExtensionPaymentsCents: { VA: extension },
          stateUseTaxCents: { VA: useTax },
        }),
      );
      const result = calculateReturn(input);
      const s = onlyState(result);
      const text = mapVa760Fields(input, s, result).text;
      const pdf = (field: string) => Number(text[field]);
      const cents = (field: string, lineNum: string) => {
        expect(text[field]).toBe(wholeDollars(engineLineCents(s, lineNum)));
        return pdf(field);
      };
      const line26 = cents(VA_760_FIELDS.totalPayments, "26");
      const line18 = cents(VA_760_FIELDS.netTax, "18");
      const line27 = cents(VA_760_FIELDS.taxOwed, "27");
      const line28 = cents(VA_760_FIELDS.overpayment, "28");
      const line33 = cents(VA_760_FIELDS.useTax, "33");
      const line35 = pdf(VA_760_FIELDS.amountOwed);
      const line36 = pdf(VA_760_FIELDS.refund);
      expect(sumSafeCents([line26 * 100, -line18 * 100])).toBe(sumSafeCents([line28 * 100, -line27 * 100]));
      expect(sumSafeCents([line28 * 100, -line27 * 100, -line33 * 100])).toBe(sumSafeCents([line36 * 100, -line35 * 100]));
      if (line27 === 0) expect(line28 - line33).toBe(line36 - line35);
      expect(text[VA_760_FIELDS.priorYearApplied]).toBe(wholeDollars(prior));
      expect(text[VA_760_FIELDS.extensionPayments]).toBe(wholeDollars(extension));
      expect(line33).toBe(Math.round(useTax / 100));
    };
    scenario(120_000, 40_000, 30_000, 20_000, 10_000);
    scenario(10_000, 0, 5_000, 0, 20_000);
  });

  it("NY IT-203 uses engine Lines 31 and 31 NY and allows an income percentage above 1", () => {
    const wages = [
      {
        id: "w1",
        owner: "primary" as const,
        employer: "Synthetic Employer",
        box1WagesCents: 10_000_000,
        box2FedWithheldCents: 1_000_000,
        state: "NY" as const,
        box16StateWagesCents: 10_000_000,
        box17StateWithheldCents: 300_000,
      },
    ];

    const sourceInput = TaxReturnInputSchema.parse(
      makeStateInput("NY", {
        w2s: wages,
        stateEstimatedPaymentsCents: { NY: 40_000 },
        partYearStates: [
          {
            state: "NY",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            stateSourceIncomeCents: 12_500_000,
          },
        ],
      }),
    );
    const sourceResult = calculateReturn(sourceInput);
    const sourceState = onlyState(sourceResult);
    expect(engineLineCents(sourceState, "31")).toBe(sourceResult.federal.agiCents);
    expect(engineLineCents(sourceState, "31 NY")).toBe(12_500_000);
    const sourceMapped = mapNyIt203Fields(sourceInput, sourceState, sourceResult, sourceInput.partYearStates?.[0]);
    expect(sourceMapped.text[NY_IT203_FIELDS.incomePercentage]).toBe("1.2500");
    expect(sourceMapped.text[NY_IT203_FIELDS.federalNyAgi]).toBe(wholeDollars(engineLineCents(sourceState, "31")));
    expect(sourceMapped.text[NY_IT203_FIELDS.nysNyAgi]).toBe("125000");

    const ratioInput = TaxReturnInputSchema.parse(
      makeStateInput("NY", {
        w2s: wages,
        stateEstimatedPaymentsCents: { NY: 40_000 },
        partYearStates: [
          {
            state: "NY",
            residency: "part_year",
            startDate: "2025-01-01",
            endDate: "2025-06-30",
            residentDays: 181,
            apportionmentRatio: 1.25,
          },
        ],
      }),
    );
    const ratioResult = calculateReturn(ratioInput);
    const ratioMapped = mapNyIt203Fields(ratioInput, onlyState(ratioResult), ratioResult, ratioInput.partYearStates?.[0]);
    expect(ratioMapped.text[NY_IT203_FIELDS.incomePercentage]).toBe("1.2500");
    expect(ratioMapped.text[NY_IT203_FIELDS.nysNyAgi]).toBe("125000");
  });

  it("routes NJ nonresident, VA part-year/nonresident, and MA part-year/nonresident to official PY/NR templates while NJ part-year stays official", () => {
    const cases: ReadonlyArray<{
      state: "NJ" | "VA" | "MA";
      key: string;
      entry: NonNullable<TaxReturnInputDraft["partYearStates"]>[number];
    }> = [
      { state: "NJ", key: "nj_1040nr", entry: { state: "NJ", residency: "nonresident", apportionmentRatio: 0.5 } },
      { state: "VA", key: "va_760py", entry: { state: "VA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 } },
      { state: "VA", key: "va_763", entry: { state: "VA", residency: "nonresident", apportionmentRatio: 0.5 } },
      { state: "MA", key: "ma_form1_nrpy", entry: { state: "MA", residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 } },
      { state: "MA", key: "ma_form1_nrpy", entry: { state: "MA", residency: "nonresident", apportionmentRatio: 0.5 } },
    ];
    for (const { state, key, entry } of cases) {
      const input = TaxReturnInputSchema.parse(makeStateInput(state, { partYearStates: [entry] }));
      const result = calculateReturn(input);
      const plan = planStatePdfExports(input, result).find((item) => item.code === state);
      expect(plan?.tier, `${state} ${entry.residency}`).toBe("official");
      expect(plan?.specs.map((spec) => spec.key)).toEqual([key]);
      expect(plan?.acroformUnavailableReason).toBeUndefined();
      expect(plan?.acroformUnavailableCode).toBeUndefined();
    }

    const njPartYearInput = TaxReturnInputSchema.parse(
      makeStateInput("NJ", { partYearStates: [{ state: "NJ", residency: "part_year", apportionmentRatio: 0.5, residentMonths: 6 }] }),
    );
    const njPartYearPlan = planStatePdfExports(njPartYearInput, calculateReturn(njPartYearInput)).find((plan) => plan.code === "NJ");
    expect(njPartYearPlan?.tier).toBe("official");
    expect(njPartYearPlan?.specs.map((spec) => spec.key)).toEqual(["nj_1040"]);
    expect(njPartYearPlan?.acroformUnavailableReason).toBeUndefined();
  });

  it("NJ $1M+ amounts export official NJ-1040 via widget split and fail closed when undefined_114 geometry breaks", async () => {
    expect(nj1040AcroformUnsafe(syntheticState({ taxableIncomeCents: 100_000_000, withholdingCents: 0 }), "cents")).toBe(true);
    expect(nj1040AcroformUnsafe(syntheticState({ taxableIncomeCents: 99_999_999, withholdingCents: 100_000_000 }), "cents")).toBe(true);
    expect(nj1040AcroformUnsafe(syntheticState({ taxableIncomeCents: 99_999_999, withholdingCents: 99_999_999 }), "cents")).toBe(false);
    expect(nj1040AcroformUnsafe(syntheticState({ taxableIncomeCents: 99_999_950, withholdingCents: 0 }), "wholeDollar")).toBe(true);
    expect(nj1040AcroformUnsafe(syntheticState({ taxableIncomeCents: 99_999_950, withholdingCents: 0 }), "cents")).toBe(false);
    expect(nj1040AcroformUnsafe(syntheticState({ taxableIncomeCents: 0, withholdingCents: 99_999_950 }), "wholeDollar")).toBe(true);
    expect(nj1040AcroformUnsafe(syntheticState({ taxableIncomeCents: 99_999_949, withholdingCents: 99_999_949 }), "wholeDollar")).toBe(
      false,
    );

    const highInput = TaxReturnInputSchema.parse(
      makeStateInput("NJ", {
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Synthetic Employer",
            box1WagesCents: 120_100_000,
            box2FedWithheldCents: 20_000_000,
            state: "NJ",
            box16StateWagesCents: 120_100_000,
            box17StateWithheldCents: 205_000_000,
          },
        ],
        stateEstimatedPaymentsCents: { NJ: 500_000 },
      }),
    );
    const highResult = calculateReturn(highInput);
    expect(onlyState(highResult).taxableIncomeCents).toBeGreaterThanOrEqual(100_000_000);
    expect(onlyState(highResult).withholdingCents).toBeGreaterThanOrEqual(200_000_000);

    const highPlan = planStatePdfExports(highInput, highResult).find((plan) => plan.code === "NJ");
    expect(highPlan?.tier).toBe("official");
    expect(highPlan?.specs.map((spec) => spec.key)).toEqual(["nj_1040"]);
    expect(highPlan?.acroformUnavailableReason).toBeUndefined();

    const federalTemplates = await makeFederalSyntheticTemplates();
    const njFields = [...new Set(Object.values(NJ_1040_DIGIT_BOXES).flat())];
    const splitDoc = await PDFDocument.load(await makeSyntheticTemplate("NJ-1040", njFields));
    const rg = splitDoc.getForm().createRadioGroup("Group1");
    const firstPage = splitDoc.getPages()[0];
    if (firstPage) rg.addOptionToPage("Choice1", firstPage, { x: 20, y: 20, width: 12, height: 12 });
    const splitTemplate = await splitDoc.save();
    const filled = await fillOfficialIrsForms(highInput, highResult, { ...federalTemplates, stateTemplates: { nj_1040: splitTemplate } });
    expect(filled.stateForms?.nj_1040?.byteLength).toBeGreaterThan(0);
    expect(filled.stateExports).toEqual([expect.objectContaining({ code: "NJ", tier: "official", templateKeys: ["nj_1040"] })]);
    const njDoc = await PDFDocument.load(filled.stateForms?.nj_1040 ?? new Uint8Array());
    expect(njDoc.getForm().getTextField("undefined_114_line40").getText()).toBe("1");
    expect(njDoc.getForm().getTextField("undefined_114_line55").getText()).toBe("2");

    const brokenFields = njFields.filter((f) => f !== "undefined_114_line40" && f !== "undefined_114_line55").concat("undefined_114");
    const brokenTemplate = await makeSyntheticTemplate("NJ-1040", brokenFields);
    const brokenTemplates = { ...federalTemplates, stateTemplates: { nj_1040: brokenTemplate } };
    const brokenFilled = await fillOfficialIrsForms(highInput, highResult, brokenTemplates);
    expect(brokenFilled.stateForms?.nj_1040).toBeUndefined();
    expect(brokenFilled.stateExports).toEqual([
      expect.objectContaining({ code: "NJ", tier: "worksheet", fallback: true, fallbackCode: "STATE_ACROFORM_SHARED_FIELD_UNSAFE" }),
    ]);
    expect(brokenFilled.warnings.some((warning) => warning.includes("undefined_114"))).toBe(true);

    const packet = await generateValidatedFilingPacket(highResult, { input: highInput, officialTemplates: brokenTemplates });
    expect(packet.stateExports).toEqual([
      expect.objectContaining({
        code: "NJ",
        tier: "worksheet",
        templateKeys: [],
        fallback: true,
        fallbackCode: "STATE_ACROFORM_SHARED_FIELD_UNSAFE",
      }),
    ]);
    expect(packet.readiness.manualSteps.some((step) => step.code === "STATE_ACROFORM_SHARED_FIELD_UNSAFE")).toBe(true);
    expect(packet.readiness.reasons.some((reason) => reason.code === "STATE_ACROFORM_SHARED_FIELD_UNSAFE")).toBe(false);
    expect(packet.readiness.reasons.some((reason) => reason.code === "STATE_ACROFORM_RESIDENCY_UNSUPPORTED")).toBe(false);
  });
});

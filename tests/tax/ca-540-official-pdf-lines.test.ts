import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { mapCa540Fields } from "../../src/export/states/state-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const TEMPLATE = resolve(process.cwd(), "assets/forms/2025/states/ca_540.pdf");

const LINE_FIELDS: Record<string, string> = {
  "7": "540_form_1042",
  "11": "540_form_2017",
  "12": "540_form_2018",
  "13": "540_form_2019",
  "15": "540_form_2021",
  "17": "540_form_2023",
  "18": "540_form_2024",
  "19": "540_form_2025",
  "31": "540_form_2030",
  "32": "540_form_2031",
  "33": "540_form_2032",
  "48": "540_form_3006",
  "64": "540_form_3010",
  "71": "540_form_3011",
  "100": "540_form_4005",
  "111": "540_form_5002",
  "114": "540_form_5006",
};

function input(overrides: Partial<TaxReturnInputDraft> = {}): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme",
        box1WagesCents: 8_500_000,
        box2FedWithheldCents: 900_000,
        state: "CA",
        box16StateWagesCents: 8_500_000,
        box17StateWithheldCents: 400_000,
      },
    ],
    ...overrides,
  };
}

async function fillReal(values: Record<string, string>): Promise<PDFDocument> {
  const doc = await PDFDocument.load(readFileSync(TEMPLATE));
  const form = doc.getForm();
  for (const [name, value] of Object.entries(values)) form.getTextField(name).setText(value);
  return doc;
}

const dollars = (cents: number): string => String(Math.round(cents / 100));

describe("CA Form 540 official PDF line coverage", () => {
  test("populates every key line on the real 2025 template and matches the state result", async () => {
    const parsed = TaxReturnInputSchema.parse(input());
    const result = calculateReturn(parsed);
    const ca = result.state!;
    const mapped = mapCa540Fields(parsed, ca, result).text;
    const doc = await fillReal(mapped);
    const read = (line: string): string => doc.getForm().getTextField(LINE_FIELDS[line]!).getText() ?? "";
    const stateLine = (n: string): number => ca.lines.find((l) => l.line === n)?.amountCents ?? 0;

    for (const line of Object.keys(LINE_FIELDS)) expect(read(line), `line ${line}`).not.toBe("");
    expect(doc.getForm().getTextField("540_form_1041").getText()).toBe("1");
    expect(read("7")).toBe("153");
    expect(read("11")).toBe("153");
    expect(read("12")).toBe("85000");
    expect(read("13")).toBe(dollars(result.federal.agiCents));
    expect(read("15")).toBe(dollars(stateLine("13") - stateLine("14")));
    expect(read("17")).toBe(dollars(stateLine("17")));
    expect(read("18")).toBe("5706");
    expect(read("19")).toBe(dollars(ca.taxableIncomeCents));
    expect(read("31")).toBe(dollars(stateLine("31")));
    expect(read("32")).toBe("153");
    expect(read("33")).toBe(dollars(stateLine("31") - 15_300));
    expect(read("48")).toBe(read("33"));
    expect(read("64")).toBe(dollars(ca.totalTaxCents));
    expect(read("71")).toBe("4000");
  });

  test("reports total amount due on line 114 equal to amount you owe on line 111", async () => {
    const parsed = TaxReturnInputSchema.parse(
      input({
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "Acme",
            box1WagesCents: 9_000_000,
            box2FedWithheldCents: 0,
            state: "CA",
            box16StateWagesCents: 9_000_000,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const result = calculateReturn(parsed);
    const ca = result.state!;
    expect(ca.amountOwedCents).toBeGreaterThan(0);
    const doc = await fillReal(mapCa540Fields(parsed, ca, result).text);
    expect(doc.getForm().getTextField("540_form_5006").getText()).toBe(dollars(ca.amountOwedCents));
    expect(doc.getForm().getTextField("540_form_5002").getText()).toBe(dollars(ca.amountOwedCents));
    expect(doc.getForm().getTextField("540_form_5007").getText()).toBe("0");
  });

  it("scales exemption lines for married filers, seniors and dependents", async () => {
    const parsed = TaxReturnInputSchema.parse(
      input({
        filingStatus: "mfj",
        primaryAge: 70,
        spouseAge: 66,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          specialSituations: false,
          dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
        },
      }),
    );
    const result = calculateReturn(parsed);
    const ca = result.state!;
    const text = mapCa540Fields(parsed, ca, result).text;
    expect(text["540_form_1041"]).toBe("2");
    expect(text["540_form_1045"]).toBe("2");
    expect(text["540_form_2015"]).toBe("1");
    expect(text["540_form_2017"]).toBe(String(153 * 4 + 475));
    expect(text["540_form_2031"]).toBe(text["540_form_2017"]);
  });

  it("sums all included W-2 box 16 state wages for line 12 and excludes spouse W-2 on single returns", () => {
    const parsed = TaxReturnInputSchema.parse(
      input({
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "CA Corp",
            box1WagesCents: 6_000_000,
            box2FedWithheldCents: 0,
            state: "CA",
            box16StateWagesCents: 6_000_000,
            box17StateWithheldCents: 0,
          },
          {
            id: "w2",
            owner: "primary",
            employer: "NY Corp",
            box1WagesCents: 2_000_000,
            box2FedWithheldCents: 0,
            state: "NY",
            box16StateWagesCents: 2_000_000,
            box17StateWithheldCents: 0,
          },
          {
            id: "w3",
            owner: "spouse",
            employer: "Spouse Corp",
            box1WagesCents: 3_000_000,
            box2FedWithheldCents: 0,
            state: "CA",
            box16StateWagesCents: 3_000_000,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const result = calculateReturn(parsed);
    const text = mapCa540Fields(parsed, result.state!, result).text;
    expect(text["540_form_2018"]).toBe("80000");
  });

  it("populates CA line 62 Behavioral Health Services Tax when taxable income exceeds $1M", () => {
    const parsed = TaxReturnInputSchema.parse(
      input({
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "BigCo",
            box1WagesCents: 120_000_000,
            box2FedWithheldCents: 0,
            state: "CA",
            box16StateWagesCents: 120_000_000,
            box17StateWithheldCents: 0,
          },
        ],
      }),
    );
    const result = calculateReturn(parsed);
    const text = mapCa540Fields(parsed, result.state!, result).text;
    expect(Number(text["540_form_3008"])).toBeGreaterThan(0);
    expect(Number(text["540_form_3006"]) + Number(text["540_form_3008"])).toBe(Number(text["540_form_3010"]));
  });

  test("maps CA other-state tax credit (code 187) to line 43 and reconciles line 47 with line 48", async () => {
    const parsed = TaxReturnInputSchema.parse(
      input({
        partYearStates: [
          { state: "CA", residency: "full_year", apportionmentRatio: 1 },
          { state: "NY", residency: "nonresident", apportionmentRatio: 0.25 },
        ],
      }),
    );
    const result = calculateReturn(parsed);
    const ca = result.stateReturns?.find((s) => s.code === "CA");
    if (!ca) throw new Error("expected CA state return");
    expect(ca.otherStateTaxCreditCents ?? 0).toBeGreaterThan(0);
    const text = mapCa540Fields(parsed, ca, result).text;
    const doc = await fillReal(text);
    const get = (f: string) => doc.getForm().getTextField(f).getText() ?? "";
    expect(get("540_form_2039")).toBe("187");
    expect(get("540_form_2040")).toBe(dollars(ca.otherStateTaxCreditCents!));
    expect(get("540_form_3005")).toBe(dollars(ca.otherStateTaxCreditCents!));
    expect(Number(get("540_form_2036")) - Number(get("540_form_3005"))).toBe(Number(get("540_form_3006")));
  });
});

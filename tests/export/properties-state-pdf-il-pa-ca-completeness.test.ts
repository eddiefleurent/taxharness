import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { mapPa40FieldsPyNr } from "../../src/export/states/pynr-pa-co-or-field-maps.js";
import { fillStatePlanSpecs, planStatePdfExports } from "../../src/export/states/state-acroform-registry.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { stateTemplate } from "../helpers/state-only-fill.js";

async function readReturn(state: "IL" | "PA" | "CA", wages: number, extra: Partial<TaxReturnInputDraft> = {}, withholding = 0) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    state,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    w2s: [
      {
        id: "w",
        owner: "primary",
        employer: "Synthetic Employer",
        state,
        box1WagesCents: wages,
        box2FedWithheldCents: 0,
        box16StateWagesCents: wages,
        box17StateWithheldCents: withholding,
      },
    ],
    ...extra,
  });
  const result = calculateReturn(input);
  expect(result.invariants).toEqual([]);
  const [plan] = planStatePdfExports(input, result);
  if (!plan) throw new Error(`Missing ${state} plan`);
  const key = { IL: "il_1040", PA: "pa_40", CA: "ca_540" } as const;
  const { entries, unmappedFields } = await fillStatePlanSpecs(
    plan,
    input,
    result,
    { [key[state]]: stateTemplate(key[state]) },
    { includeForms: true, flatten: false, strict: true },
  );
  expect(unmappedFields).toEqual([]);
  const entry = entries.find((e) => e.key === key[state]);
  if (!entry?.savedBytes) throw new Error(`Missing ${state} PDF`);
  const form = (await PDFDocument.load(entry.savedBytes)).getForm();
  const attachments = buildFilingPlan(input, result).paperPacket.requiredAttachments;
  return {
    text: (field: string) => form.getTextField(field).getText(),
    checked: (field: string) => form.getCheckBox(field).isChecked(),
    requires: (schedule: string) => {
      const listed = attachments.filter((item) => item.includes(schedule));
      expect(entry.warnings.filter((item) => item.includes(schedule))).toHaveLength(listed.length);
      return listed.length;
    },
  };
}

describe("2025 official state PDF readback and attachment lists", () => {
  test("IL-1040 carries the same tax to page two and itemizes the exemptions and applied credits", async () => {
    const { text, requires } = await readReturn(
      "IL",
      5_960_000,
      { ilCredits: { propertyTaxCents: 420_000, primaryEducatorCents: 45_000 } },
      287_000,
    );
    expect(text("Federally adjusted income")).toBe("59600");
    expect(text("Exemption amount")).toBe("2850");
    expect(text("Exemption allowance")).toBe("2850");
    expect(text("Multiply residency rate")).toBe("2809");
    expect(text("Income tax")).toBe("2809");
    expect(text("Schedule ICR")).toBe("210");
    expect(text("Credit amount from Schedule 1299-C")).toBe("450");
    expect(text("Total of your credits")).toBe("660");
    expect(text("Total Tax")).toBe("2149");
    expect(text("Total tax from Page 1")).toBe("2149");
    expect(text("Illinois Income Tax withheld")).toBe("2870");
    expect(text("Refunded to you")).toBe("721");
    for (const schedule of ["Schedule ICR", "Schedule 1299-C", "Schedule IL-WIT"]) expect(requires(schedule)).toBe(1);
  });

  test("IL-1040 keeps additional exemptions out of 10a and uses ICR first when tax limits the credits", async () => {
    const { text, requires } = await readReturn("IL", 685_000, {
      primaryAge: 68,
      primaryBlind: true,
      ilEducationExpensesCents: 105_000,
      ilCredits: { primaryEducatorCents: 45_000 },
    });
    expect(text("Exemption amount")).toBe("2850");
    expect(text("65 or older exemption amount")).toBe("1000");
    expect(text("Legally blind exemption amount")).toBe("1000");
    expect(text("Exemption allowance")).toBe("4850");
    expect(text("Multiply residency rate")).toBe("99");
    expect(text("Schedule ICR")).toBe("99");
    expect(text("Credit amount from Schedule 1299-C")).toBe("0");
    expect(text("Total tax from Page 1")).toBe("0");
    expect(requires("Schedule ICR")).toBe(1);
    expect(requires("Schedule 1299-C")).toBe(0);
    expect(requires("Schedule IL-WIT")).toBe(0);
  });

  for (const [rents, expenses, loss, taxable] of [
    [850_000, 1_000_000, true, "59600"],
    [1_000_000, 850_000, false, "61100"],
  ] as const) {
    test(`PA-40 reports the rental magnitude with loss oval ${loss} and taxable income ${taxable}`, async () => {
      const { text, checked, requires } = await readReturn("PA", 5_960_000, {
        scheduleEProperties: [{ id: "r", name: "Synthetic Rental", rentsReceivedCents: rents, insuranceCents: expenses }],
      });
      expect(text("6. Net Income or Loss from Rents, etc")).toBe("1500");
      expect(checked("6. Loss")).toBe(loss);
      expect(checked("5. Loss")).toBe(false);
      expect(text("9. Total PA Taxable Income")).toBe(taxable);
      expect(text("11. Adjusted PA Taxable Income")).toBe(taxable);
      expect(requires("PA Schedule E")).toBe(1);
    });
  }

  test("PA-40 omits Schedule E and the loss oval for wages alone", async () => {
    const { checked, requires } = await readReturn("PA", 5_960_000);
    expect(checked("6. Loss")).toBe(false);
    expect(requires("PA Schedule E")).toBe(0);
  });

  for (const [wages, taxable, table] of [
    [5_960_000, "53894", true],
    [10_570_600, "100000", true],
    [10_570_700, "100001", false],
  ] as const) {
    test(`CA 540 selects exactly one line 31 method at taxable income ${taxable}`, async () => {
      const { text, checked } = await readReturn("CA", wages);
      expect(text("540_form_2025")).toBe(taxable);
      expect(checked("540_form_2026 CB")).toBe(table);
      expect(checked("540_form_2027 CB")).toBe(!table);
      expect(checked("540_form_2028 CB")).toBe(false);
      expect(checked("540_form_2029 CB")).toBe(false);
    });
  }
});

describe("part-year PA filing plan", () => {
  it.each([
    ["profitable rental", { scheduleEProperties: [{ id: "r", name: "Synthetic Rental", rentsReceivedCents: 850_000 }] }, 1],
    ["ordinary Schedule E income", { scheduleEOrdinaryIncomeCents: 150_000 }, 1],
    ["no rental activity", {}, 0],
  ] as const)("lists the expected PA Schedule E attachments for %s", (_, extra, count) => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      state: "PA",
      filingStatus: "single",
      partYearStates: [{ state: "PA", residency: "part_year", residentDays: 181, apportionmentRatio: 0.5 }],
      ...extra,
    });
    const result = calculateReturn(input);
    const pa = result.stateReturns?.[0] ?? result.state;
    if (!pa) throw new Error("Missing PA return");
    const attachments = buildFilingPlan(input, result).paperPacket.requiredAttachments.filter((item) => item.includes("PA Schedule E"));
    expect(attachments).toHaveLength(count);
    const mapped = mapPa40FieldsPyNr(input, pa, result, input.partYearStates?.[0]);
    expect(mapped.warnings.filter((item) => item.includes("PA Schedule E"))).toEqual(
      attachments.map((item) => `PA_SCHEDULE_E_REQUIRED: ${item}`),
    );
  });
});

it("omits PA Schedule E when full-year PA-40 line 6 contains only K-1 income", () => {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    state: "PA",
    filingStatus: "single",
    k1s: [{ entityName: "Synthetic LP", entityType: "P", nonpassiveIncomeCents: 150_000 }],
  });
  const result = calculateReturn(input);
  const pa = result.stateReturns?.[0] ?? result.state;
  expect(pa?.lines.find((row) => row.line === "6")?.amountCents).toBe(150_000);
  const attachments = buildFilingPlan(input, result).paperPacket.requiredAttachments;
  expect(attachments.filter((item) => item.includes("PA Schedule E"))).toHaveLength(0);
});

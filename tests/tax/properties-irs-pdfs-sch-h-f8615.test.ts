import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS, mapForm1040Fields } from "../../src/export/federal/f1040-fields.js";
import { mapScheduleHFields, SCHEDULE_H_FIELDS, scheduleHTriggered } from "../../src/export/federal/f1040sh-fields.js";
import { FORM_8615_FIELDS, form8615Triggered, mapForm8615Fields } from "../../src/export/federal/f8615-fields.js";
import { fillOfficialIrsForms, formatIrsDollarString, type OfficialIrsTemplates } from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const FORM_DIR = resolve("assets/forms/2025");
const HAS_ALL =
  existsSync(resolve(FORM_DIR, "f1040sh.pdf")) &&
  existsSync(resolve(FORM_DIR, "f8615.pdf")) &&
  existsSync(resolve(FORM_DIR, "f1040.pdf")) &&
  existsSync(resolve(FORM_DIR, "f1040s2.pdf"));
const d = (dollars: number): number => dollars * 100;

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
}

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: d(30_000), box2FedWithheldCents: d(2_000) }],
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

const parent8615 = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  childSubjectToKiddieTax: true,
  parentFilingStatus: "mfj",
  parentTaxableIncomeCents: d(100_000),
  ...extra,
});

async function readText(bytes: Uint8Array, field: string): Promise<string> {
  const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  return doc.getForm().getTextField(field).getText() ?? "";
}

async function readChecked(bytes: Uint8Array, field: string): Promise<boolean> {
  const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  return doc.getForm().getCheckBox(field).isChecked();
}

describe("2025 Schedule H and Form 8615 official PDF field maps", () => {
  it.skipIf(!HAS_ALL)("every exported field name exists and is editable in the official 2025 PDFs", async () => {
    const expectations: Array<[string, readonly string[]]> = [
      ["f1040sh", Object.values(SCHEDULE_H_FIELDS)],
      ["f8615", Object.values(FORM_8615_FIELDS)],
      ["f1040", [FORM_1040_FIELDS.line16Form8615, FORM_1040_FIELDS.line16OtherFormNumber]],
    ];
    for (const [key, names] of expectations) {
      const doc = await PDFDocument.load(loadTemplate(key), { parseSpeed: ParseSpeeds.Fastest });
      const fields = new Map(
        doc
          .getForm()
          .getFields()
          .map((field) => [field.getName(), field]),
      );
      for (const name of names) {
        const field = fields.get(name);
        if (!field) throw new Error(`${key} ${name} missing from official PDF`);
        expect(field.isReadOnly(), `${key} ${name}`).toBe(false);
        if (name.includes(".c1_") || name.includes(".c2_") || name.includes("_ReadOrder")) {
          expect(field, `${key} ${name}`).toBeInstanceOf(PDFCheckBox);
        } else {
          expect(field, `${key} ${name}`).toBeInstanceOf(PDFTextField);
        }
      }
    }
  });

  test("fills Schedule H Part I, FUTA, and Part III reconciling to Schedule 2 line 9 in strict mode", async () => {
    const { input, result } = parseAndCalc({
      scheduleH: {
        cashWagesCents: d(10_000),
        federalIncomeTaxWithheldCents: d(500),
        socialSecurityMedicareWithheldCents: d(1_530),
        futaWagesCents: d(7_000),
        futaApplies: true,
        employees: [{ cashWagesCents: d(10_000), futaWagesCents: d(7_000), futaApplies: true }],
      },
    });
    const schH = result.federal.scheduleH!;
    expect(scheduleHTriggered(input, result)).toBe(true);
    const mapped = mapScheduleHFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.checkboxes[SCHEDULE_H_FIELDS.questionAYes]).toBe(true);
    const templates: OfficialIrsTemplates = {
      f1040: loadTemplate("f1040"),
      f1040s2: loadTemplate("f1040s2"),
      f1040sh: loadTemplate("f1040sh"),
    };
    const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f1040sh");
    const pdf = filled.forms.f1040sh!;
    const fmt = (cents: number) => formatIrsDollarString(cents, "wholeDollar");
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line1SocialSecurityWages)).toBe(fmt(schH.ssTaxableWagesCents));
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line2SocialSecurityTax)).toBe(fmt(schH.socialSecurityTaxCents));
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line3MedicareWages)).toBe(fmt(schH.medicareTaxableWagesCents));
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line4MedicareTax)).toBe(fmt(schH.medicareTaxCents));
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line7FederalIncomeTaxWithheld)).toBe(fmt(schH.federalIncomeTaxWithheldCents));
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line8TotalSocialSecurityMedicareAndFit)).toBe(
      fmt(schH.socialSecurityTaxCents + schH.medicareTaxCents + schH.federalIncomeTaxWithheldCents),
    );
    expect(await readChecked(pdf, SCHEDULE_H_FIELDS.questionAYes)).toBe(true);
    expect(await readChecked(pdf, SCHEDULE_H_FIELDS.line9Yes)).toBe(true);
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line20FutaWages)).toBe(fmt(schH.futaTaxableWagesCents));
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line24FutaTax)).toBe(fmt(schH.futaTaxCents));
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line25FromLine8)).toBe(
      fmt(schH.socialSecurityTaxCents + schH.medicareTaxCents + schH.federalIncomeTaxWithheldCents),
    );
    expect(await readText(pdf, SCHEDULE_H_FIELDS.line26TotalTax)).toBe(fmt(schH.totalTaxCents));
    expect(await readChecked(pdf, SCHEDULE_H_FIELDS.line27Yes)).toBe(true);
    const line21 = Number((await readText(pdf, SCHEDULE_H_FIELDS.line21SixPercent)).replace(/,/g, ""));
    const line23 = Number((await readText(pdf, SCHEDULE_H_FIELDS.line23SmallerOf19Or22)).replace(/,/g, ""));
    const line24 = Number((await readText(pdf, SCHEDULE_H_FIELDS.line24FutaTax)).replace(/,/g, ""));
    expect(line21 - line23).toBe(line24);
  });

  it("fills Schedule H FUTA-only through question C and FIT-only through question B", async () => {
    const futaOnly = parseAndCalc({
      scheduleH: {
        cashWagesCents: d(2_000),
        futaWagesCents: d(2_000),
        futaApplies: true,
        employees: [{ cashWagesCents: d(2_000), futaWagesCents: d(2_000), futaApplies: true }],
      },
    });
    expect(futaOnly.result.federal.scheduleH!.socialSecurityMedicareExempt).toBe(true);
    const futaMapped = mapScheduleHFields(futaOnly.input, futaOnly.result);
    expect(futaMapped.checkboxes[SCHEDULE_H_FIELDS.questionCYes]).toBe(true);
    expect(futaMapped.text[SCHEDULE_H_FIELDS.line25FromLine8]).toBe("0");
    expect(futaMapped.text[SCHEDULE_H_FIELDS.line26TotalTax]).toBe(
      formatIrsDollarString(futaOnly.result.federal.scheduleH!.totalTaxCents, "wholeDollar"),
    );

    const fitOnly = parseAndCalc({
      scheduleH: {
        cashWagesCents: d(2_000),
        federalIncomeTaxWithheldCents: d(300),
        futaApplies: false,
        employees: [{ cashWagesCents: d(2_000), futaApplies: false }],
      },
    });
    const fitMapped = mapScheduleHFields(fitOnly.input, fitOnly.result);
    expect(fitMapped.checkboxes[SCHEDULE_H_FIELDS.questionBYes]).toBe(true);
    expect(fitMapped.checkboxes[SCHEDULE_H_FIELDS.line9No]).toBe(true);
    expect(fitMapped.text[SCHEDULE_H_FIELDS.line7FederalIncomeTaxWithheld]).toBe("300");
    expect(fitMapped.text[SCHEDULE_H_FIELDS.line26TotalTax]).toBe("300");
  });

  it("reconciles Schedule H FUTA lines for $1,009 whole-dollar and $1,000.09 cents FUTA-only wages", () => {
    const toCents = (value: string | undefined): number => Math.round(Number((value ?? "").replace(/,/g, "")) * 100);

    const wholeDollar = parseAndCalc({
      scheduleH: {
        cashWagesCents: d(1_009),
        futaWagesCents: d(1_009),
        futaApplies: true,
        employees: [{ cashWagesCents: d(1_009), futaWagesCents: d(1_009), futaApplies: true }],
      },
    });
    const wholeMapped = mapScheduleHFields(wholeDollar.input, wholeDollar.result);
    expect(wholeMapped.divergence).toBeUndefined();
    const whole21 = toCents(wholeMapped.text[SCHEDULE_H_FIELDS.line21SixPercent]);
    const whole22 = toCents(wholeMapped.text[SCHEDULE_H_FIELDS.line22FivePointFourPercent]);
    const whole23 = toCents(wholeMapped.text[SCHEDULE_H_FIELDS.line23SmallerOf19Or22]);
    const whole24 = toCents(wholeMapped.text[SCHEDULE_H_FIELDS.line24FutaTax]);
    expect(wholeDollar.result.federal.scheduleH!.futaTaxCents).toBe(d(6));
    expect(whole22).toBe(d(54));
    expect(whole23).toBe(whole22);
    expect(whole21 - whole23).toBe(whole24);
    expect(whole24).toBe(wholeDollar.result.federal.scheduleH!.futaTaxCents);

    const centsMode = parseAndCalc({
      roundingMode: "cents",
      scheduleH: {
        cashWagesCents: 100_009,
        futaWagesCents: 100_009,
        futaApplies: true,
        employees: [{ cashWagesCents: 100_009, futaWagesCents: 100_009, futaApplies: true }],
      },
    });
    const centsMapped = mapScheduleHFields(centsMode.input, centsMode.result);
    expect(centsMapped.divergence).toBeUndefined();
    const cents21 = toCents(centsMapped.text[SCHEDULE_H_FIELDS.line21SixPercent]);
    const cents22 = toCents(centsMapped.text[SCHEDULE_H_FIELDS.line22FivePointFourPercent]);
    const cents23 = toCents(centsMapped.text[SCHEDULE_H_FIELDS.line23SmallerOf19Or22]);
    const cents24 = toCents(centsMapped.text[SCHEDULE_H_FIELDS.line24FutaTax]);
    expect(centsMode.result.federal.scheduleH!.futaTaxCents).toBe(600);
    expect(cents22).toBe(5_400);
    expect(cents23).toBe(cents22);
    expect(cents21 - cents23).toBe(cents24);
    expect(cents24).toBe(centsMode.result.federal.scheduleH!.futaTaxCents);
  });

  it("diverges for aggregate Schedule H cash wages over $200,000 when employees are absent", () => {
    const aggregate = parseAndCalc({ scheduleH: { cashWagesCents: 25_000_000 } });
    expect(aggregate.result.federal.scheduleH!.cashWagesCents).toBe(25_000_000);
    expect(mapScheduleHFields(aggregate.input, aggregate.result).divergence?.code).toBe(
      "SCHEDULE_H_ADDITIONAL_MEDICARE_WITHHOLDING_REQUIRED",
    );

    const emptyEmployees = parseAndCalc({ scheduleH: { cashWagesCents: 25_000_000, employees: [] } });
    expect(mapScheduleHFields(emptyEmployees.input, emptyEmployees.result).divergence?.code).toBe(
      "SCHEDULE_H_ADDITIONAL_MEDICARE_WITHHOLDING_REQUIRED",
    );
  });

  test("fills Form 8615 standard-deduction lines and checks Form 1040 line 16 box 3 in strict mode", async () => {
    const { input, result } = parseAndCalc({
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(20_000) }],
      form8615: parent8615(),
    });
    const form = result.federal.form8615!;
    expect(form.applies).toBe(true);
    expect(form8615Triggered(input, result)).toBe(true);
    const templates: OfficialIrsTemplates = { f1040: loadTemplate("f1040"), f8615: loadTemplate("f8615") };
    const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f8615");
    const pdf = filled.forms.f8615!;
    const fmt = (cents: number) => formatIrsDollarString(cents, "wholeDollar");
    expect(await readText(pdf, FORM_8615_FIELDS.line1UnearnedIncome)).toBe(fmt(form.line1UnearnedIncomeCents));
    expect(await readText(pdf, FORM_8615_FIELDS.line2StandardOrItemized)).toBe(fmt(form.line2StandardOrItemizedBaseCents));
    expect(await readText(pdf, FORM_8615_FIELDS.line5SmallerOf3Or4)).toBe(fmt(form.line5NetUnearnedIncomeCents));
    expect(await readText(pdf, FORM_8615_FIELDS.line6ParentTaxableIncome)).toBe(fmt(form.line6ParentTaxableIncomeCents));
    expect(await readText(pdf, FORM_8615_FIELDS.line8Add5_6_7)).toBe(fmt(form.line8ParentPlusChildrenTaxableIncomeCents));
    expect(await readText(pdf, FORM_8615_FIELDS.line9TaxOnLine8)).toBe(fmt(form.line9TaxOnLine8Cents));
    expect(await readText(pdf, FORM_8615_FIELDS.line10ParentTax)).toBe(fmt(form.line10ParentTaxOnLine6Cents));
    expect(await readText(pdf, FORM_8615_FIELDS.line11Subtract10From9)).toBe(fmt(form.line11TentativeParentTaxCents));
    expect(await readText(pdf, FORM_8615_FIELDS.line13Multiply11By12b)).toBe(fmt(form.line13AllocableParentalTaxCents));
    expect(await readText(pdf, FORM_8615_FIELDS.line18FinalTax)).toBe(fmt(form.line18FinalTaxCents));
    expect(result.federal.incomeTaxCents).toBe(form.line18FinalTaxCents);
    expect(await readChecked(pdf, FORM_8615_FIELDS.parentStatusMfj)).toBe(true);
    expect(await readChecked(filled.forms.f1040!, FORM_1040_FIELDS.line16Form8615)).toBe(true);
    expect(await readText(filled.forms.f1040!, FORM_1040_FIELDS.line16OtherFormNumber)).toBe("8615");
  });

  test("fills Form 8615 itemized QDCG and sibling-allocation scenarios reconciling line 18", async () => {
    const itemized = parseAndCalc({
      roundingMode: "cents",
      primaryClaimable: true,
      w2s: [],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(4_000) }],
      form1099Divs: [
        {
          id: "div1",
          payer: "Broker",
          box1aOrdinaryDividendsCents: d(12_000),
          box1bQualifiedDividendsCents: d(9_000),
          box2aCapitalGainDistCents: d(3_000),
        },
      ],
      scheduleA: { otherItemizedCents: d(2_000) },
      form8615: parent8615({ itemizedDeductionsDirectlyConnectedCents: d(2_000) }),
    });
    const itemizedForm = itemized.result.federal.form8615!;
    expect(itemized.result.federal.deductionUsed).toBe("itemized");
    expect(itemizedForm.line2StandardOrItemizedBaseCents).toBe(d(3_350));
    const itemizedMapped = mapForm8615Fields(itemized.input, itemized.result);
    expect(itemizedMapped.divergence).toBeUndefined();
    expect(itemizedMapped.checkboxes[FORM_8615_FIELDS.line9QdcgWorksheetCheckbox]).toBe(true);
    expect(itemizedMapped.text[FORM_8615_FIELDS.line18FinalTax]).toBe(formatIrsDollarString(itemizedForm.line18FinalTaxCents, "cents"));

    const sibling = parseAndCalc({
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(20_000) }],
      form8615: parent8615({ parentTaxableIncomeCents: d(120_000), otherChildrenNetUnearnedIncomeCents: d(12_300) }),
    });
    const siblingForm = sibling.result.federal.form8615!;
    expect(siblingForm.line7OtherChildrenNetUnearnedIncomeCents).toBe(d(12_300));
    const templates: OfficialIrsTemplates = {
      f1040: loadTemplate("f1040"),
      f1040s1: loadTemplate("f1040s1"),
      f8615: loadTemplate("f8615"),
    };
    const filled = await fillOfficialIrsForms(sibling.input, sibling.result, templates, { strict: true });
    expect(filled.attachedForms).toContain("f8615");
    expect(await readText(filled.forms.f8615!, FORM_8615_FIELDS.line7OtherChildrenNetUnearned)).toBe("12,300");
    expect(await readText(filled.forms.f8615!, FORM_8615_FIELDS.line12aAdd5And7)).toBe(
      formatIrsDollarString(siblingForm.line12aNetUnearnedPlusOtherChildrenCents, "wholeDollar"),
    );
    expect(await readText(filled.forms.f8615!, FORM_8615_FIELDS.line18FinalTax)).toBe(
      formatIrsDollarString(siblingForm.line18FinalTaxCents, "wholeDollar"),
    );
    expect(await readText(filled.forms.f1040!, FORM_1040_FIELDS.line16OtherFormNumber)).toBe("8615");
  });

  test("omits Form 8615 when it does not apply and blocks attachment when parent info is missing", async () => {
    const below = parseAndCalc({ form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(2_000) }], form8615: parent8615() });
    expect(below.result.federal.form8615!.applies).toBe(false);
    expect(form8615Triggered(below.input, below.result)).toBe(false);
    const filled = await fillOfficialIrsForms(
      below.input,
      below.result,
      { f1040: loadTemplate("f1040"), f8615: loadTemplate("f8615") },
      { strict: true },
    );
    expect(filled.attachedForms).not.toContain("f8615");
    expect(filled.forms.f8615).toBeUndefined();

    const missing = parseAndCalc({
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(20_000) }],
      form8615: { childSubjectToKiddieTax: true },
    });
    expect(missing.result.federal.form8615!.parentInfoMissing).toBe(true);
    expect(mapForm8615Fields(missing.input, missing.result).divergence?.code).toBe("FORM_8615_PARENT_INFO_REQUIRED");
    const f1040Mapped = mapForm1040Fields(missing.input, missing.result);
    expect(f1040Mapped.checkboxes[FORM_1040_FIELDS.line16Form8615]).not.toBe(true);
    expect(f1040Mapped.text[FORM_1040_FIELDS.line16OtherFormNumber]).toBeUndefined();
  });

  it("diverges on raw $200,000.01 aggregate Schedule H wages in whole-dollar mode and prints Form 8615 Line 12b to 4 decimals", () => {
    const agg = parseAndCalc({
      roundingMode: "wholeDollar",
      scheduleH: { cashWagesCents: 20_000_001, federalIncomeTaxWithheldCents: 0, socialSecurityMedicareWithheldCents: 0 },
    });
    expect(mapScheduleHFields(agg.input, agg.result).divergence?.code).toBe("SCHEDULE_H_ADDITIONAL_MEDICARE_WITHHOLDING_REQUIRED");

    const singleChild = parseAndCalc({
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(20_000) }],
      form8615: { childSubjectToKiddieTax: true, parentFilingStatus: "single", parentTaxableIncomeCents: d(100_000) },
    });
    const singleMapped = mapForm8615Fields(singleChild.input, singleChild.result);
    expect(singleMapped.text[FORM_8615_FIELDS.line12bChildShareRatio]).toBe("0000");
    expect(singleMapped.manualSteps.some((step) => step.code === "FORM_8615_LINE_12B_WHOLE_DIGIT")).toBe(true);

    const siblingChild = parseAndCalc({
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(20_000) }],
      form8615: {
        childSubjectToKiddieTax: true,
        parentFilingStatus: "single",
        parentTaxableIncomeCents: d(100_000),
        otherChildrenNetUnearnedIncomeCents: d(17_300),
      },
    });
    expect(mapForm8615Fields(siblingChild.input, siblingChild.result).text[FORM_8615_FIELDS.line12bChildShareRatio]).toBe("5000");
  });
});

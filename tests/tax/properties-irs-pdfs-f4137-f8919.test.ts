import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFCheckBox, PDFDocument, PDFTextField } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { FORM_1040_FIELDS } from "../../src/export/federal/f1040-fields.js";
import { SCHEDULE_2_FIELDS } from "../../src/export/federal/f1040s2-fields.js";
import { mapScheduleSeFields, SCHEDULE_SE_FIELDS } from "../../src/export/federal/f1040sse-fields.js";
import { FORM_4137_FIELDS, form4137EmployerRowFields, mapForm4137Fields } from "../../src/export/federal/f4137-fields.js";
import { FORM_8919_FIELDS, form8919FirmRowFields, mapForm8919Fields } from "../../src/export/federal/f8919-fields.js";
import { FORM_8959_FIELDS } from "../../src/export/federal/f8959-fields.js";
import { appendDocumentPages, fillOfficialIrsForms, formatIrsDollarString, type OfficialIrsTemplates } from "../../src/export/index.js";
import { applyFilerToFederalPacket } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { type RoundingMode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORM_DIR = resolve("assets/forms/2025");
const TEMPLATE_KEYS = ["f1040", "f1040s2", "f4137", "f8919", "f8959", "f1040sse", "f1040sc"] as const;
const HAS_ALL = TEMPLATE_KEYS.every((key) => existsSync(resolve(FORM_DIR, `${key}.pdf`)));
const d = (dollars: number): number => dollars * 100;

function loadTemplate(key: string): Uint8Array {
  return new Uint8Array(readFileSync(resolve(FORM_DIR, `${key}.pdf`)));
}

function templatesFor(...keys: readonly string[]): OfficialIrsTemplates {
  return Object.fromEntries(keys.map((key) => [key, loadTemplate(key)])) as OfficialIrsTemplates;
}

function parseAndCalc(draft: Partial<TaxReturnInputDraft>) {
  const input = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    w2s: [{ id: "w1", owner: "primary", employer: "Job", box1WagesCents: d(50_000), box2FedWithheldCents: d(5_000) }],
    ...draft,
  });
  return { input, result: calculateReturn(input) };
}

async function readText(bytes: Uint8Array, field: string): Promise<string> {
  const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  return doc.getForm().getTextField(field).getText() ?? "";
}

async function readChecked(bytes: Uint8Array, field: string): Promise<boolean> {
  const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  return doc.getForm().getCheckBox(field).isChecked();
}

const fmt = (cents: number, mode: RoundingMode): string => formatIrsDollarString(cents, mode);

describe.skipIf(!HAS_ALL)("2025 Form 4137 and Form 8919 official PDF export wiring", () => {
  it("maps every cross-form field to an existing editable widget", async () => {
    const expectations: Array<[string, readonly string[]]> = [
      ["f4137", [...Object.values(FORM_4137_FIELDS), form4137EmployerRowFields(0).employerName, form4137EmployerRowFields(4).cashReceived]],
      [
        "f8919",
        [
          ...Object.values(FORM_8919_FIELDS),
          form8919FirmRowFields(0).firmName,
          form8919FirmRowFields(0).reasonCode,
          form8919FirmRowFields(4).totalWages,
          form8919FirmRowFields(0).form1099Received,
        ],
      ],
      [
        "f1040",
        [
          FORM_1040_FIELDS.line1aWages,
          FORM_1040_FIELDS.line1cTipIncome,
          FORM_1040_FIELDS.line1gForm8919Wages,
          FORM_1040_FIELDS.line1zTotalWages,
        ],
      ],
      ["f1040s2", [SCHEDULE_2_FIELDS.line5Form4137Tax, SCHEDULE_2_FIELDS.line6Form8919Tax, SCHEDULE_2_FIELDS.line7SsMedicareSubtotal]],
      [
        "f8959",
        [
          FORM_8959_FIELDS.line1MedicareWages,
          FORM_8959_FIELDS.line2Form4137Tips,
          FORM_8959_FIELDS.line3Form8919Wages,
          FORM_8959_FIELDS.line4TotalWages,
        ],
      ],
      [
        "f1040sse",
        [
          SCHEDULE_SE_FIELDS.line8aSsWages,
          SCHEDULE_SE_FIELDS.line8bForm4137SsTips,
          SCHEDULE_SE_FIELDS.line8cForm8919SsWages,
          SCHEDULE_SE_FIELDS.line8dTotalWages,
        ],
      ],
    ];
    for (const [key, names] of expectations) {
      const doc = await PDFDocument.load(loadTemplate(key), { parseSpeed: ParseSpeeds.Fastest });
      expect(doc.getTitle(), key).toMatch(/^2025\b/);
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
        if (name.includes(".c1_")) expect(field, `${key} ${name}`).toBeInstanceOf(PDFCheckBox);
        else expect(field, `${key} ${name}`).toBeInstanceOf(PDFTextField);
      }
    }
  });

  it("fills Form 4137 lines 1-13 reconciling to Schedule 2 line 5 and Form 1040 line 1c in strict mode", async () => {
    const { input, result } = parseAndCalc({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Job",
          box1WagesCents: d(50_000),
          box2FedWithheldCents: d(5_000),
          box3SsWagesCents: d(50_000),
          box5MedicareWagesCents: d(50_000),
        },
      ],
      form4137: {
        employers: [
          {
            employerName: "Cafe",
            owner: "primary",
            cashTipsReceivedCents: d(12_000),
            tipsReportedToEmployerCents: d(9_000),
            tipsUnder20MonthlyCents: d(300),
            allocatedTipsCents: d(500),
          },
        ],
      },
    });
    const form = result.federal.form4137!;
    const owner = form.owners[0]!;
    expect(owner.line1CashTipsReceivedCents).toBe(d(12_000));
    expect(owner.line4TotalTipsCents).toBe(d(3_500));
    expect(owner.line6MedicareTaxableTipsCents).toBe(d(3_200));
    expect(owner.line11SsTaxCents).toBe(d(198));
    expect(owner.line12MedicareTaxCents).toBe(d(46));
    expect(owner.line13TotalTaxCents).toBe(d(244));
    expect(form.schedule2Line5Cents).toBe(d(244));
    const mapped = mapForm4137Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    const filled = await fillOfficialIrsForms(input, result, templatesFor("f1040", "f1040s2", "f4137"), { strict: true });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f4137");
    const pdf = filled.forms.f4137!;
    const row = form4137EmployerRowFields(0);
    expect(await readText(pdf, row.employerName)).toContain("Cafe");
    expect(await readText(pdf, row.cashReceived)).toBe(fmt(d(12_000), "wholeDollar"));
    expect(await readText(pdf, row.cashReported)).toBe(fmt(d(9_000), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line2CashTipsReceived)).toBe(fmt(d(12_000), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line3CashTipsReported)).toBe(fmt(d(9_000), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line4TotalTips)).toBe(fmt(d(3_500), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line5TipsUnder20Monthly)).toBe(fmt(d(300), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line6MedicareTaxableTips)).toBe(fmt(d(3_200), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line8SsWagesAndTips)).toBe(fmt(d(50_000), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line9RemainingWageBase)).toBe(fmt(d(126_100), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line10SsTaxableTips)).toBe(fmt(d(3_200), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line11SsTax)).toBe(fmt(d(198), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line12MedicareTax)).toBe(fmt(d(46), "wholeDollar"));
    expect(await readText(pdf, FORM_4137_FIELDS.line13TotalTax)).toBe(fmt(d(244), "wholeDollar"));
    const s2 = filled.forms.f1040s2!;
    expect(await readText(s2, SCHEDULE_2_FIELDS.line5Form4137Tax)).toBe(fmt(d(244), "wholeDollar"));
    expect(await readText(s2, SCHEDULE_2_FIELDS.line7SsMedicareSubtotal)).toBe(fmt(d(244), "wholeDollar"));
    const f1040 = filled.forms.f1040!;
    expect(await readText(f1040, FORM_1040_FIELDS.line1aWages)).toBe(fmt(d(50_000), "wholeDollar"));
    expect(await readText(f1040, FORM_1040_FIELDS.line1cTipIncome)).toBe(fmt(d(3_500), "wholeDollar"));
    expect(await readText(f1040, FORM_1040_FIELDS.line1zTotalWages)).toBe(fmt(d(53_500), "wholeDollar"));
  });

  it("fills Form 8919 rows with reason codes reconciling to Schedule 2 line 6 and Form 1040 line 1g in cents mode", async () => {
    const { input, result } = parseAndCalc({
      roundingMode: "cents",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Job",
          box1WagesCents: d(30_000),
          box2FedWithheldCents: d(3_000),
          box3SsWagesCents: d(30_000),
          box5MedicareWagesCents: d(30_000),
        },
      ],
      form8919: {
        employers: [
          { employerName: "Firm H", owner: "primary", reasonCode: "H", totalWagesCents: 800_025 },
          { employerName: "Firm G", owner: "primary", reasonCode: "G", totalWagesCents: d(2_000) },
        ],
      },
    });
    const form = result.federal.form8919!;
    expect(form.totalWagesCents).toBe(1_000_025);
    expect(form.schedule2Line6Cents).toBeGreaterThan(0);
    const mapped = mapForm8919Fields(input, result);
    expect(mapped.divergence).toBeUndefined();
    const filled = await fillOfficialIrsForms(input, result, templatesFor("f1040", "f1040s2", "f8919"), { strict: true });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f8919");
    const pdf = filled.forms.f8919!;
    const row1 = form8919FirmRowFields(0);
    const row2 = form8919FirmRowFields(1);
    expect(await readText(pdf, row1.firmName)).toContain("Firm H");
    expect(await readText(pdf, row1.reasonCode)).toBe("H");
    expect(await readChecked(pdf, row1.form1099Received)).toBe(true);
    expect(await readText(pdf, row1.totalWages)).toBe(fmt(800_025, "cents"));
    expect(await readText(pdf, row2.reasonCode)).toBe("G");
    expect(await readChecked(pdf, row2.form1099Received)).toBe(false);
    const owner = form.owners[0]!;
    expect(await readText(pdf, FORM_8919_FIELDS.line6TotalWages)).toBe(fmt(1_000_025, "cents"));
    expect(await readText(pdf, FORM_8919_FIELDS.line8SsWagesAndTips)).toBe(fmt(owner.line8SsWagesAndTipsBeforeCents, "cents"));
    expect(await readText(pdf, FORM_8919_FIELDS.line10SsTaxableWages)).toBe(fmt(owner.line10SsTaxableWagesCents, "cents"));
    expect(await readText(pdf, FORM_8919_FIELDS.line13TotalTax)).toBe(fmt(form.schedule2Line6Cents, "cents"));
    expect(await readText(filled.forms.f1040s2!, SCHEDULE_2_FIELDS.line6Form8919Tax)).toBe(fmt(form.schedule2Line6Cents, "cents"));
    expect(await readText(filled.forms.f1040!, FORM_1040_FIELDS.line1aWages)).toBe(fmt(d(30_000), "cents"));
    expect(await readText(filled.forms.f1040!, FORM_1040_FIELDS.line1gForm8919Wages)).toBe(fmt(1_000_025, "cents"));
    expect(await readText(filled.forms.f1040!, FORM_1040_FIELDS.line1zTotalWages)).toBe(fmt(d(30_000) + 1_000_025, "cents"));
  });

  it("crosses the Additional Medicare threshold through Forms 4137 and 8919 with Schedule SE lines 8a-8d", async () => {
    const { input, result } = parseAndCalc({
      filingStatus: "mfj",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Job",
          box1WagesCents: d(190_000),
          box2FedWithheldCents: d(40_000),
          box3SsWagesCents: d(150_000),
          box7SocialSecurityTipsCents: d(4_000),
          box5MedicareWagesCents: d(194_000),
          box6MedicareWithheldCents: d(2_813),
        },
        {
          id: "w2",
          owner: "spouse",
          employer: "Spouse Job",
          box1WagesCents: d(60_000),
          box2FedWithheldCents: d(6_000),
          box3SsWagesCents: d(60_000),
          box5MedicareWagesCents: d(60_000),
          box6MedicareWithheldCents: d(870),
        },
      ],
      form1099Necs: [{ id: "nec1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: d(80_000) }],
      form4137: {
        employers: [
          {
            employerName: "Cafe",
            owner: "primary",
            cashTipsReceivedCents: d(12_000),
            tipsReportedToEmployerCents: d(9_000),
            tipsUnder20MonthlyCents: d(300),
          },
          {
            employerName: "Bistro",
            owner: "spouse",
            cashTipsReceivedCents: d(6_000),
            tipsReportedToEmployerCents: d(2_000),
            tipsUnder20MonthlyCents: d(100),
          },
        ],
      },
      form8919: {
        employers: [
          { employerName: "Firm H", owner: "primary", reasonCode: "H", totalWagesCents: d(15_000) },
          { employerName: "Firm A", owner: "spouse", reasonCode: "A", totalWagesCents: d(9_000) },
        ],
      },
    });
    const f = result.federal;
    expect(f.additionalMedicareTaxCents).toBeGreaterThan(0);
    expect(f.form4137!.medicareTaxableTipsCents).toBe(d(2_700) + d(3_900));
    expect(f.form8919!.totalWagesCents).toBe(d(24_000));
    const filled = await fillOfficialIrsForms(
      input,
      result,
      templatesFor("f1040", "f1040s2", "f4137", "f8919", "f8959", "f1040sse", "f1040sc"),
      { strict: true },
    );
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toEqual(expect.arrayContaining(["f4137", "f8919", "f8959", "f1040s2", "f1040sse"]));
    const s2 = filled.forms.f1040s2!;
    expect(await readText(s2, SCHEDULE_2_FIELDS.line5Form4137Tax)).toBe(fmt(f.form4137!.schedule2Line5Cents, "wholeDollar"));
    expect(await readText(s2, SCHEDULE_2_FIELDS.line6Form8919Tax)).toBe(fmt(f.form8919!.schedule2Line6Cents, "wholeDollar"));
    const line7Expected = f.form4137!.schedule2Line5Cents + f.form8919!.schedule2Line6Cents;
    expect(await readText(s2, SCHEDULE_2_FIELDS.line7SsMedicareSubtotal)).toBe(fmt(line7Expected, "wholeDollar"));
    const f1040 = filled.forms.f1040!;
    const line1a = Number((await readText(f1040, FORM_1040_FIELDS.line1aWages)).replace(/,/g, ""));
    const line1c = Number((await readText(f1040, FORM_1040_FIELDS.line1cTipIncome)).replace(/,/g, ""));
    const line1g = Number((await readText(f1040, FORM_1040_FIELDS.line1gForm8919Wages)).replace(/,/g, ""));
    const line1z = Number((await readText(f1040, FORM_1040_FIELDS.line1zTotalWages)).replace(/,/g, ""));
    expect(line1a + line1c + line1g).toBe(line1z);
    expect(line1c).toBe(f.form4137!.unreportedTipsIncomeCents / 100);
    expect(line1g).toBe(f.form8919!.totalWagesCents / 100);
    const f8959 = filled.forms.f8959!;
    expect(await readText(f8959, FORM_8959_FIELDS.line1MedicareWages)).toBe(fmt(d(254_000), "wholeDollar"));
    expect(await readText(f8959, FORM_8959_FIELDS.line2Form4137Tips)).toBe(fmt(f.form4137!.medicareTaxableTipsCents, "wholeDollar"));
    expect(await readText(f8959, FORM_8959_FIELDS.line3Form8919Wages)).toBe(fmt(f.form8919!.totalWagesCents, "wholeDollar"));
    const line4Dollars = Number((await readText(f8959, FORM_8959_FIELDS.line4TotalWages)).replace(/,/g, ""));
    expect(line4Dollars).toBe(254_000 + f.form4137!.medicareTaxableTipsCents / 100 + f.form8919!.totalWagesCents / 100);
    expect(await readText(f8959, FORM_8959_FIELDS.line10Wages)).toBe(
      fmt(f.form4137!.medicareTaxableTipsCents + f.form8919!.totalWagesCents + d(254_000), "wholeDollar"),
    );
    expect(await readText(f8959, FORM_8959_FIELDS.line18TotalTax)).toBe(fmt(f.additionalMedicareTaxCents, "wholeDollar"));
    const sseMapped = mapScheduleSeFields(input, result);
    expect(sseMapped.divergence).toBeUndefined();
    const primaryTipsLine10 = f.form4137!.owners.find((o) => o.owner === "primary")!.line10SsTaxableTipsCents;
    const primaryWagesLine10 = f.form8919!.owners.find((o) => o.owner === "primary")!.line10SsTaxableWagesCents;
    expect(primaryTipsLine10).toBe(d(2_700));
    expect(primaryWagesLine10).toBe(d(15_000));
    expect(sseMapped.text[SCHEDULE_SE_FIELDS.line8aSsWages]).toBe(fmt(d(150_000) + d(4_000), "wholeDollar"));
    expect(sseMapped.text[SCHEDULE_SE_FIELDS.line8bForm4137SsTips]).toBe(fmt(primaryTipsLine10, "wholeDollar"));
    expect(sseMapped.text[SCHEDULE_SE_FIELDS.line8cForm8919SsWages]).toBe(fmt(primaryWagesLine10, "wholeDollar"));
    expect(sseMapped.text[SCHEDULE_SE_FIELDS.line8dTotalWages]).toBe(
      fmt(d(150_000) + d(4_000) + primaryTipsLine10 + primaryWagesLine10, "wholeDollar"),
    );
  });

  it("puts W-2 box 7 and Form 4137 line 10 on Schedule SE in strict PDF mode", async () => {
    const { input, result } = parseAndCalc({
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Job",
          box1WagesCents: d(40_000),
          box2FedWithheldCents: d(4_000),
          box3SsWagesCents: d(40_000),
          box7SocialSecurityTipsCents: d(3_000),
          box5MedicareWagesCents: d(43_000),
        },
      ],
      form1099Necs: [{ id: "nec1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: d(50_000) }],
      form4137: {
        employers: [
          {
            employerName: "Cafe",
            owner: "primary",
            cashTipsReceivedCents: d(8_000),
            tipsReportedToEmployerCents: d(5_000),
            tipsUnder20MonthlyCents: d(200),
          },
        ],
      },
    });
    const owner = result.federal.form4137!.owners[0]!;
    expect(owner.line8SsWagesAndTipsBeforeCents).toBe(d(43_000));
    expect(owner.line10SsTaxableTipsCents).toBe(d(2_800));
    const filled = await fillOfficialIrsForms(input, result, templatesFor("f1040", "f1040s2", "f4137", "f1040sse", "f1040sc"), {
      strict: true,
    });
    expect(filled.diagnostics).toEqual([]);
    expect(filled.attachedForms).toContain("f1040sse");
    const sse = filled.forms.f1040sse!;
    expect(await readText(sse, SCHEDULE_SE_FIELDS.line8aSsWages)).toBe(fmt(d(43_000), "wholeDollar"));
    expect(await readText(sse, SCHEDULE_SE_FIELDS.line8bForm4137SsTips)).toBe(fmt(d(2_800), "wholeDollar"));
    expect(await readText(sse, SCHEDULE_SE_FIELDS.line8dTotalWages)).toBe(fmt(d(45_800), "wholeDollar"));
  });

  it("attaches continuation statements beyond the five employer and firm rows instead of truncating", () => {
    const manyTips = parseAndCalc({
      form4137: {
        employers: Array.from({ length: 6 }, (_, i) => ({
          employerName: `Employer ${i + 1}`,
          owner: "primary" as const,
          cashTipsReceivedCents: d(1_000),
          tipsReportedToEmployerCents: 0,
        })),
      },
    });
    const mappedTips = mapForm4137Fields(manyTips.input, manyTips.result);
    expect(mappedTips.divergence).toBeUndefined();
    expect(mappedTips.continuations?.length).toBe(1);
    expect(mappedTips.continuations?.[0]?.rows.length).toBe(2);
    const manyFirms = parseAndCalc({
      form8919: {
        employers: Array.from({ length: 6 }, (_, i) => ({
          employerName: `Firm ${i + 1}`,
          owner: "primary" as const,
          reasonCode: "G" as const,
          totalWagesCents: d(1_000),
        })),
      },
    });
    const mappedFirms = mapForm8919Fields(manyFirms.input, manyFirms.result);
    expect(mappedFirms.divergence).toBeUndefined();
    expect(mappedFirms.continuations?.length).toBe(1);
    expect(mappedFirms.continuations?.[0]?.rows.length).toBe(2);
  });

  it("omits both forms when the input omits them", async () => {
    const { input, result } = parseAndCalc({});
    expect(result.federal.form4137).toBeUndefined();
    expect(result.federal.form8919).toBeUndefined();
    const filled = await fillOfficialIrsForms(input, result, templatesFor("f1040", "f4137", "f8919"), { strict: true });
    expect(filled.attachedForms).not.toContain("f4137");
    expect(filled.attachedForms).not.toContain("f8919");
    expect(await readText(filled.forms.f1040!, FORM_1040_FIELDS.line1aWages)).toBe(fmt(d(50_000), "wholeDollar"));
    expect(await readText(filled.forms.f1040!, FORM_1040_FIELDS.line1zTotalWages)).toBe(fmt(d(50_000), "wholeDollar"));
  });
});

describe.skipIf(!HAS_ALL)("Forms 4137 and 8919 filer identity on MFJ returns", () => {
  const filerInput = {
    firstName: "Testa",
    lastName: "Syntheticson",
    ssn: "900123456",
    streetAddress: "100 Example Way",
    city: "Sacramento",
    state: "ca",
    zip: "95814",
    spouseFirstName: "Spouse",
    spouseLastName: "SpouseLast",
    spouseSsn: "900987654",
  };
  const identityField = "topmostSubform[0].Page1[0]";

  async function mergedPacket(prefixes: readonly string[]): Promise<Uint8Array> {
    const merged = await PDFDocument.create();
    for (const prefix of prefixes) {
      const key = prefix.replace(/_spouse$/u, "");
      const source = await PDFDocument.load(loadTemplate(key), { ignoreEncryption: true });
      await appendDocumentPages(merged, source, source.getPageIndices(), { flatten: false, fieldPrefix: prefix });
    }
    return merged.save();
  }

  async function filerDoc(prefixes: readonly string[], draft: Partial<TaxReturnInputDraft>): Promise<PDFDocument> {
    const parsed = parseFiler(filerInput);
    if (!parsed.ok || !parsed.filer) throw new Error("filer parse failed");
    const { input } = parseAndCalc({ filingStatus: "mfj", ...draft });
    const bytes = await applyFilerToFederalPacket(await mergedPacket(prefixes), parsed.filer, false, input);
    return PDFDocument.load(bytes, { ignoreEncryption: true });
  }

  function identity(doc: PDFDocument, prefix: string): { name: string; ssnDigits: string } {
    const form = doc.getForm();
    return {
      name: form.getTextField(`${prefix}.${identityField}.f1_1[0]`).getText() ?? "",
      ssnDigits: (form.getTextField(`${prefix}.${identityField}.f1_2[0]`).getText() ?? "").replace(/[^0-9]/g, ""),
    };
  }

  it("writes each owner identity on both MFJ copies without a joint name", async () => {
    const doc = await filerDoc(["f4137", "f4137_spouse", "f8919", "f8919_spouse"], {
      form4137: {
        employers: [
          { employerName: "Cafe", owner: "primary", cashTipsReceivedCents: d(1_000), tipsReportedToEmployerCents: 0 },
          { employerName: "Bistro", owner: "spouse", cashTipsReceivedCents: d(2_000), tipsReportedToEmployerCents: 0 },
        ],
      },
      form8919: {
        employers: [
          { employerName: "Firm P", owner: "primary", reasonCode: "G", totalWagesCents: d(3_000) },
          { employerName: "Firm S", owner: "spouse", reasonCode: "H", totalWagesCents: d(4_000) },
        ],
      },
    });
    for (const prefix of ["f4137", "f8919"] as const) {
      expect(identity(doc, prefix), prefix).toEqual({ name: "Testa Syntheticson", ssnDigits: "900123456" });
      expect(identity(doc, `${prefix}_spouse`), `${prefix}_spouse`).toEqual({ name: "Spouse SpouseLast", ssnDigits: "900987654" });
    }
  });

  it("writes the spouse identity on spouse-only MFJ Forms 4137 and 8919", async () => {
    const doc = await filerDoc(["f4137", "f8919"], {
      form4137: {
        employers: [{ employerName: "Bistro", owner: "spouse", cashTipsReceivedCents: d(2_000), tipsReportedToEmployerCents: 0 }],
      },
      form8919: { employers: [{ employerName: "Firm S", owner: "spouse", reasonCode: "H", totalWagesCents: d(4_000) }] },
    });
    for (const prefix of ["f4137", "f8919"] as const) {
      const actual = identity(doc, prefix);
      expect(actual, prefix).toEqual({ name: "Spouse SpouseLast", ssnDigits: "900987654" });
      expect(actual.name, prefix).not.toContain("&");
    }
  });
});

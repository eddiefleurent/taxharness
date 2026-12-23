import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument, PDFTextField } from "pdf-lib";
import { beforeAll, describe, expect, it } from "vitest";
import { computeQuarterlyEstimatedTax, FORM_1040ES_VOUCHER_FIELDS, splitQuarterlyCents } from "../../src/export/federal/f1040es-fields.js";
import {
  FORM_1040V_FIELDS,
  form1040VBalanceDueCents,
  mapForm1040VFields,
  type PaymentVoucherFiler,
} from "../../src/export/federal/f1040v-fields.js";
import { FORM_4868_FIELDS, form4868Amounts, mapForm4868Fields } from "../../src/export/federal/f4868-fields.js";
import {
  buildPaymentVouchersPacket,
  fillForm1040ESPdf,
  fillForm1040VPdf,
  fillForm4868Pdf,
  type PaymentVoucherTemplates,
} from "../../src/export/pdf/payment-vouchers.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");
const TEMPLATE_KEYS = ["f1040v", "f4868", "f1040es"] as const;
const HAS_TEMPLATES = TEMPLATE_KEYS.every((key) => existsSync(resolve(FORMS_DIR, `${key}.pdf`)));
const TEMPLATES_REQUIRED = process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1";

function loadTemplates(): PaymentVoucherTemplates {
  return {
    f1040v: new Uint8Array(readFileSync(resolve(FORMS_DIR, "f1040v.pdf"))),
    f4868: new Uint8Array(readFileSync(resolve(FORMS_DIR, "f4868.pdf"))),
    f1040es: new Uint8Array(readFileSync(resolve(FORMS_DIR, "f1040es.pdf"))),
  };
}

function parseCents(text: string | undefined): bigint {
  if (!text) return 0n;
  const neg = text.startsWith("-") || text.startsWith("(");
  const [whole = "0", frac = ""] = text.replace(/[-(),]/g, "").split(".");
  const cents = BigInt(whole) * 100n + BigInt(`${frac}00`.slice(0, 2));
  return neg ? -cents : cents;
}

const FILER: PaymentVoucherFiler = {
  firstName: "Ada",
  middleInitial: "L",
  lastName: "Byron",
  spouseFirstName: "Grace",
  spouseLastName: "Hopper",
  ssn: "123-45-6789",
  spouseSsn: "987-65-4321",
  address: "1 Main St",
  city: "Springfield",
  state: "IL",
  zipCode: "62701",
};

function makeInput(withholdingCents: number, filingStatus: "single" | "mfj" = "mfj"): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 200_000_00, box2FedWithheldCents: withholdingCents }],
  };
}

async function readFields(bytes: Uint8Array) {
  const doc = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  const form = doc.getForm();
  return {
    doc,
    text: (name: string) => form.getTextField(name).getText() ?? "",
    cents: (name: string) => parseCents(form.getTextField(name).getText()),
  };
}

describe.skipIf(!HAS_TEMPLATES && !TEMPLATES_REQUIRED)("payment, extension and quarterly estimated tax vouchers", () => {
  let templates: PaymentVoucherTemplates;
  beforeAll(() => {
    templates = loadTemplates();
  });
  const owesInput = makeInput(0);
  const owesResult = calculateReturn(owesInput);
  const refundResult = calculateReturn(makeInput(200_000_00));

  it("pins the real IRS templates and every mapped field name exists as a text field", async () => {
    const v = await PDFDocument.load(templates.f1040v!, { parseSpeed: ParseSpeeds.Fastest });
    const e4868 = await PDFDocument.load(templates.f4868!, { parseSpeed: ParseSpeeds.Fastest });
    const es = await PDFDocument.load(templates.f1040es!, { parseSpeed: ParseSpeeds.Fastest });
    expect(v.getTitle()).toBe("2025 Form 1040-V");
    expect(e4868.getTitle()).toBe("2025 Form 4868");
    expect(es.getTitle()).toBe("2026 Form 1040-ES");
    expect(v.getForm().getFields()).toHaveLength(15);
    expect(e4868.getForm().getFields()).toHaveLength(17);
    expect(es.getForm().getFields()).toHaveLength(118);
    const expectTextFields = (doc: PDFDocument, names: string[]) => {
      const byName = new Map(
        doc
          .getForm()
          .getFields()
          .map((f) => [f.getName(), f]),
      );
      for (const name of names) expect(byName.get(name), name).toBeInstanceOf(PDFTextField);
    };
    expectTextFields(v, Object.values(FORM_1040V_FIELDS));
    expectTextFields(e4868, Object.values(FORM_4868_FIELDS));
    expectTextFields(
      es,
      FORM_1040ES_VOUCHER_FIELDS.flatMap((fields) => Object.values(fields)),
    );
  });

  it("fills Form 1040-V with the exact balance due and filer identity, as a single voucher page", async () => {
    const balance = form1040VBalanceDueCents(owesResult);
    expect(balance).toBeGreaterThan(0);
    expect(balance).toBe(Math.max(0, -owesResult.federal.refundOrOwedCents));
    const filled = await fillForm1040VPdf(owesResult, templates.f1040v!, FILER);
    expect(filled).not.toBeNull();
    const { doc, text, cents } = await readFields(filled!.pdf);
    expect(doc.getPageCount()).toBe(1);
    expect(cents(FORM_1040V_FIELDS.amount)).toBe(BigInt(balance));
    expect(text(FORM_1040V_FIELDS.ssn)).toBe(FILER.ssn);
    expect(text(FORM_1040V_FIELDS.spouseSsn)).toBe(FILER.spouseSsn);
    expect(text(FORM_1040V_FIELDS.firstName)).toBe("Ada L");
    expect(text(FORM_1040V_FIELDS.lastName)).toBe("Byron");
    expect(text(FORM_1040V_FIELDS.spouseFirstName)).toBe("Grace");
    expect(text(FORM_1040V_FIELDS.spouseLastName)).toBe("Hopper");
    expect(text(FORM_1040V_FIELDS.address)).toBe("1 Main St");
    expect(text(FORM_1040V_FIELDS.city)).toBe("Springfield");
    expect(text(FORM_1040V_FIELDS.state)).toBe("IL");
    expect(text(FORM_1040V_FIELDS.zipCode)).toBe("62701");

    const singleFilled = await fillForm1040VPdf(calculateReturn(makeInput(0, "single")), templates.f1040v!, FILER);
    expect((await readFields(singleFilled!.pdf)).text(FORM_1040V_FIELDS.spouseSsn)).toBe("");

    const anonymous = await fillForm1040VPdf(owesResult, templates.f1040v!);
    const blank = await readFields(anonymous!.pdf);
    expect(blank.cents(FORM_1040V_FIELDS.amount)).toBe(BigInt(balance));
    expect(blank.text(FORM_1040V_FIELDS.ssn)).toBe("");
    expect(blank.text(FORM_1040V_FIELDS.lastName)).toBe("");
  });

  it("skips Form 1040-V entirely for a refund return", async () => {
    expect(form1040VBalanceDueCents(refundResult)).toBe(0);
    expect(mapForm1040VFields(refundResult, FILER)).toBeNull();
    expect(await fillForm1040VPdf(refundResult, templates.f1040v!, FILER)).toBeNull();
    const packet = await buildPaymentVouchersPacket(
      refundResult.federal.taxYear === 2025 ? makeInput(200_000_00) : undefined,
      refundResult,
      templates,
      { filer: FILER, includeForm4868: false, includeForm1040ES: false },
    );
    expect(packet.generatedForms).not.toContain("f1040v");
    expect(packet.forms.f1040v).toBeUndefined();
    expect(packet.balanceDueCents).toBe(0);
  });

  it("fills Form 4868 lines 4-7 with the balance-due default and a custom amount paying", async () => {
    const amounts = form4868Amounts(owesResult);
    expect(amounts.line4Cents).toBe(owesResult.federal.totalTaxCents);
    expect(amounts.line5Cents).toBe(owesResult.federal.totalPaymentsCents);
    expect(amounts.line6Cents).toBe(Math.max(0, amounts.line4Cents - amounts.line5Cents));
    expect(amounts.line7Cents).toBe(amounts.line6Cents);

    const filled = await fillForm4868Pdf(owesResult, templates.f4868!, FILER);
    const { doc, text, cents } = await readFields(filled.pdf);
    expect(doc.getPageCount()).toBe(1);
    expect(cents(FORM_4868_FIELDS.line4EstimateTotalTax)).toBe(BigInt(amounts.line4Cents));
    expect(cents(FORM_4868_FIELDS.line5TotalPayments)).toBe(BigInt(amounts.line5Cents));
    expect(cents(FORM_4868_FIELDS.line6BalanceDue)).toBe(BigInt(amounts.line6Cents));
    expect(cents(FORM_4868_FIELDS.line7AmountPaying)).toBe(BigInt(amounts.line6Cents));
    expect(text(FORM_4868_FIELDS.name)).toContain("Ada L Byron");
    expect(text(FORM_4868_FIELDS.ssn)).toBe(FILER.ssn);
    expect(text(FORM_4868_FIELDS.spouseSsn)).toBe(FILER.spouseSsn);
    expect(text(FORM_4868_FIELDS.zipCode)).toBe("62701");

    const custom = await fillForm4868Pdf(owesResult, templates.f4868!, undefined, { amountPayingCents: 123_45 });
    const customRead = await readFields(custom.pdf);
    expect(customRead.cents(FORM_4868_FIELDS.line7AmountPaying)).toBe(12345n);
    expect(customRead.cents(FORM_4868_FIELDS.line6BalanceDue)).toBe(BigInt(amounts.line6Cents));
    expect(customRead.text(FORM_4868_FIELDS.name)).toBe("");
    expect(
      parseCents(mapForm4868Fields(owesResult, undefined, { amountPayingCents: 123_45 }).text[FORM_4868_FIELDS.line7AmountPaying]),
    ).toBe(12345n);
  });

  it("applies the 100% and 110% prior-year safe harbor, with the MFS threshold", () => {
    const at100 = computeQuarterlyEstimatedTax(owesResult, {
      priorYearFederalTaxCents: 10_000_00,
      priorYearAgiCents: 150_000_00,
      expectedWithholdingCents: 0,
    });
    expect(at100.safeHarbor.highIncomeThresholdApplies).toBe(false);
    expect(at100.priorYearRequiredAnnualPaymentCents).toBe(10_000_00);
    expect(at100.requiredAnnualPaymentCents).toBe(10_000_00);

    const at110Single = computeQuarterlyEstimatedTax(owesResult, {
      priorYearFederalTaxCents: 10_000_00,
      priorYearAgiCents: 150_000_01,
      expectedWithholdingCents: 0,
    });
    expect(at110Single.safeHarbor.highIncomeThresholdApplies).toBe(true);
    expect(at110Single.priorYearRequiredAnnualPaymentCents).toBe(11_000_00);
    expect(at110Single.requiredAnnualPaymentCents).toBe(11_000_00);

    const at100Mfs = computeQuarterlyEstimatedTax(owesResult, {
      priorYearFederalTaxCents: 10_000_00,
      priorYearAgiCents: 75_000_00,
      filingStatus: "mfs",
      expectedWithholdingCents: 0,
    });
    expect(at100Mfs.priorYearRequiredAnnualPaymentCents).toBe(10_000_00);

    const at110Mfs = computeQuarterlyEstimatedTax(owesResult, {
      priorYearFederalTaxCents: 10_000_00,
      priorYearAgiCents: 75_000_01,
      filingStatus: "mfs",
      expectedWithholdingCents: 0,
    });
    expect(at110Mfs.priorYearRequiredAnnualPaymentCents).toBe(11_000_00);
  });

  it("splits quarterly estimates so the four vouchers always sum to the total, remainder to Q1", () => {
    for (const total of [100_000, 100_001, 100_002, 100_003, 123_457, 999_999, 4_000_001]) {
      const quarters = splitQuarterlyCents(total);
      expect(quarters.reduce((sum, q) => sum + q, 0)).toBe(total);
      expect(quarters[1]).toBe(quarters[2]);
      expect(quarters[2]).toBe(quarters[3]);
      expect(quarters[0]! - quarters[1]!).toBeGreaterThanOrEqual(0);
      expect(quarters[0]! - quarters[1]!).toBeLessThanOrEqual(3);
    }
    const estimate = computeQuarterlyEstimatedTax(owesResult, {
      priorYearFederalTaxCents: 10_000_01,
      priorYearAgiCents: 100_000_00,
      expectedWithholdingCents: 0,
    });
    expect(estimate.totalEstimatedTaxCents).toBe(10_000_01);
    expect(estimate.quarterlyAmountsCents.reduce((sum, q) => sum + q, 0)).toBe(estimate.totalEstimatedTaxCents);
    expect(estimate.dueDates).toEqual(["2026-04-15", "2026-06-15", "2026-09-15", "2027-01-15"]);
  });

  it("fills all four Form 1040-ES vouchers on the extracted voucher pages and skips under $1,000", async () => {
    const options = { priorYearFederalTaxCents: 10_000_01, priorYearAgiCents: 100_000_00, expectedWithholdingCents: 0 };
    const estimate = computeQuarterlyEstimatedTax(owesResult, options);
    expect(estimate.thresholdMet).toBe(true);
    const filled = await fillForm1040ESPdf(owesResult, templates.f1040es!, FILER, options);
    expect(filled).not.toBeNull();
    const { doc, text, cents } = await readFields(filled!.pdf);
    expect(doc.getPageCount()).toBe(2);
    for (let i = 0; i < 4; i++) {
      const fields = FORM_1040ES_VOUCHER_FIELDS[i]!;
      expect(cents(fields.amount), `Q${i + 1}`).toBe(BigInt(estimate.quarterlyAmountsCents[i]!));
      expect(text(fields.firstName)).toBe("Ada L");
      expect(text(fields.lastName)).toBe("Byron");
      expect(text(fields.ssn)).toBe(FILER.ssn);
      expect(text(fields.spouseSsn)).toBe(FILER.spouseSsn);
      expect(text(fields.city)).toBe("Springfield");
      expect(text(fields.zipCode)).toBe("62701");
    }

    const line14aUnderBut14bOver = computeQuarterlyEstimatedTax(owesResult, {
      priorYearFederalTaxCents: 50_000,
      priorYearAgiCents: 100_000_00,
      expectedWithholdingCents: 0,
    });
    expect(line14aUnderBut14bOver.totalEstimatedTaxCents).toBe(50_000);
    expect(line14aUnderBut14bOver.thresholdMet).toBe(true);
    expect(line14aUnderBut14bOver.quarterlyAmountsCents).toEqual([12_500, 12_500, 12_500, 12_500]);

    const under14b = computeQuarterlyEstimatedTax(owesResult, {
      ...options,
      expectedWithholdingCents: estimate.currentYearTaxCents - 99_999,
    });
    expect(under14b.thresholdMet).toBe(false);
    expect(
      await fillForm1040ESPdf(owesResult, templates.f1040es!, FILER, {
        ...options,
        expectedWithholdingCents: estimate.currentYearTaxCents - 99_999,
      }),
    ).toBeNull();

    expect(() => computeQuarterlyEstimatedTax(owesResult, { priorYearFederalTaxCents: 10_000_00 })).toThrow();

    const flattenedPacket = await buildPaymentVouchersPacket(owesInput, owesResult, templates, { filer: FILER, flatten: true, ...options });
    const flatV = await PDFDocument.load(flattenedPacket.forms.f1040v!);
    const flat4868 = await PDFDocument.load(flattenedPacket.forms.f4868!);
    const flatEs = await PDFDocument.load(flattenedPacket.forms.f1040es!);
    expect(flatV.getPageCount()).toBe(1);
    expect(flat4868.getPageCount()).toBe(1);
    expect(flatEs.getPageCount()).toBe(2);
    expect(flatV.getForm().getFields()).toHaveLength(0);
    expect(flat4868.getForm().getFields()).toHaveLength(0);
    expect(flatEs.getForm().getFields()).toHaveLength(0);

    const anonymous = await fillForm1040ESPdf(owesResult, templates.f1040es!, undefined, options);
    const blank = await readFields(anonymous!.pdf);
    expect(blank.text(FORM_1040ES_VOUCHER_FIELDS[0]!.ssn)).toBe("");
    expect(blank.cents(FORM_1040ES_VOUCHER_FIELDS[0]!.amount)).toBe(BigInt(estimate.quarterlyAmountsCents[0]!));
  });

  it("builds the full packet with metadata and warns when a needed template is missing", async () => {
    const packet = await buildPaymentVouchersPacket(owesInput, owesResult, templates, {
      filer: FILER,
      priorYearFederalTaxCents: 10_000_01,
      priorYearAgiCents: 100_000_00,
      expectedWithholdingCents: 0,
      amountPayingCents: 500_00,
    });
    expect(packet.generatedForms).toEqual(["f1040v", "f4868", "f1040es"]);
    expect(packet.forms.f1040v).toBeInstanceOf(Uint8Array);
    expect(packet.forms.f4868).toBeInstanceOf(Uint8Array);
    expect(packet.forms.f1040es).toBeInstanceOf(Uint8Array);
    expect(packet.fieldCounts.f1040v).toBeGreaterThan(1);
    expect(packet.balanceDueCents).toBeGreaterThan(0);
    expect(packet.form4868.line7Cents).toBe(500_00);
    expect(packet.totalEstimatedTaxCents).toBe(10_000_01);
    expect(packet.quarterlyAmountsCents.reduce((sum, q) => sum + q, 0)).toBe(packet.totalEstimatedTaxCents);
    expect(packet.dueDates).toEqual(["2026-04-15", "2026-06-15", "2026-09-15", "2027-01-15"]);
    expect(packet.safeHarbor.requiredAnnualPaymentCents).toBe(10_000_01);
    expect(packet.warnings.filter((w) => /missing AcroForm|expected PDF/.test(w))).toEqual([]);

    const missing = await buildPaymentVouchersPacket(
      owesInput,
      owesResult,
      {},
      { priorYearFederalTaxCents: 10_000_01, priorYearAgiCents: 100_000_00, expectedWithholdingCents: 0 },
    );
    expect(missing.generatedForms).toEqual([]);
    expect(missing.warnings).toContain("Form 1040-V template not provided; skipped.");
    expect(missing.warnings).toContain("Form 4868 template not provided; skipped.");
    expect(missing.warnings).toContain("Form 1040-ES template not provided; skipped.");
  });
});

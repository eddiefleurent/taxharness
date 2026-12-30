import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { SCHEDULE_C_FIELDS as C, mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { renderFullFilingPacketPdf } from "../../src/export/filing-packet-service.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { pdfPages } from "../helpers/pdf-pages.js";

const base: TaxReturnInputDraft = {
  taxYear: 2025,
  filingStatus: "single",
  state: "none",
  roundingMode: "wholeDollar",
  federalDependentCredits: { dependents: [] },
  form2210: { letIrsCalculatePenalty: true },
};

const client = { id: "nec", payer: "Sample Client", box1NonemployeeCompensationCents: 11_500_000 };
const business = {
  businessName: "Jordan Rivera UX Consulting",
  businessCode: "541430",
  grossReceiptsCents: 0,
  officeExpenseCents: 350_000,
  suppliesCents: 200_000,
  travelCents: 300_000,
};

async function packet(input: TaxReturnInputDraft) {
  const outputDir = await mkdtemp(join(tmpdir(), "schedule-packet-"));
  try {
    const response = await dispatchLocalFilingPacket({ input, outputDir });
    const payload: { error?: string; warnings?: string[]; attachedForms: string[] } = JSON.parse(String(response.content[0]?.text));
    expect(response.isError, payload.error).not.toBe(true);
    const pdf = await PDFDocument.load(await readFile(join(outputDir, "01-federal-1040-packet.pdf")));
    const cover = (await pdfPages(join(outputDir, "00-cover-checklist.pdf")))
      .flat()
      .map((item) => item.str)
      .join(" ");
    return { payload, pdf, cover };
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

describe("Schedule C receipts and expenses by owner", () => {
  test("prints one itemized Schedule C and the same business totals in the filing plan", async () => {
    const input = {
      ...base,
      scheduleCBusinesses: [business],
      form1099Necs: [client],
      homeOffice: { method: "simplified" as const, squareFeet: 200, totalHomeSquareFeet: 1000 },
    };
    const { pdf, payload } = await packet(input);
    expect(payload.attachedForms).toContain("f1040sc");
    expect(payload.warnings?.join(" ")).toContain("Schedule C");
    expect(payload.warnings?.join(" ")).not.toContain("Schedule B");
    const form = pdf.getForm();
    const copies = form.getFields().filter((field) => field.getName().startsWith("f1040sc") && field.getName().endsWith(C.line31NetProfit));
    expect(copies).toHaveLength(1);
    const value = (field: string) => form.getTextField(`f1040sc.${field}`).getText();
    expect(value(C.lineCBusinessName)).toBe(business.businessName);
    expect(value(C.lineBBusinessCode)).toBe("541430");
    expect(value(C.line1GrossReceipts)).toBe("115,000");
    expect(value(C.line18OfficeExpense)).toBe("3,500");
    expect(value(C.line22Supplies)).toBe("2,000");
    expect(value(C.line24aTravel)).toBe("3,000");
    expect(value(C.line28TotalExpenses)).toBe("8,500");
    expect(value(C.line29TentativeProfit)).toBe("106,500");
    expect(value(C.line30aTotalSqFt)).toBe("1000");
    expect(value(C.line30bBusinessSqFt)).toBe("200");
    expect(value(C.line30HomeOffice)).toBe("1,000");
    expect(value(C.line31NetProfit)).toBe("105,500");
    const section = buildFilingPlan(input, calculateReturn(input)).sections.find((item) => item.id === "self_employment");
    expect(section?.items.filter((item) => item.label.startsWith("Schedule C"))).toMatchObject([
      { label: "Schedule C business #1 (primary) Gross receipts", amountCents: 11_500_000 },
      { label: "Schedule C business #1 (primary) Net profit", amountCents: 10_550_000 },
      { label: "Schedule C net profit", amountCents: 10_550_000 },
    ]);
  });

  it("matches direct receipts across owners, split NEC payments, structured expenses and rounding modes", () => {
    fc.assert(
      fc.property(fc.boolean(), fc.boolean(), fc.integer({ min: 1_000_000, max: 11_499_999 }), (joint, whole, first) => {
        const owner = joint ? ("spouse" as const) : ("primary" as const);
        const common: TaxReturnInputDraft = {
          ...base,
          filingStatus: joint ? "mfj" : "single",
          roundingMode: whole ? "wholeDollar" : "cents",
          homeOffice: { owner, method: "simplified", squareFeet: 200, totalHomeSquareFeet: 1000 },
        };
        const biz = { ...business, owner, grossMealsCents: 20_000 };
        const other = joint ? [{ owner: "primary" as const, grossReceiptsCents: 320_000 }] : [];
        const direct = TaxReturnInputSchema.parse({
          ...common,
          scheduleCBusinesses: [...other, { ...biz, grossReceiptsCents: 11_500_000 }],
        });
        const paired = TaxReturnInputSchema.parse({
          ...common,
          scheduleCBusinesses: [...other, biz],
          form1099Necs: [
            { ...client, owner, box1NonemployeeCompensationCents: first },
            { ...client, owner, id: "other", payer: "Second client", box1NonemployeeCompensationCents: 11_500_000 - first },
          ],
        });
        expect(mapScheduleCFields(paired, calculateReturn(paired))).toEqual(mapScheduleCFields(direct, calculateReturn(direct)));
      }),
      { numRuns: 16 },
    );
  });

  it("keeps independent manual income on a separate copy when NEC receipts are paired", () => {
    const input = TaxReturnInputSchema.parse({
      ...base,
      scheduleCNetProfitCents: 200_000,
      scheduleCBusinesses: [business],
      form1099Necs: [client],
    });
    const fields = mapScheduleCFields(input, calculateReturn(input));
    expect(fields.text[C.line1GrossReceipts]).toBe("2,000");
    expect(fields.extraCopies).toHaveLength(1);
    expect(fields.extraCopies?.[0]?.values.text[C.line1GrossReceipts]).toBe("115,000");
    expect(fields.extraCopies?.[0]?.values.text[C.line31NetProfit]).toBe("106,500");
    expect(fields.divergence).toBeUndefined();
  });

  it.each(
    [
      [{ ...business, grossReceiptsCents: 200_000 }],
      [{ ...business, statutoryEmployee: true }],
      [{ ...business, isTraderBusiness: true }],
      [business, { ...business, businessName: "Other" }],
    ].map((businesses) => ({ businesses })),
  )("keeps ineligible or ambiguous receipts separate for $businesses", ({ businesses }) => {
    const input = TaxReturnInputSchema.parse({ ...base, scheduleCBusinesses: businesses, form1099Necs: [client] });
    const fields = mapScheduleCFields(input, calculateReturn(input));
    expect(fields.text[C.line1GrossReceipts]).toBe("115,000");
    expect(fields.extraCopies).toHaveLength(businesses.length);
    expect(fields.extraCopies?.[0]?.values.text[C.lineCBusinessName]).toBe(business.businessName);
  });
});

describe("Schedule B packet contents", () => {
  test("omits Schedule B and its identity steps on a W-2-only return", async () => {
    const { pdf, payload, cover } = await packet({
      ...base,
      w2s: [{ id: "w", owner: "primary", employer: "Sample", box1WagesCents: 8_500_000, box2FedWithheldCents: 1_000_000 }],
      form1099Ints: [],
      form1099Divs: [],
    });
    expect(payload.attachedForms).not.toContain("f1040sb");
    expect(JSON.stringify(payload)).not.toContain("Schedule B");
    expect(
      pdf
        .getForm()
        .getFields()
        .some((field) => field.getName().startsWith("f1040sb.")),
    ).toBe(false);
    expect(cover).toContain("Form 1040");
    expect(cover).not.toContain("Schedule B");
  });

  test("requests the Schedule B template only when a return uses it", async () => {
    const requested: string[] = [];
    const loaders = {
      loadIrsTemplate: async (key: string) => {
        requested.push(key);
        return key === "f1040sb" ? undefined : readFile(`assets/forms/2025/${key}.pdf`);
      },
      loadStateTemplate: async () => undefined,
    };
    const simple = await renderFullFilingPacketPdf(TaxReturnInputSchema.parse(base), loaders);
    expect(simple.ok).toBe(true);
    expect(requested).not.toContain("f1040sb");
    const withInterest = TaxReturnInputSchema.parse({ ...base, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 250_000 }] });
    expect(await renderFullFilingPacketPdf(withInterest, loaders)).toMatchObject({
      ok: false,
      code: "irs_template_unavailable",
      missingTemplates: ["f1040sb"],
    });
  });

  test("retains Schedule B for interest, dividends and Part III disclosures", async () => {
    for (const source of [
      { form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 150_100 }] },
      { form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: 150_100 }] },
      { foreignAssets: { assets: [{ id: "account", countryCode: "CH", maxValueCents: 100 }] } },
      { foreignAssets: { assets: [], foreignTrustGrantorOrDistribution: true } },
    ]) {
      const { pdf, payload, cover } = await packet({ ...base, ...source });
      expect(payload.attachedForms).toContain("f1040sb");
      expect(
        pdf
          .getForm()
          .getFields()
          .some((field) => field.getName().startsWith("f1040sb.")),
      ).toBe(true);
      expect(cover).toContain("Schedule B");
    }
  });
});

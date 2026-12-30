import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect } from "vitest";
import { SCHEDULE_C_FIELDS as C, mapScheduleCFields } from "../../src/export/federal/f1040sc-fields.js";
import { SCHEDULE_C_FIELDS_2026 as C2026 } from "../../src/export/federal/f1040sc-fields-2026.js";
import { FORM_8995_FIELDS, form8995TradeRowFields } from "../../src/export/federal/f8995-fields.js";
import { form8995aPartOneRowFields } from "../../src/export/federal/f8995a-fields.js";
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

async function packet(input: TaxReturnInputDraft) {
  const outputDir = await mkdtemp(join(tmpdir(), "federal-polish-"));
  try {
    const response = await dispatchLocalFilingPacket({ input, outputDir });
    const payload: { error?: string; warnings?: string[]; attachedForms: string[] } = JSON.parse(String(response.content[0]?.text));
    expect(response.isError, payload.error).not.toBe(true);
    const pdf = await PDFDocument.load(await readFile(join(outputDir, "01-federal-1040-packet.pdf")));
    const cover = (await pdfPages(join(outputDir, "00-cover-checklist.pdf")))
      .flat()
      .map((item) => item.str)
      .join(" ");
    return { payload, form: pdf.getForm(), cover };
  } finally {
    await rm(outputDir, { recursive: true, force: true });
  }
}

const textOf = (form: PDFForm, key: string, field: string) => form.getTextField(`${key}.${field}`).getText() ?? "";
const checkedOn = (form: PDFForm, key: string, field: string) => form.getCheckBox(`${key}.${field}`).isChecked();
const names = fc.constantFrom("Maya Patel Data Consulting", "Jordan Rivera UX", "Okafor & Sons Surveying");
const nearThreshold = fc.oneof(fc.constantFrom(1, 850, 1_500, 1_501), fc.integer({ min: 1, max: 4_000 })).map((dollars) => dollars * 100);

describe("Form 8995 and 8995-A Line 1(a) business name", () => {
  test("prints the sole Schedule C business name on whichever QBI form is attached", async () => {
    await fc.assert(
      fc.asyncProperty(names, fc.boolean(), async (businessName, aboveThreshold) => {
        const { form, payload } = await packet({
          ...base,
          scheduleCBusinesses: [{ businessName, grossReceiptsCents: aboveThreshold ? 40_000_000 : 8_000_000 }],
          ...(aboveThreshold && { qbiW2WagesCents: 10_000_000 }),
        });
        const key = aboveThreshold ? "f8995a" : "f8995";
        expect(payload.attachedForms).toContain(key);
        const field = aboveThreshold ? form8995aPartOneRowFields(0).name : form8995TradeRowFields(0).name;
        expect(textOf(form, key, field)).toBe(businessName);
      }),
      { numRuns: 6 },
    );
  });

  test("keeps the generic label when the QBI total is not one named business", async () => {
    await fc.assert(
      fc.asyncProperty(names, fc.constantFrom("unnamed", "two businesses", "extra manual profit"), async (businessName, shape) => {
        const named = { businessName, grossReceiptsCents: 4_000_000 };
        const { form } = await packet({
          ...base,
          scheduleCBusinesses:
            shape === "unnamed"
              ? [{ grossReceiptsCents: 4_000_000 }]
              : shape === "two businesses"
                ? [named, { businessName: "Second venture", grossReceiptsCents: 2_000_000 }]
                : [named],
          ...(shape === "extra manual profit" && {
            scheduleCNetProfitCents: 500_000,
            reviewedWarnings: ["SCHEDULE_C_BUSINESSES_AND_SCALAR_COMBINED"],
          }),
        });
        expect(textOf(form, "f8995", form8995TradeRowFields(0).name)).toBe("Schedule C business");
        expect(textOf(form, "f8995", FORM_8995_FIELDS.line2TotalQbi)).not.toBe("");
      }),
      { numRuns: 6 },
    );
  });
});

describe("Schedule B attachment threshold", () => {
  test("attaches Schedule B only past $1,500 or with a foreign account, and the checklist agrees", async () => {
    await fc.assert(
      fc.asyncProperty(nearThreshold, nearThreshold, fc.boolean(), async (interestCents, dividendCents, foreign) => {
        const input: TaxReturnInputDraft = {
          ...base,
          form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: interestCents }],
          form1099Divs: [{ id: "d", payer: "Fund", box1aOrdinaryDividendsCents: dividendCents }],
          ...(foreign && { foreignAssets: { assets: [{ id: "account", countryCode: "CH", maxValueCents: 100 }] } }),
        };
        const expected = interestCents > 150_000 || dividendCents > 150_000 || foreign;
        const { payload, form, cover } = await packet(input);
        expect(payload.attachedForms.includes("f1040sb")).toBe(expected);
        expect(form.getFields().some((field) => field.getName().startsWith("f1040sb."))).toBe(expected);
        expect(cover.includes("Schedule B")).toBe(expected);
        const planned = JSON.stringify(buildFilingPlan(input, calculateReturn(input))).includes("Schedule B");
        expect(planned).toBe(expected);
      }),
      { numRuns: 10, examples: [[85_000, 100, false]] },
    );
  });
});

describe("Schedule C business details manual step", () => {
  const optional = <T>(value: T) => fc.option(fc.constant(value), { nil: undefined });

  test("names exactly the header lines that are blank on the printed Schedule C", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({
          principalBusiness: optional("Data consulting"),
          businessCode: optional("541510"),
          businessName: optional("Maya Patel Data Consulting"),
          ein: optional("12-3456789"),
          businessAddress: optional("1 Main St"),
          businessCityStateZip: optional("Austin, TX 78701"),
          requiredToFile1099: fc.option(fc.boolean(), { nil: undefined }),
          filed1099: fc.option(fc.boolean(), { nil: undefined }),
        }),
        async (details) => {
          const { form, payload } = await packet({ ...base, scheduleCBusinesses: [{ ...details, grossReceiptsCents: 5_000_000 }] });
          const message = payload.warnings?.find((warning) => warning.includes("Schedule C") && warning.includes("before filing")) ?? "";
          const blank = (field: string) => textOf(form, "f1040sc", field) === "";
          const unchecked = (field: string) => !checkedOn(form, "f1040sc", field);
          const gaps: Record<string, boolean> = {
            "line A": blank(C.lineAPrincipalBusiness),
            "line B": blank(C.lineBBusinessCode),
            "line C": blank(C.lineCBusinessName),
            "line D": blank(C.lineDEin),
            "line E": blank(C.lineEAddress) || blank(C.lineECityStateZip),
            "line I": unchecked(C.lineI1099Yes) && unchecked(C.lineI1099No),
            "line J": !unchecked(C.lineI1099Yes) && unchecked(C.lineJ1099Yes) && unchecked(C.lineJ1099No),
          };
          for (const [line, isBlank] of Object.entries(gaps)) expect(message.includes(`(${line})`), line).toBe(isBlank);
          expect(message).not.toMatch(/lines? [FG]\b/);
        },
      ),
      {
        numRuns: 12,
        examples: [
          [
            {
              principalBusiness: "Data consulting",
              businessCode: "541510",
              businessName: "Maya Patel Data Consulting",
              ein: "12-3456789",
              businessAddress: "1 Main St",
              businessCityStateZip: "Austin, TX 78701",
              requiredToFile1099: false,
              filed1099: undefined,
            },
          ],
        ],
      },
    );
  });

  test("requires city, state, and ZIP boxes on the 2026 Schedule C line E", () => {
    const details = {
      principalBusiness: "Data consulting",
      businessCode: "541510",
      businessName: "Maya Patel Data Consulting",
      ein: "12-3456789",
      businessAddress: "1 Main St",
      requiredToFile1099: false,
    };
    const mapped = (businessCityStateZip: string) => {
      const input = TaxReturnInputSchema.parse({
        ...base,
        taxYear: 2026,
        scheduleCBusinesses: [{ ...details, businessCityStateZip, grossReceiptsCents: 5_000_000 }],
      });
      return mapScheduleCFields(input, calculateReturn(input));
    };
    const complete = mapped("Austin, TX 78701");
    expect(complete.text[C2026.lineEState]).toBe("TX");
    expect(complete.text[C2026.lineEZip]).toBe("78701");
    expect(complete.manualSteps?.some((step) => step.message.includes("(line E)"))).toBe(false);
    const spelled = mapped("Austin, Texas 78701");
    expect(spelled.text[C2026.lineEAddress]).toBe("1 Main St");
    expect(spelled.text[C2026.lineEState]).toBeUndefined();
    expect(spelled.text[C2026.lineEZip]).toBeUndefined();
    expect(spelled.manualSteps?.some((step) => step.message.includes("(line E)"))).toBe(true);
  });
});

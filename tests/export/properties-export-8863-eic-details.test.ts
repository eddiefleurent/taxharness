import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { expect, it, type TestContext } from "vitest";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/acroform-filler.js";
import { mapScheduleEicFields } from "../../src/export/federal/f1040sei-fields.js";
import { mapForm8863Fields } from "../../src/export/federal/f8863-fields.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const REQUIRED_TEMPLATES = ["f1040", "f1040sei", "f8863"] as const;

function loadTemplatesOrSkip(ctx: TestContext): OfficialIrsTemplates {
  const dir = resolve(process.cwd(), "assets/forms/2025");
  if (!REQUIRED_TEMPLATES.every((name) => existsSync(resolve(dir, `${name}.pdf`)))) {
    if (process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES === "1") {
      throw new Error("Missing assets/forms/2025/*.pdf; run make fetch-forms");
    }
    ctx.skip("Missing assets/forms/2025/*.pdf; run make fetch-forms");
  }
  return Object.fromEntries(REQUIRED_TEMPLATES.map((name) => [name, readFileSync(resolve(dir, `${name}.pdf`))])) as OfficialIrsTemplates;
}

it("fills student and each qualifying child on real templates and retains warnings for missing details", async (ctx) => {
  const templates = loadTemplatesOrSkip(ctx);
  const student = {
    id: "s",
    creditType: "aotc",
    qualifiedExpensesCents: 400000,
    details: {
      name: "Sample Student",
      ssn: "111-22-3333",
      institution: "Sample College",
      address: "1 College Road",
      ein: "12-3456789",
      noSecondInstitution: true,
      received1098T: true,
      prior1098TBox7: false,
      fourPriorYears: false,
      halfTime: true,
      completedFourYears: false,
      felony: false,
    },
  };
  const child = {
    firstName: "Sample",
    lastName: "Child",
    ssn: "111-22-3333",
    birthYear: 2015,
    relationship: "daughter",
    monthsInUs: 12,
    youngerChild: true,
    qualifyingForEic: true,
  };
  for (const count of [1, 2, 3]) {
    for (const complete of [true, false]) {
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        w2s: [{ id: "w", employer: "Example", owner: "primary", box1WagesCents: 3000000, box2FedWithheldCents: 0 }],
        earnedIncomeCredit: { qualifyingChildrenCount: count },
        federalDependentCredits: {
          dependents: Array.from({ length: count }, (_, i) => ({
            eicDetails: { ...child, firstName: `Child${i + 1}`, ...(complete || i !== count - 1 ? {} : { relationship: "" }) },
          })),
        },
        form8863: { students: [{ ...student, details: { ...student.details, ...(complete ? {} : { address: "" }) } }] },
      });
      const filled = await fillOfficialIrsForms(input, calculateReturn(input), templates);
      const codes = filled.manualSteps.map((step) => step.code);
      expect(codes.includes("FORM_8863_DETAILS")).toBe(!complete);
      expect(codes.includes("SCHEDULE_EIC_CHILD_DETAILS")).toBe(!complete);
      expect(filled.warnings.filter((warning) => warning.includes("missing AcroForm"))).toEqual([]);
      const education = (await PDFDocument.load(filled.forms.f8863!, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      expect(education.getTextField("topmostSubform[0].Page2[0].f2-5[0]").getText()).toBe("Sample Student");
      expect(education.getTextField("topmostSubform[0].Page2[0].f2_34[0]").getText()).toBe("2,500");
      const eic = (await PDFDocument.load(filled.forms.f1040sei!, { parseSpeed: ParseSpeeds.Fastest })).getForm();
      for (let i = 0; i < count; i++)
        expect(eic.getTextField(`topmostSubform[0].Page1[0].f1_0${3 + i}[0]`).getText()).toBe(`Child${i + 1} Child`);
    }
  }
}, 20_000);

it("never clears the child detail warning when an applicable child is incomplete", () => {
  runProperty({
    name: "EIC incomplete child",
    runs: 60,
    baseSeed: 1040,
    generate: (rng) => ({
      count: rng.int(1, 3),
      missing: rng.pick(["firstName", "lastName", "ssn", "birthYear", "relationship", "monthsInUs", "youngerChild"] as const),
    }),
    check: ({ count, missing }) => {
      const details = {
        firstName: "Sample",
        lastName: "Child",
        ssn: "111223333",
        birthYear: 2015,
        relationship: "daughter",
        monthsInUs: 12,
        youngerChild: true,
        qualifyingForEic: true,
      };
      const input = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        earnedIncomeCredit: { qualifyingChildrenCount: count },
        federalDependentCredits: {
          dependents: Array.from({ length: count }, (_, i) => ({
            eicDetails: { ...details, ...(i === count - 1 ? { [missing]: undefined } : {}) },
          })),
        },
      });
      const fields = mapScheduleEicFields(input, calculateReturn(input));
      expect(fields.manualSteps.map((step) => step.code)).toContain("SCHEDULE_EIC_CHILD_DETAILS");
    },
  });
});

it("validates student age and reports only three children when more qualify", () => {
  runProperty({
    name: "EIC age and child columns",
    runs: 30,
    baseSeed: 2403,
    generate: (rng) => ({ year: rng.int(2022, 2026), count: rng.int(4, 6), age: rng.int(24, 30) }),
    check: ({ year, count, age }) => {
      const child = {
        firstName: "Sample",
        lastName: "Child",
        ssn: "111223333",
        birthYear: year - 10,
        relationship: "daughter",
        monthsInUs: 12,
        youngerChild: true,
        qualifyingForEic: true,
      };
      const makeInput = (children: object[]) =>
        TaxReturnInputSchema.parse({
          taxYear: year,
          filingStatus: "single",
          earnedIncomeCredit: { qualifyingChildrenCount: count },
          federalDependentCredits: { dependents: children.map((eicDetails) => ({ eicDetails })) },
        });
      const children = Array.from({ length: count }, (_, i) => ({ ...child, firstName: `Child${i + 1}` }));
      const input = makeInput(children);
      const fields = mapScheduleEicFields(input, calculateReturn(input));
      expect(fields.manualSteps.map((step) => step.code)).not.toContain("SCHEDULE_EIC_CHILD_DETAILS");
      for (let i = 0; i < 3; i++) expect(fields.text[`topmostSubform[0].Page1[0].f1_0${3 + i}[0]`]).toBe(`Child${i + 1} Child`);
      const invalid = makeInput([
        { ...children[0], birthYear: year - age, youngerChild: false, studentUnder24: true, disabled: false },
        ...children.slice(1),
      ]);
      expect(mapScheduleEicFields(invalid, calculateReturn(invalid)).manualSteps.map((step) => step.code)).toContain(
        "SCHEDULE_EIC_CHILD_DETAILS",
      );
      const invalidStudentWithDisabled = makeInput([
        { ...children[0], birthYear: year - age, youngerChild: false, studentUnder24: true, disabled: true },
        ...children.slice(1),
      ]);
      expect(
        mapScheduleEicFields(invalidStudentWithDisabled, calculateReturn(invalidStudentWithDisabled)).manualSteps.map((step) => step.code),
      ).toContain("SCHEDULE_EIC_CHILD_DETAILS");
      const validDisabled = makeInput([
        { ...children[0], birthYear: year - age, youngerChild: false, studentUnder24: false, disabled: true },
        ...children.slice(1),
      ]);
      expect(mapScheduleEicFields(validDisabled, calculateReturn(validDisabled)).manualSteps.map((step) => step.code)).not.toContain(
        "SCHEDULE_EIC_CHILD_DETAILS",
      );
    },
  });
});

it("omits later education eligibility answers after each stop instruction", () => {
  for (const [overrides, lastLine] of [
    [{ fourPriorYears: true }, 5],
    [{ halfTime: false }, 6],
    [{ completedFourYears: true }, 7],
  ] as const) {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      form8863: {
        students: [
          {
            id: "s",
            creditType: "llc",
            qualifiedExpensesCents: 400000,
            details: { fourPriorYears: false, halfTime: true, completedFourYears: false, felony: false, ...overrides },
          },
        ],
      },
    });
    const checks = mapForm8863Fields(input, calculateReturn(input)).checkboxes;
    for (let n = 5; n <= 8; n++) {
      const keys = Object.keys(checks).filter((key) => key.includes(`Page2[0].c2_${n}[`));
      expect(keys).toHaveLength(n <= lastLine ? 1 : 0);
    }
  }
});

it("generates Page 2 Part III extra copies for multi-student Form 8863 and reconciles strictly", async (ctx) => {
  const templates = loadTemplatesOrSkip(ctx);
  const baseDetails = {
    institution: "Sample College",
    address: "1 College Road",
    ein: "12-3456789",
    noSecondInstitution: true,
    received1098T: true,
    prior1098TBox7: false,
    fourPriorYears: false,
    halfTime: true,
    completedFourYears: false,
    felony: false,
  };
  for (const complete of [true, false]) {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      w2s: [{ id: "w", employer: "Example", owner: "primary", box1WagesCents: 6_000_000, box2FedWithheldCents: 0 }],
      form8863: {
        students: [
          {
            id: "s1",
            creditType: "aotc",
            qualifiedExpensesCents: 400_000,
            details: { ...baseDetails, name: "First Student", ssn: "111-22-3333" },
          },
          {
            id: "s2",
            creditType: "aotc",
            qualifiedExpensesCents: 200_000,
            details: { ...baseDetails, name: "Second Student", ssn: "222-33-4444" },
          },
          {
            id: "s3",
            creditType: "llc",
            qualifiedExpensesCents: 500_000,
            details: {
              ...baseDetails,
              name: "Third Student",
              ssn: "333-44-5555",
              fourPriorYears: true,
              ...(complete ? {} : { institution: "" }),
            },
          },
        ],
      },
    });
    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, templates, { strict: true });
    expect(filled.manualSteps.map((step) => step.code).includes("FORM_8863_DETAILS")).toBe(!complete);
    expect(filled.warnings.filter((warning) => warning.includes("missing AcroForm"))).toEqual([]);
    const doc = await PDFDocument.load(filled.forms.f8863!, { parseSpeed: ParseSpeeds.Fastest });
    expect(doc.getPageCount()).toBe(4);
    const form = doc.getForm();
    expect(form.getTextField("f8863.topmostSubform[0].Page1[0].f1_5[0]").getText()).toBe("4,500");
    expect(form.getTextField("f8863.topmostSubform[0].Page2[0].f2-5[0]").getText()).toBe("First Student");
    expect(form.getTextField("f8863.topmostSubform[0].Page2[0].f2_34[0]").getText()).toBe("2,500");
    expect(form.getTextField("f8863_student2.topmostSubform[0].Page2[0].f2-5[0]").getText()).toBe("Second Student");
    expect(form.getTextField("f8863_student2.topmostSubform[0].Page2[0].f2_34[0]").getText()).toBe("2,000");
    expect(form.getTextField("f8863_student3.topmostSubform[0].Page2[0].f2-5[0]").getText()).toBe("Third Student");
    expect(form.getTextField("f8863_student3.topmostSubform[0].Page2[0].f2_35[0]").getText()).toBe("5,000");
  }
}, 20_000);

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import * as fc from "fast-check";
import { PDFDocument, type PDFForm } from "pdf-lib";
import { describe, expect, it } from "vitest";
import type { CaDependentIdentitySlot } from "../../src/export/states/ca-dependent-rows.js";
import { CA_540_LINE_FIELDS } from "../../src/export/states/ca540-line-map.js";
import { CA_540NR_FIELDS } from "../../src/export/states/ca540nr-line-map.js";
import { mapCa540Fields, mapCa540NrFields } from "../../src/export/states/state-field-maps.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const CA_540_DEPENDENT_SLOTS: readonly CaDependentIdentitySlot[] = [
  [
    CA_540_LINE_FIELDS.dependent1FirstName,
    CA_540_LINE_FIELDS.dependent1LastName,
    CA_540_LINE_FIELDS.dependent1Ssn,
    CA_540_LINE_FIELDS.dependent1Relationship,
  ],
  [
    CA_540_LINE_FIELDS.dependent2FirstName,
    CA_540_LINE_FIELDS.dependent2LastName,
    CA_540_LINE_FIELDS.dependent2Ssn,
    CA_540_LINE_FIELDS.dependent2Relationship,
  ],
  [
    CA_540_LINE_FIELDS.dependent3FirstName,
    CA_540_LINE_FIELDS.dependent3LastName,
    CA_540_LINE_FIELDS.dependent3Ssn,
    CA_540_LINE_FIELDS.dependent3Relationship,
  ],
];

const CA_540NR_DEPENDENT_SLOTS: readonly CaDependentIdentitySlot[] = [
  [
    CA_540NR_FIELDS.dependent1FirstName,
    CA_540NR_FIELDS.dependent1LastName,
    CA_540NR_FIELDS.dependent1Ssn,
    CA_540NR_FIELDS.dependent1Relationship,
  ],
  [
    CA_540NR_FIELDS.dependent2FirstName,
    CA_540NR_FIELDS.dependent2LastName,
    CA_540NR_FIELDS.dependent2Ssn,
    CA_540NR_FIELDS.dependent2Relationship,
  ],
  [
    CA_540NR_FIELDS.dependent3FirstName,
    CA_540NR_FIELDS.dependent3LastName,
    CA_540NR_FIELDS.dependent3Ssn,
    CA_540NR_FIELDS.dependent3Relationship,
  ],
];

interface DepSpec {
  firstName?: string;
  lastName?: string;
  ssn?: string;
  relationship?: string;
}

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025/states");
const hasCa540 = existsSync(resolve(FORMS_DIR, "ca_540.pdf"));
const hasCa540nr = existsSync(resolve(FORMS_DIR, "ca_540nr.pdf"));

const wage = {
  id: "w1",
  owner: "primary" as const,
  employer: "Golden State Employer",
  state: "CA",
  box1WagesCents: 6_000_000,
  box2FedWithheldCents: 500_000,
  box16StateWagesCents: 6_000_000,
  box17StateWithheldCents: 200_000,
};

function parsedSsn(digits: string): string {
  return `${digits.slice(0, 3)}-${digits.slice(3, 5)}-${digits.slice(5)}`;
}

function inputFor(deps: readonly (DepSpec | undefined)[], partYear: boolean): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus: "single",
    state: "CA",
    roundingMode: "wholeDollar",
    primaryAge: 40,
    w2s: [wage],
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: deps.map((dep, index) => ({
        age: 4 + index,
        qualifyingChildUnder17: true,
        meetsCitizenshipRequirement: true,
        tin: "work_ssn" as const,
        ...(dep === undefined
          ? {}
          : {
              eicDetails: {
                ...(dep.firstName === undefined ? {} : { firstName: dep.firstName }),
                ...(dep.lastName === undefined ? {} : { lastName: dep.lastName }),
                ...(dep.ssn === undefined ? {} : { ssn: dep.ssn }),
                ...(dep.relationship === undefined ? {} : { relationship: dep.relationship }),
              },
            }),
      })),
    },
    ...(partYear
      ? {
          partYearStates: [{ state: "CA" as const, residency: "part_year" as const, residentDays: 250, stateSourceIncomeCents: 6_000_000 }],
        }
      : {}),
  };
}

function mapBoth(specs: readonly (DepSpec | undefined)[]) {
  const residentInput = TaxReturnInputSchema.parse(inputFor(specs, false));
  const residentResult = calculateReturn(residentInput);
  expect(residentResult.invariants).toEqual([]);
  const residentCa = residentResult.stateReturns?.find((row) => row.code === "CA") ?? residentResult.state;
  if (!residentCa) throw new Error("missing resident CA return");
  const resident = mapCa540Fields(residentInput, residentCa, residentResult);

  const nrInput = TaxReturnInputSchema.parse(inputFor(specs, true));
  const nrResult = calculateReturn(nrInput);
  expect(nrResult.invariants).toEqual([]);
  const nrCa = nrResult.stateReturns?.find((row) => row.code === "CA");
  const residency = nrInput.partYearStates?.[0];
  if (!nrCa || !residency) throw new Error("missing nonresident CA return");
  const nr = mapCa540NrFields(nrInput, nrCa, nrResult, residency);
  return { resident, nr };
}

async function filledForm(file: string, values: Record<string, string>): Promise<PDFForm> {
  const doc = await PDFDocument.load(readFileSync(resolve(FORMS_DIR, file)));
  const form = doc.getForm();
  for (const [name, value] of Object.entries(values)) form.getTextField(name).setText(value);
  const reloaded = await PDFDocument.load(await doc.save());
  return reloaded.getForm();
}

const letters = "abcdefghijklmnopqrstuvwxyz".split("");
const word = fc.array(fc.constantFrom(...letters), { minLength: 2, maxLength: 10 }).map((chars) => chars.join(""));
const digits9 = fc.array(fc.integer({ min: 0, max: 9 }), { minLength: 9, maxLength: 9 }).map((digits) => digits.join(""));
const depArb = fc.record({
  firstName: word,
  lastName: word,
  ssn: digits9,
  relationship: fc.constantFrom("Daughter", "Son", "Stepchild", "Foster child"),
});

describe("CA Form 540 and 540NR dependent identity mapping", () => {
  it("property: maps 1-3 dependent identity rows on both forms and formats SSNs", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 3 }), fc.array(depArb, { minLength: 3, maxLength: 3 }), async (count, generated) => {
        const specs = generated.slice(0, count) as DepSpec[];
        const { resident, nr } = mapBoth(specs);
        expect(resident.warnings.filter((warning) => warning.startsWith("CA_DEPENDENT_"))).toEqual([]);
        expect(nr.warnings.filter((warning) => warning.startsWith("CA_DEPENDENT_"))).toEqual([]);
        expect(resident.text["540_form_2015"]).toBe(String(count));

        specs.forEach((dep, index) => {
          const slot = CA_540_DEPENDENT_SLOTS[index];
          if (!slot) throw new Error("missing CA 540 dependent slot");
          expect(resident.text[slot[0]]).toBe(dep.firstName);
          expect(resident.text[slot[1]]).toBe(dep.lastName);
          expect(resident.text[slot[2]]).toBe(parsedSsn(dep.ssn ?? ""));
          expect(resident.text[slot[3]]).toBe(dep.relationship);
        });
        CA_540_DEPENDENT_SLOTS.slice(count).forEach((slot) => {
          slot.forEach((field) => {
            expect(resident.text[field]).toBeUndefined();
          });
        });

        specs.forEach((dep, index) => {
          const slot = CA_540NR_DEPENDENT_SLOTS[index];
          if (!slot) throw new Error("missing CA 540NR dependent slot");
          expect(nr.text[slot[0]]).toBe(dep.firstName);
          expect(nr.text[slot[1]]).toBe(dep.lastName);
          expect(nr.text[slot[2]]).toBe(parsedSsn(dep.ssn ?? ""));
          expect(nr.text[slot[3]]).toBe(dep.relationship);
        });
        CA_540NR_DEPENDENT_SLOTS.slice(count).forEach((slot) => {
          slot.forEach((field) => {
            expect(nr.text[field]).toBeUndefined();
          });
        });
      }),
      { numRuns: 20, seed: 0x540_540 },
    );
  });

  it("property: warns when more than 3 dependents are claimed on both forms", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 4, max: 7 }), async (count) => {
        const specs = Array.from({ length: count }, (_, index) => ({
          firstName: `Child${index + 1}`,
          lastName: "Dependent",
          ssn: String(900_123_400 + index),
          relationship: "Daughter",
        }));
        const { resident, nr } = mapBoth(specs);
        for (const mapped of [resident, nr]) {
          const overflow = mapped.warnings.find((warning) => warning.includes("CA_DEPENDENT_ROWS_OVERFLOW"));
          expect(overflow).toContain(`${count - 3} additional`);
          expect(mapped.warnings.some((warning) => warning.includes("CA_DEPENDENT_ROWS_INCOMPLETE"))).toBe(false);
        }
        CA_540_DEPENDENT_SLOTS.forEach((slot, index) => {
          expect(resident.text[slot[0]]).toBe(specs[index]?.firstName);
        });
        CA_540NR_DEPENDENT_SLOTS.forEach((slot, index) => {
          expect(nr.text[slot[0]]).toBe(specs[index]?.firstName);
        });
      }),
      { numRuns: 10, seed: 0x540_541 },
    );
  });

  it("property: warns when dependent exemption count is positive but identity rows are incomplete", async () => {
    const missingFields = ["firstName", "lastName", "ssn", "relationship", "all"] as const;
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...missingFields), async (missing) => {
        const complete: DepSpec = { firstName: "Avery", lastName: "Californian", ssn: "900112222", relationship: "Son" };
        const incomplete: DepSpec | undefined =
          missing === "all"
            ? undefined
            : {
                firstName: missing === "firstName" ? undefined : complete.firstName,
                lastName: missing === "lastName" ? undefined : complete.lastName,
                ssn: missing === "ssn" ? "12345" : complete.ssn,
                relationship: missing === "relationship" ? undefined : complete.relationship,
              };
        const { resident, nr } = mapBoth([complete, incomplete]);
        for (const mapped of [resident, nr]) {
          expect(mapped.warnings.some((warning) => warning.includes("CA_DEPENDENT_ROWS_INCOMPLETE"))).toBe(true);
          expect(mapped.warnings.some((warning) => warning.includes("CA_DEPENDENT_ROWS_OVERFLOW"))).toBe(false);
        }
        expect(resident.text["540_form_2003"]).toBe("Avery");
        expect(resident.text["540_form_2004"]).toBe("Californian");
        expect(resident.text["540_form_2005"]).toBe("900-11-2222");
        expect(resident.text["540_form_2006"]).toBe("Son");
        expect(nr.text["540NR_form_1040"]).toBe("Avery");
        expect(nr.text["540NR_form_1041"]).toBe("Californian");
        expect(nr.text["540NR_form_1042"]).toBe("900-11-2222");
        expect(nr.text["540NR_form_1043"]).toBe("Son");
        if (missing === "firstName" || missing === "all") expect(resident.text["540_form_2007"]).toBeUndefined();
        if (missing === "lastName" || missing === "all") expect(resident.text["540_form_2008"]).toBeUndefined();
        if (missing === "ssn" || missing === "all") expect(resident.text["540_form_2009"]).toBeUndefined();
        if (missing === "relationship" || missing === "all") expect(resident.text["540_form_2010"]).toBeUndefined();
      }),
      { numRuns: missingFields.length, seed: 0x540_542 },
    );
  });

  it("does not warn when no dependents are claimed", () => {
    const { resident, nr } = mapBoth([]);
    expect(resident.warnings.filter((warning) => warning.startsWith("CA_DEPENDENT_"))).toEqual([]);
    expect(nr.warnings.filter((warning) => warning.startsWith("CA_DEPENDENT_"))).toEqual([]);
    expect(resident.text["540_form_2003"]).toBeUndefined();
    expect(nr.text["540NR_form_1040"]).toBeUndefined();
  });
});

describe.skipIf(!hasCa540 || !hasCa540nr)("real 2025 CA 540 and CA 540NR dependent PDF fill and readback", () => {
  it("fills and reads back first name, last name, SSN, and relationship for 3 dependents on both official forms", async () => {
    const specs: DepSpec[] = [
      { firstName: "Maya", lastName: "Sacramento", ssn: "900112222", relationship: "Daughter" },
      { firstName: "Noah", lastName: "Sacramento", ssn: "900334444", relationship: "Son" },
      { firstName: "Zoe", lastName: "Sacramento", ssn: "900556666", relationship: "Foster child" },
    ];
    const { resident, nr } = mapBoth(specs);

    const ca540Form = await filledForm("ca_540.pdf", resident.text);
    const ca540NrForm = await filledForm("ca_540nr.pdf", nr.text);

    specs.forEach((dep, index) => {
      const residentSlot = CA_540_DEPENDENT_SLOTS[index];
      if (!residentSlot) throw new Error("missing CA 540 dependent slot");
      expect(ca540Form.getTextField(residentSlot[0]).getText()).toBe(dep.firstName);
      expect(ca540Form.getTextField(residentSlot[1]).getText()).toBe(dep.lastName);
      expect(ca540Form.getTextField(residentSlot[2]).getText()).toBe(parsedSsn(dep.ssn ?? ""));
      expect(ca540Form.getTextField(residentSlot[3]).getText()).toBe(dep.relationship);

      const nrSlot = CA_540NR_DEPENDENT_SLOTS[index];
      if (!nrSlot) throw new Error("missing CA 540NR dependent slot");
      expect(ca540NrForm.getTextField(nrSlot[0]).getText()).toBe(dep.firstName);
      expect(ca540NrForm.getTextField(nrSlot[1]).getText()).toBe(dep.lastName);
      expect(ca540NrForm.getTextField(nrSlot[2]).getText()).toBe(parsedSsn(dep.ssn ?? ""));
      expect(ca540NrForm.getTextField(nrSlot[3]).getText()).toBe(dep.relationship);
    });
  }, 30_000);
});

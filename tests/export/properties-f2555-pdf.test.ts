import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import * as fc from "fast-check";
import { ParseSpeeds, PDFCheckBox, PDFDocument, type PDFForm, PDFTextField } from "pdf-lib";
import { afterEach, describe, expect } from "vitest";
import { SCHEDULE_1_FIELDS } from "../../src/export/federal/f1040s1-fields.js";
import { FORM_2555_FIELDS as F, mapForm2555Fields } from "../../src/export/federal/f2555-fields.js";
import { fillOfficialIrsForms, type OfficialIrsTemplates } from "../../src/export/index.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const FORMS = resolve("assets/forms/2025");
const NAME = "topmostSubform[0].Page1[0].f1_1[0]";
const SSN = "topmostSubform[0].Page1[0].f1_2[0]";
const CHECKBOXES = new Set<string>([F.line5cSelfEmployed, F.housingClaimYes, F.housingClaimNo]);
const DIGITS = new Set<string>([F.line35RatioWhole, F.line35RatioDecimal, F.line39RatioWhole, F.line39RatioDecimal]);
const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

interface Person {
  owner: "primary" | "spouse";
  test: "bona_fide_residence" | "physical_presence";
  days: number;
  wages: number;
  business: number;
  housing: number;
  allocable: number;
  carryover: number;
  feie: boolean;
  housingExclusion: boolean;
}

type FieldKey = keyof typeof F;
type Lines = Partial<Record<FieldKey, number | string | boolean>>;

const personArbitrary = (owner: Person["owner"]): fc.Arbitrary<Person> =>
  fc.record({
    owner: fc.constant(owner),
    test: fc.constantFrom("bona_fide_residence" as const, "physical_presence" as const),
    days: fc.oneof(fc.constant(365), fc.integer({ min: 30, max: 364 })),
    wages: fc.oneof(fc.constant(0), fc.integer({ min: 1_000, max: 260_000 })),
    business: fc.oneof(fc.constant(0), fc.integer({ min: 1_000, max: 260_000 })),
    housing: fc.integer({ min: 0, max: 70_000 }),
    allocable: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 9_000 })),
    carryover: fc.oneof(fc.constant(0), fc.integer({ min: 1, max: 15_000 })),
    feie: fc.boolean(),
    housingExclusion: fc.boolean(),
  });

const halfUp = (numerator: number, denominator: number) =>
  Number((BigInt(numerator) * 2n + BigInt(denominator)) / (BigInt(denominator) * 2n));

function irsLines(p: Person): Lines | undefined {
  const line27 = p.wages + p.business;
  const line29b = halfUp(39_000 * p.days, 365);
  const line30 = Math.min(p.housing, line29b);
  const line32 = halfUp(20_800 * p.days, 365);
  const line33 = Math.max(0, line30 - line32);
  const employerShare = line27 === 0 ? 0 : Math.min(p.wages, halfUp(line33 * p.wages, line27));
  const line36 = p.housingExclusion ? employerShare : 0;
  const line40 = halfUp(130_000 * p.days, 365);
  const line41 = line27 - line36;
  const line42 = p.feie ? Math.min(line40, line41) : 0;
  const line43 = line36 + line42;
  const line44 = Math.min(p.allocable, line43);
  const line46 = p.business > 0 ? line33 - employerShare : 0;
  const line47 = line27 - line43;
  const line48 = Math.min(line46, line47);
  const line49 = Math.min(p.carryover, line47 - line48);
  const line50 = line48 + line49;
  if (line43 === 0 && line50 === 0) return undefined;
  const hasPartIX = line50 > 0 || line46 > line48;
  const housing = line36 > 0 || hasPartIX;
  const ratio = (numerator: number, denominator: number) => {
    const digits = halfUp(numerator * 1000, denominator);
    return [String(Math.floor(digits / 1000)), String(digits % 1000).padStart(3, "0")] as const;
  };
  const lines: Lines = {
    line5cSelfEmployed: p.business > 0,
    line24TotalIncome: line27,
    line26ForeignEarnedIncome: line27,
    line27ForeignEarnedIncome: line27,
    housingClaimYes: housing,
    housingClaimNo: !housing,
  };
  if (p.wages > 0) lines.line19Wages = p.wages;
  if (p.business > 0) lines.line20aBusinessIncome = p.business;
  if (housing) {
    Object.assign(lines, {
      line28HousingExpenses: p.housing,
      line29bHousingLimit: line29b,
      line30AllowedExpenses: line30,
      line31QualifyingDays: p.days,
      line32BaseHousingAmount: line32,
      line33HousingAmount: line33,
      line36HousingExclusion: line36,
    } satisfies Lines);
    if (line36 > 0) {
      lines.line34EmployerAmounts = p.wages;
      [lines.line35RatioWhole, lines.line35RatioDecimal] = ratio(p.wages, line27);
    }
  }
  if (line42 > 0) {
    Object.assign(lines, {
      line37MaximumExclusion: 130_000,
      line38QualifyingDays: p.days,
      line40ProratedMaximum: line40,
      line41IncomeAfterHousing: line41,
      line42ForeignEarnedIncomeExclusion: line42,
    } satisfies Lines);
    [lines.line39RatioWhole, lines.line39RatioDecimal] = ratio(p.days, 365);
  }
  if (line43 > 0)
    Object.assign(lines, { line43TotalExclusion: line43, line44AllocableDeductions: line44, line45NetExclusion: line43 - line44 });
  if (hasPartIX)
    Object.assign(lines, {
      line46UnexcludedHousing: line46,
      line47IncomeAfterExclusions: line47,
      line48CurrentHousingDeduction: line48,
      line49HousingCarryover: line49,
      line50HousingDeduction: line50,
    });
  return lines;
}

function draftFor(people: readonly Person[]): TaxReturnInputDraft {
  const businesses = people.filter((p) => p.business > 0);
  return {
    taxYear: 2025,
    filingStatus: "mfj",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    w2s: people
      .filter((p) => p.wages > 0)
      .map((p) => ({ id: p.owner, owner: p.owner, employer: "Synthetic Abroad", box1WagesCents: p.wages * 100, box2FedWithheldCents: 0 })),
    form1099Necs: businesses.map((p) => ({
      id: `nec-${p.owner}`,
      owner: p.owner,
      payer: "Synthetic Client",
      box1NonemployeeCompensationCents: p.business * 100,
    })),
    foreignEarnedIncome: people.map((p) => ({
      owner: p.owner,
      qualifyingTest: p.test,
      qualifyingDays: p.days,
      ...(p.test === "physical_presence" && { physicalPresenceFullDays: 330 }),
      foreignEarnedWagesCents: p.wages * 100,
      foreignSelfEmploymentIncomeCents: p.business * 100,
      housingExpensesCents: p.housing * 100,
      deductionsAllocableToExcludedIncomeCents: p.allocable * 100,
      priorHousingDeductionCarryforwardCents: p.carryover * 100,
      electForeignEarnedIncomeExclusion: p.feie,
      electHousingExclusion: p.housingExclusion,
    })),
  };
}

const template = (key: string) => new Uint8Array(readFileSync(resolve(FORMS, `${key}.pdf`)));

async function officialFill(draft: TaxReturnInputDraft) {
  const result = calculateReturn(TaxReturnInputSchema.parse(draft));
  const keys = ["f1040", "f1040s1", "f1040s2", "f1040sc", "f1040sse", "f2555", "f8959", "f8995", "f8995a", "f6251"];
  const templates = Object.fromEntries(keys.map((key) => [key, template(key)])) as OfficialIrsTemplates;
  return { result, filled: await fillOfficialIrsForms(draft, result, templates, { strict: true }) };
}

const amount = (form: PDFForm, field: string) => Math.abs(Number((form.getTextField(field).getText() ?? "").replace(/[$,()]/g, "")));

function expectLines(form: PDFForm, prefix: string, expected: Lines) {
  for (const key of Object.keys(F) as FieldKey[]) {
    const name = `${prefix}${F[key]}`;
    const want = expected[key];
    if (CHECKBOXES.has(F[key])) {
      expect(form.getCheckBox(name).isChecked(), key).toBe(want === true);
      continue;
    }
    const actual = form.getTextField(name).getText() ?? "";
    if (want === undefined) expect(actual, key).toBe("");
    else if (DIGITS.has(F[key])) expect(actual, key).toBe(want);
    else expect(Number(actual.replace(/,/g, "")), key).toBe(want);
  }
}

const basePerson: Person = {
  owner: "primary",
  test: "bona_fide_residence",
  days: 365,
  wages: 100_000,
  business: 0,
  housing: 30_000,
  allocable: 0,
  carryover: 0,
  feie: true,
  housingExclusion: true,
};

const filer = {
  firstName: "Testa",
  lastName: "Synthetic",
  ssn: "900-11-2222",
  spouseFirstName: "Spousa",
  spouseLastName: "Synthetic",
  spouseSsn: "900-33-4444",
  streetAddress: "100 Example Way",
  city: "Raleigh",
  state: "NC",
  zip: "27601",
};

async function packet(draft: TaxReturnInputDraft, identity?: typeof filer) {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-f2555-"));
  tempDirs.push(outputDir);
  const response = await dispatchLocalFilingPacket({ input: draft, outputDir, includeState: false, ...(identity && { filer: identity }) });
  const payload = JSON.parse(String(response.content[0]?.text)) as {
    error?: string;
    attachedForms?: string[];
    warnings?: string[];
    files?: Array<{ kind: string; path: string }>;
  };
  if (response.isError) throw new Error(payload.error ?? "Filing packet failed");
  const path = payload.files?.find((file) => file.kind === "federal_packet")?.path;
  if (!path) throw new Error("Missing federal packet");
  return { payload, form: (await PDFDocument.load(readFileSync(path))).getForm() };
}

describe("official 2025 Form 2555 PDF", () => {
  test("maps every logical field to one distinct widget of the expected type on the 2025 revision", async () => {
    const doc = await PDFDocument.load(template("f2555"), { parseSpeed: ParseSpeeds.Fastest });
    expect(doc.getTitle()).toBe("2025 Form 2555");
    const names = Object.values(F);
    expect(new Set(names).size).toBe(names.length);
    for (const name of names) expect(doc.getForm().getField(name), name).toBeInstanceOf(CHECKBOXES.has(name) ? PDFCheckBox : PDFTextField);
  });

  test("fills each person's lines by the printed arithmetic and ties the copies to Schedule 1 lines 8d and 24j", async () => {
    await fc.assert(
      fc.asyncProperty(personArbitrary("primary"), personArbitrary("spouse"), fc.boolean(), async (primary, spouse, both) => {
        const people = both ? [primary, spouse] : [primary];
        const expected = people.map(irsLines).filter((lines): lines is Lines => lines !== undefined);
        const { filled } = await officialFill(draftFor(people));
        const merged = (await PDFDocument.load(filled.pdf)).getForm();
        const names = new Set(merged.getFields().map((field) => field.getName()));
        const prefixes = ["f2555.", "f2555_spouse."];
        expect(prefixes.filter((prefix) => names.has(`${prefix}${NAME}`))).toEqual(prefixes.slice(0, expected.length));
        for (const [index, lines] of expected.entries()) expectLines(merged, prefixes[index] as string, lines);
        if (expected.length === 0) return;
        const total = (key: FieldKey) => expected.reduce((sum, lines) => sum + Number(lines[key] ?? 0), 0);
        const totalLine45 = total("line45NetExclusion");
        const totalLine50 = total("line50HousingDeduction");
        const hasSchedule1 = names.has(`f1040s1.${SCHEDULE_1_FIELDS.line8dForeignEarnedIncomeExclusion}`);
        if (totalLine45 === 0 && totalLine50 === 0 && !hasSchedule1) return;
        expect(hasSchedule1).toBe(true);
        expect(amount(merged, `f1040s1.${SCHEDULE_1_FIELDS.line8dForeignEarnedIncomeExclusion}`)).toBe(totalLine45);
        expect(amount(merged, `f1040s1.${SCHEDULE_1_FIELDS.line24jForeignHousingDeduction}`)).toBe(totalLine50);
      }),
      { numRuns: 25 },
    );
  }, 120_000);

  test("does not attach the form when a carryover is claimed without meeting a residency test", () => {
    const draft = draftFor([{ ...basePerson, carryover: 5_000 }]);
    const input = TaxReturnInputSchema.parse({
      ...draft,
      foreignEarnedIncome: [{ ...draft.foreignEarnedIncome?.[0], qualifyingTest: "physical_presence", physicalPresenceFullDays: 329 }],
    });
    expect(mapForm2555Fields(input, calculateReturn(input)).divergence?.code).toBe("FORM_2555_UNQUALIFIED_CARRYOVER");
  });

  test("populates Part IX and reminds for line 46 when self-employment housing carries forward with zero remaining income", async () => {
    const person: Person = { ...basePerson, wages: 50_000, business: 50_000, housing: 30_000, housingExclusion: false };
    const baseDraft = draftFor([person]);
    const draft: TaxReturnInputDraft = { ...baseDraft, w2s: baseDraft.w2s?.map((w2) => ({ ...w2, box3SsWagesCents: w2.box1WagesCents })) };
    const input = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(input);
    expect(result.federal.form2555?.housingDeductionCents).toBe(0);
    expect(result.federal.form2555?.housingDeductionCarryforwardOutCents).toBe(4_600_00);
    const mapped = mapForm2555Fields(input, result);
    expect(mapped.manualSteps.map((step) => step.code)).toContain("FORM_2555_LINE_46_COMPUTATION");
    const { payload, form } = await packet(draft, filer);
    expect(payload.attachedForms).toContain("f2555");
    expectLines(form, "f2555.", {
      ...(irsLines(person) as Lines),
      housingClaimYes: true,
      housingClaimNo: false,
      line33HousingAmount: 9_200,
      line36HousingExclusion: 0,
      line46UnexcludedHousing: 4_600,
      line47IncomeAfterExclusions: 0,
      line48CurrentHousingDeduction: 0,
      line49HousingCarryover: 0,
      line50HousingDeduction: 0,
    });
    expect(payload.warnings?.some((warning) => warning.startsWith("Form 2555, line 46: attach a computation."))).toBe(true);

    const seOnly: Person = { ...person, wages: 0, business: 100_000 };
    const seOnlyInput = TaxReturnInputSchema.parse(draftFor([seOnly]));
    expect(mapForm2555Fields(seOnlyInput, calculateReturn(seOnlyInput)).manualSteps.map((step) => step.code)).not.toContain(
      "FORM_2555_LINE_46_COMPUTATION",
    );
    const { filled } = await officialFill(draftFor([seOnly]));
    const seOnlyForm = (await PDFDocument.load(filled.pdf)).getForm();
    expectLines(seOnlyForm, "f2555.", {
      ...(irsLines(seOnly) as Lines),
      line46UnexcludedHousing: 9_200,
      line47IncomeAfterExclusions: 0,
      line48CurrentHousingDeduction: 0,
      line49HousingCarryover: 0,
      line50HousingDeduction: 0,
    });
  });

  test("asks for a line 46 computation only when employer-tied housing is neither excluded nor deductible", () => {
    const steps = (person: Person) => {
      const input = TaxReturnInputSchema.parse(draftFor([person]));
      return mapForm2555Fields(input, calculateReturn(input)).manualSteps.map((step) => step.code);
    };
    const mixed = { ...basePerson, wages: 100_000, business: 100_000 };
    expect(steps({ ...mixed, housingExclusion: false })).toContain("FORM_2555_LINE_46_COMPUTATION");
    expect(steps(mixed)).not.toContain("FORM_2555_LINE_46_COMPUTATION");
    expect(steps({ ...mixed, wages: 0, business: 200_000, housingExclusion: false })).not.toContain("FORM_2555_LINE_46_COMPUTATION");
  });

  test.each(["primary", "spouse", "both"] as const)("includes and identifies Form 2555 in the filing packet for %s claims", async (who) => {
    const owners = who === "both" ? (["spouse", "primary"] as const) : ([who] as const);
    const people = owners.map((owner) => ({ ...basePerson, owner, wages: owner === "primary" ? 100_000 : 80_000 }));
    const { payload, form } = await packet(draftFor(people), filer);
    expect(payload.attachedForms).toContain("f2555");
    const copies = who === "both" ? (["primary", "spouse"] as const) : ([who] as const);
    for (const owner of copies) {
      const prefix = who === "both" && owner === "spouse" ? "f2555_spouse." : "f2555.";
      expect(form.getTextField(`${prefix}${NAME}`).getText()).toBe(owner === "primary" ? "Testa Synthetic" : "Spousa Synthetic");
      expect(form.getTextField(`${prefix}${SSN}`).getText()?.replace(/\D/g, "")).toBe(owner === "primary" ? "900112222" : "900334444");
      expectLines(form, prefix, irsLines(people.find((person) => person.owner === owner) as Person) as Lines);
    }
    expect((payload.warnings ?? []).filter((warning) => /Form 2555/.test(warning))).toHaveLength(1);
  });

  test("tells the filer whose identity belongs on each copy when none is supplied", async () => {
    const { payload } = await packet(draftFor([basePerson, { ...basePerson, owner: "spouse" }]));
    expect(payload.warnings).toContain(
      "Form 2555: enter the primary taxpayer's name and SSN on the first Form 2555 and the spouse's name and SSN on the second Form 2555.",
    );
  });
});

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { afterEach, describe, expect } from "vitest";
import { OFFICIAL_STATE_FORM_TEMPLATE_KEYS } from "../../src/export/acroform-manifest.js";
import { appendDocumentPages, fillStatePlanSpecs, planStatePdfExports } from "../../src/export/index.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { parseTaxInput } from "../../src/mcp/core/tools.js";
import { applyFilerToFederalPacket, applyFilerToStateDocument } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { STATE_IDENTITY_TAGS } from "../../src/mcp/filer/state-tags.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { form8958Case } from "../helpers/acroform-deferral-case.js";
import { HAND_FILL_NO_BANK, runStatePacket } from "../helpers/mcp-filer-state-identity-harness.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Sacramento",
  state: "ca",
  zip: "958141234",
};

const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

type Spot = readonly [field: string, expected: string];

interface StateCase {
  key: string;
  code: string;
  residency?: "part_year" | "nonresident";
  sharedNameField?: string;
  primary: readonly Spot[];
  spouse: readonly Spot[];
}

const JOINT_NAME = "Syntheticson, Testa & Spouse SpouseLast";

const CASES: readonly StateCase[] = [
  {
    key: "nj_1040nr",
    code: "NJ",
    residency: "nonresident",
    sharedNameField: "Last Name, First Name, and Initial",
    primary: [
      ["SSN1", "900"],
      ["SSN2", "12"],
      ["SSN3", "3456"],
      ["Your Social Security Number", "900"],
      ["Last Name, First Name, and Initial", "Syntheticson, Testa"],
      ["Home Address Number and Street incl apt  or rural route Change of address Foreign address", "100 Example Way 4B"],
      ["City Town Post Office", "Sacramento"],
      ["State", "CA"],
      ["ZIP Code", "digits:958141234"],
    ],
    spouse: [
      ["SSN4", "900"],
      ["SSN5", "98"],
      ["SSN6", "7654"],
      ["Last Name, First Name, and Initial", JOINT_NAME],
    ],
  },
  {
    key: "va_760py",
    code: "VA",
    residency: "part_year",
    sharedNameField: "Your Name Page 2",
    primary: [
      ["YOUR First Name", "Testa"],
      ["Your Last Name Check if deceased", "Syntheticson"],
      ["Your SSN", "digits:900123456"],
      ["Present Home Address Number and Street or Rural Route", "100 Example Way 4B"],
      ["City", "Sacramento"],
      ["State", "CA"],
      ["Zip Code", "digits:958141234"],
      ["Your Name Page 2", "Testa Syntheticson"],
    ],
    spouse: [
      ["SPOUSES First Name filing status 2 or 4", "Spouse"],
      ["Spouses Last Name Check if deceased", "SpouseLast"],
      ["Spouse's SSN", "digits:900987654"],
      ["Your Name Page 2", "Testa Syntheticson & Spouse SpouseLast"],
    ],
  },
  {
    key: "va_763",
    code: "VA",
    residency: "nonresident",
    primary: [
      ["First Name", "Testa"],
      ["Last Name", "Syntheticson"],
      ["Your Social Security Number", "digits:900123456"],
      ["Present Home Address Number and Street or Rural Route", "100 Example Way 4B"],
      ["City Town or Post Office", "Sacramento"],
      ["State", "CA"],
      ["ZIP Code", "95814"],
    ],
    spouse: [
      ["Spouses First Name Filing Status 2 Only", "Spouse"],
      ["Last Name_2", "SpouseLast"],
      ["Spouses Social Security Number", "digits:900987654"],
    ],
  },
  {
    key: "ma_form1_nrpy",
    code: "MA",
    residency: "part_year",
    primary: [
      ["taxpayer’s first name", "Testa"],
      ["taxpayer’s last name", "Syntheticson"],
      ["taxpayer’s social security number", "digits:900123456"],
      ["mailing address", "100 Example Way 4B"],
      ["city/town", "Sacramento"],
      ["state", "CA"],
      ["zip code", "95814"],
    ],
    spouse: [
      ["spouse’s first name", "Spouse"],
      ["spouse’s last name", "SpouseLast"],
      ["spouse’s social security number", "digits:900987654"],
    ],
  },
  {
    key: "il_schedule_nr",
    code: "IL",
    residency: "part_year",
    primary: [
      ["Your SSN-3", "900"],
      ["Your SSN-2", "12"],
      ["Your SSN-4", "3456"],
    ],
    spouse: [],
  },
  {
    key: "wi_form1",
    code: "WI",
    primary: [
      ["lname", "Syntheticson"],
      ["fname", "Testa"],
      ["ss3", "900"],
      ["ss2", "12"],
      ["ss4", "3456"],
      ["address", "100 Example Way"],
      ["apt", "4B"],
      ["city", "Sacramento"],
      ["state", "CA"],
      ["zip", "digits:958141234"],
    ],
    spouse: [
      ["splname", "SpouseLast"],
      ["sfname", "Spouse"],
      ["sss3", "900"],
      ["sss2", "98"],
      ["sss4", "7654"],
    ],
  },
  {
    key: "mn_m1",
    code: "MN",
    primary: [
      ["yourfirstnameandinitial", "Testa"],
      ["LastName", "Syntheticson"],
      ["YourSocialSecurityNumber", "digits:900123456"],
      ["CurrentHomeAddress", "100 Example Way 4B"],
      ["city", "Sacramento"],
      ["state", "CA"],
      ["zipcode", "digits:958141234"],
    ],
    spouse: [
      ["SpousesFirstNameandInitial", "Spouse"],
      ["Spouseslastname", "SpouseLast"],
      ["SpousesSocialSecurityNumber", "digits:900987654"],
    ],
  },
  {
    key: "ut_tc40",
    code: "UT",
    primary: [
      ["40 Your first name", "Testa"],
      ["40 Your last name", "Syntheticson"],
      ["40 Your SSN", "900123456"],
      ["40 Address 1", "100 Example Way 4B"],
      ["40 City", "Sacramento"],
      ["40 State", "CA"],
      ["40 Zip code", "digits:958141234"],
    ],
    spouse: [
      ["40 Spouse first name", "Spouse"],
      ["40 Spouse last name", "SpouseLast"],
      ["40 Spouse SSN", "900987654"],
    ],
  },
  {
    key: "ia_1040",
    code: "IA",
    primary: [
      ["Last Name", "Syntheticson"],
      ["First Name", "Testa"],
      ["Social Security Number (SSN)", "900123456"],
      ["Current mailing address", "100 Example Way 4B"],
      ["City", "Sacramento"],
      ["State", "CA"],
      ["ZIP", "95814"],
    ],
    spouse: [
      ["Spouse's Last Name", "SpouseLast"],
      ["Spouse's First Name", "Spouse"],
      ["Spouse's Social Security Number (SSN)", "900987654"],
    ],
  },
  {
    key: "ks_k40",
    code: "KS",
    primary: [
      ["your first name", "Testa"],
      ["your last name", "Syntheticson"],
      ["your social security number", "digits:900123456"],
      ["enter the first four letters of your last name - all CAPS", "SYNT"],
      ["mailing address", "100 Example Way 4B"],
      ["city town or post office", "Sacramento"],
      ["state - abbreviation", "CA"],
      ["zip code - 5 digit", "95814"],
    ],
    spouse: [
      ["spouses first name", "Spouse"],
      ["spouses last name", "SpouseLast"],
      ["your spouses social security number", "digits:900987654"],
      ["enter the first four letters of your spouses last name - all CAPS", "SPOU"],
    ],
  },
  {
    key: "la_it540",
    code: "LA",
    primary: [
      ["PRMFN", "Testa"],
      ["PRMLN", "Syntheticson"],
      ["PRMSSN", "900123456"],
      ["STADDR", "100 Example Way 4B"],
      ["CITY", "Sacramento"],
      ["STATE", "CA"],
      ["ZIPCD", "digits:958141234"],
    ],
    spouse: [
      ["SPOFN", "Spouse"],
      ["SPOLN", "SpouseLast"],
      ["SPOSSN", "900987654"],
    ],
  },
  {
    key: "ky_740",
    code: "KY",
    sharedNameField: "740Name",
    primary: [
      ["740Name", "Syntheticson, Testa"],
      ["740PrimarySSN", "900123456"],
      ["740StreetAddress2", "100 Example Way 4B"],
      ["740City", "Sacramento"],
      ["740State", "CA"],
      ["740Zip", "digits:958141234"],
    ],
    spouse: [
      ["740SpouseSSN", "900987654"],
      ["740Name", JOINT_NAME],
    ],
  },
  {
    key: "or_40",
    code: "OR",
    primary: [
      ["or-40-p1-11", "Testa"],
      ["or-40-p1-14", "Syntheticson"],
      ["or-40-p1-15", "900-12-3456"],
      ["or-40-p1-27", "100 Example Way 4B"],
      ["or-40-p1-28", "Sacramento"],
      ["or-40-p1-29", "CA"],
      ["or-40-p1-30a", "95814"],
    ],
    spouse: [
      ["or-40-p1-19", "Spouse"],
      ["or-40-p1-22", "SpouseLast"],
      ["or-40-p1-23", "900-98-7654"],
    ],
  },
  {
    key: "ar_ar1000f",
    code: "AR",
    primary: [
      ["F_NR-1-4", "Testa"],
      ["F_NR-1-6", "Syntheticson"],
      ["F_NR-1-8", "digits:900123456"],
      ["F_NR-1-14", "100 Example Way 4B"],
      ["F_NR-1-15", "Sacramento"],
      ["F_NR-1-16", "CA"],
      ["F_NR-1-17", "digits:958141234"],
    ],
    spouse: [
      ["F_NR-1-9", "Spouse"],
      ["F_NR-1-11", "SpouseLast"],
      ["F_NR-1-13", "digits:900987654"],
    ],
  },
];

function stateInput(code: string, filingStatus: "single" | "mfj", residency: StateCase["residency"]): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus,
    state: code,
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Synthetic Employer",
        box1WagesCents: 11_000_000,
        box2FedWithheldCents: 1_800_000,
        state: code,
        box16StateWagesCents: 11_000_000,
        box17StateWithheldCents: 450_000,
      },
    ],
    stateEstimatedPaymentsCents: { [code]: 50_000 },
    ...(residency ? { partYearStates: [{ state: code, residency, apportionmentRatio: 0.5, residentDays: 182 }] } : {}),
  };
}

interface PacketPayload {
  error?: string;
  handFillPiiFields: string[];
  stateExports: Array<{ code: string; tier: string; templateKeys: string[]; isOfficialForm: boolean }>;
}

async function runPacket(args: Record<string, unknown>): Promise<{ payload: PacketPayload; outputDir: string; isError: boolean }> {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-filer-state-"));
  dirs.push(outputDir);
  const res = await dispatchLocalFilingPacket({ outputDir, ...args });
  return { payload: JSON.parse(String(res.content[0]?.text)) as PacketPayload, outputDir, isError: res.isError === true };
}

async function loadPdf(dir: string, name: string): Promise<PDFDocument> {
  return PDFDocument.load(readFileSync(join(dir, name)), { ignoreEncryption: true });
}

function fieldText(doc: PDFDocument, key: string, field: string): string | undefined {
  try {
    return doc.getForm().getTextField(`${key}.${field}`).getText() ?? "";
  } catch {
    try {
      return doc.getForm().getTextField(field).getText() ?? "";
    } catch {
      return undefined;
    }
  }
}

function expectField(doc: PDFDocument, key: string, field: string, expected: string): void {
  const actual = fieldText(doc, key, field);
  if (expected.startsWith("digits:")) {
    expect((actual ?? "").replace(/[^0-9]/g, ""), `${key}.${field}`).toBe(expected.slice("digits:".length));
  } else {
    expect(actual, `${key}.${field}`).toBe(expected);
  }
}

function expectEmpty(doc: PDFDocument, key: string, field: string): void {
  expect(fieldText(doc, key, field) ?? "", `${key}.${field}`).toBe("");
}

async function fillKyOfficial(filingStatus: "single" | "mfj"): Promise<PDFDocument> {
  const parsedInput = parseTaxInput(stateInput("KY", filingStatus, undefined));
  if (!parsedInput.ok) throw new Error(JSON.stringify(parsedInput.issues));
  const result = calculateReturn(parsedInput.data);
  const plans = planStatePdfExports(parsedInput.data, result);
  const plan = plans.find((entry) => entry.code === "KY");
  if (!plan) throw new Error("KY plan missing");
  const bytes = new Uint8Array(readFileSync(resolve(process.cwd(), "assets/forms/2025/states/ky_740.pdf")));
  const { entries, unmappedFields } = await fillStatePlanSpecs(
    plan,
    parsedInput.data,
    result,
    { ky_740: bytes },
    { includeForms: false, flatten: false, strict: false },
  );
  expect(unmappedFields).toEqual([]);
  const entry = entries[0];
  if (!entry) throw new Error("KY entry missing");
  return entry.doc;
}

async function expectKyDirectFill(stateCase: StateCase): Promise<void> {
  for (const joint of [false, true]) {
    const doc = await fillKyOfficial(joint ? "mfj" : "single");
    const parsedFiler = parseFiler(joint ? { ...FILER, ...SPOUSE } : FILER);
    if (!parsedFiler.ok || !parsedFiler.filer) throw new Error("filer parse failed");
    const { filledFields } = applyFilerToStateDocument(doc, "ky_740", parsedFiler.filer, joint);
    expect(filledFields, "ky_740 filledFields").toBeGreaterThan(0);
    doc.getForm().updateFieldAppearances();
    const primary = joint ? stateCase.primary.filter(([field]) => field !== stateCase.sharedNameField) : stateCase.primary;
    for (const [field, expected] of primary) expectField(doc, "ky_740", field, expected);
    if (!joint) {
      expectEmpty(doc, "ky_740", "740SpouseSSN");
    } else {
      for (const [field, expected] of stateCase.spouse) expectField(doc, "ky_740", field, expected);
    }
  }
}

describe("state filer identity auto-fill over real 2025 PDFs", () => {
  test("maps only field names that exist on the real 2025 state templates", async () => {
    expect(Object.keys(STATE_IDENTITY_TAGS)).toHaveLength(79);
    const keys = [...OFFICIAL_STATE_FORM_TEMPLATE_KEYS];
    for (const key of keys) {
      const bytes = await decryptPdfIfEncrypted(
        new Uint8Array(readFileSync(resolve(process.cwd(), "assets/forms/2025/states", `${key}.pdf`))),
      );
      const doc = await PDFDocument.load(bytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
      const names = new Set(
        doc
          .getForm()
          .getFields()
          .map((f) => f.getName()),
      );
      expect(names.size, key).toBeGreaterThan(0);
      expect(Object.keys(STATE_IDENTITY_TAGS[key] ?? {}).length, key).toBeGreaterThan(0);
      for (const field of Object.keys(STATE_IDENTITY_TAGS[key] ?? {})) {
        expect(names.has(field), `${key}.${field}`).toBe(true);
      }
    }
  }, 120_000);

  test.each(CASES)(
    "$key fills primary identity on single and spouse identity only on MFJ with no hand-fill warnings",
    async (stateCase: StateCase) => {
      if (stateCase.key === "ky_740") {
        await expectKyDirectFill(stateCase);
        return;
      }
      const expectedHandFill = stateCase.key === "nj_1040nr" ? [...HAND_FILL_NO_BANK] : [];
      const run = (args: Record<string, unknown>) => (stateCase.key === "nj_1040nr" ? runPacket(args) : runStatePacket(args, dirs));
      const single = await run({ input: stateInput(stateCase.code, "single", stateCase.residency), filer: FILER });
      if (single.isError) throw new Error(JSON.stringify(single.payload));
      expect(single.payload.handFillPiiFields, `${stateCase.key} single`).toEqual(expectedHandFill);
      expect(single.payload.stateExports).toEqual([
        expect.objectContaining({
          code: stateCase.code,
          tier: "official",
          templateKeys: expect.arrayContaining([stateCase.key]),
          isOfficialForm: true,
        }),
      ]);
      const singleDoc = await loadPdf(single.outputDir, `02-state-${stateCase.code}-packet.pdf`);
      for (const [field, expected] of stateCase.primary) expectField(singleDoc, stateCase.key, field, expected);
      for (const [field] of stateCase.spouse) {
        if (field !== stateCase.sharedNameField) expectEmpty(singleDoc, stateCase.key, field);
      }
      const joint = await run({ input: stateInput(stateCase.code, "mfj", stateCase.residency), filer: { ...FILER, ...SPOUSE } });
      if (joint.isError) throw new Error(JSON.stringify(joint.payload));
      expect(joint.payload.handFillPiiFields, `${stateCase.key} mfj`).toEqual(expectedHandFill);
      expect(JSON.stringify(joint.payload)).not.toContain("900-98-7654");
      const jointDoc = await loadPdf(joint.outputDir, `02-state-${stateCase.code}-packet.pdf`);
      for (const [field, expected] of stateCase.primary) {
        if (field === stateCase.sharedNameField) continue;
        expectField(jointDoc, stateCase.key, field, expected);
      }
      for (const [field, expected] of stateCase.spouse) expectField(jointDoc, stateCase.key, field, expected);
    },
    120_000,
  );

  test("never fills spouse fields through the state helper on a non-joint return", async () => {
    const bytes = await decryptPdfIfEncrypted(
      new Uint8Array(readFileSync(resolve(process.cwd(), "assets/forms/2025/states/wi_form1.pdf"))),
    );
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const parsed = parseFiler({ ...FILER, ...SPOUSE });
    if (!parsed.ok || !parsed.filer) throw new Error("filer parse failed");
    const { filledFields } = applyFilerToStateDocument(doc, "wi_form1", parsed.filer, false);
    expect(filledFields).toBeGreaterThan(0);
    expect(doc.getForm().getTextField("fname").getText()).toBe("Testa");
    expect(doc.getForm().getTextField("sfname").getText() ?? "").toBe("");
    expect(doc.getForm().getTextField("splname").getText() ?? "").toBe("");
    expect(doc.getForm().getTextField("sss3").getText() ?? "").toBe("");
  });
});

describe("federal filer identity on Form 5695", () => {
  test("pre-fills Form 5695 page 1 name and SSN, joint on MFJ", async () => {
    const source = await PDFDocument.load(readFileSync(resolve(process.cwd(), "assets/forms/2025/f5695.pdf")), { ignoreEncryption: true });
    const merged = await PDFDocument.create();
    await appendDocumentPages(merged, source, source.getPageIndices(), { flatten: false, fieldPrefix: "f5695" });
    const mergedBytes = await merged.save();

    const singleParse = parseFiler(FILER);
    if (!singleParse.ok || !singleParse.filer) throw new Error("filer parse failed");
    const singleBytes = await applyFilerToFederalPacket(mergedBytes, singleParse.filer, false);
    const singleDoc = await PDFDocument.load(singleBytes, { ignoreEncryption: true });
    expect(fieldText(singleDoc, "f5695", "topmostSubform[0].Page1[0].f1_01[0]")).toBe("Testa Syntheticson");
    expect(fieldText(singleDoc, "f5695", "topmostSubform[0].Page1[0].f1_02[0]")).toBe("900123456");

    const jointParse = parseFiler({ ...FILER, ...SPOUSE });
    if (!jointParse.ok || !jointParse.filer) throw new Error("joint filer parse failed");
    const jointBytes = await applyFilerToFederalPacket(mergedBytes, jointParse.filer, false);
    const jointDoc = await PDFDocument.load(jointBytes, { ignoreEncryption: true });
    expect(fieldText(jointDoc, "f5695", "topmostSubform[0].Page1[0].f1_01[0]")).toBe("Testa Syntheticson & Spouse SpouseLast");
    expect(fieldText(jointDoc, "f5695", "topmostSubform[0].Page1[0].f1_02[0]")).toBe("900123456");
  });
});

describe("federal filer identity on extra Schedule C copies and Form 8958", () => {
  test("fills every extra Schedule C copy with its owner name and SSN on MFJ", async () => {
    const merged = await PDFDocument.create();
    for (const prefix of ["f1040sc_primary_biz1", "f1040sc_spouse_biz1"] as const) {
      const source = await PDFDocument.load(readFileSync(resolve(process.cwd(), "assets/forms/2025/f1040sc.pdf")), {
        ignoreEncryption: true,
      });
      await appendDocumentPages(merged, source, source.getPageIndices(), { flatten: false, fieldPrefix: prefix });
    }
    const mergedBytes = await merged.save();
    const jointParse = parseFiler({ ...FILER, ...SPOUSE });
    if (!jointParse.ok || !jointParse.filer) throw new Error("joint filer parse failed");
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      state: "CA",
      federalDependentCredits: { dependents: [] },
      scheduleCBusinesses: [
        { owner: "primary", grossReceiptsCents: 10_000_00 },
        { owner: "spouse", grossReceiptsCents: 20_000_00 },
      ],
    });
    const bytes = await applyFilerToFederalPacket(mergedBytes, jointParse.filer, false, input);
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    expect(fieldText(doc, "f1040sc_primary_biz1", "topmostSubform[0].Page1[0].f1_1[0]")).toBe("Testa Syntheticson");
    expect(fieldText(doc, "f1040sc_primary_biz1", "topmostSubform[0].Page1[0].f1_2[0]")).toBe("900-12-3456");
    expect(fieldText(doc, "f1040sc_spouse_biz1", "topmostSubform[0].Page1[0].f1_1[0]")).toBe("Spouse SpouseLast");
    expect(fieldText(doc, "f1040sc_spouse_biz1", "topmostSubform[0].Page1[0].f1_2[0]")).toBe("900-98-7654");
  });

  test("fills Form 8958 spouse identity on MFS community-property returns without filling joint-only 1040 name boxes", async () => {
    const merged = await PDFDocument.create();
    for (const key of ["f8958", "f1040"] as const) {
      const source = await PDFDocument.load(readFileSync(resolve(process.cwd(), `assets/forms/2025/${key}.pdf`)), {
        ignoreEncryption: true,
      });
      await appendDocumentPages(merged, source, source.getPageIndices(), { flatten: false, fieldPrefix: key });
    }
    const mergedBytes = await merged.save();
    const jointParse = parseFiler({ ...FILER, ...SPOUSE });
    if (!jointParse.ok || !jointParse.filer) throw new Error("joint filer parse failed");
    const input = TaxReturnInputSchema.parse({ taxYear: 2025, roundingMode: "wholeDollar", ...form8958Case });
    const bytes = await applyFilerToFederalPacket(mergedBytes, jointParse.filer, false, input);
    const doc = await PDFDocument.load(bytes, { ignoreEncryption: true });
    const p1 = "topmostSubform[0].Page1[0]";
    expect(fieldText(doc, "f8958", `${p1}.f1_1[0]`)).toBe("Testa");
    expect(fieldText(doc, "f8958", `${p1}.f1_2[0]`)).toBe("Syntheticson");
    expect(fieldText(doc, "f8958", `${p1}.SSNCombField[0].f1_3[0]`)).toBe("900123456");
    expect(fieldText(doc, "f8958", `${p1}.f1_4[0]`)).toBe("Spouse");
    expect(fieldText(doc, "f8958", `${p1}.f1_5[0]`)).toBe("SpouseLast");
    expect(fieldText(doc, "f8958", `${p1}.SpouseSSNCombField[0].f1_6[0]`)).toBe("900987654");
    expect(fieldText(doc, "f8958", `${p1}.Table_1-8[0].Header[0].B\\.Allocated[0].SSN-B[0].f1_7[0]`)).toBe("900");
    expect(fieldText(doc, "f8958", `${p1}.Table_1-8[0].Header[0].B\\.Allocated[0].SSN-B[0].f1_8[0]`)).toBe("12");
    expect(fieldText(doc, "f8958", `${p1}.Table_1-8[0].Header[0].B\\.Allocated[0].SSN-B[0].f1_9[0]`)).toBe("3456");
    expect(fieldText(doc, "f8958", `${p1}.Table_1-8[0].Header[0].C\\.Allocated[0].SSN-C[0].f1_10[0]`)).toBe("900");
    expect(fieldText(doc, "f8958", `${p1}.Table_1-8[0].Header[0].C\\.Allocated[0].SSN-C[0].f1_11[0]`)).toBe("98");
    expect(fieldText(doc, "f8958", `${p1}.Table_1-8[0].Header[0].C\\.Allocated[0].SSN-C[0].f1_12[0]`)).toBe("7654");
    const p2 = "topmostSubform[0].Page2[0].Table_9-12[0].Header[0]";
    expect(fieldText(doc, "f8958", `${p2}.B\\.Allocated[0].SSN-B[0].f2_1[0]`)).toBe("900");
    expect(fieldText(doc, "f8958", `${p2}.C\\.Allocated[0].SSN-C[0].f2_6[0]`)).toBe("7654");
    expect(fieldText(doc, "f1040", `${p1}.f1_17[0]`)).toBe("");
    expect(fieldText(doc, "f1040", `${p1}.f1_18[0]`)).toBe("");
    expect(fieldText(doc, "f1040", `${p1}.f1_19[0]`)).toBe("900987654");
  });

  test("accepts spouse filer identity in the local packet for an MFS Form 8958 return", async () => {
    const input = { taxYear: 2025, roundingMode: "wholeDollar", spouseItemizes: false, ...form8958Case };
    const { payload, outputDir, isError } = await runPacket({ input, filer: { ...FILER, ...SPOUSE }, includeState: false });
    expect(isError).toBe(false);
    expect(JSON.stringify(payload)).not.toContain("900-98-7654");
    const federal = await loadPdf(outputDir, "01-federal-1040-packet.pdf");
    expect(fieldText(federal, "f8958", "topmostSubform[0].Page1[0].f1_4[0]")).toBe("Spouse");
    expect(fieldText(federal, "f8958", "topmostSubform[0].Page1[0].f1_5[0]")).toBe("SpouseLast");
    expect(fieldText(federal, "f1040", "topmostSubform[0].Page1[0].f1_17[0]")).toBe("");
    expect(fieldText(federal, "f1040", "topmostSubform[0].Page1[0].f1_19[0]")).toBe("900987654");
  });
});

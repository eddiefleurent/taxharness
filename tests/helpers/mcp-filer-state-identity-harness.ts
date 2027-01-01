import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { expect } from "vitest";
import { parseTaxInput } from "../../src/mcp/core/tools.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { writeStatePackets } from "../../src/mcp/packet/states.js";
import { calculateReturn } from "../../src/tax/engine.js";

export const FILER = {
  firstName: "Testa",
  lastName: "Syntheticson",
  ssn: "900-12-3456",
  streetAddress: "100 Example Way",
  apt: "4B",
  city: "Sacramento",
  state: "ca",
  zip: "958141234",
};

export const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "SpouseLast", spouseSsn: "900-98-7654" };

export type Spot = readonly [field: string, expected: string];

export interface StateCase {
  key: string;
  code: string;
  partYear?: boolean;
  primary: readonly Spot[];
  spouse: readonly Spot[];
  absentOnJoint?: readonly string[];
}

export const EAST_STATE_CASES: readonly StateCase[] = [
  {
    key: "nc_d400",
    code: "NC",
    primary: [
      ["y_d400wf_fname1", "Testa"],
      ["y_d400wf_lname1", "Syntheticson"],
      ["y_d400wf_ssn1", "digits:900123456"],
      ["y_d400wf_add", "100 Example Way"],
      ["y_d400wf_zip", "digits:958141234"],
    ],
    spouse: [
      ["y_d400wf_fname2", "Spouse"],
      ["y_d400wf_lname2", "SpouseLast"],
      ["y_d400wf_ssn2", "digits:900987654"],
    ],
  },
  {
    key: "nc_d400_pn",
    code: "NC",
    partYear: true,
    primary: [
      ["y_d400schpnwf_ssn", "digits:900123456"],
      ["y_d400schpnwf_lname2_PG2", "Synthetics"],
    ],
    spouse: [],
  },
  {
    key: "ny_it201",
    code: "NY",
    primary: [
      ["TP_first_name", "Testa"],
      ["TP_last_name", "Syntheticson"],
      ["TP_SSN", "digits:900123456"],
      ["TP_mail_address", "100 Example Way"],
      ["TP_mail_zip", "digits:958141234"],
    ],
    spouse: [
      ["Spouse_first_name", "Spouse"],
      ["Spouse_last_name", "SpouseLast"],
      ["Spouse_SSN", "digits:900987654"],
    ],
  },
  {
    key: "ny_it203",
    code: "NY",
    partYear: true,
    primary: [
      ["Your first name", "Testa"],
      ["Your last name", "Syntheticson"],
      ["Your SSN", "digits:900123456"],
      ["Mailing address", "100 Example Way"],
    ],
    spouse: [
      ["Spouse's first name", "Spouse"],
      ["Spouse's last name", "SpouseLast"],
      ["Spouse's SSN", "digits:900987654"],
    ],
  },
  {
    key: "nj_1040",
    code: "NJ",
    primary: [
      ["undefined", "9"],
      ["undefined_2", "0"],
      ["Your Social Security Number", "digits:900123456"],
      [
        "Last Name First Name Initial Joint Filers enter first name and middle initial of each Enter spousesCU partners last name ONLY if different",
        "Syntheticson, Testa",
      ],
    ],
    spouse: [
      ["undefined_3", "9"],
      ["undefined_4", "0"],
      [
        "Last Name First Name Initial Joint Filers enter first name and middle initial of each Enter spousesCU partners last name ONLY if different",
        "Syntheticson, Testa & Spouse SpouseLast",
      ],
    ],
  },
  {
    key: "ma_form1",
    code: "MA",
    primary: [
      ["taxpayer's first name", "Testa"],
      ["taxpayer's last name", "Syntheticson"],
      ["taxpayer's social security number", "digits:900123456"],
    ],
    spouse: [
      ["Spouse's first name", "Spouse"],
      ["spouse's last name", "SpouseLast"],
      ["spouse's social security number", "digits:900987654"],
    ],
  },
];

export const CENTRAL_STATE_CASES: readonly StateCase[] = [
  {
    key: "va_760",
    code: "VA",
    primary: [
      ["Your Name", "Testa"],
      ["Last name including suffix", "Syntheticson"],
      ["SSN 1", "digits:900123456"],
      ["SSN 2", "digits:900123456"],
      ["First four letters of last name", "SYNT"],
      ["Address", "100 Example Way 4B"],
    ],
    spouse: [
      ["Spouse Name", "Spouse"],
      ["Spouse Last Name", "SpouseLast"],
      ["Spouse SSN", "digits:900987654"],
      ["First four letters of last name_spouse", "SPOU"],
    ],
  },
  {
    key: "md_502",
    code: "MD",
    primary: [
      ["Enter your first name", "Testa"],
      ["Enter your last name", "Syntheticson"],
      ["Enter social security number", "900123456"],
      ["Enter Current Mailing Address Line 1 (Street No. and Street Name or PO Box)", "100 Example Way"],
      ["Enter Current Mailing Address Line 2 (Street No. and Street Name or PO Box)", "4B"],
      ["Enter city or town", "Sacramento"],
      ["Enter state", "CA"],
      ["Enter zip code + 4", "958141234"],
    ],
    spouse: [
      ["Enter Spouse's First Name", "Spouse"],
      ["Enter Spouse's last name", "SpouseLast"],
      ["Enter spouse's social security number", "900987654"],
    ],
    absentOnJoint: ["Enter spouse's social security number if filing married separately"],
  },
  {
    key: "pa_40",
    code: "PA",
    primary: [
      ["Use all caps to enter taxpayer's first name", "Testa"],
      ["Use all caps to enter taxpayer's last name", "Syntheticson"],
      ["Enter SSN shown first without dashes or spaces", "900123456"],
      ["Use all caps to enter First Line of Address", "100 Example Way"],
      ["Use all caps to enter City or Post Office", "Sacramento"],
      ["Use all caps to enter two character State abbreviation", "CA"],
      ["Enter five digit Zip Code", "95814"],
    ],
    spouse: [
      ["Use all caps to enter spouse's first name", "Spouse"],
      ["Use all caps to enter spouse's last name if different from above", "SpouseLast"],
      ["Enter SSN of spouse without dashes or spaces", "900987654"],
    ],
  },
  {
    key: "ga_500",
    code: "GA",
    primary: [
      ["TP_FIRSTNAME", "Testa"],
      ["TP_LASTNAME", "Syntheticson"],
      ["TP_SSN", "900-12-3456"],
      ["ADDRESS_L1", "100 Example Way"],
      ["ADDRESS_L2", "4B"],
      ["CITY", "Sacramento"],
      ["STATE", "CA"],
      ["ZIP5", "95814-1234"],
    ],
    spouse: [
      ["SP_FIRSTNAME", "Spouse"],
      ["SP_LASTNAME", "SpouseLast"],
      ["SP_SSN", "900-98-7654"],
    ],
  },
  {
    key: "il_1040",
    code: "IL",
    primary: [
      ["step1-A-firstnamemi", "Testa"],
      ["step1-A-lastname", "Syntheticson"],
      ["step1-A-ssn", "900-12-3456"],
      ["step1-A-mailingaddress", "100 Example Way"],
      ["step1-A-aptno", "4B"],
      ["step1-A-city", "Sacramento"],
      ["step1-A-state", "CA"],
      ["step1-A-zip", "digits:958141234"],
    ],
    spouse: [
      ["step1-A-spousefirstnamemi", "Spouse"],
      ["step1-A-spouselastname", "SpouseLast"],
      ["step1-A-spousessn", "900-98-7654"],
    ],
  },
  {
    key: "oh_it1040",
    code: "OH",
    primary: [
      ["TP_FN", "Testa"],
      ["TP_LN", "Syntheticson"],
      ["TP_SSN", "900123456"],
      ["ADDRESS1", "100 Example Way"],
      ["ADDRESS2", "4B"],
      ["CITY", "Sacramento"],
      ["STATE", "CA"],
      ["ZIP", "95814"],
    ],
    spouse: [
      ["SP_FN", "Spouse"],
      ["SP_LN", "SpouseLast"],
      ["SP_SSN", "900987654"],
    ],
    absentOnJoint: ["SP_SSN_SEP"],
  },
];

export const WEST_STATE_CASES: readonly StateCase[] = [
  {
    key: "ca_540",
    code: "CA",
    primary: [
      ["540_form_1003", "Testa"],
      ["540_form_1005", "Syntheticson"],
      ["540_form_1007", "digits:900123456"],
      ["540_form_1015", "100 Example Way"],
      ["540_form_1020", "digits:958141234"],
    ],
    spouse: [
      ["540_form_1008", "Spouse"],
      ["540_form_1010", "SpouseLast"],
      ["540_form_1012", "digits:900987654"],
    ],
  },
  {
    key: "ca_540nr",
    code: "CA",
    partYear: true,
    primary: [
      ["540NR_form_1003", "Testa"],
      ["540NR_form_1005", "Syntheticson"],
      ["540NR_form_1007", "digits:900123456"],
    ],
    spouse: [
      ["540NR_form_1008", "Spouse"],
      ["540NR_form_1010", "SpouseLast"],
      ["540NR_form_1012", "digits:900987654"],
    ],
  },
  {
    key: "mi_1040",
    code: "MI",
    primary: [
      ["Filer's First Name", "Testa"],
      ["Filer's Last Name", "Syntheticson"],
      ["FSSN1", "900"],
      ["FSSN2", "12"],
      ["FSSN3", "3456"],
      ["Home address", "100 Example Way 4B"],
      ["City or town", "Sacramento"],
      ["State", "CA"],
      ["Zip Code", "digits:958141234"],
    ],
    spouse: [
      ["Spouse's First Name", "Spouse"],
      ["Spouse's Last Name", "SpouseLast"],
      ["SpSSN1", "900"],
      ["SpSSN2", "98"],
      ["SpSSN3", "7654"],
    ],
    absentOnJoint: ["Line 7c Spouse Name"],
  },
  {
    key: "co_dr0104",
    code: "CO",
    primary: [
      ["First Name", "Testa"],
      ["Last Name", "Syntheticson"],
      ["Social Security Number", "900-12-3456"],
      ["Physical Street Address 2", "100 Example Way 4B"],
      ["City 4", "Sacramento"],
      ["State 5", "CA"],
      ["ZIP Code 4", "digits:958141234"],
    ],
    spouse: [
      ["Spouse First Name", "Spouse"],
      ["Spouse Last Name", "SpouseLast"],
      ["Spouse Social Security Number", "900-98-7654"],
    ],
  },
  {
    key: "az_140",
    code: "AZ",
    primary: [
      ["Your First Name and Middle Initial", "Testa"],
      ["Your Last Name", "Syntheticson"],
      ["Your SSN", "900-12-3456"],
      ["Current Home Address - number and street, rural route", "100 Example Way"],
      ["Apartment Number", "4B"],
      ["City, Town, Post Office", "Sacramento"],
      ["State", "CA"],
      ["ZIP Code", "digits:958141234"],
    ],
    spouse: [
      ["Spouse's First Name and Middle Initial", "Spouse"],
      ["Spouse's Last Name", "SpouseLast"],
      ["Spouse's SSN", "900-98-7654"],
    ],
  },
  {
    key: "in_it40",
    code: "IN",
    primary: [
      ["Your First Name", "Testa"],
      ["Your Last Name", "Syntheticson"],
      ["SSN 1", "900"],
      ["SSN 2", "12"],
      ["SSN 3", "3456"],
      ["Present Address", "100 Example Way 4B"],
      ["Present City", "Sacramento"],
      ["Present State", "CA"],
      ["Present ZIP", "digits:958141234"],
    ],
    spouse: [
      ["Spouse First Name", "Spouse"],
      ["Spouse Last Name", "SpouseLast"],
      ["Spouse SSN 1", "900"],
      ["Spouse SSN 2", "98"],
      ["Spouse SSN 3", "7654"],
    ],
  },
];

export const ALL_STATE_CASES: readonly StateCase[] = [...EAST_STATE_CASES, ...CENTRAL_STATE_CASES, ...WEST_STATE_CASES];

export function stateInput(code: string, filingStatus: "single" | "mfj", partYear: boolean): Record<string, unknown> {
  return {
    taxYear: 2025,
    filingStatus,
    state: code,
    roundingMode: "wholeDollar",
    ...(code === "MD" ? { mdCounty: "Montgomery" } : {}),
    ...(code === "IN" ? { inCounty: "Marion" } : {}),
    ...(code === "IA" ? { iaSchoolDistrictSurtaxRate: 0 } : {}),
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
    ...(partYear ? { partYearStates: [{ state: code, residency: "part_year", apportionmentRatio: 0.5, residentDays: 182 }] } : {}),
  };
}

export interface PacketPayload {
  error?: string;
  handFillPiiFields: string[];
  attachedForms: string[];
  stateExports: Array<{ code: string; tier: string; templateKeys: string[]; isOfficialForm: boolean }>;
}

export async function runPacket(
  args: Record<string, unknown>,
  dirs: string[],
): Promise<{ payload: PacketPayload; outputDir: string; isError: boolean }> {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-filer-state-"));
  dirs.push(outputDir);
  const res = await dispatchLocalFilingPacket({ outputDir, ...args });
  return { payload: JSON.parse(String(res.content[0]?.text)) as PacketPayload, outputDir, isError: res.isError === true };
}

export async function runStatePacket(
  args: Record<string, unknown>,
  dirs: string[],
): Promise<{ payload: PacketPayload; outputDir: string; isError: boolean }> {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-filer-state-"));
  dirs.push(outputDir);
  const parsed = parseTaxInput(args.input);
  const filer = parseFiler(args.filer);
  if (!parsed.ok || !filer.ok) throw new Error("state packet input rejected");
  const { stateExports, unfilledStatePii } = await writeStatePackets({
    input: parsed.data,
    result: calculateReturn(parsed.data),
    templatesRoot: resolve(process.cwd(), "assets/forms/2025"),
    filer: filer.filer,
    flatten: false,
    outputDir,
    writtenFiles: [],
    files: [],
  });
  return { payload: { handFillPiiFields: unfilledStatePii, attachedForms: [], stateExports }, outputDir, isError: false };
}

const END_TO_END_KEYS = new Set(["nj_1040", "ga_500", "ca_540"]);

export const HAND_FILL_NO_BANK = [
  "Bank routing & account number (for direct deposit or debit)",
  "Signature(s), date, and occupation(s) (both spouses must sign if MFJ)",
] as const;

export async function loadPdf(dir: string, name: string): Promise<PDFDocument> {
  return PDFDocument.load(readFileSync(join(dir, name)), { ignoreEncryption: true });
}

export function fieldText(doc: PDFDocument, key: string, field: string): string | undefined {
  try {
    return doc.getForm().getTextField(`${key}.${field}`).getText() ?? "";
  } catch {
    return undefined;
  }
}

export function expectField(doc: PDFDocument, key: string, field: string, expected: string): void {
  const actual = fieldText(doc, key, field);
  if (expected.startsWith("digits:")) {
    expect((actual ?? "").replace(/[^0-9]/g, ""), `${key}.${field}`).toBe(expected.slice("digits:".length));
  } else {
    expect(actual, `${key}.${field}`).toBe(expected);
  }
}

export function expectEmpty(doc: PDFDocument, key: string, field: string): void {
  expect(fieldText(doc, key, field) ?? "", `${key}.${field}`).toBe("");
}

export async function verifyStateIdentityCase(stateCase: StateCase): Promise<void> {
  const dirs: string[] = [];
  const isFullPacket = END_TO_END_KEYS.has(stateCase.key);
  const expectedHandFill = isFullPacket ? [...HAND_FILL_NO_BANK] : [];
  const run = isFullPacket ? runPacket : runStatePacket;
  try {
    const [single, joint] = await Promise.all([
      run({ input: stateInput(stateCase.code, "single", stateCase.partYear === true), filer: FILER }, dirs),
      run({ input: stateInput(stateCase.code, "mfj", stateCase.partYear === true), filer: { ...FILER, ...SPOUSE } }, dirs),
    ]);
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
    const [singleDoc, jointDoc] = await Promise.all([
      loadPdf(single.outputDir, `02-state-${stateCase.code}-packet.pdf`),
      loadPdf(joint.outputDir, `02-state-${stateCase.code}-packet.pdf`),
    ]);
    for (const [field, expected] of stateCase.primary) expectField(singleDoc, stateCase.key, field, expected);
    const primaryFields = new Set(stateCase.primary.map(([field]) => field));
    for (const [field] of stateCase.spouse) {
      if (!primaryFields.has(field)) expectEmpty(singleDoc, stateCase.key, field);
    }
    for (const field of stateCase.absentOnJoint ?? []) expectEmpty(singleDoc, stateCase.key, field);

    if (joint.isError) throw new Error(JSON.stringify(joint.payload));
    expect(joint.payload.handFillPiiFields, `${stateCase.key} mfj`).toEqual(expectedHandFill);
    expect(JSON.stringify(joint.payload)).not.toContain("900-98-7654");
    expect(JSON.stringify(joint.payload)).not.toContain("Syntheticson");
    for (const [field, expected] of stateCase.primary) {
      if (stateCase.key === "nj_1040" && field.startsWith("Last Name First")) continue;
      expectField(jointDoc, stateCase.key, field, expected);
    }
    for (const [field, expected] of stateCase.spouse) expectField(jointDoc, stateCase.key, field, expected);
    for (const field of stateCase.absentOnJoint ?? []) expectEmpty(jointDoc, stateCase.key, field);
  } finally {
    for (const dir of dirs) rmSync(dir, { recursive: true, force: true });
  }
}

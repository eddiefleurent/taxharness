import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream, PDFTextField } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { MCP_TOOLS } from "../../src/mcp/core/server.js";
import { dispatchToolCall } from "../../src/mcp/core/tools.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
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
  routingNumber: "011000015",
  accountNumber: "0012345678",
  accountType: "savings",
};

const SPOUSE = { spouseFirstName: "Spouse", spouseLastName: "Syntheticson", spouseSsn: "900-98-7654" };

const BASE_INPUT = {
  taxYear: 2025,
  filingStatus: "single",
  state: "CA",
  roundingMode: "wholeDollar",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme",
      box1WagesCents: 8_500_000,
      box2FedWithheldCents: 900_000,
      box3SsWagesCents: 8_500_000,
      state: "CA",
      box16StateWagesCents: 8_500_000,
      box17StateWithheldCents: 400_000,
    },
  ],
  form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
};

const SCHEDULES_INPUT = {
  ...BASE_INPUT,
  form1099Necs: [{ id: "n1", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: 4_000_000 }],
  form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: 150_000 }],
  form1099Divs: [{ id: "d1", payer: "Fund", box1aOrdinaryDividendsCents: 100_000, box1bQualifiedDividendsCents: 80_000 }],
  capitalLots: [
    { id: "l1", source: "1099-b", broker: "Broker", description: "Lot", term: "long", proceedsCents: 0, costBasisCents: 500_000 },
  ],
};

function allText(pdf: PDFDocument): string {
  return pdf
    .getPages()
    .flatMap((page) => {
      const contents = page.node.lookup(PDFName.of("Contents"));
      const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
      return refs.flatMap((ref) => {
        const stream = ref instanceof PDFRawStream ? ref : pdf.context.lookup(ref);
        if (!(stream instanceof PDFRawStream)) return [];
        const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
        return [...operators.matchAll(/<([\dA-F]+)> Tj/g)].map((m) => Buffer.from(m[1]!, "hex").toString("latin1"));
      });
    })
    .join(" ");
}

interface PacketPayload {
  error?: string;
  identityPrefilled?: boolean;
  handFillPiiFields: string[];
  attachedForms: string[];
}

async function runPacket(args: Record<string, unknown>) {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-filer-"));
  dirs.push(outputDir);
  const res = await dispatchLocalFilingPacket({ outputDir, ...args });
  return { res, outputDir, payload: JSON.parse(String(res.content[0]?.text)) as PacketPayload };
}

async function loadPdf(dir: string, name: string): Promise<PDFDocument> {
  return PDFDocument.load(readFileSync(join(dir, name)), { ignoreEncryption: true });
}

function text(doc: PDFDocument, name: string): string | undefined {
  return doc.getForm().getTextField(name).getText();
}

describe("local filing packet identity fill", () => {
  test("fills Form 1040, attached schedules, and CA 540 identity fields from filer", async () => {
    const { res, outputDir, payload } = await runPacket({ input: SCHEDULES_INPUT, filer: FILER });
    if (res.isError) throw new Error(JSON.stringify(payload));
    expect(payload.identityPrefilled).toBe(true);
    expect(payload.handFillPiiFields).toEqual(["Signature(s), date, and occupation(s) (both spouses must sign if MFJ)"]);
    expect(JSON.stringify(payload)).not.toContain("900-12-3456");
    expect(JSON.stringify(payload)).not.toContain("Syntheticson");

    const federal = await loadPdf(outputDir, "01-federal-1040-packet.pdf");
    const p1 = "topmostSubform[0].Page1[0]";
    expect(text(federal, `f1040.${p1}.f1_14[0]`)).toBe("Testa");
    expect(text(federal, `f1040.${p1}.f1_15[0]`)).toBe("Syntheticson");
    expect(text(federal, `f1040.${p1}.f1_16[0]`)).toBe("900123456");
    expect(text(federal, `f1040.${p1}.Address_ReadOrder[0].f1_20[0]`)).toBe("100 Example Way");
    expect(text(federal, `f1040.${p1}.Address_ReadOrder[0].f1_21[0]`)).toBe("4B");
    expect(text(federal, `f1040.${p1}.Address_ReadOrder[0].f1_22[0]`)).toBe("Sacramento");
    expect(text(federal, `f1040.${p1}.Address_ReadOrder[0].f1_23[0]`)).toBe("CA");
    expect(text(federal, `f1040.${p1}.Address_ReadOrder[0].f1_24[0]`)).toBe("95814-1234");
    const p2 = "topmostSubform[0].Page2[0]";
    expect(text(federal, `f1040.${p2}.RoutingNo[0].f2_32[0]`)).toBe("011000015");
    expect(text(federal, `f1040.${p2}.AccountNo[0].f2_33[0]`)).toBe("0012345678");
    expect(federal.getForm().getCheckBox(`f1040.${p2}.c2_16[1]`).isChecked()).toBe(true);
    expect(federal.getForm().getCheckBox(`f1040.${p2}.c2_16[0]`).isChecked()).toBe(false);

    const headers: Array<[string, string, string]> = [
      ["f1040sb", "f1_01[0]", "f1_02[0]"],
      ["f1040sc", "f1_1[0]", "f1_2[0]"],
      ["f1040sd", "f1_1[0]", "f1_2[0]"],
      ["f8949", "f1_01[0]", "f1_02[0]"],
      ["f1040sse", "f1_1[0]", "f1_2[0]"],
      ["f8995", "f1_01[0]", "f1_02[0]"],
    ];
    for (const [key, nameField, ssnField] of headers) {
      expect(text(federal, `${key}.${p1}.${nameField}`), `${key} name`).toBe("Testa Syntheticson");
      expect(text(federal, `${key}.${p1}.${ssnField}`), `${key} ssn`).toBe("900-12-3456");
    }
    expect(text(federal, `f8949.topmostSubform[0].Page2[0].f2_02[0]`)).toBe("900-12-3456");

    const state = await loadPdf(outputDir, "02-state-CA-packet.pdf");
    expect(text(state, "ca_540.540_form_1003")).toBe("Testa");
    expect(text(state, "ca_540.540_form_1005")).toBe("Syntheticson");
    expect(text(state, "ca_540.540_form_1007")).toBe("900-12-3456");
    expect(text(state, "ca_540.540_form_1015")).toBe("100 Example Way");
    expect(text(state, "ca_540.540_form_1018")).toBe("Sacramento");
    expect(text(state, "ca_540.540_form_1019")).toBe("CA");
    expect(text(state, "ca_540.540_form_1020")).toBe("95814-1234");
    expect(text(state, "ca_540.540_form_2001")).toBe("Testa Syntheticson");
    expect(text(state, "ca_540.540_form_2002")).toBe("900-12-3456");
  });

  test("fills spouse identity on joint returns and the spouse copy of Schedule SE", async () => {
    const input = {
      ...SCHEDULES_INPUT,
      filingStatus: "mfj",
      form1099Necs: [{ id: "n1", payer: "Client", owner: "spouse", box1NonemployeeCompensationCents: 4_000_000 }],
    };
    const { res, outputDir, payload } = await runPacket({ input, filer: { ...FILER, ...SPOUSE } });
    if (res.isError) throw new Error(JSON.stringify(payload));
    const federal = await loadPdf(outputDir, "01-federal-1040-packet.pdf");
    const p1 = "topmostSubform[0].Page1[0]";
    expect(text(federal, `f1040.${p1}.f1_17[0]`)).toBe("Spouse");
    expect(text(federal, `f1040.${p1}.f1_19[0]`)).toBe("900987654");
    expect(text(federal, `f1040sb.${p1}.f1_01[0]`)).toBe("Testa Syntheticson & Spouse Syntheticson");
    const seTexts = federal
      .getForm()
      .getFields()
      .filter((field): field is PDFTextField => field instanceof PDFTextField && field.getName().startsWith("f1040sse"))
      .map((field) => field.getText());
    expect(seTexts).toContain("Spouse Syntheticson");
    expect(seTexts).toContain("900-98-7654");
    const state = await loadPdf(outputDir, "02-state-CA-packet.pdf");
    expect(text(state, "ca_540.540_form_1008")).toBe("Spouse");
    expect(text(state, "ca_540.540_form_1012")).toBe("900-98-7654");
  });

  it("rejects mismatched joint/single filer spouse fields and never echoes unknown key names", async () => {
    const mfsMissingSpouse = await runPacket({ input: { ...SCHEDULES_INPUT, filingStatus: "mfj" }, filer: FILER });
    expect(mfsMissingSpouse.res.isError).toBe(true);
    expect(String(mfsMissingSpouse.payload.error)).toContain("spouse");

    const singleWithSpouse = await runPacket({ input: SCHEDULES_INPUT, filer: { ...FILER, ...SPOUSE } });
    expect(singleWithSpouse.res.isError).toBe(true);
    expect(String(singleWithSpouse.payload.error)).toContain("non-joint");

    const badKey = await runPacket({ input: SCHEDULES_INPUT, filer: { ...FILER, secretSsnKey900123456: "x" } });
    expect(badKey.res.isError).toBe(true);
    expect(String(badKey.payload.error)).not.toContain("secretSsnKey900123456");
  });

  test("keeps filled values when flatten is requested and never writes the SSN to the cover checklist", async () => {
    const { res, outputDir, payload } = await runPacket({ input: SCHEDULES_INPUT, filer: FILER, flatten: true });
    if (res.isError) throw new Error(JSON.stringify(payload));
    const federal = await loadPdf(outputDir, "01-federal-1040-packet.pdf");
    expect(federal.getForm().getFields()).toHaveLength(0);
    const federalText = allText(federal);
    expect(federalText).not.toContain("on each attached form");
    const flattenedStreams = federal.context
      .enumerateIndirectObjects()
      .flatMap(([, obj]) => {
        if (!(obj instanceof PDFRawStream)) return [];
        const ops = Buffer.from(decodePDFRawStream(obj).decode()).toString("ascii");
        return [...ops.matchAll(/<([\dA-F]+)> Tj/g)].map((m) => Buffer.from(m[1]!, "hex").toString("latin1"));
      })
      .join(" ");
    expect(flattenedStreams).toContain("Testa Syntheticson");
    expect(flattenedStreams).toContain("900-12-3456");
    expect(flattenedStreams).toContain("100 Example Way");
    const cover = allText(await loadPdf(outputDir, "00-cover-checklist.pdf"));
    expect(cover).toContain("Identity fields pre-filled locally: verify Name, SSN, address, and direct-deposit details");
    expect(cover).not.toContain("hand-write");
    expect(cover).not.toContain("900-12-3456");
    expect(cover).not.toContain("900123456");
  });

  test("keeps the hand-fill reminder and lists every attached form when filer is omitted", async () => {
    const input = {
      ...SCHEDULES_INPUT,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
      },
    };
    const { res, outputDir, payload } = await runPacket({ input });
    if (res.isError) throw new Error(JSON.stringify(payload));
    expect(payload.identityPrefilled).toBe(false);
    expect(payload.attachedForms).toEqual(expect.arrayContaining(["f1040", "f1040sb", "f1040sd", "f8949", "f1040sc", "f1040sse"]));
    expect(payload.handFillPiiFields.length).toBeGreaterThan(0);
    const federal = await loadPdf(outputDir, "01-federal-1040-packet.pdf");
    expect(text(federal, "f1040.topmostSubform[0].Page1[0].f1_16[0]") ?? "").toBe("");
    const cover = allText(await loadPdf(outputDir, "00-cover-checklist.pdf"));
    expect(cover).toContain("HAND-WRITE");
    for (const label of ["Schedule B", "Schedule D", "Form 8949"]) expect(cover).toContain(label);
    expect(payload.attachedForms).toContain("f1040s8");
    expect(cover).toContain("Schedule 8812");
    const footer = allText(federal);
    for (const label of ["Schedule B", "Schedule D", "Form 8949", "Schedule 8812"]) expect(footer).toContain(label);
  });

  test("checks Schedule D line 22 Yes when qualified dividends accompany a loss", async () => {
    const input = { ...BASE_INPUT, form1099Divs: SCHEDULES_INPUT.form1099Divs, capitalLots: SCHEDULES_INPUT.capitalLots };
    const { res, outputDir, payload } = await runPacket({ input });
    if (res.isError) throw new Error(JSON.stringify(payload));
    const form = (await loadPdf(outputDir, "01-federal-1040-packet.pdf")).getForm();
    expect(form.getCheckBox("f1040sd.topmostSubform[0].Page2[0].c2_3[0]").isChecked()).toBe(true);
    expect(form.getCheckBox("f1040sd.topmostSubform[0].Page2[0].c2_3[1]").isChecked()).toBe(false);
  });

  it("rejects malformed filer input without echoing values", async () => {
    for (const filer of [
      { ...FILER, ssn: "123-45-678" },
      { ...FILER, spouseFirstName: "Only" },
      { ...FILER, routingNumber: undefined },
      { ...FILER, zip: "9581" },
      { ...FILER, extra: "SecretValue" },
    ]) {
      const { res, outputDir, payload } = await runPacket({ input: BASE_INPUT, filer });
      expect(res.isError).toBe(true);
      expect(String(payload.error)).toContain("Invalid filer");
      const serialized = JSON.stringify(payload);
      for (const secret of ["123-45-678", "SecretValue", "Syntheticson", "011000015"]) expect(serialized).not.toContain(secret);
      expect(() => readFileSync(join(outputDir, "01-federal-1040-packet.pdf"))).toThrow();
    }
  });

  it("never exposes filer on HTTP MCP tools", () => {
    expect(JSON.stringify(MCP_TOOLS)).not.toContain("filer");
    expect(MCP_TOOLS.map((tool) => tool.name)).not.toContain("taxharness_filing_packet");
    const response = dispatchToolCall("taxharness_transfer_sheet", { input: BASE_INPUT, filer: FILER });
    expect(JSON.stringify(response)).not.toContain("Syntheticson");
    expect(JSON.stringify(response)).not.toContain("900-12-3456");
  });
});

import { readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { PDFDocument } from "pdf-lib";
import { afterEach, describe, expect } from "vitest";
import { appendDocumentPages } from "../../src/export/index.js";
import { applyFilerToFederalPacket } from "../../src/mcp/filer/fields.js";
import { parseFiler } from "../../src/mcp/filer/input.js";
import {
  EAST_STATE_CASES,
  FILER,
  fieldText,
  loadPdf,
  runPacket,
  SPOUSE,
  type StateCase,
  verifyStateIdentityCase,
} from "../helpers/mcp-filer-state-identity-harness.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("state filer identity auto-fill over real 2025 PDFs (east)", () => {
  test.each(EAST_STATE_CASES)(
    "$key fills primary identity on single and spouse identity only on MFJ with no hand-fill warnings",
    async (stateCase: StateCase) => {
      await verifyStateIdentityCase(stateCase);
    },
    120_000,
  );
});

describe("federal filer identity on Form 8801 and Schedule R", () => {
  test("pre-fills Form 8801 name and SSN in the filing packet", async () => {
    const input = {
      taxYear: 2025,
      filingStatus: "single",
      state: "CA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          box1WagesCents: 20_000_000,
          box2FedWithheldCents: 3_500_000,
          state: "CA",
          box16StateWagesCents: 20_000_000,
          box17StateWithheldCents: 900_000,
        },
      ],
      priorYearAmtCreditCents: 800_000,
    };
    const { payload, outputDir, isError } = await runPacket({ input, filer: FILER }, dirs);
    expect(isError).toBe(false);
    expect(payload.attachedForms).toContain("f8801");
    expect(payload.handFillPiiFields).toEqual([
      "Bank routing & account number (for direct deposit or debit)",
      "Signature(s), date, and occupation(s) (both spouses must sign if MFJ)",
    ]);
    const federal = await loadPdf(outputDir, "01-federal-1040-packet.pdf");
    expect(fieldText(federal, "f8801", "topmostSubform[0].Page1[0].f1_1[0]")).toBe("Testa Syntheticson");
    expect(fieldText(federal, "f8801", "topmostSubform[0].Page1[0].f1_2[0]")).toBe("900-12-3456");
  });

  test("pre-fills Schedule R name and SSN, joint on MFJ", async () => {
    const source = await PDFDocument.load(readFileSync(resolve(process.cwd(), "assets/forms/2025/f1040sr.pdf")), {
      ignoreEncryption: true,
    });
    const merged = await PDFDocument.create();
    await appendDocumentPages(merged, source, source.getPageIndices(), { flatten: false, fieldPrefix: "f1040sr" });
    const mergedBytes = await merged.save();
    const singleParse = parseFiler(FILER);
    if (!singleParse.ok || !singleParse.filer) throw new Error("filer parse failed");
    const singleBytes = await applyFilerToFederalPacket(mergedBytes, singleParse.filer, false);
    const singleDoc = await PDFDocument.load(singleBytes, { ignoreEncryption: true });
    expect(fieldText(singleDoc, "f1040sr", "topmostSubform[0].Page1[0].f1_1[0]")).toBe("Testa Syntheticson");
    expect(fieldText(singleDoc, "f1040sr", "topmostSubform[0].Page1[0].f1_2[0]")).toBe("900-12-3456");

    const jointParse = parseFiler({ ...FILER, ...SPOUSE });
    if (!jointParse.ok || !jointParse.filer) throw new Error("joint filer parse failed");
    const jointBytes = await applyFilerToFederalPacket(mergedBytes, jointParse.filer, false);
    const jointDoc = await PDFDocument.load(jointBytes, { ignoreEncryption: true });
    expect(fieldText(jointDoc, "f1040sr", "topmostSubform[0].Page1[0].f1_1[0]")).toBe("Testa Syntheticson & Spouse SpouseLast");
    expect(fieldText(jointDoc, "f1040sr", "topmostSubform[0].Page1[0].f1_2[0]")).toBe("900-12-3456");
  });
});

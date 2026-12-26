import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { form8949PrintedDate } from "../../src/export/federal/f8949-fields.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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

const input = {
  taxYear: 2025,
  filingStatus: "single",
  state: "CA",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  roundingMode: "wholeDollar",
  w2s: [
    {
      id: "w1",
      owner: "primary",
      employer: "Acme",
      box1WagesCents: 8_500_000,
      box2FedWithheldCents: 900_000,
      state: "CA",
      box16StateWagesCents: 8_500_000,
      box17StateWithheldCents: 400_000,
    },
  ],
  form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
};

describe("taxharness_filing_packet output safety and cover checklist", () => {
  it("rejects relative outputDir values without writing anything", async () => {
    for (const outputDir of ["packet-out", "./packet-out", "tmp/packet"]) {
      const res = await dispatchLocalFilingPacket({ input, outputDir });
      expect(res.isError).toBe(true);
      expect(JSON.stringify(res)).toContain("absolute path");
    }
  });

  test("writes a state summary and portal pointer on the cover checklist", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-packet-"));
    dirs.push(outputDir);
    const res = await dispatchLocalFilingPacket({ input, outputDir });
    if (res.isError) throw new Error(JSON.stringify(res));
    expect(readdirSync(outputDir)).toContain("00-cover-checklist.pdf");
    const cover = await PDFDocument.load(readFileSync(join(outputDir, "00-cover-checklist.pdf")));
    const text = allText(cover);
    expect(text).toContain("STATE SUMMARY");
    expect(text).toContain("CA:");
    expect(text).toContain("state revenue department website");
    expect(text).toContain("hand-write on each official state form");
  });

  test("resolves official IRS templates when process.cwd() is not the repository root", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-packet-cwd-"));
    dirs.push(outputDir);
    const prevCwd = process.cwd();
    try {
      process.chdir(tmpdir());
      const res = await dispatchLocalFilingPacket({ input, outputDir });
      if (res.isError) throw new Error(JSON.stringify(res));
      expect(readdirSync(outputDir)).toEqual(expect.arrayContaining(["00-cover-checklist.pdf", "01-federal-1040-packet.pdf"]));
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("prints ISO lot dates as MM/DD/YYYY on Form 8949", () => {
    expect(form8949PrintedDate("2025-03-07")).toBe("03/07/2025");
    expect(form8949PrintedDate("VARIOUS")).toBe("VARIOUS");
    expect(form8949PrintedDate(undefined)).toBeUndefined();
  });
});

const FilingPacketPayloadSchema = z.object({
  outputDir: z.string(),
  files: z.array(z.object({ kind: z.string(), path: z.string(), bytes: z.number(), isOfficialForm: z.boolean() })),
  attachedForms: z.array(z.string()),
  identityPrefilled: z.boolean(),
  vouchers: z.object({ balanceDueCents: z.number(), estimatedTaxThresholdMet: z.boolean(), totalEstimatedTaxCents: z.number() }),
  stateExports: z.array(z.object({ code: z.string(), tier: z.string(), formName: z.string(), isOfficialForm: z.boolean() })),
  handFillPiiFields: z.array(z.string()),
  warnings: z.array(z.string()).optional(),
  worksheetNotice: z.string().optional(),
});

function parsePayload(res: Awaited<ReturnType<typeof dispatchLocalFilingPacket>>): z.infer<typeof FilingPacketPayloadSchema> {
  if (res.isError) throw new Error(JSON.stringify(res));
  return FilingPacketPayloadSchema.parse(JSON.parse(res.content[0]?.text ?? "{}"));
}

const SINGLE_2026_NO_STATE = {
  taxYear: 2026,
  filingStatus: "single",
  state: "none",
  federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
  roundingMode: "wholeDollar",
  w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 8_500_000, box2FedWithheldCents: 1_200_000 }],
  form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
};

const VALID_SINGLE_FILER = {
  firstName: "Ada",
  lastName: "Byron",
  ssn: "123-45-6789",
  streetAddress: "1 Main St",
  city: "Springfield",
  state: "IL",
  zip: "62701",
};

describe("taxharness_filing_packet non-AcroForm tax year fallback (2026)", () => {
  it.each([2022, 2023, 2024, 2026])("exports a transfer-sheet PDF and cover checklist for a single no-state %i return", async (taxYear) => {
    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-packet-nostate-"));
    dirs.push(outputDir);
    const payload = parsePayload(await dispatchLocalFilingPacket({ input: { ...SINGLE_2026_NO_STATE, taxYear }, outputDir }));
    const written = readdirSync(outputDir).sort();
    expect(written).toEqual(["00-cover-checklist.pdf", "01-federal-transfer-sheet-DO-NOT-MAIL.pdf"]);
    const federalFile = payload.files.find((f) => f.kind === "federal_packet");
    expect(federalFile?.isOfficialForm).toBe(false);
    expect(federalFile?.path).toBe(join(outputDir, "01-federal-transfer-sheet-DO-NOT-MAIL.pdf"));
    expect((federalFile?.bytes ?? 0) > 0).toBe(true);
    expect(payload.attachedForms).toEqual([]);
    expect(payload.identityPrefilled).toBe(false);
    expect(payload.stateExports).toEqual([]);
    expect(payload.warnings?.some((w) => /transfer sheet/i.test(w))).toBe(true);
    const cover = await PDFDocument.load(readFileSync(join(outputDir, "00-cover-checklist.pdf")));
    const coverText = allText(cover);
    expect(coverText).not.toContain("Write on every attached form: .");
    expect(coverText).toContain("01-federal-transfer-sheet-DO-NOT-MAIL.pdf");
    const federalDoc = await PDFDocument.load(readFileSync(join(outputDir, "01-federal-transfer-sheet-DO-NOT-MAIL.pdf")));
    expect(federalDoc.getPageCount()).toBeGreaterThan(0);
  });

  it("writes a state calculation worksheet for a 2026 return with state tax", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-packet-2026-state-"));
    dirs.push(outputDir);
    const input2026Ca = { ...input, taxYear: 2026 };
    const payload = parsePayload(await dispatchLocalFilingPacket({ input: input2026Ca, outputDir }));
    const written = readdirSync(outputDir).sort();
    expect(written).toEqual([
      "00-cover-checklist.pdf",
      "01-federal-transfer-sheet-DO-NOT-MAIL.pdf",
      "02-state-CA-worksheet-DO-NOT-MAIL.pdf",
    ]);
    const stateFile = payload.files.find((f) => f.kind === "state_worksheet");
    expect(stateFile?.isOfficialForm).toBe(false);
    expect(payload.stateExports).toHaveLength(1);
    expect(payload.stateExports[0]?.code).toBe("CA");
    expect(payload.stateExports[0]?.tier).toBe("worksheet");
    expect(payload.stateExports[0]?.isOfficialForm).toBe(false);
    expect(typeof payload.worksheetNotice).toBe("string");
  });

  it("skips standalone Form 8949 with a warning for 2026 returns containing capitalLots", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-packet-2026-lots-"));
    dirs.push(outputDir);
    const inputWithLots = {
      ...SINGLE_2026_NO_STATE,
      capitalLots: [
        {
          id: "lot-1",
          broker: "Broker",
          description: "10 SH ACME",
          source: "1099-b",
          term: "short",
          covered: false,
          proceedsCents: 200_000,
          costBasisCents: 150_000,
        },
      ],
    };
    const payload = parsePayload(await dispatchLocalFilingPacket({ input: inputWithLots, outputDir }));
    expect(readdirSync(outputDir)).not.toContain("03-form-8949-freetaxusa.pdf");
    expect(payload.files.some((f) => f.kind === "form_8949_attachment")).toBe(false);
    expect(payload.warnings?.some((w) => /Form 8949/i.test(w))).toBe(true);
  });

  it("computes voucher summary and surfaces skipped-voucher warnings for 2026 balance-due and extension returns", async () => {
    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-packet-2026-vouchers-"));
    dirs.push(outputDir);
    const balanceDue2026 = {
      ...SINGLE_2026_NO_STATE,
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 20_000_000, box2FedWithheldCents: 0 }],
    };
    const payload = parsePayload(
      await dispatchLocalFilingPacket({ input: balanceDue2026, outputDir, includeVouchers: true, includeExtension4868: true }),
    );
    expect(payload.vouchers.balanceDueCents).toBeGreaterThan(0);
    expect(readdirSync(outputDir).sort()).toEqual(["00-cover-checklist.pdf", "01-federal-transfer-sheet-DO-NOT-MAIL.pdf"]);
    expect(payload.warnings?.some((w) => /Form 1040-V/i.test(w))).toBe(true);
    expect(payload.warnings?.some((w) => /Form 4868/i.test(w))).toBe(true);
  });

  it("validates filer on 2026 returns while reporting identityPrefilled false without prefill", async () => {
    const invalidDir = mkdtempSync(join(tmpdir(), "taxharness-packet-2026-bad-filer-"));
    dirs.push(invalidDir);
    const badRes = await dispatchLocalFilingPacket({
      input: SINGLE_2026_NO_STATE,
      outputDir: invalidDir,
      filer: { ...VALID_SINGLE_FILER, spouseFirstName: "Grace", spouseLastName: "Hopper", spouseSsn: "987-65-4321" },
    });
    expect(badRes.isError).toBe(true);
    expect(JSON.stringify(badRes)).toContain("spouse fields cannot be provided");

    const outputDir = mkdtempSync(join(tmpdir(), "taxharness-packet-2026-filer-"));
    dirs.push(outputDir);
    const payload = parsePayload(await dispatchLocalFilingPacket({ input: SINGLE_2026_NO_STATE, outputDir, filer: VALID_SINGLE_FILER }));
    expect(payload.identityPrefilled).toBe(false);
    expect(payload.attachedForms).toEqual([]);
    expect(payload.handFillPiiFields.length).toBeGreaterThan(0);
    const cover = await PDFDocument.load(readFileSync(join(outputDir, "00-cover-checklist.pdf")));
    const coverText = allText(cover);
    expect(coverText).not.toContain("Identity fields pre-filled locally");
    expect(coverText).toContain("01-federal-transfer-sheet-DO-NOT-MAIL.pdf");
  });
});

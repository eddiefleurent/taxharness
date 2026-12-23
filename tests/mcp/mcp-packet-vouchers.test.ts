import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodePDFRawStream, ParseSpeeds, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { afterEach, describe, expect, it } from "vitest";
import { FORM_1040ES_VOUCHER_FIELDS } from "../../src/export/federal/f1040es-fields.js";
import { FORM_1040V_FIELDS } from "../../src/export/federal/f1040v-fields.js";
import { FORM_4868_FIELDS } from "../../src/export/federal/f4868-fields.js";
import type { McpToolCallResult } from "../../src/mcp/core/protocol.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import { app, type Env } from "../../src/server/app.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const HAS_TEMPLATES = ["f1040v", "f4868", "f1040es"].every((key) => existsSync(resolve(process.cwd(), `assets/forms/2025/${key}.pdf`)));

function tmpOut(): string {
  const dir = mkdtempSync(join(tmpdir(), "taxharness-vouchers-"));
  dirs.push(dir);
  return dir;
}

function owesInput(filingStatus: "single" | "mfj" = "single", withholdingCents = 0): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    filingStatus,
    state: "none",
    roundingMode: "wholeDollar",
    federalDependentCredits: { primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false, dependents: [] },
    w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 200_000_00, box2FedWithheldCents: withholdingCents }],
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
  };
}

const SINGLE_FILER = {
  firstName: "Ada",
  lastName: "Byron",
  ssn: "123-45-6789",
  streetAddress: "1 Main St",
  city: "Springfield",
  state: "IL",
  zip: "62701",
};

const JOINT_FILER = { ...SINGLE_FILER, spouseFirstName: "Grace", spouseLastName: "Hopper", spouseSsn: "987-65-4321" };

interface PacketPayload {
  outputDir: string;
  files: Array<{ kind: string; path: string; bytes: number; isOfficialForm: boolean }>;
  vouchers: { balanceDueCents: number; estimatedTaxThresholdMet: boolean; totalEstimatedTaxCents: number };
}

function payloadOf(res: McpToolCallResult): PacketPayload {
  if (res.isError) throw new Error(res.content[0]?.text ?? "packet failed");
  return JSON.parse(res.content[0]?.text ?? "{}") as PacketPayload;
}

function fileByKind(payload: PacketPayload, kind: string) {
  const file = payload.files.find((f) => f.kind === kind);
  if (!file) throw new Error(`missing file kind ${kind}`);
  return file;
}

function parseFieldCents(text: string | undefined): bigint {
  if (!text) return 0n;
  const neg = text.startsWith("-") || text.startsWith("(");
  const [whole = "0", frac = ""] = text.replace(/[-(),]/g, "").split(".");
  const value = BigInt(whole) * 100n + BigInt(`${frac}00`.slice(0, 2));
  return neg ? -value : value;
}

async function readFields(path: string) {
  const doc = await PDFDocument.load(readFileSync(path), { parseSpeed: ParseSpeeds.Fastest });
  const form = doc.getForm();
  const cents = (name: string): bigint => {
    const text = form.getTextField(name).getText() ?? "";
    if (!text) return 0n;
    const neg = text.startsWith("-") || text.startsWith("(");
    const [whole = "0", frac = ""] = text.replace(/[-(),]/g, "").split(".");
    const value = BigInt(whole) * 100n + BigInt(`${frac}00`.slice(0, 2));
    return neg ? -value : value;
  };
  return { doc, text: (name: string) => form.getTextField(name).getText() ?? "", cents };
}

async function coverTextOf(payload: PacketPayload): Promise<string> {
  const doc = await PDFDocument.load(readFileSync(fileByKind(payload, "cover_checklist").path));
  return doc
    .getPages()
    .flatMap((page) => {
      const contents = page.node.lookup(PDFName.of("Contents"));
      const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
      return refs.flatMap((ref) => {
        const stream = ref instanceof PDFRawStream ? ref : doc.context.lookup(ref);
        if (!(stream instanceof PDFRawStream)) return [];
        const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
        return [...operators.matchAll(/<([\dA-F]+)> Tj/g)].map((m) => Buffer.from(m[1]!, "hex").toString("latin1"));
      });
    })
    .join(" ");
}

describe.skipIf(!HAS_TEMPLATES)("taxharness_filing_packet payment, extension and quarterly vouchers", () => {
  it("writes Form 1040-V and Form 1040-ES by default when balance is due, without Form 4868", async () => {
    const outputDir = tmpOut();
    const payload = payloadOf(await dispatchLocalFilingPacket({ input: owesInput(), outputDir, filer: SINGLE_FILER }));
    expect(payload.vouchers.balanceDueCents).toBeGreaterThan(0);
    expect(payload.vouchers.estimatedTaxThresholdMet).toBe(true);
    expect(payload.files.map((f) => f.kind)).not.toContain("form_4868_extension");
    const voucher1040v = fileByKind(payload, "form_1040v_voucher");
    expect(voucher1040v.path).toContain("04-form-1040v-payment-voucher.pdf");
    expect(voucher1040v.isOfficialForm).toBe(true);
    expect(existsSync(voucher1040v.path)).toBe(true);
    const request = await readFields(voucher1040v.path);
    expect(request.doc.getPageCount()).toBe(1);
    expect(request.cents(FORM_1040V_FIELDS.amount)).toBe(BigInt(payload.vouchers.balanceDueCents));
    expect(request.text(FORM_1040V_FIELDS.ssn)).toBe("123456789");
    expect(request.text(FORM_1040V_FIELDS.spouseSsn)).toBe("");
    expect(request.text(FORM_1040V_FIELDS.lastName)).toBe("Byron");
    const quarterly = fileByKind(payload, "form_1040es_quarterly");
    expect(quarterly.path).toContain("06-form-1040es-quarterly.pdf");
    const es = await readFields(quarterly.path);
    expect(es.doc.getPageCount()).toBe(2);
    const q1 = es.cents(FORM_1040ES_VOUCHER_FIELDS[0]!.amount);
    expect(q1).toBeGreaterThan(0n);
    expect(es.text(FORM_1040ES_VOUCHER_FIELDS[0]!.ssn)).toBe("123456789");
    expect(es.text(FORM_1040ES_VOUCHER_FIELDS[0]!.spouseSsn)).toBe("");
    expect(JSON.stringify(payload)).not.toContain("123456789");
    expect(JSON.stringify(payload)).not.toContain("123-45-6789");
    const cover = await coverTextOf(payload);
    expect(cover).toContain("PAYMENT, EXTENSION");
    expect(cover).toContain("04-form-1040v-payment-voucher.pdf");
    expect(cover).toContain("06-form-1040es-quarterly.pdf");
    expect(cover).not.toContain("123456789");
  }, 30_000);

  it("pre-fills spouse identity on vouchers only for a joint return", async () => {
    const outputDir = tmpOut();
    const payload = payloadOf(await dispatchLocalFilingPacket({ input: owesInput("mfj"), outputDir, filer: JOINT_FILER }));
    const request = await readFields(fileByKind(payload, "form_1040v_voucher").path);
    expect(request.text(FORM_1040V_FIELDS.ssn)).toBe("123456789");
    expect(request.text(FORM_1040V_FIELDS.spouseSsn)).toBe("987654321");
    expect(request.text(FORM_1040V_FIELDS.spouseFirstName)).toBe("Grace");
    const es = await readFields(fileByKind(payload, "form_1040es_quarterly").path);
    expect(es.text(FORM_1040ES_VOUCHER_FIELDS[0]!.spouseSsn)).toBe("987654321");
    expect(JSON.stringify(payload)).not.toContain("987654321");
    expect(JSON.stringify(payload)).not.toContain("123456789");
    const cover = await coverTextOf(payload);
    expect(cover).not.toContain("987654321");
    expect(cover).not.toContain("123456789");
  }, 30_000);

  it("rejects spouse filer fields on a non-joint return and writes nothing", async () => {
    const outputDir = tmpOut();
    const res = await dispatchLocalFilingPacket({ input: owesInput("single"), outputDir, filer: JOINT_FILER });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain("spouse fields cannot be provided for a non-joint return");
    expect(readdirSync(outputDir)).toEqual([]);
  }, 30_000);

  it("skips Form 1040-V and Form 1040-ES for a refund return, and writes Form 4868 only on opt-in", async () => {
    const outputDir = tmpOut();
    const refund = owesInput("single", 200_000_00);
    const payload = payloadOf(
      await dispatchLocalFilingPacket({
        input: refund,
        outputDir,
        filer: SINGLE_FILER,
        includeExtension4868: true,
        amountPayingCents: 123_00,
      }),
    );
    expect(payload.vouchers.balanceDueCents).toBe(0);
    expect(payload.vouchers.estimatedTaxThresholdMet).toBe(false);
    expect(payload.files.map((f) => f.kind)).not.toContain("form_1040v_voucher");
    expect(payload.files.map((f) => f.kind)).not.toContain("form_1040es_quarterly");
    expect(existsSync(join(outputDir, "04-form-1040v-payment-voucher.pdf"))).toBe(false);
    expect(existsSync(join(outputDir, "06-form-1040es-quarterly.pdf"))).toBe(false);
    const extension = fileByKind(payload, "form_4868_extension");
    expect(extension.path).toContain("05-form-4868-extension.pdf");
    const form4868 = await readFields(extension.path);
    expect(form4868.doc.getPageCount()).toBe(1);
    expect(form4868.cents(FORM_4868_FIELDS.line7AmountPaying)).toBe(12300n);
    expect(form4868.cents(FORM_4868_FIELDS.line6BalanceDue)).toBe(0n);
    expect(form4868.text(FORM_4868_FIELDS.ssn)).toBe("123456789");
    expect(form4868.text(FORM_4868_FIELDS.spouseSsn)).toBe("");
  }, 30_000);

  it("honors includeVouchers: false for a balance-due return while keeping the federal packet", async () => {
    const outputDir = tmpOut();
    const payload = payloadOf(
      await dispatchLocalFilingPacket({ input: owesInput(), outputDir, includeVouchers: false, includeExtension4868: true }),
    );
    expect(payload.vouchers.balanceDueCents).toBeGreaterThan(0);
    expect(payload.files.map((f) => f.kind)).not.toContain("form_1040v_voucher");
    expect(payload.files.map((f) => f.kind)).not.toContain("form_1040es_quarterly");
    expect(payload.files.map((f) => f.kind)).toContain("form_4868_extension");
    expect(payload.files.map((f) => f.kind)).toContain("federal_packet");
    const extension = await readFields(fileByKind(payload, "form_4868_extension").path);
    expect(extension.cents(FORM_4868_FIELDS.line7AmountPaying)).toBe(BigInt(payload.vouchers.balanceDueCents));
    expect(extension.text(FORM_4868_FIELDS.ssn)).toBe("");
  }, 30_000);

  it("rejects a non-integer or negative amountPayingCents", async () => {
    for (const amountPayingCents of [-1, 12.5]) {
      const res = await dispatchLocalFilingPacket({
        input: owesInput(),
        outputDir: tmpOut(),
        includeExtension4868: true,
        amountPayingCents,
      });
      expect(res.isError).toBe(true);
      expect(res.content[0]?.text).toContain("amountPayingCents");
    }
  }, 30_000);
});

const realTemplateEnv: Env = {
  LOAD_OFFICIAL_IRS_TEMPLATE: async (key) => {
    try {
      return new Uint8Array(readFileSync(resolve(process.cwd(), `assets/forms/2025/${key}.pdf`)));
    } catch {
      return undefined;
    }
  },
};

function postPdf(query: string, input: TaxReturnInputDraft): Promise<Response> {
  return Promise.resolve(
    app.request(
      `/api/export/pdf${query}`,
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      realTemplateEnv,
    ),
  );
}

describe.skipIf(!HAS_TEMPLATES)("/api/export/pdf payment voucher forms", () => {
  it("serves filled Form 1040-V, 4868, and 1040-ES PDFs with form-specific filenames", async () => {
    const owes = owesInput();
    const v = await postPdf("?form=1040v", owes);
    expect(v.status).toBe(200);
    expect(v.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-form-1040v.pdf"');
    const vBytes = new Uint8Array(await v.arrayBuffer());
    const vDoc = await PDFDocument.load(vBytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(vDoc.getPageCount()).toBe(1);
    const vForm = vDoc.getForm();
    const expectedBalanceCents = BigInt(Math.max(0, -calculateReturn(owes).federal.refundOrOwedCents));
    expect(expectedBalanceCents).toBeGreaterThan(0n);
    expect(parseFieldCents(vForm.getTextField(FORM_1040V_FIELDS.amount).getText())).toBe(expectedBalanceCents);
    expect(vForm.getTextField(FORM_1040V_FIELDS.ssn).getText() ?? "").toBe("");

    const e = await postPdf("?form=4868", owes);
    expect(e.status).toBe(200);
    expect(e.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-form-4868.pdf"');
    const eDoc = await PDFDocument.load(await e.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(eDoc.getPageCount()).toBe(1);
    const eForm = eDoc.getForm();
    expect(parseFieldCents(eForm.getTextField(FORM_4868_FIELDS.line6BalanceDue).getText())).toBe(expectedBalanceCents);
    expect(parseFieldCents(eForm.getTextField(FORM_4868_FIELDS.line7AmountPaying).getText())).toBe(expectedBalanceCents);

    const es = await postPdf("?form=1040es", owes);
    expect(es.status).toBe(200);
    expect(es.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-form-1040es.pdf"');
    const esDoc = await PDFDocument.load(await es.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(esDoc.getPageCount()).toBe(2);
    expect(parseFieldCents(esDoc.getForm().getTextField(FORM_1040ES_VOUCHER_FIELDS[0]!.amount).getText())).toBeGreaterThan(0n);
  }, 30_000);

  it("returns not-applicable errors for a refund return and rejects unknown forms", async () => {
    const refund = owesInput("single", 200_000_00);
    const v = await postPdf("?form=1040v", refund);
    expect(v.status).toBe(422);
    expect(await v.json()).toEqual({ error: "f1040v_not_applicable" });
    const es = await postPdf("?form=1040es", refund);
    expect(es.status).toBe(422);
    expect(await es.json()).toEqual({ error: "f1040es_not_applicable" });
    const ext = await postPdf("?form=4868", refund);
    expect(ext.status).toBe(200);
    const unknown = await postPdf("?form=xyz", refund);
    expect(unknown.status).toBe(400);
    expect(await unknown.json()).toEqual({ error: "unsupported_pdf_form" });
  }, 30_000);
});

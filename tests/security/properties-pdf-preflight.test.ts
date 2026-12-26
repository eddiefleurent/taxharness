import { PDFDocument, PDFName, PDFRawStream, PDFRef } from "pdf-lib";
import { expect, it } from "vitest";
import { preflightPdfBytes } from "../../src/security/pdf-preflight.js";
import { HARDENED_PDFJS_OPTIONS, loadPdfJs } from "../../src/ui/upload/browser-pdf-loader.js";
import { appendMinimalXref } from "../helpers/hardening-harness.js";

const encode = (text: string) => new TextEncoder().encode(text);
const stream = (body: string, dict = "") => `<< ${dict} /Length ${body.length} >>\nstream\n${body}\nendstream`;
const row = (offset: number) => `${String(offset).padStart(10, "0")} 00000 n \n`;
const form = "/Type /XObject /Subtype /Form /BBox [0 0 10 10]";
const xobjects = "/XObject << /F 5 0 R >>";
function fixture(resources: string, extra: string, body: string, dict: string, duplicate = false, stray = false) {
  let pdf = "%PDF-1.7\n";
  let rows = "";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Count 1 /Kids [3 0 R] >>",
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] /Resources << ${resources} >> ${extra} >>`,
    stream(body, dict),
    stream("q Q", form),
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  for (const [i, value] of objects.entries()) {
    rows += row(pdf.length);
    pdf += `${i + 1} 0 obj\n${value}\nendobj\n`;
  }
  if (duplicate) pdf += `${stray ? "(stray\n" : ""}4 0 obj\n${stream("q Q")}\nendobj\n${stray ? ")\n" : ""}`;
  const prev = pdf.length;
  pdf += `xref\n0 7\n0000000000 65535 f \n${rows}trailer\n<< /Size 7 /Root 1 0 R >>\nstartxref\n${prev}\n%%EOF\n`;
  return { pdf, prev };
}
const check = (pdf: string) => preflightPdfBytes(encode(pdf), 2000000);

it.each([false, true])(
  "rejects the last physical definition when pdf.js reads the earlier xref target (stray text %s)",
  async (stray) => {
    const { pdf } = fixture(
      `${xobjects} /Font << /H 6 0 R >>`,
      "/Contents 4 0 R",
      `BT /H 10 Tf (first) Tj ET\n${"/F Do ".repeat(4100)}`,
      "",
      true,
      stray,
    );
    const doc = await PDFDocument.load(encode(pdf));
    const last = doc.context.lookup(PDFRef.of(4));
    expect(last instanceof PDFRawStream && new TextDecoder().decode(last.contents)).toBe("q Q");
    const js = await loadPdfJs();
    const task = js.getDocument({ data: encode(pdf), ...HARDENED_PDFJS_OPTIONS });
    try {
      const page = await (await task.promise).getPage(1);
      expect((await page.getTextContent()).items.some((item) => "str" in item && item.str === "first")).toBe(true);
    } finally {
      await task.destroy();
    }
    await expect(check(pdf)).rejects.toMatchObject({ reason: "too_large" });
  },
  30000,
);

it("accepts a superseding incremental xref and rejects a stale one", async () => {
  const { pdf, prev } = fixture(xobjects, "/Contents 4 0 R", "/F Do ".repeat(4100), "");
  const updated = `${pdf}4 0 obj\n${stream("q Q")}\nendobj\n`;
  const revision = (offset: number) =>
    `${updated}xref\n4 1\n${row(offset)}trailer\n<< /Size 7 /Root 1 0 R /Prev ${prev} >>\nstartxref\n${updated.length}\n%%EOF\n`;
  await expect(check(revision(pdf.length))).resolves.toEqual({ compressed: false });
  await expect(check(revision(pdf.length - 1))).resolves.toEqual({ compressed: false });
  await expect(check(revision(pdf.indexOf("4 0 obj")))).rejects.toMatchObject({ reason: "too_large" });
});

it.each<[string, string, string]>([
  ...["N", "R", "D"].map<[string, string, string]>((key) => [
    "",
    `/Annots [<< /Subtype /Widget /AP << /${key} ${key === "N" ? "<< /On 4 0 R >>" : "4 0 R"} >> >>]`,
    form,
  ]),
  ["/Pattern << /P 4 0 R >>", "", "/Type /Pattern /PatternType 1"],
  [`/Font << /T << /Subtype /Type3 /Resources << ${xobjects} >> /CharProcs << /a 4 0 R >> >> >>`, "", ""],
  ["/ExtGState << /E << /SMask << /G 4 0 R >> >> >>", "", form],
])("charges nested calls through %s %s", async (resources, extra, dict) => {
  const build = (calls: number) =>
    fixture(resources, extra, "/F Do ".repeat(calls), dict ? `${dict} /Resources << ${xobjects} >>` : "").pdf;
  await expect(check(build(1))).resolves.toEqual({ compressed: false });
  await expect(check(build(4097))).rejects.toMatchObject({ reason: "too_large" });
});

it("shares the page budget between content and appearances with inherited resources", async () => {
  const build = (calls: number) =>
    fixture(xobjects, "/Contents 4 0 R /Annots [<< /AP << /N 4 0 R >> >>]", "/F Do ".repeat(calls), form).pdf;
  await expect(check(build(2048))).resolves.toEqual({ compressed: false });
  await expect(check(build(2049))).rejects.toMatchObject({ reason: "too_large" });
});

it("ignores header-like text in dictionary strings and comments", async () => {
  const extra = String.raw`/Title (see 1 0 obj) /V (nested (see 2 0 obj) \) 3 0 obj) /Hex <4142> % 1 0 obj
`;
  await expect(check(fixture("", extra, "q Q", "").pdf)).resolves.toEqual({ compressed: false });
});

it("indexes ordinary fonts once across 500 pages sharing resources", async () => {
  const doc = await PDFDocument.create();
  const font = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" }));
  const fonts = Object.fromEntries(Array.from({ length: 140 }, (_, i) => [`F${i}`, font]));
  const resources = doc.context.register(doc.context.obj({ Font: fonts }));
  for (let i = 0; i < 500; i++) doc.addPage().node.set(PDFName.of("Resources"), resources);
  await expect(preflightPdfBytes(await doc.save({ useObjectStreams: false }), 2000000)).resolves.toEqual({ compressed: false });
});

it("charges shared pattern calls on every page against the document limit", async () => {
  const doc = await PDFDocument.create();
  const context = doc.context;
  const child = context.register(context.stream("q Q", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 10, 10] }));
  const pattern = context.register(
    context.stream("/F Do ".repeat(3500), { Type: "Pattern", PatternType: 1, Resources: { XObject: { F: child } } }),
  );
  const resources = context.register(context.obj({ Pattern: { P: pattern } }));
  const addPage = () => doc.addPage().node.set(PDFName.of("Resources"), resources);
  const preflight = async () => preflightPdfBytes(await doc.save({ useObjectStreams: false }), 2000000);
  for (let i = 0; i < 4; i++) addPage();
  await expect(preflight()).resolves.toEqual({ compressed: false });
  addPage();
  await expect(preflight()).rejects.toMatchObject({ reason: "too_large" });
});

it("checks late duplicates even when physical definitions outnumber the xref entry limit", async () => {
  const body = Array.from({ length: 100_001 }, (_, i) => `${i + 1} 0 obj 0 endobj\n`).join("");
  const checkBody = (tail: string) => preflightPdfBytes(appendMinimalXref([encode(`%PDF-1.4\n${body}${tail}`)]), 5_000_000);
  await expect(checkBody("")).resolves.toEqual({ compressed: false });
  await expect(checkBody("100001 0 obj 1 endobj\n")).rejects.toMatchObject({ reason: "too_large" });
});

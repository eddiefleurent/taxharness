import { PDFDocument } from "pdf-lib";
import { appendMinimalXref, ascii } from "./hardening-harness.js";

function withRootXref(body: string): Uint8Array<ArrayBuffer> {
  return appendMinimalXref([ascii(body)], "/Root 1 0 R");
}

function withIndexedXref(body: string): Uint8Array<ArrayBuffer> {
  const entries = Array.from(body.matchAll(/^(\d+) 0 obj\b/gm), (m) => `${m[1]} 1\n${String(m.index).padStart(10, "0")} 00000 n \n`);
  const trailer = `trailer\n<< /Size ${entries.length + 1} /Root 1 0 R >>\nstartxref\n${body.length}\n%%EOF\n`;
  return ascii(`${body}xref\n0 1\n0000000000 65535 f \n${entries.join("")}${trailer}`);
}

function minimalPdf(catalogExtra: string, objects: readonly string[]): Uint8Array<ArrayBuffer> {
  const base = [
    `1 0 obj\n<< /Type /Catalog /Pages 2 0 R ${catalogExtra} >>\nendobj`,
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
    "3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>\nendobj",
    ...objects,
  ];
  return withIndexedXref(`%PDF-1.4\n${base.join("\n")}\n`);
}

export function buildAcroFormDagPdf(depth: number): Uint8Array<ArrayBuffer> {
  const objects = ["4 0 obj\n<< /Fields [5 0 R] >>\nendobj"];
  for (let i = 0; i < depth; i++) {
    const id = 5 + i;
    const next = id + 1;
    const parent = i === 0 ? "" : ` /Parent ${id - 1} 0 R`;
    objects.push(`${id} 0 obj\n<< /T (n${i})${parent} /Kids [${next} 0 R ${next} 0 R] >>\nendobj`);
  }
  const leafId = 5 + depth;
  objects.push(`${leafId} 0 obj\n<< /FT /Tx /T (leaf) /Parent ${leafId - 1} 0 R /V (v) >>\nendobj`);
  return minimalPdf("/AcroForm 4 0 R", objects);
}

export function buildAcroFormKidsCyclePdf(): Uint8Array<ArrayBuffer> {
  return minimalPdf("/AcroForm 4 0 R", [
    "4 0 obj\n<< /Fields [5 0 R] >>\nendobj",
    "5 0 obj\n<< /T (root) /Kids [6 0 R] >>\nendobj",
    "6 0 obj\n<< /T (child) /Parent 5 0 R /Kids [5 0 R] >>\nendobj",
  ]);
}

export function buildAcroFormParentCyclePdf(kind: "self_root" | "child_cycle"): Uint8Array<ArrayBuffer> {
  if (kind === "self_root") {
    return minimalPdf("/AcroForm 4 0 R", [
      "4 0 obj\n<< /Fields [5 0 R] >>\nendobj",
      "5 0 obj\n<< /FT /Tx /T (loop) /Parent 5 0 R >>\nendobj",
    ]);
  }
  return minimalPdf("/AcroForm 4 0 R", [
    "4 0 obj\n<< /Fields [5 0 R] >>\nendobj",
    "5 0 obj\n<< /T (a) /Kids [6 0 R] >>\nendobj",
    "6 0 obj\n<< /FT /Tx /T (b) /Parent 6 0 R >>\nendobj",
  ]);
}

export function buildAcroFormDeepChainPdf(depth: number): Uint8Array<ArrayBuffer> {
  const objects = ["4 0 obj\n<< /Fields [5 0 R] >>\nendobj"];
  for (let i = 0; i < depth - 1; i++) {
    const id = 5 + i;
    const parent = i === 0 ? "" : ` /Parent ${id - 1} 0 R`;
    objects.push(`${id} 0 obj\n<< /T (d${i})${parent} /Kids [${id + 1} 0 R] >>\nendobj`);
  }
  const leafId = 5 + depth - 1;
  objects.push(`${leafId} 0 obj\n<< /FT /Tx /T (leaf) /Parent ${leafId - 1} 0 R >>\nendobj`);
  return minimalPdf("/AcroForm 4 0 R", objects);
}

export function buildAcroFormOversizedFieldsPdf(count: number): Uint8Array<ArrayBuffer> {
  const refs = Array.from({ length: count }, (_, idx) => `${5 + idx} 0 R`).join(" ");
  const objects = [`4 0 obj\n<< /Fields [${refs}] >>\nendobj`];
  for (let i = 0; i < count; i++) {
    objects.push(`${5 + i} 0 obj\n<< /FT /Tx /T (f${i}) >>\nendobj`);
  }
  return minimalPdf("/AcroForm 4 0 R", objects);
}

export function buildEmptyAcroFormPdf(withEmptyArray: boolean): Uint8Array<ArrayBuffer> {
  const acro = withEmptyArray ? "<< /Fields [] >>" : "<< >>";
  return minimalPdf("/AcroForm 4 0 R", [`4 0 obj\n${acro}\nendobj`]);
}

export function buildSelfParentPagesPdf(): Uint8Array<ArrayBuffer> {
  return withRootXref(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Parent 2 0 R /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
  );
}

export function buildTwoNodeParentCyclePagesPdf(): Uint8Array<ArrayBuffer> {
  return withRootXref(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Parent 3 0 R /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Pages /Parent 2 0 R /Kids [4 0 R] /Count 1 >>\nendobj\n4 0 obj\n<< /Type /Page /Parent 3 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
  );
}

export function buildMismatchedParentPagePdf(): Uint8Array<ArrayBuffer> {
  return withRootXref(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Pages /Parent 2 0 R /Kids [4 0 R] /Count 1 >>\nendobj\n4 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 100 100] >>\nendobj\n",
  );
}

export function buildOmittedParentPagePdf(): Uint8Array<ArrayBuffer> {
  return withRootXref(
    "%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n3 0 obj\n<< /Type /Page /MediaBox [0 0 100 100] >>\nendobj\n",
  );
}

export function adversarialAcroFormPdfs(): Uint8Array<ArrayBuffer>[] {
  return [
    buildAcroFormDagPdf(18),
    buildAcroFormKidsCyclePdf(),
    buildAcroFormParentCyclePdf("self_root"),
    buildAcroFormParentCyclePdf("child_cycle"),
  ];
}

export function adversarialParentPageTreePdfs(): Uint8Array<ArrayBuffer>[] {
  return [buildSelfParentPagesPdf(), buildTwoNodeParentCyclePagesPdf(), buildMismatchedParentPagePdf()];
}

export async function buildValidAcroFormPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([400, 600]);
  const form = doc.getForm();
  const text = form.createTextField("taxpayer.name");
  text.setText("Jane Doe");
  text.addToPage(page, { x: 20, y: 500, width: 160, height: 20 });
  const box = form.createCheckBox("taxpayer.single");
  box.check();
  box.addToPage(page, { x: 20, y: 460, width: 16, height: 16 });
  const radio = form.createRadioGroup("taxpayer.choice");
  radio.addOptionToPage("A", page, { x: 20, y: 420, width: 16, height: 16 });
  radio.addOptionToPage("B", page, { x: 50, y: 420, width: 16, height: 16 });
  radio.select("A");
  return doc.save();
}

export function buildDeepPageTreePdf(pagesNodes: number): Uint8Array<ArrayBuffer> {
  const objects = ["1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj"];
  for (let i = 0; i < pagesNodes; i++) {
    const id = 2 + i;
    const parent = i === 0 ? "" : ` /Parent ${id - 1} 0 R`;
    objects.push(`${id} 0 obj\n<< /Type /Pages${parent} /Kids [${id + 1} 0 R] /Count 1 >>\nendobj`);
  }
  const leafId = 2 + pagesNodes;
  objects.push(`${leafId} 0 obj\n<< /Type /Page /Parent ${leafId - 1} 0 R /MediaBox [0 0 100 100] >>\nendobj`);
  return withRootXref(`%PDF-1.4\n${objects.join("\n")}\n`);
}

export function buildUnboundWidgetsPdf(widgets: number, filler: number, extraAnnots = 0): Uint8Array<ArrayBuffer> {
  const refs = Array.from({ length: widgets }, (_, i) => `${6 + i} 0 R`).join(" ");
  const annots = `${refs}${" 5 0 R".repeat(extraAnnots)}`;
  const objects = [
    "1 0 obj\n<< /Type /Catalog /Pages 2 0 R /AcroForm 4 0 R >>\nendobj",
    "2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj",
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Annots [${annots}] >>\nendobj`,
    `4 0 obj\n<< /Fields [${refs}] >>\nendobj`,
    "5 0 obj\n<< /Type /XObject /Subtype /Form /BBox [0 0 1 1] /Length 0 >>\nstream\n\nendstream\nendobj",
  ];
  for (let i = 0; i < widgets; i++) {
    objects.push(`${6 + i} 0 obj\n<< /FT /Tx /T (w${i}) /Subtype /Widget /Rect [0 0 1 1] /AP << /N 5 0 R >> >>\nendobj`);
  }
  for (let i = 0; i < filler; i++) objects.push(`${6 + widgets + i} 0 obj 0 endobj`);
  return withRootXref(`%PDF-1.4\n${objects.join("\n")}\n`);
}

import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { inflateSync } from "node:zlib";
import {
  ParseSpeeds,
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFName,
  PDFNumber,
  PDFRawStream,
  PDFStream,
  StandardFonts,
  TextAlignment,
} from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillSingleTemplate } from "../../src/export/pdf/pdf-merge.js";
import { prepareTemplateDocument } from "../../src/export/pdf/pdf-template-session.js";
import { SeededRng } from "../helpers/property-harness.js";

const FORMS_2025_DIR = resolve(process.cwd(), "assets/forms/2025");

function decodeStreamBytes(stream: PDFStream): string {
  const raw = stream.getContents();
  const filter = stream.dict.lookup(PDFName.of("Filter"));
  const isFlate = filter === PDFName.of("FlateDecode");
  try {
    return (isFlate ? inflateSync(raw) : Buffer.from(raw)).toString("latin1");
  } catch {
    return Buffer.from(raw).toString("latin1");
  }
}

function pageContentText(doc: PDFDocument, pageIndex: number): string {
  const page = doc.getPage(pageIndex);
  const contents = page.node.get(PDFName.of("Contents"));
  if (!contents) return "";
  const resolved = doc.context.lookup(contents);
  const streams: PDFStream[] = [];
  if (resolved instanceof PDFStream) {
    streams.push(resolved);
  } else if (resolved instanceof PDFArray) {
    for (let i = 0; i < resolved.size(); i++) {
      const item = doc.context.lookup(resolved.get(i));
      if (item instanceof PDFStream) streams.push(item);
    }
  }
  return streams.map(decodeStreamBytes).join("\n");
}

function parseCmBeforeDo(content: string, xObjectName: string): [number, number, number, number, number, number] | undefined {
  const lines = content.split(/\r?\n/);
  const target = `/${xObjectName} Do`;
  const idx = lines.findIndex((line) => line.trim() === target);
  if (idx < 0) return undefined;
  for (let i = idx - 1; i >= Math.max(0, idx - 6); i--) {
    const match =
      /^([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+([+-]?\d*\.?\d+)\s+cm$/.exec(
        lines[i]?.trim() ?? "",
      );
    if (match) {
      return [Number(match[1]), Number(match[2]), Number(match[3]), Number(match[4]), Number(match[5]), Number(match[6])];
    }
  }
  return undefined;
}

function parseAllFlatXObjectKeys(doc: PDFDocument, pageIndex: number): string[] {
  const page = doc.getPage(pageIndex);
  const res = page.node.Resources();
  const xobjs = res?.lookup(PDFName.of("XObject"));
  if (!(xobjs instanceof PDFDict)) return [];
  return xobjs
    .entries()
    .map(([k]) => k.decodeText())
    .filter((name) => name.startsWith("FlatWidget"));
}

async function createCheckboxWithOffsetBBoxPdf(
  rect: [number, number, number, number],
  bbox: [number, number, number, number],
): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const cb = form.createCheckBox("BoxOffset");
  cb.addToPage(page, { x: rect[0], y: rect[1], width: rect[2] - rect[0], height: rect[3] - rect[1], borderWidth: 0 });
  const widget = cb.acroField.getWidgets()[0]!;
  const onStream = PDFRawStream.of(
    doc.context.obj({ Type: "XObject", Subtype: "Form", BBox: bbox, Matrix: [1, 0, 0, 1, 0, 0] }),
    new TextEncoder().encode(`0 0 0 RG 2 w ${bbox[0] + 2} ${bbox[1] + 2} m ${bbox[2] - 2} ${bbox[3] - 2} l S`),
  );
  const offStream = PDFRawStream.of(
    doc.context.obj({ Type: "XObject", Subtype: "Form", BBox: bbox, Matrix: [1, 0, 0, 1, 0, 0] }),
    new Uint8Array(),
  );
  const onRef = doc.context.register(onStream);
  const offRef = doc.context.register(offStream);
  widget.dict.set(PDFName.of("AP"), doc.context.obj({ N: { Yes: onRef, Off: offRef } }));
  widget.dict.set(PDFName.of("AS"), PDFName.of("Off"));
  return doc.save({ updateFieldAppearances: false });
}

async function createInvertedMultilinePdf(x0: number, y0: number, width: number, height: number): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const field = form.createTextField("InvertedAmount");
  field.enableMultiline();
  field.addToPage(page, { x: x0, y: y0, width, height });
  field.setFontSize(7);
  const widget = field.acroField.getWidgets()[0]!;
  widget.dict.set(PDFName.of("Rect"), doc.context.obj([x0, y0 + height, x0 + width, y0]));
  return doc.save({ updateFieldAppearances: false });
}

async function createOverlayAndHiddenPdf(): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  const page = doc.addPage([612, 792]);
  const form = doc.getForm();
  const font = doc.embedStandardFont(StandardFonts.Helvetica);

  const taxField = form.createTextField("TaxAmount");
  taxField.addToPage(page, { x: 400, y: 500, width: 100, height: 14 });
  const taxWidget = taxField.acroField.getWidgets()[0]!;
  taxWidget.dict.set(PDFName.of("F"), PDFNumber.of(6));

  const printLid = form.createTextField("printlid");
  printLid.addToPage(page, { x: 2, y: 2, width: 608, height: 788 });
  printLid.setText("PLEASE USE THE PRINT BUTTON");
  printLid.defaultUpdateAppearances(font);
  printLid.acroField.getWidgets()[0]!.dict.set(PDFName.of("F"), PDFNumber.of(36));

  const noPrintHelp = form.createTextField("HelpBanner");
  noPrintHelp.addToPage(page, { x: 20, y: 740, width: 500, height: 24 });
  noPrintHelp.setText("Use your mouse to navigate");
  noPrintHelp.defaultUpdateAppearances(font);
  noPrintHelp.acroField.getWidgets()[0]!.dict.set(PDFName.of("F"), PDFNumber.of(0));

  const blockerBtn = form.createButton("VERCTRL");
  blockerBtn.addToPage("WARNING: USE ADOBE READER", page, { x: 0, y: 0, width: 612, height: 792 });
  blockerBtn.defaultUpdateAppearances(font);
  blockerBtn.acroField.getWidgets()[0]!.dict.set(PDFName.of("F"), PDFNumber.of(4));

  return doc.save({ updateFieldAppearances: false });
}

describe("PDF visual rendering invariants (inverted rects, BBox transforms, visibility flags, overlays)", () => {
  it("normalizes inverted multiline widget rects so appearance BBox and text Tm stay inside the visible box", async () => {
    const rng = new SeededRng(0x51a7_0001);
    for (let run = 0; run < 25; run++) {
      const x0 = rng.int(40, 400);
      const y0 = rng.int(80, 700);
      const width = rng.int(55, 140);
      const height = rng.int(10, 22);
      const value = String(rng.int(1, 9_999_999));
      const template = await createInvertedMultilinePdf(x0, y0, width, height);
      const filled = await fillSingleTemplate(
        template,
        "Synthetic Inverted",
        { text: { InvertedAmount: value }, checkboxes: {}, warnings: [] },
        false,
        false,
        undefined,
        2025,
      );
      const reloaded = await PDFDocument.load(filled.savedBytes, { ignoreEncryption: true });
      const widget = reloaded.getForm().getTextField("InvertedAmount").acroField.getWidgets()[0]!;
      const rect = widget.getRectangle();
      expect(rect.width).toBeGreaterThan(0);
      expect(rect.height).toBeGreaterThan(0);
      expect(rect.x).toBeCloseTo(x0, 2);
      expect(rect.y).toBeCloseTo(y0, 2);

      const ap = widget.dict.lookup(PDFName.of("AP"));
      expect(ap).toBeInstanceOf(PDFDict);
      const normal = (ap as PDFDict).lookup(PDFName.of("N"));
      expect(normal).toBeInstanceOf(PDFStream);
      const bbox = (normal as PDFStream).dict.lookup(PDFName.of("BBox")) as PDFArray;
      const bh = (bbox.get(3) as PDFNumber).asNumber() - (bbox.get(1) as PDFNumber).asNumber();
      expect(bh).toBeGreaterThan(0);

      const decoded = decodeStreamBytes(normal as PDFStream);
      const tmMatch = /1 0 0 1 ([+-]?\d*\.?\d+) ([+-]?\d*\.?\d+) Tm/.exec(decoded);
      expect(tmMatch).not.toBeNull();
      const textY = Number(tmMatch![2]);
      expect(textY).toBeGreaterThanOrEqual(0);
      expect(textY).toBeLessThan(bh);
    }
  });

  it("maps non-zero /AP /N BBox origins accurately into widget Rect during flatten (both fillSingleTemplate and template session)", async () => {
    const rng = new SeededRng(0x51a7_0002);
    for (let run = 0; run < 25; run++) {
      const rx = rng.int(40, 480);
      const ry = rng.int(40, 700);
      const rw = rng.int(10, 24);
      const rh = rng.int(10, 24);
      const bx = rng.int(30, 500);
      const by = rng.int(30, 700);
      const rect: [number, number, number, number] = [rx, ry, rx + rw, ry + rh];
      const bbox: [number, number, number, number] = [bx, by, bx + rw, by + rh];
      const template = await createCheckboxWithOffsetBBoxPdf(rect, bbox);
      const filled = await fillSingleTemplate(
        template,
        "Synthetic Offset BBox",
        { text: {}, checkboxes: { BoxOffset: true }, warnings: [] },
        true,
        false,
        undefined,
        2025,
      );
      const flatDoc = await PDFDocument.load(filled.savedBytes, { ignoreEncryption: true });
      expect(flatDoc.getForm().getFields()).toHaveLength(0);
      const xKeys = parseAllFlatXObjectKeys(flatDoc, 0);
      expect(xKeys).toHaveLength(1);
      const cm = parseCmBeforeDo(pageContentText(flatDoc, 0), xKeys[0]!);
      expect(cm).toHaveLength(6);
      const [a, b, c, d, e, f] = cm!;
      const mappedX0 = a * bbox[0] + c * bbox[1] + e;
      const mappedY0 = b * bbox[0] + d * bbox[1] + f;
      const mappedX1 = a * bbox[2] + c * bbox[3] + e;
      const mappedY1 = b * bbox[2] + d * bbox[3] + f;
      expect(mappedX0).toBeCloseTo(rect[0], 2);
      expect(mappedY0).toBeCloseTo(rect[1], 2);
      expect(mappedX1).toBeCloseTo(rect[2], 2);
      expect(mappedY1).toBeCloseTo(rect[3], 2);

      const session = await prepareTemplateDocument(template, undefined, 2025);
      const sheet = session.fillSheet("Synthetic Session", { text: {}, checkboxes: { BoxOffset: true }, warnings: [] });
      const target = await PDFDocument.create();
      await session.appendCurrentSheetTo(target, [0], { flatten: true, touchedFields: sheet.touchedFields });
      const sessionFlat = await PDFDocument.load(await target.save(), { ignoreEncryption: true });
      const sKeys = parseAllFlatXObjectKeys(sessionFlat, 0);
      expect(sKeys).toHaveLength(1);
      const scm = parseCmBeforeDo(pageContentText(sessionFlat, 0), sKeys[0]!);
      expect(scm).toHaveLength(6);
      const [sa, sb, sc, sd, se, sf] = scm!;
      expect(sa * bbox[0] + sc * bbox[1] + se).toBeCloseTo(rect[0], 2);
      expect(sb * bbox[0] + sd * bbox[1] + sf).toBeCloseTo(rect[1], 2);
    }
  });

  it("clears Hidden/NoView on populated fields, removes full-page PDFButton blockers, and excludes Hidden/NoView/NoPrint overlays on flatten", async () => {
    const template = await createOverlayAndHiddenPdf();
    const values = { text: { TaxAmount: "14,703,930" }, checkboxes: {}, warnings: [] };

    const unflat = await fillSingleTemplate(template, "Synthetic Overlays", values, false, false, undefined, 2025);
    const unflatDoc = await PDFDocument.load(unflat.savedBytes, { ignoreEncryption: true });
    const unflatForm = unflatDoc.getForm();
    const taxWidget = unflatForm.getTextField("TaxAmount").acroField.getWidgets()[0]!;
    const taxFlags = (taxWidget.dict.lookup(PDFName.of("F")) as PDFNumber).asNumber();
    expect(taxFlags & 2).toBe(0);
    expect(taxFlags & 32).toBe(0);
    expect(taxFlags & 4).toBe(4);
    expect(unflatForm.getFields().some((f) => f.getName() === "VERCTRL")).toBe(false);

    const flat = await fillSingleTemplate(template, "Synthetic Overlays", values, true, false, undefined, 2025);
    const flatDoc = await PDFDocument.load(flat.savedBytes, { ignoreEncryption: true });
    expect(flatDoc.getForm().getFields()).toHaveLength(0);
    const xKeys = parseAllFlatXObjectKeys(flatDoc, 0);
    expect(xKeys).toHaveLength(1);
    const res = flatDoc.getPage(0).node.Resources();
    const xobjDict = res?.lookup(PDFName.of("XObject")) as PDFDict;
    const drawnStream = flatDoc.context.lookup(xobjDict.get(PDFName.of(xKeys[0]!))) as PDFStream;
    expect(decodeStreamBytes(drawnStream)).not.toContain("PLEASE USE THE PRINT BUTTON");
    expect(decodeStreamBytes(drawnStream)).not.toContain("WARNING: USE ADOBE READER");
    expect(decodeStreamBytes(drawnStream)).not.toContain("Use your mouse");
  });

  it("flattens only the selected widget of a duplicate-option PDFRadioGroup", async () => {
    const doc = await PDFDocument.create();
    const page = doc.addPage([400, 400]);
    const group = doc.getForm().createRadioGroup("DupRadio");
    group.addOptionToPage("Same", page, { x: 20, y: 300, width: 14, height: 14, borderWidth: 0 });
    group.addOptionToPage("Same", page, { x: 20, y: 260, width: 14, height: 14, borderWidth: 0 });
    const template = await doc.save();

    const flat = await fillSingleTemplate(
      template,
      "Dup Radio",
      { text: {}, checkboxes: {}, radios: { DupRadio: 1 }, warnings: [] },
      true,
      false,
      undefined,
      2025,
    );
    const flatDoc = await PDFDocument.load(flat.savedBytes, { ignoreEncryption: true });
    const xKeys = parseAllFlatXObjectKeys(flatDoc, 0);
    expect(xKeys).toHaveLength(1);
    const cm = parseCmBeforeDo(pageContentText(flatDoc, 0), xKeys[0]!);
    expect(cm).toHaveLength(6);
    expect(cm![5]).toBeCloseTo(260, 1);
  });

  it("fixes real 2025 id_40 checkbox flatten placement, al_40 blocker/visibility, hi_n11/mo_1040 printlid exclusion, and ne_1040n_sch3 inverted rect when templates exist", async () => {
    const id40Path = resolve(FORMS_2025_DIR, "states", "id_40.pdf");
    const al40Path = resolve(FORMS_2025_DIR, "states", "al_40.pdf");
    const hiN11Path = resolve(FORMS_2025_DIR, "states", "hi_n11.pdf");
    const neSch3Path = resolve(FORMS_2025_DIR, "states", "ne_1040n_sch3.pdf");
    if (!existsSync(id40Path) || !existsSync(al40Path) || !existsSync(hiN11Path) || !existsSync(neSch3Path)) return;

    const idFlat = await fillSingleTemplate(
      new Uint8Array(readFileSync(id40Path)),
      "ID Form 40",
      { text: {}, checkboxes: { FilingStatusMarriedJoint: true }, warnings: [] },
      true,
      false,
      undefined,
      2025,
    );
    const idDoc = await PDFDocument.load(idFlat.savedBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
    const idKeys = parseAllFlatXObjectKeys(idDoc, 0);
    expect(idKeys.length).toBeGreaterThanOrEqual(1);
    const idContent = pageContentText(idDoc, 0);
    const hasInPageCb = idKeys.some((k) => {
      const cm = parseCmBeforeDo(idContent, k);
      if (!cm) return false;
      const mappedX = cm[0] * 131.8 + cm[2] * 447.1 + cm[4];
      const mappedY = cm[1] * 131.8 + cm[3] * 447.1 + cm[5];
      return Math.abs(mappedX - 131.8) < 2 && Math.abs(mappedY - 447.1) < 2;
    });
    expect(hasInPageCb).toBe(true);

    const alUnflat = await fillSingleTemplate(
      new Uint8Array(readFileSync(al40Path)),
      "AL Form 40",
      { text: { ADJGRSINC: "14639938" }, checkboxes: { MFJ: true }, warnings: [] },
      false,
      false,
      undefined,
      2025,
    );
    const alDoc = await PDFDocument.load(alUnflat.savedBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
    expect(
      alDoc
        .getForm()
        .getFields()
        .some((f) => f.getName() === "VERCTRL"),
    ).toBe(false);
    const alWidget = alDoc.getForm().getTextField("ADJGRSINC").acroField.getWidgets()[0]!;
    const alFlags = (alWidget.dict.lookup(PDFName.of("F")) as PDFNumber).asNumber();
    expect(alFlags & 2).toBe(0);
    expect(alFlags & 4).toBe(4);

    const hiFlat = await fillSingleTemplate(
      new Uint8Array(readFileSync(hiN11Path)),
      "HI Form N-11",
      { text: { "6ab": "2" }, checkboxes: {}, warnings: [] },
      true,
      false,
      undefined,
      2025,
    );
    const hiDoc = await PDFDocument.load(hiFlat.savedBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
    const hiKeys = parseAllFlatXObjectKeys(hiDoc, 0);
    const hiRes = hiDoc.getPage(0).node.Resources()?.lookup(PDFName.of("XObject")) as PDFDict | undefined;
    for (const key of hiKeys) {
      const st = hiRes ? hiDoc.context.lookup(hiRes.get(PDFName.of(key))) : undefined;
      if (st instanceof PDFStream) {
        const bb = st.dict.lookup(PDFName.of("BBox")) as PDFArray | undefined;
        if (bb && bb.size() === 4) {
          const w = Math.abs((bb.get(2) as PDFNumber).asNumber() - (bb.get(0) as PDFNumber).asNumber());
          const h = Math.abs((bb.get(3) as PDFNumber).asNumber() - (bb.get(1) as PDFNumber).asNumber());
          expect(w * h).toBeLessThan(200_000);
        }
      }
    }

    const neUnflat = await fillSingleTemplate(
      new Uint8Array(readFileSync(neSch3Path)),
      "NE Schedule III",
      { text: { "2_3": "12345" }, checkboxes: {}, warnings: [] },
      false,
      false,
      undefined,
      2025,
    );
    const neDoc = await PDFDocument.load(neUnflat.savedBytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
    const neWidget = neDoc.getForm().getTextField("2_3").acroField.getWidgets()[0]!;
    expect(neWidget.getRectangle().height).toBeGreaterThan(0);
    const neNormal = (neWidget.dict.lookup(PDFName.of("AP")) as PDFDict).lookup(PDFName.of("N")) as PDFStream;
    const neTm = /1 0 0 1 ([+-]?\d*\.?\d+) ([+-]?\d*\.?\d+) Tm/.exec(decodeStreamBytes(neNormal));
    expect(neTm).not.toBeNull();
    expect(Number(neTm![2])).toBeGreaterThanOrEqual(0);
  });
});

it("places short amounts in the rightmost cells of a right-aligned comb without padding the stored value", async () => {
  const doc = await PDFDocument.create();
  const field = doc.getForm().createTextField("Amount");
  field.setMaxLength(9);
  field.enableCombing();
  field.setAlignment(TextAlignment.Right);
  field.addToPage(doc.addPage(), { x: 20, y: 30, width: 180, height: 20 });
  const template = await doc.save();
  for (const amount of ["7", "4268", "123456789"]) {
    const values = { text: { Amount: amount }, checkboxes: {}, warnings: [] };
    const filled = await fillSingleTemplate(template, "Comb", values, false, false, undefined, 2026);
    const loaded = await PDFDocument.load(filled.savedBytes);
    const output = loaded.getForm().getTextField("Amount");
    expect(output.getText()).toBe(amount);
    const appearance = output.acroField.getWidgets()[0]!.getAppearances()!.normal as PDFStream;
    const stream = decodeStreamBytes(appearance);
    const digits = [...stream.matchAll(/1 0 0 1 ([\d.]+) [\d.]+ Tm\s+<3[0-9]> Tj/g)];
    expect(digits).toHaveLength(amount.length);
    expect(Number(digits.at(-1)?.[1])).toBeGreaterThan(160);
  }
});

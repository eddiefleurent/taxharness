import { PDFDocument } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import { prepareGatewayRequest } from "../../src/ai/gateway.js";
import { resolveNativePdfModels } from "../../src/ai/native-pdf/native-pdf.js";
import { app as worker } from "../../src/server/app.js";
import { MAX_TRIAGE_IMAGE_BYTES } from "../../src/server/ingest/ingest-form.js";
import {
  canvasToJpegBlob,
  expandZipFiles,
  renderPdfTriageImages,
  triageImageFieldName,
  withTriageImages,
} from "../../src/ui/upload/client-pdf-triage-images.js";
import { makeZip } from "../helpers/import-fixtures.js";

const gateway = "https://openrouter.ai";
const models = resolveNativePdfModels();
const envelope = { pageKind: "tax_form", taxYear: 2025, legibility: "clear" };
const interest = { payerOrEmployerName: "Synthetic Bank", accountLast4: "4321", box1Interest: "12.50" };
const read = { ...envelope, form1099Ints: [interest] };

function bytesOf(values: readonly number[]): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(values.length);
  values.forEach((value, index) => {
    bytes[index] = value;
  });
  return bytes;
}

function jpegTagged(pageIndex: number): Uint8Array<ArrayBuffer> {
  return bytesOf([0xff, 0xd8, 0xff, 0xe0, 0x30 + pageIndex, 0xff, 0xd9]);
}

async function twoPagePdfBytes(): Promise<Uint8Array<ArrayBuffer>> {
  const pdf = await PDFDocument.create();
  pdf.addPage([400, 600]);
  pdf.addPage([401, 600]);
  const saved = await pdf.save();
  const bytes = new Uint8Array(saved.length);
  bytes.set(saved);
  return bytes;
}

describe("Native PDF triage image wiring", () => {
  it("wires multipart triage JPEGs through the Worker so Liquid skips a non-tax page, and fails open without valid images", async () => {
    const env = { OPENROUTER_API_KEY: "stub" };
    async function runWorker(triage: Array<readonly [string, Uint8Array<ArrayBuffer>]>) {
      const calls: Array<{ model: string; pageIndex: number }> = [];
      vi.stubGlobal("fetch", (async (url, init) => {
        const body = JSON.parse(String(init?.body));
        expect(body.provider).toEqual({ zdr: true });
        if (String(url) === `${gateway}/api/v1/decisions`) {
          calls.push({ model: body.model, pageIndex: -1 });
          const b64 = String(body.state[1].image_url.url).split(",")[1]!;
          const pageIndex = atob(b64).charCodeAt(4) - 0x30;
          calls[calls.length - 1]!.pageIndex = pageIndex;
          const choice = pageIndex === 0 ? "skip" : "tax_data";
          return Response.json({ answers: { page_route: { choice, probabilities: { [choice]: 0.95 } } }, usage: { cost: 0.001 } });
        }
        expect(String(url)).toBe(`${gateway}/api/v1/chat/completions`);
        const { file_data } = body.messages[1].content[1].file;
        const single = await PDFDocument.load(file_data);
        const pageIndex = single.getPage(0).getWidth() - 400;
        calls.push({ model: body.model, pageIndex });
        return Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({ ...read, form1099Ints: [{ ...interest, box1Interest: pageIndex === 0 ? "10.00" : "20.00" }] }),
              },
            },
          ],
          usage: { cost: 0.002 },
        });
      }) satisfies typeof fetch);
      try {
        const form = new FormData();
        form.set("taxYear", "2025");
        form.append("files", new File([await twoPagePdfBytes()], "synthetic.pdf", { type: "application/pdf" }));
        for (const [field, bytes] of triage) form.append(field, new File([bytes], "page.jpg", { type: "image/jpeg" }));
        const response = await worker.fetch(
          new Request("http://127.0.0.1/api/ingest", { method: "POST", body: form, headers: { "x-taxharness-request": "1" } }),
          env,
        );
        expect(response.status).toBe(200);
        return { body: (await response.json()) as { taxInput: { form1099Ints: Array<{ box1InterestCents: number }> } }, calls };
      } finally {
        vi.unstubAllGlobals();
      }
    }

    const valid = await runWorker([
      [triageImageFieldName(0, 1), jpegTagged(0)],
      [triageImageFieldName(0, 2), jpegTagged(1)],
    ]);
    expect(
      valid.calls
        .filter(({ model }) => model === models.triage)
        .map(({ pageIndex }) => pageIndex)
        .sort(),
    ).toEqual([0, 1]);
    expect(
      valid.calls
        .filter(({ model }) => model !== models.triage)
        .map(({ pageIndex }) => pageIndex)
        .sort(),
    ).toEqual([1, 1]);
    expect(valid.body.taxInput.form1099Ints.map((r: { box1InterestCents: number }) => r.box1InterestCents)).toEqual([2000]);

    const invalid = await runWorker([
      [triageImageFieldName(0, 1), bytesOf([0x89, 0x50, 0x4e, 0x47])],
      [triageImageFieldName(0, 2), bytesOf([0xff, 0xd8, 0xff, 0xe0, 0x31, 0xff, 0xd9])],
    ]);
    expect(invalid.calls.filter(({ model }) => model === models.triage).map(({ pageIndex }) => pageIndex)).toEqual([1]);
    expect(
      invalid.calls
        .filter(({ model }) => model !== models.triage)
        .map(({ pageIndex }) => pageIndex)
        .sort(),
    ).toEqual([0, 0, 1, 1]);
    expect(invalid.body.taxInput.form1099Ints.map((r: { box1InterestCents: number }) => r.box1InterestCents).sort()).toEqual([1000, 2000]);
  });

  it("rejects untrusted endpoints in prepareGatewayRequest", () => {
    expect(() => prepareGatewayRequest("https://example.org/api/v1/chat/completions")).toThrow("Invalid OpenRouter endpoint");
  });

  it("expands ZIP members, skipping harmless junk and keeping same-named files distinct", async () => {
    const zip = new File(
      [
        makeZip([
          { name: "2024/w2.pdf", content: "%PDF-a", method: 0 },
          { name: "2025/w2.pdf", content: "%PDF-b", method: 0 },
          { name: ".DS_Store", content: "junk", method: 0 },
        ]),
      ],
      "bundle.zip",
      { type: "application/zip" },
    );
    const { expanded, replacedZip } = await expandZipFiles([zip]);
    expect(replacedZip).toBe(true);
    expect(expanded.map((file) => file.name)).toEqual(["2024__w2.pdf", "2025__w2.pdf"]);
    expect(await expanded[0]!.text()).toBe("%PDF-a");
    expect(await expanded[1]!.text()).toBe("%PDF-b");
  });

  it("leaves a ZIP with more than 100 supported members unexpanded for the server", async () => {
    const zip = new File(
      [makeZip(Array.from({ length: 101 }, (_, index) => ({ name: `doc-${index}.csv`, content: "a,b\n1,2\n", method: 0 as const })))],
      "bundle.zip",
      { type: "application/zip" },
    );
    const { expanded, replacedZip } = await expandZipFiles([zip]);
    expect(replacedZip).toBe(false);
    expect(expanded).toHaveLength(1);
    expect(expanded[0]).toBe(zip);
    expect(expanded[0]!.name).toBe("bundle.zip");
  });

  it("leaves a ZIP containing a .txt/.md member unexpanded so the server can handle prior-year 1040 text", async () => {
    for (const textName of ["prior-1040.txt", "notes.md"]) {
      const zip = new File(
        [
          makeZip([
            { name: "w2.pdf", content: "%PDF-a", method: 0 },
            { name: textName, content: "prior year return text", method: 0 },
          ]),
        ],
        "bundle.zip",
        { type: "application/zip" },
      );
      const { expanded, replacedZip } = await expandZipFiles([zip]);
      expect(replacedZip).toBe(false);
      expect(expanded).toHaveLength(1);
      expect(expanded[0]).toBe(zip);
    }
  });

  it("stops rendering further files once the triage image byte cap is reached", async () => {
    const form = new FormData();
    form.append("files", new File(["%PDF-1.4\n%%EOF"], "a.pdf", { type: "application/pdf" }));
    form.append("files", new File(["%PDF-1.4\n%%EOF"], "b.pdf", { type: "application/pdf" }));
    const renderedFor: string[] = [];
    const attached = await withTriageImages(form, async (file) => {
      renderedFor.push(file.name);
      return Array.from({ length: 40 }, (_, index) => ({
        pageNumber: index + 1,
        blob: new Blob([new Uint8Array(MAX_TRIAGE_IMAGE_BYTES)], { type: "image/jpeg" }),
      }));
    });
    expect(renderedFor).toEqual(["a.pdf"]);
    const triageFields = [...attached.keys()].filter((key) => key.startsWith("triageImage:"));
    expect(triageFields.length).toBeGreaterThan(0);
    expect(triageFields.length).toBeLessThan(40);
  });

  it("client triage renderer and form attachment fail open when rendering is unavailable", async () => {
    const pdfFile = new File(["%PDF-1.4\n%%EOF"], "synthetic.pdf", { type: "application/pdf" });
    await expect(renderPdfTriageImages(pdfFile)).resolves.toEqual([]);
    const nullCanvas = { toBlob: (callback: (blob: Blob | null) => void) => callback(null) } as unknown as HTMLCanvasElement;
    await expect(canvasToJpegBlob(nullCanvas)).resolves.toBeNull();
    const throwingCanvas = {
      toBlob: () => {
        throw new Error("canvas offline");
      },
    } as unknown as HTMLCanvasElement;
    await expect(canvasToJpegBlob(throwingCanvas)).resolves.toBeNull();

    const form = new FormData();
    form.append("files", pdfFile);
    const failing = await withTriageImages(form, async () => {
      throw new Error("renderer offline");
    });
    expect(failing.getAll("files")).toHaveLength(1);
    expect(failing.get(triageImageFieldName(0, 1))).toBeNull();

    const jpeg = new Blob([jpegTagged(0)], { type: "image/jpeg" });
    const attached = await withTriageImages(form, async () => [{ pageNumber: 1, blob: jpeg }]);
    const part = attached.get(triageImageFieldName(0, 1));
    expect(part).toBeInstanceOf(File);
    expect((part as File).type).toBe("image/jpeg");
    expect(new Uint8Array(await (part as File).arrayBuffer())).toEqual(jpegTagged(0));
    const oversized = await withTriageImages(form, async () => [
      { pageNumber: 1, blob: new Blob([new Uint8Array(MAX_TRIAGE_IMAGE_BYTES + 1)], { type: "image/jpeg" }) },
    ]);
    expect(oversized.get(triageImageFieldName(0, 1))).toBeNull();
  });
});

import { describe, expect, it, vi } from "vitest";
import {
  MAX_TRIAGE_FORM_ENTRIES,
  MAX_TRIAGE_IMAGE_BYTES,
  MAX_TRIAGE_IMAGES_TOTAL_BYTES,
  parseTriageImages,
} from "../../src/server/ingest/ingest-form.js";
import { triageImageFieldName } from "../../src/ui/upload/client-pdf-triage-images.js";

function makeJpegBytes(length: number, tag = 0x41): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(length));
  if (length >= 3) {
    bytes[0] = 0xff;
    bytes[1] = 0xd8;
    bytes[2] = 0xff;
  }
  if (length >= 4) bytes[3] = tag;
  return bytes;
}

function makePdfFile(name = "synthetic.pdf"): File {
  return new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], name, { type: "application/pdf" });
}

class SpoofedSizeFile extends File {
  readonly #reportedSize: number;

  constructor(bytes: Uint8Array<ArrayBuffer>, name: string, reportedSize: number) {
    super([bytes], name, { type: "image/jpeg" });
    this.#reportedSize = reportedSize;
  }

  override get size(): number {
    return this.#reportedSize;
  }
}

describe("parseTriageImages bounds and adversarial inputs", () => {
  it("accepts exact MAX_TRIAGE_IMAGE_BYTES and skips zero-byte and oversized parts without calling arrayBuffer", async () => {
    const pdfFile = makePdfFile();
    const form = new FormData();
    const emptyFile = new File([], "empty.jpg", { type: "image/jpeg" });
    const exactMaxFile = new File([makeJpegBytes(MAX_TRIAGE_IMAGE_BYTES, 0x42)], "exact.jpg", { type: "image/jpeg" });
    const oversizedFile = new File([makeJpegBytes(MAX_TRIAGE_IMAGE_BYTES + 1, 0x43)], "oversized.jpg", { type: "image/jpeg" });

    const emptySpy = vi.spyOn(emptyFile, "arrayBuffer");
    const exactSpy = vi.spyOn(exactMaxFile, "arrayBuffer");
    const oversizedSpy = vi.spyOn(oversizedFile, "arrayBuffer");

    form.append(triageImageFieldName(0, 1), emptyFile);
    form.append(triageImageFieldName(0, 2), exactMaxFile);
    form.append(triageImageFieldName(0, 3), oversizedFile);

    const parsed = await parseTriageImages(form, [pdfFile]);
    expect([...(parsed.get(0)?.keys() ?? [])]).toEqual([1]);
    expect(emptySpy).not.toHaveBeenCalled();
    expect(exactSpy).toHaveBeenCalledTimes(1);
    expect(oversizedSpy).not.toHaveBeenCalled();
  });

  it("stops copying parts once MAX_TRIAGE_IMAGES_TOTAL_BYTES is reached", async () => {
    const pdfFile = makePdfFile();
    const form = new FormData();
    const chunkBytes = MAX_TRIAGE_IMAGE_BYTES;
    const chunksNeeded = Math.floor(MAX_TRIAGE_IMAGES_TOTAL_BYTES / chunkBytes);
    const remainder = MAX_TRIAGE_IMAGES_TOTAL_BYTES - chunksNeeded * chunkBytes;
    const spies: Array<ReturnType<typeof vi.spyOn>> = [];

    for (let i = 0; i < chunksNeeded; i++) {
      const file = new File([makeJpegBytes(chunkBytes, (i % 200) + 1)], `page-${i + 1}.jpg`, { type: "image/jpeg" });
      spies.push(vi.spyOn(file, "arrayBuffer"));
      form.append(triageImageFieldName(0, i + 1), file);
    }

    const fillerFile = new File([makeJpegBytes(remainder, 0x77)], "filler.jpg", { type: "image/jpeg" });
    const fillerSpy = vi.spyOn(fillerFile, "arrayBuffer");
    form.append(triageImageFieldName(0, chunksNeeded + 1), fillerFile);

    const postCapSpies: Array<ReturnType<typeof vi.spyOn>> = [];
    for (let i = 0; i < 5; i++) {
      const postCapFile = new File([makeJpegBytes(64, 0x88)], `post-cap-${i}.jpg`, { type: "image/jpeg" });
      postCapSpies.push(vi.spyOn(postCapFile, "arrayBuffer"));
      form.append(triageImageFieldName(0, chunksNeeded + 2 + i), postCapFile);
    }

    const parsed = await parseTriageImages(form, [pdfFile]);
    expect(parsed.get(0)?.size).toBe(chunksNeeded + 1);
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(fillerSpy).toHaveBeenCalledTimes(1);
    for (const spy of postCapSpies) expect(spy).not.toHaveBeenCalled();
  });

  it("skips a near-cap oversized part via value.size while still accepting a smaller valid part that fits", async () => {
    const pdfFile = makePdfFile();
    const form = new FormData();
    const chunkSize = MAX_TRIAGE_IMAGE_BYTES;
    const fullChunks = Math.floor(MAX_TRIAGE_IMAGES_TOTAL_BYTES / chunkSize) - 1;
    const usedAfterFull = fullChunks * chunkSize;
    const leaveRoom = 1024;
    const almostFullChunk = MAX_TRIAGE_IMAGES_TOTAL_BYTES - usedAfterFull - leaveRoom;

    const firstPartSize = Math.floor(almostFullChunk / 2);
    const secondPartSize = almostFullChunk - firstPartSize;

    let page = 1;
    for (let i = 0; i < fullChunks; i++) {
      form.append(triageImageFieldName(0, page), new File([makeJpegBytes(chunkSize, 0x11)], `p-${page}.jpg`, { type: "image/jpeg" }));
      page += 1;
    }
    form.append(triageImageFieldName(0, page), new File([makeJpegBytes(firstPartSize, 0x12)], `p-${page}.jpg`, { type: "image/jpeg" }));
    page += 1;
    form.append(triageImageFieldName(0, page), new File([makeJpegBytes(secondPartSize, 0x13)], `p-${page}.jpg`, { type: "image/jpeg" }));
    page += 1;

    const tooBigForRemaining = new File([makeJpegBytes(leaveRoom + 1, 0x20)], "too-big.jpg", { type: "image/jpeg" });
    const tooBigSpy = vi.spyOn(tooBigForRemaining, "arrayBuffer");
    form.append(triageImageFieldName(0, page), tooBigForRemaining);
    const skippedPageIndex = page - 1;
    page += 1;

    const exactFit = new File([makeJpegBytes(leaveRoom, 0x21)], "exact-fit.jpg", { type: "image/jpeg" });
    const exactFitSpy = vi.spyOn(exactFit, "arrayBuffer");
    form.append(triageImageFieldName(0, page), exactFit);
    const fitPageIndex = page - 1;
    page += 1;

    const afterCap = new File([makeJpegBytes(16, 0x22)], "after-cap.jpg", { type: "image/jpeg" });
    const afterCapSpy = vi.spyOn(afterCap, "arrayBuffer");
    form.append(triageImageFieldName(0, page), afterCap);
    const afterCapPageIndex = page - 1;

    const parsed = await parseTriageImages(form, [pdfFile]);
    const pages = parsed.get(0);
    expect(pages?.has(skippedPageIndex)).toBe(false);
    expect(pages?.has(fitPageIndex)).toBe(true);
    expect(pages?.has(afterCapPageIndex)).toBe(false);
    expect(tooBigSpy).not.toHaveBeenCalled();
    expect(exactFitSpy).toHaveBeenCalledTimes(1);
    expect(afterCapSpy).not.toHaveBeenCalled();
  });

  it("enforces post-copy byte bounds against spoofed File.size values and skips invalid reported sizes pre-copy", async () => {
    const pdfFile = makePdfFile();
    const form = new FormData();

    const spoofedOversized = new SpoofedSizeFile(makeJpegBytes(MAX_TRIAGE_IMAGE_BYTES + 1, 0x51), "spoof-big.jpg", 32);
    const spoofedOversizedSpy = vi.spyOn(spoofedOversized, "arrayBuffer");
    form.append(triageImageFieldName(0, 1), spoofedOversized);

    const spoofedEmpty = new SpoofedSizeFile(new Uint8Array(new ArrayBuffer(0)), "spoof-empty.jpg", 32);
    const spoofedEmptySpy = vi.spyOn(spoofedEmpty, "arrayBuffer");
    form.append(triageImageFieldName(0, 2), spoofedEmpty);

    const spoofedNegative = new SpoofedSizeFile(makeJpegBytes(32, 0x52), "spoof-neg.jpg", -10);
    const spoofedNegativeSpy = vi.spyOn(spoofedNegative, "arrayBuffer");
    form.append(triageImageFieldName(0, 3), spoofedNegative);

    const spoofedNan = new SpoofedSizeFile(makeJpegBytes(32, 0x53), "spoof-nan.jpg", Number.NaN);
    const spoofedNanSpy = vi.spyOn(spoofedNan, "arrayBuffer");
    form.append(triageImageFieldName(0, 4), spoofedNan);

    const validFile = new File([makeJpegBytes(64, 0x54)], "valid.jpg", { type: "image/jpeg" });
    form.append(triageImageFieldName(0, 5), validFile);

    const parsed = await parseTriageImages(form, [pdfFile]);
    expect([...(parsed.get(0)?.keys() ?? [])]).toEqual([4]);
    expect(spoofedOversizedSpy).toHaveBeenCalledTimes(1);
    expect(spoofedEmptySpy).toHaveBeenCalledTimes(1);
    expect(spoofedNegativeSpy).not.toHaveBeenCalled();
    expect(spoofedNanSpy).not.toHaveBeenCalled();
  });

  it("rejects spoofed small File.size that would exceed remaining MAX_TRIAGE_IMAGES_TOTAL_BYTES", async () => {
    const pdfFile = makePdfFile();
    const form = new FormData();
    const chunkSize = MAX_TRIAGE_IMAGE_BYTES;
    const chunks = Math.floor(MAX_TRIAGE_IMAGES_TOTAL_BYTES / chunkSize);
    const remaining = MAX_TRIAGE_IMAGES_TOTAL_BYTES - chunks * chunkSize;

    for (let i = 0; i < chunks; i++) {
      form.append(triageImageFieldName(0, i + 1), new File([makeJpegBytes(chunkSize, 0x60)], `c-${i}.jpg`, { type: "image/jpeg" }));
    }

    const spoofedOverflow = new SpoofedSizeFile(makeJpegBytes(remaining + 64, 0x61), "spoof-overflow.jpg", Math.max(1, remaining));
    const spoofedOverflowSpy = vi.spyOn(spoofedOverflow, "arrayBuffer");
    form.append(triageImageFieldName(0, chunks + 1), spoofedOverflow);

    const parsed = await parseTriageImages(form, [pdfFile]);
    expect(parsed.get(0)?.size).toBe(chunks);
    expect(parsed.get(0)?.has(chunks)).toBe(false);
    expect(spoofedOverflowSpy).toHaveBeenCalledTimes(1);
  });

  it("caps scanned FormData entries at MAX_TRIAGE_FORM_ENTRIES and skips entries beyond the cap", async () => {
    const pdfFile = makePdfFile();
    const form = new FormData();

    for (let i = 0; i < MAX_TRIAGE_FORM_ENTRIES - 1; i++) {
      form.append("noise", String(i));
    }

    const atCapFile = new File([makeJpegBytes(64, 0x71)], "at-cap.jpg", { type: "image/jpeg" });
    const atCapSpy = vi.spyOn(atCapFile, "arrayBuffer");
    form.append(triageImageFieldName(0, 1), atCapFile);

    const beyondCapFile = new File([makeJpegBytes(64, 0x72)], "beyond-cap.jpg", { type: "image/jpeg" });
    const beyondCapSpy = vi.spyOn(beyondCapFile, "arrayBuffer");
    form.append(triageImageFieldName(0, 2), beyondCapFile);

    const parsed = await parseTriageImages(form, [pdfFile]);
    expect([...(parsed.get(0)?.keys() ?? [])]).toEqual([0]);
    expect(atCapSpy).toHaveBeenCalledTimes(1);
    expect(beyondCapSpy).not.toHaveBeenCalled();
  });
});

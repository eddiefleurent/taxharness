import { createHash } from "node:crypto";
import { resolve } from "node:path";
import { describe, expect } from "vitest";
import { reconstructLayoutPage } from "../../src/parsers/pdf-layout-grid.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { pdfPages } from "../helpers/pdf-pages.js";

const F1040_PDF = resolve(process.cwd(), "assets/forms/2025/f1040.pdf");
const F1116_PDF = resolve(process.cwd(), "assets/forms/2025/f1116.pdf");
const PAGE_1_LINES = 76;
const PAGE_2_SHA256 = "ae2a507f9bdf4a917aa3d849c6daf31a4ee257562dea1943bedfd3c9d1b72ceb";

describe("official 2025 Form 1040 browser layout", () => {
  test("renders page 1 for the panel only after the rotated margin label is dropped", async () => {
    const pages = await pdfPages(F1040_PDF);
    expect(pages).toHaveLength(2);
    expect(reconstructLayoutPage(pages[0]!)).toBeNull();
    const page = reconstructLayoutPage(pages[0]!, { mode: "drop-rotated" });
    expect(page).not.toBeNull();
    const lines = page!.split("\n");
    expect(lines).toHaveLength(PAGE_1_LINES);
    expect(lines[1]).toContain("2025");
    expect(page).not.toContain("20 25");
  });

  test("keeps page 2 byte-stable", async () => {
    const pages = await pdfPages(F1040_PDF);
    const strict = reconstructLayoutPage(pages[1]!);
    const panel = reconstructLayoutPage(pages[1]!, { mode: "drop-rotated" });
    expect(strict).not.toBeNull();
    expect(panel).toBe(strict);
    expect(createHash("sha256").update(panel!).digest("hex")).toBe(PAGE_2_SHA256);
  });
});

describe("official 2025 Form 1116 browser layout", () => {
  test("rejects page 1 in strict mode and renders it for the panel", async () => {
    const pages = await pdfPages(F1116_PDF);
    expect(pages).toHaveLength(2);
    expect(reconstructLayoutPage(pages[0]!)).toBeNull();
    const panel = reconstructLayoutPage(pages[0]!, { mode: "drop-rotated" });
    expect(panel).not.toBeNull();
    expect(panel!.split("\n")).toHaveLength(61);
  });

  test("keeps page 2 stable across both modes", async () => {
    const pages = await pdfPages(F1116_PDF);
    const strict = reconstructLayoutPage(pages[1]!);
    const panel = reconstructLayoutPage(pages[1]!, { mode: "drop-rotated" });
    expect(strict).not.toBeNull();
    expect(strict!.split("\n")).toHaveLength(51);
    expect(panel).toBe(strict);
  });
});

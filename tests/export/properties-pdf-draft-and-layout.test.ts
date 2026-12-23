import { decodePDFRawStream, ParseSpeeds, PDFArray, PDFDocument, PDFName, PDFRawStream, StandardFonts } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { generateValidatedFilingPacket, markDraftDocument } from "../../src/export/filing-pack.js";
import { sanitizePdfText, truncatePdfTextToWidth, wrapPdfTextLines } from "../../src/export/pdf/pdf-text-layout.js";
import {
  appendStateWorksheetPages,
  buildStateFallbackNotice,
  planStatePdfExports,
} from "../../src/export/states/state-acroform-registry.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";

interface DrawnTextOp {
  text: string;
  fontSize: number;
  x: number;
  y: number;
}

function extractPageTextOps(pdf: PDFDocument, pageIndex: number): DrawnTextOp[] {
  const contents = pdf.getPage(pageIndex).node.lookup(PDFName.of("Contents"));
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  const ops: DrawnTextOp[] = [];
  for (const ref of refs) {
    const stream = ref instanceof PDFRawStream ? ref : pdf.context.lookup(ref);
    if (!(stream instanceof PDFRawStream)) continue;
    const content = Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
    let currentSize = 0;
    let currentX = 0;
    let currentY = 0;
    for (const line of content.split(/\r?\n/)) {
      const tfMatch = line.match(/\/\S+\s+(\d+(?:\.\d+)?)\s+Tf/);
      if (tfMatch?.[1] !== undefined) currentSize = Number.parseFloat(tfMatch[1]);
      const tmMatch = line.match(/1\s+0\s+0\s+1\s+(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Tm/);
      if (tmMatch?.[1] !== undefined && tmMatch[2] !== undefined) {
        currentX = Number.parseFloat(tmMatch[1]);
        currentY = Number.parseFloat(tmMatch[2]);
      }
      const tdMatch = line.match(/(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s+Td/);
      if (tdMatch?.[1] !== undefined && tdMatch[2] !== undefined) {
        currentX += Number.parseFloat(tdMatch[1]);
        currentY += Number.parseFloat(tdMatch[2]);
      }
      const tjMatch = line.match(/<([\dA-Fa-f]+)>\s+Tj/);
      if (tjMatch?.[1] !== undefined) {
        const text = Buffer.from(tjMatch[1], "hex").toString("latin1");
        ops.push({ text, fontSize: currentSize, x: currentX, y: currentY });
      }
    }
  }
  return ops;
}

describe("PDF text layout helpers", () => {
  it("sanitizes non-WinAnsi symbols, wraps overlong tokens, and truncates by width", async () => {
    const doc = await PDFDocument.create();
    const regular = await doc.embedFont(StandardFonts.Helvetica);
    const bold = await doc.embedFont(StandardFonts.HelveticaBold);

    expect(sanitizePdfText("Income ≥ $1,000,000 — check ≤ limit ≠ 0 …", regular)).toBe("Income >= $1,000,000 -- check <= limit != 0 ...");
    expect(() => regular.widthOfTextAtSize(sanitizePdfText("Notice → ✓ 😀", regular), 9)).not.toThrow();

    const longToken = "SUPERLONGUNSPACEDTOKEN_".repeat(8);
    const wrapped = wrapPdfTextLines(longToken, regular, 9, 180);
    expect(wrapped.length).toBeGreaterThan(1);
    for (const line of wrapped) {
      expect(regular.widthOfTextAtSize(line, 9)).toBeLessThanOrEqual(180);
    }

    const wideCode = "WWWWWWWWWWWWWWWW";
    const truncated = truncatePdfTextToWidth(wideCode, bold, 9, 66);
    expect(truncated.endsWith("...")).toBe(true);
    expect(bold.widthOfTextAtSize(truncated, 9)).toBeLessThanOrEqual(66);
  });
});

describe("draft cover page pagination and US Letter preservation", () => {
  it("paginates long readiness reason lists across US Letter cover pages without altering existing page boxes", async () => {
    const doc = await PDFDocument.create();
    const form = doc.getForm();
    const origPage = doc.addPage([612, 792]);
    const field = form.createTextField("bottom_field");
    field.addToPage(origPage, { x: 10, y: 5, width: 100, height: 15 });
    field.setText("intact");

    const reasons = Array.from({ length: 70 }, (_, i) => ({
      code: `REASON_${i}`,
      message: `Item ${i}: confirm threshold ≥ $${(i + 1) * 1000} and review ${"UNSPACED_IDENTIFIER_".repeat(5)} before filing.`,
    }));

    await markDraftDocument(doc, { status: "draft", reasons }, [
      { code: "MANUAL_1", message: "Attach Schedule ≥ 1 worksheet with manual signature." },
    ]);

    const saved = await doc.save();
    const loaded = await PDFDocument.load(saved, { parseSpeed: ParseSpeeds.Fastest });
    expect(loaded.getPageCount()).toBeGreaterThanOrEqual(3);
    expect(loaded.getForm().getTextField("bottom_field").getText()).toBe("intact");

    for (let i = 0; i < loaded.getPageCount(); i++) {
      expect(loaded.getPage(i).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
      expect(loaded.getPage(i).getCropBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    }

    const allCoverText = Array.from({ length: loaded.getPageCount() - 1 }, (_, i) =>
      extractPageTextOps(loaded, i)
        .map((op) => op.text)
        .join(" "),
    ).join(" ");
    expect(allCoverText).toContain("DRAFT - NOT READY TO FILE");
    expect(allCoverText).toContain("MANUAL COMPLETION REQUIRED");
    expect(allCoverText).toContain("Item 0: confirm threshold >= $1000");
    expect(allCoverText).toContain("Item 69: confirm threshold >= $70000");

    const originalPageText = extractPageTextOps(loaded, loaded.getPageCount() - 1)
      .map((op) => op.text)
      .join(" ");
    expect(originalPageText).toContain("DRAFT - NOT READY TO FILE");
  });
});

describe("state worksheet and transfer sheet layout bounds", () => {
  it("wraps NJ, VT, and CA fallback notices in bold 8.5pt within 508pt and truncates wide line codes within 66pt", async () => {
    const cases: Array<{ label: string; input: TaxReturnInputDraft; unmappedFields?: string[] }> = [
      {
        label: "NJ $1M+ shared field fallback",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "NJ",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic",
              state: "NJ",
              box1WagesCents: 120_000_000,
              box2FedWithheldCents: 20_000_000,
              box16StateWagesCents: 120_000_000,
              box17StateWithheldCents: 8_000_000,
            },
          ],
        },
      },
      {
        label: "VT part-year residency fallback",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "VT",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          partYearStates: [
            {
              state: "VT",
              residency: "part_year",
              startDate: "2025-01-01",
              endDate: "2025-06-30",
              residentDays: 181,
              apportionmentRatio: 0.49589,
            },
          ],
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic",
              state: "VT",
              box1WagesCents: 9_000_000,
              box2FedWithheldCents: 1_500_000,
              box16StateWagesCents: 4_500_000,
              box17StateWithheldCents: 250_000,
            },
          ],
        },
      },
      {
        label: "CA unmapped fields fallback",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "CA",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic",
              state: "CA",
              box1WagesCents: 10_000_000,
              box2FedWithheldCents: 1_800_000,
              box16StateWagesCents: 10_000_000,
              box17StateWithheldCents: 600_000,
            },
          ],
        },
        unmappedFields: ["f1", "f2", "f3"],
      },
      {
        label: "WV native worksheet-tier notice and portals",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "WV",
          roundingMode: "wholeDollar",
          federalDependentCredits: { dependents: [] },
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Synthetic",
              state: "WV",
              box1WagesCents: 8_500_000,
              box2FedWithheldCents: 1_200_000,
              box16StateWagesCents: 8_500_000,
              box17StateWithheldCents: 350_000,
            },
          ],
        },
      },
    ];

    for (const testCase of cases) {
      const result = calculateReturn(testCase.input);
      const plans = planStatePdfExports(testCase.input, result);
      expect(plans.length, testCase.label).toBeGreaterThan(0);
      const plan = plans[0];
      if (!plan) throw new Error(`${testCase.label}: expected a planned state PDF export`);
      plan.stateReturn.lines.push({ line: "WWWWWWWWWWWWWW", label: "Verify threshold ≥ $50,000 for credit", amountCents: 12_300 });
      const hasOfficialSpecs = plan.tier === "official" && plan.specs.length > 0;
      const notice = buildStateFallbackNotice(
        plan,
        hasOfficialSpecs || testCase.unmappedFields !== undefined,
        testCase.unmappedFields ?? [],
      );
      expect(notice !== undefined, testCase.label).toBe(true);

      const doc = await PDFDocument.create();
      await appendStateWorksheetPages(doc, result, plan, notice, testCase.input);
      const bold = await doc.embedFont(StandardFonts.HelveticaBold);
      const regular = await doc.embedFont(StandardFonts.Helvetica);

      const saved = await PDFDocument.load(await doc.save(), { parseSpeed: ParseSpeeds.Fastest });
      for (let i = 0; i < saved.getPageCount(); i++) {
        expect(saved.getPage(i).getMediaBox(), testCase.label).toEqual({ x: 0, y: 0, width: 612, height: 792 });
        const ops = extractPageTextOps(saved, i);
        for (const op of ops) {
          expect(op.y, `${testCase.label}: ${op.text}`).toBeGreaterThanOrEqual(40);
          if (Math.abs(op.fontSize - 8.5) < 0.01 && Math.abs(op.x - 52) < 0.5) {
            expect(bold.widthOfTextAtSize(op.text, 8.5), `${testCase.label}: ${op.text}`).toBeLessThanOrEqual(508);
          }
          if (Math.abs(op.fontSize - 9) < 0.01 && Math.abs(op.x - 44) < 0.5 && op.text.includes("WWW")) {
            expect(bold.widthOfTextAtSize(op.text, 9), `${testCase.label}: ${op.text}`).toBeLessThanOrEqual(66);
          }
          if (Math.abs(op.fontSize - 14) < 0.01) {
            expect(bold.widthOfTextAtSize(op.text, 14), `${testCase.label}: ${op.text}`).toBeLessThanOrEqual(524);
          }
          if (Math.abs(op.fontSize - 9) < 0.01 && Math.abs(op.x - 44) < 0.5 && op.text.includes(plan.formName)) {
            expect(regular.widthOfTextAtSize(op.text, 9), `${testCase.label}: ${op.text}`).toBeLessThanOrEqual(524);
          }
        }
      }
    }
  });

  it("paginates long worksheet checklists, credits, and portal guidance without clipping below the bottom margin", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "SC",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic",
          state: "SC",
          box1WagesCents: 10_000_000,
          box2FedWithheldCents: 1_500_000,
          box16StateWagesCents: 10_000_000,
          box17StateWithheldCents: 500_000,
        },
      ],
      form1099Rs: [
        {
          id: "r1",
          payer: "Pension",
          box1GrossDistributionCents: 1_000_000,
          box2aTaxableAmountCents: 1_000_000,
          box4FedWithheldCents: 100_000,
          box7DistributionCode: "7",
          state: "SC",
          stateWithheldCents: 50_000,
        },
      ],
      form1099Necs: [{ id: "n1", payer: "Client", box1NonemployeeCompensationCents: 500_000, state: "SC", stateWithheldCents: 25_000 }],
    };
    const result = calculateReturn(input);
    const plan = planStatePdfExports(input, result)[0];
    if (!plan) throw new Error("Expected SC state plan");
    for (let i = 0; i < 45; i++) {
      plan.stateReturn.lines.push({
        line: `L${i + 1}`,
        label: `Synthetic overflow line ${i + 1} to force multi-page pagination before checklist and portals`,
        amountCents: (i + 1) * 10_000,
      });
    }
    const notice = buildStateFallbackNotice(plan, false, []);
    const doc = await PDFDocument.create();
    await appendStateWorksheetPages(doc, result, plan, notice, input);

    const saved = await PDFDocument.load(await doc.save(), { parseSpeed: ParseSpeeds.Fastest });
    const regular = await saved.embedFont(StandardFonts.Helvetica);
    expect(saved.getPageCount()).toBeGreaterThanOrEqual(2);
    const allText: string[] = [];
    for (let i = 0; i < saved.getPageCount(); i++) {
      expect(saved.getPage(i).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
      const ops = extractPageTextOps(saved, i);
      for (const op of ops) {
        expect(op.y, `page ${i}: ${op.text}`).toBeGreaterThanOrEqual(40);
        if (Math.abs(op.fontSize - 9) < 0.01 && Math.abs(op.x - 44) < 0.5) {
          expect(regular.widthOfTextAtSize(op.text, 9), `page ${i}: ${op.text}`).toBeLessThanOrEqual(524);
        }
        allText.push(op.text);
      }
    }
    const joined = allText.join(" ");
    expect(joined).toContain("NOT A FILEABLE TAX FORM");
    expect(joined).toContain("ATTACHMENT CHECKLIST");
    expect(joined).toContain("SUBMISSION AND PORTAL GUIDANCE");
    expect(joined).toContain("https://mydorway.dor.sc.gov/");
  });

  it("wraps 5-state transfer sheet subtitle within 524pt, truncates wide line codes within 84pt, and sanitizes non-WinAnsi text", async () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "mfj",
      state: "CA",
      roundingMode: "wholeDollar",
      federalDependentCredits: { dependents: [] },
      partYearStates: [
        { state: "CA", residency: "part_year", startDate: "2025-01-01", endDate: "2025-03-31", residentDays: 90, apportionmentRatio: 0.25 },
        { state: "NY", residency: "part_year", startDate: "2025-04-01", endDate: "2025-05-31", residentDays: 61, apportionmentRatio: 0.17 },
        { state: "NJ", residency: "part_year", startDate: "2025-06-01", endDate: "2025-07-31", residentDays: 61, apportionmentRatio: 0.17 },
        { state: "MA", residency: "part_year", startDate: "2025-08-01", endDate: "2025-09-30", residentDays: 61, apportionmentRatio: 0.17 },
        { state: "NC", residency: "part_year", startDate: "2025-10-01", endDate: "2025-12-31", residentDays: 92, apportionmentRatio: 0.24 },
      ],
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Synthetic",
          state: "CA",
          box1WagesCents: 15_000_000,
          box2FedWithheldCents: 2_500_000,
          box16StateWagesCents: 3_750_000,
          box17StateWithheldCents: 250_000,
        },
      ],
    };

    const result = calculateReturn(input);
    const firstState = result.stateReturns?.[0];
    if (firstState && firstState.status === "calculated") {
      firstState.lines.push({ line: "WWWWWWWWWWWWWWWW", label: "State adjustment ≥ $1,000 — check limit", amountCents: 100_000 });
    }

    const packet = await generateValidatedFilingPacket(result, { input });
    const loaded = await PDFDocument.load(packet.pdf, { parseSpeed: ParseSpeeds.Fastest });
    const regular = await loaded.embedFont(StandardFonts.Helvetica);
    const bold = await loaded.embedFont(StandardFonts.HelveticaBold);

    const subtitleOps: DrawnTextOp[] = [];
    for (let i = 0; i < loaded.getPageCount(); i++) {
      expect(loaded.getPage(i).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
      const ops = extractPageTextOps(loaded, i);
      for (const op of ops) {
        if (Math.abs(op.fontSize - 15) < 0.01) {
          expect(bold.widthOfTextAtSize(op.text, 15)).toBeLessThanOrEqual(524);
        }
        if (Math.abs(op.fontSize - 9) < 0.01 && Math.abs(op.x - 44) < 0.5 && op.y > 680) {
          subtitleOps.push(op);
          expect(regular.widthOfTextAtSize(op.text, 9)).toBeLessThanOrEqual(524);
        }
        if (Math.abs(op.fontSize - 9) < 0.01 && Math.abs(op.x - 44) < 0.5 && op.text.includes("WWW")) {
          expect(bold.widthOfTextAtSize(op.text, 9)).toBeLessThanOrEqual(84);
          expect(op.text.endsWith("...")).toBe(true);
        }
      }
    }
    expect(subtitleOps.length).toBeGreaterThanOrEqual(2);
    const fullText = Array.from({ length: loaded.getPageCount() }, (_, i) =>
      extractPageTextOps(loaded, i)
        .map((op) => op.text)
        .join(" "),
    ).join(" ");
    expect(fullText).toContain("State adjustment >= $1,000 -- check limit");
  });
});

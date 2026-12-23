import { existsSync, readFileSync } from "node:fs";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";
import {
  mandatoryPagesOf,
  resolveSelectedAmendmentPages,
  STATE_AMENDMENT_PAGE_MANIFESTS,
} from "../../src/export/amendments/state-amendment-page-manifests.js";
import type { OfficialAmendedFormEntry } from "../../src/export/amendments/state-amendment-verify.js";
import { generateAmendmentPacket } from "../../src/export/index.js";
import { decryptPdfIfEncrypted } from "../../src/export/pdf/pdf-decrypt.js";
import { AuditInputSchema } from "../../src/tax/index.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const loadAll = async (key: string): Promise<Uint8Array | undefined> => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);

type SlicedState = "LA" | "AL" | "ID" | "HI" | "MT" | "MO" | "OK";

const REQUIRED_ASSETS = [
  "f1040x",
  "states/la_it540",
  "states/al_40",
  "states/id_40",
  "states/hi_n11",
  "states/mt_form2",
  "states/mo_1040",
  "states/ok_511",
] as const;
const installed = REQUIRED_ASSETS.every((key) => existsSync(asset(key)));

function buildResidentInput(state: SlicedState, interestDollars: number, treasuryDollars = 0) {
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Example Payroll LLC",
        box1WagesCents: 7_500_000,
        box2FedWithheldCents: 1_500_000,
        state,
        box16StateWagesCents: 7_500_000,
        box17StateWithheldCents: 320_000,
      },
    ],
    form1099Ints: [
      {
        id: "i1",
        payer: "Example Bank",
        box1InterestCents: interestDollars * 100,
        ...(treasuryDollars > 0 ? { box3UsTreasuryInterestCents: treasuryDollars * 100 } : {}),
      },
    ],
  });
}

async function readPdfPagesText(bytes: Uint8Array): Promise<string[]> {
  const doc = await getDocument({ data: new Uint8Array(bytes), verbosity: 0 }).promise;
  const pages: string[] = [];
  for (let p = 1; p <= doc.numPages; p++) {
    const content = await (await doc.getPage(p)).getTextContent();
    const text = content.items
      .map((item) => ("str" in item ? item.str : ""))
      .join(" ")
      .replace(/\s+/g, " ");
    pages.push(text);
  }
  return pages;
}

async function loadDecryptedPdf(templateKey: string): Promise<PDFDocument> {
  const raw = new Uint8Array(readFileSync(asset(`states/${templateKey}`)));
  const bytes = await decryptPdfIfEncrypted(raw);
  return PDFDocument.load(bytes, { ignoreEncryption: true, parseSpeed: ParseSpeeds.Fastest });
}

describe.skipIf(!installed && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")(
  "dynamic populated-page slicing for LA, AL, ID, HI, MT, MO, and OK resident amendments",
  () => {
    const compactCases: ReadonlyArray<{
      state: SlicedState;
      templateKey: keyof typeof STATE_AMENDMENT_PAGE_MANIFESTS;
      expectedTotalPages: number;
      forbiddenSnippets: readonly string[];
    }> = [
      {
        state: "LA",
        templateKey: "la_it540",
        expectedTotalPages: 5,
        forbiddenSnippets: ["FILE ONLINE ON Fast. Easy. Absolutely Free", "SCHEDULE C – 2025", "SCHEDULE E – 2025"],
      },
      {
        state: "AL",
        templateKey: "al_40",
        expectedTotalPages: 3,
        forbiddenSnippets: ["SCHEDULE A", "Credit For Taxes Paid To Other States", "Federal Income Tax Deduction Worksheet"],
      },
      {
        state: "ID",
        templateKey: "id_40",
        expectedTotalPages: 4,
        forbiddenSnippets: ["Form 40 — Instructions", "Calculating the Food Tax Credit"],
      },
      {
        state: "HI",
        templateKey: "hi_n11",
        expectedTotalPages: 5,
        forbiddenSnippets: ["SCHEDULE CR Page 2", "TAX CREDITS FOR HAWAII RESIDENTS"],
      },
      {
        state: "MT",
        templateKey: "mt_form2",
        expectedTotalPages: 4,
        forbiddenSnippets: [
          "Schedule II – Tax on Montana Source Income",
          "Schedule III – Tax Credits",
          "Schedule 2EC – Elderly Homeowner/Renter",
        ],
      },
      {
        state: "MO",
        templateKey: "mo_1040",
        expectedTotalPages: 6,
        forbiddenSnippets: ["Part A Resident/Nonresident Status", "2025 Tax Chart", "MO-A Page 1", "Certification of Rent Paid"],
      },
      {
        state: "OK",
        templateKey: "ok_511",
        expectedTotalPages: 5,
        forbiddenSnippets: [
          "2025 OKLAHOMA INCOME TAX TABLE",
          "Way2Go Card",
          "Schedule 511-A: Oklahoma Subtractions",
          "Form 538-S Instructions",
        ],
      },
    ];

    for (const tc of compactCases) {
      it(`${tc.state} emits compact ${tc.expectedTotalPages}-page packet without booklet, flyer, tax-table, or nonresident pages`, async () => {
        const original = buildResidentInput(tc.state, 1000);
        const corrected = buildResidentInput(tc.state, 5000);
        const packet = await generateAmendmentPacket(
          corrected,
          {
            original,
            previouslyAdjusted: false,
            paidCents: 0,
            overpaymentCents: 0,
            statePayments: { [tc.state]: { paidCents: 20_000, overpaymentCents: 0 } },
            reason: "income",
            confirmed: true,
          },
          loadAll,
        );
        const sp = packet.statePackets.find((item) => item.code === tc.state);
        if (sp?.tier !== "official") throw Error(sp?.fallbackReason ?? `missing ${tc.state} official packet`);
        const pdfDoc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
        expect(sp.pageCount).toBe(tc.expectedTotalPages);
        expect(pdfDoc.getPageCount()).toBe(tc.expectedTotalPages);

        const pagesText = await readPdfPagesText(sp.pdf);
        const combined = pagesText.join("\n");
        for (const forbidden of tc.forbiddenSnippets) {
          expect(combined, `${tc.state} packet must omit "${forbidden}"`).not.toContain(forbidden);
        }
      }, 30_000);
    }

    it("includes OK Schedule 511-A when Treasury subtractions are populated and reconciles AcroForm readback", async () => {
      const original = buildResidentInput("OK", 1000, 0);
      const corrected = buildResidentInput("OK", 4000, 2500);
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { OK: { paidCents: 10_000, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        loadAll,
      );
      const sp = packet.statePackets.find((item) => item.code === "OK");
      if (sp?.tier !== "official") throw Error(sp?.fallbackReason ?? "missing OK official packet");
      expect(sp.pageCount).toBe(6);

      const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const form = doc.getForm();
      expect(form.getTextField("ok_511.511A 1").getText()?.trim()).toBe("2500");
      expect(form.getTextField("ok_511.511A 18").getText()?.trim()).toBe("2500");
      expect(form.getCheckBox("ok_511.Amended").isChecked()).toBe(true);
    }, 30_000);

    it("dynamically includes allowlisted conditional schedules only when populated and ignores shared core widgets and zeros", async () => {
      const scheduleCases: ReadonlyArray<{
        templateKey: keyof typeof STATE_AMENDMENT_PAGE_MANIFESTS;
        scheduleField: string;
        schedulePage: number;
      }> = [
        { templateKey: "la_it540", scheduleField: "SchCTotalTaxOtherState", schedulePage: 5 },
        { templateKey: "la_it540", scheduleField: "SchEFedAGI", schedulePage: 7 },
        { templateKey: "al_40", scheduleField: "TOTMEDEXP", schedulePage: 2 },
        { templateKey: "al_40", scheduleField: "SCHCRWKSHTPTLN1", schedulePage: 8 },
        { templateKey: "hi_n11", scheduleField: "NAMECOPYCRP1", schedulePage: 4 },
        { templateKey: "mt_form2", scheduleField: "Schedule I, Part I, Line 1", schedulePage: 2 },
        { templateKey: "mo_1040", scheduleField: "moa_1y", schedulePage: 5 },
        { templateKey: "ok_511", scheduleField: "511A 1", schedulePage: 44 },
        { templateKey: "ok_511", scheduleField: "511B 7", schedulePage: 45 },
        { templateKey: "ok_511", scheduleField: "511E 1", schedulePage: 46 },
      ];

      const docCache = new Map<string, PDFDocument>();
      for (const sc of scheduleCases) {
        let doc = docCache.get(sc.templateKey);
        if (!doc) {
          doc = await loadDecryptedPdf(sc.templateKey);
          docCache.set(sc.templateKey, doc);
        }
        const manifest = STATE_AMENDMENT_PAGE_MANIFESTS[sc.templateKey];
        const mandatory = [...mandatoryPagesOf(manifest)];

        const makeEntry = (text: Record<string, string>): OfficialAmendedFormEntry => ({
          templateKey: sc.templateKey,
          label: sc.templateKey,
          values: { text, checkboxes: {}, warnings: [] },
          reconcileFields: [],
          pageIndices: mandatory,
          pageManifest: manifest,
        });

        const zeroRes = resolveSelectedAmendmentPages(doc, makeEntry({ [sc.scheduleField]: "0" }));
        expect(zeroRes).toEqual({ ok: true, pageIndices: mandatory });

        const populatedRes = resolveSelectedAmendmentPages(doc, makeEntry({ [sc.scheduleField]: "500" }));
        expect(populatedRes).toEqual({ ok: true, pageIndices: [...mandatory, sc.schedulePage].sort((a, b) => a - b) });
      }

      const alDoc = docCache.get("al_40") ?? (await loadDecryptedPdf("al_40"));
      const alSharedRes = resolveSelectedAmendmentPages(alDoc, {
        templateKey: "al_40",
        label: "al_40",
        values: { text: { ADJGRSINC: "75000", TAXDUE: "3200" }, checkboxes: {}, warnings: [] },
        reconcileFields: [],
        pageIndices: mandatoryPagesOf(STATE_AMENDMENT_PAGE_MANIFESTS.al_40),
        pageManifest: STATE_AMENDMENT_PAGE_MANIFESTS.al_40,
      });
      expect(alSharedRes).toEqual({ ok: true, pageIndices: [0, 1] });
    }, 30_000);

    it("fails closed when a populated field lies on a non-allowlisted nonresident or instruction page", async () => {
      const forbiddenCases: ReadonlyArray<{ templateKey: keyof typeof STATE_AMENDMENT_PAGE_MANIFESTS; forbiddenField: string }> = [
        { templateKey: "mt_form2", forbiddenField: "Schedule II, State moved to" },
        { templateKey: "mo_1040", forbiddenField: "nri_city" },
        { templateKey: "id_40", forbiddenField: "Frm40StdWorksheetL2" },
      ];

      for (const fcCase of forbiddenCases) {
        const doc = await loadDecryptedPdf(fcCase.templateKey);
        const manifest = STATE_AMENDMENT_PAGE_MANIFESTS[fcCase.templateKey];
        const result = resolveSelectedAmendmentPages(doc, {
          templateKey: fcCase.templateKey,
          label: fcCase.templateKey,
          values: { text: { [fcCase.forbiddenField]: "123" }, checkboxes: {}, warnings: [] },
          reconcileFields: [],
          pageIndices: mandatoryPagesOf(manifest),
          pageManifest: manifest,
        });
        expect(result.ok).toBe(false);
        if (!result.ok) {
          expect(result.reason).toContain(fcCase.forbiddenField);
        }
      }
    }, 30_000);

    it("fails closed to worksheet when MO or OK pinned template bytes are tampered", async () => {
      for (const [state, templateKey] of [
        ["MO", "mo_1040"],
        ["OK", "ok_511"],
      ] as const) {
        const original = buildResidentInput(state, 1000);
        const corrected = buildResidentInput(state, 5000);
        const packet = await generateAmendmentPacket(
          corrected,
          {
            original,
            previouslyAdjusted: false,
            paidCents: 0,
            overpaymentCents: 0,
            statePayments: { [state]: { paidCents: 20_000, overpaymentCents: 0 } },
            reason: "income",
            confirmed: true,
          },
          async (key) => (key === `states/${templateKey}` ? new Uint8Array([1]) : loadAll(key)),
        );
        const sp = packet.statePackets.find((item) => item.code === state);
        expect(sp?.tier).toBe("worksheet");
        expect(sp?.fallback).toBe(true);
        expect(sp?.fallbackReason).toContain("hash mismatch");
      }
    }, 30_000);
  },
);

import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ParseSpeeds, PDFDocument } from "pdf-lib";
import { describe, expect, it } from "vitest";
import {
  appendStateAmendmentWorksheetPages,
  buildStateAmendmentChecklist,
} from "../../src/export/amendments/state-amendment-worksheet-pdf.js";
import {
  buildStateAmendmentPackets,
  CA_540_AMENDED_CHECKBOX,
  CA_SCHX_FIELDS,
  generateAmendmentPacket,
  IL_1040X_FIELDS,
  MAX_PDF_PACKET_PAGES,
  NJ_1040X_FIELDS,
  NY_IT201X_FIELDS,
  PdfPacketLimitError,
  STATE_AMENDMENT_DRAFT_STAMP,
  STATE_AMENDMENT_REGISTRY,
  stateAmendmentAttachmentsFor,
  stateAmendmentFormName,
  stateAmendmentRuleFor,
} from "../../src/export/index.js";
import { ME_1040ME_FIELDS, mapMe1040meFields } from "../../src/export/states/me-mo-field-maps.js";
import { MO_MO1040_FIELDS, mapMoMo1040Fields } from "../../src/export/states/mo-field-map.js";
import { MS_80105_FIELDS, mapMs80105Fields } from "../../src/export/states/ms-field-map.js";
import { mapOk511Fields, OK_511_FIELDS } from "../../src/export/states/ok-sc-wv-field-maps.js";
import { TAX_DISCLAIMER } from "../../src/export/transfer-sheet.js";
import { amendReturn } from "../../src/mcp/packet/amend.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema, calculateAmendment, type StateAmendmentReport } from "../../src/tax/index.js";
import { CALCULATED_STATES, type FilingStateCode } from "../../src/tax/states/registry.js";

const asset = (key: string) => `assets/forms/2025/${key}.pdf`;
const federalInstalled = ["f1040x", "f1040", "f1040sb", "f1040sd", "f8949"].every((key) => existsSync(asset(key)));
const loadAllTemplates = async (key: string) => (existsSync(asset(key)) ? readFileSync(asset(key)) : undefined);
const loadFederalOnly = async (key: string) =>
  !key.startsWith("states/") && existsSync(asset(key)) ? readFileSync(asset(key)) : undefined;

function stateInput(
  state: FilingStateCode,
  interestCents: number,
  options?: { wagesCents?: number; withheldStateCents?: number; partYear?: boolean; secondState?: FilingStateCode },
) {
  const wages = options?.wagesCents ?? 8_000_000;
  const stateWithheld = options?.withheldStateCents ?? 300_000;
  return AuditInputSchema.parse({
    taxYear: 2025,
    filingStatus: "single",
    state,
    ...(state === "MD" ? { mdCounty: "Montgomery" } : {}),
    ...(state === "IN" ? { inCounty: "Marion" } : {}),
    ...(state === "IA" ? { iaSchoolDistrictSurtaxRate: 0 } : {}),
    roundingMode: "wholeDollar",
    federalDependentCredits: { dependents: [] },
    w2s: [
      {
        id: "w1",
        owner: "primary",
        employer: "Acme Corp",
        box1WagesCents: wages,
        box2FedWithheldCents: 1_200_000,
        state,
        box16StateWagesCents: wages,
        box17StateWithheldCents: stateWithheld,
      },
    ],
    form1099Ints: interestCents > 0 ? [{ id: "i1", payer: "Example Bank", box1InterestCents: interestCents }] : [],
    ...(options?.partYear
      ? {
          partYearStates: [
            { state, residency: "part_year" as const, apportionmentRatio: 0.5, residentDays: 183 },
            ...(options.secondState
              ? [{ state: options.secondState, residency: "part_year" as const, apportionmentRatio: 0.5, residentDays: 182 }]
              : []),
          ],
        }
      : {}),
  });
}

async function readPdfText(bytes: Uint8Array): Promise<string[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const pdf = await task.promise;
    const pages: string[] = [];
    for (let i = 1; i <= pdf.numPages; i++) {
      const page = await pdf.getPage(i);
      const content = await page.getTextContent();
      pages.push(
        content.items
          .map((item) => ("str" in item ? item.str : ""))
          .join(" ")
          .replace(/\s+/g, " "),
      );
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

describe("42-state amendment registry and state diff/settlement math", () => {
  it("covers all 42 states in CALCULATED_STATES with filing modes, form numbers, windows, and attachments", () => {
    expect(STATE_AMENDMENT_REGISTRY).toHaveLength(CALCULATED_STATES.length);
    for (const code of CALCULATED_STATES) {
      const rule = stateAmendmentRuleFor(code);
      expect(rule?.code).toBe(code);
      expect(rule?.formNumber.length).toBeGreaterThan(3);
      expect(rule?.requiredAttachments.length).toBeGreaterThan(0);
      expect(["dedicated_form", "amended_checkbox", "worksheet_only"]).toContain(rule?.filingMode);
    }
    expect(stateAmendmentRuleFor("CA")?.filingMode).toBe("dedicated_form");
    expect(stateAmendmentRuleFor("NY")?.filingMode).toBe("dedicated_form");
    expect(stateAmendmentRuleFor("NJ")?.filingMode).toBe("dedicated_form");
    expect(stateAmendmentRuleFor("IL")?.filingMode).toBe("dedicated_form");
    for (const code of ["ME", "MO", "OK", "MS"] as const) {
      expect(stateAmendmentRuleFor(code)?.filingMode).toBe("amended_checkbox");
    }
  });

  it("maps Indiana part-year and nonresident amendments to Form IT-40PNR and routes attachments by residency", () => {
    expect(stateAmendmentFormName("IN", "full_year")).toBe("IN Form IT-40 (Amended)");
    expect(stateAmendmentFormName("IN", "part_year")).toBe("IN Form IT-40PNR (Amended)");
    expect(stateAmendmentFormName("IN", "nonresident")).toBe("IN Form IT-40PNR (Amended)");

    const inRule = stateAmendmentRuleFor("IN");
    expect(stateAmendmentAttachmentsFor("IN", "full_year")).toEqual(inRule?.requiredAttachments);
    expect(stateAmendmentAttachmentsFor("IN", "part_year").join(" ")).toContain("Form IT-40PNR");
    expect(stateAmendmentAttachmentsFor("IN", "nonresident").join(" ")).toContain("Form IT-40PNR");
    expect(stateAmendmentAttachmentsFor("AZ", "nonresident")).toEqual(stateAmendmentRuleFor("AZ")?.requiredAttachments);
    expect(stateAmendmentAttachmentsFor("XX", "nonresident")).toEqual([]);
  });

  it("excludes resident form names from nonresident and part-year checklists for every state with nonresidentFormNumber", () => {
    const stubReport = (code: string, residency: "full_year" | "part_year" | "nonresident"): StateAmendmentReport => ({
      code,
      residency,
      changed: true,
      taxChangeCents: 10_000,
      netChangeCents: -10_000,
      rows: [],
      settlement: null,
    });
    const escapeRegex = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const baseFormToken = (formNumber: string) =>
      formNumber
        .replace(/^[A-Z]{2}\s+/, "")
        .replace(/\s*\(Amended\).*$/, "")
        .replace(/\s*\+.*$/, "")
        .trim();

    const statesWithNonresident = STATE_AMENDMENT_REGISTRY.filter((rule) => rule.nonresidentFormNumber !== undefined);
    expect(statesWithNonresident.length).toBeGreaterThanOrEqual(14);

    for (const rule of statesWithNonresident) {
      const fullYearChecklist = buildStateAmendmentChecklist(rule.code, stubReport(rule.code, "full_year"));
      for (const item of rule.requiredAttachments) {
        expect(fullYearChecklist, `${rule.code} full_year`).toContain(`[ ] ${item}`);
      }

      const residentForm = baseFormToken(rule.formNumber);
      const residentFormPattern = new RegExp(`(?<![A-Za-z0-9-])${escapeRegex(residentForm)}(?![A-Za-z0-9-])`, "i");
      const bareForm = residentForm.replace(/^Form\s+/i, "");
      const bareFormPattern =
        bareForm.length >= 3 || /[A-Za-z-]/.test(bareForm)
          ? new RegExp(`(?<![A-Za-z0-9-])${escapeRegex(bareForm)}(?![A-Za-z0-9-])`, "i")
          : null;

      for (const residency of ["part_year", "nonresident"] as const) {
        const attachments = stateAmendmentAttachmentsFor(rule.code, residency);
        const checklist = buildStateAmendmentChecklist(rule.code, stubReport(rule.code, residency));
        expect(checklist[0], `${rule.code} ${residency} header`).toContain(rule.nonresidentFormNumber);
        for (const item of attachments) {
          expect(checklist, `${rule.code} ${residency}`).toContain(`[ ] ${item}`);
        }
        const combined = checklist.join("\n");
        expect(residentFormPattern.test(combined), `${rule.code} ${residency} leaked "${residentForm}"`).toBe(false);
        if (bareFormPattern) {
          expect(bareFormPattern.test(combined), `${rule.code} ${residency} leaked "${bareForm}"`).toBe(false);
        }
      }
    }

    const expectedNonresidentForms: ReadonlyArray<readonly [FilingStateCode, string]> = [
      ["AL", "Form 40NR"],
      ["AR", "Form AR1000NR"],
      ["DC", "Form D-40B"],
      ["DE", "Form PIT-NON"],
      ["ID", "Form 43"],
      ["IN", "Form IT-40PNR"],
      ["LA", "Form IT-540B"],
      ["MA", "Form 1-NR/PY"],
      ["MD", "Form 505X"],
      ["MS", "Form 80-205"],
      ["NJ", "Form NJ-1040NR"],
      ["OK", "Form 511-NR"],
      ["RI", "Form RI-1040NR"],
      ["VA", "Form 760PY"],
    ];
    for (const [code, expectedForm] of expectedNonresidentForms) {
      for (const residency of ["part_year", "nonresident"] as const) {
        const attachments = stateAmendmentAttachmentsFor(code, residency).join(" ");
        expect(attachments, `${code} ${residency}`).toContain(expectedForm);
      }
    }
  });

  it("populates checkbox-amended mappers for ME, MO, OK, and MS from amendment inputs instead of hardcoded 0", () => {
    const amend = { isAmended: true as const, priorPaidCents: 42_500, priorOverpaymentCents: 12_000, explanation: "Added 1099-INT." };
    for (const code of ["ME", "MO", "OK", "MS"] as const) {
      const inp = stateInput(code, 200_000);
      const calc = calculateReturn(inp);
      const s = calc.state;
      if (code === "ME") {
        const mapped = mapMe1040meFields(inp, s, calc, undefined, amend);
        expect(mapped.checkboxes[ME_1040ME_FIELDS.amendedCheckbox]).toBe(true);
        expect(mapped.text[ME_1040ME_FIELDS.amendedOverpayment]).toBe("120");
      } else if (code === "MO") {
        const mapped = mapMoMo1040Fields(inp, s, calc, undefined, amend);
        expect(mapped.checkboxes[MO_MO1040_FIELDS.amendedCheckbox]).toBe(true);
        expect(mapped.text[MO_MO1040_FIELDS.originalPayments]).toBe("425");
        expect(mapped.text[MO_MO1040_FIELDS.originalOverpayment]).toBe("120");
        expect(Number(mapped.text[MO_MO1040_FIELDS.amendedTotalPayments])).toBeGreaterThan(0);
      } else if (code === "OK") {
        const mapped = mapOk511Fields(inp, s, calc, undefined, amend);
        expect(mapped.checkboxes[OK_511_FIELDS.amendedCheckbox]).toBe(true);
        expect(mapped.text[OK_511_FIELDS.amendedPayments30]).toBe("425");
        expect(mapped.text[OK_511_FIELDS.priorOverpayment32]).toBe("120");
      } else {
        const mapped = mapMs80105Fields(inp, s, calc, undefined, amend);
        expect(mapped.checkboxes[MS_80105_FIELDS.amendedCheckbox]).toBe(true);
        expect(mapped.text[MS_80105_FIELDS.amendedPayments]).toBe("425");
        expect(mapped.text[MS_80105_FIELDS.amendedExplanation1]).toContain("Added 1099-INT");
      }
    }
  });

  it("computes three-column state diffs and cash-conserving state settlement across all 42 calculated states", () => {
    for (const code of CALCULATED_STATES) {
      const original = stateInput(code, 100_000);
      const corrected = stateInput(code, 250_000);
      const report = calculateAmendment(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { [code]: { paidCents: 25_000, overpaymentCents: 10_000 } },
          reason: "income",
          confirmed: true,
        },
        calculateReturn,
      );
      const st = report.states.find((item) => item.code === code);
      expect(st?.changed).toBe(true);
      expect(st?.changeKind).toBe("modified");
      expect(st?.rows.length).toBeGreaterThan(0);
      for (const row of st?.rows ?? []) {
        expect(row.originalCents + row.changeCents).toBe(row.correctedCents);
      }
      const afterState = calculateReturn(corrected).state;
      const settlement = st?.settlement;
      expect(settlement).not.toBeNull();
      if (settlement) {
        expect(
          settlement.additionalRefundCents - settlement.additionalOwedCents + settlement.priorOverpaymentCents - settlement.priorPaidCents,
        ).toBe(afterState.refundCents - afterState.amountOwedCents);
      }
    }
  });

  it("emits structured worksheet packets for added CA, added nonresident NJ alongside NY, and removed states, while skipping TX", async () => {
    const noTemplates = async () => undefined;
    const base = { previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "other" as const, confirmed: true as const };
    const build = (
      beforeInput: ReturnType<typeof AuditInputSchema.parse>,
      afterInput: ReturnType<typeof AuditInputSchema.parse>,
      statePayments?: Record<string, { paidCents: number; overpaymentCents: number }>,
    ) => {
      const report = calculateAmendment(
        afterInput,
        { ...base, original: beforeInput, ...(statePayments ? { statePayments } : {}) },
        calculateReturn,
      );
      return buildStateAmendmentPackets({
        input: afterInput,
        before: calculateReturn(beforeInput),
        after: calculateReturn(afterInput),
        report,
        loadTemplate: noTemplates,
      });
    };
    for (const roundingMode of ["cents", "wholeDollar"] as const) {
      const fedOnly = AuditInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state: "none",
        roundingMode,
        federalDependentCredits: { dependents: [] },
        w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 9_000_000, box2FedWithheldCents: 1_200_000 }],
      });
      const addedCa = AuditInputSchema.parse({
        ...fedOnly,
        state: "CA",
        w2s: [{ ...fedOnly.w2s[0], state: "CA", box16StateWagesCents: 9_000_000, box17StateWithheldCents: 400_000 }],
      });
      const addPackets = await build(fedOnly, addedCa);
      expect(addPackets).toHaveLength(1);
      const caPkt = addPackets[0];
      expect(caPkt).toMatchObject({ code: "CA", tier: "worksheet", fallback: true, templateKeys: [] });
      expect(caPkt?.fallbackReason).toMatch(/newly added|original/i);
      expect(caPkt?.checklist.some((item) => /original/i.test(item))).toBe(true);
      expect(caPkt?.warnings.some((w) => w.includes("NOT A FILEABLE TAX FORM"))).toBe(true);
      if (caPkt) {
        const text = (await readPdfText(caPkt.pdf)).join(" ");
        expect(text).toContain(STATE_AMENDMENT_DRAFT_STAMP);
        expect(text).toContain("STATE SETTLEMENT RECONCILIATION");
      }

      const remPackets = await build(addedCa, fedOnly, { CA: { paidCents: 25_000, overpaymentCents: 0 } });
      expect(remPackets).toHaveLength(1);
      expect(remPackets[0]).toMatchObject({ code: "CA", tier: "worksheet", fallback: true, templateKeys: [] });
      expect(remPackets[0]?.fallbackReason).toMatch(/removed|withdrawal/i);
      expect(remPackets[0]?.checklist.some((item) => /withdrawal|zeroed/i.test(item))).toBe(true);
    }

    const nyOrig = stateInput("NY", 100_000);
    const nyWithNj = AuditInputSchema.parse({
      ...nyOrig,
      partYearStates: [
        { state: "NY", residency: "full_year", apportionmentRatio: 1 },
        { state: "NJ", residency: "nonresident", apportionmentRatio: 0.5 },
      ],
    });
    const nyNjPackets = await build(nyOrig, nyWithNj, { NY: { paidCents: 0, overpaymentCents: 0 } });
    expect(nyNjPackets.map((p) => p.code).sort()).toEqual(["NJ", "NY"]);
    expect(nyNjPackets.find((p) => p.code === "NJ")).toMatchObject({
      tier: "worksheet",
      fallback: true,
      formName: stateAmendmentFormName("NJ", "nonresident"),
    });

    expect(await build(stateInput("TX", 100_000), stateInput("TX", 200_000))).toEqual([]);
  }, 60_000);
});

describe.skipIf(!federalInstalled && process.env.TAXHARNESS_REQUIRE_ACROFORM_TEMPLATES !== "1")("tiered state amendment packets", () => {
  it("emits separate federal f1040x-packet and reconciled CA amendment packet for the 2025 California $1,500 interest increase", async () => {
    const original = stateInput("CA", 100_000);
    const corrected = stateInput("CA", 250_000);
    const packet = await generateAmendmentPacket(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { CA: { paidCents: 50_000, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      loadAllTemplates,
    );

    const fedPages = await readPdfText(packet.pdf);
    expect(fedPages.join(" ")).not.toMatch(/California Explanation of Amended Return Changes|CA Schedule X/i);

    expect(packet.statePackets).toHaveLength(1);
    const ca = packet.statePackets[0];
    expect(ca?.code).toBe("CA");
    expect(ca?.filename).toBe("ca-amendment-packet.pdf");
    expect(ca?.tier).toBe("official");
    expect(ca?.fallback).toBe(false);
    expect(ca?.templateKeys).toEqual(["ca_schx", "ca_540"]);
    expect(ca?.checklist.some((item) => /Schedule X/i.test(item))).toBe(true);

    if (ca) {
      const caDoc = await PDFDocument.load(ca.pdf, { parseSpeed: ParseSpeeds.Fastest });
      const caForm = caDoc.getForm();
      expect(caForm.getTextField(`ca_schx.${CA_SCHX_FIELDS.priorPaid}`).getText()).toBe("500");
      expect(caForm.getCheckBox(`ca_540.${CA_540_AMENDED_CHECKBOX}`).isChecked()).toBe(true);
      const caPages = await readPdfText(ca.pdf);
      expect(caPages.every((text) => text.includes(STATE_AMENDMENT_DRAFT_STAMP))).toBe(true);
      expect(caPages.join(" ")).toMatch(/THREE-COLUMN LINE COMPARISON/);
      expect(caPages.join(" ")).toMatch(/STATE ATTACHMENT CHECKLIST/);
    }
  }, 60_000);

  it("renders reconciled Tier 1 dedicated forms for NY, NJ, and IL and falls back to Tier 2 worksheet on missing template or part-year residency", async () => {
    for (const code of ["NY", "NJ", "IL"] as const) {
      const original = stateInput(code, 100_000);
      const corrected = stateInput(code, 250_000);
      const amendArgs = {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { [code]: { paidCents: 30_000, overpaymentCents: 5_000 } },
        reason: "income" as const,
        confirmed: true as const,
      };
      const official = await generateAmendmentPacket(corrected, amendArgs, loadAllTemplates);
      const sp = official.statePackets[0];
      expect(sp?.tier).toBe("official");
      expect(sp?.fallback).toBe(false);
      if (sp) {
        const doc = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
        const form = doc.getForm();
        if (code === "NY") {
          expect(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.priorPaid}`).getText()).toBe("300");
          expect(form.getTextField(`ny_it201x.${NY_IT201X_FIELDS.priorOverpayment}`).getText()).toBe("50");
        } else if (code === "NJ") {
          expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.priorPaidDollars}`).getText()).toBe("300");
          expect(form.getTextField(`nj_1040x.${NJ_1040X_FIELDS.priorOverpaymentDollars}`).getText()).toBe("50");
        } else {
          expect(form.getTextField(`il_1040x.${IL_1040X_FIELDS.priorPaid}`).getText()).toBe("300");
          expect(form.getTextField(`il_1040x.${IL_1040X_FIELDS.priorOverpayment}`).getText()).toBe("50");
        }
      }

      const missingTemplate = await generateAmendmentPacket(corrected, amendArgs, loadFederalOnly);
      expect(missingTemplate.statePackets[0]?.tier).toBe("worksheet");
      expect(missingTemplate.statePackets[0]?.fallback).toBe(true);
      expect(missingTemplate.statePackets[0]?.fallbackReason).toMatch(/unavailable/i);

      const pyOrig = stateInput(code, 100_000, { partYear: true });
      const pyCorr = stateInput(code, 250_000, { partYear: true });
      const pyFallback = await generateAmendmentPacket(pyCorr, { ...amendArgs, original: pyOrig }, loadAllTemplates);
      expect(pyFallback.statePackets[0]?.tier).toBe("worksheet");
      expect(pyFallback.statePackets[0]?.fallback).toBe(true);
      expect(pyFallback.statePackets[0]?.fallbackReason).toMatch(/part-year/i);
    }
  }, 90_000);

  it("generates valid state amendment packets and checklists for all 42 CALCULATED_STATES", async () => {
    for (const code of CALCULATED_STATES) {
      const original = stateInput(code, 100_000);
      const corrected = stateInput(code, 250_000);
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { [code]: { paidCents: 0, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        loadFederalOnly,
      );
      expect(packet.statePackets).toHaveLength(1);
      const sp = packet.statePackets[0];
      expect(sp?.code).toBe(code);
      expect(sp?.filename).toBe(`${code.toLowerCase()}-amendment-packet.pdf`);
      expect(sp?.formName).toBe(stateAmendmentFormName(code, "full_year"));
      expect(sp?.checklist.length).toBeGreaterThan(2);
      expect(sp?.pageCount).toBeGreaterThan(0);
      if (sp) {
        const loaded = await PDFDocument.load(sp.pdf, { parseSpeed: ParseSpeeds.Fastest });
        expect(loaded.getPageCount()).toBe(sp.pageCount);
      }
    }
  }, 120_000);

  it("writes separate state PDFs in MCP amendReturn without overwriting and rolls back partial files on collision", async () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), "mcp-state-amend-")));
    try {
      const original = stateInput("CA", 100_000);
      const corrected = stateInput("CA", 250_000);
      const req = {
        input: corrected,
        packet: true,
        outputDir: root,
        amendment: {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { CA: { paidCents: 10_000, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
      };
      const res = await amendReturn(req);
      expect(res.isError).toBeUndefined();
      expect(readdirSync(root).sort()).toEqual(["ca-amendment-packet.pdf", "f1040x-packet.pdf"]);
      expect(statSync(join(root, "ca-amendment-packet.pdf")).mode & 0o777).toBe(0o600);

      const second = await amendReturn(req);
      expect(second.isError).toBe(true);

      const collisionDir = realpathSync(mkdtempSync(join(tmpdir(), "mcp-state-amend-collide-")));
      try {
        const sentinel = Buffer.from("existing-file");
        writeFileSync(join(collisionDir, "ca-amendment-packet.pdf"), sentinel);
        const failed = await amendReturn({ ...req, outputDir: collisionDir });
        expect(failed.isError).toBe(true);
        expect(readdirSync(collisionDir)).toEqual(["ca-amendment-packet.pdf"]);
        expect(readFileSync(join(collisionDir, "ca-amendment-packet.pdf")).equals(sentinel)).toBe(true);
      } finally {
        rmSync(collisionDir, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  it("renders reconciled Tier 1 checkbox-amended official forms for ME, MO, OK, and MS and skips unchanged states", async () => {
    for (const code of ["ME", "MO", "OK", "MS"] as const) {
      const original = stateInput(code, 100_000);
      const corrected = stateInput(code, 250_000);
      const packet = await generateAmendmentPacket(
        corrected,
        {
          original,
          previouslyAdjusted: false,
          paidCents: 0,
          overpaymentCents: 0,
          statePayments: { [code]: { paidCents: 15_000, overpaymentCents: 0 } },
          reason: "income",
          confirmed: true,
        },
        loadAllTemplates,
      );
      expect(packet.statePackets).toHaveLength(1);
      const sp = packet.statePackets[0];
      expect(sp?.code).toBe(code);
      expect(sp?.tier).toBe("official");
      expect(sp?.filingMode).toBe("amended_checkbox");
      expect(sp?.fallback).toBe(false);
      expect(sp?.pageCount).toBeGreaterThan(1);
      if (sp) {
        const text = await readPdfText(sp.pdf);
        for (const page of text) expect(page).toContain(STATE_AMENDMENT_DRAFT_STAMP);
      }
    }

    const origMulti = stateInput("CA", 100_000);
    const sameCa = stateInput("CA", 100_000);
    const report = calculateAmendment(
      sameCa,
      { original: origMulti, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "other", confirmed: true },
      calculateReturn,
    );
    expect(report.states).toHaveLength(1);
    expect(report.states[0]?.changed).toBe(false);
  }, 90_000);

  it("labels non-fileable worksheet packets with NOT A FILEABLE TAX FORM and enforces PdfPacketLimitError", async () => {
    const original = stateInput("CO", 100_000);
    const corrected = stateInput("CO", 250_000);
    const packet = await generateAmendmentPacket(
      corrected,
      {
        original,
        previouslyAdjusted: false,
        paidCents: 0,
        overpaymentCents: 0,
        statePayments: { CO: { paidCents: 0, overpaymentCents: 0 } },
        reason: "income",
        confirmed: true,
      },
      loadFederalOnly,
    );
    const co = packet.statePackets[0];
    expect(co?.tier).toBe("worksheet");
    expect(co?.warnings.some((w) => w.includes("NOT A FILEABLE TAX FORM"))).toBe(true);
    if (co) {
      const text = (await readPdfText(co.pdf)).join(" ");
      expect(text).toContain("NOT A FILEABLE TAX FORM");
      expect(text.replace(/\s+/g, " ")).toContain(TAX_DISCLAIMER);
    }

    const after = calculateReturn(corrected);
    const report = calculateAmendment(
      corrected,
      { original, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
      calculateReturn,
    );
    const stateReport = report.states[0];
    expect(stateReport?.code).toBe("CO");
    if (stateReport) {
      const fullPdf = await PDFDocument.create();
      for (let i = 0; i < MAX_PDF_PACKET_PAGES; i++) fullPdf.addPage([612, 792]);
      await expect(appendStateAmendmentWorksheetPages(fullPdf, { report, stateReport, after, input: corrected })).rejects.toThrow(
        PdfPacketLimitError,
      );
    }
  }, 60_000);
});

import { decodePDFRawStream, ParseSpeeds, PDFArray, PDFDocument, PDFName, PDFRawStream } from "pdf-lib";
import { describe, expect, it } from "vitest";
import { fillOfficialIrsForms, generateValidatedFilingPacket, markDraftDocument } from "../../src/export/filing-pack.js";
import { buildFilingPlan } from "../../src/export/filing-plan/filing-plan.js";
import { readinessReport } from "../../src/mcp/core/input-diagnostics.js";
import { app } from "../../src/server/app.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { type AttachedIrsForm, familyFilingReadiness, scheduleTwoPartTwoTaxCents } from "../../src/tax/family-filing-readiness.js";
import { filingReadiness } from "../../src/tax/filing-readiness.js";
import { createInitialReturnDocument, reduceReturnDocument, returnDocumentView } from "../../src/ui/draft/return-state.js";
import { reviewFindingsForW2s } from "../../src/ui/shared/review-findings.js";
import { runProperty, type SeededRng } from "../helpers/property-harness.js";

const readyBase: TaxReturnInputDraft = { taxYear: 2025, roundingMode: "wholeDollar", federalDependentCredits: { dependents: [] } };
const familyInput = (wages: number, count: number): TaxReturnInputDraft => ({
  ...readyBase,
  filingStatus: "single",
  state: "none",
  w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: wages, box2FedWithheldCents: Math.round(wages * 0.25) }],
  federalDependentCredits: {
    primaryTin: "work_ssn",
    specialSituations: false,
    dependents: Array.from({ length: count }, () => ({ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" })),
  },
});

function textOnPage(pdf: PDFDocument, index: number): string {
  const contents = pdf.getPage(index).node.lookup(PDFName.of("Contents"));
  const refs = contents instanceof PDFArray ? contents.asArray() : contents ? [contents] : [];
  return refs
    .flatMap((ref) => {
      const stream = ref instanceof PDFRawStream ? ref : pdf.context.lookup(ref);
      if (!(stream instanceof PDFRawStream)) return [];
      const operators = Buffer.from(decodePDFRawStream(stream).decode()).toString("ascii");
      return [...operators.matchAll(/<([\dA-F]+)> Tj/g)].map((match) => Buffer.from(match[1]!, "hex").toString("latin1"));
    })
    .join(" ");
}

async function watermarkDraftPdf(bytes: Uint8Array, readiness: Parameters<typeof markDraftDocument>[1]): Promise<Uint8Array> {
  const pdf = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
  await markDraftDocument(pdf, readiness);
  return pdf.save();
}

describe("filing readiness", () => {
  it("tracks material missing facts as they are resolved across records", async () => {
    for (let count = 1; count <= 5; count++) {
      const input: TaxReturnInputDraft = {
        ...readyBase,
        w2s: Array.from({ length: count }, (_, index) => ({
          id: `w${index}`,
          employer: "Synthetic",
          owner: "primary",
          ownerUncertain: true,
          box1WagesCents: 9000000,
          box2FedWithheldCents: 2500000,
          box17StateWithheldCents: 1000,
        })),
      };
      const result = calculateReturn(input);
      const readiness = filingReadiness(input, result);
      expect(readiness.reasons.map((reason) => reason.code)).toEqual(["W2_OWNER_UNCONFIRMED", "W2_STATE_MISSING"]);
      const pdf = await PDFDocument.load((await generateValidatedFilingPacket(result, { input })).pdf, { parseSpeed: ParseSpeeds.Fastest });
      expect(textOnPage(pdf, 0)).toContain("DRAFT - NOT READY TO FILE");
      expect(textOnPage(pdf, 0)).toContain("w2s[i].owner");
      const resolved = { ...input, w2s: input.w2s!.map((w2) => ({ ...w2, ownerUncertain: false, state: "NC" })) };
      const resolvedReadiness = filingReadiness(resolved, calculateReturn(resolved));
      expect([resolvedReadiness.status, resolvedReadiness.reasons]).toEqual(["ready", []]);
      const otherTaxSteps = scheduleTwoPartTwoTaxCents(calculateReturn(resolved).federal) > 0 ? ["SCHEDULE_2_LINE_23"] : [];
      expect(resolvedReadiness.manualSteps.map((step) => step.code)).toEqual(otherTaxSteps);
      const resolvedPdf = await PDFDocument.load(
        (await generateValidatedFilingPacket(calculateReturn(resolved), { input: resolved })).pdf,
        { parseSpeed: ParseSpeeds.Fastest },
      );
      expect(textOnPage(resolvedPdf, 0)).not.toContain("DRAFT - NOT READY TO FILE");
    }
  });

  it("marks every page of a separate form export", async () => {
    const original = await PDFDocument.create();
    original.addPage();
    original.addPage();
    const bytes = await watermarkDraftPdf(await original.save(), {
      status: "draft",
      reasons: [{ code: "missing", message: "A material fact is missing." }],
    });
    const marked = await PDFDocument.load(bytes, { parseSpeed: ParseSpeeds.Fastest });
    expect(marked.getPageCount()).toBe(3);
    expect(textOnPage(marked, 0)).toContain("A material fact is missing.");
    expect(marked.getPage(0).getMediaBox()).toEqual({ x: 0, y: 0, width: 612, height: 792 });
    for (let i = 0; i < 3; i++) expect(textOnPage(marked, i)).toContain("DRAFT - NOT READY TO FILE");
  });

  it("marks known unsupported Form 1116 cases but not ordinary warnings", () => {
    for (const foreignTax of [30100, 60100, 100000]) {
      const input: TaxReturnInputDraft = {
        ...readyBase,
        filingStatus: "single",
        itemizedDeductionsCents: 100,
        form1099Divs: [{ id: "d", payer: "Synthetic", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: foreignTax }],
      };
      expect(filingReadiness(input, calculateReturn(input)).reasons.map((reason) => reason.code)).toContain("FTC_FORM_1116_REQUIRED");
      const resolved = {
        ...input,
        form1099Divs: [{ id: "d", payer: "Synthetic", box1aOrdinaryDividendsCents: 0, box7ForeignTaxPaidCents: 30000 }],
      };
      expect(calculateReturn(resolved).warnings.length).toBeGreaterThan(0);
      expect(filingReadiness(resolved, calculateReturn(resolved)).status).toBe("ready");
    }
  });

  it("propagates all five non-FTC engine invariants, groups multi-slip duplicates, and deduplicates downstream summaries", async () => {
    const cases: Array<{ code: string; input: TaxReturnInputDraft; expectedTokens: readonly string[] }> = [
      {
        code: "DIV_QUALIFIED_EXCEEDS_ORDINARY",
        input: {
          ...readyBase,
          form1099Divs: [
            { id: "d1", payer: "Broker A", box1aOrdinaryDividendsCents: 100_00, box1bQualifiedDividendsCents: 150_00 },
            { id: "d2", payer: "Broker B", box1aOrdinaryDividendsCents: 200_00, box1bQualifiedDividendsCents: 250_00 },
          ],
        },
        expectedTokens: ["d1", "d2"],
      },
      {
        code: "DIV_TREASURY_EXCEEDS_ORDINARY",
        input: {
          ...readyBase,
          form1099Divs: [{ id: "dt1", payer: "Broker", box1aOrdinaryDividendsCents: 100_00, usTreasuryDividendCents: 150_00 }],
        },
        expectedTokens: ["dt1"],
      },
      {
        code: "DIV_SECTION_199A_EXCEEDS_ORDINARY",
        input: {
          ...readyBase,
          form1099Divs: [{ id: "d199a", payer: "Broker", box1aOrdinaryDividendsCents: 100_00, section199aDividendsCents: 150_00 }],
        },
        expectedTokens: ["d199a"],
      },
      {
        code: "W2_FED_WITHHOLDING_EXCEEDS_WAGES",
        input: {
          ...readyBase,
          w2s: [
            { id: "w1", owner: "primary", employer: "E1", box1WagesCents: 50_000_00, box2FedWithheldCents: 60_000_00 },
            { id: "w2", owner: "primary", employer: "E2", box1WagesCents: 40_000_00, box2FedWithheldCents: 45_000_00 },
          ],
        },
        expectedTokens: ["w1", "w2"],
      },
      {
        code: "WASH_SALE_EXCEEDS_LOSS",
        input: {
          ...readyBase,
          capitalLots: [
            {
              id: "lot-1",
              source: "1099-b",
              broker: "Broker",
              description: "LOT 1",
              term: "short",
              proceedsCents: 1_000_00,
              costBasisCents: 1_200_00,
              washSaleDisallowedCents: 300_00,
            },
            {
              id: "lot-2",
              source: "1099-b",
              broker: "Broker",
              description: "LOT 2",
              term: "short",
              proceedsCents: 2_000_00,
              costBasisCents: 2_100_00,
              washSaleDisallowedCents: 250_00,
            },
          ],
        },
        expectedTokens: ["lot-1", "lot-2"],
      },
    ];
    for (const { code, input, expectedTokens } of cases) {
      const result = calculateReturn(input);
      const readiness = filingReadiness(input, result);
      expect(readiness.status, code).toBe("draft");
      const reasonCodes = readiness.reasons.map((r) => r.code);
      expect(new Set(reasonCodes).size, code).toBe(reasonCodes.length);
      const reason = readiness.reasons.find((r) => r.code === code);
      expect(reason !== undefined, code).toBe(true);
      for (const token of expectedTokens) expect(reason?.message, code).toContain(token);
      const plan = buildFilingPlan(input, result);
      expect(plan.readyToFile, code).toBe(false);
      expect(
        plan.blockingReasons.filter((r) => r.code === code),
        code,
      ).toHaveLength(1);
      const report = readinessReport(TaxReturnInputSchema.parse(input), result, (m) => m);
      expect(report.filingReadiness, code).toBe("draft");
      expect(
        report.blockingReasons.filter((r) => r.code === code),
        code,
      ).toHaveLength(1);
    }
    const pdfInput = cases[3]!.input;
    const pdf = await PDFDocument.load((await generateValidatedFilingPacket(calculateReturn(pdfInput), { input: pdfInput })).pdf, {
      parseSpeed: ParseSpeeds.Fastest,
    });
    expect(textOnPage(pdf, 0)).toContain("DRAFT - NOT READY TO FILE");
  });
});

describe("server readiness epoch invalidation", () => {
  it("never lets a pre-confirmation epoch re-block exports after clearance, for any epoch sequence", () => {
    runProperty({
      name: "server-readiness-epoch",
      runs: 25,
      baseSeed: 90210,
      generate: (rng: SeededRng) => 1 + rng.int(0, 5),
      check: (steps) => {
        const input = familyInput(9_000_000, 0);
        let state = createInitialReturnDocument({ taxInput: input, result: calculateReturn(input) });
        const draftReason = { code: "W2_OWNER_UNCONFIRMED", message: "Confirm the owner of each W-2 in Review & Fix." };
        for (let i = 0; i < steps; i++) {
          const epochAtExportStart = returnDocumentView(state).serverReadinessEpoch;
          state = reduceReturnDocument(state, { type: "clear_server_readiness" });
          const afterClear = reduceReturnDocument(state, {
            type: "set_server_readiness",
            readiness: { status: "draft", reasons: [draftReason], manualSteps: [] },
            submittedInput: input,
            epoch: epochAtExportStart,
          });
          expect(returnDocumentView(afterClear).serverReadiness).toBeNull();
        }
        const fresh = reduceReturnDocument(state, {
          type: "set_server_readiness",
          readiness: { status: "draft", reasons: [draftReason], manualSteps: [] },
          submittedInput: input,
          epoch: returnDocumentView(state).serverReadinessEpoch,
        });
        expect(returnDocumentView(fresh).serverReadiness?.status).toBe("draft");
      },
    });
  });
});

describe("draft export boundaries", () => {
  it("carries family completion items separately from provisional calculations", async () => {
    const input = {
      ...familyInput(9_000_000, 5),
      form1099Divs: [{ id: "div", payer: "Synthetic", box1aOrdinaryDividendsCents: 100_000, box7ForeignTaxPaidCents: 5_000 }],
    };
    const result = calculateReturn(input);
    const ready = await PDFDocument.load((await generateValidatedFilingPacket(result, { input })).pdf, { parseSpeed: ParseSpeeds.Fastest });
    const cover = textOnPage(ready, 0);
    expect(cover).toContain("MANUAL COMPLETION REQUIRED");
    expect(cover).toContain("Form 1040: enter dependent names");
    expect(cover).toContain("dependents 5 and later");
    expect(cover).toContain("Schedule 8812: enter the name");
    expect(cover).toContain("Complete and attach Schedule 3");
    expect(cover).not.toContain("DRAFT - NOT READY TO FILE");

    for (const roundingMode of ["cents", "wholeDollar"] as const) {
      const pending = { ...familyInput(1_800_000, 1), roundingMode };
      const report = textOnPage(
        await PDFDocument.load((await generateValidatedFilingPacket(calculateReturn(pending), { input: pending })).pdf, {
          parseSpeed: ParseSpeeds.Fastest,
        }),
        0,
      );
      expect(report).toContain("DRAFT - NOT READY TO FILE");
      expect(report).toContain("Check eligibility for the Earned Income Credit");
      expect(report.includes("The cents estimate uses tax rates")).toBe(roundingMode === "cents");
    }
  });

  it("fails closed when only the required Schedule 8812 template is missing and returns a ready explicit transfer-sheet export", async () => {
    const template = await PDFDocument.create();
    const page = template.addPage([612, 792]);
    template.getForm().createTextField("example").addToPage(page);
    const bytes = await template.save();
    const input = familyInput(9_000_000, 2);
    const env = { LOAD_OFFICIAL_IRS_TEMPLATE: async (key: string) => (key === "f1040s8" ? undefined : bytes) };
    const blocked = await app.request(
      "/api/export/pdf",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      env,
    );
    expect(blocked.status).toBe(503);
    expect(await blocked.json()).toEqual({ error: "schedule_8812_template_missing" });

    const response = await app.request(
      "/api/export/pdf?mode=transfer-sheet",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
      env,
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Disposition")).toContain("transfer-sheet.pdf");
    expect(response.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(response.headers.get("X-TaxHarness-Readiness-Reasons") ?? "").not.toContain("SCHEDULE_8812_TEMPLATE_MISSING");
    const pdf = await PDFDocument.load(await response.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(pdf.getForm().getFields()).toHaveLength(0);
    const cover = textOnPage(pdf, 0);
    expect(cover).toContain("Tax Transfer Sheet");
    expect(cover).not.toContain("Schedule 8812 template unavailable.");
    expect(cover).not.toContain("DRAFT - NOT READY TO FILE");
  });

  it("agrees with its readiness headers when no template source is configured", async () => {
    const requiredInput = familyInput(9_000_000, 2);
    expect(calculateReturn(requiredInput).federal.dependentCredits.schedule8812?.lines[5]).toBe(440_000);
    const blocked = await app.request("/api/export/pdf", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(requiredInput),
    });
    expect(blocked.status).toBe(503);
    expect(blocked.headers.get("Content-Disposition")).toBeNull();
    const blockedBody = (await blocked.json()) as { error: string; missingTemplates: string[] };
    expect(blockedBody.error).toBe("irs_template_unavailable");
    expect(blockedBody.missingTemplates).toContain("f1040s8");

    const plainInput = familyInput(9_000_000, 0);
    expect(calculateReturn(plainInput).federal.dependentCredits.schedule8812).toBeUndefined();
    const fallback = await app.request("/api/export/pdf?mode=transfer-sheet", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(plainInput),
    });
    expect(fallback.status).toBe(200);
    expect(fallback.headers.get("X-TaxHarness-Readiness")).toBe("ready");
    expect(fallback.headers.get("Content-Disposition")).toBe('attachment; filename="taxharness-2025-transfer-sheet.pdf"');
    const pdf = await PDFDocument.load(await fallback.arrayBuffer(), { parseSpeed: ParseSpeeds.Fastest });
    expect(textOnPage(pdf, 0)).not.toContain("DRAFT - NOT READY TO FILE");
  });

  it("uses normalized jurisdiction codes and retains result-only reasons", async () => {
    for (const state of ["?", "", "ZZ", "N C"]) {
      const input: TaxReturnInputDraft = {
        ...readyBase,
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "Synthetic",
            state,
            box1WagesCents: 9000000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 100,
          },
        ],
      };
      const result = calculateReturn(input);
      expect(filingReadiness(input, result).status).toBe("draft");
      expect(reviewFindingsForW2s(input.w2s, []).some((finding) => finding.key === "w2-0-state")).toBe(true);
      expect(filingReadiness(undefined, result).status).toBe("draft");
      const pdf = await PDFDocument.load((await generateValidatedFilingPacket(result)).pdf, { parseSpeed: ParseSpeeds.Fastest });
      expect(textOnPage(pdf, 0)).toContain("DRAFT - NOT READY TO FILE");
    }
    for (const state of [" nc ", "pr", "GU", "VI", "AS", "MP"]) {
      const input: TaxReturnInputDraft = {
        ...readyBase,
        state: state.trim().toUpperCase() === "NC" ? "NC" : "none",
        w2s: [
          {
            id: "w",
            owner: "primary",
            employer: "Synthetic",
            state,
            box1WagesCents: 9000000,
            box2FedWithheldCents: 2000000,
            box17StateWithheldCents: 100,
          },
        ],
      };
      expect(filingReadiness(input, calculateReturn(input)).status).toBe("ready");
      expect(reviewFindingsForW2s(input.w2s, []).some((finding) => finding.key === "w2-0-state")).toBe(false);
    }
  });

  it("reserves space below existing content and preserves interactive fields", async () => {
    const original = await PDFDocument.create();
    const page = original.addPage([612, 792]);
    const field = original.getForm().createTextField("bottom");
    field.addToPage(page, { x: 10, y: 5, width: 100, height: 15 });
    field.setText("preserved");
    const marked = await PDFDocument.load(
      await watermarkDraftPdf(await original.save(), { status: "draft", reasons: [{ code: "test", message: "Needs review." }] }),
    );
    const letter = { x: 0, y: 0, width: 612, height: 792 };
    expect(marked.getPageCount()).toBe(2);
    for (const p of marked.getPages()) expect([p.getMediaBox(), p.getCropBox()]).toEqual([letter, letter]);
    expect(marked.getForm().getTextField("bottom").getText()).toBe("preserved");
    expect(textOnPage(marked, 0)).toContain("Needs review.");
    for (const idx of [0, 1]) expect(textOnPage(marked, idx)).toContain("DRAFT - NOT READY TO FILE");
  });
});

it("marks each official form and paginates long transfer sheets", async () => {
  const input: TaxReturnInputDraft = {
    taxYear: 2025,
    state: "MD",
    scheduleCNetProfitCents: 10000000,
    scheduleEOrdinaryIncomeCents: 500000,
    w2s: [
      { id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: 1000000, box2FedWithheldCents: 0, box17StateWithheldCents: 100 },
    ],
  };
  const result = calculateReturn(input);
  if (result.state.status !== "calculated") throw new Error("Expected calculated state");
  result.state.lines.push(
    ...Array.from({ length: 30 }, (_, index) => ({ line: `extra${index}`, label: "Synthetic line", amountCents: 0 })),
  );
  const template = await PDFDocument.create();
  const page = template.addPage([612, 792]);
  template.getForm().createTextField("example").addToPage(page, { x: 10, y: 5, width: 100, height: 15 });
  const templateBytes = await template.save();
  const filled = await fillOfficialIrsForms(input, result, { f1040: templateBytes });
  const output = await generateValidatedFilingPacket(result, { input, officialTemplates: { f1040: templateBytes } });
  const form = await PDFDocument.load(await watermarkDraftPdf(filled.forms.f1040!, output.readiness), { parseSpeed: ParseSpeeds.Fastest });
  expect(form.getForm().getTextField("example").getName()).toBe("example");
  expect(textOnPage(form, 0)).toContain("DRAFT - NOT READY TO FILE");
  const packet = await PDFDocument.load(output.pdf, { parseSpeed: ParseSpeeds.Fastest });
  expect(packet.getPageCount()).toBeGreaterThan(2);
  for (let index = 0; index < packet.getPageCount(); index++) expect(textOnPage(packet, index)).toContain("DRAFT - NOT READY TO FILE");
  expect(Array.from({ length: packet.getPageCount() }, (_, index) => textOnPage(packet, index)).join(" ")).toContain("47");
});

it("marks missing and unsupported dependent eligibility across exports", async () => {
  for (const specialSituations of [undefined, true]) {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      federalDependentCredits: { dependents: [{}], specialSituations },
    };
    const result = calculateReturn(input);
    const finding = result.federal.dependentCredits.finding!;
    expect(filingReadiness(input, result).reasons.some((reason) => reason.message === finding.message)).toBe(true);
    const pdf = await PDFDocument.load((await generateValidatedFilingPacket(result, { input })).pdf, { parseSpeed: ParseSpeeds.Fastest });
    expect(textOnPage(pdf, 0).replace(/\s+/g, " ")).toContain(finding.message);
    const attachment = await PDFDocument.create();
    attachment.addPage();
    const marked = await PDFDocument.load(await watermarkDraftPdf(await attachment.save(), filingReadiness(input, result)), {
      parseSpeed: ParseSpeeds.Fastest,
    });
    expect(textOnPage(marked, 0).replace(/\s+/g, " ")).toContain(finding.message);
  }
});

it("marks a missing Schedule 8812 template as a transfer-sheet fallback", async () => {
  const input: TaxReturnInputDraft = { taxYear: 2025, federalDependentCredits: { dependents: [] } };
  const pdf = await PDFDocument.load(
    (await generateValidatedFilingPacket(calculateReturn(input), { input, missingSchedule8812: true })).pdf,
    { parseSpeed: ParseSpeeds.Fastest },
  );
  expect(textOnPage(pdf, 0)).toContain("Schedule 8812 template unavailable.");
});

const ALL_ATTACHABLE: readonly AttachedIrsForm[] = [
  "f1040s1",
  "f1040s1a",
  "f1040s2",
  "f1040s3",
  "f1040sa",
  "f1116",
  "f2210",
  "f2441",
  "f2555",
  "f5329",
  "f6251",
  "f8582",
  "f8606",
  "f8889",
  "f8959",
  "f8960",
];

function otherTaxesReturn(rng: SeededRng): TaxReturnInputDraft {
  return {
    taxYear: 2025,
    roundingMode: rng.pick(["cents", "wholeDollar"] as const),
    filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
    state: "none",
    federalDependentCredits: { dependents: [] },
    w2s: [{ id: "w", owner: "primary", employer: "Synthetic", box1WagesCents: rng.pick([5_000_000, 30_000_000]), box2FedWithheldCents: 0 }],
    form1099Ints: rng.bool() ? [{ id: "i", payer: "Bank", box1InterestCents: rng.int(1, 8_000_000) }] : [],
    form1099Necs: rng.bool()
      ? [{ id: "n", payer: "Client", owner: "primary", box1NonemployeeCompensationCents: rng.int(50_000, 9_000_000) }]
      : [],
    form1099Rs: rng.bool()
      ? [{ id: "r", payer: "Plan", box1GrossDistributionCents: rng.int(100, 2_000_000), box7DistributionCode: "1" }]
      : [],
  };
}

describe("Schedule 2 Part II readiness", () => {
  it("requires Schedule 2 line 23 completion for every Part II tax and clears what the packet attaches", () => {
    runProperty({
      name: "Schedule 2 line 23 trigger",
      runs: 160,
      baseSeed: 9100,
      generate: otherTaxesReturn,
      check: (input) => {
        const result = calculateReturn(input);
        const { federal } = result;
        const partTwo = scheduleTwoPartTwoTaxCents(federal);
        const step = (attached: readonly AttachedIrsForm[]) =>
          familyFilingReadiness(input, result, new Set(attached)).manualSteps.find((item) => item.code === "SCHEDULE_2_LINE_23");
        const bare = step([]);
        expect(bare !== undefined).toBe(partTwo > 0);
        if (bare) {
          expect(bare.message).toContain("Schedule 2, Part II");
          expect(bare.message.includes("Form 8959")).toBe(federal.additionalMedicareTaxCents > 0);
          expect(bare.message.includes("Form 8960")).toBe(federal.niitCents > 0);
        }
        const attached = step(ALL_ATTACHABLE);
        const unattachable = [federal.seTaxCents > 0 ? "Schedule SE" : ""].filter(Boolean);
        expect(attached !== undefined).toBe(unattachable.length > 0);
        if (attached) {
          expect(attached.message).toBe(
            `Complete and attach ${unattachable.join(", ")} for the other taxes already included on Form 1040, line 23.`,
          );
        }
        const cleared = familyFilingReadiness(input, result, new Set(ALL_ATTACHABLE)).manualSteps.map((item) => item.code);
        expect(cleared).not.toContain("SCHEDULE_2_LINE_17");
        expect(cleared).not.toContain("SCHEDULE_1A_LINE_13B");
        expect(cleared).not.toContain("SCHEDULE_3_LINE_31");
        expect(cleared).not.toContain("FORM_8889_HSA_DETAILS");
        expect(cleared).not.toContain("FORM_5329_PART_VII_HSA");
        expect(cleared).not.toContain("FORM_1116_ATTACHMENT_REQUIRED");
        expect(cleared).not.toContain("FORM_8582_REQUIRED");
      },
    });
  });

  it("emits Form 5329 Part VII step for prior-year HSA excess even when excise is zero and Form 8889 is attached", () => {
    for (const owner of ["primary", "spouse", "none"] as const) {
      const input: TaxReturnInputDraft = {
        ...readyBase,
        filingStatus: "mfj",
        state: "NC",
        w2s: [{ id: "w", owner: "primary", employer: "Synthetic", state: "NC", box1WagesCents: 10_000_00, box2FedWithheldCents: 0 }],
        hsa: {
          coverage: "family",
          eligibleMonths: 12,
          ...(owner === "primary" ? { priorYearExcessHsaCents: 100_000 } : {}),
          ...(owner === "spouse" ? { spouseCoverage: "family", spouseEligibleMonths: 12, spousePriorYearExcessHsaCents: 100_000 } : {}),
        },
      };
      const result = calculateReturn(input);
      expect(result.federal.hsa!.primary.excessContributionExciseCents).toBe(0);
      expect(result.federal.hsa!.spouse?.excessContributionExciseCents ?? 0).toBe(0);
      for (const attached of [[], ["f8889", "f1040s1", "f1040s2"]] as const) {
        const codes = familyFilingReadiness(input, result, new Set(attached)).manualSteps.map((s) => s.code);
        expect(codes.includes("FORM_5329_PART_VII_HSA")).toBe(owner !== "none");
      }
      const with5329 = familyFilingReadiness(input, result, new Set(["f5329", "f8889", "f1040s1", "f1040s2"])).manualSteps.map(
        (s) => s.code,
      );
      expect(with5329).not.toContain("FORM_5329_PART_VII_HSA");
    }
  });
});

it("requires the premium credit transfer schedules until attached", () => {
  runProperty({
    name: "premium credit schedule readiness",
    runs: 60,
    baseSeed: 896231,
    generate: (rng) => rng.pick([0, 100_000, 1_200_000]),
    check: (aptcCents) => {
      const input: TaxReturnInputDraft = {
        ...readyBase,
        filingStatus: "single",
        w2s: [{ id: "w", employer: "Synthetic", owner: "primary", box1WagesCents: 3_000_000, box2FedWithheldCents: 0 }],
        form8962: { familySize: 1, annual: { enrollmentPremiumsCents: 1_000_000, slcspCents: 900_000, aptcCents } },
      };
      const result = calculateReturn(input);
      const steps = familyFilingReadiness(input, result).manualSteps;
      const repayment = steps.find((step) => step.code === "SCHEDULE_2_LINE_17");
      const credit = steps.find((step) => step.code === "SCHEDULE_3_LINE_31");
      expect(repayment !== undefined).toBe(result.federal.excessAptcRepaymentCents > 0);
      expect(credit !== undefined).toBe(result.federal.netPremiumTaxCreditCents > 0);
      if (repayment) {
        expect(repayment.message).toContain("premium tax credit repayment");
        expect(repayment.message).not.toContain("alternative minimum tax");
      }
      if (credit) expect(credit.message).toContain("net premium tax credit");
      const attached = familyFilingReadiness(input, result, new Set(["f1040s2", "f1040s3"])).manualSteps.map((step) => step.code);
      expect(attached).not.toContain("SCHEDULE_2_LINE_17");
      expect(attached).not.toContain("SCHEDULE_3_LINE_31");
    },
  });
});

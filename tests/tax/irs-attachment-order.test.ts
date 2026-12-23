import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
  type AttachableFederalFormKey,
  CORE_IRS_FORM_KEYS,
  compareIrsAttachmentKeys,
  compareIrsAttachmentSequence,
  deriveSupportingFormKeys,
  FEDERAL_ATTACHMENT_ORDER,
  fillOfficialIrsForms,
  generateAmendmentPacket,
  IRS_ATTACHMENT_SEQUENCE,
  isAttachableFederalFormKey,
  isCoreAttachedFormKey,
  type OfficialIrsFormKey,
  type OfficialIrsTemplates,
  PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS,
  SUPPORTING_FORM_KEYS,
  SUPPORTING_FORMS,
  type SupportingIrsFormKey,
  supportingTemplateKey,
  withCoreIdentityForms,
} from "../../src/export/index.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { AuditInputSchema } from "../../src/tax/index.js";

const FORMS_DIR = resolve(process.cwd(), "assets/forms/2025");

function templateFileKey(key: OfficialIrsFormKey | "f1040x"): string {
  if (key === "f1040" || key === "f1040x" || key === "f1040v" || key === "f4868" || key === "f1040es") return key;
  if (isCoreAttachedFormKey(key)) return key;
  return supportingTemplateKey(key);
}

const ALL_FEDERAL_TEMPLATE_FILES = ["f1040", "f1040x", ...new Set(FEDERAL_ATTACHMENT_ORDER.map((key) => templateFileKey(key)))];

const HAS_ALL_FEDERAL_TEMPLATES = ALL_FEDERAL_TEMPLATE_FILES.every((name) => existsSync(resolve(FORMS_DIR, `${name}.pdf`)));

async function extractPdfPageTexts(bytes: Uint8Array): Promise<string[]> {
  const { getDocument } = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = getDocument({ data: new Uint8Array(bytes), disableFontFace: true, useWorkerFetch: false, verbosity: 0 });
  try {
    const doc = await task.promise;
    const pages: string[] = [];
    for (let pageNumber = 1; pageNumber <= doc.numPages; pageNumber++) {
      const page = await doc.getPage(pageNumber);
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

function extractAttachmentSequence(pageText: string): string | null {
  const match = /Attachment\s*Sequence\s*No\.?\s*([0-9]+[A-Za-z]?)/i.exec(pageText);
  return match?.[1] ?? null;
}

describe("canonical IRS attachment sequence order", () => {
  it("covers all 59 attachable federal forms and excludes Form 1040, Form 1040-X, and vouchers", () => {
    const coreAttachable = CORE_IRS_FORM_KEYS.filter((key) => key !== "f1040");
    const supportingKeys = Object.keys(SUPPORTING_FORMS);
    const expectedAll = new Set<string>([...coreAttachable, ...supportingKeys]);

    expect(FEDERAL_ATTACHMENT_ORDER).toHaveLength(59);
    expect(new Set(FEDERAL_ATTACHMENT_ORDER).size).toBe(59);
    expect(new Set<string>(FEDERAL_ATTACHMENT_ORDER)).toEqual(expectedAll);

    expect(SUPPORTING_FORM_KEYS).toEqual(deriveSupportingFormKeys());
    expect(SUPPORTING_FORM_KEYS).toHaveLength(55);
    expect(new Set<string>(SUPPORTING_FORM_KEYS)).toEqual(new Set(supportingKeys));

    for (const excluded of ["f1040", "f1040x", ...PAYMENT_VOUCHER_IRS_FORM_TEMPLATE_KEYS]) {
      expect(FEDERAL_ATTACHMENT_ORDER.includes(excluded as AttachableFederalFormKey)).toBe(false);
      expect(isAttachableFederalFormKey(excluded)).toBe(false);
    }
  });

  it("maintains monotonic IRS sequence order with zero adjacent inversions and exact tie-breaking", () => {
    for (let i = 1; i < FEDERAL_ATTACHMENT_ORDER.length; i++) {
      const prev = FEDERAL_ATTACHMENT_ORDER[i - 1]!;
      const curr = FEDERAL_ATTACHMENT_ORDER[i]!;
      expect(compareIrsAttachmentSequence(IRS_ATTACHMENT_SEQUENCE[prev], IRS_ATTACHMENT_SEQUENCE[curr])).toBeLessThanOrEqual(0);
      expect(compareIrsAttachmentKeys(prev, curr)).toBeLessThan(0);
    }

    for (let i = 1; i < SUPPORTING_FORM_KEYS.length; i++) {
      const prev = SUPPORTING_FORM_KEYS[i - 1]!;
      const curr = SUPPORTING_FORM_KEYS[i]!;
      expect(compareIrsAttachmentSequence(IRS_ATTACHMENT_SEQUENCE[prev], IRS_ATTACHMENT_SEQUENCE[curr])).toBeLessThanOrEqual(0);
      expect(compareIrsAttachmentKeys(prev, curr)).toBeLessThan(0);
    }

    const indexOf = (key: AttachableFederalFormKey) => FEDERAL_ATTACHMENT_ORDER.indexOf(key);
    expect(indexOf("f1040s1") + 1).toBe(indexOf("f1040s1a"));
    expect(indexOf("f1040sd") + 1).toBe(indexOf("f8949"));
    expect(indexOf("f8995") + 1).toBe(indexOf("f8995a"));
    expect(indexOf("f8606") + 1).toBe(indexOf("f8606_spouse"));
    expect(indexOf("f1040sb")).toBeLessThan(indexOf("f1040sei"));
    expect(indexOf("f8949")).toBeLessThan(indexOf("f1040s8"));
    expect(indexOf("f5695")).toBeLessThan(indexOf("f6781"));
    expect(indexOf("f6781")).toBeLessThan(indexOf("f982"));
    expect(indexOf("f982")).toBeLessThan(indexOf("f8824"));
    expect(indexOf("f8824")).toBeLessThan(indexOf("f8582"));
  });
});

describe("hand-fill identity message lists core attached forms in IRS sequence", () => {
  const permutations = <T>(items: readonly T[]): T[][] =>
    items.length <= 1
      ? [[...items]]
      : items.flatMap((item, i) => permutations([...items.slice(0, i), ...items.slice(i + 1)]).map((rest) => [item, ...rest]));

  it("orders Schedule B (08), Schedule D (12), Form 8949 (12A), Schedule 8812 (47) for every caller order", () => {
    const step = { code: "ATTACHED_FORMS_IDENTITY", message: "Hand-fill identity on attached forms." };
    for (const order of permutations(["f1040s8", "f8949", "f1040sd", "f1040sb"] as const)) {
      const [out] = withCoreIdentityForms([step], order, false);
      expect(out?.message).toBe("Hand-fill identity on attached forms, Schedule B, Schedule D, Form 8949, Schedule 8812.");
    }
  });
});

describe.skipIf(!HAS_ALL_FEDERAL_TEMPLATES)("official 2025 IRS PDF attachment sequence verification", () => {
  const loadTemplate = async (key: string): Promise<Uint8Array | undefined> => {
    const file = resolve(FORMS_DIR, `${key}.pdf`);
    return existsSync(file) ? new Uint8Array(readFileSync(file)) : undefined;
  };

  const allTemplates = (): OfficialIrsTemplates => {
    const entries: Array<[string, Uint8Array]> = [["f1040", new Uint8Array(readFileSync(resolve(FORMS_DIR, "f1040.pdf")))]];
    for (const key of FEDERAL_ATTACHMENT_ORDER) {
      const fileKey = templateFileKey(key);
      entries.push([key, new Uint8Array(readFileSync(resolve(FORMS_DIR, `${fileKey}.pdf`)))]);
    }
    return Object.fromEntries(entries) as OfficialIrsTemplates;
  };

  it("matches the Attachment Sequence No. printed on page 1 of every 2025 IRS template", async () => {
    const seenTemplates = new Map<string, string | null>();
    for (const key of FEDERAL_ATTACHMENT_ORDER) {
      const fileKey = templateFileKey(key);
      let printed = seenTemplates.get(fileKey);
      if (printed === undefined) {
        const pages = await extractPdfPageTexts(new Uint8Array(readFileSync(resolve(FORMS_DIR, `${fileKey}.pdf`))));
        printed = extractAttachmentSequence(pages[0] ?? "");
        seenTemplates.set(fileKey, printed);
      }
      expect(`${key}:${printed}`).toBe(`${key}:${IRS_ATTACHMENT_SEQUENCE[key]}`);
    }
  }, 60_000);

  it("assembles primary federal PDF pages in strict IRS Attachment Sequence Number order", async () => {
    const input = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [
        { id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 4_000_00 },
        { id: "w2", owner: "spouse", employer: "Beta", box1WagesCents: 20_000_00, box2FedWithheldCents: 1_000_00 },
      ],
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 2_000_00 }],
      form1099Gs: [{ id: "g1", payer: "State", box1UnemploymentCents: 1_500_00 }],
      capitalLots: [
        {
          id: "lot1",
          source: "1099-b",
          broker: "Broker",
          description: "10 sh VTI",
          acquiredDate: "2023-01-10",
          soldDate: "2025-06-15",
          proceedsCents: 3_000_00,
          costBasisCents: 2_000_00,
          term: "long",
          box: "D",
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      form8606: { nondeductibleBasisCents: 3_000_00, priorBasisCents: 0, yearEndTraditionalIraValueCents: 5_000_00 },
      spouseForm8606: { nondeductibleBasisCents: 2_500_00, priorBasisCents: 0, yearEndTraditionalIraValueCents: 4_000_00 },
      form6781: { netSection1256GainLossCents: 5_000_00 },
      form982: {
        canceledDebtCents: 10_000_00,
        liabilitiesBeforeDischargeCents: 50_000_00,
        assetsFmvBeforeDischargeCents: 20_000_00,
        insolvency: true,
        basisReductionCents: 10_000_00,
      },
      passiveActivities: [{ id: "pa1", name: "LP", currentIncomeOrLossCents: -4_000_00 }],
    });

    const result = calculateReturn(input);
    const filled = await fillOfficialIrsForms(input, result, allTemplates());

    const expectedSupporting: SupportingIrsFormKey[] = ["f1040s1", "f1040se", "f8606", "f8606_spouse", "f6781", "f982", "f8582"];
    for (const key of expectedSupporting) {
      expect(filled.attachedForms).toContain(key);
    }
    const supportingIndices = expectedSupporting.map((key) => filled.attachedForms.indexOf(key));
    for (let i = 1; i < supportingIndices.length; i++) {
      expect(supportingIndices[i - 1]!).toBeLessThan(supportingIndices[i]!);
    }

    const pages = await extractPdfPageTexts(filled.pdf);
    expect(pages[0]).toMatch(/Form 1040/i);
    expect(extractAttachmentSequence(pages[0] ?? "")).toBeNull();

    const pageSequences = pages
      .slice(2)
      .map(extractAttachmentSequence)
      .filter((seq): seq is string => seq !== null);
    expect(pageSequences.length).toBeGreaterThanOrEqual(8);
    for (let i = 1; i < pageSequences.length; i++) {
      expect(compareIrsAttachmentSequence(pageSequences[i - 1]!, pageSequences[i]!)).toBeLessThanOrEqual(0);
    }

    const firstOccurrence = (seq: string) => pageSequences.indexOf(seq);
    expect(firstOccurrence("01")).toBeGreaterThanOrEqual(0);
    expect(firstOccurrence("08")).toBeGreaterThan(firstOccurrence("01"));
    expect(firstOccurrence("12")).toBeGreaterThan(firstOccurrence("08"));
    expect(firstOccurrence("12A")).toBeGreaterThan(firstOccurrence("12"));
    expect(firstOccurrence("13")).toBeGreaterThan(firstOccurrence("12A"));
    expect(firstOccurrence("47")).toBeGreaterThan(firstOccurrence("13"));
    expect(firstOccurrence("48")).toBeGreaterThan(firstOccurrence("47"));
    expect(firstOccurrence("82")).toBeGreaterThan(firstOccurrence("48"));
    expect(firstOccurrence("94")).toBeGreaterThan(firstOccurrence("82"));
    expect(firstOccurrence("858")).toBeGreaterThan(firstOccurrence("94"));
  }, 60_000);

  it("places Form 6781 (Seq 82) before Form 8582 (Seq 858) in Form 1040-X amendment packets", async () => {
    const base = AuditInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { dependents: [] },
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 60_000_00, box2FedWithheldCents: 6_000_00 }],
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 2_000_00 }],
      form6781: { netSection1256GainLossCents: 4_000_00 },
      passiveActivities: [{ id: "pa1", name: "LP", currentIncomeOrLossCents: -3_000_00 }],
    });

    const corrected = AuditInputSchema.parse({
      ...base,
      form1099Ints: [{ id: "int1", payer: "Bank", box1InterestCents: 2_500_00 }],
      form6781: { netSection1256GainLossCents: 6_000_00 },
      passiveActivities: [{ id: "pa1", name: "LP", currentIncomeOrLossCents: -5_000_00 }],
    });

    const packet = await generateAmendmentPacket(
      corrected,
      { original: base, previouslyAdjusted: false, paidCents: 0, overpaymentCents: 0, reason: "income", confirmed: true },
      loadTemplate,
    );

    expect(packet.forms.slice(0, 2)).toEqual(["f1040x", "f1040"]);
    const attached = packet.forms.slice(2).filter(isAttachableFederalFormKey);
    expect(attached).toContain("f1040sb");
    expect(attached).toContain("f1040sd");
    expect(attached).toContain("f6781");
    expect(attached).toContain("f8582");
    expect(attached.indexOf("f1040sb")).toBeLessThan(attached.indexOf("f1040sd"));
    expect(attached.indexOf("f1040sd")).toBeLessThan(attached.indexOf("f6781"));
    expect(attached.indexOf("f6781")).toBeLessThan(attached.indexOf("f8582"));

    for (let i = 1; i < attached.length; i++) {
      expect(compareIrsAttachmentKeys(attached[i - 1]!, attached[i]!)).toBeLessThan(0);
    }

    const pages = await extractPdfPageTexts(packet.pdf);
    const attachmentPages = pages.slice(4, -1);
    const pageSequences = attachmentPages.map(extractAttachmentSequence).filter((seq): seq is string => seq !== null);
    expect(pageSequences.indexOf("08")).toBeGreaterThanOrEqual(0);
    expect(pageSequences.indexOf("12")).toBeGreaterThan(pageSequences.indexOf("08"));
    expect(pageSequences.indexOf("82")).toBeGreaterThan(pageSequences.indexOf("12"));
    expect(pageSequences.indexOf("858")).toBeGreaterThan(pageSequences.indexOf("82"));
    for (let i = 1; i < pageSequences.length; i++) {
      expect(compareIrsAttachmentSequence(pageSequences[i - 1]!, pageSequences[i]!)).toBeLessThanOrEqual(0);
    }
  }, 60_000);
});

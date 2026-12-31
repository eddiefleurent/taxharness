import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, expect } from "vitest";
import { evaluateExportReadiness } from "../../src/export/export-readiness.js";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { familyFilingReadiness } from "../../src/tax/family-filing-readiness.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";
import { pdfPages } from "../helpers/pdf-pages.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const IDENTITY_REMINDER = "Enter the name(s) and social security number shown on Form 1040 on each attached form:";
const ATTACHED_REMINDER =
  "Complete Part I (foreign address, employer, and tax home) and either Part II or Part III (residence or presence details) on the attached Form 2555 for each person claiming the exclusion";
const TRANSFER_REMINDER = "Complete and attach a Form 2555 for each person claiming the exclusion";

const usd = (cents: number) => `$${(cents / 100).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

type GeneratedScenario =
  | { mode: "wages"; domesticDollars: number; foreignDollars: number; housingDollars: number }
  | { mode: "self_employment"; profitDollars: number; housingDollars: number };

const scenarioArbitrary: fc.Arbitrary<GeneratedScenario> = fc.oneof(
  fc.record({
    mode: fc.constant("wages" as const),
    domesticDollars: fc.integer({ min: 80_000, max: 160_000 }),
    foreignDollars: fc.integer({ min: 20_000, max: 140_000 }),
    housingDollars: fc.integer({ min: 0, max: 50_000 }),
  }),
  fc.record({
    mode: fc.constant("self_employment" as const),
    profitDollars: fc.integer({ min: 180_000, max: 260_000 }),
    housingDollars: fc.integer({ min: 40_000, max: 60_000 }),
  }),
);

function buildScenario(scenario: GeneratedScenario): {
  draft: TaxReturnInputDraft;
  expectedExclusionCents: number;
  expectedHousingDeductionCents: number;
} {
  if (scenario.mode === "wages") {
    const totalWagesDollars = scenario.domesticDollars + scenario.foreignDollars;
    return {
      draft: {
        taxYear: 2025,
        filingStatus: "single",
        roundingMode: "wholeDollar",
        state: "none",
        federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
        w2s: [
          {
            id: "w1",
            employer: "Expat Co",
            owner: "primary",
            box1WagesCents: totalWagesDollars * 100,
            box2FedWithheldCents: Math.round(totalWagesDollars * 0.2) * 100,
          },
        ],
        foreignEarnedIncome: [
          {
            qualifyingTest: "bona_fide_residence",
            qualifyingDays: 365,
            foreignEarnedWagesCents: scenario.foreignDollars * 100,
            housingExpensesCents: scenario.housingDollars * 100,
            electHousingExclusion: false,
          },
        ],
      },
      expectedExclusionCents: Math.min(130_000, scenario.foreignDollars) * 100,
      expectedHousingDeductionCents: 0,
    };
  }
  return {
    draft: {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "none",
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
      scheduleCNetProfitCents: scenario.profitDollars * 100,
      foreignEarnedIncome: [
        {
          qualifyingTest: "bona_fide_residence",
          qualifyingDays: 365,
          foreignSelfEmploymentIncomeCents: scenario.profitDollars * 100,
          housingExpensesCents: scenario.housingDollars * 100,
          electHousingExclusion: false,
        },
      ],
    },
    expectedExclusionCents: 130_000 * 100,
    expectedHousingDeductionCents: 18_200 * 100,
  };
}

test("emits exactly one Form 2555 attachment warning with the exact exclusion and housing deduction amounts", async () => {
  await fc.assert(
    fc.asyncProperty(scenarioArbitrary, async (scenario) => {
      const { draft, expectedExclusionCents, expectedHousingDeductionCents } = buildScenario(scenario);
      const outputDir = mkdtempSync(join(tmpdir(), "taxharness-form2555-warning-"));
      tempDirs.push(outputDir);
      const response = await dispatchLocalFilingPacket({ input: draft, outputDir, includeState: false });
      const payload = JSON.parse(String(response.content[0]?.text)) as {
        error?: string;
        warnings?: string[];
        requiredAttachments?: string[];
      };
      if (response.isError) throw new Error(payload.error ?? "Filing packet failed");
      const warnings = payload.warnings ?? [];
      const form2555Warnings = warnings.filter((warning) => /Form 2555/i.test(warning) && !warning.startsWith(IDENTITY_REMINDER));
      expect(form2555Warnings).toHaveLength(1);
      expect(form2555Warnings).toEqual([
        `${ATTACHED_REMINDER}: ${usd(expectedExclusionCents)} on Schedule 1, line 8d and ${usd(expectedHousingDeductionCents)} of housing deduction on line 24j.`,
      ]);
      expect(warnings.filter((warning) => /^Complete and attach (a )?Form 2555/.test(warning))).toEqual([]);
      expect(warnings.some((warning) => warning.startsWith(IDENTITY_REMINDER) && warning.includes("Form 2555"))).toBe(true);
      expect((payload.requiredAttachments?.length ?? 0) > 0).toBe(true);
    }),
    { numRuns: 8 },
  );
});

function wagesDraft(taxYear: TaxReturnInputDraft["taxYear"]): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    w2s: [{ id: "w1", employer: "Expat Co", owner: "primary", box1WagesCents: 15_000_000, box2FedWithheldCents: 2_000_000 }],
    foreignEarnedIncome: [
      {
        qualifyingTest: "bona_fide_residence",
        qualifyingDays: 365,
        foreignEarnedWagesCents: 5_000_000,
        housingExpensesCents: 1_000_000,
        electHousingExclusion: false,
      },
    ],
  };
}

test.each([2024, 2026] as const)("emits exactly one Form 2555 attachment warning for transfer-sheet tax year %i", async (taxYear) => {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-form2555-transfer-"));
  tempDirs.push(outputDir);
  const response = await dispatchLocalFilingPacket({ input: wagesDraft(taxYear), outputDir, includeState: false });
  const payload = JSON.parse(String(response.content[0]?.text)) as { error?: string; warnings?: string[] };
  if (response.isError) throw new Error(payload.error ?? "Filing packet failed");
  const warnings = payload.warnings ?? [];
  const form2555Warnings = warnings.filter((warning) => /Form 2555/i.test(warning));
  expect(form2555Warnings).toHaveLength(1);
  expect(form2555Warnings[0]).toBe(
    "Complete and attach a Form 2555 for each person claiming the exclusion: $50,000.00 on Schedule 1, line 8d and $0.00 of housing deduction on line 24j.",
  );
});

test("omits the Schedule 8812 identity reminder when filer identity is prefilled", async () => {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-schedule8812-identity-"));
  tempDirs.push(outputDir);
  const draft: TaxReturnInputDraft = {
    taxYear: 2025,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
    },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: 8_500_000, box2FedWithheldCents: 900_000 }],
  };
  const filer = {
    firstName: "Testa",
    lastName: "Syntheticson",
    ssn: "900-12-3456",
    streetAddress: "100 Example Way",
    apt: "4B",
    city: "Sacramento",
    state: "ca",
    zip: "958141234",
    routingNumber: "011000015",
    accountNumber: "0012345678",
    accountType: "savings",
  };
  const response = await dispatchLocalFilingPacket({ input: draft, filer, outputDir, includeState: false });
  const payload = JSON.parse(String(response.content[0]?.text)) as {
    error?: string;
    identityPrefilled?: boolean;
    handFillPiiFields?: string[];
    attachedForms?: string[];
    warnings?: string[];
  };
  if (response.isError) throw new Error(payload.error ?? "Filing packet failed");
  expect(payload.identityPrefilled).toBe(true);
  expect(payload.attachedForms).toContain("f1040s8");
  expect((payload.handFillPiiFields ?? []).some((field) => /name|ssn|social security/i.test(field))).toBe(false);
  const warnings = payload.warnings ?? [];
  expect(warnings.filter((warning) => /SCHEDULE_8812_IDENTITY|Schedule 8812: enter the name/i.test(warning))).toEqual([]);
});

test("retains the Form 1040 dependent-details reminder on a 2026 transfer-sheet return", async () => {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-dependent-details-warning-"));
  tempDirs.push(outputDir);
  const draft: TaxReturnInputDraft = {
    taxYear: 2026,
    filingStatus: "single",
    roundingMode: "wholeDollar",
    state: "none",
    federalDependentCredits: {
      primaryTin: "work_ssn",
      specialSituations: false,
      dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true }],
    },
    form2210: { priorYearTaxCents: 0, letIrsCalculatePenalty: true },
    w2s: [{ id: "w1", employer: "Acme", owner: "primary", box1WagesCents: 8_500_000, box2FedWithheldCents: 900_000 }],
  };
  const response = await dispatchLocalFilingPacket({ input: draft, outputDir, includeState: false });
  const payload = JSON.parse(String(response.content[0]?.text)) as { error?: string; warnings?: string[] };
  if (response.isError) throw new Error(payload.error ?? "Filing packet failed");
  const warnings = payload.warnings ?? [];
  expect(
    warnings.filter((warning) =>
      warning.startsWith(
        "Form 1040: enter dependent names, SSNs or other taxpayer IDs, relationships, and applicable checkboxes directly on the form.",
      ),
    ),
  ).toHaveLength(1);
});

test.each([2025, 2026] as const)("does not duplicate the Form 2555 reminder in the packet PDF for tax year %i", async (taxYear) => {
  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-form2555-pdf-"));
  tempDirs.push(outputDir);
  const response = await dispatchLocalFilingPacket({ input: wagesDraft(taxYear), outputDir, includeState: false });
  const payload = JSON.parse(String(response.content[0]?.text)) as { error?: string; files?: Array<{ kind: string; path: string }> };
  if (response.isError) throw new Error(payload.error ?? "Filing packet failed");
  const federalPath = payload.files?.find((file) => file.kind === "federal_packet")?.path;
  if (!federalPath) throw new Error("Missing federal packet PDF");
  const packetText = (await pdfPages(federalPath))
    .flat()
    .map((item) => item.str)
    .join(" ")
    .replace(/\s+/g, " ");
  const reminder = taxYear === 2025 ? ATTACHED_REMINDER : TRANSFER_REMINDER;
  expect(packetText.split(reminder).length - 1).toBe(1);
  const coverText = (await pdfPages(join(outputDir, "00-cover-checklist.pdf")))
    .flat()
    .map((item) => item.str)
    .join(" ")
    .replace(/\s+/g, " ");
  expect(coverText.split(reminder).length - 1).toBe(0);
});

test("does not claim Form 2555 is attached when a prior-year housing carryover fails residency tests", async () => {
  const draft: TaxReturnInputDraft = {
    ...wagesDraft(2025),
    foreignEarnedIncome: [
      {
        qualifyingTest: "physical_presence",
        qualifyingDays: 329,
        physicalPresenceFullDays: 329,
        foreignEarnedWagesCents: 10_000_000,
        priorHousingDeductionCarryforwardCents: 500_000,
      },
    ],
  };
  const result = calculateReturn(draft);
  const { readiness } = evaluateExportReadiness(draft, result);
  expect(readiness.reasons.map((reason) => reason.code)).toContain("FORM_2555_UNQUALIFIED_CARRYOVER");
  const attachmentStep = readiness.manualSteps.find((step) => step.code === "FORM_2555_ATTACHMENT_REQUIRED");
  expect(attachmentStep?.message).toBe(
    `${TRANSFER_REMINDER}: $0.00 on Schedule 1, line 8d and $5,000.00 of housing deduction on line 24j.`,
  );
  const directStep = familyFilingReadiness(draft, result, new Set(["f2555"])).manualSteps.find(
    (step) => step.code === "FORM_2555_ATTACHMENT_REQUIRED",
  );
  expect(directStep?.message).toBe(`${TRANSFER_REMINDER}: $0.00 on Schedule 1, line 8d and $5,000.00 of housing deduction on line 24j.`);

  const outputDir = mkdtempSync(join(tmpdir(), "taxharness-form2555-carryover-"));
  tempDirs.push(outputDir);
  const response = await dispatchLocalFilingPacket({ input: draft, outputDir, includeState: false });
  const payload = JSON.parse(String(response.content[0]?.text)) as { status?: string; reasons?: Array<{ code: string; message: string }> };
  expect(response.isError).toBe(true);
  expect(payload.status).toBe("draft");
  expect((payload.reasons ?? []).map((reason) => reason.code)).toContain("FORM_2555_UNQUALIFIED_CARRYOVER");
  expect((payload.reasons ?? []).some((reason) => reason.message.includes("on the attached Form 2555"))).toBe(false);
});

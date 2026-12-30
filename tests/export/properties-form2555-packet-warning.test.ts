import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fc from "fast-check";
import { afterEach, expect } from "vitest";
import { dispatchLocalFilingPacket } from "../../src/mcp/packet/filing-packet.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { testWithOfficialForms as test } from "../helpers/official-forms.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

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
      const form2555Warnings = warnings.filter((warning) => warning.includes("Form 2555"));
      expect(form2555Warnings).toEqual([
        `Complete and attach a Form 2555 for each person claiming the exclusion: ${usd(expectedExclusionCents)} on Schedule 1, line 8d and ${usd(expectedHousingDeductionCents)} of housing deduction on line 24j.`,
      ]);
      expect(warnings.filter((warning) => warning.startsWith("Complete and attach Form 2555"))).toEqual([]);
      expect(
        warnings.some((warning) =>
          warning.startsWith("Enter the name(s) and social security number shown on Form 1040 on each attached form:"),
        ),
      ).toBe(true);
      expect((payload.requiredAttachments?.length ?? 0) > 0).toBe(true);
    }),
    { numRuns: 8 },
  );
});

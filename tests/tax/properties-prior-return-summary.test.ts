import { describe, expect, it } from "vitest";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  applyPriorReturnSummaryToInput,
  isPriorYear1040Text,
  normalizePriorSummary,
  parsePriorYear1040Text,
  priorSummaryToDiffContext,
} from "../../src/tax/prior-return-summary.js";
import { buildMissingDocRadar } from "../../src/tax/quick-check-sections.js";
import { runProperty } from "../helpers/property-harness.js";

function parsed(text: string) {
  const result = parsePriorYear1040Text(text);
  if (!result.ok) throw new Error(result.error);
  return result;
}

describe("prior year return summary", () => {
  it("preserves explicit Form 2210 amounts and fills absent ones in raw drafts", () => {
    runProperty({
      name: "raw Form 2210 enrichment",
      runs: 100,
      baseSeed: 327,
      generate: (rng) => ({ tax: rng.int(1, 1000000), agi: rng.int(-1000000, 25000000) }),
      check: ({ tax, agi }) => {
        const summary = parsed("Form 1040 2024\nLine 11 Adjusted gross income 160,000.00\nLine 24 Total tax 5,000.00").summary;
        const raw: Record<string, unknown> = { form2210: { priorYearTaxCents: tax } };
        expect(applyPriorReturnSummaryToInput(raw, summary).form2210).toEqual({ priorYearTaxCents: tax, priorYearAgiCents: 16_000_000 });
        expect(applyPriorReturnSummaryToInput({ form2210: { priorYearAgiCents: agi } }, summary).form2210).toEqual({
          priorYearTaxCents: 500_000,
          priorYearAgiCents: agi,
        });
      },
    });
  });

  it("round trips signed AGI, total tax and carryforwards in cents", () => {
    runProperty({
      name: "return amounts and application",
      runs: 150,
      baseSeed: 319,
      generate: (rng) => ({ agi: rng.int(-10000000, 10000000), tax: rng.int(0, 1000000), loss: rng.int(1, 1000000) }),
      check: ({ agi, tax, loss }) => {
        const dollars = (cents: number) =>
          `${cents < 0 ? "-" : ""}${Math.floor(Math.abs(cents) / 100)}.${String(Math.abs(cents) % 100).padStart(2, "0")}`;
        const { summary } = parsed(
          `2025 Form 1040\nFiling Status: Single\nAdjusted gross income: ${dollars(agi)}\nTotal tax: ${dollars(tax)}\nShort-term loss carryover: ${dollars(loss)}`,
        );
        expect(summary.agiCents).toBe(agi);
        expect(summary.totalTaxCents).toBe(tax);
        expect(summary.shortTermLossCarryforwardCents).toBe(loss);
        const next = applyPriorReturnSummaryToInput({ taxYear: 2026, filingStatus: "mfj" }, summary);
        expect(next.form2210).toEqual({ priorYearTaxCents: tax, priorYearAgiCents: agi, priorYearFilingStatus: "single" });
        expect(next.priorShortTermLossCarryforwardCents).toBe(loss);
        expect(next.filingStatus).toBe("mfj");
      },
    });
  });

  it("property: seeds priorYearFilingStatus from parsed Form 1040 text and preserves explicit statuses", () => {
    const statusLabels = {
      single: "Single",
      mfj: "Married filing jointly",
      mfs: "Married filing separately",
      hoh: "Head of household",
    } as const;
    const dollarsText = (cents: number) => `${Math.floor(cents / 100)}.${String(cents % 100).padStart(2, "0")}`;
    runProperty({
      name: "prior-1040-filing-status-seeding",
      runs: 100,
      baseSeed: 1040_2210,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "mfs", "hoh"] as const),
        tax: rng.int(1, 2_000_000),
        agi: rng.int(0, 50_000_000),
        existingStatus: rng.pick([undefined, "single", "mfj", "mfs", "hoh"] as const),
        hasExistingTax: rng.bool(),
      }),
      check: ({ status, tax, agi, existingStatus, hasExistingTax }) => {
        const { summary } = parsed(
          `2024 Form 1040\nFiling Status: ${statusLabels[status]}\nLine 11: ${dollarsText(agi)}\nLine 24: ${dollarsText(tax)}`,
        );
        const form2210 = {
          ...(hasExistingTax ? { priorYearTaxCents: 12_345 } : {}),
          ...(existingStatus !== undefined ? { priorYearFilingStatus: existingStatus } : {}),
        };
        const raw: Record<string, unknown> = existingStatus === undefined && !hasExistingTax ? {} : { form2210 };
        const next = applyPriorReturnSummaryToInput(raw, summary);
        expect(next.form2210).toEqual({
          priorYearTaxCents: hasExistingTax ? 12_345 : tax,
          priorYearAgiCents: agi,
          priorYearFilingStatus: existingStatus ?? status,
        });
      },
    });
  });

  it("property: MFJ prior-year 1040 seeding flags the MFS Form 2210 Box E allocation estimate", () => {
    runProperty({
      name: "prior-1040-mfj-to-mfs-box-e",
      runs: 60,
      baseSeed: 1040_2211,
      generate: (rng) => ({ tax: rng.int(1, 5_000_000), agi: rng.int(0, 80_000_000), wages: rng.int(5_000_000, 20_000_000) }),
      check: ({ tax, agi, wages }) => {
        const { summary } = parsed(
          `2024 Form 1040\nFiling Status: Married filing jointly\nLine 11: ${(agi / 100).toFixed(2)}\nLine 24: ${(tax / 100).toFixed(2)}`,
        );
        const draft = applyPriorReturnSummaryToInput(
          {
            taxYear: 2025,
            filingStatus: "mfs",
            roundingMode: "cents",
            state: "none",
            w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          },
          summary,
        );
        const result = calculateReturn(TaxReturnInputSchema.parse(draft));
        expect(result.invariants).toEqual([]);
        expect(result.warnings.some((warning) => warning.code === "FORM_2210_BOX_E_ALLOCATION_ESTIMATE")).toBe(true);
      },
    });
  });

  it("recognizes only returns and extracts checked status, indicators and safe payers", () => {
    for (const text of ["W-2 Wage and Tax Statement", "Form 1099-B Total tax", "random adjusted gross income"]) {
      expect(isPriorYear1040Text(text)).toBe(false);
      expect(parsePriorYear1040Text(text).ok).toBe(false);
    }
    const { summary, warnings } = parsed(
      `Form 1040-SR 2024\nFiling Status\n[ ] Single\n[x] Married filing jointly\nDependents: 2\nLine 11: (12,500)\nLine 24: 2,000\nSchedule D\nSchedule B interest\nSchedule C\nForm 1099-R\nFidelity account 123-45-6789\nJohn Smith`,
    );
    expect(summary).toMatchObject({
      priorTaxYear: 2024,
      filingStatus: "mfj",
      dependentCount: 2,
      agiCents: -1250000,
      totalTaxCents: 200000,
      detectedPayers: ["Fidelity"],
      hadBrokerage: true,
      hadBankInterest: true,
      hadSideGig: true,
      hadRetirement: true,
    });
    expect(JSON.stringify({ payers: summary.detectedPayers, warnings })).not.toMatch(/John Smith|123-45-6789/);
  });

  it("preserves existing values for absent fields and accepts negative AGI", () => {
    const { summary } = parsed(
      "Form 1040 2025\nLine 11: -100\nQBI loss carryforward: 45.67\nLong-term capital loss carryover: (22)\nCharitable carryover: 15",
    );
    const input = { taxYear: 2026 as const, priorShortTermLossCarryforwardCents: 700, form2210: { priorYearTaxCents: 2000 } };
    const next = applyPriorReturnSummaryToInput(input, summary);
    expect(next.priorShortTermLossCarryforwardCents).toBe(700);
    expect(next.priorLongTermLossCarryforwardCents).toBe(2200);
    expect(next.priorQbiLossCarryforwardCents).toBe(4567);
    expect(next.form2210).toEqual({ priorYearTaxCents: 2000, priorYearAgiCents: -10000 });
    expect(summary.charitableCarryoverCents).toBe(1500);
    expect(input.form2210).toEqual({ priorYearTaxCents: 2000 });
  });

  it("rejects 1040-ES/1040-X/instructions, ignores line numbers and prose, and never clobbers non-zero fields", () => {
    for (const nonReturn of [
      "Form 1040-ES 2025 Estimated Tax\nAdjusted gross income\nTotal tax",
      "Form 1040-X Amended U.S. Individual Income Tax Return\nFiling Status\nTotal tax",
      "Instructions for Form 1040 (2024)\nOMB No. 1545-0074\nLine 11 Adjusted Gross Income",
    ]) {
      expect(isPriorYear1040Text(nonReturn)).toBe(false);
    }
    const { summary } = parsed(
      [
        "Form 1040 (Rev. 2023) 2024",
        "2020 Main St",
        "Filing Status: Head of household",
        "**Dependents:** 3",
        "Adjusted gross income . . . . . . 11",
        "Total tax . . . . . . 24",
        "Short-term capital loss carryover to 2026",
        "You may discover an ally when you chase a federally approved purchase at Chase and Fidelity.",
      ].join("\n"),
    );
    expect(summary.priorTaxYear).toBe(2024);
    expect(summary.filingStatus).toBe("hoh");
    expect(summary.dependentCount).toBe(3);
    expect(summary.agiCents).toBeUndefined();
    expect(summary.totalTaxCents).toBeUndefined();
    expect(summary.shortTermLossCarryforwardCents).toBe(0);
    expect(summary.detectedPayers).toEqual(["Fidelity", "Chase"]);

    const populated = {
      taxYear: 2026 as const,
      priorShortTermLossCarryforwardCents: 50_000,
      form2210: { priorYearTaxCents: 99_000, priorYearAgiCents: 400_000 },
    };
    const { summary: incoming } = parsed("2025 Form 1040\nLine 11: 120,000\nLine 24: 18,000\nShort-term loss carryover: 10,000");
    const merged = applyPriorReturnSummaryToInput(populated, incoming);
    expect(merged.priorShortTermLossCarryforwardCents).toBe(50_000);
    expect(merged.form2210).toEqual({ priorYearTaxCents: 99_000, priorYearAgiCents: 400_000 });
  });

  it("property: sets hadBrokerage and brokerage radar for nonzero Line 7 losses/gains and capital-loss carryforwards without Schedule D", () => {
    const formatAmount = (cents: number, form: "negative" | "paren" | "plain") => {
      const text = `${Math.floor(cents / 100).toLocaleString("en-US")}.${String(cents % 100).padStart(2, "0")}`;
      if (form === "negative") return `-${text}`;
      if (form === "paren") return `(${text})`;
      return text;
    };
    runProperty({
      name: "prior-1040-had-brokerage-capital-losses",
      runs: 80,
      baseSeed: 1040_7001,
      generate: (rng) => ({
        mode: rng.pick(["loss_neg", "loss_paren", "gain", "zero", "absent", "st_carry", "lt_carry"] as const),
        cents: rng.int(100, 5_000_000),
        carryForm: rng.pick(["negative", "paren", "plain"] as const),
      }),
      check: ({ mode, cents, carryForm }) => {
        const lines = ["2024 Form 1040", "Line 11: 120,000.00", "Line 24: 18,000.00"];
        if (mode === "loss_neg") lines.push(`Line 7: ${formatAmount(cents, "negative")}`);
        if (mode === "loss_paren") lines.push(`Line 7: ${formatAmount(cents, "paren")}`);
        if (mode === "gain") lines.push(`Line 7: ${formatAmount(cents, "plain")}`);
        if (mode === "zero") lines.push("Line 7: 0.00");
        if (mode === "st_carry") lines.push(`Short-term capital loss carryover: ${formatAmount(cents, carryForm)}`);
        if (mode === "lt_carry") lines.push(`Long-term capital loss carryforward: ${formatAmount(cents, carryForm)}`);
        const expected = mode !== "zero" && mode !== "absent";
        const { summary } = parsed(lines.join("\n"));
        expect(summary.hadBrokerage).toBe(expected);
        const brokerage = buildMissingDocRadar({ taxYear: 2025 }, priorSummaryToDiffContext(summary)).find((c) => c.id === "brokerage");
        expect(brokerage?.priorYearHad).toBe(expected);
      },
    });
    const { summary: combined } = parsed(
      "2024 Form 1040\nLine 7: -3,000.00\nLine 11: 95,000.00\nLong-term capital loss carryforward: 15,000.00",
    );
    expect(combined.hadBrokerage).toBe(true);
    expect(combined.longTermLossCarryforwardCents).toBe(1_500_000);
    expect(
      buildMissingDocRadar({ taxYear: 2025 }, priorSummaryToDiffContext(combined)).find((c) => c.id === "brokerage")?.priorYearHad,
    ).toBe(true);
    expect(normalizePriorSummary({ hadBrokerage: false, longTermLossCarryforwardCents: 1_500_000 }).hadBrokerage).toBe(false);
  });
});

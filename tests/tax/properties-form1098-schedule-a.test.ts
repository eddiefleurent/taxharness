import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ExtractedForm1098Schema, type Form1098Record, sumForm1098Totals, toEngine1098 } from "../../src/ai/extracted-1098.js";
import { normalizePageToCents } from "../../src/ai/native-pdf/native-pdf-money.js";
import { NativePageExtractionSchema } from "../../src/ai/native-pdf/native-pdf-schema.js";
import { dispatchLocalSubmitExtraction } from "../../src/mcp/submit/extraction.js";
import { dedupeExtractedRecords } from "../../src/pipeline/dedupe.js";
import { form1098ImportWarning, mergeForm1098ScheduleA } from "../../src/pipeline/ingest-records.js";
import { nativePageRecords } from "../../src/pipeline/native-pdf/native-pdf-records.js";
import { mergeScheduleA } from "../../src/pipeline/return-merge.js";
import type { FilingStatus, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mergeIngestBatch } from "../../src/ui/draft/return-merge.js";
import { runProperty } from "../helpers/property-harness.js";

function w2Return(
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  state: TaxReturnInputDraft["state"] = "none",
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state,
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w2-1",
              owner: "primary",
              employer: "Acme Corp",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              box3SsWagesCents: Math.min(wagesCents, 17_610_000),
              box7SocialSecurityTipsCents: 0,
              socialSecurityTaxWithheldCents: 0,
              box5MedicareWagesCents: wagesCents,
              box6MedicareWithheldCents: 0,
              state: state === "none" ? "" : state,
              box16StateWagesCents: state === "none" ? 0 : wagesCents,
              box17StateWithheldCents: 0,
            },
          ]
        : [],
  };
}

function parseNative1098(raw: {
  lenderName: string;
  box1MortgageInterest?: string;
  box2OutstandingPrincipal?: string;
  box5MortgageInsurancePremiums?: string;
  box6PointsPaid?: string;
  propertyTax?: string;
}): Form1098Record[] {
  const wire = NativePageExtractionSchema.parse({ pageKind: "tax_form", legibility: "clear", taxYear: 2026, form1098s: [raw] });
  const { page: normalized } = normalizePageToCents(wire);
  const batches = nativePageRecords(normalized, "p0");
  return batches.flatMap((b) => (b.kind === "form_1098" ? b.records : []));
}

describe("property: Form 1098 Box 2 principal and Box 5 PMI propagation into Schedule A", () => {
  it("propagates Box 2 and Box 5 from native PDF extraction into Schedule A for TY 2026 MFJ California jumbo mortgage", () => {
    const records = parseNative1098({
      lenderName: "Pacific Jumbo Bank",
      box1MortgageInterest: "72,000.00",
      box2OutstandingPrincipal: "1,200,000.00",
      box5MortgageInsurancePremiums: "2,400.00",
      propertyTax: "8,000.00",
    });
    expect(records).toHaveLength(1);
    expect(records[0]?.box2OutstandingPrincipalCents).toBe(120_000_000);
    expect(records[0]?.box5MortgageInsurancePremiumsCents).toBe(240_000);

    const scheduleA = mergeForm1098ScheduleA(undefined, records, 0);
    expect(scheduleA?.mortgageAverageBalanceCents).toBe(120_000_000);
    expect(scheduleA?.mortgageInsurancePremiumsCents).toBe(240_000);
    expect(scheduleA?.mortgageInterestCents).toBe(7_200_000);
    expect(scheduleA?.realEstateTaxesCents).toBe(800_000);

    const calc = calculateReturn({ ...w2Return(2026, "mfj", 30_000_000, "CA"), scheduleA });
    expect(calc.federal.scheduleA?.itemizedDeductionsCents).toBe(5_300_000);
    expect(calc.federal.totalTaxCents).toBe(4_492_600);
    const caDeductionLine = calc.state?.lines.find((l) => l.line === "18");
    expect(caDeductionLine?.amountCents).toBe(6_800_000);
    expect(calc.state?.taxableIncomeCents).toBe(23_200_000);
    expect(calc.state?.totalTaxCents).toBe(1_389_512);
  });

  it("propagates Box 5 PMI for TY 2026 MFJ eligible homeowner below AGI phaseout", () => {
    const records = parseNative1098({
      lenderName: "First Home Lender",
      box1MortgageInterest: "30,000.00",
      box2OutstandingPrincipal: "500,000.00",
      box5MortgageInsurancePremiums: "2,400.00",
      propertyTax: "8,000.00",
    });
    const scheduleA = mergeForm1098ScheduleA(undefined, records, 0);
    expect(scheduleA?.mortgageAverageBalanceCents).toBe(50_000_000);
    expect(scheduleA?.mortgageInsurancePremiumsCents).toBe(240_000);

    const calc = calculateReturn({ ...w2Return(2026, "mfj", 9_500_000), scheduleA });
    expect(calc.federal.scheduleA?.itemizedDeductionsCents).toBe(4_040_000);
    expect(calc.federal.totalTaxCents).toBe(605_600);
  });

  it("does not seed mortgageAverageBalanceCents or mortgageInsurancePremiumsCents when imported values are zero and base is undefined", () => {
    const record = toEngine1098(
      ExtractedForm1098Schema.parse({
        id: "1098-zero",
        lender: "Zero Box Bank",
        box1MortgageInterestCents: 1_500_000,
        box2OutstandingPrincipalCents: null,
        box5MortgageInsurancePremiumsCents: 0,
        box6PointsPaidCents: 0,
        box10PropertyTaxesCents: 400_000,
      }),
    );
    const scheduleA = mergeForm1098ScheduleA(undefined, [record], 100_000);
    expect(scheduleA?.mortgageInterestCents).toBe(1_500_000);
    expect(scheduleA?.mortgageAverageBalanceCents).toBeUndefined();
    expect(scheduleA?.mortgageInsurancePremiumsCents).toBeUndefined();
  });

  it("preserves PMI_PRE_2026_DISALLOWED warning without deducting PMI on pre-2026 returns", () => {
    for (const taxYear of [2024, 2025] as const) {
      const records = parseNative1098({
        lenderName: "Pre-2026 Lender",
        box1MortgageInterest: "30,000.00",
        box2OutstandingPrincipal: "500,000.00",
        box5MortgageInsurancePremiums: "2,400.00",
        propertyTax: "8,000.00",
      });
      const scheduleA = mergeForm1098ScheduleA(undefined, records, 0);
      const calc = calculateReturn({ ...w2Return(taxYear, "mfj", 9_500_000), scheduleA });
      expect(calc.federal.scheduleA?.mortgageInsurancePremiumsCents).toBe(0);
      expect(calc.warnings.some((w) => w.code === "PMI_PRE_2026_DISALLOWED")).toBe(true);
    }
  });

  it("keeps distinct Form 1098 records from the same lender when Box 2 principal or Box 5 PMI differs", () => {
    runProperty({
      name: "form1098-dedupe-box2-box5",
      runs: 50,
      baseSeed: 0x1098_0001,
      generate: (rng) => {
        const interest = rng.cents(1_000, 80_000);
        const principalA = rng.cents(100_000, 1_500_000);
        const principalB = principalA + rng.cents(1, 200_000);
        const pmiA = rng.cents(0, 4_000);
        const pmiB = pmiA + rng.cents(1, 2_000);
        return { interest, principalA, principalB, pmiA, pmiB };
      },
      check: ({ interest, principalA, principalB, pmiA, pmiB }) => {
        const base: Form1098Record = {
          id: "1098-a",
          lender: "Same Lender LLC",
          box1MortgageInterestCents: interest,
          box2OutstandingPrincipalCents: principalA,
          box5MortgageInsurancePremiumsCents: pmiA,
          box6PointsPaidCents: 0,
          box10PropertyTaxesCents: 0,
        };
        const diffPrincipal: Form1098Record = { ...base, id: "1098-b", box2OutstandingPrincipalCents: principalB };
        const diffPmi: Form1098Record = { ...base, id: "1098-c", box5MortgageInsurancePremiumsCents: pmiB };
        const exactDup: Form1098Record = { ...base, id: "1098-dup" };

        const keptPrincipal = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1098s: [base, diffPrincipal] });
        expect(keptPrincipal.form1098s).toHaveLength(2);

        const keptPmi = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1098s: [base, diffPmi] });
        expect(keptPmi.form1098s).toHaveLength(2);

        const collapsed = dedupeExtractedRecords({ w2s: [], form1099Ints: [], form1099Divs: [], form1098s: [base, exactDup] });
        expect(collapsed.form1098s).toHaveLength(1);
        expect(sumForm1098Totals(keptPrincipal.form1098s).box2OutstandingPrincipalCents).toBe(principalA + principalB);
        expect(sumForm1098Totals(keptPmi.form1098s).box5MortgageInsurancePremiumsCents).toBe(pmiA + pmiB);
      },
    });
  });

  it("preserves and sums mortgageAverageBalanceCents, mortgageInsurancePremiumsCents, and grandfathering fields in mergeScheduleA and mergeIngestBatch", () => {
    runProperty({
      name: "merge-schedule-a-mortgage-fields",
      runs: 50,
      baseSeed: 0x1098_0002,
      generate: (rng) => ({
        balA: rng.cents(50_000, 900_000),
        balB: rng.cents(50_000, 900_000),
        pmiA: rng.cents(100, 3_000),
        pmiB: rng.cents(100, 3_000),
        pre2017Bal: rng.cents(100_000, 800_000),
        grandfathered: rng.bool(0.5),
      }),
      check: ({ balA, balB, pmiA, pmiB, pre2017Bal, grandfathered }) => {
        const existing = {
          stateAndLocalTaxesCents: 100_000,
          mortgageInterestCents: 2_000_000,
          mortgageAverageBalanceCents: balA,
          mortgageInsurancePremiumsCents: pmiA,
          mortgagePreDec2017Grandfathered: grandfathered,
          mortgagePreDec2017AverageBalanceCents: pre2017Bal,
          charitableCashCents: 0,
          charitableNonCashCents: 0,
          medicalExpensesCents: 0,
          otherItemizedCents: 0,
        };
        const incoming = {
          stateAndLocalTaxesCents: 0,
          mortgageInterestCents: 1_000_000,
          mortgageAverageBalanceCents: balB,
          mortgageInsurancePremiumsCents: pmiB,
        };
        const merged = mergeScheduleA(existing, incoming);
        expect(merged?.mortgageAverageBalanceCents).toBe(balA + balB);
        expect(merged?.mortgageInsurancePremiumsCents).toBe(pmiA + pmiB);
        expect(merged?.mortgagePreDec2017Grandfathered).toBe(grandfathered);
        expect(merged?.mortgagePreDec2017AverageBalanceCents).toBe(pre2017Bal);

        const batchMerged = mergeIngestBatch(
          { taxInput: { ...w2Return(2026, "mfj", 10_000_000), scheduleA: existing }, audit: [], importWarnings: [], totalCostUsd: 0 },
          { taxInput: { ...w2Return(2026, "mfj", 0), scheduleA: incoming } },
        );
        expect(batchMerged.taxInput.scheduleA?.mortgageAverageBalanceCents).toBe(balA + balB);
        expect(batchMerged.taxInput.scheduleA?.mortgageInsurancePremiumsCents).toBe(pmiA + pmiB);
        expect(batchMerged.taxInput.scheduleA?.mortgagePreDec2017Grandfathered).toBe(grandfathered);
      },
    });
  });

  it("summarizes Box 2 principal and Box 5 PMI in form1098ImportWarning and warns on multiple statements or balances above debt limits", () => {
    const singleBelow: Form1098Record = {
      id: "1098-1",
      lender: "Bank A",
      box1MortgageInterestCents: 2_000_000,
      box2OutstandingPrincipalCents: 50_000_000,
      box5MortgageInsurancePremiumsCents: 240_000,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 600_000,
    };
    const wBelowMfj = form1098ImportWarning([singleBelow], "mfj");
    expect(wBelowMfj?.message).toContain("automatically populated Schedule A");
    expect(wBelowMfj?.message).toContain("Box 2 principal $500000.00");
    expect(wBelowMfj?.message).toContain("Box 5 PMI $2400.00");
    expect(wBelowMfj?.message).not.toContain("grandfathered pre-December 16, 2017");

    const balanceOnly: Form1098Record = {
      id: "1098-bal",
      lender: "Balance Bank",
      box1MortgageInterestCents: 0,
      box2OutstandingPrincipalCents: 50_000_000,
      box5MortgageInsurancePremiumsCents: 0,
      box6PointsPaidCents: 0,
      box10PropertyTaxesCents: 0,
    };
    const wBalanceOnly = form1098ImportWarning([balanceOnly], "mfj");
    expect(wBalanceOnly?.message).toContain("Box 2 principal $500000.00");
    expect(wBalanceOnly?.message).not.toContain("automatically populated Schedule A");

    const pointsOnly: Form1098Record = { ...balanceOnly, id: "1098-pts", box6PointsPaidCents: 200_000 };
    expect(form1098ImportWarning([pointsOnly], "mfj")?.message).toContain("automatically populated Schedule A");

    const propTaxOnly: Form1098Record = { ...balanceOnly, id: "1098-tax", box10PropertyTaxesCents: 400_000 };
    expect(form1098ImportWarning([propTaxOnly], "mfj")?.message).toContain("automatically populated Schedule A");

    const wAboveMfs = form1098ImportWarning([singleBelow], "mfs");
    expect(wAboveMfs?.message).toContain("grandfathered pre-December 16, 2017");

    const jumbo: Form1098Record = { ...singleBelow, box2OutstandingPrincipalCents: 120_000_000 };
    const wJumboMfj = form1098ImportWarning([jumbo], "mfj");
    expect(wJumboMfj?.message).toContain("Box 2 principal $1200000.00");
    expect(wJumboMfj?.message).toContain("grandfathered pre-December 16, 2017");

    const second: Form1098Record = { ...singleBelow, id: "1098-2", lender: "Bank B", box2OutstandingPrincipalCents: 10_000_000 };
    const wMulti = form1098ImportWarning([singleBelow, second], "mfj");
    expect(wMulti?.message).toContain("Box 2 principal $600000.00");
    expect(wMulti?.message).toContain("grandfathered pre-December 16, 2017");
  });

  it("blocks repeated Form 1098 submissions in local MCP assembly even when only Box 2 or Box 5 is populated", async () => {
    const doc = {
      form1098s: [
        { payerOrEmployerName: "Principal Only Lender", box2OutstandingPrincipal: "500,000.00", box5MortgageInsurancePremiums: "2,400.00" },
      ],
    };
    const PayloadSchema = z.object({
      draft: z.object({
        scheduleA: z
          .object({ mortgageAverageBalanceCents: z.number().optional(), mortgageInsurancePremiumsCents: z.number().optional() })
          .optional(),
      }),
      needs_review: z.array(z.object({ code: z.string() })),
    });
    const firstResult = await dispatchLocalSubmitExtraction({ documents: [doc] });
    expect(firstResult.isError).toBeUndefined();
    const firstPayload = PayloadSchema.parse(JSON.parse(firstResult.content[0]?.text ?? "{}"));
    expect(firstPayload.draft.scheduleA?.mortgageAverageBalanceCents).toBe(50_000_000);
    expect(firstPayload.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(240_000);

    const secondResult = await dispatchLocalSubmitExtraction({ draft: firstPayload.draft, documents: [doc] });
    expect(secondResult.isError).toBeUndefined();
    const secondPayload = PayloadSchema.parse(JSON.parse(secondResult.content[0]?.text ?? "{}"));
    expect(secondPayload.draft.scheduleA?.mortgageAverageBalanceCents).toBe(50_000_000);
    expect(secondPayload.draft.scheduleA?.mortgageInsurancePremiumsCents).toBe(240_000);
    expect(secondPayload.needs_review.some((f) => f.code === "schedule_a_already_populated")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import { dispatchReasoningTool } from "../../src/mcp/core/reasoning-tools.js";
import { type StateCode, type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { buildReturnProvenance, calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

function okPayload<T>(res: ReturnType<typeof dispatchReasoningTool>): T {
  expect(res.isError).not.toBe(true);
  return res.structuredContent as T;
}

describe("taxharness_explain_line QBI (line 13a) and state refundable-credit consistency", () => {
  it("explains 2025 Form 1040 QBI deduction with real sources and handles line 13 lookups", () => {
    const cases: Array<{ label: string; input: TaxReturnInputDraft; expectedSource: string }> = [
      {
        label: "1099-NEC sole proprietor",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          form1099Necs: [{ id: "nec-1", payer: "Client", box1NonemployeeCompensationCents: 6_000_000 }],
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        },
        expectedSource: "input.form1099Necs",
      },
      {
        label: "1099-DIV section 199A REIT dividends",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
          form1099Divs: [{ id: "div-1", payer: "REIT Fund", box1aOrdinaryDividendsCents: 1_000_000, section199aDividendsCents: 1_000_000 }],
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        },
        expectedSource: "input.form1099Divs",
      },
      {
        label: "Schedule C business",
        input: {
          taxYear: 2025,
          filingStatus: "single",
          state: "none",
          roundingMode: "wholeDollar",
          scheduleCBusinesses: [{ id: "biz-1", businessName: "Studio", owner: "primary", grossReceiptsCents: 5_000_000 }],
          federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
        },
        expectedSource: "input.scheduleCBusinesses",
      },
    ];

    for (const c of cases) {
      const calc = calculateReturn(c.input);
      expect(calc.federal.qbiDeductionCents).toBeGreaterThan(0);

      const exact13a = okPayload<{
        line: { form: string; line: string; amountCents: number; steps: Array<{ citation: string }> };
        graph: { transitiveFacts: Array<{ source: string }> };
      }>(dispatchReasoningTool("taxharness_explain_line", { input: c.input, line: "13a" }));
      expect(exact13a.line.form).toBe("Form 1040");
      expect(exact13a.line.line).toBe("13a");
      expect(exact13a.line.amountCents).toBe(calc.federal.qbiDeductionCents);
      expect(exact13a.line.steps[0]?.citation).toContain("Form 1040 line 13a");
      expect(exact13a.line.steps[0]?.citation).toContain("IRC §199A");
      expect(exact13a.graph.transitiveFacts.map((f) => f.source)).toContain(c.expectedSource);

      const viaLine13 = okPayload<{ line: { form: string; line: string; amountCents: number }; note?: string }>(
        dispatchReasoningTool("taxharness_explain_line", { input: c.input, form: "Form 1040", line: "13" }),
      );
      expect(viaLine13.line.form).toBe("Form 1040");
      expect(viaLine13.line.line).toBe("13a");
      expect(viaLine13.line.amountCents).toBe(calc.federal.qbiDeductionCents);
      expect(viaLine13.note ?? "").toContain("13a");
    }

    const both13aAnd13b: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "none",
      roundingMode: "wholeDollar",
      primaryAge: 68,
      w2s: [{ id: "w1", owner: "primary", employer: "Co", box1WagesCents: 5_000_000, box2FedWithheldCents: 500_000 }],
      form1099Divs: [{ id: "div-1", payer: "REIT", box1aOrdinaryDividendsCents: 500_000, section199aDividendsCents: 500_000 }],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    };
    const splitRes = dispatchReasoningTool("taxharness_explain_line", { input: both13aAnd13b, form: "Form 1040", line: "13" });
    expect(splitRes.isError).toBe(true);
    const splitBody = JSON.parse(splitRes.content[0]?.text ?? "{}") as { error: string };
    expect(splitBody.error).toContain("13a");
    expect(splitBody.error).toContain("13b");
  });

  it("reconciles Illinois summary lines with IL-1040 lines 23, 29, and 31 when Illinois EIC is absorbed by tax", () => {
    const input: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      state: "IL",
      roundingMode: "wholeDollar",
      primaryAge: 35,
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Illinois Co",
          box1WagesCents: 1_550_000,
          box2FedWithheldCents: 100_000,
          state: "IL",
          box16StateWagesCents: 1_550_000,
          box17StateWithheldCents: 60_000,
        },
      ],
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 0,
        meetsAgeAndResidencyRules: true,
        canBeClaimedAsDependent: false,
        isQualifyingChildOfAnother: false,
      },
    };
    const result = calculateReturn(input);
    const line23 = result.state.lines.find((l) => l.line === "23")?.amountCents ?? 0;
    const line29 = result.state.lines.find((l) => l.line === "29")?.amountCents ?? 0;
    const line31 = result.state.lines.find((l) => l.line === "31")?.amountCents ?? 0;
    expect(line29).toBeGreaterThan(0);
    expect(line23).toBeGreaterThan(line29);

    const credits = okPayload<{ line: { label: string; amountCents: number } }>(
      dispatchReasoningTool("taxharness_explain_line", { input, state: "IL", line: "credits" }),
    );
    const totalTax = okPayload<{ line: { label: string; amountCents: number } }>(
      dispatchReasoningTool("taxharness_explain_line", { input, state: "IL", line: "total-tax" }),
    );
    const payments = okPayload<{ line: { label: string; amountCents: number } }>(
      dispatchReasoningTool("taxharness_explain_line", { input, state: "IL", line: "payments" }),
    );

    expect(credits.line.label).toBe("State refundable credits");
    expect(credits.line.amountCents).toBe(line29);
    expect(totalTax.line.amountCents).toBe(line23);
    expect(payments.line.amountCents).toBe(line31);
    expect(payments.line.amountCents - totalTax.line.amountCents).toBe(result.state.refundCents - result.state.amountOwedCents);
  });

  it("keeps summary credits, total-tax, payments, and net balance consistent across states with refundable credits", () => {
    const refundableStates: readonly StateCode[] = [
      "IL",
      "CA",
      "CO",
      "CT",
      "DC",
      "DE",
      "HI",
      "IA",
      "IN",
      "KS",
      "LA",
      "MA",
      "MD",
      "ME",
      "MI",
      "MN",
      "NE",
      "NJ",
      "NM",
      "NY",
      "OK",
      "OR",
      "RI",
      "VA",
      "VT",
      "WI",
    ];
    runProperty({
      name: "state summary lines keep payments - totalTax == refund - owed and never hide absorbed refundable credits",
      runs: refundableStates.length,
      baseSeed: 0x2025_0003,
      generate: (rng) => ({ state: refundableStates[rng.int(0, refundableStates.length - 1)]!, wagesDollars: rng.int(18_000, 32_000) }),
      check: ({ state, wagesDollars }) => {
        const draft: TaxReturnInputDraft = {
          taxYear: 2025,
          filingStatus: "hoh",
          state,
          roundingMode: "wholeDollar",
          primaryAge: 34,
          ...(state === "MD" ? { mdCounty: "Montgomery" } : {}),
          ...(state === "IN" ? { inCounty: "Marion" } : {}),
          ...(state === "NY" ? { nyLocalResidency: { nycFullYearResident: false, yonkersFullYearResident: false } } : {}),
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Employer",
              box1WagesCents: wagesDollars * 100,
              box2FedWithheldCents: 200_000,
              state,
              box16StateWagesCents: wagesDollars * 100,
              box17StateWithheldCents: 100_000,
            },
          ],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            specialSituations: false,
            dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
          },
          earnedIncomeCredit: {
            qualifyingChildrenCount: 1,
            meetsAgeAndResidencyRules: true,
            canBeClaimedAsDependent: false,
            isQualifyingChildOfAnother: false,
          },
        };
        const parsed = TaxReturnInputSchema.parse(draft);
        const result = calculateReturn(parsed);
        const prov = buildReturnProvenance(parsed, result).states[state];
        expect(prov !== undefined).toBe(true);
        if (!prov) return;
        const byLine = (id: string) => prov.find((l) => l.line === id);
        const credits = byLine("credits");
        const totalTax = byLine("total-tax");
        const payments = byLine("payments");
        expect(credits !== undefined && totalTax !== undefined && payments !== undefined).toBe(true);
        if (!credits || !totalTax || !payments) return;

        const netBalance = result.state.refundCents - result.state.amountOwedCents;
        expect(payments.amountCents - totalTax.amountCents).toBe(netBalance);
        expect(payments.amountCents).toBe(
          result.state.withholdingCents +
            result.state.estimatedPaymentsCents +
            (result.state.paymentsAdjustmentCents ?? 0) +
            credits.amountCents,
        );

        const withoutEicParsed = TaxReturnInputSchema.parse({ ...draft, earnedIncomeCredit: undefined });
        const withoutEicResult = calculateReturn(withoutEicParsed);
        const withoutEicProv = buildReturnProvenance(withoutEicParsed, withoutEicResult).states[state];
        const withoutTotalTax = withoutEicProv?.find((l) => l.line === "total-tax");
        const withoutCredits = withoutEicProv?.find((l) => l.line === "credits");
        expect(withoutTotalTax !== undefined && withoutCredits !== undefined).toBe(true);
        if (!withoutTotalTax || !withoutCredits) return;

        const withoutNetBalance = withoutEicResult.state.refundCents - withoutEicResult.state.amountOwedCents;
        expect(netBalance - withoutNetBalance).toBe(
          withoutTotalTax.amountCents - totalTax.amountCents + (credits.amountCents - withoutCredits.amountCents),
        );
        if (state !== "VA" && state !== "MD" && state !== "DE") {
          expect(totalTax.amountCents).toBe(withoutTotalTax.amountCents);
          expect(credits.amountCents - withoutCredits.amountCents).toBe(netBalance - withoutNetBalance);
        }
      },
    });
  });

  it("keeps tax-before-credits - other-state-credit == total-tax when OSTC frees part of an absorbed refundable credit", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "hoh",
      state: "IL",
      roundingMode: "wholeDollar",
      primaryAge: 34,
      partYearStates: [
        { state: "IL", residency: "full_year", stateSourceIncomeCents: 3_800_000 },
        { state: "MA", residency: "nonresident", stateSourceIncomeCents: 3_400_000 },
      ],
      w2s: [
        {
          id: "w-il",
          owner: "primary",
          employer: "IL Corp",
          box1WagesCents: 400_000,
          box2FedWithheldCents: 50_000,
          state: "IL",
          box16StateWagesCents: 400_000,
          box17StateWithheldCents: 20_000,
        },
        {
          id: "w-ma",
          owner: "primary",
          employer: "MA Corp",
          box1WagesCents: 3_400_000,
          box2FedWithheldCents: 250_000,
          state: "MA",
          box16StateWagesCents: 3_400_000,
          box17StateWithheldCents: 170_000,
        },
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        specialSituations: false,
        dependents: [{ age: 5, qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
      },
      earnedIncomeCredit: {
        qualifyingChildrenCount: 1,
        meetsAgeAndResidencyRules: true,
        canBeClaimedAsDependent: false,
        isQualifyingChildOfAnother: false,
      },
    };
    const parsed = TaxReturnInputSchema.parse(draft);
    const result = calculateReturn(parsed);
    const ilReturn = result.stateReturns?.find((r) => r.code === "IL");
    expect(ilReturn !== undefined).toBe(true);
    if (!ilReturn) return;
    expect(ilReturn.otherStateTaxCreditCents).toBeGreaterThan(0);
    expect(ilReturn.preCreditAbsorbedRefundableCreditsCents ?? 0).toBeGreaterThan(ilReturn.absorbedRefundableCreditsCents ?? 0);

    const prov = buildReturnProvenance(parsed, result).states.IL;
    expect(prov !== undefined).toBe(true);
    if (!prov) return;
    const byLine = (id: string) => prov.find((l) => l.line === id);
    const pre = byLine("tax-before-credits");
    const totalTax = byLine("total-tax");
    const credits = byLine("credits");
    const payments = byLine("payments");
    expect(pre !== undefined && totalTax !== undefined && credits !== undefined && payments !== undefined).toBe(true);
    if (!pre || !totalTax || !credits || !payments) return;
    expect(pre.amountCents - ilReturn.otherStateTaxCreditCents).toBe(totalTax.amountCents);
    expect(payments.amountCents - totalTax.amountCents).toBe(ilReturn.refundCents - ilReturn.amountOwedCents);
  });
});

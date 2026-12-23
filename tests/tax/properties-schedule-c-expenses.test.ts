import { describe, expect, it } from "vitest";
import { mapScheduleCFields, SCHEDULE_C_FIELDS } from "../../src/export/index.js";
import { type TaxReturnInputDraft, TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { runProperty } from "../helpers/property-harness.js";

const nec = (cents: number, owner: "primary" | "spouse" = "primary") => ({
  id: `nec-${owner}`,
  payer: "Client",
  owner,
  box1NonemployeeCompensationCents: cents,
});

const calc = (extra: Partial<TaxReturnInputDraft>) => {
  const input = TaxReturnInputSchema.parse({ taxYear: 2025, roundingMode: "cents", state: "none", filingStatus: "single", ...extra });
  return { input, result: calculateReturn(input) };
};

describe("Schedule C expenses against 1099-NEC income", () => {
  it("nets expenses off 1099-NEC income exactly", () => {
    runProperty({
      name: "Schedule C net profit equals NEC gross minus expenses",
      runs: 150,
      baseSeed: 0x5c_0001,
      generate: (rng) => {
        const gross = rng.cents(1_000, 500_000);
        return { gross, expenses: rng.cents(0, gross) };
      },
      check: ({ gross, expenses }) => {
        const withExpenses = calc({ form1099Necs: [nec(gross)], scheduleCExpensesCents: expenses }).result.federal;
        const netOnly = calc({ scheduleCNetProfitCents: gross - expenses }).result.federal;
        expect(withExpenses.scheduleCNetProfitCents).toBe(gross - expenses);
        expect(withExpenses.seTaxCents).toBe(netOnly.seTaxCents);
        expect(withExpenses.agiCents).toBe(netOnly.agiCents);
      },
    });
  });

  it("keeps an exact loss when expenses exceed gross receipts", () => {
    runProperty({
      name: "expenses above gross produce a negative Schedule C profit",
      runs: 80,
      baseSeed: 0x5c_0002,
      generate: (rng) => ({ gross: rng.cents(100, 100_000), excess: rng.cents(1, 100_000) }),
      check: ({ gross, excess }) => {
        const { federal } = calc({ form1099Necs: [nec(gross)], scheduleCExpensesCents: gross + excess }).result;
        expect(federal.scheduleCNetProfitCents).toBe(-excess);
        expect(federal.seTaxCents).toBe(0);
      },
    });
  });

  it("defaults to zero expenses and leaves existing results unchanged", () => {
    runProperty({
      name: "omitting scheduleCExpensesCents equals passing zero",
      runs: 60,
      baseSeed: 0x5c_0003,
      generate: (rng) => ({ net: rng.cents(0, 400_000) }),
      check: ({ net }) => {
        const omitted = calc({ scheduleCNetProfitCents: net });
        expect(omitted.input.scheduleCExpensesCents).toBe(0);
        expect(calc({ scheduleCNetProfitCents: net, scheduleCExpensesCents: 0 }).result.federal.agiCents).toBe(
          omitted.result.federal.agiCents,
        );
      },
    });
  });

  it("rejects negative expenses", () => {
    expect(() => TaxReturnInputSchema.parse({ taxYear: 2025, scheduleCExpensesCents: -1 })).toThrow();
  });

  it("prints gross receipts, expenses, and Part V line 48 on the Schedule C PDF", () => {
    const { input, result } = calc({ form1099Necs: [nec(6_500_00)], scheduleCExpensesCents: 1_500_00 });
    const mapped = mapScheduleCFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_C_FIELDS.line1GrossReceipts]).toBe("6,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line27bOtherExpenses]).toBe("1,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.partVItem1Amount]).toBe("1,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line48TotalOtherExpenses]).toBe("1,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line28TotalExpenses]).toBe("1,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("5,000.00");
    expect(mapped.manualSteps?.some((s) => s.code === "SCHEDULE_C_PART_V_ITEMIZATION")).toBe(true);
  });

  it("still generates Schedule C for a break-even business where NEC equals expenses", () => {
    const { input, result } = calc({ form1099Necs: [nec(6_500_00)], scheduleCExpensesCents: 6_500_00 });
    expect(result.federal.scheduleCNetProfitCents).toBe(0);
    expect(result.federal.hasScheduleCActivity).toBe(true);
    const mapped = mapScheduleCFields(input, result);
    expect(mapped.divergence).toBeUndefined();
    expect(mapped.text[SCHEDULE_C_FIELDS.line1GrossReceipts]).toBe("6,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line27bOtherExpenses]).toBe("6,500.00");
    expect(mapped.text[SCHEDULE_C_FIELDS.line31NetProfit]).toBe("0.00");
  });

  it("preserves CA Young Child Tax Credit when NEC receipts offset expenses", () => {
    const { result } = calc({
      state: "CA",
      filingStatus: "hoh",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Acme",
          box1WagesCents: 1_500_000,
          box2FedWithheldCents: 0,
          state: "CA",
          box16StateWagesCents: 1_500_000,
          box17StateWithheldCents: 0,
        },
      ],
      form1099Necs: [nec(4_000_000)],
      scheduleCExpensesCents: 4_100_000,
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        specialSituations: false,
        dependents: [{ tin: "work_ssn", qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, age: 3 }],
      },
    });
    const yctcLine = result.state?.lines.find((l) => l.line === "76");
    expect(yctcLine?.amountCents ?? 0).toBeGreaterThan(0);
  });

  it("matches Ohio business income deduction between NEC minus expenses and direct net profit", () => {
    runProperty({
      name: "OH state tax matches between (NEC - expenses) and direct net profit at taxable income levels",
      runs: 60,
      baseSeed: 0x5c_0005,
      generate: (rng) => {
        const wages = rng.cents(30_000, 120_000);
        const gross = rng.cents(10_000, 300_000);
        return { wages, gross, expenses: rng.cents(0, gross) };
      },
      check: ({ wages, gross, expenses }) => {
        const w2s = [
          {
            id: "w-oh",
            owner: "primary" as const,
            employer: "Ohio Co",
            box1WagesCents: wages,
            box2FedWithheldCents: 0,
            state: "OH",
            box16StateWagesCents: wages,
            box17StateWithheldCents: 0,
          },
        ];
        const necWithExpenses = calc({ state: "OH", w2s, form1099Necs: [nec(gross)], scheduleCExpensesCents: expenses }).result.state!;
        const manualWithExpenses = calc({ state: "OH", w2s, scheduleCNetProfitCents: gross, scheduleCExpensesCents: expenses }).result
          .state!;
        const directNet = calc({ state: "OH", w2s, scheduleCNetProfitCents: gross - expenses }).result.state!;
        expect(necWithExpenses.totalTaxCents).toBe(directNet.totalTaxCents);
        expect(necWithExpenses.taxableIncomeCents).toBe(directNet.taxableIncomeCents);
        expect(manualWithExpenses.totalTaxCents).toBe(directNet.totalTaxCents);
      },
    });
  });

  it("matches KY, MN, AR, and MO spouse-earned tax between spouse NEC and spouse manual Schedule C", () => {
    for (const state of ["KY", "MN", "AR", "MO"] as const) {
      const w2s = [
        {
          id: "w-p",
          owner: "primary" as const,
          employer: "Primary Co",
          box1WagesCents: 8_000_000,
          box2FedWithheldCents: 0,
          state,
          box16StateWagesCents: 8_000_000,
          box17StateWithheldCents: 0,
        },
      ];
      const viaNec = calc({ state, filingStatus: "mfj", w2s, form1099Necs: [nec(200_000, "spouse")] }).result.state!;
      const viaManual = calc({ state, filingStatus: "mfj", w2s, spouseScheduleCNetProfitCents: 200_000 }).result.state!;
      expect(viaNec.totalTaxCents, state).toBe(viaManual.totalTaxCents);
      expect(viaNec.taxableIncomeCents, state).toBe(viaManual.taxableIncomeCents);
    }
  });
});

describe("1099-NEC plus Schedule C net profit double-count warning", () => {
  const codes = (extra: Partial<TaxReturnInputDraft>) => ({
    warnings: calc(extra).result.warnings.map((w) => w.code),
    invariants: calc(extra).result.invariants.map((i) => JSON.stringify(i)),
  });

  it("warns, never as an invariant, when both are positive and still adds them", () => {
    runProperty({
      name: "combined NEC and net profit raises the advisory warning",
      runs: 80,
      baseSeed: 0x5c_0004,
      generate: (rng) => ({ necCents: rng.cents(1, 300_000), net: rng.cents(1, 300_000) }),
      check: ({ necCents, net }) => {
        const extra = { form1099Necs: [nec(necCents)], scheduleCNetProfitCents: net };
        const { warnings, invariants } = codes(extra);
        expect(warnings).toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");
        expect(invariants.join("")).not.toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");
        expect(calc(extra).result.federal.scheduleCNetProfitCents).toBe(necCents + net);
      },
    });
  });

  it("stays silent when only one source is present", () => {
    expect(codes({ form1099Necs: [nec(650_000)] }).warnings).not.toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");
    expect(codes({ scheduleCNetProfitCents: 500_000 }).warnings).not.toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");
    expect(codes({ form1099Necs: [nec(650_000)], scheduleCExpensesCents: 100_000 }).warnings).not.toContain(
      "SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED",
    );
  });

  it("evaluates NEC and Schedule C profit per included owner", () => {
    const spouseLossDoesNotHidePrimary = codes({
      filingStatus: "mfj",
      form1099Necs: [nec(500_000, "primary")],
      scheduleCNetProfitCents: 500_000,
      spouseScheduleCNetProfitCents: -800_000,
    });
    expect(spouseLossDoesNotHidePrimary.warnings).toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");

    const excludedSpouseProfitDoesNotWarn = codes({
      filingStatus: "single",
      form1099Necs: [nec(500_000, "primary")],
      spouseScheduleCNetProfitCents: 500_000,
    });
    expect(excludedSpouseProfitDoesNotWarn.warnings).not.toContain("SCHEDULE_C_NEC_AND_NET_PROFIT_COMBINED");
  });
});

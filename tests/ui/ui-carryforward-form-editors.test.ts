import { describe, expect, it } from "vitest";
import { formatUsd } from "../../src/export/transfer-sheet.js";
import {
  buildCarryforwardFromReturn,
  CarryforwardImportError,
  computeSafeHarbor,
  parsePriorYearCarryforward,
} from "../../src/parsers/carryforward.js";
import {
  FILING_STATUSES,
  type FilingStatus,
  type TaxReturnInputDraft,
  TaxReturnInputSchema,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  buildCarryforwardExport,
  carryforwardFromResult,
  importCarryforwardJson,
  parseCarryforwardPayload,
} from "../../src/workspace/carryforward.js";
import { runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const PRE_OBBB_YEARS = [2022, 2023, 2024] as const satisfies readonly TaxYear[];
const EMPTY_OBBB = {
  qualifiedTipsCents: 0,
  qualifiedOvertimeCents: 0,
  primaryAge65OrOlder: false,
  spouseAge65OrOlder: false,
  qualifiedAutoLoanInterestCents: 0,
  nonItemizerCharitableCashCents: 0,
};

function stateBalance(result: ReturnType<typeof calculateReturn>): number {
  return result.state.refundCents - result.state.amountOwedCents;
}

function lossReturn(taxYear: TaxYear, filingStatus: FilingStatus, distribution: number, extraLoss: number): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode: "cents",
    state: "none",
    scheduleCNetProfitCents: -(distribution + extraLoss),
    ...(distribution > 0
      ? {
          form1099Rs: [
            {
              id: "r1",
              payer: "Plan",
              box1GrossDistributionCents: distribution,
              box2aTaxableAmountCents: distribution,
              box7DistributionCode: "1",
              iraSepSimple: false,
            },
          ],
        }
      : {}),
  };
}

describe("negative prior-year AGI carryforward", () => {
  it("keeps a loss-year AGI on the export, parse, import, summary, and 100% safe harbor", () => {
    const prior = lossReturn(2024, "single", 1_000_000, 7_000_000);
    const result = calculateReturn(prior);
    expect(result.invariants).toEqual([]);
    expect(result.federal.agiCents).toBe(-7_000_000);
    expect(result.federal.totalTaxCents).toBeGreaterThan(0);

    const exported = buildCarryforwardExport(result);
    const server = parsePriorYearCarryforward(exported.json);
    const browser = parseCarryforwardPayload(JSON.parse(exported.json));
    expect(server.carryforward.priorYearAgiCents).toBe(result.federal.agiCents);
    expect(browser.carryforward).toEqual(server.carryforward);
    expect(carryforwardFromResult(result)).toEqual(buildCarryforwardFromReturn(result));
    expect(server.safeHarbor.highIncomeThresholdApplies).toBe(false);
    expect(server.safeHarbor.requiredAnnualPaymentCents).toBe(result.federal.totalTaxCents);

    const imported = importCarryforwardJson({ taxYear: 2025, filingStatus: "single", state: "none", roundingMode: "cents" }, exported.json);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.summary).toContain(formatUsd(result.federal.agiCents));
    expect(imported.nextInput.form2210?.priorYearAgiCents).toBe(result.federal.agiCents);
    expect(imported.nextInput.form2210?.priorYearTaxCents).toBe(result.federal.totalTaxCents);
    const next = calculateReturn(imported.nextInput);
    expect(next.federal.form2210?.priorYearAgiCents).toBe(result.federal.agiCents);
    expect(next.federal.form2210?.priorYearSafeHarborPercent).toBe(100);
    expect(next.federal.form2210?.priorYearThresholdCents).toBe(result.federal.totalTaxCents);
  });

  it("Property: negative AGI round-trips at 100% and an AGI just over the threshold does not", () => {
    runProperty({
      name: "negative agi carryforward safe harbor",
      runs: 40,
      baseSeed: 0xa91_0001,
      generate: (rng: SeededRng) => ({
        taxYear: 2025 as const,
        filingStatus: rng.pick(FILING_STATUSES),
        distribution: rng.bool(0.75) ? rng.cents(500, 30_000, false) : 0,
        extraLoss: rng.cents(1, 80_000, false),
      }),
      check: ({ taxYear, filingStatus, distribution, extraLoss }) => {
        const result = calculateReturn(lossReturn(taxYear, filingStatus, distribution, extraLoss));
        expect(result.federal.agiCents).toBeLessThan(0);
        expect(result.invariants).toEqual([]);
        const exported = buildCarryforwardExport(result);
        const parsed = parsePriorYearCarryforward(exported.json);
        const ui = parseCarryforwardPayload(JSON.parse(exported.json));
        expect(parsed.carryforward.priorYearAgiCents).toBe(result.federal.agiCents);
        expect(ui.carryforward.priorYearAgiCents).toBe(result.federal.agiCents);
        expect(carryforwardFromResult(result).priorYearAgiCents).toBe(result.federal.agiCents);
        expect(parsed.safeHarbor.highIncomeThresholdApplies).toBe(false);
        expect(parsed.safeHarbor.requiredAnnualPaymentCents).toBe(parsed.carryforward.priorYearFederalTaxCents);

        const imported = importCarryforwardJson({ taxYear: 2026, filingStatus, state: "none", roundingMode: "cents" }, exported.json);
        expect(imported.ok).toBe(true);
        if (!imported.ok) return;
        expect(imported.summary).toContain(formatUsd(result.federal.agiCents));
        expect(imported.summary.includes("no non-zero carryforward balances")).toBe(false);
        expect(imported.nextInput.form2210?.priorYearAgiCents).toBe(result.federal.agiCents);
        expect(TaxReturnInputSchema.safeParse(imported.nextInput).success).toBe(true);
        const next = calculateReturn(imported.nextInput);
        expect(next.federal.form2210?.priorYearSafeHarborPercent).toBe(100);
        expect(next.federal.form2210?.priorYearAgiCents).toBe(result.federal.agiCents);

        const high = computeSafeHarbor(
          parsed.carryforward.priorYearFederalTaxCents ?? Number.NaN,
          parsed.safeHarbor.highIncomeThresholdCents + 1,
          filingStatus,
        );
        expect(high.highIncomeThresholdApplies).toBe(true);
        if ((parsed.carryforward.priorYearFederalTaxCents ?? 0) > 0) {
          expect(high.requiredAnnualPaymentCents).toBeGreaterThan(parsed.safeHarbor.requiredAnnualPaymentCents);
        }

        const fromSummary = parsePriorYearCarryforward({
          schemaVersion: 1,
          federal: {
            agiCents: result.federal.agiCents,
            totalTaxCents: result.federal.totalTaxCents,
            scheduleD: { shortTermCapitalLossCarryforwardCents: 0, longTermCapitalLossCarryforwardCents: 0 },
          },
        });
        expect(fromSummary.carryforward.priorYearAgiCents).toBe(result.federal.agiCents);
        expect(
          parseCarryforwardPayload({
            schemaVersion: 1,
            priorYearAgiCents: result.federal.agiCents,
            priorYearFederalTaxCents: result.federal.totalTaxCents,
          }).carryforward.priorYearAgiCents,
        ).toBe(result.federal.agiCents);
      },
    });
  });

  it("applies a negative AGI with zero prior tax and still ignores a zero AGI", () => {
    const base: TaxReturnInputDraft = { taxYear: 2026, filingStatus: "mfs", state: "none", roundingMode: "cents" };
    const negative = importCarryforwardJson(
      base,
      JSON.stringify({ schemaVersion: 1, priorYearAgiCents: -250_00, priorYearFederalTaxCents: 0 }),
    );
    expect(negative.ok).toBe(true);
    if (!negative.ok) return;
    expect(negative.nextInput.form2210).toEqual({ priorYearTaxCents: 0, priorYearAgiCents: -250_00 });
    expect(negative.summary).toContain(formatUsd(-250_00));
    expect(calculateReturn(negative.nextInput).federal.form2210?.priorYearSafeHarborPercent).toBe(100);

    const zero = importCarryforwardJson(base, JSON.stringify({ schemaVersion: 1, priorYearAgiCents: 0, priorYearFederalTaxCents: 0 }));
    expect(zero.ok).toBe(true);
    if (!zero.ok) return;
    expect(zero.nextInput.form2210).toBeUndefined();
    expect(zero.summary).toContain("no non-zero carryforward balances");
    expect(() => parsePriorYearCarryforward({ schemaVersion: 1, priorYearAgiCents: -1.5 })).toThrow(CarryforwardImportError);
    expect(importCarryforwardJson(base, JSON.stringify({ schemaVersion: 1, priorYearAgiCents: -1.5 })).ok).toBe(false);
  });
});

describe("age 65 flags for 2022-2024", () => {
  it("Property: pre-2025 age 65 flags raise the additional standard deduction", () => {
    const seen = { primary: 0, spouse: 0 };
    runProperty({
      name: "pre-2025 age 65 additional standard deduction",
      runs: 36,
      baseSeed: 0xa65_2022,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(PRE_OBBB_YEARS),
        filingStatus: rng.pick(FILING_STATUSES),
        primary: rng.bool(),
        spouse: rng.bool(),
        wages: rng.cents(20_000, 90_000, false),
      }),
      check: ({ taxYear, filingStatus, primary, spouse, wages }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          roundingMode: "cents",
          state: "none",
          itemizedDeductionsCents: 0,
          spouseItemizes: false,
          w2s: [{ id: "w", owner: "primary", employer: "Co", box1WagesCents: wages, box2FedWithheldCents: 0 }],
          obbbDeductions: EMPTY_OBBB,
        };
        const aged: TaxReturnInputDraft = {
          ...base,
          obbbDeductions: { ...EMPTY_OBBB, primaryAge65OrOlder: primary, spouseAge65OrOlder: spouse },
        };
        if (primary) seen.primary += 1;
        if (filingStatus === "mfj" && spouse) seen.spouse += 1;

        const plain = calculateReturn({ ...base, obbbDeductions: undefined });
        const result = calculateReturn(aged);
        const statutoryPerPerson: Record<2022 | 2023 | 2024, { unmarried: number; married: number }> = {
          2022: { unmarried: 175_000, married: 140_000 },
          2023: { unmarried: 185_000, married: 150_000 },
          2024: { unmarried: 195_000, married: 155_000 },
        };
        const perPerson =
          filingStatus === "mfj" || filingStatus === "mfs" ? statutoryPerPerson[taxYear].married : statutoryPerPerson[taxYear].unmarried;
        const count = (primary ? 1 : 0) + (filingStatus === "mfj" && spouse ? 1 : 0);
        const expected = count * perPerson;
        expect(result.federal.obbbDeductionsCents).toBe(0);
        expect(result.federal.deductionCents - plain.federal.deductionCents).toBe(expected);
        expect(TaxReturnInputSchema.safeParse(aged).success).toBe(true);
      },
    });
    expect(seen.primary).toBeGreaterThan(0);
    expect(seen.spouse).toBeGreaterThan(0);
  });
});

type FormKind = "r" | "nec" | "misc";

function withForm(kind: FormKind, input: TaxReturnInputDraft, state: string | undefined, stateWithheldCents: number): TaxReturnInputDraft {
  const stateFields = state === undefined ? {} : { state, stateWithheldCents };
  if (kind === "r") {
    return {
      ...input,
      form1099Rs: [
        ...(input.form1099Rs ?? []),
        {
          id: "1099r-1",
          payer: "Plan",
          box1GrossDistributionCents: 0,
          box2bTaxableAmountNotDetermined: false,
          box4FedWithheldCents: 0,
          box7DistributionCode: "7",
          iraSepSimple: false,
          isRothConversion: false,
          earlyDistributionException: false,
          ...stateFields,
        },
      ],
    };
  }
  if (kind === "nec") {
    return {
      ...input,
      form1099Necs: [
        ...(input.form1099Necs ?? []),
        {
          id: "1099nec-1",
          payer: "Client",
          owner: "primary",
          box1NonemployeeCompensationCents: 0,
          box4FedWithheldCents: 0,
          ...stateFields,
        },
      ],
    };
  }
  return {
    ...input,
    form1099Miscs: [
      ...(input.form1099Miscs ?? []),
      {
        id: "1099misc-1",
        payer: "Payer",
        box1RentsCents: 0,
        box2RoyaltiesCents: 0,
        box3OtherIncomeCents: 0,
        box4FedWithheldCents: 0,
        box8SubstitutePaymentsCents: 0,
        subjectToSeTax: false,
        ...stateFields,
      },
    ],
  };
}

describe("1099 state withholding", () => {
  it("Property: 1099 state withholding changes the NC refund or amount owed only for the resident state", () => {
    runProperty({
      name: "1099 state withholding edits",
      runs: 36,
      baseSeed: 0x1099_5a1e,
      generate: (rng: SeededRng) => ({
        taxYear: rng.pick(TAX_YEARS),
        kind: rng.pick(["r", "nec", "misc"] as const),
        wages: rng.cents(30_000, 140_000, false),
        withheld: rng.cents(1, 4_000, false),
        w2Withheld: rng.cents(0, 3_000, false),
      }),
      check: ({ taxYear, kind, wages, withheld, w2Withheld }) => {
        const base: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "single",
          roundingMode: "cents",
          state: "NC",
          w2s: [
            {
              id: "w",
              owner: "primary",
              employer: "Co",
              box1WagesCents: wages,
              box2FedWithheldCents: 0,
              state: "NC",
              box16StateWagesCents: wages,
              box17StateWithheldCents: w2Withheld,
            },
          ],
        };
        const otherState = withForm(kind, base, "CA", withheld);
        const matched = withForm(kind, base, "NC", withheld);
        expect(TaxReturnInputSchema.safeParse(matched).success).toBe(true);

        const before = calculateReturn(otherState);
        const after = calculateReturn(matched);
        expect(after.state.withholdingCents - before.state.withholdingCents).toBe(withheld);
        expect(stateBalance(after) - stateBalance(before)).toBe(withheld);

        const cleared = withForm(kind, base, undefined, 0);
        const clearedResult = calculateReturn(cleared);
        expect(clearedResult.state.withholdingCents).toBe(before.state.withholdingCents);
        expect(stateBalance(clearedResult)).toBe(stateBalance(before));
      },
    });
  });

  it("sums NC state tax withheld across 1099-R, 1099-NEC, and 1099-MISC", () => {
    let input: TaxReturnInputDraft = {
      taxYear: 2024,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NC",
      w2s: [
        {
          id: "w",
          owner: "primary",
          employer: "Co",
          box1WagesCents: 60_000_00,
          box2FedWithheldCents: 4_000_00,
          state: "NC",
          box16StateWagesCents: 60_000_00,
          box17StateWithheldCents: 2_000_00,
        },
      ],
    };
    input = withForm("misc", withForm("nec", withForm("r", input, "NC", 25_000), "NC", 10_000), "NC", 5_000);
    const before = calculateReturn({
      ...input,
      form1099Rs: input.form1099Rs?.map((row) => ({ ...row, state: undefined, stateWithheldCents: undefined })),
      form1099Necs: input.form1099Necs?.map((row) => ({ ...row, state: undefined, stateWithheldCents: undefined })),
      form1099Miscs: input.form1099Miscs?.map((row) => ({ ...row, state: undefined, stateWithheldCents: undefined })),
    });
    const after = calculateReturn(input);
    expect(after.state.withholdingCents - before.state.withholdingCents).toBe(40_000);
    expect(stateBalance(after) - stateBalance(before)).toBe(40_000);
  });
});

import { describe, expect, it } from "vitest";
import type { FilingStatus, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { runProperty } from "../helpers/property-harness.js";

type CalcInput = Parameters<typeof calculateReturn>[0];

function stateWageReturn(
  state: FilingStateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  wagesCents: number,
  extra: Partial<CalcInput> = {},
): CalcInput {
  return {
    taxYear,
    filingStatus,
    state,
    roundingMode: "cents",
    w2s:
      wagesCents > 0
        ? [
            {
              id: "w1",
              owner: "primary",
              employer: "E",
              box1WagesCents: wagesCents,
              box2FedWithheldCents: 0,
              state,
              box17StateWithheldCents: 0,
            },
          ]
        : [],
    ...extra,
  };
}

describe("2026 state rate and deduction schedules", () => {
  it.each([
    ["AL", 500],
    ["AZ", 250],
    ["CO", 440],
    ["CT", 600],
    ["DC", 850],
    ["DE", 660],
    ["GA", 499],
    ["HI", 760],
    ["ID", 530],
    ["IL", 495],
    ["IN", 295],
    ["KS", 558],
    ["KY", 350],
    ["LA", 300],
    ["MA", 500],
    ["MI", 425],
    ["MN", 680],
    ["MO", 470],
    ["MS", 400],
    ["MT", 565],
    ["NC", 399],
    ["ND", 195],
    ["NE", 455],
    ["NJ", 637],
    ["NM", 490],
    ["OH", 275],
    ["OK", 450],
    ["PA", 307],
    ["OR", 875],
    ["RI", 475],
    ["SC", 521],
    ["UT", 445],
    ["VA", 575],
    ["WI", 530],
    ["WV", 458],
  ] as const)("%s applies the enacted marginal rate (%i basis points)", (state, bp) => {
    const wages = state === "CT" ? 10_000_000 : state === "RI" ? 16_000_000 : 11_000_000;
    const step = state === "OR" ? 8_000 : 100_000;
    const lower = calculateReturn(stateWageReturn(state, 2026, "single", wages)).state;
    const higher = calculateReturn(stateWageReturn(state, 2026, "single", wages + step)).state;
    const expectedTaxIncrease = ((higher.taxableIncomeCents - lower.taxableIncomeCents) * bp) / 10_000;
    expect(Math.abs(higher.totalTaxCents - lower.totalTaxCents - expectedTaxIncrease)).toBeLessThanOrEqual(1);
  });

  it.each([
    ["DC", "2", 1_500_000],
    ["HI", "SD", 800_000],
    ["IL", "10", 292_500],
    ["KY", "2", 336_000],
    ["LA", "3", 1_283_800],
    ["RI", "4", 1_120_000],
    ["RI", "6", 525_000],
    ["VA", "11", 875_000],
  ] as const)("%s applies its published single-filer amount on line %s", (state, lineNumber, amount) => {
    const result = calculateReturn(stateWageReturn(state, 2026, "single", 8_000_000)).state;
    expect(result.lines.find((line) => line.line === lineNumber)?.amountCents).toBe(amount);
  });

  it.each([
    ["single", 1_396_000],
    ["mfs", 1_228_000],
    ["hoh", 1_803_000],
    ["mfj", 2_584_000],
  ] as const)("Wisconsin applies the maximum 2026 deduction for %s at $12,000 of income", (status, deduction) => {
    const state = calculateReturn(stateWageReturn("WI", 2026, status, 1_200_000)).state;
    expect(state.lines.find((line) => line.line === "5")?.amountCents).toBe(deduction);
  });

  it.each([
    ["single", 1_570_000],
    ["mfs", 1_570_000],
    ["hoh", 2_355_000],
    ["mfj", 3_140_000],
  ] as const)("Maine applies the revised state deduction for %s", (status, deduction) => {
    const state = calculateReturn(stateWageReturn("ME", 2026, status, 8_000_000)).state;
    expect(state.lines.find((line) => line.label === "Maine standard deduction")?.amountCents).toBe(deduction);
  });

  it.each([
    ["single", 100_000_000],
    ["mfs", 75_000_000],
    ["hoh", 150_000_000],
    ["mfj", 150_000_000],
  ] as const)("Maine adds the 2%% surcharge above its %s high-income threshold", (status, threshold) => {
    const taxAt = (cents: number) => calculateReturn(stateWageReturn("ME", 2026, status, cents)).state.totalTaxCents;
    expect(taxAt(threshold) - taxAt(threshold - 100_000)).toBe(7_150);
    expect(taxAt(threshold + 100_000) - taxAt(threshold)).toBe(9_150);
  });

  it("uses Nebraska's published joint bracket base at $80,800 of taxable income", () => {
    const state = calculateReturn(stateWageReturn("NE", 2026, "mfj", 9_850_000)).state;
    expect(state.taxableIncomeCents).toBe(8_080_000);
    expect(state.lines.find((line) => line.line === "7")?.amountCents).toBe(307_466);
    expect(state.totalTaxCents).toBe(272_266);
  });

  it.each([
    ["single", 24_450_000],
    ["mfs", 18_335_000],
    ["hoh", 30_560_000],
    ["mfj", 36_670_000],
  ] as const)("Minnesota allows $5,300 per dependent through the %s phaseout threshold", (status, threshold) => {
    const exemptionAt = (wages: number) => {
      const baseInput = stateWageReturn("MN", 2026, status, wages);
      const base = calculateReturn(baseInput).state.taxableIncomeCents;
      const withDependent = calculateReturn({
        ...baseInput,
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 18, tin: "work_ssn", qualifyingChildUnder17: false }] },
      }).state.taxableIncomeCents;
      return base - withDependent;
    };
    expect(exemptionAt(threshold)).toBe(530_000);
    expect(exemptionAt(threshold + 100)).toBe(519_400);
  });

  it.each([
    ["single", 6_567_500],
    ["mfs", 5_750_000],
    ["hoh", 9_055_000],
    ["mfj", 11_500_000],
  ] as const)("North Dakota starts its 1.95%% tax at the ND-1ES %s threshold", (status, wages) => {
    const taxAt = (cents: number) => calculateReturn(stateWageReturn("ND", 2026, status, cents)).state.totalTaxCents;
    expect(taxAt(wages)).toBe(0);
    expect(taxAt(wages + 100_000)).toBe(1_950);
  });
});

describe("2026 published statutory parameters", () => {
  it("matches published 2026 Vermont, California, Maryland, and New York statutory parameters", () => {
    const vtSingle = calculateReturn(stateWageReturn("VT", 2026, "single", 10_000_000));
    expect(vtSingle.state.lines.find((l) => l.line === "4")?.amountCents).toBe(785_000);
    expect(vtSingle.state.lines.find((l) => l.line === "5")?.amountCents).toBe(540_000);
    expect(vtSingle.state.taxableIncomeCents).toBe(8_675_000);
    expect(vtSingle.state.totalTaxCents).toBe(407_613);

    const vtMfj = calculateReturn(stateWageReturn("VT", 2026, "mfj", 10_000_000));
    expect(vtMfj.state.lines.find((l) => l.line === "4")?.amountCents).toBe(1_570_000);
    expect(vtMfj.state.lines.find((l) => l.line === "5")?.amountCents).toBe(1_080_000);
    expect(vtMfj.state.totalTaxCents).toBe(246_225);

    const vtHoh = calculateReturn(stateWageReturn("VT", 2026, "hoh", 10_000_000));
    expect(vtHoh.state.lines.find((l) => l.line === "4")?.amountCents).toBe(1_180_000);
    expect(vtHoh.state.totalTaxCents).toBe(325_480);

    const vtSenior = calculateReturn(stateWageReturn("VT", 2026, "single", 10_000_000, { obbbDeductions: { primaryAge65OrOlder: true } }));
    expect(vtSenior.state.lines.find((l) => l.line === "4")?.amountCents).toBe(915_000);

    const caSingle = calculateReturn(stateWageReturn("CA", 2026, "single", 10_000_000));
    expect(caSingle.state.lines.find((l) => l.line === "18")?.amountCents).toBe(590_000);
    expect(caSingle.state.lines.find((l) => l.line === "32")?.amountCents).toBe(15_800);
    expect(caSingle.state.totalTaxCents).toBe(491_100);

    const caMfjDep = calculateReturn(
      stateWageReturn("CA", 2026, "mfj", 10_000_000, {
        federalDependentCredits: { primaryTin: "work_ssn", dependents: [{ age: 8, tin: "work_ssn", qualifyingChildUnder17: true }] },
      }),
    );
    expect(caMfjDep.state.lines.find((l) => l.line === "18")?.amountCents).toBe(1_180_000);
    expect(caMfjDep.state.lines.find((l) => l.line === "32")?.amountCents).toBe(80_700);

    const caAtPhaseout = calculateReturn(stateWageReturn("CA", 2026, "single", 26_077_800));
    const caPastPhaseout = calculateReturn(stateWageReturn("CA", 2026, "single", 26_327_900));
    expect(caAtPhaseout.state.lines.find((l) => l.line === "32")?.amountCents).toBe(15_800);
    expect(caPastPhaseout.state.lines.find((l) => l.line === "32")?.amountCents).toBe(14_600);

    const mdSingle = calculateReturn(stateWageReturn("MD", 2026, "single", 10_000_000));
    expect(mdSingle.state.lines.find((l) => l.line === "17")?.amountCents).toBe(340_000);
    expect(mdSingle.state.totalTaxCents).toBe(438_500);

    const mdMfj = calculateReturn(stateWageReturn("MD", 2026, "mfj", 10_000_000));
    expect(mdMfj.state.lines.find((l) => l.line === "17")?.amountCents).toBe(685_000);
    expect(mdMfj.state.totalTaxCents).toBe(406_900);

    const nySingle50k = calculateReturn(stateWageReturn("NY", 2026, "single", 5_000_000));
    expect(nySingle50k.state.lines.find((l) => l.line === "34")?.amountCents).toBe(800_000);
    expect(nySingle50k.state.totalTaxCents).toBe(210_500);

    const nySingle50k2025 = calculateReturn(stateWageReturn("NY", 2025, "single", 5_000_000));
    expect(nySingle50k2025.state.totalTaxCents - nySingle50k.state.totalTaxCents).toBe(4_200);
  });
});

describe("Iowa low-income exemption and alternate tax (Iowa Code § 422.5(3) & (3B))", () => {
  it("applies exact literal-cent exemptions and alternate tax across 2022–2026", () => {
    const ia2022SingleAt = calculateReturn(
      stateWageReturn("IA", 2022, "single", 2_400_000, { obbbDeductions: { primaryAge65OrOlder: true } }),
    );
    expect(ia2022SingleAt.state.lines.find((l) => l.line === "4")?.amountCents).toBe(0);
    expect(ia2022SingleAt.state.totalTaxCents).toBe(0);

    const ia2022SingleAbove = calculateReturn(
      stateWageReturn("IA", 2022, "single", 2_410_000, { obbbDeductions: { primaryAge65OrOlder: true } }),
    );
    expect(ia2022SingleAbove.state.lines.find((l) => l.line === "4")?.amountCents).toBe(10_000);
    expect(ia2022SingleAbove.state.totalTaxCents).toBe(4_000);

    const ia2024HohAt = calculateReturn(stateWageReturn("IA", 2024, "hoh", 3_200_000, { obbbDeductions: { primaryAge65OrOlder: true } }));
    expect(ia2024HohAt.state.lines.find((l) => l.line === "4")?.amountCents).toBe(0);
    expect(ia2024HohAt.state.totalTaxCents).toBe(0);

    const ia2024HohAbove = calculateReturn(
      stateWageReturn("IA", 2024, "hoh", 3_400_000, { obbbDeductions: { primaryAge65OrOlder: true } }),
    );
    expect(ia2024HohAbove.state.lines.find((l) => l.line === "4")?.amountCents).toBe(11_400);
    expect(ia2024HohAbove.state.totalTaxCents).toBe(1_400);

    const ia2025HohAt = calculateReturn(stateWageReturn("IA", 2025, "hoh", 3_200_000, { obbbDeductions: { primaryAge65OrOlder: true } }));
    expect(ia2025HohAt.state.lines.find((l) => l.line === "4")?.amountCents).toBe(0);

    const ia2025HohAbove = calculateReturn(
      stateWageReturn("IA", 2025, "hoh", 3_300_000, { obbbDeductions: { primaryAge65OrOlder: true } }),
    );
    expect(ia2025HohAbove.state.lines.find((l) => l.line === "4")?.amountCents).toBe(4_300);
    expect(ia2025HohAbove.state.totalTaxCents).toBe(0);

    const iaMfs = calculateReturn(stateWageReturn("IA", 2025, "mfs", 3_000_000));
    expect(iaMfs.warnings.some((w) => w.code === "IA_MFS_ALTERNATE_TAX_COMBINED_INCOME")).toBe(true);
    expect(iaMfs.invariants).toEqual([]);
  });

  it("enforces zero tax at or below threshold and continuous monotonic phase-in above threshold across 2022–2026", () => {
    const altRates: Record<TaxYear, number> = { 2022: 0.0853, 2023: 0.06, 2024: 0.057, 2025: 0.043, 2026: 0.043 };
    runProperty({
      name: "IA low-income exemption and alternate tax continuity",
      runs: 90,
      baseSeed: 0x1a_4225,
      generate: (rng) => ({
        taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        filingStatus: rng.pick(["single", "mfj", "hoh"] as const),
        isSenior: rng.bool(),
        extraCents: rng.int(1, 400_000),
      }),
      check: ({ taxYear, filingStatus, isSenior, extraCents }) => {
        const thresholdCents = filingStatus === "single" ? (isSenior ? 2_400_000 : 900_000) : isSenior ? 3_200_000 : 1_350_000;
        const seniorExtra: Partial<CalcInput> = isSenior ? { obbbDeductions: { primaryAge65OrOlder: true } } : {};
        const preCreditTax = (wagesCents: number) =>
          calculateReturn(stateWageReturn("IA", taxYear, filingStatus, wagesCents, seniorExtra)).state.lines.find((l) => l.line === "4")
            ?.amountCents ?? -1;

        const atThreshold = preCreditTax(thresholdCents);
        const oneDollarAbove = preCreditTax(thresholdCents + 100);
        const probe = preCreditTax(thresholdCents + extraCents);
        const higher = preCreditTax(thresholdCents + extraCents + 100_000);

        expect(atThreshold).toBe(0);
        expect(oneDollarAbove).toBeGreaterThanOrEqual(0);
        expect(oneDollarAbove).toBeLessThanOrEqual(filingStatus === "single" ? 100 : Math.ceil(100 * altRates[taxYear]));
        expect(probe).toBeLessThanOrEqual(filingStatus === "single" ? extraCents : Math.round(extraCents * altRates[taxYear]));
        expect(probe).toBeGreaterThanOrEqual(atThreshold);
        expect(higher).toBeGreaterThanOrEqual(probe);
      },
    });
  });

  it("includes federally taxable Social Security in IA low-income threshold base and applies IA 126 proration after worldwide low-income/alt-tax", () => {
    const withSs = calculateReturn(
      stateWageReturn("IA", 2024, "single", 2_300_000, {
        obbbDeductions: { primaryAge65OrOlder: true },
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_000_000 }],
      }),
    );
    expect(withSs.federal.socialSecurityTaxableCents).toBeGreaterThan(0);
    expect(withSs.federal.agiCents).toBeGreaterThan(2_400_000);
    const line4WithSs = withSs.state.lines.find((l) => l.line === "4")?.amountCents ?? 0;
    expect(line4WithSs).toBeGreaterThan(0);
    expect(withSs.invariants).toEqual([]);

    const nrBelowThreshold = calculateReturn({
      ...stateWageReturn("IA", 2025, "single", 850_000),
      partYearStates: [
        { state: "MN", residency: "full_year" },
        { state: "IA", residency: "nonresident", stateSourceIncomeCents: 425_000 },
      ],
    });
    const iaNrRow = nrBelowThreshold.stateReturns!.find((r) => r.code === "IA")!;
    expect(iaNrRow.totalTaxCents).toBe(0);
    expect(nrBelowThreshold.invariants).toEqual([]);
  });
});

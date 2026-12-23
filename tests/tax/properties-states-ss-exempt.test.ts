import { describe, expect, it } from "vitest";
import type { FilingStatus, RoundingMode, StateCode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { SeededRng } from "../helpers/property-harness.js";

const EXACT_EQUALITY_EXEMPT_STATES: readonly StateCode[] = [
  "AZ",
  "DC",
  "IA",
  "ID",
  "IL",
  "KY",
  "MA",
  "MD",
  "MS",
  "ND",
  "NY",
  "OH",
  "PA",
  "SC",
  "VA",
];

const FED_TAX_OR_AGI_COUPLED_STATES: readonly StateCode[] = ["AL", "AR", "LA", "OR"];

const ALL_YEARS: readonly TaxYear[] = [2022, 2023, 2024, 2025, 2026];
const POST_REFORM_YEARS: readonly TaxYear[] = [2024, 2025, 2026];
const STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh", "mfs"];
const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function makeReturnInput(
  state: StateCode,
  taxYear: TaxYear,
  filingStatus: FilingStatus,
  roundingMode: RoundingMode,
  wagesCents: number,
  ssGrossCents: number,
  extra?: Partial<TaxReturnInputDraft>,
): TaxReturnInputDraft {
  return {
    taxYear,
    filingStatus,
    roundingMode,
    state,
    w2s: wagesCents > 0 ? [{ id: "w1", owner: "primary", employer: "Employer", box1WagesCents: wagesCents, box2FedWithheldCents: 0 }] : [],
    ssa1099s: ssGrossCents > 0 ? [{ box5NetBenefitsCents: ssGrossCents, box6FederalTaxWithheldCents: 0, recipient: "primary" }] : [],
    ...extra,
  };
}

describe("100% Social Security exempt states and MO/NE phase-ins", () => {
  it("leaves state taxable income and tax identically unchanged when adding SSA-1099 in independent 100%-exempt states and 2024+ NE", () => {
    const rng = new SeededRng(20261208);

    for (let i = 0; i < 100; i++) {
      const state =
        i < EXACT_EQUALITY_EXEMPT_STATES.length
          ? EXACT_EQUALITY_EXEMPT_STATES[i]!
          : rng.pick([...EXACT_EQUALITY_EXEMPT_STATES, "NE" as const]);
      const taxYear =
        state === "NE" ? rng.pick(POST_REFORM_YEARS) : state === "IA" ? rng.pick([2023, 2024, 2025, 2026] as const) : rng.pick(ALL_YEARS);
      const filingStatus = rng.pick(STATUSES);
      const roundingMode = rng.pick(MODES);
      const allowSub = roundingMode === "cents";
      const wagesCents = rng.cents(40_000, 60_000, allowSub);
      const ssGrossCents = rng.cents(5_000, 35_000, allowSub);

      const base = calculateReturn(makeReturnInput(state, taxYear, filingStatus, roundingMode, wagesCents, 0));
      const withSs = calculateReturn(makeReturnInput(state, taxYear, filingStatus, roundingMode, wagesCents, ssGrossCents));

      expect(withSs.federal.socialSecurityTaxableCents ?? 0).toBeGreaterThan(0);
      expect(withSs.state!.taxableIncomeCents).toBe(base.state!.taxableIncomeCents);
      expect(withSs.state!.totalTaxCents).toBe(base.state!.totalTaxCents);
    }
  });

  it("keeps state taxable income and tax non-increasing in federal-tax-coupled exempt states and 2024+ MO (age 62+), and exact when MO federal tax deduction is 0%", () => {
    const rng = new SeededRng(20261211);

    for (let i = 0; i < 40; i++) {
      const state = rng.pick([...FED_TAX_OR_AGI_COUPLED_STATES, "MO" as const]);
      const taxYear = state === "MO" ? rng.pick(POST_REFORM_YEARS) : rng.pick(ALL_YEARS);
      const filingStatus = rng.pick(STATUSES);
      const roundingMode = rng.pick(MODES);
      const allowSub = roundingMode === "cents";
      const wagesCents = rng.cents(40_000, 60_000, allowSub);
      const ssGrossCents = rng.cents(5_000, 35_000, allowSub);
      const extra: Partial<TaxReturnInputDraft> = state === "MO" ? { primaryAge: 65 } : {};

      const base = calculateReturn(makeReturnInput(state, taxYear, filingStatus, roundingMode, wagesCents, 0, extra));
      const withSs = calculateReturn(makeReturnInput(state, taxYear, filingStatus, roundingMode, wagesCents, ssGrossCents, extra));

      expect(withSs.federal.socialSecurityTaxableCents ?? 0).toBeGreaterThan(0);
      if (state === "MO") {
        const fedDedDelta =
          (withSs.state!.lines.find((l) => l.line === "13")?.amountCents ?? 0) -
          (base.state!.lines.find((l) => l.line === "13")?.amountCents ?? 0);
        expect(withSs.state!.taxableIncomeCents - base.state!.taxableIncomeCents).toBe(-fedDedDelta);
      } else {
        expect(withSs.state!.taxableIncomeCents).toBeLessThanOrEqual(base.state!.taxableIncomeCents);
        expect(withSs.state!.totalTaxCents).toBeLessThanOrEqual(base.state!.totalTaxCents);
      }
    }

    const moBase = calculateReturn(makeReturnInput("MO", 2024, "single", "cents", 130_000_00, 0, { primaryAge: 65 }));
    const moWithSs = calculateReturn(makeReturnInput("MO", 2024, "single", "cents", 130_000_00, 20_000_00, { primaryAge: 65 }));
    expect(moWithSs.state!.taxableIncomeCents).toBe(moBase.state!.taxableIncomeCents);
    expect(moWithSs.state!.totalTaxCents).toBe(moBase.state!.totalTaxCents);
  });

  it("enforces Nebraska 2023 ($49,310 / $66,510) and 2022 ($45,790 / $61,760) exact AGI thresholds with hardcoded oracles", () => {
    const ne2023SingleAt = calculateReturn(makeReturnInput("NE", 2023, "single", "cents", 40_810_00, 10_000_00));
    expect(ne2023SingleAt.federal.agiCents).toBe(4_931_000);
    expect(ne2023SingleAt.federal.socialSecurityTaxableCents).toBe(850_000);
    expect(ne2023SingleAt.state!.taxableIncomeCents).toBe(3_291_000);

    const ne2023SingleOver = calculateReturn(makeReturnInput("NE", 2023, "single", "cents", 40_811_00, 10_000_00));
    expect(ne2023SingleOver.federal.agiCents).toBe(4_931_100);
    expect(ne2023SingleOver.state!.taxableIncomeCents).toBe(3_631_100);

    const ne2023MfjAt = calculateReturn(makeReturnInput("NE", 2023, "mfj", "cents", 58_010_00, 10_000_00));
    expect(ne2023MfjAt.federal.agiCents).toBe(6_651_000);
    expect(ne2023MfjAt.state!.taxableIncomeCents).toBe(4_221_000);

    const ne2023MfjOver = calculateReturn(makeReturnInput("NE", 2023, "mfj", "cents", 58_011_00, 10_000_00));
    expect(ne2023MfjOver.federal.agiCents).toBe(6_651_100);
    expect(ne2023MfjOver.state!.taxableIncomeCents).toBe(4_561_100);

    const ne2022SingleAt = calculateReturn(makeReturnInput("NE", 2022, "single", "cents", 37_290_00, 10_000_00));
    expect(ne2022SingleAt.federal.agiCents).toBe(4_579_000);
    expect(ne2022SingleAt.state!.taxableIncomeCents).toBe(2_994_000);

    const ne2022SingleOver = calculateReturn(makeReturnInput("NE", 2022, "single", "cents", 37_291_00, 10_000_00));
    expect(ne2022SingleOver.federal.agiCents).toBe(4_579_100);
    expect(ne2022SingleOver.state!.taxableIncomeCents).toBe(3_504_100);
  });

  it("uses Missouri AGI (after Treasury subtraction) for 2022-2023 $85k/$100k phaseout and enforces age-62+ eligibility in all years", () => {
    const withTreasury = calculateReturn(
      makeReturnInput("MO", 2023, "single", "cents", 74_000_00, 10_000_00, {
        primaryAge: 62,
        form1099Ints: [
          {
            id: "int-1",
            payer: "TreasuryDirect",
            box1InterestCents: 0,
            box3UsTreasuryInterestCents: 10_000_00,
            box4FedWithheldCents: 0,
            box8TaxExemptInterestCents: 0,
          },
        ],
      }),
    );
    expect(withTreasury.federal.agiCents).toBe(9_250_000);
    expect(withTreasury.federal.socialSecurityTaxableCents).toBe(850_000);

    const withoutTreasury = calculateReturn(makeReturnInput("MO", 2023, "single", "cents", 84_000_00, 10_000_00, { primaryAge: 62 }));
    expect(withoutTreasury.federal.agiCents).toBe(9_250_000);

    expect(withoutTreasury.state!.taxableIncomeCents - withTreasury.state!.taxableIncomeCents).toBe(1_750_000);
    expect(withTreasury.state!.warnings.some((w) => w.code === "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK")).toBe(false);

    const mo2024Under62 = calculateReturn(makeReturnInput("MO", 2024, "single", "cents", 50_000_00, 10_000_00, { primaryAge: 58 }));
    const mo2024Under62Base = calculateReturn(makeReturnInput("MO", 2024, "single", "cents", 50_000_00, 0, { primaryAge: 58 }));
    const fedDedDeltaUnder62 =
      mo2024Under62.state!.lines.find((l) => l.line === "13")!.amountCents -
      mo2024Under62Base.state!.lines.find((l) => l.line === "13")!.amountCents;
    expect(mo2024Under62.state!.taxableIncomeCents - mo2024Under62Base.state!.taxableIncomeCents).toBe(850_000 - fedDedDeltaUnder62);
    expect(mo2024Under62.state!.warnings.some((w) => w.code === "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK")).toBe(true);

    const mo2024MixedSpouses = calculateReturn(
      makeReturnInput("MO", 2024, "mfj", "cents", 70_000_00, 0, {
        primaryAge: 65,
        spouseAge: 58,
        ssa1099s: [
          { box5NetBenefitsCents: 20_000_00, box6FederalTaxWithheldCents: 0, recipient: "primary" },
          { box5NetBenefitsCents: 10_000_00, box6FederalTaxWithheldCents: 0, recipient: "spouse" },
        ],
      }),
    );
    const mo2024MixedBase = calculateReturn(makeReturnInput("MO", 2024, "mfj", "cents", 70_000_00, 0, { primaryAge: 65, spouseAge: 58 }));
    expect(mo2024MixedSpouses.federal.socialSecurityTaxableCents).toBe(2_550_000);
    const fedDedDeltaMixed =
      mo2024MixedSpouses.state!.lines.find((l) => l.line === "13")!.amountCents -
      mo2024MixedBase.state!.lines.find((l) => l.line === "13")!.amountCents;
    expect(mo2024MixedSpouses.state!.taxableIncomeCents - mo2024MixedBase.state!.taxableIncomeCents).toBe(850_000 - fedDedDeltaMixed);
    expect(mo2024MixedSpouses.state!.warnings.some((w) => w.code === "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK")).toBe(true);

    const mo2024OmittedRecipient = calculateReturn(
      makeReturnInput("MO", 2024, "mfj", "cents", 70_000_00, 0, {
        primaryAge: 65,
        spouseAge: 58,
        ssa1099s: [{ box5NetBenefitsCents: 10_000_00, box6FederalTaxWithheldCents: 0 }],
      }),
    );
    const omittedWarning = mo2024OmittedRecipient.state!.warnings.find((w) => w.code === "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK");
    expect(omittedWarning?.message).toContain("recipient attribution");

    const mo2024Age65Flag = calculateReturn(
      makeReturnInput("MO", 2024, "single", "cents", 130_000_00, 20_000_00, { obbbDeductions: { primaryAge65OrOlder: true } }),
    );
    const mo2024Age65FlagBase = calculateReturn(
      makeReturnInput("MO", 2024, "single", "cents", 130_000_00, 0, { obbbDeductions: { primaryAge65OrOlder: true } }),
    );
    expect(mo2024Age65Flag.state!.taxableIncomeCents).toBe(mo2024Age65FlagBase.state!.taxableIncomeCents);
    expect(mo2024Age65Flag.state!.warnings.some((w) => w.code === "MO_SOCIAL_SECURITY_AGE_OR_DISABILITY_CHECK")).toBe(false);
  });

  it("wires gross Social Security into Arkansas Low-Income Table gating and suppresses missing-SSA warning when SSA-1099 is provided", () => {
    const noSs = calculateReturn(makeReturnInput("AR", 2024, "single", "cents", 14_000_00, 0));
    expect(noSs.state!.warnings.some((w) => w.code === "AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW")).toBe(true);

    const lowSs = calculateReturn(makeReturnInput("AR", 2024, "single", "cents", 14_000_00, 2_000_00));
    expect(lowSs.federal.socialSecurityTaxableCents ?? 0).toBe(0);
    expect(lowSs.state!.taxableIncomeCents).toBe(noSs.state!.taxableIncomeCents);
    expect(lowSs.state!.totalTaxCents).toBe(noSs.state!.totalTaxCents);
    expect(lowSs.state!.warnings.some((w) => w.code === "AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW")).toBe(false);

    const highSs = calculateReturn(makeReturnInput("AR", 2024, "single", "cents", 14_000_00, 12_000_00));
    expect(highSs.federal.socialSecurityTaxableCents ?? 0).toBe(0);
    expect(highSs.state!.taxableIncomeCents).toBe(noSs.state!.taxableIncomeCents);
    expect(highSs.state!.totalTaxCents).toBeGreaterThan(noSs.state!.totalTaxCents);
    expect(highSs.state!.warnings.some((w) => w.code === "AR_LOW_INCOME_TABLE_ALL_SOURCES_REVIEW")).toBe(false);
  });
});

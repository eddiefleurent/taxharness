import { describe, expect, it } from "vitest";
import { MD_502_FIELDS, mapMd502Fields } from "../../src/export/states/co-az-md-in-field-maps.js";
import type { FilingStatus, TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { mdFrederickRateMillionths } from "../../src/tax/states/jurisdictions/md-local-rates.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (n: number): number => Math.round(n * 100);
const num = (value: string | undefined): number => Number(String(value ?? "0").replace(/,/g, ""));

function mdMultiStateDraft(
  filingStatus: FilingStatus,
  totalWagesDollars: number,
  otherState: "NY" | "CA",
  otherShare: number,
  overrides: Partial<TaxReturnInputDraft> = {},
): TaxReturnInputDraft {
  const otherWages = d(totalWagesDollars * otherShare);
  const mdWages = d(totalWagesDollars) - otherWages;
  return {
    taxYear: 2025,
    filingStatus,
    roundingMode: "wholeDollar",
    state: "MD",
    mdCounty: "Montgomery",
    w2s: [
      {
        id: "w-other",
        owner: "primary",
        employer: "OutOfState",
        state: otherState,
        box1WagesCents: otherWages,
        box2FedWithheldCents: 0,
        box17StateWithheldCents: 0,
      },
      ...(mdWages > 0
        ? [
            {
              id: "w-md",
              owner: "primary" as const,
              employer: "MdEmployer",
              state: "MD" as const,
              box1WagesCents: mdWages,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: 0,
            },
          ]
        : []),
    ],
    partYearStates: [
      { state: "MD", residency: "full_year" },
      { state: otherState, residency: "nonresident", stateSourceIncomeCents: otherWages },
    ],
    ...overrides,
  };
}

function frederickMarginalCents(taxableCents: number, largeSchedule: boolean): number {
  const edges = largeSchedule ? [d(25_000), d(100_000), d(250_000)] : [d(25_000), d(50_000), d(150_000)];
  const rates = [0.0225, 0.0275, 0.0296, 0.032];
  let prev = 0;
  let total = 0;
  for (const [i, cap] of edges.entries()) {
    if (taxableCents <= prev) break;
    total += Math.round((Math.min(taxableCents, cap) - prev) * (rates[i] ?? 0.032));
    prev = cap;
  }
  if (taxableCents > prev) total += Math.round((taxableCents - prev) * (rates[edges.length] ?? 0.032));
  return total;
}

describe("Maryland Form 502CR Part A state and local OSTC split", () => {
  it("matches TY 2025 Montgomery County multi-state OSTC reductions and Form 502 PDF reconciliation", () => {
    const cases: Array<{
      label: string;
      filingStatus: FilingStatus;
      wages: number;
      otherState: "NY" | "CA";
      share: number;
      expectedExtraCreditDollars: number;
    }> = [
      {
        label: "Single $200k 100% NY",
        filingStatus: "single",
        wages: 200_000,
        otherState: "NY",
        share: 1,
        expectedExtraCreditDollars: 11_520 - (9_826 - 170),
      },
      {
        label: "Single $200k 50% CA",
        filingStatus: "single",
        wages: 200_000,
        otherState: "CA",
        share: 0.5,
        expectedExtraCreditDollars: 7_180 - (9_826 - 4_675),
      },
      {
        label: "MFJ $400k 100% NY",
        filingStatus: "mfj",
        wages: 400_000,
        otherState: "NY",
        share: 1,
        expectedExtraCreditDollars: 26_300 - (20_437 - 393),
      },
    ];

    for (const tc of cases) {
      const withCountyDraft = mdMultiStateDraft(tc.filingStatus, tc.wages, tc.otherState, tc.share);
      const withoutCountyDraft = mdMultiStateDraft(tc.filingStatus, tc.wages, tc.otherState, tc.share, { mdCounty: undefined });
      const withCounty = calculateReturn(withCountyDraft);
      const withoutCounty = calculateReturn(withoutCountyDraft);
      expect(withCounty.invariants, tc.label).toEqual([]);

      const mdWith = withCounty.stateReturns?.find((s) => s.code === "MD");
      const mdWithout = withoutCounty.stateReturns?.find((s) => s.code === "MD");
      if (!mdWith || !mdWithout) throw new Error(`missing MD result for ${tc.label}`);

      const extraCreditCents = mdWith.otherStateTaxCreditCents - mdWithout.otherStateTaxCreditCents;
      expect(extraCreditCents, tc.label).toBe(d(tc.expectedExtraCreditDollars));

      const line = (n: string) => mdWith.lines.find((l) => l.line === n)?.amountCents ?? 0;
      const l21 = line("21");
      const l24 = line("24");
      const l27 = line("27");
      const l28 = line("28");
      const l31 = line("31");
      const l33 = line("33");
      const l34 = line("34");

      expect(l24 + l31, tc.label).toBe(mdWith.otherStateTaxCreditCents);
      expect(l24, tc.label).toBe(Math.min(l21, mdWith.otherStateTaxCreditCents));
      expect(l27, tc.label).toBe(l21 - l24);
      expect(l31, tc.label).toBe(Math.min(l28, mdWith.otherStateTaxCreditCents - l24));
      expect(l33, tc.label).toBe(l28 - l31);
      expect(l33, tc.label).toBe(mdWith.localTaxCents);
      expect(l27 + l33, tc.label).toBe(l34);
      expect(l34, tc.label).toBe(mdWith.totalTaxCents);

      const pdf = mapMd502Fields(withCountyDraft, mdWith, withCounty).text;
      expect(num(pdf[MD_502_FIELDS.otherCredits]), tc.label).toBe(Math.round(l24 / 100));
      expect(num(pdf[MD_502_FIELDS.stateTaxAfterCredits]), tc.label).toBe(Math.round(l27 / 100));
      expect(num(pdf[MD_502_FIELDS.localTax]), tc.label).toBe(Math.round(l28 / 100));
      expect(num(pdf[MD_502_FIELDS.localOtherCredits]), tc.label).toBe(Math.round(l31 / 100));
      expect(num(pdf[MD_502_FIELDS.totalLocalCredits]), tc.label).toBe(Math.round(l31 / 100));
      expect(num(pdf[MD_502_FIELDS.localAfterCredits]), tc.label).toBe(Math.round(l33 / 100));
      expect(num(pdf[MD_502_FIELDS.totalTax]), tc.label).toBe(Math.round(mdWith.totalTaxCents / 100));
      expect(num(pdf[MD_502_FIELDS.refundableCredits]), tc.label).toBe(0);
    }
  });

  it("credits both state and county tax on part-year MD returns and reconciles Form 502 PDF", () => {
    const draft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "MD",
      mdCounty: "Montgomery",
      w2s: [
        {
          id: "w-ny",
          owner: "primary",
          employer: "NY Corp",
          state: "NY",
          box1WagesCents: d(150_000),
          box2FedWithheldCents: d(25_000),
          box17StateWithheldCents: d(10_000),
        },
        {
          id: "w-tx",
          owner: "primary",
          employer: "TX Corp",
          state: "TX",
          box1WagesCents: d(50_000),
          box2FedWithheldCents: d(8_000),
          box17StateWithheldCents: 0,
        },
      ],
      partYearStates: [
        {
          state: "MD",
          residency: "part_year",
          startDate: "2025-01-01",
          endDate: "2025-09-30",
          stateSourceIncomeCents: d(150_000),
          otherStateCredits: [{ otherState: "NY", doubleTaxedIncomeCents: d(150_000), actualOtherStateTaxPaidCents: d(9_500) }],
        },
        { state: "NY", residency: "nonresident", stateSourceIncomeCents: d(150_000) },
      ],
    };

    const result = calculateReturn(draft);
    expect(result.invariants).toEqual([]);
    const md = result.stateReturns?.find((s) => s.code === "MD");
    if (!md) throw new Error("missing part-year MD result");

    const line = (n: string) => md.lines.find((l) => l.line === n)?.amountCents ?? 0;
    const l21 = line("21");
    const l24 = line("24");
    const l27 = line("27");
    const l28 = line("28");
    const l31 = line("31");
    const l33 = line("33");
    const l34 = line("34");

    expect(md.otherStateTaxCreditCents).toBeGreaterThan(l21);
    expect(md.otherStateTaxCreditCents).toBeLessThanOrEqual(l21 + l28);
    expect(l24).toBe(l21);
    expect(l27).toBe(0);
    expect(l31).toBeGreaterThan(0);
    expect(l24 + l31).toBe(md.otherStateTaxCreditCents);
    expect(l33).toBe(l28 - l31);
    expect(l33).toBe(md.localTaxCents);
    expect(l34).toBe(md.totalTaxCents);

    const mdResidency = draft.partYearStates?.[0];
    const pdf = mapMd502Fields(draft, md, result, mdResidency).text;
    expect(num(pdf[MD_502_FIELDS.otherCredits])).toBe(Math.round(l24 / 100));
    expect(num(pdf[MD_502_FIELDS.stateTaxAfterCredits])).toBe(0);
    expect(num(pdf[MD_502_FIELDS.localTax])).toBe(Math.round(l28 / 100));
    expect(num(pdf[MD_502_FIELDS.localOtherCredits])).toBe(Math.round(l31 / 100));
    expect(num(pdf[MD_502_FIELDS.localAfterCredits])).toBe(Math.round(l33 / 100));
    expect(num(pdf[MD_502_FIELDS.totalTax])).toBe(Math.round(md.totalTaxCents / 100));
    expect(num(pdf[MD_502_FIELDS.refundableCredits])).toBe(0);
  });

  it("property: MD full-year OSTC never drives state or local tax below zero and always reconciles Form 502 PDF", () => {
    runProperty({
      name: "MD Form 502CR state/local OSTC split reconciliation",
      runs: 40,
      baseSeed: 0x502c_0001,
      generate: (rng) => {
        const totalWages = rng.int(40_000, 450_000);
        return {
          taxYear: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
          filingStatus: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
          county: rng.pick(["Montgomery", "Frederick", "Anne Arundel", "Howard", "Worcester"] as const),
          otherState: rng.pick(["NY", "CA"] as const),
          totalWages,
          otherShare: rng.pick([0.25, 0.5, 0.75, 1] as const),
        };
      },
      check: ({ taxYear, filingStatus, county, otherState, totalWages, otherShare }) => {
        const draft = mdMultiStateDraft(filingStatus, totalWages, otherState, otherShare, {
          taxYear,
          mdCounty: county,
          ...(filingStatus === "mfs" ? { spouseItemizes: false } : {}),
        });
        const res = calculateReturn(draft);
        expect(res.invariants).toEqual([]);
        const md = res.stateReturns?.find((s) => s.code === "MD");
        if (!md) throw new Error("missing MD return");
        expect(md.totalTaxCents).toBeGreaterThanOrEqual(0);
        expect(md.localTaxCents ?? 0).toBeGreaterThanOrEqual(0);
        if (md.otherStateTaxCreditCents > 0) {
          const line = (n: string) => md.lines.find((l) => l.line === n)?.amountCents ?? 0;
          const l24 = line("24");
          const l27 = line("27");
          const l31 = line("31");
          const l33 = line("33");
          const l34 = line("34");
          expect(l27).toBeGreaterThanOrEqual(0);
          expect(l33).toBeGreaterThanOrEqual(0);
          expect(l24 + l31).toBe(md.otherStateTaxCreditCents);
          expect(l27 + l33).toBe(l34);
          expect(l33).toBe(md.localTaxCents);
          expect(l34).toBe(md.totalTaxCents);
          const pdf = mapMd502Fields(draft, md, res).text;
          expect(num(pdf[MD_502_FIELDS.stateTaxAfterCredits])).toBe(Math.round(l27 / 100));
          expect(num(pdf[MD_502_FIELDS.localAfterCredits])).toBe(Math.round(l33 / 100));
          expect(num(pdf[MD_502_FIELDS.totalTax])).toBe(Math.round(md.totalTaxCents / 100));
          expect(num(pdf[MD_502_FIELDS.refundableCredits])).toBe(0);
        }
      },
    });
  });
});

describe("Frederick County single-rate cliff tiers and local credits", () => {
  it("applies exact inclusive upper bounds for Single/MFS and MFJ/HoH/QSS across TY 2024-2026, two-tier TY 2023, and flat 2.96% TY 2022", () => {
    for (const taxYear of [2024, 2025, 2026] as const) {
      expect(mdFrederickRateMillionths(d(25_000), false, taxYear)).toBe(22_500);
      expect(mdFrederickRateMillionths(d(25_000) + 1, false, taxYear)).toBe(27_500);
      expect(mdFrederickRateMillionths(d(50_000), false, taxYear)).toBe(27_500);
      expect(mdFrederickRateMillionths(d(50_000) + 1, false, taxYear)).toBe(29_600);
      expect(mdFrederickRateMillionths(d(150_000), false, taxYear)).toBe(29_600);
      expect(mdFrederickRateMillionths(d(150_000) + 1, false, taxYear)).toBe(32_000);

      expect(mdFrederickRateMillionths(d(25_000), true, taxYear)).toBe(22_500);
      expect(mdFrederickRateMillionths(d(25_000) + 1, true, taxYear)).toBe(27_500);
      expect(mdFrederickRateMillionths(d(100_000), true, taxYear)).toBe(27_500);
      expect(mdFrederickRateMillionths(d(100_000) + 1, true, taxYear)).toBe(29_600);
      expect(mdFrederickRateMillionths(d(250_000), true, taxYear)).toBe(29_600);
      expect(mdFrederickRateMillionths(d(250_000) + 1, true, taxYear)).toBe(32_000);
    }
    expect(mdFrederickRateMillionths(d(20_000), false, 2023)).toBe(27_500);
    expect(mdFrederickRateMillionths(d(50_000), false, 2023)).toBe(27_500);
    expect(mdFrederickRateMillionths(d(50_000) + 1, false, 2023)).toBe(29_600);
    expect(mdFrederickRateMillionths(d(200_000), false, 2023)).toBe(29_600);
    expect(mdFrederickRateMillionths(d(25_000), true, 2023)).toBe(27_500);
    expect(mdFrederickRateMillionths(d(100_000), true, 2023)).toBe(27_500);
    expect(mdFrederickRateMillionths(d(100_000) + 1, true, 2023)).toBe(29_600);
    expect(mdFrederickRateMillionths(d(300_000), true, 2023)).toBe(29_600);

    expect(mdFrederickRateMillionths(d(20_000), false, 2022)).toBe(29_600);
    expect(mdFrederickRateMillionths(d(300_000), true, 2022)).toBe(29_600);
  });

  it("resolves TY 2025 Frederick County underpayments vs marginal brackets for Single $75k, Single $200k, and MFJ $300k", () => {
    const runFred = (filingStatus: FilingStatus, wagesDollars: number, qualifyingSurvivingSpouse = false) => {
      const res = calculateReturn({
        taxYear: 2025,
        filingStatus,
        qualifyingSurvivingSpouse,
        roundingMode: "cents",
        state: "MD",
        mdCounty: "Frederick",
        w2s: [
          {
            id: "w1",
            owner: "primary",
            employer: "FredCo",
            state: "MD",
            box1WagesCents: d(wagesDollars),
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 0,
          },
        ],
      });
      return res.state;
    };

    const s75 = runFred("single", 75_000);
    expect(s75.localTaxCents).toBe(Math.round(s75.taxableIncomeCents * 0.0296));
    expect((s75.localTaxCents ?? 0) - frederickMarginalCents(s75.taxableIncomeCents, false)).toBe(d(230));

    const s200 = runFred("single", 200_000);
    expect(s200.localTaxCents).toBe(Math.round(s200.taxableIncomeCents * 0.032));
    expect((s200.localTaxCents ?? 0) - frederickMarginalCents(s200.taxableIncomeCents, false)).toBe(d(590));

    const mfj300 = runFred("mfj", 300_000);
    expect(mfj300.localTaxCents).toBe(Math.round(mfj300.taxableIncomeCents * 0.032));
    expect((mfj300.localTaxCents ?? 0) - frederickMarginalCents(mfj300.taxableIncomeCents, true)).toBe(d(935));

    const qss300 = runFred("mfj", 300_000, true);
    expect(qss300.localTaxCents).toBe(Math.round(qss300.taxableIncomeCents * 0.032));
  });

  it("feeds the exact statutory Frederick tier rate into Line 29 local EITC and Line 30 local poverty level credit", () => {
    const eitcDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "MD",
      mdCounty: "Frederick",
      earnedIncomeCredit: { qualifyingChildrenCount: 1 },
      federalDependentCredits: {
        dependents: [
          {
            qualifyingChildUnder17: true,
            meetsCitizenshipRequirement: true,
            eicDetails: { qualifyingForEic: true, birthYear: 2018, monthsInUs: 12 },
          },
        ],
      },
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "FredCo",
          state: "MD",
          box1WagesCents: d(40_000),
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    };
    const eitcRes = calculateReturn(eitcDraft);
    const fedEic = eitcRes.federal.earnedIncomeCreditCents ?? 0;
    expect(fedEic).toBeGreaterThan(0);
    const rateMillionths = mdFrederickRateMillionths(eitcRes.state.taxableIncomeCents, false, 2025);
    expect(rateMillionths).toBe(27_500);
    const line28 = eitcRes.state.lines.find((l) => l.line === "28")?.amountCents ?? 0;
    const line29 = eitcRes.state.lines.find((l) => l.line === "29")?.amountCents ?? 0;
    const expectedLine29 = Math.min(line28, Math.round((fedEic * rateMillionths * 10) / 1_000_000 / 100) * 100);
    expect(line29).toBe(expectedLine29);

    const povertyDraft: TaxReturnInputDraft = {
      taxYear: 2025,
      filingStatus: "single",
      roundingMode: "wholeDollar",
      state: "MD",
      mdCounty: "Frederick",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "FredCo",
          state: "MD",
          box1WagesCents: d(14_000),
          box2FedWithheldCents: 0,
          box17StateWithheldCents: 0,
        },
      ],
    };
    const povertyRes = calculateReturn(povertyDraft);
    const povLine28 = povertyRes.state.lines.find((l) => l.line === "28")?.amountCents ?? 0;
    const povLine30 = povertyRes.state.lines.find((l) => l.line === "30")?.amountCents ?? 0;
    const expectedPovRaw = Math.round((d(14_000) * 22_500) / 1_000_000 / 100) * 100;
    expect(povLine28).toBeGreaterThan(0);
    expect(povLine30).toBe(Math.min(povLine28, expectedPovRaw));
  });
});

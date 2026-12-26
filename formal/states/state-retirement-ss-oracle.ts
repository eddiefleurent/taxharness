import assert from "node:assert/strict";
import { TAX_YEARS, type RoundingMode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { bigLine, bigRational, isOracleJointSpouse, ORACLE_FILING_STATUSES, oracleFilingInput } from "./state-oracle-math.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

const NH_RATES: Partial<Record<TaxYear, bigint>> = { 2022: 5n, 2023: 4n, 2024: 3n };

function verifyNhInterestDividendsOracle(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    const rate = NH_RATES[taxYear] ?? 0n;
    const active = rate > 0n;
    for (const status of ORACLE_FILING_STATUSES) {
      const filing = oracleFilingInput(status);
      const joint = isOracleJointSpouse(status);
      const baseExemption = joint ? 480_000 : 240_000;

      for (const mode of MODES) {
        const res = calculateReturn({
          taxYear,
          ...filing,
          state: "NH",
          roundingMode: mode,
          primaryAge: 67,
          primaryBlind: true,
          ...(joint ? { spouseAge: 66, spouseBlind: false } : {}),
          form1099Ints: [
            { id: "i1", owner: "primary", payer: "Bank", box1InterestCents: 1_500_049, box8TaxExemptInterestCents: 300_000 },
          ],
          form1099Divs: [
            {
              id: "d1",
              owner: "primary",
              payer: "Fund",
              box1aOrdinaryDividendsCents: 800_051,
              box1bQualifiedDividendsCents: 200_000,
              box2aCapitalGainDistCents: 0,
              usTreasuryDividendCents: 250_000,
            },
          ],
        });
        assert.equal(res.invariants.length, 0, `NH DP-10 invariants ${taxYear}/${status}/${mode}`);
        const seniorBlindCount = joint ? 3 : 2;
        const totalExemption = baseExemption + seniorBlindCount * 120_000;
        const gross = 1_500_049 + 300_000 + 800_051;
        const income = Math.max(0, gross - 250_000);
        const taxable = Math.max(0, income - totalExemption);
        const expectedTax = active ? bigRational(taxable, rate, 100n, mode) : 0;

        assert.equal(res.state.totalTaxCents, expectedTax, `NH DP-10 tax ${taxYear}/${status}/${mode}`);
        assert.equal(res.state.taxableIncomeCents, active ? bigLine(taxable, mode) : 0, `NH DP-10 taxable ${taxYear}/${status}/${mode}`);
        assert.equal(
          res.state.warnings.some((w) => w.code === "NH_INTEREST_DIVIDENDS_TAX"),
          active,
          `NH DP-10 unlabeled muni warning ${taxYear}/${status}/${mode}`,
        );
        checks++;

        const cleared = calculateReturn({
          taxYear,
          ...filing,
          state: "NH",
          roundingMode: mode,
          primaryAge: 67,
          primaryBlind: true,
          ...(joint ? { spouseAge: 66, spouseBlind: false } : {}),
          nhExemptMunicipalInterestCents: 200_000,
          form1099Ints: [
            { id: "i1", owner: "primary", payer: "Bank", box1InterestCents: 1_500_049, box8TaxExemptInterestCents: 300_000 },
          ],
          form1099Divs: [
            {
              id: "d1",
              owner: "primary",
              payer: "Fund",
              box1aOrdinaryDividendsCents: 800_051,
              box1bQualifiedDividendsCents: 200_000,
              box2aCapitalGainDistCents: 0,
              usTreasuryDividendCents: 250_000,
            },
          ],
        });
        const clearedTaxable = Math.max(0, income - 200_000 - totalExemption);
        const expectedClearedTax = active ? bigRational(clearedTaxable, rate, 100n, mode) : 0;
        assert.equal(cleared.state.totalTaxCents, expectedClearedTax, `NH DP-10 cleared tax ${taxYear}/${status}/${mode}`);
        assert.equal(
          cleared.state.warnings.some((w) => w.code === "NH_INTEREST_DIVIDENDS_TAX"),
          false,
          `NH DP-10 cleared warning ${taxYear}/${status}/${mode}`,
        );
        checks++;
      }
    }
  }

  return checks;
}

interface PensionCase {
  readonly state: FilingStateCode;
  readonly taxYears: readonly TaxYear[];
  readonly age: number;
  readonly wagesCents: number;
  readonly pensionCents: number;
  readonly expectedExclusion: (taxYear: TaxYear, mode: RoundingMode) => number;
}

const SINGLE_PENSION_CASES: readonly PensionCase[] = [
  {
    state: "IA",
    taxYears: [2022, 2023, 2024, 2025, 2026],
    age: 60,
    wagesCents: 5_000_000,
    pensionCents: 2_500_000,
    expectedExclusion: (yr) => (yr === 2022 ? 600_000 : 2_500_000),
  },
  {
    state: "IL",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 3_000_000,
    expectedExclusion: () => 3_000_000,
  },
  {
    state: "PA",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 3_000_000,
    expectedExclusion: () => 3_000_000,
  },
  {
    state: "MS",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 3_000_000,
    expectedExclusion: () => 3_000_000,
  },
  {
    state: "NY",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 3_000_000,
    expectedExclusion: () => 2_000_000,
  },
  {
    state: "KY",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 4_000_000,
    expectedExclusion: () => 3_111_000,
  },
  {
    state: "LA",
    taxYears: [2022, 2024, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 2_000_000,
    expectedExclusion: (yr) => (yr <= 2024 ? 600_000 : yr === 2025 ? 1_200_000 : 1_232_400),
  },
  {
    state: "CO",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 3_000_000,
    expectedExclusion: () => 2_400_000,
  },
  {
    state: "CO",
    taxYears: [2022, 2025, 2026],
    age: 60,
    wagesCents: 5_000_000,
    pensionCents: 3_000_000,
    expectedExclusion: () => 2_000_000,
  },
  {
    state: "GA",
    taxYears: [2022, 2025, 2026],
    age: 63,
    wagesCents: 5_000_000,
    pensionCents: 4_000_000,
    expectedExclusion: (yr) => (yr <= 2023 ? 3_100_000 : 3_000_000),
  },
  {
    state: "DE",
    taxYears: [2022, 2025, 2026],
    age: 62,
    wagesCents: 5_000_000,
    pensionCents: 2_000_000,
    expectedExclusion: () => 1_250_000,
  },
  {
    state: "AR",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 2_000_000,
    expectedExclusion: () => 600_000,
  },
  {
    state: "OK",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 5_000_000,
    pensionCents: 2_000_000,
    expectedExclusion: () => 1_000_000,
  },
  {
    state: "NJ",
    taxYears: [2022, 2025, 2026],
    age: 65,
    wagesCents: 4_000_000,
    pensionCents: 4_500_000,
    expectedExclusion: () => 4_500_000,
  },
];

function verifyRetirementExclusionOracles(): number {
  let checks = 0;

  for (const pc of SINGLE_PENSION_CASES) {
    for (const taxYear of pc.taxYears) {
      for (const mode of MODES) {
        const wageOnly = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: pc.state,
          roundingMode: mode,
          primaryAge: pc.age,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Audit Co",
              box1WagesCents: pc.wagesCents + pc.pensionCents,
              box2FedWithheldCents: 0,
              state: pc.state,
              box17StateWithheldCents: 300_000,
            },
          ],
        });
        const withPension = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: pc.state,
          roundingMode: mode,
          primaryAge: pc.age,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "Audit Co",
              box1WagesCents: pc.wagesCents,
              box2FedWithheldCents: 0,
              state: pc.state,
              box17StateWithheldCents: 300_000,
            },
          ],
          form1099Rs: [
            {
              id: "r1",
              owner: "primary",
              payer: "Pension Trust",
              box1GrossDistributionCents: pc.pensionCents,
              box2aTaxableAmountCents: pc.pensionCents,
              box7DistributionCode: "7",
            },
          ],
        });
        assert.equal(wageOnly.invariants.length, 0, `pension wageOnly invariants ${pc.state}/${taxYear}/${mode}`);
        assert.equal(withPension.invariants.length, 0, `pension withPension invariants ${pc.state}/${taxYear}/${mode}`);
        const expected = pc.expectedExclusion(taxYear, mode);
        const actualDiff = wageOnly.state.taxableIncomeCents - withPension.state.taxableIncomeCents;
        assert.equal(
          actualDiff,
          expected,
          `pension exclusion delta ${pc.state}/${taxYear}/age=${pc.age}/${mode}: actual=${actualDiff} expected=${expected}`,
        );
        checks++;
      }
    }
  }

  for (const taxYear of [2025, 2026] as const) {
    for (const mode of MODES) {
      const njTier2 = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "NJ",
        roundingMode: mode,
        primaryAge: 65,
        w2s: [
          { id: "w1", owner: "primary", employer: "E", box1WagesCents: 7_000_000, box2FedWithheldCents: 0, state: "NJ", box17StateWithheldCents: 300_000 },
        ],
        form1099Rs: [
          { id: "r1", owner: "primary", payer: "P", box1GrossDistributionCents: 4_000_000, box2aTaxableAmountCents: 4_000_000, box7DistributionCode: "7" },
        ],
      });
      const njWageOnly = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "NJ",
        roundingMode: mode,
        primaryAge: 65,
        w2s: [
          { id: "w1", owner: "primary", employer: "E", box1WagesCents: 11_000_000, box2FedWithheldCents: 0, state: "NJ", box17StateWithheldCents: 300_000 },
        ],
      });
      const expectedTier2 = bigRational(4_000_000, 375n, 1_000n, mode);
      assert.equal(
        njWageOnly.state.taxableIncomeCents - njTier2.state.taxableIncomeCents,
        expectedTier2,
        `NJ 37.5% pension exclusion tier ($100k-$125k) ${taxYear}/${mode}`,
      );
      checks++;
    }
  }

  return checks;
}

const NJ_WORKSHEET_D_CASES = [
  { status: "single", totalCents: 9_200_000, pensionCents: 300_000, claimedCents: 300_000, k1Cents: 230_800, unclaimedCents: 7_200_000 },
  { status: "single", totalCents: 9_200_000, pensionCents: 300_000, claimedCents: 300_000, k1Cents: 300_100, unclaimedCents: 0 },
  { status: "mfj", totalCents: 11_400_000, pensionCents: 620_000, claimedCents: 310_000, k1Cents: 300_000, unclaimedCents: 5_390_000 },
  { status: "mfj", totalCents: 11_400_000, pensionCents: 620_000, claimedCents: 310_000, k1Cents: 380_600, unclaimedCents: 0 },
] as const;

const NJ_WORKSHEET_E_CASES = [
  { entireYearCents: 14_000_000, pensionCents: 0, k1Cents: 0, line28a: 0, line28b: 1_312_500, line29: 5_687_500 },
  { entireYearCents: 12_000_000, pensionCents: 2_000_000, k1Cents: 400_000, line28a: 375_000, line28b: 0, line29: 5_625_000 },
  { entireYearCents: 6_000_000, pensionCents: 2_000_000, k1Cents: 400_000, line28a: 1_000_000, line28b: 0, line29: 2_000_000 },
  { entireYearCents: 9_000_000, pensionCents: 2_000_000, k1Cents: 300_000, line28a: 1_000_000, line28b: 2_750_000, line29: 750_000 },
] as const;

function verifyNjWorksheetDAndEOracles(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      for (const entityType of ["P", "S"] as const) {
        for (const wc of NJ_WORKSHEET_D_CASES) {
          const result = calculateReturn({
            taxYear,
            filingStatus: wc.status,
            state: "NJ",
            roundingMode: mode,
            primaryAge: 69,
            ...(wc.status === "mfj" ? { spouseAge: 66 } : {}),
            k1s: [{ id: "k1", entityName: "Entity", entityType, owner: "primary", nonpassiveIncomeCents: wc.k1Cents }],
            form1099Ints: [
              { id: "i1", owner: "primary", payer: "Bank", box1InterestCents: wc.totalCents - wc.pensionCents - wc.k1Cents },
            ],
            form1099Rs: [
              {
                id: "r1",
                owner: "primary",
                payer: "Pension Trust",
                box1GrossDistributionCents: wc.pensionCents,
                box2aTaxableAmountCents: wc.pensionCents,
                box7DistributionCode: "7",
              },
            ],
          });
          const cents = (line: string) => result.state.lines.find((row) => row.line === line)?.amountCents ?? 0;
          assert.deepEqual(
            [cents("28a"), cents("28b"), cents("29")],
            [wc.claimedCents, wc.unclaimedCents, wc.totalCents - wc.claimedCents - wc.unclaimedCents],
            `NJ-1040 Worksheet D ${taxYear}/${wc.status}/${entityType}/k1=${wc.k1Cents}/${mode}`,
          );
          checks++;
        }
      }
    }
  }

  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      for (const pc of NJ_WORKSHEET_E_CASES) {
        const result = calculateReturn({
          taxYear,
          filingStatus: "single",
          state: "NJ",
          roundingMode: mode,
          primaryAge: 66,
          partYearStates: [{ state: "NJ", residency: "part_year", residentMonths: 6, apportionmentRatio: 0.5 }],
          form1099Ints: [
            { id: "i1", owner: "primary", payer: "Bank", box1InterestCents: pc.entireYearCents - pc.pensionCents - pc.k1Cents },
          ],
          k1s: [{ id: "k1", entityName: "Entity", entityType: "P", owner: "primary", nonpassiveIncomeCents: pc.k1Cents }],
          form1099Rs: [
            {
              id: "r1",
              owner: "primary",
              payer: "Pension Trust",
              box1GrossDistributionCents: pc.pensionCents,
              box2aTaxableAmountCents: pc.pensionCents,
              box7DistributionCode: "7",
            },
          ],
        });
        const { lines } = result.stateReturns?.[0] ?? result.state;
        const cents = (line: string) => lines.find((row) => row.line === line)?.amountCents ?? 0;
        assert.deepEqual(
          [cents("28a"), cents("28b"), cents("29")],
          [pc.line28a, pc.line28b, pc.line29],
          `NJ-1040 Worksheet E ${taxYear}/total=${pc.entireYearCents}/k1=${pc.k1Cents}/${mode}`,
        );
        checks++;
      }
    }
  }

  return checks;
}

const FULL_SS_EXEMPT_STATES: readonly FilingStateCode[] = [
  "AL", "AR", "AZ", "CA", "DE", "GA", "HI", "IA", "ID", "IL", "IN", "KY", "LA",
  "MA", "MD", "ME", "MI", "MS", "NC", "ND", "NJ", "NY", "OH", "OK", "OR", "PA", "SC", "VA", "WI",
];

function verifySocialSecurityExemptionOracles(): number {
  let checks = 0;

  for (const state of FULL_SS_EXEMPT_STATES) {
    const wagesCents = state === "WI" ? 15_000_000 : state === "OR" ? 8_500_000 : 5_500_000;
    for (const mode of MODES) {
      const baseDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state,
        roundingMode: mode,
        primaryAge: 62,
        w2s: [
          { id: "w1", owner: "primary", employer: "E", box1WagesCents: wagesCents, box2FedWithheldCents: 0, state, box17StateWithheldCents: 300_000 },
        ],
      };
      const base = calculateReturn(baseDraft);
      const withSs = calculateReturn({
        ...baseDraft,
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_000_000 }],
      });
      assert.equal(withSs.invariants.length, 0, `SS exempt invariants ${state}/${mode}`);
      assert.ok((withSs.federal.socialSecurityTaxableCents ?? 0) > 0, `Expected positive federal taxable SS ${state}/${mode}`);
      const fedTaxDelta = state === "AL"
        ? bigLine(withSs.federal.totalTaxCents - base.federal.totalTaxCents, mode)
        : 0;
      assert.equal(
        withSs.state.taxableIncomeCents,
        base.state.taxableIncomeCents - fedTaxDelta,
        `Full SS-exempt state taxable income unchanged ${state}/${mode}`,
      );
      checks++;
    }
  }

  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const wvBase = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "WV",
        roundingMode: mode,
        primaryAge: 62,
        w2s: [
          { id: "w1", owner: "primary", employer: "E", box1WagesCents: 6_500_000, box2FedWithheldCents: 0, state: "WV", box17StateWithheldCents: 300_000 },
        ],
      });
      const wvWithSs = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "WV",
        roundingMode: mode,
        primaryAge: 62,
        w2s: [
          { id: "w1", owner: "primary", employer: "E", box1WagesCents: 6_500_000, box2FedWithheldCents: 0, state: "WV", box17StateWithheldCents: 300_000 },
        ],
        ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: 2_000_000 }],
      });
      const fedTaxableSs = wvWithSs.federal.socialSecurityTaxableCents ?? 0;
      const pctNum = taxYear <= 2023 ? 0n : taxYear === 2024 ? 35n : taxYear === 2025 ? 65n : 100n;
      const expectedSub = bigRational(fedTaxableSs, pctNum, 100n, mode);
      const expectedDelta = bigLine(fedTaxableSs, mode) - expectedSub;
      assert.equal(
        wvWithSs.state.taxableIncomeCents - wvBase.state.taxableIncomeCents,
        expectedDelta,
        `WV SS phase-in ${taxYear}/${mode}`,
      );
      checks++;
    }
  }

  return checks;
}

export function verifyRetirementAndSocialSecurityOracles(): number {
  return (
    verifyNhInterestDividendsOracle() +
    verifyRetirementExclusionOracles() +
    verifyNjWorksheetDAndEOracles() +
    verifySocialSecurityExemptionOracles()
  );
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyRetirementAndSocialSecurityOracles();
  console.log(`Checked ${checks} retirement, Social Security, and NH DP-10 oracle cases`);
  console.log("RESULT ok");
}

import assert from "node:assert/strict";
import { TAX_YEARS, type RoundingMode, type TaxReturnInputDraft, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import { bigLine, bigRational } from "./state-oracle-math.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

function lineAmount(result: ReturnType<typeof calculateReturn>, lineId: string): number {
  return result.state.lines.find((row) => row.line === lineId)?.amountCents ?? 0;
}

function verifyStateAmtOracles(): number {
  let checks = 0;

  const coRates: Record<TaxYear, bigint> = {
    2022: 44_000n,
    2023: 44_000n,
    2024: 42_500n,
    2025: 44_000n,
    2026: 44_000n,
  };

  const mnBands: Record<TaxYear, { ex: number; th: number }> = {
    2022: { ex: 6_161_000, th: 11_250_000 },
    2023: { ex: 6_597_000, th: 11_250_000 },
    2024: { ex: 6_953_000, th: 11_250_000 },
    2025: { ex: 7_147_000, th: 11_250_000 },
    2026: { ex: 7_310_000, th: 11_250_000 },
  };

  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const coRes = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "CO",
        roundingMode: mode,
        isoBargainElementCents: 35_000_000,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 18_000_000, box2FedWithheldCents: 0, state: "CO", box17StateWithheldCents: 0 }],
      });
      assert.equal(coRes.invariants.length, 0, `CO AMT invariants ${taxYear}/${mode}`);
      const fed6251 = coRes.federal.form6251;
      assert.ok(fed6251 && fed6251.amtCents > 0, `Expected federal AMT for CO ${taxYear}/${mode}`);
      const coRegularTax = bigRational(coRes.state.taxableIncomeCents, coRates[taxYear], 1_000_000n, mode);
      const coAmtBase = Math.max(0, fed6251.amtiCents - fed6251.exemptionCents);
      const coTentative = bigRational(coAmtBase, 347n, 10_000n, mode);
      const expectedCoAmt = Math.max(0, coTentative - coRegularTax);
      assert.ok(expectedCoAmt > 0, `Expected positive CO AMT ${taxYear}/${mode}`);
      assert.equal(lineAmount(coRes, "DR 0104AMT"), expectedCoAmt, `CO AMT line DR 0104AMT ${taxYear}/${mode}`);
      checks++;

      const ctBase = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "CT",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 18_000_000, box2FedWithheldCents: 0, state: "CT", box17StateWithheldCents: 0 }],
      });
      const ctRes = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "CT",
        roundingMode: mode,
        isoBargainElementCents: 40_000_000,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 18_000_000, box2FedWithheldCents: 0, state: "CT", box17StateWithheldCents: 0 }],
      });
      assert.equal(ctRes.invariants.length, 0, `CT AMT invariants ${taxYear}/${mode}`);
      const ctFed6251 = ctRes.federal.form6251;
      assert.ok(ctFed6251 && ctFed6251.amtCents > 0, `Expected federal AMT for CT ${taxYear}/${mode}`);
      const ctRegularTax = ctBase.state.totalTaxCents;
      const ctMinTax = Math.min(
        bigRational(ctFed6251.tentativeMinimumTaxCents, 19n, 100n, mode),
        bigRational(ctFed6251.amtiCents, 55n, 1_000n, mode),
      );
      const expectedCtAmt = Math.max(0, ctMinTax - ctRegularTax);
      assert.ok(expectedCtAmt > 0, `Expected positive CT AMT ${taxYear}/${mode}`);
      assert.equal(lineAmount(ctRes, "CT-6251"), expectedCtAmt, `CT AMT line CT-6251 ${taxYear}/${mode}`);
      checks++;

      const mnRes = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "MN",
        roundingMode: mode,
        isoBargainElementCents: 35_000_000,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 18_000_000, box2FedWithheldCents: 0, state: "MN", box17StateWithheldCents: 0 }],
      });
      assert.equal(mnRes.invariants.length, 0, `MN AMT invariants ${taxYear}/${mode}`);
      const mnRegularTax = lineAmount(mnRes, "10");
      const mnAmti = bigLine(18_000_000, mode) + bigLine(35_000_000, mode);
      const band = mnBands[taxYear];
      const mnExReduction = bigRational(Math.max(0, mnAmti - band.th), 1n, 4n, mode);
      const mnExemption = Math.max(0, band.ex - mnExReduction);
      const mnTmt = bigRational(Math.max(0, mnAmti - mnExemption), 675n, 10_000n, mode);
      const expectedMnAmt = Math.max(0, mnTmt - mnRegularTax);
      assert.ok(expectedMnAmt > 0, `Expected positive MN AMT ${taxYear}/${mode}`);
      assert.equal(lineAmount(mnRes, "M1MT"), expectedMnAmt, `MN AMT line M1MT ${taxYear}/${mode}`);
      checks++;
    }
  }

  return checks;
}

function verifyMdSurtaxAndOrFedSubOracles(): number {
  let checks = 0;

  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const mdAbove = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "MD",
        roundingMode: mode,
        mdCounty: "Montgomery",
        mdExemptCapitalGainsCents: 5_000_000,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 25_000_000, box2FedWithheldCents: 0, state: "MD", box17StateWithheldCents: 0 }],
        capitalLots: [
          {
            id: "l1",
            source: "1099-b",
            broker: "B",
            description: "Stock",
            dateAcquired: "2020-01-01",
            dateSold: `${taxYear}-06-01`,
            proceedsCents: 25_000_049,
            costBasisCents: 10_000_000,
            term: "long",
          },
        ],
      });
      assert.equal(mdAbove.invariants.length, 0, `MD surtax invariants ${taxYear}/${mode}`);
      const netGain = bigLine(15_000_049, mode);
      const taxableGain = Math.max(0, netGain - 5_000_000);
      const expectedMdSurtax = taxYear >= 2025 ? bigRational(taxableGain, 20_000n, 1_000_000n, mode) : 0;
      assert.equal(lineAmount(mdAbove, "21b"), expectedMdSurtax, `MD 2% capital gain surtax ${taxYear}/${mode}`);
      checks++;

      const mdBelow = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "MD",
        roundingMode: mode,
        mdCounty: "Montgomery",
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 20_000_000, box2FedWithheldCents: 0, state: "MD", box17StateWithheldCents: 0 }],
        capitalLots: [
          {
            id: "l1",
            source: "1099-b",
            broker: "B",
            description: "Stock",
            dateAcquired: "2020-01-01",
            dateSold: `${taxYear}-06-01`,
            proceedsCents: 25_000_000,
            costBasisCents: 10_000_000,
            term: "long",
          },
        ],
      });
      assert.equal(mdBelow.invariants.length, 0, `MD below-threshold surtax invariants ${taxYear}/${mode}`);
      assert.equal(lineAmount(mdBelow, "21b"), 0, `MD 2% capital gain surtax zero at $350k AGI ${taxYear}/${mode}`);
      checks++;
    }
  }

  const orCaps: Record<TaxYear, number> = {
    2022: 725_000,
    2023: 780_000,
    2024: 825_000,
    2025: 850_000,
    2026: 875_000,
  };
  for (const taxYear of TAX_YEARS) {
    for (const filingStatus of ["single", "mfj", "mfs"] as const) {
      const cap = filingStatus === "mfs" ? Math.floor(orCaps[taxYear] / 2) : orCaps[taxYear];
      const threshold = filingStatus === "mfj" ? 25_000_000 : 12_500_000;
      const step = filingStatus === "mfj" ? 1_000_000 : 500_000;
      for (const band of [0, 1, 3, 5] as const) {
        const wages = band === 0 ? threshold - 1_000_000 : threshold + (band - 1) * step + 100_000;
        const expectedSub = band === 0 ? cap : band >= 5 ? 0 : Math.max(0, cap - band * Math.floor(cap / 5));
        const res = calculateReturn({
          taxYear,
          filingStatus,
          state: "OR",
          roundingMode: "cents",
          w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: wages, box2FedWithheldCents: 0, state: "OR", box17StateWithheldCents: 0 }],
        });
        assert.equal(res.invariants.length, 0, `OR fed sub invariants ${taxYear}/${filingStatus}/band=${band}`);
        assert.equal(lineAmount(res, "10"), expectedSub, `OR federal tax subtraction ${taxYear}/${filingStatus}/band=${band}`);
        checks++;
      }
    }
  }

  return checks;
}

function verifyNjAndGaSpecializedOracles(): number {
  let checks = 0;

  const gaRates: Record<2024 | 2025 | 2026, bigint> = { 2024: 53_900n, 2025: 51_900n, 2026: 49_900n };

  for (const taxYear of [2024, 2025, 2026] as const) {
    for (const mode of MODES) {
      const njSmallProp = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "NJ",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 5_000_000, box2FedWithheldCents: 0, state: "NJ", box17StateWithheldCents: 0 }],
        scheduleA: { realEstateTaxesCents: 50_000 },
      });
      assert.equal(njSmallProp.invariants.length, 0, `NJ small prop tax invariants ${taxYear}/${mode}`);
      assert.equal(lineAmount(njSmallProp, "56"), 5_000, `NJ $50 property tax credit when better than deduction ${taxYear}/${mode}`);
      assert.equal(lineAmount(njSmallProp, "41"), 0, `NJ no property tax deduction when credit wins ${taxYear}/${mode}`);
      checks++;

      const njBigProp = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "NJ",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 9_000_000, box2FedWithheldCents: 0, state: "NJ", box17StateWithheldCents: 0 }],
        scheduleA: { realEstateTaxesCents: 1_800_000 },
      });
      assert.equal(njBigProp.invariants.length, 0, `NJ big prop tax invariants ${taxYear}/${mode}`);
      assert.equal(lineAmount(njBigProp, "41"), 1_500_000, `NJ $15,000 capped property tax deduction ${taxYear}/${mode}`);
      assert.equal(lineAmount(njBigProp, "56"), 0, `NJ no property tax credit when deduction wins ${taxYear}/${mode}`);
      checks++;

      const gaFull = calculateReturn({
        taxYear,
        filingStatus: "single",
        state: "GA",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "E", box1WagesCents: 12_000_000, box2FedWithheldCents: 0, state: "GA", box17StateWithheldCents: 0 }],
        scheduleA: { mortgageInterestCents: 2_000_000, charitableCashCents: 500_000 },
      });
      assert.equal(gaFull.invariants.length, 0, `GA full-year itemizer invariants ${taxYear}/${mode}`);
      const gaGrossTax = bigRational(gaFull.state.taxableIncomeCents, gaRates[taxYear], 1_000_000n, mode);
      assert.equal(gaFull.state.totalTaxCents, gaGrossTax - 30_000, `GA $300 itemizer credit ${taxYear}/${mode}`);
      checks++;
    }
  }

  return checks;
}

interface EitcRule {
  readonly state: FilingStateCode;
  readonly lineId: string;
  readonly pctForYear: (year: TaxYear) => bigint;
  readonly taxYears: readonly TaxYear[];
}

const STATE_EITC_RULES: readonly EitcRule[] = [
  { state: "IA", lineId: "4b", pctForYear: () => 15n, taxYears: [2022, 2025, 2026] },
  { state: "IL", lineId: "29", pctForYear: (y) => (y === 2022 ? 18n : 20n), taxYears: [2022, 2025, 2026] },
  { state: "MA", lineId: "43", pctForYear: (y) => (y === 2022 ? 30n : 40n), taxYears: [2022, 2025, 2026] },
  { state: "ME", lineId: "25a", pctForYear: () => 25n, taxYears: [2022, 2025, 2026] },
  { state: "NJ", lineId: "58", pctForYear: () => 40n, taxYears: [2022, 2025, 2026] },
  { state: "NM", lineId: "25", pctForYear: (y) => (y === 2022 ? 20n : 25n), taxYears: [2022, 2025, 2026] },
  { state: "RI", lineId: "14b", pctForYear: (y) => (y <= 2023 ? 15n : 16n), taxYears: [2022, 2023, 2024, 2025, 2026] },
];

const NET_BENEFIT_EITC_RULES: readonly Omit<EitcRule, "lineId">[] = [
  { state: "IN", pctForYear: () => 10n, taxYears: [2022, 2025, 2026] },
  { state: "KS", pctForYear: () => 17n, taxYears: [2022, 2025, 2026] },
  { state: "LA", pctForYear: () => 5n, taxYears: [2022, 2025, 2026] },
  { state: "MI", pctForYear: (y) => (y === 2022 ? 6n : 30n), taxYears: [2022, 2025, 2026] },
  { state: "NE", pctForYear: () => 10n, taxYears: [2022, 2025, 2026] },
  { state: "VT", pctForYear: () => 38n, taxYears: [2022, 2025, 2026] },
];

function verifyStateEitcOracles(): number {
  let checks = 0;

  for (const rule of STATE_EITC_RULES) {
    for (const taxYear of rule.taxYears) {
      for (const mode of MODES) {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          state: rule.state,
          roundingMode: mode,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "EITC Co",
              box1WagesCents: 2_200_049,
              box2FedWithheldCents: 0,
              state: rule.state,
              box17StateWithheldCents: 0,
            },
          ],
          earnedIncomeCredit: { qualifyingChildrenCount: 2 },
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [
              { age: 4, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
              { age: 7, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            ],
          },
        };
        const res = calculateReturn(draft);
        assert.equal(res.invariants.length, 0, `EITC invariants ${rule.state}/${taxYear}/${mode}`);
        const fedEic = res.federal.earnedIncomeCreditCents ?? 0;
        assert.ok(fedEic > 0, `Expected positive federal EIC for ${rule.state}/${taxYear}/${mode}`);
        const expected = bigRational(fedEic, rule.pctForYear(taxYear), 100n, mode);
        assert.equal(lineAmount(res, rule.lineId), expected, `State EITC ${rule.state}/${taxYear}/${mode} (line ${rule.lineId})`);
        checks++;
      }
    }
  }

  for (const rule of NET_BENEFIT_EITC_RULES) {
    for (const taxYear of rule.taxYears) {
      for (const mode of MODES) {
        const baseDraft: TaxReturnInputDraft = {
          taxYear,
          filingStatus: "hoh",
          state: rule.state,
          roundingMode: mode,
          w2s: [
            {
              id: "w1",
              owner: "primary",
              employer: "EITC Co",
              box1WagesCents: 2_200_049,
              box2FedWithheldCents: 0,
              state: rule.state,
              box17StateWithheldCents: 0,
            },
          ],
          federalDependentCredits: {
            primaryTin: "work_ssn",
            dependents: [
              { age: 4, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
              { age: 7, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            ],
          },
        };
        const withoutEitc = calculateReturn(baseDraft);
        const withEitc = calculateReturn({ ...baseDraft, earnedIncomeCredit: { qualifyingChildrenCount: 2 } });
        assert.equal(withEitc.invariants.length, 0, `Net EITC invariants ${rule.state}/${taxYear}/${mode}`);
        const fedEic = withEitc.federal.earnedIncomeCreditCents ?? 0;
        assert.ok(fedEic > 0, `Expected positive federal EIC for ${rule.state}/${taxYear}/${mode}`);
        const expected = bigRational(fedEic, rule.pctForYear(taxYear), 100n, mode);
        const netWithout = withoutEitc.state.totalTaxCents - (withoutEitc.state.refundableCreditsCents ?? 0);
        const netWith = withEitc.state.totalTaxCents - (withEitc.state.refundableCreditsCents ?? 0);
        assert.equal(netWithout - netWith, expected, `State net EITC benefit ${rule.state}/${taxYear}/${mode}`);
        checks++;
      }
    }
  }

  return checks;
}

function verifyNmPartYearRefundableCreditsOracle(): number {
  let checks = 0;
  for (const taxYear of TAX_YEARS) {
    for (const mode of MODES) {
      const base: TaxReturnInputDraft = {
        taxYear,
        filingStatus: "hoh",
        state: "NM",
        roundingMode: mode,
        w2s: [{ id: "w", owner: "primary", employer: "Co", state: "NM", box1WagesCents: 2_500_049, box2FedWithheldCents: 0, box17StateWithheldCents: 50_000 }],
        earnedIncomeCredit: { qualifyingChildrenCount: 2, allRequiredSsnsValidForEmployment: true },
        federalDependentCredits: {
          primaryTin: "work_ssn",
          dependents: [
            { age: 3, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            { age: 5, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
          ],
        },
      };
      const resident = calculateReturn(base);
      const fullCredits = lineAmount(resident, "24") + lineAmount(resident, "25") + lineAmount(resident, "26");
      assert.ok(fullCredits > 0, `Expected positive NM refundable credits for ${taxYear}/${mode}`);
      const pyRow = calculateReturn({
        ...base,
        partYearStates: [{ state: "NM", residency: "part_year", residentDays: 200, apportionmentRatio: 0.4 }],
      }).stateReturns?.[0];
      assert.ok(pyRow, `Missing NM part-year return for ${taxYear}/${mode}`);
      assert.equal(
        (pyRow.refundableCreditsCents ?? 0) + (pyRow.absorbedRefundableCreditsCents ?? 0),
        fullCredits,
        `NM PY unprorated refundable credits ${taxYear}/${mode}`,
      );
      assert.equal(
        pyRow.warnings.some((w) => w.code === "STATE_PART_YEAR_CREDIT_PRORATION"),
        false,
        `NM PY no proration warning ${taxYear}/${mode}`,
      );
      const nrRow = calculateReturn({
        ...base,
        partYearStates: [{ state: "NM", residency: "nonresident", apportionmentRatio: 0.4 }],
      }).stateReturns?.[0];
      assert.ok(nrRow, `Missing NM nonresident return for ${taxYear}/${mode}`);
      assert.equal(nrRow.refundableCreditsCents ?? 0, 0, `NM NR refundable ${taxYear}/${mode}`);
      checks += 3;
    }
  }
  return checks;
}

export function verifyStateCreditsAndSpecializedOracles(): number {
  return (
    verifyStateAmtOracles() +
    verifyMdSurtaxAndOrFedSubOracles() +
    verifyNjAndGaSpecializedOracles() +
    verifyStateEitcOracles() +
    verifyNmPartYearRefundableCreditsOracle()
  );
}

if ("main" in import.meta && import.meta.main === true) {
  const checks = verifyStateCreditsAndSpecializedOracles();
  console.log(`Checked ${checks} specialized calculator and state credit oracle cases`);
  console.log("RESULT ok");
}

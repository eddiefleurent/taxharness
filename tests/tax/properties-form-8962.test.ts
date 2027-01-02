import { describe, expect, it } from "vitest";
import { calculateForm8962, type Form8962Input, Form8962InputSchema, type Form8962Month } from "../../src/tax/core/form-8962.js";
import { applicableFigureBpsFor, repaymentCapCentsFor } from "../../src/tax/core/form-8962-helpers.js";
import { FORM_8962_REGIONS, FORM_8962_YEAR_PARAMS, type Form8962Region } from "../../src/tax/core/form-8962-params.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type FilingStatus, type TaxYear } from "../../src/tax/core/schemas.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

const NON_MFS_STATUSES: readonly FilingStatus[] = ["single", "mfj", "hoh"];

function makeMonth(rng: SeededRng): Form8962Month {
  const slcspCents = rng.bool(0.1) ? 0 : rng.cents(200, 3_000);
  const enrollmentPremiumsCents = rng.cents(100, 3_500);
  const aptcCents = rng.cents(0, 2_500);
  return { enrollmentPremiumsCents, slcspCents, aptcCents };
}

function makeForm8962Trial(rng: SeededRng) {
  const taxYear = rng.pick(TAX_YEARS);
  const filingStatus = rng.pick(FILING_STATUSES);
  const roundingMode = rng.pick(ROUNDING_MODES);
  const familySize = rng.int(1, 8);
  const region = rng.pick(FORM_8962_REGIONS);
  const useMonths = rng.bool(0.6);
  const months = useMonths ? Array.from({ length: rng.int(1, 12) }, () => makeMonth(rng)) : undefined;
  const annual = useMonths
    ? undefined
    : {
        enrollmentPremiumsCents: rng.cents(1_000, 36_000),
        slcspCents: rng.bool(0.05) ? 0 : rng.cents(1_000, 36_000),
        aptcCents: rng.cents(0, 24_000),
      };
  const input: Form8962Input = Form8962InputSchema.parse({
    familySize,
    region,
    annual,
    months,
    dependentModifiedAgiCents: rng.bool(0.3) ? rng.cents(0, 20_000) : 0,
    mfsDomesticAbuseOrAbandonmentException: rng.bool(0.3),
  });
  const agiCents = rng.cents(-5_000, 220_000);
  const taxExemptInterestCents = rng.bool(0.3) ? rng.cents(0, 10_000) : 0;
  return { taxYear, filingStatus, roundingMode, input, agiCents, taxExemptInterestCents };
}

describe("Form 8962 Premium Tax Credit properties", () => {
  it("requires advance credit for income below the poverty line", () => {
    runProperty({
      name: "form-8962 below poverty eligibility",
      runs: 100,
      baseSeed: 896203,
      generate: (rng) => ({
        year: rng.pick(TAX_YEARS),
        status: rng.pick(FILING_STATUSES),
        region: rng.pick(FORM_8962_REGIONS),
        percent: rng.int(0, 99),
        monthly: rng.bool(),
      }),
      check: ({ year, status, region, percent, monthly }) => {
        const fpl = FORM_8962_YEAR_PARAMS[year].fpl[region].baseCents;
        for (const aptc of [0, 10_000]) {
          const premiums = { enrollmentPremiumsCents: 1_000_000, slcspCents: 1_000_000, aptcCents: aptc };
          const input = Form8962InputSchema.parse({
            familySize: 1,
            region,
            mfsDomesticAbuseOrAbandonmentException: true,
            ...(monthly ? { months: [premiums] } : { annual: premiums }),
          });
          const result = calculateForm8962(
            input,
            taxParamsFor(year, status),
            Math.floor((fpl * percent) / 100),
            0,
            makeLineMath("cents"),
          ).result;
          expect(result.eligible).toBe(aptc > 0);
          if (aptc === 0) expect(result.totalPtcCents).toBe(0);
        }
      },
    });
  });

  it("enforces mutual exclusivity, conservation, and bounds across all years and statuses", () => {
    runProperty({
      name: "form-8962-mutual-exclusivity-and-conservation",
      runs: 300,
      baseSeed: 896201,
      generate: makeForm8962Trial,
      check: ({ taxYear, filingStatus, roundingMode, input, agiCents, taxExemptInterestCents }) => {
        const params = taxParamsFor(taxYear, filingStatus);
        const math = makeLineMath(roundingMode);
        const { result } = calculateForm8962(input, params, agiCents, taxExemptInterestCents, math);

        expect(result.netPremiumTaxCreditCents === 0 || result.excessAptcRepaymentCents === 0).toBe(true);
        expect(result.netPremiumTaxCreditCents).toBeGreaterThanOrEqual(0);
        expect(result.excessAptcRepaymentCents).toBeGreaterThanOrEqual(0);
        expect(result.excessAptcCents).toBeGreaterThanOrEqual(0);
        expect(result.totalPtcCents).toBeGreaterThanOrEqual(0);
        expect(result.totalPtcCents).toBeLessThanOrEqual(result.totalEnrollmentPremiumsCents);
        expect(result.fplPercent).toBeGreaterThanOrEqual(0);
        expect(result.fplPercent).toBeLessThanOrEqual(401);

        if (result.totalPtcCents >= result.totalAptcCents) {
          expect(result.netPremiumTaxCreditCents).toBe(result.totalPtcCents - result.totalAptcCents);
          expect(result.excessAptcCents).toBe(0);
          expect(result.excessAptcRepaymentCents).toBe(0);
        } else {
          expect(result.netPremiumTaxCreditCents).toBe(0);
          expect(result.excessAptcCents).toBe(result.totalAptcCents - result.totalPtcCents);
          expect(result.excessAptcRepaymentCents).toBeLessThanOrEqual(result.excessAptcCents);
          expect(result.excessAptcRepaymentCents).toBeLessThanOrEqual(result.totalAptcCents);
        }
      },
    });
  });

  it("enforces repayment cap invariants for 2022-2025 below 400% FPL and uncapped repayment in 2026", () => {
    runProperty({
      name: "form-8962-repayment-cap-invariant",
      runs: 300,
      baseSeed: 896202,
      generate: makeForm8962Trial,
      check: ({ taxYear, filingStatus, roundingMode, input, agiCents, taxExemptInterestCents }) => {
        const params = taxParamsFor(taxYear, filingStatus);
        const math = makeLineMath(roundingMode);
        const { result } = calculateForm8962(input, params, agiCents, taxExemptInterestCents, math);

        if (taxYear >= 2026 || result.fplPercent >= 400) {
          expect(result.repaymentCapCents).toBeNull();
          expect(result.excessAptcRepaymentCents).toBe(result.excessAptcCents);
        } else {
          expect(result.repaymentCapCents).not.toBeNull();
          const cap = result.repaymentCapCents!;
          expect(result.excessAptcRepaymentCents).toBeLessThanOrEqual(cap);
          expect(result.excessAptcRepaymentCents).toBeLessThanOrEqual(result.totalAptcCents);
          if (result.excessAptcCents > 0) {
            expect(result.excessAptcRepaymentCents).toBe(Math.min(result.excessAptcCents, cap));
          }
        }
      },
    });
  });

  it("maintains monotonic non-decreasing applicable figures across all FPL percents for 2022-2026", () => {
    for (const taxYear of TAX_YEARS) {
      let prev = -1;
      for (let pct = 0; pct <= 399; pct++) {
        const bps = applicableFigureBpsFor(taxYear, pct);
        expect(bps).not.toBeNull();
        expect(bps!).toBeGreaterThanOrEqual(prev);
        prev = bps!;
      }

      const at400 = applicableFigureBpsFor(taxYear, 400);
      const at401 = applicableFigureBpsFor(taxYear, 401);
      if (taxYear === 2026) {
        expect(at400).toBe(996);
        expect(at401).toBeNull();
      } else {
        expect(at400).toBe(850);
        expect(at401).toBe(850);
        expect(at400!).toBeGreaterThanOrEqual(prev);
      }

      for (const pct of [150, 250, 350]) {
        const singleCap = repaymentCapCentsFor(taxYear, "single", pct);
        const otherCap = repaymentCapCentsFor(taxYear, "other", pct);
        if (taxYear >= 2026) {
          expect(singleCap).toBeNull();
          expect(otherCap).toBeNull();
        } else {
          expect(singleCap).not.toBeNull();
          expect(otherCap).not.toBeNull();
          expect(singleCap! * 2).toBe(otherCap!);
        }
      }
      expect(repaymentCapCentsFor(taxYear, "single", 400)).toBeNull();
      expect(repaymentCapCentsFor(taxYear, "other", 400)).toBeNull();
    }
  });

  it("applies 2025 IRA 8.5% cap vs 2026 400% FPL cliff at 450% FPL", () => {
    runProperty({
      name: "form-8962-2025-vs-2026-cliff",
      runs: 150,
      baseSeed: 896203,
      generate: (rng: SeededRng) => ({
        filingStatus: rng.pick(NON_MFS_STATUSES),
        familySize: rng.int(1, 6),
        region: rng.pick(FORM_8962_REGIONS) as Form8962Region,
        extraPremiumCents: rng.cents(500, 15_000),
        aptcCents: rng.cents(1_000, 12_000),
      }),
      check: ({ filingStatus, familySize, region, extraPremiumCents, aptcCents }) => {
        const math = makeLineMath("cents");
        const fpl2025 =
          FORM_8962_YEAR_PARAMS[2025].fpl[region].baseCents + (familySize - 1) * FORM_8962_YEAR_PARAMS[2025].fpl[region].incrementCents;
        const fpl2026 =
          FORM_8962_YEAR_PARAMS[2026].fpl[region].baseCents + (familySize - 1) * FORM_8962_YEAR_PARAMS[2026].fpl[region].incrementCents;

        const agi2025 = Math.floor((fpl2025 * 450) / 100);
        const agi2026 = Math.floor((fpl2026 * 450) / 100);
        const slcsp2025 = Math.ceil((agi2025 * 850) / 10_000) + extraPremiumCents;
        const slcsp2026 = Math.ceil((agi2026 * 850) / 10_000) + extraPremiumCents;

        const input2025 = Form8962InputSchema.parse({
          familySize,
          region,
          annual: { enrollmentPremiumsCents: slcsp2025, slcspCents: slcsp2025, aptcCents },
        });
        const input2026 = Form8962InputSchema.parse({
          familySize,
          region,
          annual: { enrollmentPremiumsCents: slcsp2026, slcspCents: slcsp2026, aptcCents },
        });

        const r2025 = calculateForm8962(input2025, taxParamsFor(2025, filingStatus), agi2025, 0, math).result;
        const r2026 = calculateForm8962(input2026, taxParamsFor(2026, filingStatus), agi2026, 0, math).result;

        expect(r2025.fplPercent).toBe(401);
        expect(r2025.eligible).toBe(true);
        expect(r2025.cliffIneligible).toBe(false);
        expect(r2025.applicableFigureBps).toBe(850);
        expect(r2025.totalPtcCents).toBeGreaterThan(0);

        expect(r2026.fplPercent).toBe(401);
        expect(r2026.eligible).toBe(false);
        expect(r2026.cliffIneligible).toBe(true);
        expect(r2026.applicableFigureBps).toBeNull();
        expect(r2026.totalPtcCents).toBe(0);
        expect(r2026.repaymentCapCents).toBeNull();
        expect(r2026.excessAptcRepaymentCents).toBe(aptcCents);
      },
    });
  });

  it("enforces MFS ineligibility without exception and restores eligibility with exception", () => {
    runProperty({
      name: "form-8962-mfs-law",
      runs: 150,
      baseSeed: 896204,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const familySize = rng.int(1, 5);
        const region = rng.pick(FORM_8962_REGIONS);
        const fpl =
          FORM_8962_YEAR_PARAMS[taxYear].fpl[region].baseCents +
          (familySize - 1) * FORM_8962_YEAR_PARAMS[taxYear].fpl[region].incrementCents;
        const pct = rng.int(120, 350);
        const agiCents = Math.floor((fpl * pct) / 100);
        const slcspCents = Math.ceil((agiCents * 1_100) / 10_000) + rng.cents(500, 8_000);
        const aptcCents = rng.cents(500, 10_000);
        return { taxYear, familySize, region, agiCents, slcspCents, aptcCents };
      },
      check: ({ taxYear, familySize, region, agiCents, slcspCents, aptcCents }) => {
        const params = taxParamsFor(taxYear, "mfs");
        const math = makeLineMath("cents");

        const deniedInput = Form8962InputSchema.parse({
          familySize,
          region,
          annual: { enrollmentPremiumsCents: slcspCents, slcspCents, aptcCents },
          mfsDomesticAbuseOrAbandonmentException: false,
        });
        const denied = calculateForm8962(deniedInput, params, agiCents, 0, math);

        const expectedCap = repaymentCapCentsFor(taxYear, "other", denied.result.fplPercent);
        expect(denied.result.eligible).toBe(false);
        expect(denied.result.mfsIneligible).toBe(true);
        expect(denied.result.totalPtcCents).toBe(0);
        expect(denied.result.excessAptcCents).toBe(aptcCents);
        expect(denied.result.repaymentCapCents).toBe(expectedCap);
        if (taxYear >= 2026) {
          expect(expectedCap).toBeNull();
          expect(denied.result.excessAptcRepaymentCents).toBe(aptcCents);
        } else {
          expect(expectedCap).not.toBeNull();
          expect(denied.result.excessAptcRepaymentCents).toBe(Math.min(aptcCents, expectedCap!));
        }
        expect(denied.warnings.some((w) => w.code === "FORM_8962_MFS_INELIGIBLE")).toBe(true);

        const allowedInput = Form8962InputSchema.parse({
          familySize,
          region,
          annual: { enrollmentPremiumsCents: slcspCents, slcspCents, aptcCents },
          mfsDomesticAbuseOrAbandonmentException: true,
        });
        const allowed = calculateForm8962(allowedInput, params, agiCents, 0, math);

        expect(allowed.result.eligible).toBe(true);
        expect(allowed.result.mfsIneligible).toBe(false);
        expect(allowed.result.totalPtcCents).toBeGreaterThan(0);
        if (taxYear >= 2026) {
          expect(allowed.result.repaymentCapCents).toBeNull();
        } else {
          expect(allowed.result.repaymentCapCents).not.toBeNull();
        }
        expect(allowed.warnings.some((w) => w.code === "FORM_8962_MFS_INELIGIBLE")).toBe(false);
      },
    });
  });

  it("matches exact IRS statutory anchors for 2026 Rev. Proc. 2025-25 and regional FPL ordering", () => {
    expect(applicableFigureBpsFor(2026, 100)).toBe(210);
    expect(applicableFigureBpsFor(2026, 132)).toBe(210);
    expect(applicableFigureBpsFor(2026, 133)).toBe(314);
    expect(applicableFigureBpsFor(2026, 150)).toBe(419);
    expect(applicableFigureBpsFor(2026, 200)).toBe(660);
    expect(applicableFigureBpsFor(2026, 250)).toBe(844);
    expect(applicableFigureBpsFor(2026, 300)).toBe(996);
    expect(applicableFigureBpsFor(2026, 399)).toBe(996);
    expect(applicableFigureBpsFor(2026, 400)).toBe(996);
    expect(applicableFigureBpsFor(2026, 401)).toBeNull();

    for (const taxYear of TAX_YEARS as readonly TaxYear[]) {
      const fpl = FORM_8962_YEAR_PARAMS[taxYear].fpl;
      expect(fpl.contiguous.baseCents).toBeLessThan(fpl.hawaii.baseCents);
      expect(fpl.hawaii.baseCents).toBeLessThan(fpl.alaska.baseCents);
      expect(fpl.contiguous.incrementCents).toBeLessThan(fpl.hawaii.incrementCents);
      expect(fpl.hawaii.incrementCents).toBeLessThan(fpl.alaska.incrementCents);
    }

    expect(Form8962InputSchema.safeParse({ familySize: 0 }).success).toBe(false);
    expect(Form8962InputSchema.safeParse({ familySize: 21 }).success).toBe(false);
    expect(Form8962InputSchema.safeParse({ familySize: 1, months: [] }).success).toBe(false);
  });

  it("eliminates excess APTC repayment caps in 2026 across all FPL bands and filing statuses while preserving 2022-2025 caps", () => {
    const fplBands: readonly [number, number][] = [
      [50, 199],
      [200, 299],
      [300, 399],
      [400, 480],
    ];
    runProperty({
      name: "form-8962-2026-uncapped-repayment-across-fpl-bands",
      runs: 200,
      baseSeed: 896205,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const filingStatus = rng.pick(FILING_STATUSES);
        const region = rng.pick(FORM_8962_REGIONS);
        const familySize = rng.int(1, 6);
        const [loPct, hiPct] = rng.pick(fplBands);
        const targetPct = rng.int(loPct, hiPct);
        const fpl =
          FORM_8962_YEAR_PARAMS[taxYear].fpl[region].baseCents +
          (familySize - 1) * FORM_8962_YEAR_PARAMS[taxYear].fpl[region].incrementCents;
        const agiCents = Math.floor((fpl * targetPct) / 100);
        const slcspCents = rng.cents(3_000, 14_000);
        const aptcCents = rng.cents(5_000, 20_000);
        return { taxYear, filingStatus, region, familySize, targetPct, agiCents, slcspCents, aptcCents };
      },
      check: ({ taxYear, filingStatus, region, familySize, agiCents, slcspCents, aptcCents }) => {
        const input = Form8962InputSchema.parse({
          familySize,
          region,
          annual: { enrollmentPremiumsCents: slcspCents + 100_000, slcspCents, aptcCents },
        });
        const { result } = calculateForm8962(input, taxParamsFor(taxYear, filingStatus), agiCents, 0, makeLineMath("cents"));
        const rawExcess = Math.max(0, result.totalAptcCents - result.totalPtcCents);
        if (taxYear >= 2026) {
          expect(result.repaymentCapCents).toBeNull();
          expect(result.excessAptcRepaymentCents).toBe(rawExcess);
        } else if (result.fplPercent < 400) {
          expect(result.repaymentCapCents).not.toBeNull();
          expect(result.excessAptcRepaymentCents).toBe(Math.min(rawExcess, result.repaymentCapCents!));
        } else {
          expect(result.repaymentCapCents).toBeNull();
          expect(result.excessAptcRepaymentCents).toBe(rawExcess);
        }
      },
    });
  });
});

import { describe, expect, it } from "vitest";
import {
  compareTaxsim,
  parseTaxsimOutput,
  type TaxHarnessExpectation,
  type TaxsimOutputRow,
  taxHarnessExpectation,
} from "../../scripts/taxsim/compare.js";
import {
  formatTaxsimCsv,
  formatTaxsimDollars,
  mapToTaxsim,
  TAXSIM_EXTENDED_ORACLE_YEARS,
  TAXSIM_INPUT_COLUMNS,
  TAXSIM_LIVE_YEARS,
  TAXSIM_MSTAT,
  TAXSIM_STATE_CODES,
  TAXSIM_SUPPORTED_YEARS,
  type TaxsimRow,
  validateTaxsimCsv,
} from "../../scripts/taxsim/mapper.js";
import { isExtendedReferenceYear, runReferenceComparison } from "../../scripts/taxsim/reference-oracle.js";
import { generateExtendedOracleVectors, generateTaxsimVectors } from "../../scripts/taxsim/vectors.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import { FILING_STATUSES, type TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ALL_FILING_STATES, type FilingStateCode, STATE_NAMES } from "../../src/tax/states/registry.js";
import { referenceFederal } from "../helpers/oracle-reference.js";
import { referenceYearParams } from "../helpers/oracle-reference-params.js";
import { runProperty } from "../helpers/property-harness.js";

const d = (dollars: number): number => Math.round(dollars * 100);

const base: TaxReturnInputDraft = {
  taxYear: 2023,
  filingStatus: "single",
  roundingMode: "cents",
  state: "NC",
  w2s: [
    {
      id: "w2-a",
      owner: "primary",
      employer: "Synthetic LLC",
      box1WagesCents: 5_000_000,
      box2FedWithheldCents: 0,
      box5MedicareWagesCents: 5_000_000,
      box6MedicareWithheldCents: 72_500,
      state: "NC",
      box16StateWagesCents: 5_000_000,
      box17StateWithheldCents: 0,
    },
  ],
  federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
};

function mappedRow(draft: TaxReturnInputDraft): TaxsimRow {
  const mapping = mapToTaxsim(draft, 7);
  if (!mapping.eligible) throw new Error(`expected eligible, got ${mapping.reason}`);
  return mapping.row;
}

function reasonFor(draft: TaxReturnInputDraft): string {
  const mapping = mapToTaxsim(draft, 1);
  return mapping.eligible ? "eligible" : mapping.reason;
}

describe("TAXSIM-35 mapper", () => {
  it("maps each eligible federal filing status to the TAXSIM-35 mstat code and rejects hoh without dependents", () => {
    expect(TAXSIM_MSTAT).toEqual({ single: 1, mfj: 2, mfs: 6 });
    expect(mappedRow({ ...base, filingStatus: "single" }).mstat).toBe(1);
    expect(mappedRow({ ...base, filingStatus: "mfj" }).mstat).toBe(2);
    expect(mappedRow({ ...base, filingStatus: "mfs" }).mstat).toBe(6);
    expect(reasonFor({ ...base, filingStatus: "hoh" })).toBe("hoh_without_dependents");
  });

  it("maps all 51 jurisdictions in exact alphabetical IRS SOI state order (1..51) plus 0 for none", () => {
    const alphabetical = [...ALL_FILING_STATES].sort((a, b) => STATE_NAMES[a].localeCompare(STATE_NAMES[b], "en-US"));
    expect(alphabetical).toHaveLength(51);
    alphabetical.forEach((code, index) => {
      expect(TAXSIM_STATE_CODES[code], `${code} (${STATE_NAMES[code]})`).toBe(index + 1);
    });
    expect(TAXSIM_STATE_CODES.AL).toBe(1);
    expect(TAXSIM_STATE_CODES.AK).toBe(2);
    expect(TAXSIM_STATE_CODES.AZ).toBe(3);
    expect(TAXSIM_STATE_CODES.AR).toBe(4);
    expect(TAXSIM_STATE_CODES.CA).toBe(5);
    expect(TAXSIM_STATE_CODES.DC).toBe(9);
    expect(TAXSIM_STATE_CODES.HI).toBe(12);
    expect(TAXSIM_STATE_CODES.NY).toBe(33);
    expect(TAXSIM_STATE_CODES.NC).toBe(34);
    expect(TAXSIM_STATE_CODES.WI).toBe(50);
    expect(TAXSIM_STATE_CODES.WY).toBe(51);
    expect(mappedRow({ ...base, state: "none" }).state).toBe(0);
  });

  it("writes dollar columns with two decimals, idtl=2, and integer identifiers", () => {
    expect(formatTaxsimDollars(12_345_67)).toBe("12345.67");
    expect(formatTaxsimDollars(-50)).toBe("-0.50");
    expect(formatTaxsimDollars(0)).toBe("0.00");
    const row = mappedRow(base);
    expect(row.year).toBe(2023);
    expect(row.state).toBe(34);
    expect(row.idtl).toBe(2);
    expect(Number.isInteger(row.taxsimid)).toBe(true);
  });

  it("splits ordinary dividends into qualified and other property without changing their total", () => {
    const draft: TaxReturnInputDraft = {
      ...base,
      form1099Divs: [
        {
          id: "d",
          payer: "Synthetic",
          box1aOrdinaryDividendsCents: 1_000_000,
          box1bQualifiedDividendsCents: 600_000,
          box2aCapitalGainDistCents: 0,
          box4FedWithheldCents: 0,
          section199aDividendsCents: 0,
          box7ForeignTaxPaidCents: 0,
          exemptInterestDividendsCents: 0,
          usTreasuryDividendCents: 0,
        },
      ],
    };
    const row = mappedRow(draft);
    expect(row.dividends).toBe(600_000);
    expect(row.otherprop).toBe(400_000);
  });

  it("puts Treasury interest in intrec on federal-only returns and capital-loss wash sales into stcg", () => {
    const draft: TaxReturnInputDraft = {
      ...base,
      state: "none",
      form1099Ints: [
        {
          id: "i",
          payer: "Synthetic",
          box1InterestCents: 100_000,
          box3UsTreasuryInterestCents: 25_000,
          box4FedWithheldCents: 0,
          box8TaxExemptInterestCents: 0,
        },
      ],
      capitalLots: [
        {
          id: "l1",
          source: "1099-b",
          broker: "Synthetic",
          description: "A",
          term: "short",
          covered: true,
          proceedsCents: 0,
          costBasisCents: 100_000,
          washSaleDisallowedCents: 40_000,
        },
      ],
    };
    const row = mappedRow(draft);
    expect(row.intrec).toBe(125_000);
    expect(row.stcg).toBe(-60_000);
    expect(row.ltcg).toBe(0);
  });

  it("names the reason each out-of-scope vector is excluded", () => {
    expect(reasonFor({ ...base, taxYear: 2025 })).toBe("unsupported_year");
    expect(reasonFor({ ...base, partYearStates: [{ state: "NC", residency: "part_year", apportionmentRatio: 0.5 }] })).toBe(
      "part_year_state",
    );
    expect(reasonFor({ ...base, filingStatus: "hoh" })).toBe("hoh_without_dependents");
    expect(
      reasonFor({
        ...base,
        federalDependentCredits: {
          primaryTin: "work_ssn",
          specialSituations: false,
          dependents: [{ qualifyingChildUnder17: true, meetsCitizenshipRequirement: true, tin: "work_ssn" }],
        },
      }),
    ).toBe("dependents");
    expect(reasonFor({ ...base, filingStatus: "mfs", w2s: [{ ...base.w2s![0]!, owner: "spouse" }] })).toBe("spouse_w2_non_joint");
    expect(mappedRow({ ...base, scheduleCNetProfitCents: 10_000 }).psemp).toBe(10_000);
    expect(reasonFor({ ...base, scheduleCNetProfitCents: -10_000 })).toBe("qbi_inputs");
    expect(reasonFor({ ...base, scheduleCNetProfitCents: 10_000, qbiIsSstb: true })).toBe("qbi_inputs");
    expect(reasonFor({ ...base, scheduleCNetProfitCents: 10_000, qbiW2WagesCents: 1_000 })).toBe("qbi_inputs");
    expect(reasonFor({ ...base, scheduleCNetProfitCents: 10_000, qbiUbiaCents: 1_000 })).toBe("qbi_inputs");
    expect(reasonFor({ ...base, scheduleCNetProfitCents: 10_000, priorQbiLossCarryforwardCents: 1_000 })).toBe("qbi_inputs");
    expect(reasonFor({ ...base, scheduleCOwner: "spouse", scheduleCNetProfitCents: 10_000 })).toBe("spouse_schedule_c");
    expect(reasonFor({ ...base, itemizedDeductionsCents: 100 })).toBe("itemized");
    expect(reasonFor({ ...base, scheduleA: { stateAndLocalTaxesCents: 100 } })).toBe("itemized");
    expect(reasonFor({ ...base, hsa: { coverage: "self", directContributionsCents: 100 } })).toBe("hsa");
    expect(reasonFor({ ...base, adjustmentsToIncomeCents: 100 })).toBe("lump_adjustments");
    expect(
      reasonFor({ ...base, form1099Ints: [{ id: "i", payer: "Bank", box1InterestCents: 100, box3UsTreasuryInterestCents: 100 }] }),
    ).toBe("us_treasury_state_exempt");
    expect(
      reasonFor({
        ...base,
        form1099Divs: [
          {
            id: "d",
            payer: "Synthetic",
            box1aOrdinaryDividendsCents: 100,
            box1bQualifiedDividendsCents: 0,
            box2aCapitalGainDistCents: 0,
            box4FedWithheldCents: 0,
            section199aDividendsCents: 50,
            box7ForeignTaxPaidCents: 0,
            exemptInterestDividendsCents: 0,
            usTreasuryDividendCents: 0,
          },
        ],
      }),
    ).toBe("qbi_inputs");
    expect(
      reasonFor({
        ...base,
        form1099Divs: [
          {
            id: "d",
            payer: "Synthetic",
            box1aOrdinaryDividendsCents: 100,
            box1bQualifiedDividendsCents: 0,
            box2aCapitalGainDistCents: 0,
            box4FedWithheldCents: 0,
            section199aDividendsCents: 0,
            box7ForeignTaxPaidCents: 100,
            exemptInterestDividendsCents: 0,
            usTreasuryDividendCents: 0,
          },
        ],
      }),
    ).toBe("foreign_tax_credit");
  });

  it("maps AGI consistently with the engine for every eligible generated vector including half-SE-tax", () => {
    for (const vector of generateTaxsimVectors(20_260_101, 459)) {
      const mapping = mapToTaxsim(vector.draft, vector.taxsimid);
      if (!mapping.eligible) continue;
      const row = mapping.row;
      const result = calculateReturn(vector.draft);
      const mappedGross = sumSafeCents([row.pwages, row.swages, row.dividends, row.otherprop, row.intrec, row.stcg, row.ltcg, row.psemp]);
      const netCapital = sumSafeCents([row.stcg, row.ltcg]);
      const expectedAgi = sumSafeCents([
        mappedGross,
        -netCapital,
        result.federal.scheduleD.allowableCapitalGainLossCents,
        -result.federal.deductibleHalfSeTaxCents,
      ]);
      expect(result.federal.agiCents, `taxsimid ${vector.taxsimid}`).toBe(expectedAgi);
    }
  });

  it("splits live TAXSIM-35 years from extended oracle years and reconciles Schedule C half-SE-tax and QBI", () => {
    expect(TAXSIM_LIVE_YEARS).toEqual([2022, 2023, 2024]);
    expect(TAXSIM_EXTENDED_ORACLE_YEARS).toEqual([2022, 2023, 2024, 2025, 2026]);
    expect(reasonFor({ ...base, taxYear: 2025 })).toBe("unsupported_year");
    expect(reasonFor({ ...base, taxYear: 2026 })).toBe("unsupported_year");
    expect(isExtendedReferenceYear(2024)).toBe(false);
    expect(isExtendedReferenceYear(2025)).toBe(true);
    expect(isExtendedReferenceYear(2026)).toBe(true);

    const qbiDraft: TaxReturnInputDraft = { ...base, taxYear: 2024, scheduleCOwner: "primary", scheduleCNetProfitCents: d(60_000) };
    const row = mappedRow(qbiDraft);
    expect(row.psemp).toBe(d(60_000));
    expect(validateTaxsimCsv(formatTaxsimCsv([row]), 1)).toEqual([]);
    const result = calculateReturn(qbiDraft);
    const exp = taxHarnessExpectation(7, result);
    expect(exp.deductibleHalfSeTax).toBe(result.federal.deductibleHalfSeTaxCents / 100);
    expect(exp.qbid).toBe(result.federal.qbiDeductionCents / 100);
    expect(result.federal.deductibleHalfSeTaxCents).toBeGreaterThan(0);
    expect(result.federal.qbiDeductionCents).toBeGreaterThan(0);
    const parsedWithQbid = parseTaxsimOutput(
      `taxsimid,year,state,fiitax,siitax,v10,v18,qbid\n7,2024,34,${exp.fiitax.toFixed(2)},${(exp.siitax ?? 0).toFixed(2)},${exp.v10.toFixed(2)},${exp.v18.toFixed(2)},${((exp.qbid ?? 0) + 5).toFixed(2)}\n`,
    );
    expect(parsedWithQbid.errors).toEqual([]);
    const cmp = compareTaxsim(parsedWithQbid.rows, [exp]);
    expect(cmp.divergences).toHaveLength(1);
    expect(cmp.divergences[0]?.field).toBe("qbid");
  });

  it("routes 2025 and 2026 vectors to the offline reference oracle with zero divergences across expanded OBBBA profiles", () => {
    const extended = generateExtendedOracleVectors(20_260_101);
    for (const vector of extended) {
      expect(reasonFor(vector.draft)).toBe("unsupported_year");
    }
    expect(new Set(extended.map((v) => v.stratum.filingStatus))).toEqual(new Set(FILING_STATUSES));
    const report = runReferenceComparison(extended);
    expect(report.compared).toBe(300);
    expect(report.engineErrors).toEqual([]);
    expect(report.byYear).toEqual({ "2025": 140, "2026": 160 });
    expect(report.byProfile).toEqual({
      mfs_qbi_cliff: 20,
      ltcg_2025_2026: 40,
      schedule_a_obbb: 40,
      schedule_1a_obbb: 40,
      amt_2025_2026: 40,
      form_2441_obbb: 40,
      form_8962_obbb: 40,
      eic_hsa_ira_5695: 40,
    });
    expect(report.divergences).toEqual([]);
  });

  it("matches 2026 OBBBA Schedule A repro ($40,400 SALT + $20,000 mortgage interest) with zero divergence", () => {
    const repro: TaxReturnInputDraft = {
      taxYear: 2026,
      filingStatus: "single",
      roundingMode: "cents",
      state: "NC",
      w2s: [
        {
          id: "w2-repro",
          owner: "primary",
          employer: "Repro LLC",
          box1WagesCents: d(200_000),
          box2FedWithheldCents: 0,
          box5MedicareWagesCents: d(200_000),
          box6MedicareWithheldCents: d(2_900),
          state: "NC",
          box16StateWagesCents: d(200_000),
          box17StateWithheldCents: 0,
        },
      ],
      scheduleA: { stateAndLocalTaxesCents: d(40_400), mortgageInterestCents: d(20_000) },
      federalDependentCredits: { primaryTin: "work_ssn", specialSituations: false, dependents: [] },
    };
    const eng = calculateReturn(repro).federal;
    const ref = referenceFederal(repro);
    expect(eng.deductionCents).toBe(d(60_400));
    expect(ref.deductionCents).toBe(d(60_400));
    expect(eng.taxableIncomeCents).toBe(ref.taxableIncomeCents);
    expect(eng.incomeTaxCents).toBe(ref.incomeTaxCents);
    expect(eng.totalTaxCents).toBe(ref.totalTaxCents);
  });
});

describe("TAXSIM-35 CSV formatting, validation, and 2026 LTCG reference", () => {
  it("emits the documented header and one line per eligible row", () => {
    const csv = formatTaxsimCsv([mappedRow(base), { ...mappedRow(base), taxsimid: 8 }]);
    const lines = csv.trimEnd().split("\n");
    expect(lines[0]).toBe(TAXSIM_INPUT_COLUMNS.join(","));
    expect(lines).toHaveLength(3);
    expect(validateTaxsimCsv(csv, 2)).toEqual([]);
  });

  it("reports header, row-count, mstat, year, state, idtl, sage, and money-format errors", () => {
    const csv = formatTaxsimCsv([mappedRow(base)]);
    const bad = csv
      .replace("taxsimid,year", "id,year")
      .replace("2023", "2025")
      .replace(/,\d+\.\d{2},/, ",12.3,");
    const errors = validateTaxsimCsv(bad, 2);
    expect(errors.some((e) => e.includes("header mismatch"))).toBe(true);
    expect(errors.some((e) => e.includes("row count"))).toBe(true);
    expect(errors.some((e) => e.includes("unsupported"))).toBe(true);
    expect(errors.some((e) => e.includes("2-decimal"))).toBe(true);
    expect(validateTaxsimCsv(csv.replace(",1,40,", ",9,40,"), 1).some((e) => e.includes("mstat"))).toBe(true);
    expect(validateTaxsimCsv(csv.replace(",34,1,", ",99,1,"), 1).some((e) => e.includes("state"))).toBe(true);
    expect(validateTaxsimCsv(csv.replace(",0,2,", ",0,0,"), 1).some((e) => e.includes("idtl"))).toBe(true);
    expect(validateTaxsimCsv(csv.replace(",40,0,0,2,", ",40,40,0,2,"), 1).some((e) => e.includes("sage"))).toBe(true);
  });

  it("validates balanced 51-state CSV generation across all eligible strata", () => {
    const rows = generateTaxsimVectors(20_260_101, 153).flatMap((vector) => {
      const mapping = mapToTaxsim(vector.draft, vector.taxsimid);
      return mapping.eligible ? [mapping.row] : [];
    });
    expect(rows).toHaveLength(153);
    expect(validateTaxsimCsv(formatTaxsimCsv(rows), rows.length)).toEqual([]);
    expect(new Set(rows.map((r) => r.state)).size).toBe(51);
    expect(new Set(rows.map((r) => r.mstat))).toEqual(new Set([1, 2, 6]));
    expect(new Set(rows.map((r) => r.year))).toEqual(new Set(TAXSIM_SUPPORTED_YEARS));
  });

  it("verifies 2026 LTCG breakpoints in engine and oracle reference match Rev. Proc. 2025-32 §4.03", () => {
    const revProc202532Ltcg: Record<(typeof FILING_STATUSES)[number], [number, number]> = {
      single: [d(49_450), d(545_500)],
      mfj: [d(98_900), d(613_700)],
      hoh: [d(66_200), d(579_600)],
      mfs: [d(49_450), d(306_850)],
    };
    const ref2026 = referenceYearParams(2026);
    for (const status of FILING_STATUSES) {
      const [zeroTop, fifteenTop] = revProc202532Ltcg[status];
      expect(taxParamsFor(2026, status).federal.ltcgBrackets).toEqual([
        { upToCents: zeroTop, rate: 0 },
        { upToCents: fifteenTop, rate: 0.15 },
        { upToCents: Number.POSITIVE_INFINITY, rate: 0.2 },
      ]);
      expect(ref2026.ltcgTopsCents[status]).toEqual([zeroTop, fifteenTop]);
    }
  });
});

describe("TAXSIM-35 output comparator", () => {
  const expectation: TaxHarnessExpectation = { taxsimid: 1, fiitax: 1000, siitax: 500, v10: 50000, v18: 35000 };
  const perfect: TaxsimOutputRow = { taxsimid: 1, year: 2023, state: 34, fiitax: 1000, siitax: 500, v10: 50000, v18: 35000 };

  it("includes NIIT (excluding Additional Medicare Tax and SE tax) in fiitax expectation", () => {
    const highIncomeSingle: TaxReturnInputDraft = {
      taxYear: 2023,
      filingStatus: "single",
      state: "IL",
      w2s: [
        {
          id: "w1",
          owner: "primary",
          employer: "Employer",
          state: "IL",
          box1WagesCents: d(250_000),
          box2FedWithheldCents: d(50_000),
          box5MedicareWagesCents: d(250_000),
        },
      ],
      form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: d(30_000) }],
    };
    const result = calculateReturn(highIncomeSingle);
    const expected = taxHarnessExpectation(1, result);
    const expectedFiitaxCents = sumSafeCents([result.federal.incomeTaxCents, result.federal.niitCents]);
    expect(result.federal.niitCents).toBe(d(1_140));
    expect(result.federal.additionalMedicareTaxCents).toBe(d(450));
    expect(expected.fiitax).toBe(expectedFiitaxCents / 100);
    expect(expected.siitax).toBe(result.state.totalTaxCents / 100);
  });

  it("reports no divergence when TAXSIM matches TaxHarness exactly", () => {
    const result = compareTaxsim([perfect], [expectation]);
    expect(result.compared).toBe(1);
    expect(result.divergences).toEqual([]);
  });

  it("flags a divergence above one dollar and ignores differences at or below one dollar", () => {
    const within = compareTaxsim([{ ...perfect, fiitax: 1000.99 }], [expectation]);
    expect(within.divergences).toEqual([]);
    const beyond = compareTaxsim([{ ...perfect, v18: 35001.5 }], [expectation]);
    expect(beyond.divergences).toHaveLength(1);
    expect(beyond.divergences[0]).toMatchObject({ taxsimid: 1, field: "v18", taxharness: 35000, taxsim: 35001.5 });
    expect(beyond.divergences[0]!.diff).toBeCloseTo(1.5);
  });

  it("skips state tax when TaxHarness reports the state as not calculated", () => {
    const result = compareTaxsim([{ ...perfect, siitax: 99999 }], [{ ...expectation, siitax: null }]);
    expect(result.divergences).toEqual([]);
  });

  it("reports missing and unexpected TAXSIM rows", () => {
    const result = compareTaxsim([{ ...perfect, taxsimid: 9 }], [expectation]);
    expect(result.missing).toEqual([1]);
    expect(result.unexpected).toEqual([9]);
    expect(result.compared).toBe(0);
  });

  it("parses TAXSIM output with its required columns and rejects malformed rows", () => {
    const csv = "taxsimid,year,state,fiitax,siitax,v10,v18\n1,2023,34,1000,500,50000,35000\n";
    expect(parseTaxsimOutput(csv)).toEqual({ rows: [perfect], errors: [] });
    expect(parseTaxsimOutput("taxsimid,year,state,fiitax\n1,2023,34,1000\n").errors[0]).toContain("siitax");
    expect(parseTaxsimOutput("taxsimid,year,state,fiitax,siitax,v10,v18\n1,2023,34,abc,500,50000,35000\n").errors[0]).toContain("fiitax");
    expect(parseTaxsimOutput("taxsimid,year,state,fiitax,siitax,v10,v18\n1,2023,34,1000\n").errors[0]).toContain("fields");
  });

  it("round-trips flat-state and generated vectors through TAXSIM CSV and output comparison", () => {
    const flatStates: FilingStateCode[] = ["IL", "GA", "MI", "AZ", "IN", "CO", "PA", "MA", "UT", "KY", "ID", "IA"];
    runProperty({
      name: "TAXSIM flat-state CSV round-trip and comparison properties",
      runs: 60,
      baseSeed: 0x35_0001,
      generate: (rng) => ({
        state: rng.pick(flatStates),
        taxYear: rng.pick(TAXSIM_SUPPORTED_YEARS),
        filingStatus: rng.pick(["single", "mfj", "mfs"] as const),
        wagesCents: rng.cents(10_000, 300_000, false),
        interestCents: rng.cents(0, 20_000, false),
        shiftDollars: rng.pick([0, 0.5, 2, -3]),
      }),
      check: ({ state, taxYear, filingStatus, wagesCents, interestCents, shiftDollars }) => {
        const draft: TaxReturnInputDraft = {
          taxYear,
          filingStatus,
          state,
          w2s: [{ id: "w1", owner: "primary", employer: "Co", state, box1WagesCents: wagesCents, box2FedWithheldCents: 0 }],
          form1099Ints: [{ id: "i1", payer: "Bank", box1InterestCents: interestCents }],
        };
        const mapping = mapToTaxsim(draft, 1);
        expect(mapping.eligible).toBe(true);
        if (!mapping.eligible) return;
        expect(validateTaxsimCsv(formatTaxsimCsv([mapping.row]), 1)).toEqual([]);
        const expectationRow = taxHarnessExpectation(1, calculateReturn(draft));
        const outputCsv = [
          "taxsimid,year,state,fiitax,siitax,v10,v18",
          `1,${taxYear},${TAXSIM_STATE_CODES[state]},${(expectationRow.fiitax + shiftDollars).toFixed(2)},${(expectationRow.siitax ?? 0).toFixed(2)},${expectationRow.v10.toFixed(2)},${expectationRow.v18.toFixed(2)}`,
        ].join("\n");
        const parsed = parseTaxsimOutput(outputCsv);
        expect(parsed.errors).toEqual([]);
        const comparison = compareTaxsim(parsed.rows, [expectationRow]);
        expect(comparison.compared).toBe(1);
        expect(comparison.divergences.length).toBe(Math.abs(shiftDollars) > 1 ? 1 : 0);
      },
    });
  });

  it("verifies Oklahoma 2022–2025 0.25%–4.75% and 2026 0%–4.5% brackets match statutory rates", () => {
    const marginal = (taxable: number, edges: readonly number[], rates: readonly number[]): number => {
      let prev = 0;
      let tax = 0;
      for (let i = 0; i < rates.length; i += 1) {
        const cap = i < edges.length ? d(edges[i]!) : Infinity;
        if (taxable <= prev) break;
        tax += Math.round(((Math.min(taxable, cap) - prev) * rates[i]!) / 1_000_000);
        prev = cap;
      }
      return tax;
    };
    runProperty({
      name: "oklahoma statutory brackets",
      runs: 120,
      baseSeed: 0x5a_0019,
      generate: (rng) => ({
        year: rng.pick([2022, 2023, 2024, 2025, 2026] as const),
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        taxable: rng.int(0, d(300_000)),
      }),
      check: ({ year, status, taxable }) => {
        const std = status === "mfj" ? d(12_700) : status === "hoh" ? d(9_350) : d(6_350);
        const exemption = d(1_000) * (status === "mfj" ? 2 : 1);
        const wages = taxable + std + exemption;
        const result = calculateReturn({
          taxYear: year,
          filingStatus: status,
          state: "OK",
          w2s: [{ id: "w1", owner: "primary", employer: "Co", state: "OK", box1WagesCents: wages, box2FedWithheldCents: 0 }],
        });
        expect(result.state.taxableIncomeCents).toBe(taxable);
        const jointOrHoh = status === "mfj" || status === "hoh";
        const grossTax =
          year === 2026
            ? marginal(taxable, jointOrHoh ? [7_500, 9_800, 14_400] : [3_750, 4_900, 7_200], [0, 25_000, 35_000, 45_000])
            : marginal(
                taxable,
                jointOrHoh ? [2_000, 5_000, 7_500, 9_800, year >= 2024 ? 14_400 : 12_200] : [1_000, 2_500, 3_750, 4_900, 7_200],
                [2_500, 7_500, 17_500, 27_500, 37_500, 47_500],
              );
        const salesTaxRelief = wages <= d(20_000) ? d(40) * (status === "mfj" ? 2 : 1) : 0;
        expect(result.state.totalTaxCents).toBe(Math.max(0, grossTax - salesTaxRelief));
      },
    });
  });
});

import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";

export type BatchCStateCode = "CO" | "MD" | "MA" | "NY" | "VA" | "NC";

export interface Ty2026HoldoutFixture {
  readonly id: string;
  readonly state: BatchCStateCode;
  readonly sourceCitation: string;
  readonly derivation: string;
  readonly input: TaxReturnInputDraft;
  readonly expected: Readonly<Record<string, number>>;
  readonly expectedLines?: Readonly<Record<string, number>>;
}

export function batchCW2(
  id: string,
  state: BatchCStateCode,
  wagesDollars: number,
  stateWithheldDollars: number,
  owner: "primary" | "spouse" = "primary",
  extra: Partial<NonNullable<TaxReturnInputDraft["w2s"]>[number]> = {},
): NonNullable<TaxReturnInputDraft["w2s"]>[number] {
  return {
    id,
    owner,
    employer: `${state} Employer ${id}`,
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    state,
    box16StateWagesCents: d(wagesDollars),
    box17StateWithheldCents: d(stateWithheldDollars),
    ...extra,
  };
}

export const TY2026_BATCH_C_FIXTURES: readonly Ty2026HoldoutFixture[] = [
  {
    id: "co-dr0104-2026-single-wages-treasury",
    state: "CO",
    sourceCitation:
      "Colorado DOR Form DR 0104 (2026), 4.40% flat tax rate and U.S. government interest subtraction; https://tax.colorado.gov/DR0104",
    derivation:
      "Fed AGI $82,000 ($80k wages + $2k Treasury) - $16,100 std ded = $65,900 fed taxable; CO Treasury sub $2,000 -> CO taxable $63,900 * 4.40% = $2,811.60 -> $2,812; refund $3,000 - $2,812 = $188.",
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "CO",
      roundingMode: "wholeDollar",
      primaryAge: 34,
      w2s: [batchCW2("w1", "CO", 80_000, 3_000)],
      form1099Ints: [{ id: "i1", payer: "U.S. Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(2_000) }],
    },
    expected: {
      "federal.agiCents": d(82_000),
      "federal.taxableIncomeCents": d(65_900),
      "state.taxableIncomeCents": d(63_900),
      "state.totalTaxCents": d(2_812),
      "state.refundCents": d(188),
      "state.amountOwedCents": 0,
    },
    expectedLines: { "2": d(2_000), "3": d(63_900), "4": d(2_812) },
  },
  {
    id: "co-dr0104-2026-mfj-ctc-under6",
    state: "CO",
    sourceCitation:
      "Colorado DOR Form DR 0104 / DR 0104CN (2026), regular CTC under age 6 ($600 band for MFJ AGI $37,001-$62,000), FATC paused, TABOR $0; https://tax.colorado.gov/child-tax-credit",
    derivation:
      "Fed AGI $60,000 - $32,200 std ded = $27,800 CO taxable * 4.40% = $1,223.20 -> $1,223 gross tax; regular CTC $600 (1 child age 4) -> net tax $623; refund $1,200 - $623 = $577.",
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "CO",
      roundingMode: "wholeDollar",
      primaryAge: 35,
      spouseAge: 34,
      w2s: [batchCW2("w1", "CO", 60_000, 1_200)],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        dependents: [{ age: 4, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
      },
    },
    expected: {
      "federal.agiCents": d(60_000),
      "federal.earnedIncomeCreditCents": 0,
      "state.taxableIncomeCents": d(27_800),
      "state.totalTaxCents": d(623),
      "state.refundCents": d(577),
    },
    expectedLines: { "CN 4": d(600), "4": d(1_223) },
  },
  {
    id: "co-dr0104-2026-hoh-senior-ss-pension",
    state: "CO",
    sourceCitation:
      "Colorado DOR Form DR 0104AD (2026), age 65+ Social Security and $24,000 shared pension/annuity cap; https://tax.colorado.gov/DR0104",
    derivation:
      "Taxable SS $15,300 (85% of $18k); fed AGI $65,300 - ($24,150 + $2,050 + $6,000 OBBBA senior) = $33,100 fed taxable; CO subs $15,300 SS + $8,700 pension = $24,000 cap -> $9,100 * 4.40% = $400.40 -> $400.",
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "CO",
      roundingMode: "wholeDollar",
      primaryAge: 67,
      w2s: [batchCW2("w1", "CO", 30_000, 400)],
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "CO Pension",
          box1GrossDistributionCents: d(20_000),
          box2aTaxableAmountCents: d(20_000),
          box7DistributionCode: "7",
        },
      ],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(18_000) }],
    },
    expected: {
      "federal.agiCents": d(65_300),
      "federal.socialSecurityTaxableCents": d(15_300),
      "federal.taxableIncomeCents": d(33_100),
      "state.taxableIncomeCents": d(9_100),
      "state.totalTaxCents": d(400),
      "state.refundCents": 0,
      "state.amountOwedCents": 0,
    },
    expectedLines: { "2a": d(15_300), "DR 0104AD 4/6": d(8_700), "3": d(9_100), "4": d(400) },
  },
  {
    id: "md-502-2026-single-allegany-local",
    state: "MD",
    sourceCitation:
      "Comptroller of Maryland Form 502 (2026), $3,400 single std deduction and Allegany County 3.20% local rate; https://www.marylandcomptroller.gov/",
    derivation:
      "MD AGI $80,000 - $3,400 std ded - $3,200 exemption = $73,400 taxable; table midpoint $73,425 -> $90 + 4.75% * $70,425 = $3,435 state tax; Allegany local $73,400 * 3.20% = $2,349; total $5,784; owed $1,284.",
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "MD",
      mdCounty: "Allegany",
      roundingMode: "wholeDollar",
      w2s: [batchCW2("w1", "MD", 80_000, 4_500)],
    },
    expected: {
      "state.taxableIncomeCents": d(73_400),
      "state.localTaxCents": d(2_349),
      "state.totalTaxCents": d(5_784),
      "state.amountOwedCents": d(1_284),
    },
    expectedLines: { "17": d(3_400), "19": d(3_200), "21": d(3_435), "27": d(3_435), "28": d(2_349) },
  },
  {
    id: "md-502-2026-mfj-anne-arundel-surtax",
    state: "MD",
    sourceCitation:
      "Comptroller of Maryland Technical Bulletin 58 & Form 502CG (2026), 2% capital gains surtax over $350k FAGI and Anne Arundel graduated local rates; https://www.marylandcomptroller.gov/",
    derivation:
      "FAGI $500,000 - $1,200 two-income = $498,800 MD AGI - $6,850 MFJ std ded - $0 exemption = $491,950 taxable; state bracket $15,072.50 + 5.75% * $191,950 = $26,110; 2% surtax on $100k LTCG = $2,000; Anne Arundel graduated local = $2,025 + $11,907 + $382.40 = $14,314; total $42,424.",
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MD",
      mdCounty: "Anne Arundel",
      roundingMode: "wholeDollar",
      w2s: [batchCW2("w1", "MD", 300_000, 25_000, "primary"), batchCW2("w2", "MD", 100_000, 10_000, "spouse")],
      capitalLots: [
        {
          id: "c1",
          source: "1099-b",
          broker: "Broker",
          description: "Long-Term Stock Sale",
          term: "long",
          proceedsCents: d(150_000),
          costBasisCents: d(50_000),
        },
      ],
    },
    expected: {
      "federal.agiCents": d(500_000),
      "state.taxableIncomeCents": d(491_950),
      "state.localTaxCents": d(14_314),
      "state.totalTaxCents": d(42_424),
      "state.amountOwedCents": d(7_424),
    },
    expectedLines: { "14": d(1_200), "17": d(6_850), "21": d(26_110), "21b": d(2_000), "28": d(14_314) },
  },
  {
    id: "md-502-2026-hoh-senior-pension-kent",
    state: "MD",
    sourceCitation:
      "Comptroller of Maryland Form 502 Worksheet 13A (2026), $40,600 max pension exclusion and Kent County 3.30% local rate; https://www.marylandcomptroller.gov/",
    derivation:
      "Fed AGI $70,000 - $40,600 max 2026 pension exclusion = $29,400 MD AGI - $6,850 std ded - $4,200 exemptions ($3,200 + $1,000 senior) = $18,350 taxable; state tax $820 offset by $1,000 senior credit -> $0 state; Kent local $18,350 * 3.30% = $606; refund $1,800 - $606 = $1,194.",
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "MD",
      mdCounty: "Kent",
      roundingMode: "wholeDollar",
      primaryAge: 68,
      w2s: [batchCW2("w1", "MD", 25_000, 1_800)],
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "MD Employee Pension",
          box1GrossDistributionCents: d(45_000),
          box2aTaxableAmountCents: d(45_000),
          box7DistributionCode: "7",
        },
      ],
    },
    expected: {
      "state.taxableIncomeCents": d(18_350),
      "state.localTaxCents": d(606),
      "state.totalTaxCents": d(606),
      "state.refundCents": d(1_194),
    },
    expectedLines: { "10a": d(40_600), "17": d(6_850), "19": d(4_200), "21": d(820), "27": 0, "28": d(606) },
  },
  {
    id: "ma-form1-2026-single-stcg-rent",
    state: "MA",
    sourceCitation:
      "Massachusetts DOR Form 1 (2026), 5.00% Part B, 8.5% short-term capital gains, $2,000 FICA cap, and $4,000 rental deduction cap; https://www.mass.gov/info-details/massachusetts-personal-income-tax-rates",
    derivation:
      "Part B $90,000 - $4,400 exemption - $2,000 FICA - $4,000 rent = $79,600 * 5% = $3,980; STCG $10,000 * 8.5% = $850; total taxable $89,600; total tax $4,830; refund $5,000 - $4,830 = $170.",
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "MA",
      roundingMode: "wholeDollar",
      maRentPaidCents: d(12_000),
      w2s: [
        batchCW2("w1", "MA", 90_000, 5_000, "primary", { socialSecurityTaxWithheldCents: d(5_580), box6MedicareWithheldCents: d(1_305) }),
      ],
      capitalLots: [
        {
          id: "c1",
          source: "1099-b",
          broker: "Broker",
          description: "Short-Term Stock Sale",
          term: "short",
          proceedsCents: d(20_000),
          costBasisCents: d(10_000),
        },
      ],
    },
    expected: { "state.taxableIncomeCents": d(89_600), "state.totalTaxCents": d(4_830), "state.refundCents": d(170) },
    expectedLines: { "14": d(4_000), "2": d(3_980), "3": d(850), "5": d(4_830) },
  },
  {
    id: "ma-form1-2026-mfj-surtax-threshold",
    state: "MA",
    sourceCitation:
      "Massachusetts DOR 4% Surtax Threshold (2026), $1,107,750 indexed threshold; https://www.mass.gov/info-details/massachusetts-personal-income-tax-rates",
    derivation:
      "Wages $1,200,000 - $8,800 MFJ exemption - $2,000 FICA = $1,189,200 taxable; 5% base = $59,460; 4% surtax on ($1,189,200 - $1,107,750 = $81,450) = $3,258; total $62,718; refund $70,000 - $62,718 = $7,282.",
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "MA",
      roundingMode: "wholeDollar",
      w2s: [
        batchCW2("w1", "MA", 1_200_000, 70_000, "primary", {
          socialSecurityTaxWithheldCents: d(11_439),
          box6MedicareWithheldCents: d(17_400),
        }),
      ],
    },
    expected: { "state.taxableIncomeCents": d(1_189_200), "state.totalTaxCents": d(62_718), "state.refundCents": d(7_282) },
    expectedLines: { "2": d(59_460), "4": d(3_258), "5": d(62_718) },
  },
  {
    id: "ma-form1-2026-hoh-cftc-senior",
    state: "MA",
    sourceCitation:
      "Massachusetts DOR Form 1 (2026), HOH/dependent/age 65+ exemptions and $440 Child and Family Tax Credit; https://www.mass.gov/info-details/massachusetts-personal-income-tax-rates",
    derivation:
      "Wages $70,000 - $6,800 HOH - $1,000 dep - $700 age 65+ - $2,000 FICA = $59,500 taxable * 5% = $2,975; CFTC $440 refundable; refund $3,000 + $440 - $2,975 = $465.",
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "MA",
      roundingMode: "wholeDollar",
      primaryAge: 66,
      w2s: [
        batchCW2("w1", "MA", 70_000, 3_000, "primary", { socialSecurityTaxWithheldCents: d(4_340), box6MedicareWithheldCents: d(1_015) }),
      ],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 8, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
      },
    },
    expected: {
      "state.taxableIncomeCents": d(59_500),
      "state.totalTaxCents": d(2_975),
      "state.refundableCreditsCents": d(440),
      "state.refundCents": d(465),
    },
    expectedLines: { "2": d(2_975), "4c": d(440), "46": d(440) },
  },
  {
    id: "ny-it201-2026-single-rate-cut",
    state: "NY",
    sourceCitation:
      "NY DTF Form IT-201-I (2026), Ch. 59 Laws of 2025 middle-class rate cuts (3.9%-5.9% schedule); https://www.tax.ny.gov/forms/income_cur_forms.htm",
    derivation:
      "NY AGI $90,000 (no recapture <= $107,650) - $8,000 std ded = $82,000 taxable; 2026 single schedule $4,191 + 5.9% * ($82,000 - $80,650) = $4,270.65 -> $4,271; owed $271.",
    input: { taxYear: 2026, filingStatus: "single", state: "NY", roundingMode: "wholeDollar", w2s: [batchCW2("w1", "NY", 90_000, 4_000)] },
    expected: { "state.taxableIncomeCents": d(82_000), "state.totalTaxCents": d(4_271), "state.amountOwedCents": d(271) },
    expectedLines: { "33": d(90_000), "34": d(8_000), "38": d(82_000), "46": d(4_271) },
  },
  {
    id: "ny-it201-2026-mfj-nyc-pension",
    state: "NY",
    sourceCitation:
      "NY DTF Form IT-201-I (2026), $20,000 pension exclusion, NYS 2026 rate schedule, NYC resident tax, and NYC school tax credit; https://www.tax.ny.gov/forms/income_cur_forms.htm",
    derivation:
      "AGI $105,000 - $20,000 pension exclusion = $85,000 NY AGI - $16,050 std ded = $68,950 taxable; NYS $1,174 + 5.4% * $41,050 = $3,391; NYC $1,545 + 3.819% * $23,950 = $2,460; NYC school credits $125 + $145 = $270; payments $2,800 NYS + $2,200 NYC + $270 = $5,270; owed $581.",
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NY",
      roundingMode: "wholeDollar",
      primaryAge: 64,
      spouseAge: 62,
      nyLocalResidency: { nycFullYearResident: true },
      w2s: [batchCW2("w1", "NY", 80_000, 2_800, "primary", { box19NycWithheldCents: d(2_200) })],
      form1099Rs: [
        {
          id: "r1",
          owner: "primary",
          payer: "NY Pension",
          box1GrossDistributionCents: d(25_000),
          box2aTaxableAmountCents: d(25_000),
          box7DistributionCode: "7",
        },
      ],
    },
    expected: {
      "state.taxableIncomeCents": d(68_950),
      "state.localTaxCents": d(2_460),
      "state.totalTaxCents": d(5_851),
      "state.refundableCreditsCents": d(270),
      "state.amountOwedCents": d(581),
    },
    expectedLines: { "29": d(20_000), "46": d(3_391), "58": d(2_460), "69": d(125), "69a": d(145) },
  },
  {
    id: "ny-it201-2026-hoh-recapture",
    state: "NY",
    sourceCitation:
      "NY DTF Form IT-201-I (2026), HOH 2026 Tax Computation Worksheet benefit recapture above $107,650 NYAGI; https://www.tax.ny.gov/forms/income_cur_forms.htm",
    derivation:
      "NY AGI $130,000 - $11,200 HOH std ded - $1,000 dep = $117,800 taxable; bracket $5,564 + 5.9% * $10,150 = $6,163; recapture phase ($130k - $107,650)/$50k = 0.4470 * $787 benefit = $352; total $6,515; refund $7,000 - $6,515 = $485.",
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "NY",
      roundingMode: "wholeDollar",
      w2s: [batchCW2("w1", "NY", 130_000, 7_000)],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        dependents: [{ age: 10, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
      },
    },
    expected: { "state.taxableIncomeCents": d(117_800), "state.totalTaxCents": d(6_515), "state.refundCents": d(485) },
    expectedLines: { "34": d(11_200), "36": d(1_000), "38": d(117_800), "46": d(6_515) },
  },
  {
    id: "va-760-2026-single-std-deduction",
    state: "VA",
    sourceCitation:
      "Virginia Tax Form 760 (2026), $8,750 single standard deduction, $930 exemption, and tax table; https://www.tax.virginia.gov/individual-income-tax-rates",
    derivation:
      "VA AGI $60,000 - $8,750 std ded - $930 exemption = $50,320 taxable; VA tax table yields $2,635; owed $2,635 - $2,600 = $35.",
    input: { taxYear: 2026, filingStatus: "single", state: "VA", roundingMode: "wholeDollar", w2s: [batchCW2("w1", "VA", 60_000, 2_600)] },
    expected: { "state.taxableIncomeCents": d(50_320), "state.totalTaxCents": d(2_635), "state.amountOwedCents": d(35) },
    expectedLines: { "11": d(8_750), "12": d(930), "15": d(50_320), "18": d(2_635) },
  },
  {
    id: "va-760-2026-mfj-sta-max",
    state: "VA",
    sourceCitation:
      "Virginia Tax Form 760 (2026), $17,500 MFJ standard deduction and $259 Spouse Tax Adjustment cap; https://www.tax.virginia.gov/individual-income-tax-rates",
    derivation:
      "VA AGI $100,000 ($60k + $40k) - $17,500 std ded - $1,860 exemptions = $80,640 taxable; tax before STA $4,379 - $259 max STA = $4,120 net tax; refund $4,500 - $4,120 = $380.",
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "VA",
      roundingMode: "wholeDollar",
      w2s: [batchCW2("w1", "VA", 60_000, 2_700, "primary"), batchCW2("w2", "VA", 40_000, 1_800, "spouse")],
    },
    expected: { "state.taxableIncomeCents": d(80_640), "state.totalTaxCents": d(4_120), "state.refundCents": d(380) },
    expectedLines: { "11": d(17_500), "16": d(4_379), "17": d(259), "18": d(4_120) },
  },
  {
    id: "va-760-2026-single-senior-age-deduction",
    state: "VA",
    sourceCitation:
      "Virginia Tax Form 760 (2026), age 65+ deduction phaseout above $50,000 AFAGI and $800 age exemption; https://www.tax.virginia.gov/individual-income-tax-rates",
    derivation:
      "AFAGI $55,000 -> age deduction $12,000 - ($55,000 - $50,000) = $7,000; VAGI $48,000 - $8,750 std ded - $1,730 exemptions ($930 + $800) = $37,520 taxable; tax $1,899; refund $2,000 - $1,899 = $101.",
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "VA",
      roundingMode: "wholeDollar",
      primaryAge: 67,
      w2s: [batchCW2("w1", "VA", 55_000, 2_000)],
    },
    expected: { "state.taxableIncomeCents": d(37_520), "state.totalTaxCents": d(1_899), "state.refundCents": d(101) },
    expectedLines: { "4": d(7_000), "9": d(48_000), "12": d(1_730), "18": d(1_899) },
  },
  {
    id: "nc-d400-2026-single-flat-399",
    state: "NC",
    sourceCitation:
      "NCDOR Form D-400 (2026), 3.99% flat tax rate and $12,750 single standard deduction; https://www.ncdor.gov/taxes-forms/individual-income-tax/tax-rates-and-tables",
    derivation: "NC AGI $62,750 - $12,750 std ded = $50,000 taxable * 3.99% = $1,995; refund $2,100 - $1,995 = $105.",
    input: { taxYear: 2026, filingStatus: "single", state: "NC", roundingMode: "wholeDollar", w2s: [batchCW2("w1", "NC", 62_750, 2_100)] },
    expected: { "state.taxableIncomeCents": d(50_000), "state.totalTaxCents": d(1_995), "state.refundCents": d(105) },
    expectedLines: { "11": d(12_750), "14": d(50_000), "15": d(1_995) },
  },
  {
    id: "nc-d400-2026-mfj-child-deduction",
    state: "NC",
    sourceCitation:
      "NCDOR Form D-400 (2026), $25,500 MFJ standard deduction, $2,000/child deduction ($60k-$80k band), and 3.99% rate; https://www.ncdor.gov/taxes-forms/individual-income-tax/tax-rates-and-tables",
    derivation:
      "NC AGI $75,000 - $25,500 std ded - $4,000 child ded (2 kids) = $45,500 taxable * 3.99% = $1,815.45 -> $1,815; refund $2,000 - $1,815 = $185.",
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "NC",
      roundingMode: "wholeDollar",
      w2s: [batchCW2("w1", "NC", 75_000, 2_000)],
      federalDependentCredits: {
        primaryTin: "work_ssn",
        spouseTin: "work_ssn",
        dependents: [
          { age: 6, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
          { age: 9, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
        ],
      },
    },
    expected: { "state.taxableIncomeCents": d(45_500), "state.totalTaxCents": d(1_815), "state.refundCents": d(185) },
    expectedLines: { "10b": d(4_000), "11": d(25_500), "14": d(45_500), "15": d(1_815) },
  },
  {
    id: "nc-d400-2026-hoh-ss-treasury",
    state: "NC",
    sourceCitation:
      "NCDOR Form D-400 Schedule S (2026), full Social Security and U.S. Treasury interest deductions at 3.99% rate; https://www.ncdor.gov/taxes-forms/individual-income-tax/tax-rates-and-tables",
    derivation:
      "Fed AGI $57,300 ($40k wages + $15.3k taxable SS + $2k Treasury) - $17,300 Schedule S (S18 $2k + S19 $15.3k) - $19,125 HOH std ded = $20,875 taxable * 3.99% = $832.91 -> $833; refund $1,000 - $833 = $167.",
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "NC",
      roundingMode: "wholeDollar",
      primaryAge: 68,
      w2s: [batchCW2("w1", "NC", 40_000, 1_000)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(18_000) }],
      form1099Ints: [{ id: "i1", payer: "U.S. Treasury", box1InterestCents: 0, box3UsTreasuryInterestCents: d(2_000) }],
    },
    expected: {
      "federal.agiCents": d(57_300),
      "state.taxableIncomeCents": d(20_875),
      "state.totalTaxCents": d(833),
      "state.refundCents": d(167),
    },
    expectedLines: { S18: d(2_000), S19: d(15_300), "11": d(19_125), "14": d(20_875), "15": d(833) },
  },
];

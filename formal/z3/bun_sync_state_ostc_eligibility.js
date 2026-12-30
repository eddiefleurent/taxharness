import { borderStateWorksheetApplies, hasInvestmentOrPassiveIncome, isWageOnlyIncome } from "../../src/tax/states/ostc-eligibility.ts";
import { OSTC_RULES } from "../../src/tax/states/ostc-rules.ts";

const BUSINESS_ADDRESSES = ["Richmond, NC 27601", "Albany, NY 12207", "12 Main Street"];

const zeroDefaulted = (fields) => new Proxy(fields, { get: (target, key) => (key in target ? target[key] : 0) });
const ownerOf = (isSpouse) => (isSpouse ? "spouse" : "primary");
const when = (condition, item) => (condition ? [item] : []);

function returnInput(v) {
  const misc = {
    owner: ownerOf(v.misc_spouse),
    state: v.misc_border ? "NC" : "NY",
    subjectToSeTax: false,
    box6SubjectToSeTax: !v.box6_non_se,
    box1RentsCents: v.rents,
    box2RoyaltiesCents: v.royalties,
    box3OtherIncomeCents: v.misc_other,
    box8SubstitutePaymentsCents: v.substitute,
    box5FishingBoatProceedsCents: 0,
    box6MedicalHealthCarePaymentsCents: v.box6,
  };
  const savings = {
    owner: ownerOf(v.sa_spouse),
    accountType: v.sa_msa ? "archerMsa" : "hsa",
    distributionCode: v.sa_code6 ? "6" : "1",
    box1GrossDistributionCents: v.sa_gross,
    box2EarningsOnExcessCents: v.sa_earnings,
    qualifiedMedicalExpensesCents: v.sa_qualified,
    rolloverCents: 0,
    timelyExcessContributionWithdrawalCents: 0,
  };
  const business = zeroDefaulted({
    owner: ownerOf(v.biz_spouse),
    businessCityStateZip: BUSINESS_ADDRESSES[v.biz_loc],
    grossReceiptsCents: v.biz,
    otherExpenses: [],
  });
  return {
    taxYear: 2025,
    filingStatus: v.joint ? "mfj" : "mfs",
    roundingMode: v.mode,
    w2s: [
      { owner: "primary", state: "NC", box1WagesCents: v.w2_border, box12: [] },
      ...when(v.w2_other > 0, { owner: ownerOf(v.w2_other_spouse), state: "NY", box1WagesCents: v.w2_other, box12: [] }),
    ],
    form1099Ints: [
      { owner: "primary", box1InterestCents: v.interest, box8TaxExemptInterestCents: 0 },
      { owner: ownerOf(v.muni_spouse), box1InterestCents: 0, box8TaxExemptInterestCents: v.muni_int },
    ],
    form1099Divs: [
      { owner: "primary", box1aOrdinaryDividendsCents: v.dividends, exemptInterestDividendsCents: 0 },
      { owner: ownerOf(v.muni_spouse), box1aOrdinaryDividendsCents: 0, exemptInterestDividendsCents: v.muni_div },
    ],
    form1099Rs: [{ owner: "primary", box1GrossDistributionCents: v.pension }],
    form1099SAs: when(v.sa_gross > 0 || v.sa_msa, savings),
    ssa1099s: [{ recipient: ownerOf(v.ssa_spouse), box5NetBenefitsCents: v.ssa }],
    form1099Miscs: [misc],
    form1099Necs: when(v.nec > 0, { owner: "primary", state: v.nec_border ? "NC" : "NY", box1NonemployeeCompensationCents: v.nec }),
    form1099Ks: when(v.k_amount > 0, {
      owner: "primary",
      state: v.k_border ? "NC" : "NY",
      isPersonalOrNonBusiness: v.k_personal,
      box1aGrossAmountCents: v.k_amount,
    }),
    scheduleCBusinesses: when(v.biz !== 0, business),
    scheduleCOwner: "primary",
    scheduleCNetProfitCents: v.schc,
    scheduleCExpensesCents: 0,
    spouseScheduleCNetProfitCents: v.spouse_schc,
    capitalLots: when(v.lots, {}),
    scheduleEOrdinaryIncomeCents: v.sche,
    scheduleEProperties: when(v.properties, {}),
    k1s: when(v.k1, {}),
    passiveActivities: when(v.passive, {}),
    form4797Section1231GainCents: v.g4797,
    k1ShortTermCapitalGainCents: v.st_gain,
    k1LongTermCapitalGainCents: v.lt_gain,
  };
}

function actualFor(v) {
  const input = returnInput(v);
  const federal = {
    wagesCents: v.wages,
    agiCents: v.agi,
    ...(v.total_present ? { totalIncomeCents: v.total } : {}),
    ...(v.fed_se_present ? { primarySeProfitCents: v.fed_se } : {}),
  };
  const claiming = { entry: { state: "VA", residency: v.full_year ? "full_year" : "part_year" }, taxableIncomeCents: v.taxable };
  const other = {
    entry: {
      state: "NC",
      residency: "nonresident",
      apportionmentRatio: v.ratio_full ? 1 : 0.5,
      ...(v.source_present ? { stateSourceIncomeCents: v.source } : {}),
    },
  };
  return {
    investment: hasInvestmentOrPassiveIncome(input),
    wageOnly: isWageOnlyIncome(input, federal),
    border: borderStateWorksheetApplies(
      v.border_rule ? OSTC_RULES.VA : OSTC_RULES.NC,
      claiming,
      other,
      v.double_present ? v.double : undefined,
      input,
      federal,
      v.one_resident ? 1 : 2,
      v.one_nonresident ? 1 : 2,
    ),
  };
}

const { rows } = await Bun.stdin.json();
for (const { vector, expected } of rows) {
  const actual = actualFor(vector);
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) throw new Error(`OSTC eligibility ${JSON.stringify(vector)}: ${key} got ${actual[key]}, expected ${value}`);
  }
}
console.log(rows.length);

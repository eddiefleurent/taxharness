import { describe, expect, it } from "vitest";
import { d } from "../../src/tax/core/index.js";
import type { TaxReturnInputDraft } from "../../src/tax/core/schemas.js";
import { calculateReturnWithState } from "../../src/tax/core-engine.js";
import { resolveSyncStateModule } from "../../src/tax/states/index.js";
import { runProperty } from "../helpers/property-harness.js";

interface Ty2026HoldoutFixture {
  readonly id: string;
  readonly state: "WI" | "UT" | "KS" | "SC" | "AZ" | "GA";
  readonly sourceUrl: string;
  readonly sourceTitle: string;
  readonly derivation: readonly string[];
  readonly input: TaxReturnInputDraft;
  readonly expected: {
    readonly taxableIncomeCents: number;
    readonly totalTaxCents: number;
    readonly refundCents?: number;
    readonly amountOwedCents?: number;
  };
}

function w2(id: string, state: string, wagesDollars: number, stateWithheldDollars: number, owner: "primary" | "spouse" = "primary") {
  return {
    id,
    owner,
    employer: "Holdout Synthetic Employer",
    state,
    box1WagesCents: d(wagesDollars),
    box2FedWithheldCents: 0,
    box16StateWagesCents: d(wagesDollars),
    box17StateWithheldCents: d(stateWithheldDollars),
  };
}

function dep(age: number) {
  return {
    age,
    qualifyingChildUnder17: age < 17,
    tin: "work_ssn" as const,
    meetsCitizenshipRequirement: true,
    eicDetails: { birthYear: 2026 - age },
  };
}

const HOLDOUT_FIXTURES: readonly Ty2026HoldoutFixture[] = [
  {
    id: "wi-2026-single-salary-phaseout",
    state: "WI",
    sourceUrl: "https://www.revenue.wi.gov/Forms/2026/2026-Form1-Inst.pdf",
    sourceTitle: "Wisconsin 2026 Form 1 Instructions",
    derivation: [
      "AGI $60,000; single sliding std ded row [$60,000, $60,500) midpoint $60,250",
      "std ded = round($13,960 - ($60,250 - $20,120) * 12%) = $9,144",
      "exemptions = $700; taxable = $60,000 - $9,144 - $700 = $50,156",
      "tax table band [$50,100, $50,200) midpoint $50,150: $15,110*3.50% + $35,040*4.40% = $2,070.61 -> $2,071",
      "withheld $2,000; amount owed $71",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "WI",
      roundingMode: "wholeDollar",
      primaryAge: 38,
      w2s: [w2("wi-w1", "WI", 60_000, 2_000)],
    },
    expected: { taxableIncomeCents: d(50_156), totalTaxCents: d(2_071), amountOwedCents: d(71) },
  },
  {
    id: "wi-2026-mfj-two-earner-couple-credit-homeowner",
    state: "WI",
    sourceUrl: "https://www.revenue.wi.gov/Pages/Form/2026-TaxForms.aspx",
    sourceTitle: "Wisconsin 2026 Form 1 & Schedule 2 Instructions",
    derivation: [
      "MFJ wages $50,000 + $20,000 = $70,000; 1 dependent age 8",
      "std ded row [$70,000, $70,500) midpoint $70,250: round($25,840 - ($70,250 - $29,040) * 19.778%) = $17,689",
      "exemptions = 3 * $700 = $2,100; taxable = $70,000 - $17,689 - $2,100 = $50,211",
      "gross tax midpoint $50,250: $20,150*3.50% + $30,100*4.40% = $2,029.65",
      "married couple credit 3%*min($20,000,$16,000)=$480; homeowner credit 12%*min($3,000,$2,500)=$300",
      "net tax = round($2,029.65 - $780) = $1,250; withheld $1,800; refund $550",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "WI",
      roundingMode: "wholeDollar",
      primaryAge: 40,
      spouseAge: 39,
      w2s: [w2("wi-p", "WI", 50_000, 1_200, "primary"), w2("wi-s", "WI", 20_000, 600, "spouse")],
      federalDependentCredits: { dependents: [dep(8)] },
      scheduleA: { realEstateTaxesCents: d(3_000) },
    },
    expected: { taxableIncomeCents: d(50_211), totalTaxCents: d(1_250), refundCents: d(550) },
  },
  {
    id: "wi-2026-hoh-senior67-act15-retirement-ss",
    state: "WI",
    sourceUrl: "https://www.revenue.wi.gov/Forms/2026/2026-Form1-Inst.pdf",
    sourceTitle: "Wisconsin 2026 Form 1 Act 15 Retirement & SS Subtractions",
    derivation: [
      "HOH age 68; IRA $50,000 + SS $18,000 (fed taxable SS $15,300); fed AGI $65,300",
      "WI subtractions: SS $15,300 + Act 15 age 67+ retirement $24,000 = $39,300; WI income $26,000",
      "HOH std ded row [$26,000, $26,500) midpoint $26,250: round($18,030 - ($26,250 - $20,120) * 22.515%) = $16,650",
      "exemptions = 2 * $700 + $250 senior = $1,650; taxable = $26,000 - $16,650 - $1,650 = $7,700",
      "tax table band [$7,700, $7,800) midpoint $7,750: $7,750 * 3.50% = $271.25 -> $271; withheld $500; refund $229",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "WI",
      roundingMode: "wholeDollar",
      primaryAge: 68,
      form1099Rs: [
        {
          id: "wi-ira",
          payer: "Pension Trust",
          owner: "primary",
          iraSepSimple: true,
          box1GrossDistributionCents: d(50_000),
          box2aTaxableAmountCents: d(50_000),
          box7DistributionCode: "7",
          state: "WI",
          stateWithheldCents: d(500),
        },
      ],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(18_000) }],
      federalDependentCredits: { dependents: [dep(16)] },
    },
    expected: { taxableIncomeCents: d(7_700), totalTaxCents: d(271), refundCents: d(229) },
  },
  {
    id: "ut-2026-single-wages-ttc-phaseout",
    state: "UT",
    sourceUrl: "https://le.utah.gov/~2026/bills/static/SB0060.html",
    sourceTitle: "Utah 2026 General Session S.B. 60 (4.45% Rate)",
    derivation: [
      "Single wages $70,000; UT taxable $70,000; initial tax $70,000 * 4.45% = $3,115",
      "TTC = round(6% * $16,100) - round(1.3% * ($70,000 - $18,696)) = $966 - $667 = $299",
      "total tax = $3,115 - $299 = $2,816; withheld $2,600; amount owed $216",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "UT",
      roundingMode: "wholeDollar",
      primaryAge: 34,
      w2s: [w2("ut-w1", "UT", 70_000, 2_600)],
    },
    expected: { taxableIncomeCents: d(70_000), totalTaxCents: d(2_816), amountOwedCents: d(216) },
  },
  {
    id: "ut-2026-mfj-under6-ctc-and-dependent-exemption",
    state: "UT",
    sourceUrl: "https://le.utah.gov/~2026/bills/static/HB0290.html",
    sourceTitle: "Utah 2026 General Session H.B. 290 (Under-6 Child Tax Credit)",
    derivation: [
      "MFJ wages $65,000; 1 child age 4; initial tax round($65,000 * 4.45%) = $2,893",
      "TTC = round(6% * ($32,200 + $2,167)) - round(1.3% * ($65,000 - $37,392)) = $2,062 - $359 = $1,703",
      "under-6 CTC = $1,000 - 10% * ($65,000 - $61,000) = $600",
      "total tax = $2,893 - $1,703 - $600 = $590; withheld $1,500; refund $910",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "UT",
      roundingMode: "wholeDollar",
      primaryAge: 33,
      spouseAge: 32,
      w2s: [w2("ut-w2", "UT", 65_000, 1_500)],
      federalDependentCredits: { dependents: [dep(4)] },
    },
    expected: { taxableIncomeCents: d(65_000), totalTaxCents: d(590), refundCents: d(910) },
  },
  {
    id: "ut-2026-hoh-senior-social-security-credit",
    state: "UT",
    sourceUrl: "https://incometax.utah.gov/forms",
    sourceTitle: "Utah 2026 TC-40 Social Security Benefits Credit",
    derivation: [
      "HOH age 68 (born 1958, after 1952 cutoff); wages $50,000; SS $24,000 (taxable $20,400); dep age 20",
      "UT taxable = $70,400; initial tax round($70,400 * 4.45%) = $3,133",
      "fed std ded incl age 65+ add-on = $24,150 + $2,050 = $26,200",
      "TTC = round(6% * ($26,200 + $2,167)) - round(1.3% * ($70,400 - $28,045)) = $1,702 - $551 = $1,151",
      "SS credit (below $90,000 HOH threshold) = round(4.45% * $20,400) = $908",
      "total tax = $3,133 - $1,151 - $908 = $1,074; withheld $1,000; amount owed $74",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "UT",
      roundingMode: "wholeDollar",
      primaryAge: 68,
      w2s: [w2("ut-w3", "UT", 50_000, 1_000)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(24_000) }],
      federalDependentCredits: { dependents: [dep(20)] },
    },
    expected: { taxableIncomeCents: d(70_400), totalTaxCents: d(1_074), amountOwedCents: d(74) },
  },
  {
    id: "ks-2026-single-wages-and-treasury",
    state: "KS",
    sourceUrl: "https://www.ksrevenue.gov/pdf/ip26.pdf",
    sourceTitle: "Kansas 2026 Individual Income Tax Instruction Booklet (K-40)",
    derivation: [
      "Single wages $60,000 + US Treasury $2,000; KS subtracts $2,000",
      "std ded $3,605; personal exemption $9,160; taxable = $60,000 - $3,605 - $9,160 = $47,235",
      "tax = round($23,000 * 5.20% + $24,235 * 5.58%) = round($1,196 + $1,352.313) = $2,548",
      "withheld $2,500; amount owed $48",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "KS",
      roundingMode: "wholeDollar",
      primaryAge: 35,
      w2s: [w2("ks-w1", "KS", 60_000, 2_500)],
      form1099Ints: [{ id: "ks-t", payer: "US Treasury", owner: "primary", box1InterestCents: 0, box3UsTreasuryInterestCents: d(2_000) }],
    },
    expected: { taxableIncomeCents: d(47_235), totalTaxCents: d(2_548), amountOwedCents: d(48) },
  },
  {
    id: "ks-2026-mfj-newborn-exemption",
    state: "KS",
    sourceUrl: "https://www.ksrevenue.gov/forms-ii.html",
    sourceTitle: "Kansas 2026 K-40 Newborn & Dependent Exemptions",
    derivation: [
      "MFJ wages $90,000; 1 newborn age 0",
      "std ded $8,240; exemptions = $18,320 MFJ + $2,320 dep + $2,320 newborn = $22,960",
      "taxable = $90,000 - $8,240 - $22,960 = $58,800",
      "tax = round($46,000 * 5.20% + $12,800 * 5.58%) = round($2,392 + $714.24) = $3,106",
      "withheld $3,000; amount owed $106",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "KS",
      roundingMode: "wholeDollar",
      primaryAge: 31,
      spouseAge: 30,
      w2s: [w2("ks-w2", "KS", 90_000, 3_000)],
      federalDependentCredits: { dependents: [dep(0)] },
    },
    expected: { taxableIncomeCents: d(58_800), totalTaxCents: d(3_106), amountOwedCents: d(106) },
  },
  {
    id: "ks-2026-hoh-senior-social-security",
    state: "KS",
    sourceUrl: "https://www.ksrevenue.gov/pdf/ip26.pdf",
    sourceTitle: "Kansas 2026 K-40 Senior Standard Deduction & SS Exemption",
    derivation: [
      "HOH age 67; wages $25,000; SS $30,000 (100% exempt in KS); 1 dep age 14",
      "std ded = $6,180 HOH + $850 senior = $7,030",
      "exemptions = $9,160 + $2,320 HOH + $2,320 dep = $13,800",
      "taxable = $25,000 - $7,030 - $13,800 = $4,170; tax = round($4,170 * 5.20%) = $217",
      "withheld $600; refund $383",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "KS",
      roundingMode: "wholeDollar",
      primaryAge: 67,
      w2s: [w2("ks-w3", "KS", 25_000, 600)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(30_000) }],
      federalDependentCredits: { dependents: [dep(14)] },
    },
    expected: { taxableIncomeCents: d(4_170), totalTaxCents: d(217), refundCents: d(383) },
  },
  {
    id: "sc-2026-single-sciad-phaseout",
    state: "SC",
    sourceUrl: "https://dor.sc.gov/tax/individual-income",
    sourceTitle: "South Carolina 2026 Act 110 / Information Letter #26-23 (SCIAD)",
    derivation: [
      "Single wages $75,000; starts from Federal AGI $75,000",
      "SCIAD = $15,000 - floor(($35,000 * $1,500) / $55,000) * $10 = $15,000 - $9,540 = $5,460",
      "taxable = $75,000 - $5,460 = $69,540; tax table midpoint $69,550",
      "tax = round($69,550 * 5.21% - $966) = round($2,657.555) = $2,658; withheld $3,000; refund $342",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "SC",
      roundingMode: "wholeDollar",
      primaryAge: 36,
      w2s: [w2("sc-w1", "SC", 75_000, 3_000)],
    },
    expected: { taxableIncomeCents: d(69_540), totalTaxCents: d(2_658), refundCents: d(342) },
  },
  {
    id: "sc-2026-mfj-under6-two-wage-earner",
    state: "SC",
    sourceUrl: "https://dor.sc.gov/policy/index/advisory-opinions",
    sourceTitle: "South Carolina 2026 Act 110 / IL #26-23 SC1040",
    derivation: [
      "MFJ wages $60,000 + $40,000 = $100,000; 1 child age 4 (under 6)",
      "SCIAD = $30,000 - floor(($20,000 * $3,000) / $110,000) * $10 = $30,000 - $5,450 = $24,550",
      "dependent exemptions = 2 * $5,040 = $10,080; taxable = $100,000 - $24,550 - $10,080 = $65,370",
      "tax table midpoint $65,350: round($65,350 * 5.21% - $966) = $2,439",
      "two-wage earner credit = 0.7% * $40,000 = $280; net tax = $2,439 - $280 = $2,159; owed $159",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "SC",
      roundingMode: "wholeDollar",
      primaryAge: 34,
      spouseAge: 33,
      w2s: [w2("sc-p", "SC", 60_000, 1_200, "primary"), w2("sc-s", "SC", 40_000, 800, "spouse")],
      federalDependentCredits: { dependents: [dep(4)] },
    },
    expected: { taxableIncomeCents: d(65_370), totalTaxCents: d(2_159), amountOwedCents: d(159) },
  },
  {
    id: "sc-2026-hoh-ltcg-deduction-under30k",
    state: "SC",
    sourceUrl: "https://dor.sc.gov/tax/individual-income",
    sourceTitle: "South Carolina 2026 Act 110 Two-Bracket Rate Schedule & 44% LTCG",
    derivation: [
      "HOH wages $40,000 + LTCG $10,000 = $50,000 AGI; below $60,000 HOH SCIAD start",
      "SCIAD $22,500; 44% LTCG deduction $4,400; 1 dep age 12 exemption $5,040",
      "taxable = $50,000 - $22,500 - $4,400 - $5,040 = $18,060; tax table midpoint $18,050",
      "tax = round($18,050 * 1.99%) = round($359.195) = $359; withheld $500; refund $141",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "SC",
      roundingMode: "wholeDollar",
      primaryAge: 45,
      w2s: [w2("sc-w3", "SC", 40_000, 500)],
      capitalLots: [
        {
          id: "sc-ltcg",
          source: "1099-b",
          broker: "Broker",
          description: "Index ETF",
          term: "long",
          dateAcquired: "2020-01-15",
          dateSold: "2026-06-01",
          proceedsCents: d(20_000),
          costBasisCents: d(10_000),
        },
      ],
      federalDependentCredits: { dependents: [dep(12)] },
    },
    expected: { taxableIncomeCents: d(18_060), totalTaxCents: d(359), refundCents: d(141) },
  },
  {
    id: "az-2026-mfj-dependents-ltcg-charity",
    state: "AZ",
    sourceUrl: "https://www.azleg.gov/ars/43/01073-01.htm",
    sourceTitle: "Arizona HB 4168 / A.R.S. § 43-1073.01 & § 43-1041 (2026)",
    derivation: [
      "MFJ wages $80,000 + LTCG $8,000 = $88,000 AGI; cash charity $1,500 (cap $2,000)",
      "std ded $32,200 + charity $1,500 + 25% LTCG $2,000 = $35,700; taxable $52,300",
      "gross tax = round($52,300 * 2.50%) = $1,308",
      "dependent credit = $125 (age 10) + $25 (age 18) = $150; net tax $1,158; refund $42",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "AZ",
      roundingMode: "wholeDollar",
      primaryAge: 40,
      spouseAge: 39,
      w2s: [w2("az-w1", "AZ", 80_000, 1_200)],
      capitalLots: [
        {
          id: "az-ltcg",
          source: "1099-b",
          broker: "Broker",
          description: "Equity Fund",
          term: "long",
          dateAcquired: "2021-02-01",
          dateSold: "2026-05-01",
          proceedsCents: d(18_000),
          costBasisCents: d(10_000),
        },
      ],
      obbbDeductions: { nonItemizerCharitableCashCents: d(1_500) },
      federalDependentCredits: { dependents: [dep(10), dep(18)] },
    },
    expected: { taxableIncomeCents: d(52_300), totalTaxCents: d(1_158), refundCents: d(42) },
  },
  {
    id: "az-2026-single-senior65-ss-exempt",
    state: "AZ",
    sourceUrl: "https://www.azleg.gov/ars/43/01041.htm",
    sourceTitle: "Arizona HB 4168 Form 140 Senior & SS Subtractions (2026)",
    derivation: [
      "Single age 68; wages $50,000 + SS $20,000 (fed taxable $17,000); fed AGI $67,000",
      "AZ subtractions: SS $17,000 + std ded $16,100 + senior exemp $2,100 + OBBBA senior $6,000 = $41,200",
      "taxable = $67,000 - $41,200 = $25,800; tax = $25,800 * 2.50% = $645; withheld $800; refund $155",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "AZ",
      roundingMode: "wholeDollar",
      primaryAge: 68,
      w2s: [w2("az-w2", "AZ", 50_000, 800)],
      ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: d(20_000) }],
    },
    expected: { taxableIncomeCents: d(25_800), totalTaxCents: d(645), refundCents: d(155) },
  },
  {
    id: "az-2026-mfs-itemized-salt-cap-5000",
    state: "AZ",
    sourceUrl: "https://www.azleg.gov/ars/43/01042.htm",
    sourceTitle: "Arizona HB 4168 / A.R.S. § 43-1042(D) MFS $5,000 SALT Cap (2026)",
    derivation: [
      "MFS wages $150,000; mortgage $15,000 + SALT $8,000 + property tax $4,000",
      "HB 4168 A.R.S. § 43-1042(D) caps MFS SALT at $5,000 (not $10,000)",
      "AZ itemized = $15,000 + $5,000 = $20,000; taxable = $150,000 - $20,000 = $130,000",
      "tax = $130,000 * 2.50% = $3,250; withheld $3,000; amount owed $250",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "mfs",
      state: "AZ",
      roundingMode: "wholeDollar",
      primaryAge: 42,
      w2s: [w2("az-w3", "AZ", 150_000, 3_000)],
      scheduleA: { mortgageInterestCents: d(15_000), stateAndLocalTaxesCents: d(8_000), realEstateTaxesCents: d(4_000) },
    },
    expected: { taxableIncomeCents: d(130_000), totalTaxCents: d(3_250), amountOwedCents: d(250) },
  },
  {
    id: "ga-2026-single-wages-529",
    state: "GA",
    sourceUrl: "https://dor.georgia.gov/taxes/individual-taxes",
    sourceTitle: "Georgia HB 463 2026 Form 500 (4.99% Rate, $15,000 Std Ded)",
    derivation: [
      "Single wages $65,000; Path2College 529 deduction $4,000; GA AGI $61,000",
      "std ded $15,000; taxable = $61,000 - $15,000 = $46,000",
      "tax = round($46,000 * 4.99%) = round($2,295.40) = $2,295; withheld $2,000; amount owed $295",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "single",
      state: "GA",
      roundingMode: "wholeDollar",
      primaryAge: 36,
      w2s: [w2("ga-w1", "GA", 65_000, 2_000)],
      ga529ContributionCents: d(4_000),
    },
    expected: { taxableIncomeCents: d(46_000), totalTaxCents: d(2_295), amountOwedCents: d(295) },
  },
  {
    id: "ga-2026-mfj-dependents-young-child-credit",
    state: "GA",
    sourceUrl: "https://dor.georgia.gov/it-511-individual-income-tax-instruction-booklet",
    sourceTitle: "Georgia HB 463 & HB 136 2026 Form 500 & Young Child Credit",
    derivation: [
      "MFJ wages $100,000; 2 dependents (age 3 and age 9)",
      "std ded $30,000; dependent exemptions = 2 * $5,000 = $10,000; taxable $60,000",
      "gross tax = $60,000 * 4.99% = $2,994; young child credit (age 3 < 6) = $250",
      "net tax = $2,994 - $250 = $2,744; withheld $2,800; refund $56",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "mfj",
      state: "GA",
      roundingMode: "wholeDollar",
      primaryAge: 35,
      spouseAge: 34,
      w2s: [w2("ga-w2", "GA", 100_000, 2_800)],
      federalDependentCredits: { dependents: [dep(3), dep(9)] },
    },
    expected: { taxableIncomeCents: d(60_000), totalTaxCents: d(2_744), refundCents: d(56) },
  },
  {
    id: "ga-2026-hoh-senior65-retirement-exclusion",
    state: "GA",
    sourceUrl: "https://dor.georgia.gov/taxes/individual-taxes",
    sourceTitle: "Georgia 2026 Form 500 Senior Retirement Income Exclusion",
    derivation: [
      "HOH age 66; wages $30,000 + IRA $40,000 = $70,000 AGI; 1 dep age 19",
      "retirement exclusion (cap $65,000) = $40,000 IRA + $5,000 earned cap = $45,000; GA AGI $25,000",
      "std ded $15,000 + dep exemption $5,000 = $20,000; taxable = $5,000",
      "tax = round($5,000 * 4.99%) = round($249.50) = $250; withheld $200; amount owed $50",
    ],
    input: {
      taxYear: 2026,
      filingStatus: "hoh",
      state: "GA",
      roundingMode: "wholeDollar",
      primaryAge: 66,
      w2s: [w2("ga-w3", "GA", 30_000, 200)],
      form1099Rs: [
        {
          id: "ga-ira",
          payer: "Custodian",
          owner: "primary",
          iraSepSimple: true,
          box1GrossDistributionCents: d(40_000),
          box2aTaxableAmountCents: d(40_000),
          box7DistributionCode: "7",
          state: "GA",
        },
      ],
      federalDependentCredits: { dependents: [dep(19)] },
    },
    expected: { taxableIncomeCents: d(5_000), totalTaxCents: d(250), amountOwedCents: d(50) },
  },
];

describe("TY2026 state DOR holdout fixtures: WI, UT, KS, SC, AZ, GA", () => {
  it("contains 18 independently cited 2026 holdout fixtures (3 per state) using official .gov URLs", () => {
    expect(HOLDOUT_FIXTURES).toHaveLength(18);
    const counts = new Map<string, number>();
    for (const fixture of HOLDOUT_FIXTURES) {
      expect(fixture.sourceUrl).toMatch(/^https:\/\/[a-z0-9.-]+\.gov\//i);
      expect(fixture.derivation.length).toBeGreaterThanOrEqual(3);
      expect(fixture.input.taxYear).toBe(2026);
      counts.set(fixture.state, (counts.get(fixture.state) ?? 0) + 1);
    }
    expect([...counts.entries()].sort()).toEqual([
      ["AZ", 3],
      ["GA", 3],
      ["KS", 3],
      ["SC", 3],
      ["UT", 3],
      ["WI", 3],
    ]);
  });

  for (const fixture of HOLDOUT_FIXTURES) {
    it(`matches ${fixture.id} to exact statutory dollars`, () => {
      const result = calculateReturnWithState(fixture.input, resolveSyncStateModule);
      expect(result.invariants).toEqual([]);
      expect(result.state.code).toBe(fixture.state);
      expect(result.state.taxableIncomeCents).toBe(fixture.expected.taxableIncomeCents);
      expect(result.state.totalTaxCents).toBe(fixture.expected.totalTaxCents);
      if (fixture.expected.refundCents !== undefined) {
        expect(result.state.refundCents).toBe(fixture.expected.refundCents);
        expect(result.state.amountOwedCents).toBe(0);
      }
      if (fixture.expected.amountOwedCents !== undefined) {
        expect(result.state.amountOwedCents).toBe(fixture.expected.amountOwedCents);
        expect(result.state.refundCents).toBe(0);
      }
    });
  }

  it("caps Arizona TY2026 itemized SALT at $5,000 for MFS and $10,000 for other statuses (A.R.S. § 43-1042(D))", () => {
    runProperty({
      name: "AZ_2026_SALT_CAP_BY_FILING_STATUS",
      runs: 40,
      baseSeed: 0xa2_2026,
      generate: (rng) => ({
        status: rng.pick(["single", "mfj", "hoh", "mfs"] as const),
        wages: rng.int(120_000, 250_000),
        stateTax: rng.int(3_000, 14_000),
        realEstate: rng.int(2_000, 10_000),
        mortgage: rng.int(33_000, 45_000),
      }),
      check: ({ status, wages, stateTax, realEstate, mortgage }) => {
        const result = calculateReturnWithState(
          {
            taxYear: 2026,
            filingStatus: status,
            state: "AZ",
            roundingMode: "wholeDollar",
            w2s: [w2("az-prop", "AZ", wages, 0)],
            scheduleA: { mortgageInterestCents: d(mortgage), stateAndLocalTaxesCents: d(stateTax), realEstateTaxesCents: d(realEstate) },
          },
          resolveSyncStateModule,
        );
        const cap = status === "mfs" ? 5_000 : 10_000;
        const expectedDeduction = mortgage + Math.min(stateTax + realEstate, cap);
        const expectedTaxable = wages - expectedDeduction;
        expect(result.state.taxableIncomeCents).toBe(d(expectedTaxable));
        expect(result.state.totalTaxCents).toBe(d(Math.floor(expectedTaxable * 0.025 + 0.5)));
      },
    });
  });
});

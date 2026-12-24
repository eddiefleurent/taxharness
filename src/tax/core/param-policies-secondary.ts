import type { AmendmentExpectation, ParamAmendment, ParamIndexingPolicy } from "./param-policy-types.js";
import type { TaxYear } from "./schemas.js";

export const OBBBA_2025 = "OBBBA Pub. L. 119-21 (2025)";
export const OBBBA_2026 = "OBBBA Pub. L. 119-21 (2026)";
export const amend = (citation: string, expect: AmendmentExpectation): ParamAmendment => ({ citation, expect });
export const indexed = (statute: string, amendedYears?: Partial<Record<TaxYear, ParamAmendment>>): ParamIndexingPolicy =>
  amendedYears ? { kind: "indexed", statute, amendedYears } : { kind: "indexed", statute };
export const frozen = (
  statute: string,
  frozenSinceYear?: number,
  amendedYears?: Partial<Record<TaxYear, ParamAmendment>>,
  indexedAfterYear?: number,
): ParamIndexingPolicy => ({
  kind: "statutory_frozen",
  statute,
  ...(indexedAfterYear !== undefined ? { indexedAfterYear } : {}),
  ...(frozenSinceYear !== undefined ? { frozenSinceYear } : {}),
  ...(amendedYears ? { amendedYears } : {}),
});

const isStatus = (path: string, status: string): boolean => path.includes(`.${status}.`) || path.endsWith(`.${status}`);

const FORM_2210_QUARTERLY_EXPECTED: Record<2023 | 2024 | 2025 | 2026, readonly [number, number, number, number]> = {
  2023: [700, 700, 700, 800],
  2024: [800, 800, 800, 800],
  2025: [700, 700, 700, 700],
  2026: [700, 600, 700, 700],
};

const quarterMatches =
  (year: 2023 | 2024 | 2025 | 2026) =>
  (_from: number | undefined, to: number | undefined, path: string): boolean => {
    const idx = Number(path.split(".").at(-1));
    return Number.isInteger(idx) && to === FORM_2210_QUARTERLY_EXPECTED[year][idx];
  };

const FORM_8962_2026_TIERS: readonly Record<string, number>[] = [
  { minFplPercent: 0, maxFplPercent: 133, startBps: 210, endBps: 210 },
  { minFplPercent: 133, maxFplPercent: 150, startBps: 314, endBps: 419 },
  { minFplPercent: 150, maxFplPercent: 200, startBps: 419, endBps: 660 },
  { minFplPercent: 200, maxFplPercent: 250, startBps: 660, endBps: 844 },
  { minFplPercent: 250, maxFplPercent: 300, startBps: 844, endBps: 996 },
  { minFplPercent: 300, maxFplPercent: 400, startBps: 996, endBps: 996 },
];

const form8962Tier2026Matches = (_from: number | undefined, to: number | undefined, path: string): boolean => {
  const parts = path.split(".");
  const idx = Number(parts[2]);
  const field = parts[3];
  return field !== undefined && to === FORM_8962_2026_TIERS[idx]?.[field];
};

export const SECONDARY_FEDERAL_PARAM_POLICIES: Record<string, ParamIndexingPolicy> = {
  "individualBreaks.educatorExpenseCapCents": indexed("IRC § 62(d)(3)", {
    2023: amend("Rev. Proc. 2022-38 rounded $50-increment educator cap unchanged at $300", 30_000),
    2024: amend("Rev. Proc. 2023-34 rounded $50-increment educator cap unchanged at $300", 30_000),
    2025: amend("Rev. Proc. 2024-40 rounded $50-increment educator cap unchanged at $300", 30_000),
  }),
  "individualBreaks.studentLoanInterestMaxCents": frozen("IRC § 221(b)(1)", 2001),
  "individualBreaks.studentLoanPhaseout.*.startCents": indexed("IRC § 221(f)", {
    2026: amend("Rev. Proc. 2025-32 single/hoh $5k-rounded threshold unchanged at $85,000; MFJ $175,000", (_f, to, p) =>
      isStatus(p, "mfj") ? to === 17_500_000 : to === 8_500_000,
    ),
  }),
  "individualBreaks.studentLoanPhaseout.*.endCents": indexed("IRC § 221(f)", {
    2026: amend("Rev. Proc. 2025-32 single/hoh $5k-rounded ceiling unchanged at $100,000; MFJ $205,000", (_f, to, p) =>
      isStatus(p, "mfj") ? to === 20_500_000 : to === 10_000_000,
    ),
  }),
  "individualBreaks.saversContributionBaseCents": frozen("IRC § 25B(a)", 2002),
  "individualBreaks.saversCredit.*.fiftyPercentCents": indexed("IRC § 25B(b)(3)"),
  "individualBreaks.saversCredit.*.twentyPercentCents": indexed("IRC § 25B(b)(3)"),
  "individualBreaks.saversCredit.*.tenPercentCents": indexed("IRC § 25B(b)(3)"),
  "individualBreaks.adoption.maxCreditCents": indexed("IRC § 23(h)"),
  "individualBreaks.adoption.phaseoutStartCents": indexed("IRC § 23(h)"),
  "individualBreaks.adoption.phaseoutEndCents": indexed("IRC § 23(h)"),
  "individualBreaks.adoption.refundableCapCents": frozen(
    "IRC § 23(a)(4)",
    undefined,
    { 2025: amend(`${OBBBA_2025} enacted $5,000 refundable adoption credit cap`, (from, to) => from === 0 && to === 500_000) },
    2025,
  ),
  "individualBreaks.adoption.carryforwardYears": frozen("IRC § 23(c)(2)", 1997),
  "individualBreaks.seRetirement.section415cLimitCents": indexed("IRC § 415(d)"),
  "individualBreaks.seRetirement.electiveDeferral402gCents": indexed("IRC § 402(g)(4)"),
  "individualBreaks.seRetirement.catchUp50PlusCents": indexed("IRC § 414(v)(2)(C)", {
    2024: amend("Notice 2023-75 rounded $500-increment catch-up unchanged at $7,500", 750_000),
    2025: amend("Notice 2024-80 rounded $500-increment catch-up unchanged at $7,500", 750_000),
  }),
  "individualBreaks.seRetirement.superCatchUp60To63Cents": frozen(
    "IRC § 414(v)(2)(E)",
    undefined,
    {
      2025: amend("SECURE 2.0 § 109 enacted $11,250 age 60-63 catch-up limit", (from, to) => from === 0 && to === 1_125_000),
      2026: amend("Notice 2025-67 age 60-63 catch-up unchanged at $11,250", 1_125_000),
    },
    2025,
  ),
  "individualBreaks.seRetirement.simpleIraDeferralCapCents": indexed("IRC § 408(p)(2)(E)"),
  "individualBreaks.seRetirement.simpleIraCatchUp50PlusCents": indexed("IRC § 414(v)(2)(B)(ii) & (C)", {
    2024: amend("Notice 2023-75 rounded $500-increment SIMPLE catch-up unchanged at $3,500", 350_000),
    2025: amend("Notice 2024-80 rounded $500-increment SIMPLE catch-up unchanged at $3,500", 350_000),
  }),
  "individualBreaks.seRetirement.simpleIraSuperCatchUp60To63Cents": frozen(
    "IRC § 414(v)(2)(E)(ii)",
    undefined,
    {
      2025: amend("SECURE 2.0 § 109 enacted $5,250 SIMPLE age 60-63 catch-up limit", (from, to) => from === 0 && to === 525_000),
      2026: amend("Notice 2025-67 SIMPLE age 60-63 catch-up unchanged at $5,250", 525_000),
    },
    2025,
  ),
  "individualBreaks.seRetirement.simpleApplicableIraDeferralCapCents": frozen(
    "SECURE 2.0 § 117 / IRC § 408(p)(2)(E)(i)(I) & (II)",
    undefined,
    {
      2024: amend("SECURE 2.0 § 117 applicable SIMPLE limit $17,600", (from, to) => from === 0 && to === 1_760_000),
      2025: amend("Notice 2024-80 applicable SIMPLE limit unchanged at $17,600", 1_760_000),
      2026: amend("Notice 2025-67 applicable SIMPLE limit increased to $18,100", 1_810_000),
    },
    2025,
  ),
  "individualBreaks.seRetirement.simpleApplicableIraCatchUp50PlusCents": frozen(
    "SECURE 2.0 § 117(b) / IRC § 414(v)(2)(B)(iii)",
    undefined,
    {
      2024: amend("SECURE 2.0 § 117(b) applicable SIMPLE catch-up $3,850", (from, to) => from === 0 && to === 385_000),
      2025: amend("Notice 2024-80 applicable SIMPLE catch-up unchanged at $3,850", 385_000),
      2026: amend("Notice 2025-67 applicable SIMPLE catch-up unchanged at $3,850", 385_000),
    },
    2025,
  ),
  "individualBreaks.seRetirement.simpleApplicableIraSuperCatchUp60To63Cents": frozen(
    "SECURE 2.0 § 109 / IRC § 414(v)(2)(E)(ii)",
    undefined,
    {
      2025: amend(
        "Notice 2024-80 SIMPLE age 60-63 catch-up $5,250 applies to applicable plans",
        (from, to) => from === 0 && to === 525_000,
      ),
      2026: amend("Notice 2025-67 SIMPLE age 60-63 catch-up unchanged at $5,250", 525_000),
    },
    2025,
  ),
  "individualBreaks.seRetirement.mandatoryRothCatchUpFicaThresholdCents": frozen(
    "IRC § 414(v)(7)",
    undefined,
    {
      2026: amend(
        "SECURE 2.0 § 603 / Notice 2025-67 effective 2026 $150,000 FICA threshold",
        (from, to) => from === 0 && to === 15_000_000,
      ),
    },
    2026,
  ),
  "individualBreaks.ira.contributionLimitCents": indexed("IRC § 219(b)(5)(C)", {
    2025: amend("Notice 2024-80 rounded $500-increment IRA limit unchanged at $7,000", 700_000),
  }),
  "individualBreaks.ira.catchUpLimitCents": frozen(
    "IRC § 219(b)(5)(B)(ii)",
    2006,
    {
      2024: amend("SECURE 2.0 § 108 / Notice 2023-75 rounded $100-increment IRA catch-up unchanged at $1,000", 100_000),
      2025: amend("Notice 2024-80 rounded $100-increment IRA catch-up unchanged at $1,000", 100_000),
    },
    2023,
  ),
  "individualBreaks.ira.byStatus.indexed.coveredPhaseout.startCents": indexed("IRC § 219(g)(3)(B)"),
  "individualBreaks.ira.byStatus.indexed.coveredPhaseout.endCents": indexed("IRC § 219(g)(3)(B)"),
  "individualBreaks.ira.byStatus.indexed.nonCoveredSpouseCoveredPhaseout.startCents": indexed("IRC § 219(g)(7)"),
  "individualBreaks.ira.byStatus.indexed.nonCoveredSpouseCoveredPhaseout.endCents": indexed("IRC § 219(g)(7)"),
  "individualBreaks.ira.byStatus.indexed.rothPhaseout.startCents": indexed("IRC § 408A(c)(3)(C)"),
  "individualBreaks.ira.byStatus.indexed.rothPhaseout.endCents": indexed("IRC § 408A(c)(3)(C)"),
  "individualBreaks.ira.byStatus.mfs.coveredPhaseout.startCents": frozen("IRC § 219(g)(3)(B)(iii)", 1986),
  "individualBreaks.ira.byStatus.mfs.coveredPhaseout.endCents": frozen("IRC § 219(g)(3)(B)(iii)", 1986),
  "individualBreaks.ira.byStatus.mfs.nonCoveredSpouseCoveredPhaseout.startCents": frozen("IRC § 219(g)(3)(B)(iii)", 1986),
  "individualBreaks.ira.byStatus.mfs.nonCoveredSpouseCoveredPhaseout.endCents": frozen("IRC § 219(g)(3)(B)(iii)", 1986),
  "individualBreaks.ira.byStatus.mfs.rothPhaseout.startCents": frozen("IRC § 408A(c)(3)(B)(ii)", 1998),
  "individualBreaks.ira.byStatus.mfs.rothPhaseout.endCents": frozen("IRC § 408A(c)(3)(B)(ii)", 1998),
  "individualBreaks.qcdAnnualCapCents": frozen("IRC § 408(d)(8)(A) & (G) (SECURE 2.0 § 307 indexing from 2024)", 2006, undefined, 2023),
  "individualBreaks.form4562.section179.*.dollarLimitCents": indexed("IRC § 179(b)(6)"),
  "individualBreaks.form4562.section179.*.phaseoutThresholdCents": indexed("IRC § 179(b)(6)"),
  "individualBreaks.form4562.section179.*.allocationSharePercent": frozen("IRC § 179(b)(4)", 1981),
  "individualBreaks.form4562.bonusDepreciation.defaultRatePercent": frozen("IRC § 168(k)(6)", undefined, {
    2023: amend("TCJA § 13201 scheduled bonus depreciation step-down to 80%", (from, to) => from === 100 && to === 80),
    2024: amend("TCJA § 13201 scheduled bonus depreciation step-down to 60%", (from, to) => from === 80 && to === 60),
    2025: amend(`${OBBBA_2025} restored permanent 100% bonus depreciation`, (from, to) => from === 60 && to === 100),
  }),
  "individualBreaks.form4562.bonusDepreciation.preJan20RatePercent": frozen("IRC § 168(k)(6)", undefined, {
    2025: amend(
      `${OBBBA_2025} transition 40% rate for property acquired before Jan 20, 2025`,
      (from, to) => from === undefined && to === 40,
    ),
    2026: amend(
      "TCJA § 13201 scheduled 20% phase-down for property acquired on or before Jan 19, 2025 placed in service in 2026 (IRS Notice 2026-11)",
      (from, to) => from === 40 && to === 20,
    ),
  }),
  ...Object.fromEntries(
    [
      "heavySuvSection179CapCents",
      "passengerAutoYear1WithBonusCents",
      "passengerAutoYear1WithoutBonusCents",
      "passengerAutoYear2Cents",
      "passengerAutoYear3Cents",
      "passengerAutoYear4PlusCents",
    ].map((k) => [`individualBreaks.form4562.irc280f.${k}`, indexed("IRC § 280F(d)(7) & § 179(b)(5)(A)")]),
  ),
  ...Object.fromEntries(
    ["partIRatePercent", "batteryStorageMinKwh", "fuelCellCapPerHalfKwCents", "exteriorDoorsMaxCapCents"].map((k) => [
      `individualBreaks.form5695.${k}`,
      frozen("IRC § 25C & § 25D", 2022),
    ]),
  ),
  "individualBreaks.form5695.partIIRatePercent": frozen("IRC § 25C(a)", 2022, {
    2023: amend("IRA Pub. L. 117-169 § 13301(b) increased section 25C credit rate from 10% to 30%", (from, to) => from === 10 && to === 30),
  }),
  "individualBreaks.form5695.generalAnnualCapCents": frozen("IRC § 25C(b)(1)", 2022, {
    2023: amend(
      "IRA Pub. L. 117-169 § 13301(b) replaced $500 lifetime limit with $1,200 annual general limit",
      (from, to) => from === 50_000 && to === 120_000,
    ),
  }),
  "individualBreaks.form5695.exteriorDoorPerDoorCapCents": frozen("IRC § 25C(b)(2)", 2022, {
    2023: amend("IRA Pub. L. 117-169 § 13301(b) introduced $250 per-door annual limit", (from, to) => from === 50_000 && to === 25_000),
  }),
  "individualBreaks.form5695.windowsAndSkylightsCapCents": frozen("IRC § 25C(b)(3)", 2022, {
    2023: amend(
      "IRA Pub. L. 117-169 § 13301(b) replaced $200 lifetime windows limit with $600 annual limit",
      (from, to) => from === 20_000 && to === 60_000,
    ),
  }),
  "individualBreaks.form5695.homeEnergyAuditCapCents": frozen("IRC § 25C(b)(6)", 2022, {
    2023: amend(
      "IRA Pub. L. 117-169 § 13301(e) added $150 home energy audit credit starting in 2023",
      (from, to) => from === 0 && to === 15_000,
    ),
  }),
  "individualBreaks.form5695.residentialEnergyPropertyItemCapCents": frozen("IRC § 25C(b)(4)", 2022, {
    2023: amend(
      "IRA Pub. L. 117-169 § 13301(b) increased residential energy property item cap from $300 to $600",
      (from, to) => from === 30_000 && to === 60_000,
    ),
  }),
  "individualBreaks.form5695.furnaceOrBoilerCapCents": frozen("IRC § 25C(b)(3)(B) & (b)(4)", 2022, {
    2023: amend(
      "IRA Pub. L. 117-169 § 13301(b) increased furnace/boiler cap from $150 to $600",
      (from, to) => from === 15_000 && to === 60_000,
    ),
  }),
  "individualBreaks.form5695.heatPumpAndBiomassAnnualCapCents": frozen("IRC § 25C(b)(5)", 2022, {
    2023: amend(
      "IRA Pub. L. 117-169 § 13301(b) created separate $2,000 annual heat pump and biomass cap",
      (from, to) => from === 30_000 && to === 200_000,
    ),
  }),
  "individualBreaks.form8815Phaseout.*.startCents": indexed("IRC § 135(b)(2)(B)"),
  "individualBreaks.form8815Phaseout.*.endCents": indexed("IRC § 135(b)(2)(B)"),
  "healthGiving.sources.hhsPovertyYear": indexed("42 U.S.C. § 9902(2) annual HHS Poverty Guidelines year"),
  "healthGiving.ltcAgeCaps.*": indexed("IRC § 213(d)(10)(B)"),
  "healthGiving.acceleratedDeathBenefitDailyPerDiemCapCents": indexed("IRC § 7702B(d)(4)"),
  "healthGiving.qcdSplitInterestCapCents": frozen(
    "IRC § 408(d)(8)(F)",
    undefined,
    { 2023: amend("SECURE 2.0 § 307 enacted $50,000 one-time split-interest QCD cap", (from, to) => from === 0 && to === 5_000_000) },
    2023,
  ),
  "healthGiving.volunteerMileageRateCentsPerMile": frozen("IRC § 170(i)", 1998),
  "healthGiving.ableAnnualBaseCapCents": indexed("IRC § 529A(b)(2)(B) & § 2503(b)", {
    2026: amend("Rev. Proc. 2025-32 rounded $1,000-increment gift tax annual exclusion unchanged at $19,000", 1_900_000),
  }),
  "healthGiving.ablePovertyLine.*": indexed("IRC § 529A(b)(2)(B)(ii) / HHS Poverty Guidelines"),
  "businessInvestor.mileage.centsPerMileTenths": indexed("IRC § 162 / annual IRS standard mileage rate notices"),
  "businessInvestor.mileage.secondHalfCentsPerMileTenths": frozen("Announcement 2022-13 midyear 2022 mileage adjustment", undefined, {
    2023: amend("Announcement 2022-13 midyear adjustment applied only to H2 2022", "removed"),
    2026: amend("Announcement 2026-11 midyear adjustment applied to H2 2026 (76 cents/mile)", 760),
  }),
  "businessInvestor.section195.immediateDeductionCapCents": frozen("IRC § 195(b)(1)(A)", 2004),
  "businessInvestor.section195.phaseoutThresholdCents": frozen("IRC § 195(b)(1)(A)", 2004),
  "businessInvestor.section195.amortizationMonths": frozen("IRC § 195(b)(1)(B)", 2004),
  "businessInvestor.pmiPhaseout.*.startCents": frozen("IRC § 163(h)(3)(E)", 2007),
  "businessInvestor.pmiPhaseout.*.stepCents": frozen("IRC § 163(h)(3)(E)", 2007),
  "businessInvestor.pmiPhaseout.*.endCents": frozen("IRC § 163(h)(3)(E)", 2007),
  "businessInvestor.pmiPhaseout.*.maxSteps": frozen("IRC § 163(h)(3)(E)", 2007),
  "businessInvestor.section1244CapCents.*": frozen("IRC § 1244(b)", 1978),
  "businessInvestor.form982PrincipalResidence.capCents.*": frozen("IRC § 108(a)(1)(E) & § 108(h)(2)", 2021, {
    2026: amend("IRC § 108(a)(1)(E) qualified principal residence indebtedness exclusion expired after 2025", 0),
  }),
  "eic.creditRateBps.*": frozen("IRC § 32(b)(1)", 2009),
  "eic.phaseoutRateBps.*": frozen("IRC § 32(b)(1)", 2009),
  "eic.investmentIncomeLimitCents": indexed("IRC § 32(i) & § 32(j)"),
  "eic.earnedIncomeAmountCents.*": indexed("IRC § 32(j)"),
  "eic.maxCreditCents.*": indexed("IRC § 32(j)"),
  "eic.phaseoutStartOtherCents.*": indexed("IRC § 32(j)"),
  "eic.phaseoutStartJointCents.*": indexed("IRC § 32(j)"),
  "eic.completedPhaseoutOtherCents.*": indexed("IRC § 32(j)"),
  "eic.completedPhaseoutJointCents.*": indexed("IRC § 32(j)"),
  "form8962.fpl.*.baseCents": indexed("IRC § 36B(d)(3) / HHS Poverty Guidelines"),
  "form8962.fpl.*.incrementCents": indexed("IRC § 36B(d)(3) / HHS Poverty Guidelines"),
  "form8962.tiers.*.minFplPercent": frozen("IRC § 36B(b)(3)(A)", 2021, {
    2026: amend("Expiration of ARPA/IRA enhanced PTC tiers restores statutory 2026 FPL bands", form8962Tier2026Matches),
  }),
  "form8962.tiers.*.maxFplPercent": frozen("IRC § 36B(b)(3)(A)", 2021, {
    2026: amend("Expiration of ARPA/IRA enhanced PTC tiers restores statutory 2026 FPL bands", form8962Tier2026Matches),
  }),
  "form8962.tiers.*.startBps": frozen("IRC § 36B(b)(3)(A)", 2021, {
    2026: amend("Expiration of ARPA/IRA enhanced PTC tiers restores Rev. Proc. 2025-25 2026 percentages", form8962Tier2026Matches),
  }),
  "form8962.tiers.*.endBps": frozen("IRC § 36B(b)(3)(A)", 2021, {
    2026: amend("Expiration of ARPA/IRA enhanced PTC tiers restores Rev. Proc. 2025-25 2026 percentages", form8962Tier2026Matches),
  }),
  "form8962.atOrAbove400Bps": frozen("IRC § 36B(b)(3)(A)(iii)", 2021, {
    2026: amend("Expiration of ARPA/IRA enhanced PTC restores 400% FPL eligibility cliff in 2026", "removed"),
  }),
  "form8962.repaymentCaps.*.under200Cents": indexed("IRC § 36B(f)(2)(B)", {
    2025: amend("Rev. Proc. 2024-40 rounded $25/$50 repayment cap unchanged at $375/$750", (_f, to, p) =>
      p.includes(".single.") ? to === 37_500 : to === 75_000,
    ),
    2026: amend(`${OBBBA_2026} repealed excess APTC repayment caps for 2026`, "removed"),
  }),
  "form8962.repaymentCaps.*.under300Cents": indexed("IRC § 36B(f)(2)(B)", {
    2026: amend(`${OBBBA_2026} repealed excess APTC repayment caps for 2026`, "removed"),
  }),
  "form8962.repaymentCaps.*.under400Cents": indexed("IRC § 36B(f)(2)(B)", {
    2026: amend(`${OBBBA_2026} repealed excess APTC repayment caps for 2026`, "removed"),
  }),
  "form8615.baseAmountCents": indexed("IRC § 1(g)(4)(A)(ii)", {
    2026: amend("Rev. Proc. 2025-32 rounded $50-increment Form 8615 base unchanged at $1,350", 135_000),
  }),
  "form8615.secondThresholdCents": indexed("IRC § 1(g)(4)(A)(ii)", {
    2026: amend("Rev. Proc. 2025-32 rounded $50-increment Form 8615 threshold unchanged at $2,700", 270_000),
  }),
  "scheduleH.ssMedicareThresholdCents": indexed("IRC § 3121(x)"),
  "form2210.quarterlyRateBps.*": frozen("IRC § 6621(a)(2) quarterly IRS underpayment interest rates", undefined, {
    2023: amend("Rev. Ruls. 2022-23 through 2023-17 quarterly underpayment rates (7%/7%/7%/8%)", quarterMatches(2023)),
    2024: amend("Rev. Ruls. 2023-22 through 2024-18 quarterly underpayment rates (8%/8%/8%/8%)", quarterMatches(2024)),
    2025: amend("Rev. Ruls. 2024-25 through 2025-18 quarterly underpayment rates (7%/7%/7%/7%)", quarterMatches(2025)),
    2026: amend("Rev. Ruls. 2025-22 through 2026-18 quarterly underpayment rates (7%/6%/7%/7%)", quarterMatches(2026)),
  }),
};

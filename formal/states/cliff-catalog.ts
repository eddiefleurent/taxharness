import { dcPublishedTaxCents } from "./dc-published-tax.js";
import assert from "node:assert/strict";
import { calculateQdcgTax } from "../../src/tax/brackets.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { sumSafeCents } from "../../src/tax/core/money.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import {
  FILING_STATUSES, TAX_YEARS, TaxReturnInputSchema, US_STATE_CODES,
  type FilingStatus, type RoundingMode, type TaxReturnInputDraft, type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateStateReturn, type StateFederalContext } from "../../src/tax/states/index.js";
import type { FilingStateCode } from "../../src/tax/states/types.js";
import type { TaxCalculationResult } from "../../src/tax/results.js";
import { MN_STANDARD_DEDUCTION_CENTS, MN_STANDARD_DEDUCTION_LIMIT } from "../../src/tax/states/mn-tables.js";
import {
  ar2025PublishedTaxCents, caPublishedTaxCents, ctPublishedInitialTaxCents, mdPublishedTaxCents, njPublishedTaxCents, orPublishedTaxCents,
  riPublishedTaxCents, scPublishedTaxCents, statutoryCliffs, vaTaxTableBandTargetsCents,
  type StateCase,
} from "./state-thresholds.js";
import { nyPublishedTaxCents } from "./ny-published-tax.js";
import { WI_TABLE_AUTHORITY, wiDeductionRowStartsCents, wiPublishedTaxCents } from "./wi-printed-tables-oracle.js";
import { resolveFormalWorkerCount, runWorkerPool } from "./worker-pool.js";
export { resolveFormalWorkerCount, runWorkerPool };

type Jurisdiction = "federal" | FilingStateCode;

export interface TaxCliff {
  id: string;
  jurisdiction: Jurisdiction;
  taxYears: readonly TaxYear[];
  filingStatuses: readonly FilingStatus[];
  rule: string;
  statute: string;
  thresholdCents: number;
  maxDropCents: number;
  recoveryWindowCents: number;
  basis: "agi" | "state taxable income" | "investment income";
}

interface Boundary {

  income: number;
  cliff: TaxCliff;

  band?: boolean;
}

interface Scenario {
  id: string;
  jurisdiction: Jurisdiction;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  inputAt: (income: number, roundingMode?: RoundingMode) => TaxReturnInputDraft;
  boundaries: readonly Boundary[];
  centers?: readonly number[];
  minimum?: number;
  maximum?: number;
  recurring?: readonly RecurringSteps[];
  taxFreeThrough?: number;
  calculate?: Calculate;
}

interface RecurringSteps {
  first: number;
  last: number;
  stride: number;
  rule: string;
  statute: string;
  maxDropCents: number;
  recoveryWindowCents: number;
  taxableFirstCents?: number;
  taxableLastCents?: number;
  taxableStrideCents?: number;
}

type CliffCalculationResult = Pick<TaxCalculationResult, "state"> & { federal?: TaxCalculationResult["federal"] };
type Calculate = (income: number) => CliffCalculationResult;

export interface CliffFinding {
  kind: "unlisted" | "missing" | "bound" | "unrecovered" | "oscillation";
  jurisdiction: Jurisdiction;
  taxYear: TaxYear;
  filingStatus: FilingStatus;
  scenario: string;
  beforeCents: number;
  afterCents: number;
  dropCents: number;
  cliff?: TaxCliff;
}

interface CliffReport {
  catalog: TaxCliff[];
  observed: number;
  comparisons: number;
  findings: CliffFinding[];
}

const d = (dollars: number) => dollars * 100;
const maxIncome = d(25_100_000);
const range = (count: number) => Array.from({ length: count }, (_, index) => index);
const w2 = (wages: number, owner: "primary" | "spouse" = "primary") =>
  ({ id: owner, employer: "Cliff fixture", owner, box1WagesCents: wages, box2FedWithheldCents: 0 });
const interest = (cents: number) => [{ id: "interest", payer: "Cliff fixture", box1InterestCents: cents }];
const care: Partial<TaxReturnInputDraft> = {
  dependentCareExpensesCents: d(6_000), dependentCareQualifyingPersons: 2, dependentCareMfsException: true,
};

function wageDraft(
  scenario: Pick<Scenario, "jurisdiction" | "taxYear" | "filingStatus">,
  income: number,
  roundingMode: RoundingMode = "cents",
): TaxReturnInputDraft {
  return {
    taxYear: scenario.taxYear,
    filingStatus: scenario.filingStatus,
    state: scenario.jurisdiction === "federal" ? "none" : scenario.jurisdiction,
    roundingMode,
    w2s: [w2(income)],
  };
}

function boundary(
  row: Pick<Scenario, "jurisdiction" | "taxYear" | "filingStatus" | "id">,
  rule: string, statute: string, income: number, maxDropCents: number,
  basis: TaxCliff["basis"] = "agi", thresholdCents = income,
): Boundary {
  return {
    income,
    cliff: {
      id: `${row.jurisdiction}/${row.taxYear}/${row.filingStatus}/${row.id}/${basis}/${thresholdCents}`,
      jurisdiction: row.jurisdiction, taxYears: [row.taxYear], filingStatuses: [row.filingStatus],
      rule, statute, thresholdCents, maxDropCents, recoveryWindowCents: 3 * maxDropCents + 100, basis,
    },
  };
}

const saversLimits = {
  2022: [[20_500, 22_000, 34_000], [41_000, 44_000, 68_000], [30_750, 33_000, 51_000]],
  2023: [[21_750, 23_750, 36_500], [43_500, 47_500, 73_000], [32_625, 35_625, 54_750]],
  2024: [[23_000, 25_000, 38_250], [46_000, 50_000, 76_500], [34_500, 37_500, 57_375]],
  2025: [[23_750, 25_500, 39_500], [47_500, 51_000, 79_000], [35_625, 38_250, 59_250]],
  2026: [[24_250, 26_250, 40_250], [48_500, 52_500, 80_500], [36_375, 39_375, 60_375]],
} as const;
const eicLimits = {
  2022: [10_300, 6_935], 2023: [11_000, 7_430], 2024: [11_600, 7_830],
  2025: [11_950, 8_046], 2026: [12_200, 8_231],
} as const;
const poverty = {
  2022: [12_880, 4_540], 2023: [13_590, 4_720], 2024: [14_580, 5_140],
  2025: [15_060, 5_380], 2026: [15_650, 5_500],
} as const;
const ptcCaps = {
  2022: [325, 825, 1_400], 2023: [350, 900, 1_500],
  2024: [375, 950, 1_575], 2025: [375, 975, 1_625],
} as const;

function federalScenarios(taxYear: TaxYear, filingStatus: FilingStatus): Scenario[] {
  const base = { jurisdiction: "federal" as const, taxYear, filingStatus };
  const joint = filingStatus === "mfj";
  const separate = filingStatus === "mfs";
  const params = taxParamsFor(taxYear, filingStatus).federal;
  const wages = (income: number, roundingMode: RoundingMode = "cents") => wageDraft(base, income, roundingMode);
  const scenarios: Scenario[] = [];
  function add(
    id: string, inputAt: Scenario["inputAt"],
    edges: readonly (readonly [number, number])[], rule: string, statute: string,
    bounds: Pick<Scenario, "minimum" | "maximum" | "centers"> = {}, basis?: TaxCliff["basis"],
  ) {
    const row = { ...base, id };
    const boundaries = edges.map(([income, maximum]) => boundary(row, rule, statute, income, maximum, basis));
    scenarios.push({ ...row, ...bounds, inputAt, boundaries });
  }

  add("wages", wages, [], "", "", {
    centers: [params.standardDeductionCents, params.niitThresholdCents, params.additionalMedicareThresholdCents,
      ...params.ordinaryBrackets.map(({ upToCents }) => params.standardDeductionCents + upToCents)],
  });

  const contribution = { contributionsCents: d(2_000) };
  const saverBand = saversLimits[taxYear][joint ? 1 : filingStatus === "hoh" ? 2 : 0];
  add("savers", (income, mode) => ({
    ...wages(income, mode), saversCredit: { primary: contribution, ...(joint ? { spouse: contribution } : {}) },
  }), saverBand.map((limit, i) => [d(limit) + 1, d((i === 0 ? 600 : 200) * (joint ? 2 : 1))]),
  "Saver's Credit rate decreases (50%, 20%, 10%, 0%)",
  "26 USC § 25B and IRS Form 8880 (https://www.irs.gov/forms-pubs/about-form-8880)",
  { maximum: d(100_000) });

  const [investmentLimit, eicMax] = eicLimits[taxYear];
  add("eic-investment", (amount, mode) => ({
    ...wages(d(16_000), mode), form1099Ints: interest(amount),
    earnedIncomeCredit: { qualifyingChildrenCount: 3, mfsSeparatedSpouseException: separate },
  }), [[d(investmentLimit) + 1, d(eicMax)]], "Earned Income Credit investment-income disqualification",
  "26 USC § 32(i) (https://www.irs.gov/credits-deductions/individuals/earned-income-tax-credit/earned-income-and-earned-income-tax-credit-eitc-tables)",
  { maximum: d(50_000) }, "investment income");

  const careEdges = (start: number, stride: number) => range(15).map((i) => d(start + stride * i) + 1);
  const firstCareEdges = careEdges(15_000, 2_000);
  const secondCareEdges = taxYear === 2026 ? careEdges(joint ? 150_000 : 75_000, joint ? 4_000 : 2_000) : [];


  const earlyCare = (income: number, mode?: RoundingMode) => ({
    ...wages(income, mode), ...care, dependentCareExpensesCents: d(100),
    w2s: joint ? [w2(income - d(300)), w2(d(300), "spouse")] : [w2(income)],
  });
  const careLaw = "26 USC § 21(a)(2) (https://www.irs.gov/credits-deductions/individuals/child-and-dependent-care-credit-information)";
  add("care-first", earlyCare, firstCareEdges
    .filter((edge, i) => edge > params.standardDeductionCents + d(((taxYear === 2026 ? 49 : 34) - i) * 10))
    .map((edge) => [edge, d(1)]), "Child and dependent care credit first rate phase-down", careLaw,
  { minimum: d(5_000), maximum: d(45_000), centers: firstCareEdges });
  if (secondCareEdges.length) {
    add("care-second", (income, mode) => ({
      ...wages(income, mode), ...care,
      w2s: joint ? [w2(income - d(6_000)), w2(d(6_000), "spouse")] : [w2(income)],
    }), secondCareEdges.map((edge) => [edge, d(60)]), "Child and dependent care credit second rate phase-down", careLaw,
    { minimum: d(70_000), maximum: d(225_000) });
  }

  const ctcCount = taxYear >= 2025 ? 44 : 40;
  const ctcStart = joint ? 400_000 : 200_000;
  add("child-credit", (income, mode) => ({
    ...wages(income, mode),
    federalDependentCredits: {
      primaryTin: "work_ssn", spouseTin: "work_ssn", specialSituations: false,
      dependents: [{ tin: "work_ssn", meetsCitizenshipRequirement: true, qualifyingChildUnder17: true }],
    },
  }), range(ctcCount).map((i) => [d(ctcStart + i * 1_000) + 1, d(50)]), "Child Tax Credit phase-down",
  "26 USC § 24(b)(1) (https://www.irs.gov/instructions/i1040s8)",
  { minimum: d(ctcStart - 2_000), maximum: d(ctcStart + 50_000) });

  if (taxYear >= 2025) {
    const schedule1a = "Pub. L. 119-21, §§ 70201–70203 (https://www.irs.gov/pub/irs-pdf/f1040s1a.pdf)";
    const tipStart = joint ? 300_000 : 150_000;
    const autoStart = joint ? 200_000 : 100_000;
    if (!separate) {
      for (const [id, field, cap] of [
        ["tips", "qualifiedTipsCents", 25_000],
        ["overtime", "qualifiedOvertimeCents", joint ? 25_000 : 12_500],
      ] as const) {
        add(id, (income, mode) => ({ ...wages(income, mode), obbbDeductions: { [field]: d(cap) } }),
          range(cap / 100).map((i) => [d(tipStart + (i + 1) * 1_000), d(37)]),
          `Schedule 1-A ${id} deduction phase-down`, schedule1a,
          { minimum: d(tipStart), maximum: d(tipStart + (cap / 100 + 2) * 1_000) });
      }
    }
    add("auto", (income, mode) => ({ ...wages(income, mode), obbbDeductions: { qualifiedAutoLoanInterestCents: d(10_000) } }),
      range(50).map((i) => [d(autoStart + i * 1_000) + 1, d(74)]),
      "Schedule 1-A car loan interest deduction phase-down", schedule1a,
      { minimum: d(autoStart - 2_000), maximum: d(autoStart + 52_000) });
  }

  const [povertyBase, povertyPerson] = poverty[taxYear];
  const familySize = joint ? 2 : 1;
  const fpl = d(povertyBase + (familySize - 1) * povertyPerson);
  const pct = (percent: number) => Math.ceil(fpl * percent / 100);
  const ptcLaw = "26 USC § 36B and Form 8962 (https://www.irs.gov/instructions/i8962)";
  const premium = d(12_000);
  const ptcBounds = { minimum: pct(99), maximum: pct(400) + d(40_000) };
  const ptc = (income: number, slcsp: number, aptc: number, mfsException: boolean, mode?: RoundingMode): TaxReturnInputDraft => ({
    ...wages(income, mode), form8962: {
      familySize, region: "contiguous", mfsDomesticAbuseOrAbandonmentException: mfsException,
      annual: { enrollmentPremiumsCents: premium, slcspCents: slcsp, aptcCents: aptc },
    },
  });
  const pricing = (percent: number, deltaBps: number) =>
    [pct(percent), Math.ceil(pct(percent) * deltaBps / 10_000)] as const;
  const pricingEdges = taxYear === 2026
    ? [pricing(133, 104), ...range(167).map((i) => pricing(134 + i, i < 17 ? 7 : 5)),
      [pct(400) + 1, premium] as const]
    : range(250).map((i) => pricing(151 + i, i < 150 ? 4 : 3));
  add("ptc-pricing", (income, mode) => ptc(income, premium, 0, separate, mode),
    pricingEdges, "Premium Tax Credit applicable-percentage bands and statutory 400% cutoff",
    ptcLaw, ptcBounds);

  if (taxYear !== 2026) {
    const multiple = filingStatus === "single" ? 1 : 2;
    const [under200, under300, under400] = ptcCaps[taxYear];
    const advance = d(10_000);
    add("ptc-repayment", (income, mode) => ptc(income, d(1), advance, false, mode), [
      [pct(200), d((under300 - under200) * multiple)],
      [pct(300), d((under400 - under300) * multiple)],
      [pct(400), advance - d(under400 * multiple)],
    ], "Premium Tax Credit excess advance repayment-cap bands", ptcLaw, ptcBounds);
  }

  return scenarios;
}

function crossing(target: number, at: (income: number) => number, low: number, limit = maxIncome): number {
  let before = low;
  let beforeValue = at(before);
  if (beforeValue >= target) return low;
  let after = Math.min(limit, before + Math.max(1, target - beforeValue));
  let afterValue = at(after);
  while (afterValue < target) {
    if (after >= limit) return limit;
    const step = 2 * (after - before);
    before = after;
    beforeValue = afterValue;
    after = Math.min(limit, before + step);
    afterValue = at(after);
  }
  for (let round = 0; after - before > 1; round++) {
    const share = (target - beforeValue) / (afterValue - beforeValue);
    const guess = round % 3 === 2
      ? Math.floor((before + after) / 2)
      : before + Math.ceil(share * (after - before)) - (round % 3);
    const next = Math.min(after - 1, Math.max(before + 1, guess));
    const value = at(next);
    if (value >= target) {
      after = next;
      afterValue = value;
    } else {
      before = next;
      beforeValue = value;
    }
  }
  return after;
}

export function stateScenarios(row: StateCase, centers: readonly number[] = []): Scenario[] {
  const { state: jurisdiction, taxYear, filingStatus } = row;
  const base = { jurisdiction, taxYear, filingStatus };
  const joint = filingStatus === "mfj";
  const scenarios: Scenario[] = [];
  function add(
    id: string, extra: Partial<TaxReturnInputDraft> = {}, gain = 0, treasury = 0,
  ) {
    const minimum = gain + treasury;
    const scenario: Scenario = {
      ...base, id, minimum, centers, boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income - minimum, roundingMode), ...extra,
        ...(gain ? { k1LongTermCapitalGainCents: gain } : {}),
        ...(treasury ? { form1099Ints: [{ id: "treasury", payer: "Cliff fixture", box1InterestCents: 0, box3UsTreasuryInterestCents: treasury }] } : {}),
      }),
    };
    const at = cachedCalculator(scenario);
    const edges: Boundary[] = [];
    for (const step of statutoryCliffs(row, gain)) {
      const income = step.basis === "agi" ? step.threshold
        : crossing(step.threshold, (amount) => at(amount).state.taxableIncomeCents, minimum);
      if (income <= minimum || income >= maxIncome) continue;
      const previous = at(income - 1).state;


      const rawRefundableStep = jurisdiction === "HI" || jurisdiction === "NM" || jurisdiction === "OK";
      const oracleInput = rawRefundableStep && !previous.totalTaxCents
        ? { ...previous, totalTaxCents: 1 } : previous;
      const expected = typeof step.expectedIncrease === "number" ? step.expectedIncrease : step.expectedIncrease(oracleInput);
      if (expected <= 1) continue;
      const rule = step.authority.split(": https://")[0] ?? step.authority;
      edges.push(boundary(scenario, rule, step.authority, income, expected + step.tolerance - 1,
        step.basis === "agi" ? "agi" : "state taxable income", step.threshold));
    }
    scenario.boundaries = edges;
    scenarios.push(scenario);
  }

  add("wages");
  const wageScenario = scenarios[0];
  if (wageScenario === undefined) throw new Error("Missing wage scenario");
  const additions = supplementalWageBoundaries(wageScenario);
  wageScenario.boundaries = [...wageScenario.boundaries, ...additions];
  if (jurisdiction === "NY") configureNyRecapture(wageScenario);
  if (jurisdiction === "MN") configureMnTaxTable(wageScenario);
  if (jurisdiction === "SC") configureScTaxTable(wageScenario);
  if (jurisdiction === "OR") configureOrTaxTable(wageScenario);
  if (jurisdiction === "CA") configureCaTaxTable(wageScenario);
  if (jurisdiction === "NY") configureNyTaxTable(wageScenario);
  if (jurisdiction === "NJ") configureNjTaxTable(wageScenario);
  if (jurisdiction === "DC") configureDcTaxTable(wageScenario);
  if (jurisdiction === "MD") {
    configureMdPovertyCredit(wageScenario, joint ? 2 : 1);
    configureMdTaxTable(wageScenario);
  }
  if (jurisdiction === "RI") configureRiTaxTable(wageScenario);
  if (jurisdiction === "CT") configureCtTaxTable(wageScenario);
  if (jurisdiction === "AR" && wageScenario.taxYear === 2025) configureArTaxTable(wageScenario);
  if (jurisdiction === "WI") configureWiTaxTable(wageScenario);
  if (jurisdiction === "MD") {
    add("capital-gain", {}, d(2_000));
    const mdGainScenario = scenarios[scenarios.length - 1];
    if (mdGainScenario === undefined) throw new Error("Missing MD capital-gain scenario");
    configureMdPovertyCredit(mdGainScenario, joint ? 2 : 1);
    configureMdTaxTable(mdGainScenario);


    const largeSeniorSchedule = joint || filingStatus === "hoh";
    const seniorLimit = largeSeniorSchedule ? d(150_000) : d(100_000);
    const seniorCredit = largeSeniorSchedule ? d(1_750) : d(1_000);
    const mdSeniorLaw = "Md. Code, Tax–General § 10-754 (https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gtg&section=10-754)";
    const mdSeniorMin = seniorLimit - d(15_000);
    const mdSeniorMax = seniorLimit + d(20_000);
    const mdSenior: Scenario = {
      ...base,
      id: "senior",
      minimum: mdSeniorMin,
      maximum: mdSeniorMax,
      centers: [seniorLimit],
      boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode),
        primaryAge: 65,
        ...(joint ? { spouseAge: 65 } : {}),
      }),
    };
    const mdSeniorAt = cachedCalculator(mdSenior);
    const mdSeniorEdges = new Map<number, Boundary>();
    for (const step of statutoryCliffs(row, 0)) {
      if (step.basis !== "agi" || step.threshold <= mdSeniorMin || step.threshold > mdSeniorMax) continue;
      const previous = mdSeniorAt(step.threshold - 1).state;
      const expected = typeof step.expectedIncrease === "number" ? step.expectedIncrease : step.expectedIncrease(previous);
      if (expected > 1) {
        const rule = step.authority.split(": https://")[0] ?? step.authority;
        mdSeniorEdges.set(step.threshold, boundary(mdSenior, rule, step.authority, step.threshold, expected + step.tolerance - 1));
      }
    }
    const existingAtSenior = mdSeniorEdges.get(seniorLimit + 1);
    if (existingAtSenior) {
      existingAtSenior.cliff.maxDropCents += seniorCredit;
      existingAtSenior.cliff.recoveryWindowCents = 3 * existingAtSenior.cliff.maxDropCents + 100;
      existingAtSenior.cliff.rule = `${existingAtSenior.cliff.rule} + Maryland senior tax credit eligibility`;
    } else {
      mdSeniorEdges.set(
        seniorLimit + 1,
        boundary(mdSenior, "Maryland senior tax credit eligibility", mdSeniorLaw, seniorLimit + 1, seniorCredit),
      );
    }
    mdSenior.boundaries = [...mdSeniorEdges.values()];
    configureMdTaxTable(mdSenior);
    scenarios.push(mdSenior);


    const mdCdccStart = joint ? d(50_000) : d(30_000);
    const mdCdccCap = {
      2022: { single: d(92_000), mfj: d(143_000) },
      2023: { single: d(103_650), mfj: d(161_100) },
      2024: { single: d(109_300), mfj: d(169_900) },
      2025: { single: d(112_100), mfj: d(174_300) },
      2026: { single: d(112_100), mfj: d(174_300) },
    }[taxYear][joint ? "mfj" : "single"];
    const mdCdccLaw = "Md. Code, Tax–General § 10-716 (https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gtg&section=10-716)";
    const mdCdccMin = d(25_000);
    const mdCdccMax = mdCdccCap + d(10_000);
    const mdCdcc: Scenario = {
      ...base,
      id: "cdcc",
      minimum: mdCdccMin,
      maximum: mdCdccMax,
      centers: [mdCdccStart, mdCdccCap],
      boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode),
        ...care,
        w2s: joint ? [w2(income - d(6_000)), w2(d(6_000), "spouse")] : [w2(income)],
      }),
    };
    const mdCdccAt = cachedCalculator(mdCdcc);
    const mdCdccEdges = new Map<number, Boundary>();
    for (const step of statutoryCliffs(row, 0)) {
      if (step.basis !== "agi" || step.threshold <= mdCdccMin || step.threshold > mdCdccMax) continue;
      const previous = mdCdccAt(step.threshold - 1).state;
      const expected = typeof step.expectedIncrease === "number" ? step.expectedIncrease : step.expectedIncrease(previous);
      if (expected > 1) {
        const rule = step.authority.split(": https://")[0] ?? step.authority;
        mdCdccEdges.set(step.threshold, boundary(mdCdcc, rule, step.authority, step.threshold, expected + step.tolerance - 1));
      }
    }
    const fedCdccSteps = [
      ...range(15).map((i) => d(15_000 + 2_000 * i) + 1),
      ...(taxYear === 2026 ? range(15).map((i) => d((joint ? 150_000 : 75_000) + (joint ? 4_000 : 2_000) * i) + 1) : []),
    ].filter((edge) => edge > mdCdccMin && edge <= mdCdccCap);
    for (const edge of fedCdccSteps) {
      const drop = netTax(mdCdccAt(edge), "MD") - netTax(mdCdccAt(edge - 1), "MD") - 1;
      if (drop > 0) {
        const existing = mdCdccEdges.get(edge);
        if (existing) {
          existing.cliff.maxDropCents += d(20);
          existing.cliff.recoveryWindowCents = 3 * existing.cliff.maxDropCents + 100;
        } else {
          mdCdccEdges.set(edge, boundary(mdCdcc, "Federal Form 2441 rate step carried into Maryland CDCC", `${mdCdccLaw}; 26 USC § 21`, edge, d(20)));
        }
      }
    }
    const thousandStepsStart = taxYear === 2024 && !joint ? d(103_001) : Infinity;
    const nextCdccEdge = (edge: number) =>
      edge >= thousandStepsStart ? edge + d(1_000) : Math.min(thousandStepsStart, edge + (joint ? d(3_000) : d(2_000)));
    for (let edge = mdCdccStart + 100; edge <= mdCdccCap; edge = nextCdccEdge(edge)) {
      const drop = netTax(mdCdccAt(edge), "MD") - netTax(mdCdccAt(edge - 1), "MD") - 1;
      if (drop > 0) {
        const stepMax = d(12) + (mdCdccAt(edge).state.taxableIncomeCents < d(100_000) ? 300 : 0);
        const existing = mdCdccEdges.get(edge);
        if (existing) {
          existing.cliff.maxDropCents += stepMax;
          existing.cliff.recoveryWindowCents = 3 * existing.cliff.maxDropCents + 100;
        } else {
          mdCdccEdges.set(edge, boundary(mdCdcc, "Maryland CDCC stepped phase-down", mdCdccLaw, edge, stepMax));
        }
      }
    }
    const capEdge = mdCdccCap + 1;
    const capDrop = netTax(mdCdccAt(capEdge), "MD") - netTax(mdCdccAt(capEdge - 1), "MD") - 1;
    if (capDrop > 0) {
      mdCdccEdges.set(capEdge, boundary(mdCdcc, "Maryland CDCC AGI eligibility cutoff", mdCdccLaw, capEdge, d(400)));
    }
    mdCdcc.boundaries = [...mdCdccEdges.values()];
    configureMdTaxTable(mdCdcc);
    scenarios.push(mdCdcc);


    if (taxYear >= 2025) {
      const phaseStart = filingStatus === "mfs" ? d(100_000) : d(200_000);
      const mdItemizedMin = phaseStart - d(10_000);
      const mdItemizedMax = phaseStart + d(40_000);
      const mdItemized: Scenario = {
        ...base,
        id: "itemized",
        minimum: mdItemizedMin,
        maximum: mdItemizedMax,
        centers: [phaseStart, phaseStart + d(10_000), phaseStart + d(25_000)],
        boundaries: [],
        inputAt: (income, roundingMode = "cents") => ({
          ...wageDraft(base, income, roundingMode),
          scheduleA: {
            mortgageInterestCents: d(35_000),
            realEstateTaxesCents: d(10_000),
            stateAndLocalTaxesCents: d(10_000),
            charitableCashCents: d(10_000),
          },
        }),
      };
      const mdItemizedAt = cachedCalculator(mdItemized);
      const mdItemizedEdges: Boundary[] = [];
      for (const step of statutoryCliffs(row, 0)) {
        if (step.basis !== "agi" || step.threshold <= mdItemizedMin || step.threshold > mdItemizedMax) continue;
        const previous = mdItemizedAt(step.threshold - 1).state;
        const expected = typeof step.expectedIncrease === "number" ? step.expectedIncrease : step.expectedIncrease(previous);
        if (expected > 1) {
          const rule = step.authority.split(": https://")[0] ?? step.authority;
          mdItemizedEdges.push(boundary(mdItemized, rule, step.authority, step.threshold, expected + step.tolerance - 1));
        }
      }
      mdItemized.boundaries = mdItemizedEdges;
      configureMdTaxTable(mdItemized);
      scenarios.push(mdItemized);
    }
  }
  if (jurisdiction === "NC") {
    const ncTiers = joint
      ? [40_000, 60_000, 80_000, 100_000, 120_000, 140_000]
      : filingStatus === "hoh"
        ? [30_000, 45_000, 60_000, 75_000, 90_000, 105_000]
        : [20_000, 30_000, 40_000, 50_000, 60_000, 70_000];
    const ncRate = { 2022: 0.0499, 2023: 0.0475, 2024: 0.045, 2025: 0.0425, 2026: 0.0399 }[taxYear];
    const ncLaw = "N.C.G.S. § 105-153.5(a1) (https://www.ncleg.gov/EnactedLegislation/Statutes/PDF/BySection/Chapter_105/GS_105-153.5.pdf)";
    const ncScenario: Scenario = {
      ...base,
      id: "child-deduction",
      minimum: d(15_000),
      maximum: d(150_000),
      centers,
      boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode),
        ncQualifyingChildCount: 1,
      }),
    };
    ncScenario.boundaries = ncTiers.map((tier) =>
      boundary(ncScenario, "NC child deduction AGI tier step", ncLaw, d(tier) + 1, Math.ceil(d(500) * ncRate)),
    );
    scenarios.push(ncScenario);
  }
  if (jurisdiction === "IN") {
    const seniors = joint ? 2 : 1;
    const limit = filingStatus === "mfs" ? d(20_000) : d(40_000);
    const inRate = { 2022: 32_300, 2023: 31_500, 2024: 30_500, 2025: 30_000, 2026: 29_500 }[taxYear];
    const inLaw = "Ind. Code § 6-3-1-3.5(a)(4) (https://iga.in.gov/laws/2025/ic/titles/6#6-3-1-3.5)";
    const inSenior: Scenario = {
      ...base,
      id: "senior",
      minimum: d(15_000),
      maximum: d(50_000),
      centers,
      boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode),
        primaryAge: 65,
        ...(joint ? { spouseAge: 65 } : {}),
      }),
    };
    inSenior.boundaries = [
      boundary(inSenior, "Indiana low-income senior exemption eligibility", inLaw, limit, Math.ceil(d(500) * seniors * inRate / 1_000_000)),
    ];
    scenarios.push(inSenior);
  }
  if (jurisdiction === "VA") {
    const seniors = joint ? 2 : 1;
    const ageThreshold = joint || filingStatus === "mfs" ? d(75_000) : d(50_000);
    const vaSenior: Scenario = {
      ...base,
      id: "senior",
      minimum: d(20_000),
      maximum: d(120_000),
      centers: [...centers, ageThreshold, ageThreshold + d(12_000) * seniors],
      boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode),
        primaryAge: 65,
        ...(joint ? { spouseAge: 65 } : {}),
      }),
    };
    const vaSeniorZeroTaxIncome = d(joint ? 23_900 : 11_950) + d(12_000) * seniors;
    const vaSeniorAt = cachedCalculator(vaSenior);
    const vaSeniorIncrease =
      netTax(vaSeniorAt(vaSeniorZeroTaxIncome), "VA") - netTax(vaSeniorAt(vaSeniorZeroTaxIncome - 1), "VA");
    if (vaSeniorIncrease > 1) {
      vaSenior.boundaries = [
        boundary(
          vaSenior,
          "Virginia zero-tax VAGI threshold",
          "Va. Code § 58.1-321 (https://law.lis.virginia.gov/vacode/title58.1/chapter3/section58.1-321/)",
          vaSeniorZeroTaxIncome,
          vaSeniorIncrease - 1,
        ),
      ];
    }
    scenarios.push(vaSenior);

    const vaFpl = {
      2022: [13_590, 4_720],
      2023: [14_580, 5_140],
      2024: [15_060, 5_380],
      2025: [15_650, 5_500],
      2026: [15_960, 5_680],
    }[taxYear];
    const vaExemptions = (joint ? 2 : 1) + 2;
    const fplBase = vaFpl[0] ?? 0;
    const fplIncrement = vaFpl[1] ?? 0;
    const fplThreshold = d(fplBase + fplIncrement * (vaExemptions - 1));
    const vaLitcLaw = "Va. Code § 58.1-339.8 (https://law.lis.virginia.gov/vacode/title58.1/chapter3/section58.1-339.8/)";
    const vaLitc: Scenario = {
      ...base,
      id: "litc",
      minimum: d(10_000),
      maximum: fplThreshold + d(15_000),
      centers,
      boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode),
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          dependents: [
            { age: 8, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
            { age: 10, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true },
          ],
        },
      }),
    };
    vaLitc.boundaries = [
      boundary(vaLitc, "Virginia Low-Income Individuals Tax Credit (FPL) eligibility", vaLitcLaw, fplThreshold + 1, d(300) * vaExemptions),
    ];
    scenarios.push(vaLitc);
    for (const scenario of scenarios) configureVaTaxTable(scenario);
  }
  if (jurisdiction === "OR" && taxYear >= 2023 && filingStatus !== "mfs") {
    const phaseStart = { 2022: 0, 2023: d(25_000), 2024: d(25_750), 2025: d(26_550), 2026: d(27_250) }[taxYear];
    const phaseEnd = phaseStart + d(5_000);
    const stepDropCents = taxYear >= 2025 ? 1_050 : 1_000;
    const orKids: Scenario = {
      ...base,
      id: "kids-credit",
      minimum: phaseStart - d(2_000),
      maximum: phaseEnd + d(3_000),
      centers: [phaseStart, phaseStart + d(2_500), phaseEnd],
      boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode),
        federalDependentCredits: {
          primaryTin: "work_ssn",
          spouseTin: "work_ssn",
          dependents: [{ age: 3, qualifyingChildUnder17: true, tin: "work_ssn", meetsCitizenshipRequirement: true }],
        },
      }),
    };
    configureOrTaxTable(orKids, 1);
    const at = cachedCalculator(orKids);
    const qualifyingAt = (income: number) => {
      const res = at(income);
      const fedTaxSub = res.state.lines.find((line) => line.line === "10")?.amountCents ?? 0;
      return (res.federal?.agiCents ?? income) - fedTaxSub;
    };
    const kidsStatute =
      `Oregon Form OR-40 Oregon Kids Credit Worksheet line 7 (https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_${Math.min(taxYear, 2025)}.pdf)`;
    let low = orKids.minimum ?? 0;
    const maxScenarioIncome = orKids.maximum ?? maxIncome;
    const kidsBoundaries: Boundary[] = [];
    for (let pct = 1; pct <= 100; pct += 1) {
      const target = phaseStart + (2 * pct - 1) * 2_500;
      if (qualifyingAt(maxScenarioIncome) < target) break;
      const income = crossing(target, qualifyingAt, low, maxScenarioIncome);
      if (income <= (orKids.minimum ?? 0) || income > maxScenarioIncome) continue;
      const entry = boundary(
        orKids,
        "Oregon Kids Credit worksheet line 7 two-decimal rounding",
        kidsStatute,
        income,
        stepDropCents,
      );
      entry.band = true;
      kidsBoundaries.push(entry);
      low = income;
    }
    orKids.boundaries = [...orKids.boundaries, ...kidsBoundaries];
    scenarios.push(orKids);
  }
  if (jurisdiction === "VT") add("treasury", {}, 0, d(130_000));
  if (jurisdiction === "NE" && filingStatus !== "mfs") {
    const law = "Neb. Rev. Stat. § 77-2715.07 (https://www.nebraskalegislature.gov/laws/statutes.php?statute=77-2715.07)";
    const scenario: Scenario = {
      ...base, id: "care", minimum: d(7_000), maximum: d(40_000), boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income, roundingMode), ...care,
        w2s: joint ? [w2(income - d(6_000)), w2(d(6_000), "spouse")] : [w2(income)],
      }),
    };
    const federalRateCap = taxYear === 2026 ? 50 : 35;
    const phaseDown = range(7).map((i) => boundary(scenario, "Refundable child and dependent care credit rate step",
      law, d(22_000 + i * 1_000) + 1, d(6 * federalRateCap + 60)));
    const fedSteps = range(13).map((i) => 15_000 + i * 2_000)
      .filter((edge) => edge < 22_000);
    scenario.boundaries = [
      ...phaseDown,
      ...fedSteps.map((edge) => boundary(scenario, "Federal Form 2441 rate step carried into Nebraska refundable credit",
        `${law}; 26 USC § 21`, d(edge) + 1, d(60))),
      boundary(scenario, "Refundable child and dependent care credit eligibility", law, d(29_000) + 1, d(18 * federalRateCap)),
    ];
    scenarios.push(scenario);
  }
  if (jurisdiction === "NE" && taxYear <= 2023) {
    const threshold = taxYear === 2022 ? (joint ? 61_760 : 45_790) : (joint ? 66_510 : 49_310);
    const gross = d(12_000);
    const ceiling = d(taxYear === 2022 ? 419 : 280);
    const senior: Scenario = {
      ...base, id: "social-security", minimum: d(threshold - 3_000), maximum: d(threshold + 5_000), boundaries: [],
      inputAt: (income, roundingMode = "cents") => ({
        ...wageDraft(base, income - d(10_200), roundingMode), ssa1099s: [{ recipient: "primary", box5NetBenefitsCents: gross }],
      }),
    };
    senior.boundaries = [boundary(senior, "Loss of full Social Security exemption",
      "Neb. Rev. Stat. § 77-2716 and LB 873 (https://revenue.nebraska.gov/about/2022-nebraska-legislative-changes)",
      d(threshold) + 1, ceiling)];
    scenarios.push(senior);
  }
  return scenarios;
}

function supplementalWageBoundaries(scenario: Scenario): Boundary[] {
  const { jurisdiction, taxYear, filingStatus } = scenario;
  const joint = filingStatus === "mfj";
  const separate = filingStatus === "mfs";
  switch (jurisdiction) {
    case "AZ":
      return [boundary(scenario, "Increased excise tax credit eligibility",
        "A.R.S. § 43-1072 (https://azdor.gov/forms/tax-credits-forms/credit-increased-excise-taxes)",
        d(joint || filingStatus === "hoh" ? 25_000 : 12_500) + 1, d(joint ? 50 : 25))];
    case "KY": {
      const thresholds = {
        2022: [13_590, 18_310],
        2023: [14_580, 19_720],
        2024: [15_060, 20_440],
        2025: [15_650, 21_150],
        2026: [15_960, 21_640],
      }[taxYear];
      const base = d(thresholds[joint ? 1 : 0] ?? 0);
      const rate = { 2022: 50_000, 2023: 45_000, 2024: 40_000, 2025: 40_000, 2026: 35_000 }[taxYear];
      const bands = [100, 104, 108, 112, 116, 120, 124, 127, 130, 133] as const;
      return bands.map((pct) => {
        const edge = Math.floor(base * pct / 100);
        return boundary(
          scenario,
          "Kentucky Family Size Tax Credit rate step",
          "KRS § 141.066 (https://apps.legislature.ky.gov/law/statutes/statute.aspx?id=53498)",
          edge + 1,
          Math.ceil(edge * rate * 10 / 100_000_000),
        );
      });
    }
    case "PA":
      return range(10).map((i) => {
        const income = d((joint || separate ? 13_000 : 6_500) + 250 * i);
        return boundary(scenario, "Schedule SP tax forgiveness rate",
          "72 P.S. § 7304 and PA Schedule SP (https://www.pa.gov/agencies/revenue/resources/tax-types-and-information/personal-income-tax/tax-forgiveness)",
          income + 1, Math.ceil(income * 307 / 100_000));
      });
    case "WV": {
      const guidelines = {
        2022: [13_590, 4_720], 2023: [14_580, 5_140], 2024: [15_060, 5_380],
        2025: [15_650, 5_500], 2026: [15_960, 5_680],
      } as const;
      const [base, perPerson] = guidelines[taxYear];
      return range(10).map((i) => {
        const income = d((base + (joint ? perPerson : 0)) / (separate ? 2 : 1) + (separate ? 150 : 300) * i);
        return boundary(scenario, "Low-income family credit rate",
          "W. Va. Code § 11-21-22B (https://code.wvlegislature.gov/11-21-22B/)",
          income + 1, Math.ceil(income * 65 / 10_000));
      });
    }
    case "AR": {
      if (separate) return [];
      const bands = {
        2022: [[14_400, 16_000], [23_700, 25_300], [19_700, 23_300]],
        2023: [[14_700, 16_500], [24_400, 26_000], [20_200, 23_900]],
        2024: [[15_100, 17_000], [25_000, 26_900], [20_800, 24_600]],
        2025: [[15_600, 17_500], [25_600, 27_600], [21_400, 25_300]],
        2026: [[15_600, 17_500], [25_600, 27_600], [21_400, 25_300]],
      } as const;
      const mfjAdditional = {
        2022: [24_300, 10],
        2023: [25_000, 11],
        2024: [25_800, 11],
        2025: [26_500, 11],
        2026: [26_500, 11],
      } as const;
      const [start, cutoff] = bands[taxYear][joint ? 1 : filingStatus === "hoh" ? 2 : 0];
      const sourceYear = Math.min(taxYear, 2025);
      const statute = `Arkansas ${sourceYear} Low Income Tax Tables (https://www.dfa.arkansas.gov/wp-content/uploads/${sourceYear}_AR1000F_and_AR1000NR_Instructions.pdf)`;
      const [addStart, addCount] = mfjAdditional[taxYear];
      return [
        ...range((cutoff - start) / 100).map((i) => boundary(scenario, "Low-income table band",
          statute, d(start + 100 * i) + 100, d(joint ? 11 : filingStatus === "hoh" ? 10 : 7))),
        ...(joint
          ? range(addCount).map((i) => boundary(scenario, "Low-income additional qualified credit phaseout",
              statute, d(addStart + 100 * i) + 1, d(10)))
          : [boundary(scenario, "Low-income table eligibility", statute, d(cutoff) + 1, d(8))]),
      ];
    }
    default:
      return [];
  }
}

function configureMnTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  const stdDed = MN_STANDARD_DEDUCTION_CENTS[taxYear][filingStatus];
  const limit = MN_STANDARD_DEDUCTION_LIMIT[taxYear];
  const phaseStart = filingStatus === "mfs" ? limit.mfsStartCents : limit.startCents;
  const linearMaxTaxable = Math.min(9_990_000, Math.floor((phaseStart - stdDed) / 10_000) * 10_000);
  const statute = "Minnesota Form M1 Instructions Tax Table (< $100,000) (https://www.revenue.state.mn.us/minnesota-income-tax-rates-and-brackets)";
  const rule = "Minnesota $100-band Tax Table step";
  const workingFamilyTable = taxYear === 2022 && filingStatus !== "mfs";
  const maxTableDrop = workingFamilyTable ? 1_000 : 800;
  scenario.recurring = [{
    first: stdDed + 10_000,
    last: stdDed + linearMaxTaxable,
    stride: 10_000,
    rule,
    statute,
    maxDropCents: maxTableDrop,
    recoveryWindowCents: 3 * maxTableDrop + 100,
  }, ...(workingFamilyTable ? [{
    first: filingStatus === "mfj" ? d(15_500) : d(9_300),
    last: stdDed,
    stride: 10_000,
    rule: "Minnesota 2022 working family credit $100-row table phaseout",
    statute: "Minn. Stat. § 290.0671 (2022) (https://www.revisor.mn.gov/statutes/2022/cite/290.0671)",
    maxDropCents: 200,
    recoveryWindowCents: 700,
  }] : [])];
  const at = cachedCalculator(scenario);
  const extra: Boundary[] = [];
  if (!scenario.boundaries.some((edge) => edge.income === stdDed + 1)) {
    extra.push(boundary(scenario, rule, statute, stdDed + 1, 300, "state taxable income", 1));
  }
  if (linearMaxTaxable < 9_990_000) {
    let low = phaseStart;
    for (let target = linearMaxTaxable + 10_000; target <= 9_990_000; target += 10_000) {
      const income = crossing(target, (amount) => at(amount).state.taxableIncomeCents, low);
      extra.push(boundary(scenario, rule, statute, income, 800, "state taxable income", target));
      low = income;
    }
  }
  const ceilingIncome = crossing(10_000_000, (amount) => at(amount).state.taxableIncomeCents, stdDed + 9_900_000);
  extra.push(boundary(scenario, "Minnesota $100,000 Tax Table ceiling transition", statute, ceilingIncome, 500, "state taxable income", 10_000_000));
  scenario.boundaries = [...scenario.boundaries, ...extra];
}

interface TaxTableBandConfig {
  targets: readonly number[];
  tax: (taxableCents: number) => number;
  statute: string;
  bandRule: string;
  ceilingRule: string;
  ceilingTargetCents: number;
  observedOnly?: boolean;
}

function configureTaxTableBands(scenario: Scenario, config: TaxTableBandConfig): void {
  const at = cachedCalculator(scenario);
  const taxableAt = (income: number) => at(income).state.taxableIncomeCents;
  const edges = new Map(scenario.boundaries.map((edge) => [edge.income, edge]));
  let low = crossing(1, taxableAt, scenario.minimum ?? 0);
  for (const target of config.targets) {
    if (config.tax(target) <= config.tax(target - 1) + 1) continue;
    const income = crossing(target, taxableAt, low);
    const increase = config.tax(taxableAt(income)) - config.tax(taxableAt(income - 1));
    low = income;
    if (increase <= 1) continue;
    if (config.observedOnly && netTax(at(income), scenario.jurisdiction) - netTax(at(income - 1), scenario.jurisdiction) <= 1) continue;
    const rule = target === config.ceilingTargetCents ? config.ceilingRule : config.bandRule;
    const entry = boundary(scenario, rule, config.statute, income, increase - 1, "state taxable income", target);
    entry.band = true;
    edges.set(income, entry);
  }
  scenario.boundaries = [...edges.values()].sort((a, b) => a.income - b.income);
}

function extendRecoveryWindows(sorted: readonly Boundary[]): Boundary[] {
  for (let index = sorted.length - 1; index >= 0; index--) {
    const entry = sorted[index];
    if (entry === undefined) continue;
    let window = entry.cliff.recoveryWindowCents;
    for (let nextIndex = index + 1; nextIndex < sorted.length; nextIndex++) {
      const next = sorted[nextIndex];
      if (next === undefined) continue;
      if (next.income - entry.income > window) break;
      window = Math.max(window, next.income - entry.income + next.cliff.recoveryWindowCents);
    }
    entry.cliff.recoveryWindowCents = window;
  }
  return [...sorted];
}

function configureVaTaxTable(scenario: Scenario): void {
  const at = cachedCalculator(scenario);
  const taxableAt = (income: number) => at(income).state.taxableIncomeCents;
  const minTaxable = taxableAt(scenario.minimum ?? 0);
  const maxTaxable = scenario.maximum !== undefined ? taxableAt(scenario.maximum) : Infinity;
  const targets = vaTaxTableBandTargetsCents().filter((target) => target > minTaxable && target <= maxTaxable);
  const statute = "Virginia Form 760 Tax Table (https://www.tax.virginia.gov/forms)";
  const edges = new Map(scenario.boundaries.map((edge) => [edge.income, edge]));
  let low = crossing(1, taxableAt, scenario.minimum ?? 0);
  for (const target of targets) {
    const income = crossing(target, taxableAt, low);
    low = income;
    if (edges.has(income)) continue;
    const increase = netTax(at(income), scenario.jurisdiction) - netTax(at(income - 1), scenario.jurisdiction);
    if (increase <= 1) continue;
    const rule = target === d(98_356) ? "Virginia tax table ceiling transition" : "Virginia tax table band";
    const entry = boundary(scenario, rule, statute, income, increase - 1, "state taxable income", target);
    entry.band = true;
    edges.set(income, entry);
  }
  scenario.boundaries = [...edges.values()].sort((a, b) => a.income - b.income);
}

function configureScTaxTable(scenario: Scenario): void {
  const { taxYear } = scenario;
  const statute = taxYear === 2026
    ? "Projected SC1040TT using published 2026 rates (https://www.dor.sc.gov/iit)"
    : `South Carolina SC1040TT (https://www.dor.sc.gov/sites/dor/files/forms/SC1040TT_${taxYear}.pdf)`;
  const targets: number[] = [];
  for (let target = d(50); target <= d(100_000); target += target < d(7_000) ? d(50) : d(100)) targets.push(target);
  configureTaxTableBands(scenario, {
    targets,
    tax: (taxableCents) => scPublishedTaxCents(taxYear, taxableCents),
    statute,
    bandRule: "South Carolina tax table band",
    ceilingRule: "South Carolina tax table ceiling transition",
    ceilingTargetCents: d(100_000),
  });
}

function configureArTaxTable(scenario: Scenario): void {
  const targets: number[] = [];
  for (let dollars = 100; dollars <= 100_000; dollars += 100) targets.push(d(dollars) + (dollars >= 75_100 ? 100 : 0));
  configureTaxTableBands(scenario, {
    targets,
    tax: ar2025PublishedTaxCents,
    statute: "Arkansas 2025 Regular Income Tax Table, $100 rows starting at $x01 from $75,001 (https://www.dfa.arkansas.gov/wp-content/uploads/2025_AR1000F_and_AR1000NR_Instructions.pdf)",
    bandRule: "Arkansas regular tax table row",
    ceilingRule: "Arkansas regular tax table ceiling transition",
    ceilingTargetCents: d(100_000) + 100,
    observedOnly: true,
  });
}

function configureDcTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  configureRecurringTaxTable(scenario, {
    statute: "District of Columbia Form D-40 tax tables (https://otr.cfo.dc.gov/page/individual-income-tax-forms)",
    rule: "District of Columbia tax table band",
    ceilingRule: "District of Columbia tax table ceiling transition",
    firstTargetCents: d(50),
    lastTargetCents: d(100_000),
    strideCents: d(50),
    maxDropCents: 500,
    ceilingTargetCents: d(100_000) + 1,
    tax: (taxableCents) => dcPublishedTaxCents(taxYear, filingStatus, taxableCents),
  });
}

const MD_POVERTY_GUIDELINES: Record<TaxYear, readonly [number, number]> = {
  2022: [13_590, 4_720],
  2023: [14_580, 5_140],
  2024: [15_060, 5_380],
  2025: [15_650, 5_500],
  2026: [15_960, 5_680],
};

function configureMdPovertyCredit(scenario: Scenario, persons: number): void {
  const [first, additional] = MD_POVERTY_GUIDELINES[scenario.taxYear];
  const guideline = d(first + additional * (persons - 1));
  if (guideline <= (scenario.minimum ?? 0)) return;
  scenario.centers = [...(scenario.centers ?? []), guideline];
  scenario.boundaries = [...scenario.boundaries, boundary(
    scenario,
    "Maryland poverty level credit eligibility",
    "Md. Code, Tax–General § 10-709 (https://mgaleg.maryland.gov/mgawebsite/Laws/StatuteText?article=gtg&section=10-709)",
    guideline,
    Math.ceil(guideline / 20),
  )];
  scenario.taxFreeThrough = guideline;
}

function configureMdTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  const statute = "Maryland Tax Table (Form 502 Resident Booklet) (https://www.marylandcomptroller.gov/content/dam/mdcomp/tax/instructions/2024/Resident-Booklet.pdf)";
  const tax = (taxableCents: number) => mdPublishedTaxCents(taxYear, filingStatus, taxableCents);
  const taxFreeTaxable = scenario.taxFreeThrough === undefined
    ? 0
    : cachedCalculator(scenario)(scenario.taxFreeThrough).state.taxableIncomeCents;
  configureRecurringTaxTable(scenario, {
    statute,
    rule: "Maryland tax table band",
    ceilingRule: "Maryland tax table ceiling transition",
    firstTargetCents: Math.max(d(150), (Math.floor(taxFreeTaxable / d(50)) + 1) * d(50)),
    lastTargetCents: d(99_950),
    strideCents: d(50),
    maxDropCents: 300,
    ceilingTargetCents: d(100_000),
    explicitTargetCents: [d(50), d(75), d(100)],
    tax,
  });
}

function configureNjTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  const joint = filingStatus === "mfj" || filingStatus === "hoh";
  const statute = "New Jersey Tax Table for Form NJ-1040 (https://www.nj.gov/treasury/taxation/pdf/other_forms/tgi-ee/2024/1040i.pdf)";
  const bandRule = "New Jersey tax table band";
  const ceilingRule = "New Jersey tax table ceiling transition";
  const tax = (taxableCents: number) => njPublishedTaxCents(taxYear, filingStatus, taxableCents);
  const at = cachedCalculator(scenario);
  const taxableAtThreshold = at(d(joint ? 20_000 : 10_000)).state.taxableIncomeCents;
  const firstTarget = (Math.floor(taxableAtThreshold / d(50)) + 1) * d(50);
  const recurringStart = joint ? d(70_050) : d(35_050);
  const targets: number[] = [];
  for (let target = firstTarget; target < recurringStart; target += d(50)) targets.push(target);
  if (targets.length > 0) {
    configureTaxTableBands(scenario, {
      targets,
      tax,
      statute,
      bandRule,
      ceilingRule,
      ceilingTargetCents: d(100_000),
    });
  }
  configureRecurringTaxTable(scenario, {
    statute,
    rule: bandRule,
    ceilingRule,
    firstTargetCents: recurringStart,
    lastTargetCents: d(99_950),
    strideCents: d(50),
    maxDropCents: 400,
    ceilingTargetCents: d(100_000),
    tax,
  });
}

interface RecurringTaxTableConfig {
  statute: string;
  rule: string;
  ceilingRule: string;
  firstTargetCents: number;
  lastTargetCents: number;
  strideCents: number;
  maxDropCents: number;
  ceilingTargetCents: number;
  recoveryWindowCents?: number;
  explicitTargetCents?: readonly number[];
  tax: (taxableCents: number) => number;
}

function configureRecurringTaxTable(scenario: Scenario, config: RecurringTaxTableConfig): void {
  const at = cachedCalculator(scenario);
  const taxableAt = (income: number) => at(income).state.taxableIncomeCents;
  const edges = new Map(scenario.boundaries.map((edge) => [edge.income, edge]));
  const netIncreaseAt = (income: number) =>
    netTax(at(income), scenario.jurisdiction) - netTax(at(income - 1), scenario.jurisdiction);
  const minIncome = scenario.minimum ?? 0;
  const maxScenarioIncome = scenario.maximum ?? maxIncome;
  const minTaxable = minIncome > 0 ? taxableAt(minIncome) : 0;
  const maxTaxable = scenario.maximum !== undefined ? taxableAt(maxScenarioIncome) : Infinity;
  let explicitLow = minIncome;
  for (const target of config.explicitTargetCents ?? []) {
    if (target <= minTaxable || target > maxTaxable) continue;
    const income = crossing(target, taxableAt, explicitLow);
    if (income <= minIncome || income > maxScenarioIncome) continue;
    explicitLow = income;
    const increase = netIncreaseAt(income);
    if (increase > 1) {
      const entry = boundary(scenario, config.rule, config.statute, income, increase - 1, "state taxable income", target);
      entry.band = true;
      edges.set(income, entry);
    }
  }
  const firstTargetCents = minTaxable >= config.firstTargetCents
    ? config.firstTargetCents + (Math.floor((minTaxable - config.firstTargetCents) / config.strideCents) + 1) * config.strideCents
    : config.firstTargetCents;
  const lastTargetCents = Number.isFinite(maxTaxable)
    ? Math.min(config.lastTargetCents, config.firstTargetCents + Math.floor((maxTaxable - config.firstTargetCents) / config.strideCents) * config.strideCents)
    : config.lastTargetCents;
  if (firstTargetCents <= lastTargetCents) {
    const first = crossing(firstTargetCents, taxableAt, minIncome, maxScenarioIncome);
    const last = crossing(lastTargetCents, taxableAt, first, maxScenarioIncome);
    scenario.recurring = [...(scenario.recurring ?? []), {
      first,
      last,
      stride: config.strideCents,
      rule: config.rule,
      statute: config.statute,
      maxDropCents: config.maxDropCents,
      recoveryWindowCents: config.recoveryWindowCents ?? 3 * config.maxDropCents + 100,
      taxableFirstCents: firstTargetCents,
      taxableLastCents: lastTargetCents,
      taxableStrideCents: config.strideCents,
    }];
  }
  if (config.ceilingTargetCents > minTaxable && config.ceilingTargetCents <= maxTaxable) {
    const ceilingIncome = crossing(config.ceilingTargetCents, taxableAt, minIncome, maxScenarioIncome);
    if (ceilingIncome > minIncome && ceilingIncome <= maxScenarioIncome) {
      const ceilingIncrease = netIncreaseAt(ceilingIncome);
      if (ceilingIncrease > 1) {
        edges.set(ceilingIncome, boundary(scenario, config.ceilingRule, config.statute, ceilingIncome,
          ceilingIncrease - 1, "state taxable income", config.ceilingTargetCents));
      }
    }
  }
  scenario.boundaries = [...edges.values()];
}

const CA_EITC_TABLE_EDGES = {
  2022: { firstEdge: 4_250, lastEdge: 5_000, maxIncome: 30_000, booklet: "instructions.html" },
  2023: { firstEdge: 4_400, lastEdge: 5_150, maxIncome: 30_950, booklet: "booklet.html" },
  2024: { firstEdge: 4_550, lastEdge: 5_300, maxIncome: 31_950, booklet: "booklet.html" },
  2025: { firstEdge: 4_700, lastEdge: 5_450, maxIncome: 32_900, booklet: "booklet.pdf" },
} as const;

function configureCaTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  const explicitTargetCents: number[] = [];
  for (let target = 5_100; target < d(30_051); target += d(100)) explicitTargetCents.push(target);
  explicitTargetCents.push(d(99_951));
  configureRecurringTaxTable(scenario, {
    statute: "California Form 540 Tax Table (https://www.ftb.ca.gov/forms/2024/2024-540-booklet.pdf)",
    rule: "California tax table band",
    ceilingRule: "California tax table ceiling transition",
    firstTargetCents: d(30_051),
    lastTargetCents: d(99_851),
    strideCents: d(100),
    maxDropCents: 999,
    ceilingTargetCents: d(100_000) + 1,
    explicitTargetCents,
    tax: (taxableCents) => caPublishedTaxCents(taxYear, filingStatus, taxableCents),
  });
  if (taxYear !== 2026 && filingStatus !== "mfs") {
    const { firstEdge, lastEdge, maxIncome, booklet } = CA_EITC_TABLE_EDGES[taxYear];
    const statute = `California Form FTB 3514 ${taxYear} Instructions (https://www.ftb.ca.gov/forms/${taxYear}/${taxYear}-3514-${booklet})`;
    const at = cachedCalculator(scenario);
    const edges = new Map(scenario.boundaries.map((edge) => [edge.income, edge]));
    for (let income = d(firstEdge) + 50; income <= d(lastEdge) + 50; income += d(50)) {
      const increase = netTax(at(income), "CA") - netTax(at(income - 1), "CA");
      if (increase > 1) {
        const entry = boundary(scenario, `California Form FTB 3514 ${taxYear} CalEITC $50 table band`, statute, income, increase - 1, "agi", income);
        entry.band = true;
        edges.set(income, entry);
      }
    }
    const maxEdge = d(maxIncome) + 1;
    if (!edges.has(maxEdge)) {
      const increase = netTax(at(maxEdge), "CA") - netTax(at(maxEdge - 1), "CA");
      if (increase > 1) {
        edges.set(maxEdge, boundary(scenario, `California Form FTB 3514 ${taxYear} CalEITC $${maxIncome.toLocaleString("en-US")} limit`, statute, maxEdge, increase - 1, "agi", maxEdge));
      }
    }
    scenario.boundaries = [...edges.values()];
  }
}

function configureNyTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  const firstTargetCents = filingStatus === "mfj" ? d(1_950) : filingStatus === "hoh" ? d(1_900) : d(1_200);
  const lowTargets = [1_300, 2_500];
  for (let target = d(50); target < firstTargetCents; target += d(50)) lowTargets.push(target);
  configureRecurringTaxTable(scenario, {
    statute: "New York State Tax Table for Form IT-201 (https://www.tax.ny.gov/pit/file/tax-tables/it201i-2024.htm)",
    rule: "New York State tax table band",
    ceilingRule: "New York State tax table ceiling transition",
    firstTargetCents,
    lastTargetCents: d(64_950),
    strideCents: d(50),
    maxDropCents: 300,
    ceilingTargetCents: d(65_000),
    recoveryWindowCents: 10_000,
    explicitTargetCents: lowTargets,
    tax: (taxableCents) => nyPublishedTaxCents(taxYear, filingStatus, taxableCents),
  });
}

function configureWiTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  const at = cachedCalculator(scenario);
  const taxableAt = (income: number) => at(income).state.taxableIncomeCents;
  const incomes = new Set(wiDeductionRowStartsCents(taxYear, filingStatus));
  let low = scenario.minimum ?? 0;
  for (const target of [d(20), d(40), ...range(1_000).map((row) => d(100 * (row + 1)))]) {
    low = crossing(target, taxableAt, low);
    incomes.add(low);
  }
  const bands = [...incomes].flatMap((income) => {
    const target = taxableAt(income);
    const increase = wiPublishedTaxCents(taxYear, filingStatus, target) - wiPublishedTaxCents(taxYear, filingStatus, taxableAt(income - 1));
    if (increase <= 1) return [];
    return [{ ...boundary(scenario, "Wisconsin tax table band", WI_TABLE_AUTHORITY, income, increase - 1, "state taxable income", target), band: true }];
  });
  scenario.boundaries = [...scenario.boundaries, ...bands].sort((a, b) => a.income - b.income);
}

function configureRiTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  configureRecurringTaxTable(scenario, {
    statute: "Rhode Island Tax Table (https://tax.ri.gov/sites/g/files/xkgbur541/files/2024-10/2024%20RI%20Tax%20Tables_Complete_d.pdf)",
    rule: "Rhode Island tax table band",
    ceilingRule: "Rhode Island tax table ceiling transition",
    firstTargetCents: d(50),
    lastTargetCents: d(99_950),
    strideCents: d(50),
    maxDropCents: 300,
    ceilingTargetCents: d(100_000),
    tax: (taxableCents) => riPublishedTaxCents(taxYear, filingStatus, taxableCents),
  });
}

function configureCtTaxTable(scenario: Scenario): void {
  const { taxYear, filingStatus } = scenario;
  configureRecurringTaxTable(scenario, {
    statute: "Conn. Gen. Stat. § 12-700 and Form CT-1040 Tax Tables (https://portal.ct.gov/drs)",
    rule: "Connecticut tax table band",
    ceilingRule: "Connecticut tax table ceiling transition",
    firstTargetCents: d(50),
    lastTargetCents: d(101_950),
    strideCents: d(50),
    maxDropCents: 300,
    ceilingTargetCents: d(102_000),
    explicitTargetCents: [1],
    tax: (taxableCents) => ctPublishedInitialTaxCents(taxYear, filingStatus, taxableCents),
  });
}

function configureOrTaxTable(scenario: Scenario, extraExemptions = 0): void {
  const { taxYear, filingStatus } = scenario;
  const statute = taxYear === 2026
    ? "Oregon 2026 withholding formulas and OR-ESTIMATE rate charts (https://www.oregon.gov/dor/forms/FormsPubs/withholding-tax-formulas_206-436_2026.pdf)"
    : `Oregon Form OR-40 tax tables (https://www.oregon.gov/dor/forms/FormsPubs/form-or-40-inst_101-040-1_${taxYear}.pdf)`;
  const at = cachedCalculator(scenario);
  const taxableAt = (income: number) => at(income).state.taxableIncomeCents;
  const credit = { 2022: 219, 2023: 236, 2024: 249, 2025: 256, 2026: 263 }[taxYear]
    * ((filingStatus === "mfj" ? 2 : 1) + extraExemptions) * 100;
  const net = (taxable: number) => Math.max(0, orPublishedTaxCents(taxYear, filingStatus, taxable) - credit);
  const edges = new Map(scenario.boundaries.map((edge) => [edge.income, edge]));
  const minIncome = scenario.minimum ?? 0;
  const maxScenarioIncome = scenario.maximum ?? maxIncome;
  let low = crossing(1, taxableAt, minIncome);
  const minTaxable = taxableAt(minIncome);
  const maxTaxable = taxableAt(maxScenarioIncome);
  const targets = [2_000, 5_000, ...Array.from({ length: 500 }, (_, i) => 10_000 + i * 10_000)]
    .filter((target) => target > minTaxable && target <= maxTaxable);
  for (const target of targets) {
    const increase = net(target) - net(target - 1);
    if (increase <= 1) continue;
    let high = Math.min(maxScenarioIncome, low + Math.max(1, target - taxableAt(low)) + 100_000);
    while (high < maxScenarioIncome && taxableAt(high) < target) high = Math.min(maxScenarioIncome, high + 100_000);
    const income = crossing(target, taxableAt, low, high);
    if (income <= minIncome || income > maxScenarioIncome) continue;
    const rule = target === 5_000_000 ? "Oregon tax table ceiling transition" : "Oregon tax table band";
    const entry = boundary(scenario, rule, statute, income, extraExemptions > 0 ? increase : increase - 1, "state taxable income", target);
    if (extraExemptions > 0) entry.band = true;
    edges.set(income, entry);
    low = income;
  }
  scenario.boundaries = [...edges.values()];
}

function configureNyRecapture(scenario: Scenario): void {
  const { taxYear, filingStatus, boundaries } = scenario;
  const status = filingStatus === "mfs" ? "single" : filingStatus;
  const table = taxYear === 2022 ? 2022 : taxYear === 2026 ? 2026 : 2023;
  const benefits = {
    2022: { single: [536, 1_293, 30_171, 32_500], mfj: [430, 646, 1_940, 60_349, 32_500], hoh: [752, 1_616, 45_261, 32_500] },
    2023: { single: [568, 1_831, 30_172, 32_500], mfj: [333, 807, 2_747, 60_350, 32_500], hoh: [787, 2_289, 45_261, 32_500] },
    2026: { single: [568, 2_047, 30_172, 32_500], mfj: [333, 807, 3_071, 60_350, 32_500], hoh: [787, 2_559, 45_260, 32_500] },
  }[table][status];
  const worksheetEdges = boundaries.filter(({ cliff }) => cliff.basis === "state taxable income");
  const statute = "N.Y. Tax Law § 601(d-1), IT-201 worksheets (https://www.tax.ny.gov/forms/current-forms/it/it201i.htm)";
  const rule = "Recapture worksheet ratio rounded to four decimal places";
  const recurrence = benefits.map((benefit, i): RecurringSteps => {
    const changeOfWorksheet = worksheetEdges[i - 1];
    const origin = changeOfWorksheet ? changeOfWorksheet.cliff.thresholdCents - 1 : d(107_650);
    const first = origin + 250;
    const worksheetStart = changeOfWorksheet?.income ?? origin;
    return {
      first: first + 500 * Math.max(0, Math.ceil((worksheetStart + 1 - first) / 500)),
      last: first + 500 * 9_999,
      stride: 500, rule, statute, maxDropCents: Math.ceil(benefit / 100) + 1,
      recoveryWindowCents: benefit >= 40_000 ? d(65_000) : d(20),
    };
  });
  for (const { cliff } of worksheetEdges) {
    cliff.recoveryWindowCents = Math.max(cliff.recoveryWindowCents, d(100_000));
  }
  scenario.recurring = recurrence;
}

function recurringBoundary(scenario: Scenario, phase: RecurringSteps, income: number): Boundary {
  const entry = boundary(scenario, phase.rule, phase.statute, income, phase.maxDropCents);
  entry.cliff.recoveryWindowCents = phase.recoveryWindowCents;
  return entry;
}

const centsMath = makeLineMath("cents");
const FAST_PATH_STATE_SCENARIO_IDS = new Set(["wages", "capital-gain", "treasury"]);

export function createFastPathStateCalculator(
  scenario: Pick<Scenario, "id" | "jurisdiction" | "taxYear" | "filingStatus" | "minimum" | "inputAt">,
): ((income: number) => ReturnType<typeof calculateStateReturn>["state"]) | undefined {
  if (scenario.jurisdiction === "federal" || !FAST_PATH_STATE_SCENARIO_IDS.has(scenario.id)) {
    return undefined;
  }
  const minimum = scenario.minimum ?? 0;
  const base = TaxReturnInputSchema.parse(scenario.inputAt(minimum));
  const params = taxParamsFor(scenario.taxYear, scenario.filingStatus);
  const deductionCents = params.federal.standardDeductionCents;
  const gainCents = base.k1LongTermCapitalGainCents;
  const treasuryCents = base.form1099Ints.reduce((sum, item) => sum + item.box3UsTreasuryInterestCents, 0);
  const taxableInterestCents = base.form1099Ints.reduce((sum, item) => sum + item.box1InterestCents + item.box3UsTreasuryInterestCents, 0);
  const investmentIncomeCents = taxableInterestCents + Math.max(0, gainCents);
  const usesFederalTax =
    scenario.jurisdiction === "AL"
    || scenario.jurisdiction === "OR"
    || scenario.jurisdiction === "MO"
    || (scenario.jurisdiction === "IA" && scenario.taxYear === 2022);
  const baseW2 = base.w2s[0];
  if (baseW2 === undefined) throw new Error("Missing base W-2 in cliff fast-path");

  const evaluate = (income: number): ReturnType<typeof calculateStateReturn>["state"] => {
    const wagesCents = income - minimum;
    const agiCents = wagesCents + taxableInterestCents + gainCents;
    const taxableIncomeBeforeFloorCents = agiCents - deductionCents;
    const taxableIncomeCents = Math.max(0, taxableIncomeBeforeFloorCents);
    const input = {
      ...base,
      w2s: [{ ...baseW2, box1WagesCents: wagesCents }],
    };
    const federal: StateFederalContext = {
      agiCents,
      totalIncomeCents: agiCents,
      wagesCents,
      taxableInterestCents,
      investmentIncomeCents,
      deductionCents,
      taxableIncomeCents,
      taxableIncomeBeforeFloorCents,
      netLongTermGainLossCents: gainCents,
      combinedCapitalGainLossCents: gainCents,
      usTreasuryInterestCents: treasuryCents,
      totalFederalTaxCents: 0,
      federalIncomeTaxCents: 0,
      federalIncomeTaxAfterCreditsCents: 0,
      federalNetInvestmentIncomeTaxCents: 0,
      qbiDeductionCents: 0,
      ordinaryDividendsCents: 0,
      usTreasuryDividendCents: 0,
      netShortTermGainLossCents: 0,
      earnedIncomeCreditCents: 0,
      childAndDependentCareCreditCents: 0,
      childTaxCreditAndOdcCents: 0,
      additionalChildTaxCreditCents: 0,
    };
    if (usesFederalTax) {
      const { incomeTaxCents } = calculateQdcgTax(taxableIncomeCents, gainCents, params, "cents");
      const niit = centsMath.applyRate(
        Math.min(investmentIncomeCents, Math.max(0, agiCents - params.federal.niitThresholdCents)),
        params.federal.niitRate,
      );
      const medicare = centsMath.applyRate(
        Math.max(0, wagesCents - params.federal.additionalMedicareThresholdCents),
        params.federal.additionalMedicareRate,
      );
      federal.totalFederalTaxCents = incomeTaxCents + niit + medicare;
      federal.federalIncomeTaxCents = federal.totalFederalTaxCents;
      federal.federalIncomeTaxAfterCreditsCents = incomeTaxCents;
      federal.federalNetInvestmentIncomeTaxCents = niit;
      federal.additionalMedicareTaxCents = medicare;
    }
    return calculateStateReturn(input, federal, centsMath).state;
  };

  const samplePoints = [minimum, Math.min(maxIncome, Math.max(minimum + 100, 10_000_000))];
  for (const sampleIncome of samplePoints) {
    const fastState = evaluate(sampleIncome);
    const fullState = calculateReturn(scenario.inputAt(sampleIncome)).state;
    assert.equal(
      fastState.taxableIncomeCents,
      fullState.taxableIncomeCents,
      `fast-path taxableIncomeCents drift ${scenario.jurisdiction}/${scenario.taxYear}/${scenario.filingStatus}/${scenario.id}@${sampleIncome}`,
    );
    assert.equal(
      fastState.totalTaxCents,
      fullState.totalTaxCents,
      `fast-path totalTaxCents drift ${scenario.jurisdiction}/${scenario.taxYear}/${scenario.filingStatus}/${scenario.id}@${sampleIncome}`,
    );
    assert.equal(
      fastState.refundableCreditsCents ?? 0,
      fullState.refundableCreditsCents ?? 0,
      `fast-path refundableCreditsCents drift ${scenario.jurisdiction}/${scenario.taxYear}/${scenario.filingStatus}/${scenario.id}@${sampleIncome}`,
    );
  }
  return evaluate;
}

function cachedCalculator(scenario: Scenario): Calculate {
  if (scenario.calculate) return scenario.calculate;
  const cache = new Map<number, CliffCalculationResult>();
  const fastStateEvaluate = createFastPathStateCalculator(scenario);
  const fn: Calculate = (income) => {
    let result = cache.get(income);
    if (result === undefined) {
      result = fastStateEvaluate ? { state: fastStateEvaluate(income) } : calculateReturn(scenario.inputAt(income));
      cache.set(income, result);
    }
    return result;
  };
  scenario.calculate = fn;
  return fn;
}

function netTax(result: CliffCalculationResult, jurisdiction: Jurisdiction): number {
  if (jurisdiction === "federal") {
    if (result.federal === undefined) throw new Error("Missing federal result");

    return -result.federal.refundOrOwedCents;
  }
  return sumSafeCents([result.state.totalTaxCents, -(result.state.refundableCreditsCents ?? 0)]);
}

const incomeGrid = [
  0, 100, 500, 2_500, 5_000, 10_000, 12_500, 15_000, 20_000, 25_000, 30_000,
  40_000, 50_000, 75_000, 100_000, 150_000, 200_000, 250_000, 500_000,
  750_000, 1_000_000, 5_000_000, 25_000_000,
].map(d);

function probePoints(scenario: Scenario, seed: number): number[] {
  const { boundaries, minimum = 0 } = scenario;
  const maximum = boundaries.reduce((end, { income, cliff }) => Math.max(end, income + cliff.recoveryWindowCents),
    scenario.maximum ?? maxIncome);
  const points = new Set([minimum, maximum]);
  const add = (amount: number) => {
    if (Number.isSafeInteger(amount) && amount >= minimum && amount <= maximum) points.add(amount);
  };
  for (const center of [...incomeGrid, ...(scenario.centers ?? [])]) {
    for (const offset of [-101, -1, 0, 1, 101]) add(center + offset);
  }
  for (const { income, cliff, band } of boundaries) {
    const offsets = band ? [-1, 0, 1] : [-201, -101, -3, -2, -1, 0, 1, 2, 100, 200];
    for (const offset of offsets) add(income + offset);
    if (!band) {
      for (let i = 1; i <= 8; i++) add(income + Math.ceil(cliff.recoveryWindowCents * i / 8));
    }
  }

  let random = seed >>> 0;
  for (let i = 0; i < 32; i++) {
    random = (Math.imul(1_664_525, random) + 1_013_904_223) >>> 0;
    const fraction = random / 0x1_0000_0000;
    const first = minimum + Math.floor((maximum - minimum) * fraction ** 3);
    for (const offset of [0, 1, 100, 500]) add(first + offset);
  }
  return [...points].sort((a, b) => a - b);
}

function inspect(scenario: Scenario, seed: number, report: CliffReport): void {
  const { id, jurisdiction, taxYear, filingStatus } = scenario;
  const resultAt = cachedCalculator(scenario);
  const afterTax = (income: number) => sumSafeCents([income, -netTax(resultAt(income), jurisdiction)]);
  const taxableAt = (income: number) => resultAt(income).state.taxableIncomeCents;
  const entriesByIncome = new Map<number, Boundary>();
  for (const entry of scenario.boundaries) {
    if (entriesByIncome.has(entry.income)) throw new Error(`Duplicate cliff boundary ${entry.cliff.id}`);
    entriesByIncome.set(entry.income, entry);
  }
  for (const phase of scenario.recurring ?? []) {
    if (phase.last < phase.first) continue;
    const { taxableFirstCents, taxableLastCents, taxableStrideCents } = phase;
    const mid = taxableFirstCents !== undefined && taxableLastCents !== undefined && taxableStrideCents !== undefined
      ? crossing(
        taxableFirstCents + Math.floor(
          (taxableLastCents - taxableFirstCents) / (2 * taxableStrideCents),
        ) * taxableStrideCents,
        taxableAt,
        phase.first,
      )
      : phase.first + Math.floor((phase.last - phase.first) / (2 * phase.stride)) * phase.stride;
    for (const income of [phase.first, mid, phase.last]) {
      if (!entriesByIncome.has(income)) entriesByIncome.set(income, recurringBoundary(scenario, phase, income));
    }
  }
  const initial = probePoints({ ...scenario, boundaries: [...entriesByIncome.values()] }, seed);
  const allPoints = new Set(initial);
  for (const phase of scenario.recurring ?? []) {


    const { taxableFirstCents, taxableLastCents, taxableStrideCents } = phase;
    const hasTaxablePhase = taxableFirstCents !== undefined && taxableLastCents !== undefined && taxableStrideCents !== undefined;
    for (const [i, before] of initial.slice(0, -1).entries()) {
      const after = initial[i + 1];
      if (after === undefined) continue;
      if (after < phase.first || before >= phase.last) continue;
      if (after - before > phase.stride && afterTax(before) <= afterTax(after)) continue;
      if (hasTaxablePhase) {
        const startTarget = taxableFirstCents + Math.max(
          0,
          Math.ceil((taxableAt(before) + 1 - taxableFirstCents) / taxableStrideCents),
        ) * taxableStrideCents;
        const endTarget = Math.min(taxableAt(after), taxableLastCents);
        let low = before;
        for (let target = startTarget; target <= endTarget; target += taxableStrideCents) {
          const income = crossing(target, taxableAt, low);
          allPoints.add(income - 1);
          allPoints.add(income);
          if (!entriesByIncome.has(income)) entriesByIncome.set(income, recurringBoundary(scenario, phase, income));
          low = income;
        }
        continue;
      }
      const first = phase.first + Math.max(0, Math.ceil((before + 1 - phase.first) / phase.stride)) * phase.stride;
      for (let income = first; income <= Math.min(after, phase.last); income += phase.stride) {
        allPoints.add(income - 1);
        allPoints.add(income);
        if (!entriesByIncome.has(income)) entriesByIncome.set(income, recurringBoundary(scenario, phase, income));
      }
    }
  }
  const entries = extendRecoveryWindows([...entriesByIncome.values()].sort((a, b) => a.income - b.income));
  const unlisted: CliffFinding[] = [];
  const points = [...allPoints].sort((a, b) => a - b);
  const drops = new Map<number, number>();
  const finding = (kind: CliffFinding["kind"], beforeCents: number, afterCents: number, dropCents: number, cliff?: TaxCliff) => {
    const event = { kind, jurisdiction, taxYear, filingStatus, scenario: id, beforeCents, afterCents, dropCents, cliff };
    report.findings.push(event);
    if (kind === "unlisted") unlisted.push(event);
  };
  for (const [index, before] of points.slice(0, -1).entries()) {
    const after = points[index + 1];
    if (after === undefined) continue;
    const drop = afterTax(before) - afterTax(after);
    const known = after === before + 1 ? entriesByIncome.get(after)?.cliff : undefined;
    report.comparisons++;
    if (known) {
      drops.set(after, Math.max(0, drop));
      if (drop <= 0) finding("missing", before, after, drop, known);
      else if (drop > known.maxDropCents) finding("bound", before, after, drop, known);
      else report.observed++;
    } else if (drop > 0) {
      const multiLineRounding = after === before + 1 && drop === 1 && afterTax(before + 2) >= afterTax(before);
      const chartRounding = jurisdiction === "OR" && (drop <= 2 || (drop < 100 && afterTax(after + 200) >= afterTax(before)));
      if (!multiLineRounding && !chartRounding) finding("unlisted", before, after, drop);
    }
  }
  for (const [index, { income, cliff }] of entries.entries()) {
    report.catalog.push(cliff);
    if (!drops.has(income)) finding("missing", income - 1, income, 0, cliff);
    const end = income + cliff.recoveryWindowCents;


    const remaining = afterTax(income - 1) - afterTax(end);
    if (remaining > 0) finding("unrecovered", income - 1, end, remaining, cliff);
    const nextCliff = entries[index + 1]?.income ?? Infinity;
    const oscillation = unlisted.find((event) => event.beforeCents >= income && event.afterCents <= Math.min(end, nextCliff - 1));
    if (oscillation) finding("oscillation", oscillation.beforeCents, oscillation.afterCents, oscillation.dropCents, cliff);
  }


  const rawWholeTargets = scenario.boundaries.filter(
    (entry) =>
      !entry.band &&
      !entry.cliff.rule.includes("tax table band") &&
      !entry.cliff.rule.includes("Tax Table step") &&
      !entry.cliff.rule.includes("Low-income table band"),
  );
  const wholeTargets =
    rawWholeTargets.length <= 12
      ? rawWholeTargets
      : Array.from(
          new Set([
            0,
            rawWholeTargets.length - 1,
            ...Array.from({ length: 10 }, (_, idx) => Math.floor(((idx + 1) * (rawWholeTargets.length - 1)) / 11)),
          ]),
        ).flatMap((idx) => {
          const target = rawWholeTargets[idx];
          return target === undefined ? [] : [target];
        });
  if (wholeTargets.length > 0) {
    const minIncome = scenario.minimum ?? 0;
    const maxScenarioIncome = entries.reduce((end, { income, cliff }) => Math.max(end, income + cliff.recoveryWindowCents),
      scenario.maximum ?? maxIncome);
    const wholeCache = new Map<number, TaxCalculationResult>();
    const wholeNetTaxAt = (income: number) => {
      let res = wholeCache.get(income);
      if (res === undefined) {
        res = calculateReturn(scenario.inputAt(income, "wholeDollar"));
        wholeCache.set(income, res);
      }
      return netTax(res, jurisdiction);
    };
    const wholeAfterTax = (income: number) => sumSafeCents([income, -wholeNetTaxAt(income)]);
    const roundingAllowance = jurisdiction === "federal" ? 1_300 : jurisdiction === "OR" ? 1_000 : 300;
    for (const { income, cliff } of wholeTargets) {
      const neighborhood = [income - 100, income, income + 100].filter((p) => p >= minIncome && p <= maxScenarioIncome);
      for (const probe of neighborhood) {
        const tax = wholeNetTaxAt(probe);
        if (tax % 100 !== 0) {
          finding("bound", probe, probe, Math.abs(tax % 100), cliff);
        }
      }
      for (let i = 0; i < neighborhood.length - 1; i++) {
        const before = neighborhood[i];
        const after = neighborhood[i + 1];
        if (before === undefined || after === undefined) continue;
        const drop = wholeAfterTax(before) - wholeAfterTax(after);
        report.comparisons++;
        if (drop > 0) {
          const nearbyMax = entries
            .filter((entry) => entry.income > before - 50 && entry.income <= after + 50)
            .reduce((sum, entry) => sum + entry.cliff.maxDropCents, 0);
          const allowed = Math.max(cliff.maxDropCents, nearbyMax) + roundingAllowance;
          if (drop > allowed) finding("bound", before, after, drop, cliff);
        }
      }
    }
  }
}

export interface CliffSweepOptions {
  taxYears?: readonly TaxYear[];
  filingStatuses?: readonly FilingStatus[];
  states?: readonly FilingStateCode[];
  seed?: number;
  stateCenters?: (row: StateCase) => readonly number[];
  additionalCentersCents?: readonly number[];
}

export type CliffShardTask =
  | {
    scope: "federal";
    taxYear: TaxYear;
    filingStatus: FilingStatus;
    scenarioIndex: number;
    seed: number;
    additionalCentersCents: readonly number[];
  }
  | {
    scope: "state";
    taxYear: TaxYear;
    filingStatus: FilingStatus;
    state: FilingStateCode;
    startSeed: number;
    expectedCount: number;
    stateCenters: readonly number[];
    additionalCentersCents: readonly number[];
  };

function stateScenarioCount(row: StateCase): number {
  return 1
    + (row.state === "MD" ? 3 + (row.taxYear >= 2025 ? 1 : 0) : 0)
    + (row.state === "NC" ? 1 : 0)
    + (row.state === "IN" ? 1 : 0)
    + (row.state === "VA" ? 2 : 0)
    + (row.state === "OR" && row.taxYear >= 2023 && row.filingStatus !== "mfs" ? 1 : 0)
    + (row.state === "VT" ? 1 : 0)
    + (row.state === "NE" && row.filingStatus !== "mfs" ? 1 : 0)
    + (row.state === "NE" && row.taxYear <= 2023 ? 1 : 0);
}

export function enumerateCliffTasks(scope: "federal" | "state", options: CliffSweepOptions = {}): CliffShardTask[] {
  const { taxYears = TAX_YEARS, filingStatuses = FILING_STATUSES, states = US_STATE_CODES,
    seed = 0x7a9c11ff, stateCenters = () => [], additionalCentersCents = [] } = options;
  const tasks: CliffShardTask[] = [];
  let sequence = seed;
  for (const taxYear of taxYears) for (const filingStatus of filingStatuses) {
    if (scope === "federal") {
      const scenarios = federalScenarios(taxYear, filingStatus);
      for (let scenarioIndex = 0; scenarioIndex < scenarios.length; scenarioIndex++) {
        tasks.push({ scope: "federal", taxYear, filingStatus, scenarioIndex, seed: sequence++, additionalCentersCents });
      }
      continue;
    }
    for (const state of states) {
      const row = { state, taxYear, filingStatus };
      const expectedCount = stateScenarioCount(row);
      tasks.push({
        scope: "state",
        taxYear,
        filingStatus,
        state,
        startSeed: sequence,
        expectedCount,
        stateCenters: stateCenters(row),
        additionalCentersCents,
      });
      sequence += expectedCount;
    }
  }
  return tasks;
}

export function runCliffShardTask(task: CliffShardTask): CliffReport {
  const report: CliffReport = { catalog: [], observed: 0, comparisons: 0, findings: [] };
  if (task.scope === "federal") {
    const scenario = federalScenarios(task.taxYear, task.filingStatus)[task.scenarioIndex];
    if (!scenario) {
      throw new Error(`Missing federal scenario ${task.taxYear}/${task.filingStatus}#${task.scenarioIndex}`);
    }
    const centers = [...(scenario.centers ?? []), ...task.additionalCentersCents];
    inspect({ ...scenario, centers }, task.seed, report);
    return report;
  }
  const row = { state: task.state, taxYear: task.taxYear, filingStatus: task.filingStatus };
  const scenarios = stateScenarios(row, task.stateCenters);
  if (scenarios.length !== task.expectedCount) {
    throw new Error(`State scenario count mismatch ${task.state}/${task.taxYear}/${task.filingStatus}: ${scenarios.length} !== ${task.expectedCount}`);
  }
  for (const [i, scenario] of scenarios.entries()) {
    const centers = [...(scenario.centers ?? []), ...task.additionalCentersCents];
    inspect({ ...scenario, centers }, task.startSeed + i, report);
  }
  return report;
}

export function mergeCliffReports(reports: readonly CliffReport[]): CliffReport {
  const merged: CliffReport = { catalog: [], observed: 0, comparisons: 0, findings: [] };
  for (const report of reports) {
    merged.observed += report.observed;
    merged.comparisons += report.comparisons;
    merged.catalog.push(...report.catalog);
    merged.findings.push(...report.findings);
  }
  return merged;
}

export async function sweepTaxCliffsSharded(scope: "federal" | "state", options: CliffSweepOptions = {}): Promise<CliffReport> {
  const tasks = enumerateCliffTasks(scope, options);
  if (tasks.length === 0) return { catalog: [], observed: 0, comparisons: 0, findings: [] };
  const workerCount = resolveFormalWorkerCount(tasks.length);
  if (workerCount <= 1 || typeof Worker === "undefined") {
    return mergeCliffReports(tasks.map(runCliffShardTask));
  }
  const shardReports = await runWorkerPool<CliffShardTask, CliffReport>(
    new URL("./cliff-worker.ts", import.meta.url),
    tasks,
    workerCount,
  );
  return mergeCliffReports(shardReports);
}

export function sweepTaxCliffs(scope: "federal" | "state", options: CliffSweepOptions = {}): CliffReport {
  const report: CliffReport = { catalog: [], observed: 0, comparisons: 0, findings: [] };
  const { taxYears = TAX_YEARS, filingStatuses = FILING_STATUSES, states = US_STATE_CODES,
    seed = 0x7a9c11ff, stateCenters = () => [], additionalCentersCents = [] } = options;
  let sequence = seed;
  for (const taxYear of taxYears) for (const filingStatus of filingStatuses) {
    const scenarios = scope === "federal" ? federalScenarios(taxYear, filingStatus) : states.flatMap((state) => {
      const row = { state, taxYear, filingStatus };
      return stateScenarios(row, stateCenters(row));
    });
    for (const scenario of scenarios) {
      const centers = [...(scenario.centers ?? []), ...additionalCentersCents];
      inspect({ ...scenario, centers }, sequence++, report);
    }
  }
  return report;
}

export function assertTaxCliffReport(report: CliffReport): void {
  const traces = new Map<string, CliffFinding>();
  for (const event of report.findings) {
    const group = `${event.kind}/${event.jurisdiction}/${event.scenario}`;
    const previous = traces.get(group);
    if (!previous || event.dropCents > previous.dropCents) traces.set(group, event);
  }
  if (!traces.size) return;
  const lines = [...traces.values()].map((event) =>
    `${event.kind} ${event.jurisdiction}/${event.taxYear}/${event.filingStatus}/${event.scenario} ` +
    `${event.beforeCents} -> ${event.afterCents}: ${event.dropCents} cents lost` +
    (event.cliff ? ` (${event.cliff.rule}; limit ${event.cliff.maxDropCents} cents)` : ""));
  throw new Error(
    `${report.findings.length} cliff findings after ${report.comparisons} comparisons; ` +
    `${report.observed}/${report.catalog.length} observed within bounds\n${lines.join("\n")}`,
  );
}

type CatalogPin = Partial<Pick<TaxCliff, "jurisdiction" | "basis" | "thresholdCents" | "maxDropCents">> & {
  rule?: string;
  taxYears?: readonly TaxYear[];
};

const CATALOG_PINS: Record<"federal" | "state", readonly CatalogPin[]> = {
  federal: [
    { rule: "Saver's Credit" },
    { basis: "investment income", thresholdCents: 1_220_001 },
    { rule: "second rate phase-down", taxYears: [2026] },
    { rule: "car loan interest", thresholdCents: 10_000_001 },
    { rule: "400% cutoff", thresholdCents: 6_260_001 },
  ],
  state: [
    { jurisdiction: "AZ", thresholdCents: 1_250_001 },
    { jurisdiction: "CT", thresholdCents: 3_000_001 },
    { jurisdiction: "IN", thresholdCents: 4_000_000 },
    { jurisdiction: "MD", rule: "senior tax credit", thresholdCents: 10_000_001 },
    { jurisdiction: "MD", rule: "Maryland CDCC", thresholdCents: 3_200_100 },
    { jurisdiction: "NC", rule: "NC child deduction", thresholdCents: 4_000_001 },
    { jurisdiction: "NE", thresholdCents: 2_200_001 },
    { jurisdiction: "NE", thresholdCents: 4_931_001 },
    { jurisdiction: "NY", thresholdCents: 2_500_000_001 },
    { jurisdiction: "PA", thresholdCents: 650_001 },
    { jurisdiction: "SC", taxYears: [2025], thresholdCents: 3_680_000, maxDropCents: 599 },
    { jurisdiction: "SC", taxYears: [2025], thresholdCents: 10_000_000, maxDropCents: 299 },
    { jurisdiction: "VA", rule: "Low-Income Individuals Tax Credit" },
    { jurisdiction: "VA", rule: "58.1-321" },
  ],
};

function matchesPin(cliff: TaxCliff, pin: CatalogPin): boolean {
  if (pin.rule !== undefined && !cliff.rule.includes(pin.rule)) return false;
  if (pin.taxYears !== undefined && cliff.taxYears.join(",") !== pin.taxYears.join(",")) return false;
  return (["jurisdiction", "basis", "thresholdCents", "maxDropCents"] as const)
    .every((key) => pin[key] === undefined || cliff[key] === pin[key]);
}

export function assertCliffCatalogShape(scope: "federal" | "state", report: CliffReport, pins = true): void {
  const problems: string[] = [];
  if (report.observed !== report.catalog.length) problems.push(`observed ${report.observed} of ${report.catalog.length} catalog cliffs`);
  const unrecovered = report.findings.filter(({ kind }) => kind === "unrecovered").length;
  if (unrecovered) problems.push(`${unrecovered} unrecovered cliffs`);
  if (new Set(report.catalog.map(({ id }) => id)).size !== report.catalog.length) problems.push("duplicate cliff ids");
  for (const cliff of report.catalog) {
    if (!(cliff.thresholdCents > 0 && cliff.maxDropCents > 0 && cliff.recoveryWindowCents > cliff.maxDropCents)) {
      problems.push(`malformed cliff ${cliff.id}`);
    }
  }
  for (const pin of pins ? CATALOG_PINS[scope] : []) {
    if (!report.catalog.some((cliff) => matchesPin(cliff, pin))) problems.push(`missing pinned ${scope} cliff ${JSON.stringify(pin)}`);
  }
  if (problems.length) throw new Error(`${scope} cliff catalog shape:\n${problems.join("\n")}`);
}

import { form1040LineLabels } from "../core/index.js";
import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { miscOwner, taxParamsFor } from "../core/params.js";
import { computeScheduleCBusinessAmounts } from "../core/schemas.js";
import { calculateSelfEmploymentTax, form1099MiscSeCents, summarizeNecAndMisc } from "../core/self-employment.js";
import { ssTaxableTipsAndWagesByOwner } from "../form-4137-8919.js";
import { k1ScheduleSeCents } from "../k1-self-employment.js";
import { type Ctx, finish, formTrace, priorLine } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function schedule2AdditionalMedicareCents(f: {
  additionalMedicareTaxCents: number;
  additionalMedicareSeTaxCents?: number;
  additionalMedicareWageAndRrtaTaxCents?: number;
  seNetEarningsCents: number;
  wagesCents: number;
}): { seCents: number; wageCents: number } {
  const seCents = f.additionalMedicareSeTaxCents ?? (f.seNetEarningsCents > 0 && f.wagesCents === 0 ? f.additionalMedicareTaxCents : 0);
  const wageCents = f.additionalMedicareWageAndRrtaTaxCents ?? sumSafeCents([f.additionalMedicareTaxCents, -seCents]);
  return { seCents, wageCents };
}

function netCapitalGain({ input, fed }: Ctx): { cents: number; source: string } {
  const { netLongTermGainLossCents: longTerm, combinedCapitalGainLossCents: combined } = fed.scheduleD;
  const gainCents = longTerm > 0 && combined > 0 ? Math.min(longTerm, combined) : 0;
  const electedCents = fed.deductionUsed === "itemized" ? (fed.form4952?.electedQualifiedDividendsAndLtcgCents ?? 0) : 0;
  const sources: string[] = [];
  if (
    input.form1099Divs.some(
      (d) =>
        (fed.qualifiedDividendsCents !== 0 && d.box1bQualifiedDividendsCents > 0) || (gainCents !== 0 && d.box2aCapitalGainDistCents > 0),
    )
  )
    sources.push("input.form1099Divs");
  if (gainCents !== 0) {
    if (input.capitalLots.length) sources.push("input.capitalLots");
    for (const key of ["form4797Section1231GainCents", "k1LongTermCapitalGainCents", "priorLongTermLossCarryforwardCents"] as const) {
      if (input[key] !== 0) sources.push(`input.${key}`);
    }
    if (combined < longTerm) {
      if (input.k1ShortTermCapitalGainCents !== 0) sources.push("input.k1ShortTermCapitalGainCents");
      if (input.priorShortTermLossCarryforwardCents !== 0) sources.push("input.priorShortTermLossCarryforwardCents");
    }
  }
  if (
    input.scheduleK1s?.some(
      (k) =>
        (fed.qualifiedDividendsCents && k.qualifiedDividendsCents) ||
        (gainCents &&
          (k.netLongTermCapitalGainCents || k.netSection1231GainCents || (combined < longTerm && k.netShortTermCapitalGainCents))),
    )
  )
    sources.push("input.scheduleK1s");
  if (gainCents && input.k1s?.some((k) => k.passiveSection1231GainCents || k.nonpassiveSection1231GainCents)) {
    sources.push("input.k1s");
  }
  if (electedCents !== 0) {
    if (input.electQualifiedDividendsAndLtcgCents) sources.push("input.electQualifiedDividendsAndLtcgCents");
    if (input.scheduleA?.investmentInterest?.electionCents) sources.push("input.scheduleA.investmentInterest.electionCents");
  }
  return { cents: sumSafeCents([fed.qualifiedDividendsCents, gainCents, -electedCents]), source: sources.join(" / ") };
}

interface QbiParts {
  baseCents: number;
  businessCents: number;
  reitCents: number;
}

function qbiParts({ input, fed }: Ctx): QbiParts | null {
  if (input.k1s?.length || input.scheduleK1s?.length) return null;
  const { line, applyRationalRate } = makeLineMath(fed.roundingMode);
  const reitCents = applyRationalRate(line(sumSafeCents(input.form1099Divs.map((f) => f.section199aDividendsCents))), 1n, 5n);
  if (fed.qbiTrades) {
    return {
      baseCents: sumSafeCents(fed.qbiTrades.map((t) => t.netQbiCents)),
      businessCents: sumSafeCents(fed.qbiTrades.map((t) => t.componentCents)),
      reitCents,
    };
  }
  if (fed.qbiAboveThreshold || input.priorQbiSstbLossCarryforwardCents > 0) return null;
  const baseCents = sumSafeCents([
    fed.scheduleCNetProfitCents,
    fed.scheduleF?.line34NetFarmProfitCents ?? 0,
    -fed.deductibleHalfSeTaxCents,
    -(fed.individualBreaks?.seRetirement?.deductionCents ?? 0),
    -(fed.individualBreaks?.seHealthInsurance?.deductionCents ?? 0),
    -line(input.priorQbiLossCarryforwardCents),
  ]);
  return { baseCents, businessCents: applyRationalRate(Math.max(0, baseCents), 1n, 5n), reitCents };
}

const QBI_FORM_8995 = {
  before: { ruleId: "8995.11.taxable-before-qbi", citation: "Form 8995 line 11; IRC §199A(e)(1)" },
  cap: { ruleId: "8995.14.income-limitation", citation: "Form 8995 lines 12-14; IRC §199A(a)" },
  base: { ruleId: "8995.4.qbi-base", citation: "Form 8995 lines 2-4; Treas. Reg. §1.199A-3(b)" },
  component: { ruleId: "8995.10.qbi-component", citation: "Form 8995 lines 5-10; IRC §199A(b)" },
};

const QBI_FORM_8995A: typeof QBI_FORM_8995 = {
  before: { ruleId: "8995a.33.taxable-before-qbi", citation: "Form 8995-A line 33; IRC §199A(e)(1)" },
  cap: { ruleId: "8995a.36.income-limitation", citation: "Form 8995-A lines 34-36; IRC §199A(a)" },
  base: { ruleId: "8995a.2.qbi-base", citation: "Form 8995-A line 2; Treas. Reg. §1.199A-3(b)" },
  component: { ruleId: "8995a.32.qbi-component", citation: "Form 8995-A lines 27-32; IRC §199A(b)" },
};

export function traceQbiDeduction(t: LineTrace, ctx: Ctx, ruleId: string, citation: string, source: string): void {
  const { fed, final } = ctx;
  const { applyRationalRate } = makeLineMath(fed.roundingMode);
  const lines = form1040LineLabels(fed.taxYear);
  const rules = fed.qbiAboveThreshold ? QBI_FORM_8995A : QBI_FORM_8995;
  const beforeQbiCents = Math.max(0, sumSafeCents([fed.agiCents, -fed.deductionCents, -fed.obbbDeductionsCents]));
  const beforeFrom = [priorLine(final, lines.agi), priorLine(final, lines.deduction)];
  if (fed.obbbDeductionsCents !== 0) {
    beforeFrom.push(t.fact("obbb", "Schedule 1-A deductions", "input.obbbDeductions", fed.obbbDeductionsCents));
  }
  const before = t.step(
    "before-qbi",
    rules.before.ruleId,
    rules.before.citation,
    "Taxable income before the QBI deduction (AGI less deductions, not below zero)",
    beforeFrom,
    beforeQbiCents,
  );
  const { cents: gainCents, source: gainSource } = netCapitalGain(ctx);
  const capCents = applyRationalRate(Math.max(0, sumSafeCents([beforeQbiCents, -gainCents])), 1n, 5n);
  const capFrom = [before];
  if (gainCents !== 0) {
    capFrom.push(
      gainSource
        ? t.fact("net-capital-gain", "Net capital gain (including qualified dividends)", gainSource, gainCents)
        : priorLine(final, lines.capitalGain),
    );
  }
  const cap = t.step(
    "income-cap",
    rules.cap.ruleId,
    rules.cap.citation,
    "Taxable-income cap: 20% of taxable income before QBI less net capital gain (including qualified dividends)",
    capFrom,
    capCents,
  );
  const from = [cap];
  const parts = qbiParts(ctx);
  const componentCents = parts ? sumSafeCents([parts.businessCents, parts.reitCents]) : 0;
  if (parts && Math.min(componentCents, capCents) === fed.qbiDeductionCents) {
    const base = t.step(
      "qbi-base",
      rules.base.ruleId,
      rules.base.citation,
      "Qualified business income after SE tax, retirement, health insurance and prior-loss reductions",
      [t.fact("qbi-source", "Business income", source)],
      parts.baseCents,
    );
    from.push(
      t.step(
        "qbi-component",
        rules.component.ruleId,
        rules.component.citation,
        "20% QBI component (business QBI after any limits, plus 20% of section 199A REIT dividends)",
        [base],
        componentCents,
      ),
    );
  }
  t.step(
    "val",
    ruleId,
    citation,
    "Qualified business income deduction (up to 20% of qualified business income subject to taxable income and W-2/UBIA limits)",
    from,
    fed.qbiDeductionCents,
  );
}

const SE_PORTIONS = {
  net: {
    key: "net-earnings",
    ruleId: "schedule-se.6",
    citation: "Schedule SE lines 4a-6; IRC §1402(a)(12)",
    statement: "Net earnings from self-employment (92.35% of net profit)",
  },
  socialSecurity: {
    key: "social-security",
    ruleId: "schedule-se.10",
    citation: "Schedule SE line 10; IRC §1401(a)",
    statement: "12.4% Social Security portion (limited to the wage base remaining after W-2 wages)",
  },
  medicare: {
    key: "medicare",
    ruleId: "schedule-se.11",
    citation: "Schedule SE line 11; IRC §1401(b)",
    statement: "2.9% Medicare portion",
  },
};

interface SePortionSteps {
  net: string;
  socialSecurity: string;
  medicare: string;
}

function seStep(t: LineTrace, portion: keyof SePortionSteps, from: readonly string[], cents: number, owner?: string): string {
  const { key, ruleId, citation, statement } = SE_PORTIONS[portion];
  return owner === undefined
    ? t.step(key, ruleId, citation, statement, from, cents)
    : t.step(`${key}.${owner}`, `${ruleId}.${owner}`, citation, `${statement}, ${owner} spouse's Schedule SE`, from, cents);
}

interface SeOwnerTax {
  owner: "primary" | "spouse";
  seNetEarningsCents: number;
  socialSecurityTaxCents: number;
  medicareTaxCents: number;
}

function jointSeOwners({ input, fed }: Ctx): SeOwnerTax[] | null {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  if (!params.includesSpouseWages) return null;
  const math = makeLineMath(input.roundingMode);
  const { primarySeProfitCents, spouseSeProfitCents } = summarizeNecAndMisc(input, params, math);
  if (primarySeProfitCents <= 0 || spouseSeProfitCents <= 0) return null;
  const priorWages = ssTaxableTipsAndWagesByOwner(input, params, math);
  const primary = calculateSelfEmploymentTax(input, params, primarySeProfitCents, 0, math, priorWages);
  const spouse = calculateSelfEmploymentTax(input, params, 0, spouseSeProfitCents, math, priorWages);
  if (
    !primary.seNetEarningsCents ||
    !spouse.seNetEarningsCents ||
    sumSafeCents([primary.seNetEarningsCents, spouse.seNetEarningsCents]) !== fed.seNetEarningsCents ||
    sumSafeCents([primary.seTaxCents, spouse.seTaxCents]) !== fed.seTaxCents
  )
    return null;
  return (["primary", "spouse"] as const).map((owner) => {
    const { seNetEarningsCents, seTaxCents } = owner === "primary" ? primary : spouse;
    const medicareTaxCents = math.applyRationalRate(seNetEarningsCents, 29n, 1_000n);
    return { owner, seNetEarningsCents, medicareTaxCents, socialSecurityTaxCents: sumSafeCents([seTaxCents, -medicareTaxCents]) };
  });
}

export interface SeIncomeSource {
  source: string;
  label: string;
}

export function addSeIncomeFacts(
  t: LineTrace,
  key: string,
  label: string,
  sources: readonly SeIncomeSource[],
  amountCents?: number,
  summary?: string,
): string[] {
  if (sources.length === 0) return [];
  if (sources.length === 1) {
    const only = sources[0];
    if (!only) return [];
    return [t.fact(key, label, only.source, amountCents, summary)];
  }
  return sources.map((entry, index) =>
    t.fact(`${key}.${index + 1}`, label, entry.source, undefined, summary ? `${summary} — ${entry.label}` : entry.label),
  );
}

function seSource({ input, fed }: Pick<Ctx, "input" | "fed">, owner?: SeOwnerTax["owner"]): SeIncomeSource[] {
  const matches = (who = "primary") => owner === undefined || who === owner;
  const sources: SeIncomeSource[] = [];
  const add = (source: string, label: string) => sources.push({ source, label });
  if (matches(input.scheduleCOwner) && input.scheduleCNetProfitCents) add("input.scheduleCNetProfitCents", "Schedule C net profit");
  if (matches(input.scheduleCOwner) && input.scheduleCExpensesCents) add("input.scheduleCExpensesCents", "Schedule C expenses");
  if (matches("spouse") && input.spouseScheduleCNetProfitCents) add("input.spouseScheduleCNetProfitCents", "Spouse Schedule C net profit");
  if (input.scheduleCBusinesses?.some((b) => matches(b.owner) && computeScheduleCBusinessAmounts(b).netProfitCents !== 0))
    add("input.scheduleCBusinesses", "Schedule C businesses");
  if (input.form1099Necs.some((f) => matches(f.owner) && f.box1NonemployeeCompensationCents))
    add("input.form1099Necs", "1099-NEC self-employment income");
  if (input.form1099Miscs.some((f) => matches(miscOwner(f, input)) && form1099MiscSeCents(f)))
    add("input.form1099Miscs", "1099-MISC self-employment income");
  if (input.form1099Ks?.some((f) => matches(f.owner) && !f.isPersonalOrNonBusiness && f.box1aGrossAmountCents))
    add("input.form1099Ks", "1099-K business gross receipts");
  if (input.scheduleF && matches(input.scheduleF.owner) && fed.scheduleF?.line34NetFarmProfitCents)
    add("input.scheduleF", "Schedule F farm income");
  if (input.k1s?.some((k) => matches(k.owner) && k.selfEmploymentEarningsCents)) add("input.k1s", "K-1 self-employment earnings");
  if (input.scheduleK1s?.some((k) => matches(k.owner) && k1ScheduleSeCents(k, 0).scheduleSeCents !== 0))
    add("input.scheduleK1s", "Schedule K-1 self-employment earnings");
  const clergy = fed.clergyTax;
  if (input.clergyTax && clergy && matches(clergy.owner) && !clergy.seExempt && clergy.seHousingAllowanceIncludedCents !== 0)
    add("input.clergyTax", "Clergy housing allowance");
  return sources;
}

export function seIncomeSources(ctx: Pick<Ctx, "input" | "fed">): SeIncomeSource[] {
  return seSource(ctx);
}

function traceOwnerSe(t: LineTrace, owners: readonly SeOwnerTax[], ctx: Ctx): SePortionSteps {
  const { fed } = ctx;
  const perOwner = owners.map(({ owner, seNetEarningsCents, socialSecurityTaxCents, medicareTaxCents }) => {
    const income = addSeIncomeFacts(
      t,
      `se-sources.${owner}`,
      `Self-employment income (${owner} spouse)`,
      seSource(ctx, owner),
      undefined,
      "separate Schedule SE",
    );
    const net = seStep(t, "net", income, seNetEarningsCents, owner);
    return {
      net,
      socialSecurity: seStep(t, "socialSecurity", [net], socialSecurityTaxCents, owner),
      medicare: seStep(t, "medicare", [net], medicareTaxCents, owner),
    };
  });
  const combine = (portion: keyof SePortionSteps, cents: number): string =>
    seStep(
      t,
      portion,
      perOwner.map((steps) => steps[portion]),
      cents,
    );
  return {
    net: combine("net", fed.seNetEarningsCents),
    socialSecurity: combine("socialSecurity", sumSafeCents(owners.map((o) => o.socialSecurityTaxCents))),
    medicare: combine("medicare", sumSafeCents(owners.map((o) => o.medicareTaxCents))),
  };
}

function traceSingleSe(t: LineTrace, ctx: Ctx): SePortionSteps {
  const { fed } = ctx;
  const sources = seSource(ctx);
  const { applyRationalRate } = makeLineMath(fed.roundingMode);
  const profitReconciles = applyRationalRate(Math.max(0, fed.scheduleCNetProfitCents), 9235n, 10_000n) === fed.seNetEarningsCents;
  const netFrom =
    sources.length === 0
      ? [priorLine(ctx.final, "9")]
      : profitReconciles
        ? [
            t.step(
              "profit",
              "schedule-se.3",
              "Schedule SE lines 2-3; IRC §1402(a)",
              "Schedule C / self-employment net profit",
              addSeIncomeFacts(t, "se-net", "Self-employment profit", sources, fed.scheduleCNetProfitCents),
              fed.scheduleCNetProfitCents,
            ),
          ]
        : addSeIncomeFacts(t, "se-sources", "Self-employment income", sources);
  const net = seStep(t, "net", netFrom, fed.seNetEarningsCents);
  const medicareCents = Math.min(fed.seTaxCents, applyRationalRate(fed.seNetEarningsCents, 29n, 1_000n));
  return {
    net,
    socialSecurity: seStep(t, "socialSecurity", [net], sumSafeCents([fed.seTaxCents, -medicareCents])),
    medicare: seStep(t, "medicare", [net], medicareCents),
  };
}

export function buildScheduleSE(ctx: Ctx): LineProvenance[] {
  const { fed } = ctx;
  if (fed.seTaxCents === 0) return [];
  const tSe12 = formTrace("schedSE", "Schedule SE", "12", "Self-employment tax across filers");
  const owners = jointSeOwners(ctx);
  const { socialSecurity, medicare } = owners ? traceOwnerSe(tSe12, owners, ctx) : traceSingleSe(tSe12, ctx);
  tSe12.step(
    "deductible-half",
    "schedule-se.13.preview",
    "Schedule SE line 13; Schedule 1 line 15; IRC §164(f)",
    "Deductible one-half of self-employment tax, carried to Schedule 1 line 15",
    [socialSecurity, medicare],
    fed.deductibleHalfSeTaxCents,
  );
  const total = tSe12.step(
    "se-tax",
    "schedule-se.12",
    "Schedule SE line 12; IRC §1401",
    "Self-employment tax (Social Security plus Medicare portions)",
    [socialSecurity, medicare],
    fed.seTaxCents,
  );
  const line12 = finish(ctx, tSe12);

  const tSe13 = formTrace("schedSE", "Schedule SE", "13", "Deductible part across filers");
  tSe13.step(
    "se-half",
    "schedule-se.13",
    "Schedule SE line 13; IRC §164(f)",
    "Deductible one-half of self-employment tax",
    [total],
    fed.deductibleHalfSeTaxCents,
  );
  return [line12, finish(ctx, tSe13)];
}

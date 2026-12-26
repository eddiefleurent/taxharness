import { buildCapitalLotContext } from "../capital-lot-context.js";
import { form1040LineLabels, sumSafeCents } from "../core/index.js";
import type { CapitalLot } from "../core/schemas.js";
import { form1040DeductionLines } from "../obbb-deductions.js";
import { chainedCapitalLots } from "../wash-sale-chains.js";
import { addExcessClergyAllowance1z } from "./line-provenance-1040-extra.js";
import {
  absentDocs,
  addExcessDeferrals1z,
  addTaxableDependentCare1z,
  type Ctx,
  divDocFacts,
  finish,
  includedDivEntries,
  includedIntEntries,
  includedW2Entries,
  line12ProvenanceInputs,
  nonEmptyOr,
  priorLine,
  rrtaDocFacts,
  trace,
  w2DocFacts,
} from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function line1z(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("1z", "Wages, salaries, tips (total of lines 1a-1h)");
  const w2 = w2DocFacts(t, "box 1 wages", includedW2Entries(input), (w) => w.box1WagesCents);
  const careCents = fed.form2441?.taxableEmployerBenefitsCents ?? 0;
  const excessDeferralsCents = fed.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0;
  const clergyExcessCents = fed.clergyTax?.taxableExcessHousingAllowanceCents ?? 0;
  const baseWagesCents = sumSafeCents([fed.wagesCents, -careCents, -excessDeferralsCents, -clergyExcessCents]);
  const none = [
    ...absentDocs(t, "w2s", "Form W-2", w2),
    t.assume("no-w2g", "No Schedule 1 gambling winnings -> $0 in wages", "Gambling is on Schedule 1 line 8b, not line 1z", 0),
    ...rrtaDocFacts(t, includedW2Entries(input)),
  ];
  const wages = t.step(
    "wages",
    "1040.1z.wages",
    "Form 1040 line 1a; IRC §61(a)(1)",
    "Wages are W-2 box 1 across included W-2s",
    [...w2, ...none],
    baseWagesCents,
  );
  const careStep = fed.form2441 ? addTaxableDependentCare1z(t, input, fed.form2441, careCents) : undefined;
  const excessStep = fed.electiveDeferrals ? addExcessDeferrals1z(t, input, fed.electiveDeferrals, excessDeferralsCents) : undefined;
  const clergyStep = fed.clergyTax ? addExcessClergyAllowance1z(t, input, fed.clergyTax, clergyExcessCents, fed.roundingMode) : undefined;
  if (careStep !== undefined || excessStep !== undefined || clergyStep !== undefined) {
    const terms: Array<{ id: string; amountCents: number }> = [{ id: wages, amountCents: baseWagesCents }];
    if (careStep !== undefined) terms.push({ id: careStep, amountCents: careCents });
    if (excessStep !== undefined) terms.push({ id: excessStep, amountCents: excessDeferralsCents });
    if (clergyStep !== undefined) terms.push({ id: clergyStep, amountCents: clergyExcessCents });
    t.total(
      "total",
      "1040.1z.total",
      "Form 1040 line 1z (total of lines 1a-1h)",
      "Line 1z totals line 1a wages and any line 1e taxable benefits or line 1h other earned income",
      terms,
    );
  }
  return finish(ctx, t);
}

export function line2b(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("2b", "Taxable interest");
  const ids = includedIntEntries(input).flatMap(({ int: f, index: i }) => {
    const name = `1099-INT #${i + 1}`;
    const src = `input.form1099Ints[${i}]`;
    return [
      t.fact(`int.${i + 1}.b1`, name, src, f.box1InterestCents, "box 1 interest income"),
      t.fact(`int.${i + 1}.b3`, name, src, f.box3UsTreasuryInterestCents, "box 3 U.S. Treasury interest"),
    ];
  });
  const none = absentDocs(t, "int", "Form 1099-INT", ids);
  t.step(
    "interest",
    "1040.2b.interest",
    "Form 1040 line 2b; IRC §61(a)(4)",
    "Taxable interest from 1099-INT",
    nonEmptyOr(ids, none),
    fed.taxableInterestCents,
  );
  return finish(ctx, t);
}

export function line3b(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("3b", "Ordinary dividends");
  const ids = divDocFacts(t, "box 1a ordinary dividends", includedDivEntries(input), (f) => f.box1aOrdinaryDividendsCents);
  const none = absentDocs(t, "div", "Form 1099-DIV", ids);
  t.step(
    "dividends",
    "1040.3b.dividends",
    "Form 1040 line 3b; IRC §61(a)(7)",
    "Ordinary dividends from 1099-DIV",
    nonEmptyOr(ids, none),
    fed.ordinaryDividendsCents,
  );
  return finish(ctx, t);
}

export function line7(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const d = fed.scheduleD;
  const line7Label = form1040LineLabels(fed.taxYear).capitalGain;
  const t = trace(line7Label, "Capital gain or (loss)");
  const chained = ctx.chainedLots ?? chainedCapitalLots(input);
  const origin = buildCapitalLotContext(input.capitalLots).lotIndexById;
  const at = (l: CapitalLot, j: number): number => (j < input.capitalLots.length ? j : (origin.get(l.id.replace(/#wash-\d+$/, "")) ?? j));
  const label = (l: CapitalLot, j: number) => `Capital lot #${at(l, j) + 1}${j < input.capitalLots.length ? "" : " (wash-sale split)"}`;
  const lots = chained.map((l, j) =>
    t.fact(
      `lot.${j + 1}`,
      label(l, j),
      `input.capitalLots[${at(l, j)}]`,
      sumSafeCents([l.proceedsCents, -l.costBasisCents]),
      `${l.term}-term proceeds less basis`,
    ),
  );
  const tagged = chained.flatMap((l, j) => {
    const fact = (suffix: string, cents: number, text: string) => ({
      id: t.fact(`lot.${j + 1}.${suffix}`, label(l, j), `input.capitalLots[${at(l, j)}]`, cents, `${l.term}-term ${text}`),
      term: l.term,
    });
    const out: { id: string; term: string }[] = [];
    if (l.washSaleDisallowedCents > 0) out.push(fact("wash", l.washSaleDisallowedCents, "wash-sale adjustment (Form 8949)"));
    if ((l.washBasisAdjustmentCents ?? 0) > 0 && (l.adjustmentCents === undefined || l.adjustmentCode === "W"))
      out.push(fact("washbasis", -(l.washBasisAdjustmentCents ?? 0), "wash-sale basis carried to replacement (Form 8949 code B)"));
    if ((l.esppOrdinaryIncomeCents ?? 0) > 0 && (l.adjustmentCents === undefined || l.adjustmentCode === "W"))
      out.push(fact("esppbasis", -(l.esppOrdinaryIncomeCents ?? 0), "equity ordinary income added to basis (Form 8949 code B)"));
    if ((l.basisReductionCents ?? 0) > 0 && (l.adjustmentCents === undefined || l.adjustmentCode === "W"))
      out.push(fact("basiscut", l.basisReductionCents ?? 0, "basis reduced to cost plus ordinary income (Form 8949 code B)"));
    if (l.adjustmentCents !== undefined && l.adjustmentCents !== 0)
      out.push(fact("adj", l.adjustmentCents, `Form 8949 adjustment${l.adjustmentCode ? ` (code ${l.adjustmentCode})` : ""}`));
    return out;
  });
  const distributions = includedDivEntries(input).flatMap(({ div: f, index: i }) =>
    f.box2aCapitalGainDistCents === 0
      ? []
      : [
          t.fact(
            `div.${i + 1}.cgdist`,
            `1099-DIV #${i + 1}`,
            `input.form1099Divs[${i}]`,
            f.box2aCapitalGainDistCents,
            "box 2a capital gain distributions",
          ),
        ],
  );
  const carry = (key: "priorShortTermLossCarryforwardCents" | "priorLongTermLossCarryforwardCents", label: string): string[] =>
    input[key] === 0 ? [] : [t.fact(key, label, `input.${key}`, -input[key], "prior-year capital loss carryforward (loss)")];
  const shortCarry = carry("priorShortTermLossCarryforwardCents", "Short-term capital loss carryforward");
  const longCarry = carry("priorLongTermLossCarryforwardCents", "Long-term capital loss carryforward");
  const k1 = (key: string, label: string, cents: number): string[] => (cents === 0 ? [] : [t.fact(key, label, `input.${key}`, cents)]);
  const k1Short = k1("k1ShortTermCapitalGainCents", "K-1 short-term capital gain", input.k1ShortTermCapitalGainCents);
  const k1Long = k1("k1LongTermCapitalGainCents", "K-1 long-term capital gain", input.k1LongTermCapitalGainCents);
  const gain4797 = k1("form4797Section1231GainCents", "Form 4797 section 1231 gain", input.form4797Section1231GainCents);
  const chainedLot = (j: number): CapitalLot => {
    const lot = chained[j];
    if (lot === undefined) throw new Error("Capital lot provenance is missing a chained lot");
    return lot;
  };
  const shortLots = lots.filter((_, j) => chainedLot(j).term === "short");
  const longLots = lots.filter((_, j) => chainedLot(j).term === "long");
  const shortAdj = tagged.filter((x) => x.term === "short").map((x) => x.id);
  const longAdj = tagged.filter((x) => x.term === "long").map((x) => x.id);
  const shortTerms = [...shortLots, ...shortAdj, ...k1Short, ...shortCarry];
  const longTerms = [...longLots, ...longAdj, ...k1Long, ...gain4797, ...distributions, ...longCarry];
  const emptyTerm = (term: "short-term" | "long-term"): string =>
    t.assume(
      `no-${term}-capital`,
      `No ${term} Schedule D transactions or carryforwards reported -> $0`,
      `No ${term} Schedule D items are reported`,
      0,
    );
  const shortBase = shortTerms.length > 0 ? shortTerms : [emptyTerm("short-term")];
  const longBase = longTerms.length > 0 ? longTerms : [emptyTerm("long-term")];
  const st = t.step(
    "short",
    "schedule-d.line7",
    "Schedule D line 7; Form 8949",
    "Net short-term gain or (loss)",
    shortBase,
    d.netShortTermGainLossCents,
  );
  const lt = t.step(
    "long",
    "schedule-d.line15",
    "Schedule D lines 13-15; Form 8949",
    "Net long-term gain or (loss)",
    longBase,
    d.netLongTermGainLossCents,
  );
  const combined = t.step(
    "combined",
    "schedule-d.line16",
    "Schedule D line 16",
    "Short-term plus long-term",
    [st, lt],
    d.combinedCapitalGainLossCents,
  );
  t.step(
    "limited",
    "1040.7.loss-limit",
    `Form 1040 line ${line7Label}; IRC §1211(b) ($3,000 / $1,500 MFS limit)`,
    "Allowable capital gain or (loss) after loss limit",
    [combined],
    d.allowableCapitalGainLossCents,
  );
  return finish(ctx, t);
}

export function line9(ctx: Ctx): LineProvenance {
  const { fed, final } = ctx;
  const line7Label = form1040LineLabels(fed.taxYear).capitalGain;
  const t = trace("9", "Total income");
  const parts = (
    [
      ["1z", "Wages (line 1z)", fed.wagesCents],
      ["2b", "Taxable interest (line 2b)", fed.taxableInterestCents],
      ["3b", "Ordinary dividends (line 3b)", fed.ordinaryDividendsCents],
      [line7Label, `Capital gain or (loss) (line ${line7Label})`, fed.scheduleD.allowableCapitalGainLossCents],
    ] as const
  ).map(([line, label, cents]) => ({ id: priorLine(final, line), label, amountCents: cents }));
  const sumFour = parts.reduce((s, p) => s + p.amountCents, 0);
  const rest = fed.totalIncomeCents - sumFour;
  const restFrom: string[] = [];
  if (fed.scheduleCNetProfitCents === 0)
    restFrom.push(t.assume("no-sched-c", "No Schedule C business income provided -> $0", "No self-employment profit in the return", 0));
  const restId = t.component(
    "other-income",
    {
      ruleId: "1040.9.other-income",
      citation: "Form 1040 lines 4b, 5b, 6b, 8; Schedule 1; IRC §61",
      statement: "Retirement, Social Security, Schedule 1 and other income per the engine",
      zeroStatement: "No other income lines (retirement, Social Security, Schedule 1) -> $0",
      zeroReason: "Engine reported no income beyond lines 1z, 2b, 3b and 7",
    },
    restFrom,
    rest,
  );
  t.total("total-income", "1040.9.total", "Form 1040 line 9", "Total income is the sum of lines 1z, 2b, 3b, 7 and other income", [
    ...parts,
    { id: restId, amountCents: rest },
  ]);
  return finish(ctx, t);
}

export function line11(ctx: Ctx): LineProvenance {
  const { fed, final } = ctx;
  const agiLine = form1040LineLabels(fed.taxYear).agi;
  const t = trace(agiLine, "Adjusted gross income");
  const breaks = fed.individualBreaks;
  const adjFacts: [string, string, string, number, string][] = [
    ["other", "Other adjustments entered", "input.adjustmentsToIncomeCents", fed.otherAdjustmentsCents, "Schedule 1 adjustments entered"],
    [
      "penalty",
      "Early withdrawal penalty (1099-INT box 2)",
      "input.form1099Ints",
      fed.earlyWithdrawalPenaltyCents,
      "penalty on early withdrawal of savings",
    ],
    [
      "se-half",
      "Deductible part of self-employment tax",
      "input.scheduleCNetProfitCents + input.spouseScheduleCNetProfitCents",
      fed.deductibleHalfSeTaxCents,
      "one-half of self-employment tax",
    ],
    ["hsa", "HSA deduction", "input.hsa", fed.hsa?.deductionCents ?? 0, "Form 8889 HSA deduction"],
    [
      "educator",
      "Educator expenses",
      "input.educatorExpenses",
      breaks?.educatorExpenses?.deductionCents ?? 0,
      "educator expense deduction",
    ],
    ["ira", "IRA deduction", "input.iraDeduction", breaks?.iraDeduction?.deductionCents ?? 0, "traditional IRA deduction"],
    [
      "student",
      "Student loan interest",
      "input.studentLoanInterest",
      breaks?.studentLoanInterest?.deductionCents ?? 0,
      "student loan interest deduction",
    ],
    [
      "se-ret",
      "Self-employed retirement deduction",
      "input.seRetirement",
      breaks?.seRetirement?.deductionCents ?? 0,
      breaks?.seRetirement?.sponsoringBusinessName || breaks?.seRetirement?.sponsoringBusinessId
        ? `SEP/SIMPLE/solo 401(k) deduction (${breaks.seRetirement.sponsoringBusinessName ?? breaks.seRetirement.sponsoringBusinessId})`
        : "SEP/SIMPLE/solo 401(k) deduction",
    ],
    [
      "se-health",
      "Self-employed health insurance",
      "input.seHealthInsurance",
      breaks?.seHealthInsurance?.deductionCents ?? 0,
      "self-employed health insurance deduction",
    ],
  ];
  const adjFrom = adjFacts.flatMap(([key, label, source, cents, summary]) =>
    cents === 0 ? [] : [t.fact(key, label, source, cents, summary)],
  );
  if (fed.adjustmentsCents > 0 && adjFrom.length === 0)
    adjFrom.push(
      t.fact(
        "adjustments-input",
        "Adjustments to income entered",
        "input.adjustmentsToIncomeCents",
        fed.adjustmentsCents,
        "Schedule 1 adjustments entered",
      ),
    );
  const adj = t.component(
    "adjustments",
    {
      ruleId: "1040.10.adjustments",
      citation: "Form 1040 line 10; Schedule 1 Part II; IRC §62",
      statement: "Adjustments to income per the engine",
      zeroStatement: "No adjustments to income -> $0",
      zeroReason: "Engine reported no Schedule 1 adjustments",
    },
    final.has("10") ? [priorLine(final, "10"), ...adjFrom] : adjFrom,
    fed.adjustmentsCents,
  );
  const totalIncome = t.step(
    "total-income",
    "1040.9.total",
    "Form 1040 line 9",
    "Total income from line 9",
    [priorLine(final, "9")],
    fed.totalIncomeCents,
  );
  t.total("agi", "1040.11.agi", `Form 1040 line ${agiLine}; IRC §62(a)`, "AGI is total income less adjustments", [
    { id: totalIncome, amountCents: fed.totalIncomeCents },
    { id: adj, amountCents: -fed.adjustmentsCents },
  ]);
  return finish(ctx, t);
}

export function line12(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const dedLine = form1040LineLabels(fed.taxYear).deduction;
  const t = trace(dedLine, "Standard deduction or itemized deductions");
  const { from, statement } = line12ProvenanceInputs(t, input, fed);
  t.step(
    "deduction",
    fed.deductionUsed === "itemized" ? "1040.12.itemized" : "1040.12.standard",
    `Form 1040 line ${dedLine}; IRC §63(b)-(c)`,
    statement,
    from,
    fed.deductionCents,
  );
  return finish(ctx, t);
}

const LINE_15_DEDUCTION_PARTS = {
  nonItemizerCharitable: [
    "charity",
    "IRC §170(p)",
    "Charitable contributions deduction for non-itemizers",
    "No non-itemizer charitable deduction -> $0",
  ],
  scheduleOneA: ["obbb", "Schedule 1-A", "Additional deductions (tips, overtime, senior, car loan)", "No Schedule 1-A deductions -> $0"],
  qbi: ["qbi", "IRC §199A", "Qualified business income deduction", "No qualified business income deduction -> $0"],
} as const;

export function line15(ctx: Ctx): LineProvenance {
  const { fed, final } = ctx;
  const lines = form1040LineLabels(fed.taxYear);
  const t = trace("15", "Taxable income");
  const part = (key: string, ruleId: string, citation: string, statement: string, zeroStatement: string, cents: number, ref?: string) => ({
    id: t.component(key, { ruleId, citation, statement, zeroStatement, zeroReason: "Engine reported none" }, ref ? [ref] : [], cents),
    amountCents: -cents,
  });
  const base = [
    { id: priorLine(final, lines.agi), amountCents: fed.agiCents },
    { id: priorLine(final, lines.deduction), amountCents: -fed.deductionCents },
    ...form1040DeductionLines(fed).map(({ kind, line, cents }) => {
      const [key, cite, statement, zeroStatement] = LINE_15_DEDUCTION_PARTS[kind];
      return part(key, `1040.${line}.${key}`, `Form 1040 line ${line}; ${cite}`, statement, zeroStatement, cents, final.get(line));
    }),
  ];
  const before = t.total("before-floor", "1040.15.subtract", "Form 1040 line 14 and 15 worksheet", "AGI less deductions", base);
  const raw = base.reduce((s, p) => s + p.amountCents, 0);
  t.step("floor", "1040.15.floor", "Form 1040 line 15; IRC §63(a)", "Taxable income is not less than zero", [before], Math.max(0, raw));
  return finish(ctx, t);
}

export { line16 } from "./line-provenance-tax.js";

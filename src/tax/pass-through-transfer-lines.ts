import { sumSafeCents } from "./core/money.js";
import type { TaxCalculationResult } from "./results.js";

type Federal = TaxCalculationResult["federal"];
type PassThroughTransferLine = [form: string, line: string, label: string, amountCents: number];

interface PassThroughProvenanceLine {
  form: string;
  line: string;
  label: string;
  amountCents: number;
  scope: string;
  source: string;
  citation: string;
}

function labeler(prefix: string, items: readonly { id: string; name: string }[]) {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(item.name, (counts.get(item.name) ?? 0) + 1);
  return (item: { id: string; name: string }) =>
    (counts.get(item.name) ?? 0) > 1 ? `${prefix} (${item.name}, ${item.id})` : `${prefix} (${item.name})`;
}

function when(condition: boolean, line: PassThroughTransferLine): PassThroughTransferLine[] {
  return condition ? [line] : [];
}

function form7203Lines(f: Federal): PassThroughTransferLine[] {
  const list = f.form7203s ?? [];
  const label = labeler(
    "Form 7203",
    list.map((r) => ({ id: r.id, name: r.entityName })),
  );
  return list.flatMap((r) => {
    const form = label({ id: r.id, name: r.entityName });
    const sum = (pick: (row: (typeof r.losses)[number]) => number) => sumSafeCents(r.losses.map(pick));
    const out: PassThroughTransferLine[] = [
      [form, "15", "Stock basis at end of year", r.line15EndingStockBasisCents],
      [form, "47(c)", "Losses allowed from stock basis", sum((row) => row.allowedFromStockCents)],
      [form, "47(d)", "Losses allowed from debt basis", sum((row) => row.allowedFromDebtCents)],
      [form, "47(e)", "Losses carried forward for lack of basis", sum((row) => row.carryoverOutCents)],
    ];
    if (r.loans.length) out.push([form, "31", "Debt basis at end of year", sumSafeCents(r.loans.map((l) => l.line31EndingDebtBasisCents))]);
    if (r.distributionGainCents > 0) out.push([form, "Gain", "Distributions in excess of stock basis", r.distributionGainCents]);
    const repaymentGain = sumSafeCents(r.loans.map((l) => l.line34RepaymentGainCents));
    if (repaymentGain > 0) out.push([form, "34", "Gain on loan repayments", repaymentGain]);
    return out;
  });
}

function partnershipLines(f: Federal): PassThroughTransferLine[] {
  const list = f.partnershipBases ?? [];
  const label = labeler(
    "Partner basis worksheet",
    list.map((r) => ({ id: r.id, name: r.entityName })),
  );
  return list.flatMap((r): PassThroughTransferLine[] => {
    const form = label({ id: r.id, name: r.entityName });
    return [
      [form, "Before losses", "Outside basis before losses", r.basisBeforeLossesCents],
      [form, "Allowed", "Losses allowed by IRC 704(d)", r.allowedLossCents],
      [form, "Suspended", "Losses carried forward for lack of basis", r.suspendedLossCents],
      [form, "End", "Outside basis at end of year", r.endingBasisCents],
      ...when(r.section731GainCents > 0, [form, "731", "Distributions in excess of basis (IRC 731 gain)", r.section731GainCents]),
    ];
  });
}

function form6198Lines(f: Federal): PassThroughTransferLine[] {
  const list = f.form6198s ?? [];
  const label = labeler(
    "Form 6198",
    list.map((r) => ({ id: r.id, name: r.activityName })),
  );
  return list.flatMap((r): PassThroughTransferLine[] => {
    const form = label({ id: r.id, name: r.activityName });
    return [
      [form, "5", "Profit or loss from the activity", r.line5ProfitLossCents],
      [form, "10b", "Amount at risk", r.line10bAtRiskCents],
      [form, "21", "Deductible loss", r.line21DeductibleLossCents],
      [form, "Carryfwd", "Disallowed loss and recapture carried forward", r.carryoverOutCents],
      ...when(r.recaptureCents > 0, [form, "465(e)", "At-risk recapture included in income", r.recaptureCents]),
    ];
  });
}

function k1Lines(f: Federal): PassThroughTransferLine[] {
  const waterfall = f.scheduleK1Waterfall;
  if (!waterfall) return [];
  const label = labeler(
    "Schedule K-1",
    waterfall.rows.map((r) => ({ id: r.id, name: r.entityName })),
  );
  const rows = waterfall.rows.flatMap((r): PassThroughTransferLine[] => {
    const form = label({ id: r.id, name: r.entityName });
    const sum = (pick: (c: (typeof r.categories)[number]) => number) => sumSafeCents(r.categories.map(pick));
    return [
      [form, "Gross loss", "Losses and deductions reported", sum((c) => c.grossCents)],
      [form, "Basis", "Allowed after the basis limit", sum((c) => c.afterBasisCents)],
      [form, "At risk", "Allowed after the at-risk limit", sum((c) => c.afterAtRiskCents)],
      [form, "Passive", "Passive loss suspended on Form 8582", r.passiveSuspendedCents],
      [form, "Sch E", "Net to Schedule E, Part II", sumSafeCents([r.passiveNetCents, r.nonpassiveNetCents, r.passiveSuspendedCents])],
      ...when(r.selfEmploymentCents !== 0, [form, "SE", "Self-employment earnings (Schedule SE)", r.selfEmploymentCents]),
      ...when(r.qbiCents !== 0, [form, "QBI", "Qualified business income (Form 8995)", r.qbiCents]),
    ];
  });
  return waterfall.excessBusinessLossCents > 0
    ? [...rows, ["Schedule K-1 waterfall", "EBL", "Excess business loss added back (Form 461)", waterfall.excessBusinessLossCents]]
    : rows;
}

function form8801Lines(f: Federal): PassThroughTransferLine[] {
  const r = f.form8801;
  const credit = when(f.priorYearAmtCreditUsedCents !== 0 || f.amtCreditCarryforwardOutCents !== 0, [
    "Form 8801",
    "25 (Sch 3 L6b)",
    "Credit for prior year minimum tax",
    f.priorYearAmtCreditUsedCents,
  ]);
  const carry = when(credit.length > 0, [
    "Form 8801",
    "26",
    "Minimum tax credit carryforward to next year",
    f.amtCreditCarryforwardOutCents,
  ]);
  if (!r) return [...credit, ...carry];
  return [
    ...credit,
    ...carry,
    ["Form 8801", "21", "Minimum tax credit available", r.priorCreditAvailableCents],
    ["Form 8801", "24", "Credit limit (regular tax minus tentative minimum tax)", r.creditLimitCents],
    ["Form 8801", "Next year", "Credit available next year, including credit generated this year", r.nextYearCreditAvailableCents],
  ];
}

function downstreamLines(f: Federal): PassThroughTransferLine[] {
  const d = f.scheduleD;
  return [
    ...when((d.passThroughBasisShortTermGainCents ?? 0) > 0, [
      "Schedule D (pass-through)",
      "3",
      "Short-term gain from distributions and loan repayments over basis",
      d.passThroughBasisShortTermGainCents ?? 0,
    ]),
    ...when((d.passThroughBasisLongTermGainCents ?? 0) > 0, [
      "Schedule D (pass-through)",
      "10",
      "Long-term gain from distributions and loan repayments over basis",
      d.passThroughBasisLongTermGainCents ?? 0,
    ]),
    ...when((d.section1231RecapturedCents ?? 0) > 0, [
      "Form 4797 (pass-through)",
      "8",
      "Net section 1231 gain treated as ordinary under the 1231(c) lookback",
      d.section1231RecapturedCents ?? 0,
    ]),
  ];
}

export function passThroughTransferLines(f: Federal): PassThroughTransferLine[] {
  return [...form7203Lines(f), ...partnershipLines(f), ...form6198Lines(f), ...k1Lines(f), ...downstreamLines(f), ...form8801Lines(f)];
}

const SOURCES: readonly [prefix: string, scope: string, source: string, citation: string][] = [
  ["Form 7203", "f7203", "input.sCorpBases", "Form 7203; IRC 1366(d), 1367, 1368"],
  ["Partner basis worksheet", "p704d", "input.partnershipBases", "IRC 704(d), 705, 731, 752"],
  ["Form 6198", "f6198", "input.atRiskActivities", "Form 6198; IRC 465"],
  ["Schedule K-1 waterfall", "k1wf", "input.scheduleK1s", "IRC 461(l); Form 461"],
  ["Schedule K-1", "k1", "input.scheduleK1s", "Schedule K-1; IRC 465, 469, 704(d), 1366(d)"],
  ["Form 8801", "f8801", "input.priorYearAmtCreditCents", "Form 8801; IRC 53"],
  ["Schedule D (pass-through)", "k1sd", "input.sCorpBases", "IRC 731(a), 1368(b)(2), 1367(b)(2); Schedule D"],
  ["Form 4797 (pass-through)", "k1f4797", "input.priorNonrecapturedSection1231LossCents", "IRC 1231(c); Form 4797 line 8"],
];

export function passThroughProvenanceLines(f: Federal): PassThroughProvenanceLine[] {
  return passThroughTransferLines(f).flatMap(([form, line, label, amountCents], index) => {
    const match = SOURCES.find(([prefix]) => form.startsWith(prefix));
    if (!match) return [];
    const [, scope, source, citation] = match;
    return [{ form, line, label, amountCents, scope: `${scope}.${index}`, source, citation }];
  });
}

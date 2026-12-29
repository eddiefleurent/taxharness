import { computeScheduleCBusinessAmounts } from "../core/index.js";
import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { taxParamsFor } from "../core/params.js";
import { type Ctx, finish, formTrace, seSlipFacts } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

type Business = NonNullable<Ctx["input"]["scheduleCBusinesses"]>[number];

interface Entry {
  business: Business;
  index: number;
  amounts: ReturnType<typeof computeScheduleCBusinessAmounts>;
}

function includedBusinesses(ctx: Ctx, joint: boolean): Entry[] {
  const { line } = makeLineMath(ctx.fed.roundingMode);
  return (ctx.input.scheduleCBusinesses ?? []).flatMap((business, index) =>
    !joint && business.owner === "spouse" ? [] : [{ business, index, amounts: computeScheduleCBusinessAmounts(business, line) }],
  );
}

function businessFacts(t: LineTrace, entries: readonly Entry[], key: string, summary: string, amount: (e: Entry) => number): string[] {
  return entries.flatMap((e) =>
    amount(e) === 0
      ? []
      : [t.fact(`biz.${e.index + 1}.${key}`, `Schedule C #${e.index + 1}`, `input.scheduleCBusinesses[${e.index}]`, amount(e), summary)],
  );
}

function deductionLine(
  ctx: Ctx,
  line: string,
  label: string,
  citation: string,
  from: (t: LineTrace) => string[],
  cents: number,
): LineProvenance | undefined {
  if (cents === 0) return undefined;
  const t = formTrace("schedC", "Schedule C", line, label);
  t.step(`line-${line}`, `schedule-c.${line}`, citation, label, from(t), cents);
  return finish(ctx, t);
}

export function buildScheduleC(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const entries = includedBusinesses(ctx, joint);
  const ownScalar = joint || input.scheduleCOwner !== "spouse";
  const scalarExpensesCents = ownScalar ? input.scheduleCExpensesCents : 0;
  const depreciationCents = sumSafeCents([
    fed.form4562?.primaryScheduleCDepreciationCents ?? 0,
    joint ? (fed.form4562?.spouseScheduleCDepreciationCents ?? 0) : 0,
  ]);
  const interestOf = (e: Entry) => sumSafeCents([e.business.interestMortgageCents, e.business.interestOtherCents]);
  const interestCents = sumSafeCents(entries.map(interestOf));
  const expensesCents = sumSafeCents([...entries.map((e) => e.amounts.totalExpensesCents), scalarExpensesCents, depreciationCents]);
  const form8829Cents = fed.individualBreaks?.form8829?.deductionCents ?? 0;
  const homeOfficeCents = sumSafeCents([...entries.map((e) => e.amounts.homeOfficeCents), form8829Cents]);

  const line16 = deductionLine(
    ctx,
    "16",
    "Interest expense (lines 16a and 16b)",
    "Schedule C lines 16a-16b; IRC §163",
    (t) => businessFacts(t, entries, "interest", "mortgage and other business interest", interestOf),
    interestCents,
  );
  const line28 = deductionLine(
    ctx,
    "28",
    "Total expenses before business use of home",
    "Schedule C line 28; IRC §162",
    (t) => [
      ...(line16 ? [ctx.final.get("Schedule C::16") ?? ""] : []),
      ...businessFacts(t, entries, "expenses", "total expenses", (e) => e.amounts.totalExpensesCents),
      ...(scalarExpensesCents !== 0
        ? [t.fact("expenses", "Schedule C expenses", "input.scheduleCExpensesCents", scalarExpensesCents)]
        : []),
      ...(depreciationCents !== 0 ? [t.fact("depreciation", "Depreciation (Form 4562)", "input.form4562", depreciationCents)] : []),
    ],
    expensesCents,
  );
  const line30 = deductionLine(
    ctx,
    "30",
    "Expenses for business use of home",
    "Schedule C line 30; Form 8829; IRC §280A",
    (t) => [
      ...businessFacts(t, entries, "home-office", "home office expense", (e) => e.amounts.homeOfficeCents),
      ...(form8829Cents !== 0 ? [t.fact("home-office", "Home office deduction", "input.homeOffice", form8829Cents)] : []),
    ],
    homeOfficeCents,
  );
  const out = [line16, line28, line30].filter((l): l is LineProvenance => l !== undefined);
  if (fed.scheduleCNetProfitCents === 0 && out.length === 0) return out;

  const t31 = formTrace("schedC", "Schedule C", "31", "Net profit or loss across businesses");
  const income = [
    ...businessFacts(t31, entries, "gross", "gross income", (e) => e.amounts.grossIncomeCents),
    ...(ownScalar && input.scheduleCNetProfitCents !== 0
      ? [t31.fact("net-profit", "Schedule C business profit", "input.scheduleCNetProfitCents", input.scheduleCNetProfitCents)]
      : []),
    ...(joint && input.spouseScheduleCNetProfitCents !== 0
      ? [
          t31.fact(
            "spouse-net-profit",
            "Spouse Schedule C business profit",
            "input.spouseScheduleCNetProfitCents",
            input.spouseScheduleCNetProfitCents,
          ),
        ]
      : []),
    ...seSlipFacts(t31, input, joint),
  ];
  const deductions = [line28, line30].flatMap((l) => (l ? [ctx.final.get(`Schedule C::${l.line}`) ?? ""] : []));
  const from = [...income, ...deductions];
  t31.step(
    "net",
    "schedule-c.31",
    "Schedule C line 31; IRC §162",
    "Net profit or (loss): gross income less total expenses (line 28) and business use of home (line 30)",
    from.length > 0
      ? from
      : [t31.fact("net-profit", "Schedule C business profit", "input.scheduleCNetProfitCents", fed.scheduleCNetProfitCents)],
    fed.scheduleCNetProfitCents,
  );
  out.push(finish(ctx, t31));
  return out;
}

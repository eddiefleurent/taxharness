import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { miscOwner, taxParamsFor } from "../core/params.js";
import type { TaxReturnInput } from "../core/schemas.js";
import { form1099MiscSeCents } from "../core/self-employment.js";
import { resolveScheduleCBusinessForYear } from "../schedule-c-breaks.js";
import { type Ctx, finish, formTrace } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

type Business = NonNullable<Ctx["input"]["scheduleCBusinesses"]>[number];

interface Entry {
  business: Business;
  index: number;
  amounts: ReturnType<typeof resolveScheduleCBusinessForYear>["amounts"];
}

export function seSlipFacts(t: LineTrace, input: TaxReturnInput, joint: boolean): string[] {
  const necs = input.form1099Necs.flatMap((f, i) =>
    !joint && f.owner === "spouse"
      ? []
      : [t.fact(`form1099Necs.${i + 1}`, `1099-NEC #${i + 1}`, `input.form1099Necs[${i}]`, f.box1NonemployeeCompensationCents, "box 1")],
  );
  const miscs = input.form1099Miscs.flatMap((f, i) => {
    const seCents = form1099MiscSeCents(f);
    if ((!joint && miscOwner(f, input) === "spouse") || seCents === 0) return [];
    const boxes = [
      ...(f.box5FishingBoatProceedsCents > 0 ? ["box 5"] : []),
      ...(f.box6MedicalHealthCarePaymentsCents > 0 && f.box6SubjectToSeTax !== false ? ["box 6"] : []),
      ...(f.subjectToSeTax ? ["SE boxes"] : []),
    ].join(", ");
    return [t.fact(`form1099Miscs.${i + 1}`, `1099-MISC #${i + 1}`, `input.form1099Miscs[${i}]`, seCents, boxes || "SE income")];
  });
  const ks = input.form1099Ks.flatMap((f, i) =>
    f.isPersonalOrNonBusiness || (!joint && f.owner === "spouse")
      ? []
      : [t.fact(`form1099Ks.${i + 1}`, `1099-K #${i + 1}`, `input.form1099Ks[${i}]`, f.box1aGrossAmountCents, "box 1a")],
  );
  return [...necs, ...miscs, ...ks];
}

function includedBusinesses(ctx: Ctx, joint: boolean): Entry[] {
  const math = makeLineMath(ctx.fed.roundingMode);
  const { taxYear, scheduleEProperties } = ctx.input;
  return (ctx.input.scheduleCBusinesses ?? []).flatMap((business, index) => {
    if (!joint && business.owner === "spouse") return [];
    const { amounts } = resolveScheduleCBusinessForYear(business, taxYear, math, index, scheduleEProperties);
    return [{ business, index, amounts }];
  });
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
  const { line } = makeLineMath(fed.roundingMode);
  const interestOf = (e: Entry) => sumSafeCents([line(e.business.interestMortgageCents), line(e.business.interestOtherCents)]);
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
      ...businessFacts(t, entries, "expenses", "expenses other than interest", (e) =>
        sumSafeCents([e.amounts.totalExpensesCents, -interestOf(e)]),
      ),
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

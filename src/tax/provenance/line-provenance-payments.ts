import { form1040LineLabels, miscOwner, taxParamsFor } from "../core/index.js";
import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { form1040BalanceLines } from "../form-1040-balance.js";
import { seSlipFacts } from "./line-provenance-schedule-c.js";
import {
  absentDocs,
  type Ctx,
  finish,
  includedW2Entries,
  infoReturnWithholdingFacts,
  nonEmptyOr,
  priorLine,
  trace,
  w2DocFacts,
  w2Withheld,
} from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";
export function line25a(ctx: Ctx): LineProvenance {
  const { input } = ctx;
  const t = trace("25a", "Federal tax withheld from Form(s) W-2");
  const w2 = w2DocFacts(t, "box 2 federal income tax withheld", includedW2Entries(input), (w) => w.box2FedWithheldCents);
  const none = absentDocs(t, "w2s", "Form W-2", w2);
  t.step(
    "w2-withheld",
    "1040.25a.w2",
    "Form 1040 line 25a",
    "Federal tax withheld shown on W-2 box 2",
    nonEmptyOr(w2, none),
    w2Withheld(ctx),
  );
  return finish(ctx, t);
}

export function line25b(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("25b", "Federal tax withheld from Form(s) 1099");
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const ids = [
    ...input.form1099Ints.flatMap((f, i) =>
      !includesSpouse && f.owner === "spouse"
        ? []
        : [t.fact(`int.${i + 1}`, `1099-INT #${i + 1}`, `input.form1099Ints[${i}]`, f.box4FedWithheldCents, "box 4 federal tax withheld")],
    ),
    ...input.form1099Divs.flatMap((f, i) =>
      !includesSpouse && f.owner === "spouse"
        ? []
        : [t.fact(`div.${i + 1}`, `1099-DIV #${i + 1}`, `input.form1099Divs[${i}]`, f.box4FedWithheldCents, "box 4 federal tax withheld")],
    ),
    ...input.form1099Rs.flatMap((f, i) =>
      !includesSpouse && f.owner === "spouse"
        ? []
        : [t.fact(`r.${i + 1}`, `1099-R #${i + 1}`, `input.form1099Rs[${i}]`, f.box4FedWithheldCents, "box 4 federal tax withheld")],
    ),
    ...input.form1099Necs.flatMap((f, i) =>
      !includesSpouse && f.owner === "spouse"
        ? []
        : [t.fact(`nec.${i + 1}`, `1099-NEC #${i + 1}`, `input.form1099Necs[${i}]`, f.box4FedWithheldCents, "box 4 federal tax withheld")],
    ),
    ...input.form1099Miscs.flatMap((f, i) =>
      !includesSpouse && miscOwner(f, input) === "spouse"
        ? []
        : [
            t.fact(
              `misc.${i + 1}`,
              `1099-MISC #${i + 1}`,
              `input.form1099Miscs[${i}]`,
              f.box4FedWithheldCents,
              "box 4 federal tax withheld",
            ),
          ],
    ),
    ...infoReturnWithholdingFacts(t, input),
    ...input.ssa1099s.flatMap((s, i) =>
      !includesSpouse && s.recipient === "spouse"
        ? []
        : [
            t.fact(
              `ssa.${i + 1}`,
              `SSA-1099 #${i + 1}`,
              `input.ssa1099s[${i}]`,
              s.box6FederalTaxWithheldCents,
              "box 6 federal tax withheld",
            ),
          ],
    ),
  ];
  const none =
    ids.length === 0
      ? [t.assume("no-1099-withholding", "No Form 1099 withholding provided -> $0", "No 1099 or SSA-1099 reported federal withholding", 0)]
      : [];
  const cents = fed.totalWithheldCents - w2Withheld(ctx) - fed.additionalMedicareWithheldCents;
  t.step(
    "form-1099-withheld",
    "1040.25b.1099",
    "Form 1040 line 25b",
    "Federal tax withheld shown on Forms 1099 and SSA-1099",
    nonEmptyOr(ids, none),
    cents,
  );
  return finish(ctx, t);
}

export function line25c(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const math = makeLineMath(fed.roundingMode);
  const t = trace("25c", "Other forms (Form 8959 Part V Additional Medicare Tax withholding)");
  const entries = includedW2Entries(input);
  const wagesIds = entries.map(({ w2: w, index: i }) =>
    t.fact(
      `w2.${i + 1}.b5`,
      `W-2 #${i + 1}`,
      `input.w2s[${i}]`,
      w.box5MedicareWagesCents ?? w.box1WagesCents,
      "box 5 Medicare wages (box 1 if box 5 blank)",
    ),
  );
  const taxIds = entries.map(({ w2: w, index: i }) =>
    t.fact(`w2.${i + 1}.b6`, `W-2 #${i + 1}`, `input.w2s[${i}]`, w.box6MedicareWithheldCents, "box 6 Medicare tax withheld"),
  );
  const wages = math.line(sumSafeCents(entries.map(({ w2: w }) => w.box5MedicareWagesCents ?? w.box1WagesCents)));
  const withheld = math.line(sumSafeCents(entries.map(({ w2: w }) => w.box6MedicareWithheldCents)));
  const from: string[] = [];
  if (entries.length === 0) from.push(t.assume("no-w2", "No Form W-2 provided -> $0", "No Medicare wages or Medicare tax withheld", 0));
  const withheldStep = t.step(
    "medicare-withheld",
    "8959.part5.line19",
    "Form 8959 Part V line 19; W-2 box 6",
    "Medicare tax withheld total",
    entries.length === 0 ? [...from] : [...taxIds],
    withheld,
  );
  const wagesStep = t.step(
    "medicare-wages",
    "8959.part5.line20",
    "Form 8959 Part V line 20; W-2 box 5",
    "Medicare wages total",
    entries.length === 0 ? [...from] : [...wagesIds],
    wages,
  );
  const regular = math.applyRationalRate(wages, 145n, 10000n);
  const regularStep = t.step(
    "regular-medicare",
    "8959.part5.line21",
    "Form 8959 Part V line 21; IRC §3101(b)(1)",
    "Regular Medicare tax at 1.45% of Medicare wages (line 20)",
    [wagesStep],
    regular,
  );
  if (withheld === 0)
    from.push(
      t.assume(
        "no-medicare-withheld",
        "No Medicare tax withheld -> additional withholding $0",
        "Nothing was withheld to exceed the regular amount",
        0,
      ),
    );
  const additionalStep = t.step(
    "additional-withheld",
    "8959.part5.line22",
    "Form 8959 Part V line 22; IRC §3102(f)",
    "Additional Medicare Tax withheld is Medicare tax withheld (line 19) less regular Medicare tax (line 21)",
    [withheldStep, regularStep, ...from],
    fed.additionalMedicareWithheldCents,
  );
  t.step(
    "to-1040-25c",
    "8959.part5.line24",
    "Form 8959 Part V line 24; Form 1040 line 25c",
    "Additional Medicare Tax withholding to Form 1040 line 25c is Form 8959 line 24 (line 22 plus any RRTA withholding)",
    [additionalStep],
    fed.additionalMedicareWithheldCents,
  );
  return finish(ctx, t);
}

export function line25d(ctx: Ctx): LineProvenance {
  const { fed, final } = ctx;
  const t = trace("25d", "Total federal tax withheld");
  const a = w2Withheld(ctx);
  const c = fed.additionalMedicareWithheldCents;
  t.total("withheld", "1040.25d.total", "Form 1040 line 25d", "Total withholding is lines 25a + 25b + 25c", [
    { id: priorLine(final, "25a"), amountCents: a },
    { id: priorLine(final, "25b"), amountCents: fed.totalWithheldCents - a - c },
    { id: priorLine(final, "25c"), amountCents: c },
  ]);
  return finish(ctx, t);
}

export function line33(ctx: Ctx): LineProvenance {
  const { input, fed, final } = ctx;
  const t = trace("33", "Total payments");
  const est = t.component(
    "estimated",
    {
      ruleId: "1040.26.estimated",
      citation: "Form 1040 line 26",
      statement: "Estimated tax payments",
      zeroStatement: "No estimated tax payments provided -> $0",
      zeroReason: "No estimated payments entered",
    },
    input.fedEstimatedPaymentsCents > 0
      ? [t.fact("estimated-input", "Estimated tax payments entered", "input.fedEstimatedPaymentsCents", input.fedEstimatedPaymentsCents)]
      : [],
    fed.estimatedPaymentsCents,
  );
  const credits = [
    ["excess-ss", "Excess Social Security tax credit", "Schedule 3 line 11", fed.excessSocialSecurityCreditCents],
    ["actc", "Additional child tax credit", "Form 1040 line 28; Schedule 8812", fed.additionalChildTaxCreditCents],
    ["eic", "Earned income credit", "Form 1040 line 27; IRC §32", fed.earnedIncomeCreditCents],
    ["edu", "American opportunity refundable credit", "Form 1040 line 29; Form 8863", fed.educationRefundableCreditCents],
    ["ptc", "Net premium tax credit", "Schedule 3 line 9; Form 8962", fed.netPremiumTaxCreditCents],
  ].map(([key, label, cite, cents]) => ({
    id: t.component(
      String(key),
      {
        ruleId: `1040.33.${key}`,
        citation: String(cite),
        statement: String(label),
        zeroStatement: `No ${String(label).toLowerCase()} -> $0`,
        zeroReason: "Engine reported none",
      },
      [],
      Number(cents),
    ),
    amountCents: Number(cents),
  }));
  const listed = fed.totalWithheldCents + fed.estimatedPaymentsCents + credits.reduce((s, c) => s + c.amountCents, 0);
  const otherCents = fed.totalPaymentsCents - listed;
  const other = t.component(
    "other-refundable",
    {
      ruleId: "1040.33.other",
      citation: "Form 1040 line 31; Schedule 3",
      statement: "Other refundable credits",
      zeroStatement: "No other refundable credits -> $0",
      zeroReason: "Engine reported none",
    },
    [],
    otherCents,
  );
  t.total("payments", "1040.33.total", "Form 1040 line 33", "Total payments", [
    { id: priorLine(final, "25d"), amountCents: fed.totalWithheldCents },
    { id: est, amountCents: fed.estimatedPaymentsCents },
    ...credits,
    { id: other, amountCents: otherCents },
  ]);
  return finish(ctx, t);
}

export function balanceLine(ctx: Ctx, line: "34" | "37"): LineProvenance {
  const { fed, final } = ctx;
  const refund = line === "34";
  const t = trace(line, refund ? "Amount overpaid (refund)" : "Amount you owe");
  const diff = t.step(
    "balance",
    "1040.balance",
    "Form 1040 lines 33 and 24",
    "Total payments less total tax",
    [priorLine(final, "33"), priorLine(final, "24")],
    fed.refundOrOwedCents,
  );
  const { owedCents, penaltyCents } = form1040BalanceLines(fed);
  const own = refund ? Math.max(0, fed.refundOrOwedCents) : owedCents;
  const penalty = !refund && penaltyCents > 0 ? " plus the line 38 penalty" : "";
  const none =
    own === 0
      ? [
          t.assume(
            "zero-side",
            refund ? "Payments do not exceed total tax -> overpayment $0" : `Payments cover total tax${penalty} -> amount owed $0`,
            "Only one of lines 34 and 37 is nonzero",
            0,
          ),
        ]
      : [];
  t.step(
    refund ? "refund" : "owed",
    refund ? "1040.34" : "1040.37",
    refund ? "Form 1040 line 34" : "Form 1040 line 37",
    refund ? "Overpayment is payments in excess of total tax" : `Amount owed is total tax${penalty} in excess of payments`,
    [diff, ...(penalty ? [priorLine(final, "38")] : []), ...none],
    own,
  );
  return finish(ctx, t);
}

export function line23(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("23", "Other taxes, including self-employment tax (Schedule 2 line 21)");
  const w2 = includedW2Entries(input).flatMap(({ w2: w, index: i }) => [
    t.fact(`w2.${i + 1}.b5`, `W-2 #${i + 1}`, `input.w2s[${i}]`, w.box5MedicareWagesCents ?? w.box1WagesCents, "box 5 Medicare wages"),
    t.fact(`w2.${i + 1}.b6`, `W-2 #${i + 1}`, `input.w2s[${i}]`, w.box6MedicareWithheldCents, "box 6 Medicare tax withheld"),
  ]);
  const joint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const own = joint || input.scheduleCOwner !== "spouse";
  const manualC = sumSafeCents([own ? input.scheduleCNetProfitCents : 0, joint ? input.spouseScheduleCNetProfitCents : 0]);
  const expC = own ? input.scheduleCExpensesCents : 0;
  const se = seSlipFacts(t, input, joint);
  if (manualC !== 0) se.unshift(t.fact("sched-c", "Schedule C", "input.scheduleCNetProfitCents", manualC));
  if (expC > 0) se.push(t.fact("sched-c-exp", "Schedule C expenses", "input.scheduleCExpensesCents", -expC));
  type S = string;
  const extraPart = (c: number, k: S, r: S, ci: S, w: S, z: S) => ({ cents: c, key: k, rule: r, cite: ci, what: w, zero: z, from: [] });
  const f5329 = fed.form5329;
  const parts = [
    {
      cents: fed.seTaxCents,
      key: "se",
      rule: "schedule-2.se",
      cite: "Schedule 2 line 4; Schedule SE; IRC §1401",
      what: "Self-employment tax",
      zero: "No self-employment tax",
      from: se,
    },
    {
      cents: fed.additionalMedicareTaxCents,
      key: "f8959",
      rule: "form-8959",
      cite: "Form 8959; IRC §3101(b)(2); IRC §1401(b)(2)",
      what: "Additional Medicare Tax (Form 8959)",
      zero: "No Additional Medicare Tax",
      from: w2,
    },
    extraPart(
      fed.niitCents,
      "f8960",
      "form-8960",
      "Form 8960; IRC §1411",
      "Net Investment Income Tax (Form 8960)",
      "No Net Investment Income Tax",
    ),
    extraPart(fed.earlyDistributionPenaltyCents, "early", "form-5329", "Form 5329; IRC §72(t)", "Early distribution tax", "No early tax"),
    extraPart(fed.hsa?.additionalTaxesCents ?? 0, "hsa", "form-8889", "Form 8889; IRC §223(f)(4)", "HSA additional tax", "No HSA tax"),
    extraPart(
      f5329?.totalPartThreeTaxCents ?? 0,
      "f5329Part3",
      "form-5329-part3",
      "Form 5329 Part III",
      "Trad IRA excess",
      "No Trad excess",
    ),
    extraPart(f5329?.totalPartFourTaxCents ?? 0, "f5329Part4", "form-5329-part4", "Form 5329 Part IV", "Roth IRA excess", "No Roth excess"),
    extraPart(f5329?.totalPartNineTaxCents ?? 0, "f5329Rmd", "form-5329-part9", "Form 5329 Part IX", "Missed RMD tax", "No RMD tax"),
    extraPart(fed.scheduleH?.totalTaxCents ?? 0, "scheduleH", "schedule-h", "Schedule H", "Household taxes", "No household taxes"),
    extraPart(fed.form1099Q?.totalAdditionalTaxCents ?? 0, "form1099Q", "form-1099q", "Form 1099-Q", "529 tax", "No 1099-Q tax"),
    extraPart(fed.form4137?.totalTaxCents ?? 0, "form4137", "form-4137", "Form 4137", "Tax on unreported tips", "No Form 4137 tax"),
    extraPart(fed.form8919?.totalTaxCents ?? 0, "form8919", "form-8919", "Form 8919", "Uncollected tax on wages", "No Form 8919 tax"),
    extraPart(fed.uncollectedFicaTaxCents, "fica", "s2.13", "Schedule 2 line 13", "Uncollected FICA", "No uncollected FICA"),
  ].map((p) => ({
    id: t.component(
      p.key,
      {
        ruleId: `1040.23.${p.rule}`,
        citation: p.cite,
        statement: p.what,
        zeroStatement: `${p.zero} -> $0`,
        zeroReason: "Engine reported none",
      },
      p.from,
      p.cents,
    ),
    amountCents: p.cents,
  }));
  t.total("other-taxes", "1040.23.total", "Form 1040 line 23; Schedule 2 Part II", "Other taxes are the sum of the listed taxes", parts);
  return finish(ctx, t);
}

export function line24(ctx: Ctx): LineProvenance {
  const { fed, final } = ctx;
  const t = trace("24", "Total tax");
  const before =
    fed.totalTaxCents -
    (fed.seTaxCents +
      fed.niitCents +
      fed.additionalMedicareTaxCents +
      fed.earlyDistributionPenaltyCents +
      (fed.form5329?.totalPartThreeTaxCents ?? 0) +
      (fed.form5329?.totalPartFourTaxCents ?? 0) +
      (fed.form5329?.totalPartNineTaxCents ?? 0) +
      fed.otherTaxesCents +
      (fed.hsa?.additionalTaxesCents ?? 0));
  const credits = t.step(
    "tax-after-credits",
    "1040.22.after-credits",
    "Form 1040 lines 17-22; Schedules 2 and 3",
    "Tax after nonrefundable credits (line 16 plus AMT, less credits including Schedule R via Schedule 3 line 6d)",
    fed.amtCents > 0
      ? [priorLine(final, "16"), priorLine(final, `Schedule 2::${form1040LineLabels(fed.taxYear).schedule2Amt}`)]
      : [priorLine(final, "16")],
    before,
  );
  t.total("total-tax", "1040.24.total", "Form 1040 line 24", "Total tax is tax after credits plus other taxes", [
    { id: credits, amountCents: before },
    { id: priorLine(final, "23"), amountCents: fed.totalTaxCents - before },
  ]);
  return finish(ctx, t);
}

import { makeLineMath } from "../core/line-math.js";
import { sumSafeCents } from "../core/money.js";
import { scheduleThreeCreditsCents } from "../family-filing-readiness.js";
import { form1040BalanceLines } from "../form-1040-balance.js";
import type { TaxCalculationResult } from "../results.js";
import {
  absentDocs,
  addExcessDeferrals1z,
  addTaxableDependentCare1z,
  type Ctx,
  finish,
  includedDivEntries,
  includedIntEntries,
  includedW2Entries,
  nonEmptyOr,
  priorLine,
  trace,
  w2DocFacts,
} from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

function addExcessClergyAllowance1z(
  t: LineTrace,
  input: Ctx["input"],
  clergy: NonNullable<TaxCalculationResult["federal"]["clergyTax"]>,
  amountCents: number,
  roundingMode: TaxCalculationResult["federal"]["roundingMode"],
): string | undefined {
  if (amountCents === 0) return undefined;
  const { line } = makeLineMath(roundingMode);
  const facts = [
    t.fact(
      "clergy.allowance",
      "Clergy housing allowance",
      "input.clergyTax.housingAllowanceCents",
      clergy.housingAllowanceCents,
      "designated housing allowance",
    ),
    ...(input.clergyTax?.housingExpensesCents !== undefined
      ? [
          t.fact(
            "clergy.expenses",
            "Actual housing expenses",
            "input.clergyTax.housingExpensesCents",
            line(input.clergyTax.housingExpensesCents),
            "actual housing expenses",
          ),
        ]
      : []),
    ...(input.clergyTax?.fairRentalValueCents !== undefined
      ? [
          t.fact(
            "clergy.frv",
            "Fair rental value",
            "input.clergyTax.fairRentalValueCents",
            line(input.clergyTax.fairRentalValueCents),
            "fair rental value",
          ),
        ]
      : []),
  ];
  return t.step(
    "excess-clergy-allowance",
    "1040.1h.excess-allowance",
    "Form 1040 line 1h; IRC §107",
    "Taxable excess clergy housing allowance above actual housing expenses and fair rental value",
    facts,
    amountCents,
  );
}

function addForm4137Tips1z(
  t: LineTrace,
  form4137: NonNullable<TaxCalculationResult["federal"]["form4137"]>,
  amountCents: number,
): string | undefined {
  if (amountCents === 0) return undefined;
  const facts: string[] = [];
  for (const o of form4137.owners) {
    if (o.unreportedTipsIncomeCents === 0) continue;
    const ownerLabel = o.owner === "spouse" ? "Spouse Form 4137" : "Form 4137";
    facts.push(
      t.fact(
        `f4137.${o.owner}.cash`,
        `${ownerLabel} cash tips`,
        "input.form4137",
        o.line1CashTipsReceivedCents,
        "line 1 cash tips received",
      ),
    );
    if (o.line2TipsReportedToEmployerCents > 0) {
      facts.push(
        t.fact(
          `f4137.${o.owner}.reported`,
          `${ownerLabel} reported tips`,
          "input.form4137",
          -o.line2TipsReportedToEmployerCents,
          "line 2 tips reported to employer",
        ),
      );
    }
    const allocated = sumSafeCents([o.line4TotalTipsCents, -o.line3UnreportedTipsCents]);
    if (allocated > 0) {
      facts.push(
        t.fact(`f4137.${o.owner}.allocated`, `${ownerLabel} allocated tips`, "input.form4137", allocated, "allocated tips added to line 4"),
      );
    }
  }
  return t.step(
    "form-4137-tips",
    "1040.1c.form-4137",
    "Form 1040 line 1c; Form 4137 line 4; IRC §3101",
    "Unreported tip income carried from Form 4137 line 4",
    facts,
    amountCents,
  );
}

function addForm8919Wages1z(
  t: LineTrace,
  form8919: NonNullable<TaxCalculationResult["federal"]["form8919"]>,
  amountCents: number,
): string | undefined {
  if (amountCents === 0) return undefined;
  const facts: string[] = [];
  form8919.entries.forEach((entry, index) => {
    if (entry.totalWagesCents === 0) return;
    const ownerPrefix = entry.owner === "spouse" ? "spouse, " : "";
    facts.push(
      t.fact(
        `f8919.${index + 1}`,
        `Form 8919 entry #${index + 1}`,
        "input.form8919",
        entry.totalWagesCents,
        `${ownerPrefix}reason code ${entry.reasonCode} wages`,
      ),
    );
  });
  return t.step(
    "form-8919-wages",
    "1040.1g.form-8919",
    "Form 1040 line 1g; Form 8919 line 6; IRC §3101",
    "Uncollected social security and Medicare wages carried from Form 8919 line 6",
    facts,
    amountCents,
  );
}

export function line1zExtraSteps(t: LineTrace, input: Ctx["input"], fed: Ctx["fed"]): Array<{ id: string; amountCents: number }> {
  const careCents = fed.form2441?.taxableEmployerBenefitsCents ?? 0;
  const tips4137Cents = fed.form4137?.unreportedTipsIncomeCents ?? 0;
  const wages8919Cents = fed.form8919?.totalWagesCents ?? 0;
  const excessDeferralsCents = fed.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0;
  const clergyExcessCents = fed.clergyTax?.taxableExcessHousingAllowanceCents ?? 0;
  const candidates: Array<[string | undefined, number]> = [
    [fed.form4137 ? addForm4137Tips1z(t, fed.form4137, tips4137Cents) : undefined, tips4137Cents],
    [fed.form2441 ? addTaxableDependentCare1z(t, input, fed.form2441, careCents) : undefined, careCents],
    [fed.form8919 ? addForm8919Wages1z(t, fed.form8919, wages8919Cents) : undefined, wages8919Cents],
    [fed.electiveDeferrals ? addExcessDeferrals1z(t, input, fed.electiveDeferrals, excessDeferralsCents) : undefined, excessDeferralsCents],
    [
      fed.clergyTax ? addExcessClergyAllowance1z(t, input, fed.clergyTax, clergyExcessCents, fed.roundingMode) : undefined,
      clergyExcessCents,
    ],
  ];
  return candidates.flatMap(([id, amountCents]) => (id !== undefined ? [{ id, amountCents }] : []));
}

export function additionalIncomeCents(fed: Ctx["fed"]): number {
  return sumSafeCents([fed.otherIncomeCents, fed.scheduleCNetProfitCents, fed.scheduleEOrdinaryIncomeCents, fed.form4797OrdinaryLossCents]);
}

export function line1a(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("1a", "Total wages (W-2 Box 1)");
  const w2 = w2DocFacts(t, "Box 1 wages", includedW2Entries(input), (w) => w.box1WagesCents);
  const none = absentDocs(t, "w2s", "Form W-2", w2);
  const amountCents = sumSafeCents([
    fed.wagesCents,
    -(fed.form2441?.taxableEmployerBenefitsCents ?? 0),
    -(fed.form4137?.unreportedTipsIncomeCents ?? 0),
    -(fed.form8919?.totalWagesCents ?? 0),
    -(fed.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0),
    -(fed.clergyTax?.taxableExcessHousingAllowanceCents ?? 0),
  ]);
  t.step(
    "wages-1a",
    "1040.1a.wages",
    "Form 1040 line 1a · IRC §61(a)(1)",
    "Sum Box 1 wages across included W-2s",
    nonEmptyOr(w2, none),
    amountCents,
  );
  return finish(ctx, t);
}

export function line2a(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("2a", "Tax-exempt interest");
  const ids = includedIntEntries(input).flatMap(({ int: f, index: i }) =>
    f.box8TaxExemptInterestCents > 0
      ? [
          t.fact(
            `int.${i + 1}.b8`,
            `1099-INT #${i + 1}`,
            `input.form1099Ints[${i}]`,
            f.box8TaxExemptInterestCents,
            "box 8 tax-exempt interest",
          ),
        ]
      : [],
  );
  const none =
    ids.length === 0 ? [t.assume("no-tax-exempt-int", "No tax-exempt interest provided -> $0", "No Form 1099-INT box 8 reported", 0)] : [];
  t.step(
    "tax-exempt-interest",
    "1040.2a.tax-exempt",
    "Form 1040 line 2a; IRC §103",
    "Tax-exempt interest from Form 1099-INT box 8",
    nonEmptyOr(ids, none),
    fed.taxExemptInterestCents,
  );
  return finish(ctx, t);
}

export function line3a(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("3a", "Qualified dividends");
  const ids = includedDivEntries(input).flatMap(({ div: f, index: i }) =>
    f.box1bQualifiedDividendsCents > 0
      ? [
          t.fact(
            `div.${i + 1}.b1b`,
            `1099-DIV #${i + 1}`,
            `input.form1099Divs[${i}]`,
            f.box1bQualifiedDividendsCents,
            "box 1b qualified dividends",
          ),
        ]
      : [],
  );
  const none =
    ids.length === 0 ? [t.assume("no-qual-div", "No qualified dividends provided -> $0", "No Form 1099-DIV box 1b reported", 0)] : [];
  t.step(
    "qualified-dividends",
    "1040.3a.qualified",
    "Form 1040 line 3a; IRC §1(h)(11)",
    "Qualified dividends from Form 1099-DIV box 1b",
    nonEmptyOr(ids, none),
    fed.qualifiedDividendsCents,
  );
  return finish(ctx, t);
}

export function line8IfActive(ctx: Ctx): LineProvenance[] {
  const { fed, final } = ctx;
  const amount = additionalIncomeCents(fed);
  if (amount === 0 && fed.adjustmentsCents === 0) return [];
  const t = trace("8", "Additional income from Schedule 1");
  const sched1 = final.get("Schedule 1::10");
  const from = sched1
    ? [sched1]
    : amount === 0
      ? [t.assume("no-addl-income", "No Schedule 1 additional income -> $0", "No Schedule 1 Part I income reported", 0)]
      : [t.fact("sched1-income", "Schedule 1 additional income", "input.additionalIncomeCents", amount)];
  t.step(
    "additional-income",
    "1040.8.schedule1",
    "Form 1040 line 8; Schedule 1 line 10; IRC §61",
    "Additional income carried from Schedule 1, line 10",
    from,
    amount,
  );
  return [finish(ctx, t)];
}

export function line10IfActive(ctx: Ctx): LineProvenance[] {
  const { fed, final } = ctx;
  if (fed.adjustmentsCents === 0) return [];
  const t = trace("10", "Adjustments to income (Schedule 1, line 26)");
  const sched1 = final.get("Schedule 1::26");
  const from = sched1 ? [sched1] : [t.fact("adjustments", "Adjustments to income", "input.adjustmentsToIncomeCents", fed.adjustmentsCents)];
  t.step(
    "adjustments",
    "1040.10.schedule1",
    "Form 1040 line 10; Schedule 1 line 26; IRC §62",
    "Total adjustments to income carried from Schedule 1, line 26",
    from,
    fed.adjustmentsCents,
  );
  return [finish(ctx, t)];
}

export function line19IfActive(ctx: Ctx): LineProvenance[] {
  const { fed } = ctx;
  if (!fed.dependentCredits.schedule8812) return [];
  const t = trace("19", "Child tax credit and credit for other dependents");
  const from =
    fed.childTaxCreditAndOdcCents > 0
      ? [t.fact("dependents", "Dependent credits (Schedule 8812)", "input.federalDependentCredits", fed.childTaxCreditAndOdcCents)]
      : [t.assume("no-ctc", "No nonrefundable child or other dependent credit -> $0", "Schedule 8812 computed $0 nonrefundable credit", 0)];
  t.step(
    "ctc",
    "1040.19.ctc",
    "Form 1040 line 19; Schedule 8812; IRC §24",
    "Nonrefundable child tax credit and credit for other dependents",
    from,
    fed.childTaxCreditAndOdcCents,
  );
  return [finish(ctx, t)];
}

export function line20(ctx: Ctx): LineProvenance {
  const { fed, final } = ctx;
  const amount = scheduleThreeCreditsCents(fed);
  const t = trace("20", "Schedule 3 nonrefundable credits (line 8)");
  const sched3 = final.get("Schedule 3::8");
  const from = sched3
    ? [sched3]
    : [t.assume("no-sched3-credits", "No Schedule 3 nonrefundable credits -> $0", "No Schedule 3 Part I credits applied", 0)];
  t.step(
    "sched3-credits",
    "1040.20.schedule3",
    "Form 1040 line 20; Schedule 3 line 8",
    "Total nonrefundable credits carried from Schedule 3, line 8",
    from,
    amount,
  );
  return finish(ctx, t);
}

export function line26(ctx: Ctx): LineProvenance {
  const { input, fed } = ctx;
  const t = trace("26", "Estimated tax payments");
  const from =
    input.fedEstimatedPaymentsCents > 0
      ? [t.fact("estimated-input", "Estimated tax payments entered", "input.fedEstimatedPaymentsCents", input.fedEstimatedPaymentsCents)]
      : [t.assume("no-estimated", "No estimated tax payments provided -> $0", "No Form 1040-ES payments entered", 0)];
  t.step(
    "estimated-payments",
    "1040.26.estimated",
    "Form 1040 line 26; IRC §6654",
    `${fed.taxYear} estimated tax payments and amount applied from prior-year return`,
    from,
    fed.estimatedPaymentsCents,
  );
  return finish(ctx, t);
}

export function line35aIfActive(ctx: Ctx): LineProvenance[] {
  const { fed, final } = ctx;
  const { refundCents, penaltyCents, owedCents } = form1040BalanceLines(fed);
  if (owedCents > 0) return [];
  const t = trace("35a", "Amount of line 34 you want refunded to you");
  const hasPenalty = penaltyCents > 0;
  const none =
    refundCents === 0
      ? [
          t.assume(
            "zero-refund",
            hasPenalty ? "Estimated tax penalty absorbs or exceeds overpayment -> refund $0" : "No overpayment on line 34 -> refund $0",
            "Refund cannot be negative",
            0,
          ),
        ]
      : [];
  t.step(
    "refund",
    "1040.35a",
    "Form 1040 line 35a",
    hasPenalty ? "Overpayment on line 34 reduced by the line 38 estimated tax penalty" : "Overpayment on line 34 refunded to you",
    [priorLine(final, "34"), ...(hasPenalty ? [priorLine(final, "38")] : []), ...none],
    refundCents,
  );
  return [finish(ctx, t)];
}

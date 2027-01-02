import { sumSafeCents } from "../core/money.js";
import { scheduleThreeCreditsCents, scheduleThreePaymentsCents } from "../family-filing-readiness.js";
import { individualBreakAmounts } from "../individual-breaks.js";
import { type Ctx, finish, formTrace, includedDivEntries, includedIntEntries } from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function buildSchedule3(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const breaks = individualBreakAmounts(fed.individualBreaks);
  const out: LineProvenance[] = [];
  const part1Parts: { id: string; amountCents: number }[] = [];

  if (fed.foreignTaxCreditCents !== 0) {
    const t = formTrace("sched3", "Schedule 3", "1", "Foreign tax credit");
    const facts = [
      ...includedDivEntries(input).flatMap(({ div: f, index: i }) =>
        f.box7ForeignTaxPaidCents > 0
          ? [
              t.fact(
                `div.${i + 1}.ftc`,
                `1099-DIV #${i + 1}`,
                `input.form1099Divs[${i}]`,
                f.box7ForeignTaxPaidCents,
                "box 7 foreign tax paid",
              ),
            ]
          : [],
      ),
      ...includedIntEntries(input).flatMap(({ int: f, index: i }) =>
        (f.box6ForeignTaxPaidCents ?? 0) > 0
          ? [
              t.fact(
                `int.${i + 1}.ftc`,
                `1099-INT #${i + 1}`,
                `input.form1099Ints[${i}]`,
                f.box6ForeignTaxPaidCents ?? 0,
                "box 6 foreign tax paid",
              ),
            ]
          : [],
      ),
    ];
    const ftcFallbackSource =
      input.foreignGeneralTaxPaidCents > 0
        ? "input.foreignGeneralTaxPaidCents"
        : input.foreignBranchTaxPaidCents > 0
          ? "input.foreignBranchTaxPaidCents"
          : input.foreignSection951aTaxPaidCents > 0
            ? "input.foreignSection951aTaxPaidCents"
            : "input.priorForeignTaxCreditCarryforwardCents";
    const from =
      facts.length > 0 ? facts : [t.fact("ftc-input", "Foreign tax credit inputs", ftcFallbackSource, fed.foreignTaxCreditCents)];
    t.step(
      "ftc",
      "schedule-3.1",
      "Schedule 3 line 1; Form 1116; IRC §§27, 901",
      "Allowed foreign tax credit",
      from,
      fed.foreignTaxCreditCents,
    );
    const built = finish(ctx, t);
    out.push(built);
    const ftcStep = built.steps.at(-1);
    if (ftcStep) part1Parts.push({ id: ftcStep.id, amountCents: fed.foreignTaxCreditCents });
  }

  const addCredit = (line: string, label: string, cents: number, source: string, cite: string) => {
    if (cents === 0) return;
    const t = formTrace("sched3", "Schedule 3", line, label);
    const f = t.fact(`c.${line}`, label, source, cents);
    t.step("credit", `schedule-3.${line}`, cite, label, [f], cents);
    const built = finish(ctx, t);
    out.push(built);
    const creditStep = built.steps.at(-1);
    if (creditStep) part1Parts.push({ id: creditStep.id, amountCents: cents });
  };
  addCredit(
    "2",
    "Child and dependent care credit",
    fed.childAndDependentCareCreditCents,
    "input.dependentCareExpensesCents",
    "Schedule 3 line 2; Form 2441; IRC §21",
  );
  addCredit(
    "3",
    "Nonrefundable education credit",
    fed.educationNonrefundableCreditCents,
    "input.form8863",
    "Schedule 3 line 3; Form 8863; IRC §25A",
  );
  addCredit(
    "4",
    "Retirement savings contributions credit",
    breaks.saversCreditCents,
    "input.saversCredit",
    "Schedule 3 line 4; Form 8880; IRC §25B",
  );
  addCredit(
    "5a",
    "Residential clean energy credit (Form 5695)",
    breaks.form5695PartICreditCents,
    "input.form5695",
    "Schedule 3 line 5a; Form 5695; IRC §25D",
  );
  if (fed.taxYear < 2026) {
    addCredit(
      "5b",
      "Energy efficient home improvement credit (Form 5695)",
      breaks.form5695PartIICreditCents,
      "input.form5695",
      "Schedule 3 line 5b; Form 5695; IRC §25C",
    );
  }
  addCredit(
    "6b",
    "Credit for prior year minimum tax",
    fed.priorYearAmtCreditUsedCents,
    "input.priorYearAmtCreditCarryforwardCents",
    "Schedule 3 line 6b; Form 8801; IRC §53",
  );
  addCredit(
    "6c",
    "Nonrefundable adoption credit",
    breaks.adoptionNonrefundableCreditCents,
    "input.adoptionCredit",
    "Schedule 3 line 6c; Form 8839; IRC §23",
  );
  addCredit(
    "6d",
    "Credit for the elderly or disabled",
    fed.scheduleRCreditCents ?? 0,
    "input.scheduleR",
    "Schedule 3 line 6d; Schedule R; IRC §22",
  );
  addCredit(
    "6g",
    "Mortgage interest credit (Form 8396)",
    breaks.mortgageInterestCreditCents,
    "input.form8396",
    "Schedule 3 line 6g; Form 8396; IRC §25",
  );

  const totalNonref = scheduleThreeCreditsCents(fed);
  if (totalNonref !== 0) {
    const t8 = formTrace("sched3", "Schedule 3", "8", "Nonrefundable credits");
    const listed = sumSafeCents(part1Parts.map((p) => p.amountCents));
    const rem = sumSafeCents([totalNonref, -listed]);
    const parts = [...part1Parts];
    if (rem !== 0) {
      const other = t8.fact("other-nonref", "Other Schedule 3 nonrefundable credits", "input.form5695", rem);
      parts.push({ id: other, amountCents: rem });
    }
    t8.total("total-nonref", "schedule-3.8", "Schedule 3 line 8", "Sum of Schedule 3 Part I nonrefundable credits", parts);
    out.push(finish(ctx, t8));
  }

  const irc1341CreditCents = fed.irc1341?.schedule3Line13zCreditCents ?? 0;
  const line15 = scheduleThreePaymentsCents(fed);
  if (line15 !== 0) {
    const t15 = formTrace("sched3", "Schedule 3", "15", "Other payments and refundable credits");
    const from: string[] = [];
    if (fed.netPremiumTaxCreditCents !== 0)
      from.push(t15.fact("ptc", "Net premium tax credit", "input.form8962", fed.netPremiumTaxCreditCents));
    if (fed.excessSocialSecurityCreditCents !== 0)
      from.push(t15.fact("excess-ss", "Excess Social Security tax withheld", "input.w2s", fed.excessSocialSecurityCreditCents));
    if (irc1341CreditCents !== 0)
      from.push(
        t15.fact(
          "irc1341",
          "IRC 1341 claim-of-right credit",
          "input.irc1341Repayment",
          irc1341CreditCents,
          "Schedule 3 line 13b; IRC §1341",
        ),
      );
    const citation =
      irc1341CreditCents !== 0
        ? "Schedule 3 line 15; Schedule 3 line 13b; Form 1040 line 31; IRC §1341"
        : "Schedule 3 line 15; Form 1040 line 31";
    t15.step("total-pay", "schedule-3.15", citation, "Total other payments and refundable credits", from, line15);
    out.push(finish(ctx, t15));
  }
  return out;
}

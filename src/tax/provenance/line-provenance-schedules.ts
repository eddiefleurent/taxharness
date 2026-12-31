import { form1040LineLabels, schedule2LineLabels } from "../core/index.js";
import { sumSafeCents } from "../core/money.js";
import { scheduleThreeCreditsCents } from "../family-filing-readiness.js";
import { individualBreakAmounts } from "../individual-breaks.js";
import { buildScheduleSE, schedule2AdditionalMedicareCents } from "./line-provenance-business.js";
import { buildScheduleC } from "./line-provenance-schedule-c.js";
import { buildSchedule1 } from "./line-provenance-schedule1.js";
import {
  type Ctx,
  divDocFacts,
  finish,
  formTrace,
  includedDivEntries,
  includedIntEntries,
  includedW2Entries,
  line12ProvenanceInputs,
  nonEmptyOr,
  priorLine,
} from "./line-provenance-support.js";
import type { LineProvenance } from "./line-provenance-types.js";

export { buildSchedule1 };

export function buildScheduleB(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  if (fed.taxableInterestCents === 0 && fed.ordinaryDividendsCents === 0) return [];
  const out: LineProvenance[] = [];
  const t4 = formTrace("schedB", "Schedule B", "4", "Taxable interest");
  const intIds = includedIntEntries(input).flatMap(({ int: f, index: i }) => [
    t4.fact(`int.${i + 1}.b1`, `1099-INT #${i + 1}`, `input.form1099Ints[${i}]`, f.box1InterestCents, "box 1 interest income"),
    t4.fact(
      `int.${i + 1}.b3`,
      `1099-INT #${i + 1}`,
      `input.form1099Ints[${i}]`,
      f.box3UsTreasuryInterestCents,
      "box 3 U.S. Treasury interest",
    ),
  ]);
  const intNone = intIds.length === 0 ? [t4.assume("no-int", "No Form 1099-INT provided -> $0", "No taxable interest reported", 0)] : [];
  t4.step(
    "interest",
    "schedule-b.4",
    "Schedule B line 4; IRC §61(a)(4)",
    "Total taxable interest from Part I",
    nonEmptyOr(intIds, intNone),
    fed.taxableInterestCents,
  );
  out.push(finish(ctx, t4));

  const t6 = formTrace("schedB", "Schedule B", "6", "Ordinary dividends");
  const divIds = divDocFacts(t6, "box 1a ordinary dividends", includedDivEntries(input), (f) => f.box1aOrdinaryDividendsCents);
  const divNone = divIds.length === 0 ? [t6.assume("no-div", "No Form 1099-DIV provided -> $0", "No ordinary dividends reported", 0)] : [];
  t6.step(
    "dividends",
    "schedule-b.6",
    "Schedule B line 6; IRC §61(a)(7)",
    "Total ordinary dividends from Part II",
    nonEmptyOr(divIds, divNone),
    fed.ordinaryDividendsCents,
  );
  out.push(finish(ctx, t6));
  return out;
}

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

  const line15 = sumSafeCents([fed.excessSocialSecurityCreditCents, fed.netPremiumTaxCreditCents]);
  if (line15 !== 0) {
    const t15 = formTrace("sched3", "Schedule 3", "15", "Other payments and refundable credits");
    const from: string[] = [];
    if (fed.netPremiumTaxCreditCents !== 0)
      from.push(t15.fact("ptc", "Net premium tax credit", "input.form8962", fed.netPremiumTaxCreditCents));
    if (fed.excessSocialSecurityCreditCents !== 0)
      from.push(t15.fact("excess-ss", "Excess Social Security tax withheld", "input.w2s", fed.excessSocialSecurityCreditCents));
    t15.step(
      "total-pay",
      "schedule-3.15",
      "Schedule 3 line 15; Form 1040 line 31",
      "Total other payments and refundable credits",
      from,
      line15,
    );
    out.push(finish(ctx, t15));
  }
  return out;
}

export function buildSchedule2(ctx: Ctx): LineProvenance[] {
  const { input, fed, final } = ctx;
  const out: LineProvenance[] = [];
  const agiLine = form1040LineLabels(fed.taxYear).agi;
  const labels = schedule2LineLabels(fed.taxYear);

  const aptcLine = fed.taxYear <= 2023 ? "2" : "1a";
  const amtLine = fed.taxYear <= 2023 ? "1" : "2";
  if (fed.excessAptcRepaymentCents !== 0) {
    const t = formTrace("sched2", "Schedule 2", aptcLine, "Excess advance premium tax credit repayment");
    const f = t.fact("aptc", "Form 8962 excess APTC repayment", "input.form8962", fed.excessAptcRepaymentCents);
    t.step(
      "aptc",
      `schedule-2.${aptcLine}`,
      `Schedule 2 line ${aptcLine}; Form 8962; IRC §36B(f)(2)`,
      "Excess advance premium tax credit repayment",
      [f],
      fed.excessAptcRepaymentCents,
    );
    out.push(finish(ctx, t));
  }
  if (fed.amtCents !== 0) {
    const t = formTrace("sched2", "Schedule 2", amtLine, "Alternative minimum tax");
    const form6251Ref = final.get("Form 6251::11");
    const from = form6251Ref ? [form6251Ref, priorLine(final, "16")] : [priorLine(final, "16")];
    t.step(
      "amt",
      `schedule-2.${amtLine}`,
      `Schedule 2 line ${amtLine}; Form 6251; IRC §55`,
      "Alternative minimum tax from Form 6251",
      from,
      fed.amtCents,
    );
    out.push(finish(ctx, t));
  }
  if (fed.seTaxCents !== 0) {
    const t = formTrace("sched2", "Schedule 2", "4", "Self-employment tax (Schedule SE)");
    const f = t.fact("se-profit", "Self-employment net earnings", "input.scheduleCNetProfitCents", fed.scheduleCNetProfitCents);
    t.step("se", "schedule-2.4", "Schedule 2 line 4; Schedule SE; IRC §1401", "Self-employment tax", [f], fed.seTaxCents);
    out.push(finish(ctx, t));
  }
  if (fed.taxYear >= 2026) {
    const med = schedule2AdditionalMedicareCents(fed);
    if (med.seCents !== 0) {
      const t = formTrace("sched2", "Schedule 2", labels.addlMedSe, "Additional Medicare Tax on self-employment income (Form 8959)");
      const f = t.fact("se-med", "Self-employment earnings", "input.scheduleCNetProfitCents", fed.scheduleCNetProfitCents);
      t.step(
        "addl-med-se",
        `schedule-2.${labels.addlMedSe}`,
        `Schedule 2 line ${labels.addlMedSe}; Form 8959; IRC §3101(b)(2)`,
        "0.9% Additional Medicare Tax on self-employment income above threshold",
        [f],
        med.seCents,
      );
      out.push(finish(ctx, t));
    }
    if (med.wageCents !== 0) {
      const t = formTrace("sched2", "Schedule 2", labels.addlMedWage, "Additional Medicare Tax on wages and RRTA compensation (Form 8959)");
      const w2 = includedW2Entries(input).map(({ w2: w, index: i }) =>
        t.fact(`w2.${i + 1}.b5`, `W-2 #${i + 1}`, `input.w2s[${i}]`, w.box5MedicareWagesCents ?? w.box1WagesCents, "box 5 Medicare wages"),
      );
      const from = w2.length > 0 ? w2 : [t.fact("wage-med", "Medicare wages", "input.w2s", med.wageCents, "box 5 Medicare wages")];
      t.step(
        "addl-med-wage",
        `schedule-2.${labels.addlMedWage}`,
        `Schedule 2 line ${labels.addlMedWage}; Form 8959; IRC §3101(b)(2)`,
        "0.9% Additional Medicare Tax on wages and RRTA compensation above threshold",
        from,
        med.wageCents,
      );
      out.push(finish(ctx, t));
    }
  } else if (fed.additionalMedicareTaxCents !== 0) {
    const t = formTrace("sched2", "Schedule 2", labels.addlMedWage, "Additional Medicare Tax");
    const w2 = includedW2Entries(input).map(({ w2: w, index: i }) =>
      t.fact(`w2.${i + 1}.b5`, `W-2 #${i + 1}`, `input.w2s[${i}]`, w.box5MedicareWagesCents ?? w.box1WagesCents, "box 5 Medicare wages"),
    );
    const from =
      w2.length > 0 ? w2 : [t.fact("se-med", "Self-employment earnings", "input.scheduleCNetProfitCents", fed.scheduleCNetProfitCents)];
    t.step(
      "addl-med",
      `schedule-2.${labels.addlMedWage}`,
      `Schedule 2 line ${labels.addlMedWage}; Form 8959; IRC §3101(b)(2)`,
      "0.9% Additional Medicare Tax above threshold",
      from,
      fed.additionalMedicareTaxCents,
    );
    out.push(finish(ctx, t));
  }
  if (fed.niitCents !== 0) {
    const t = formTrace("sched2", "Schedule 2", labels.niit, "Net Investment Income Tax");
    const from = [
      priorLine(final, agiLine),
      priorLine(final, "2b"),
      priorLine(final, "3b"),
      priorLine(final, form1040LineLabels(fed.taxYear).capitalGain),
    ];
    t.step(
      "niit",
      `schedule-2.${labels.niit}`,
      `Schedule 2 line ${labels.niit}; Form 8960; IRC §1411`,
      "3.8% Net Investment Income Tax on lesser of net investment income or MAGI over threshold",
      from,
      fed.niitCents,
    );
    out.push(finish(ctx, t));
  }
  if (fed.uncollectedFicaTaxCents !== 0) {
    const line = labels.uncollectedFica;
    const t = formTrace("sched2", "Schedule 2", line, "Uncollected social security and Medicare or RRTA tax from Form W-2, box 12");
    const facts = includedW2Entries(input).flatMap(({ w2, index }) =>
      (w2.box12 ?? [])
        .filter((entry) => entry.code === "A" || entry.code === "B" || entry.code === "M" || entry.code === "N")
        .map((entry) =>
          t.fact(
            `w2.${index + 1}.b12.${entry.code}`,
            `W-2 #${index + 1} Box 12 Code ${entry.code}`,
            `input.w2s[${index}].box12`,
            entry.amountCents,
            "uncollected social security or Medicare tax",
          ),
        ),
    );
    const from =
      facts.length > 0 ? facts : [t.fact("uncollected", "W-2 Box 12 uncollected FICA", "input.w2s", fed.uncollectedFicaTaxCents)];
    t.step(
      "uncollected-fica",
      `schedule-2.${line}`,
      `Schedule 2 line ${line}; Form W-2 box 12 codes A, B, M, N`,
      "Uncollected social security and Medicare or RRTA tax on tips or group-term life insurance",
      from,
      fed.uncollectedFicaTaxCents,
    );
    out.push(finish(ctx, t));
  }
  return out;
}

export function buildOtherSchedules(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  const out: LineProvenance[] = [];

  if (fed.deductionUsed === "itemized") {
    const tA = formTrace("schedA", "Schedule A", "17", "Total itemized deductions");
    const { from, statement } = line12ProvenanceInputs(tA, input, fed);
    tA.step("itemized", "schedule-a.17", "Schedule A line 17; IRC §63(d)", statement, from, fed.deductionCents);
    out.push(finish(ctx, tA));
  }
  out.push(...buildScheduleC(ctx));
  if (fed.scheduleEOrdinaryIncomeCents !== 0) {
    const tE = formTrace("schedE", "Schedule E", "41", "Reported ordinary income or loss");
    const f = tE.fact("sched-e", "Schedule E income or loss", "input.scheduleEOrdinaryIncomeCents", fed.scheduleEOrdinaryIncomeCents);
    tE.step(
      "net",
      "schedule-e.41",
      "Schedule E line 41; IRC §61",
      "Total rental, royalty, partnership, and S corporation income or (loss)",
      [f],
      fed.scheduleEOrdinaryIncomeCents,
    );
    out.push(finish(ctx, tE));
  }
  out.push(...buildScheduleSE(ctx));
  return out;
}

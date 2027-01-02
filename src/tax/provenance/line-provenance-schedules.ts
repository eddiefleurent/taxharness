import { form1040LineLabels, schedule2LineLabels } from "../core/index.js";
import { buildScheduleSE, schedule2AdditionalMedicareCents } from "./line-provenance-business.js";
import { buildScheduleC } from "./line-provenance-schedule-c.js";
import { buildSchedule1 } from "./line-provenance-schedule1.js";
import { buildSchedule3 } from "./line-provenance-schedule3.js";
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

export { buildSchedule1, buildSchedule3 };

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

import { form1040LineLabels, form1099MiscSeCents, form8962ExcessAptcRepaymentLine, schedule2LineLabels } from "../core/index.js";
import { sumSafeCents } from "../core/money.js";
import { nonItemizerCharitableDeductionCents, scheduleOneADeductionsCents } from "../obbb-deductions.js";
import { seniorDeductionLine, seniorWorksheet } from "./line-provenance-benefits.js";
import { traceQbiDeduction } from "./line-provenance-business.js";
import { type Ctx, finish, formTrace, includedW2Entries, priorLine, trace } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

export function lastStepId(line: LineProvenance): string {
  const id = line.steps.at(-1)?.id;
  if (!id) throw new Error(`Missing provenance step for ${line.form} ${line.line}`);
  return id;
}

export function singleFactLine(
  ctx: Ctx,
  scope: string,
  form: string,
  line: string,
  label: string,
  ruleId: string,
  citation: string,
  statement: string,
  source: string,
  amountCents: number,
  extraFrom: readonly string[] = [],
): LineProvenance {
  const t = formTrace(scope, form, line, label);
  const f = t.fact(`${scope}.${line}`, label, source, amountCents);
  t.step("val", ruleId, citation, statement, [...extraFrom, f], amountCents);
  return finish(ctx, t);
}

function nonItemizerCharitableSourceFor(input: Ctx["input"]): string {
  if ((input.obbbDeductions?.nonItemizerCharitableCashCents ?? 0) > 0) return "input.obbbDeductions";
  if ((input.scheduleA?.charitableCashCents ?? 0) > 0) return "input.scheduleA.charitableCashCents";
  if (input.scheduleK1s?.some((k1) => (k1.charitableCashCents ?? 0) > 0)) return "input.scheduleK1s";
  return "input.obbbDeductions";
}

export function buildSchedule1AAndLine13b(ctx: Ctx): LineProvenance[] {
  const { fed } = ctx;
  if (fed.obbbDeductionsCents === 0 && !seniorWorksheet(ctx.input, fed)) return [];
  const lines = form1040LineLabels(fed.taxYear);
  const charitableLine = lines.nonItemizerCharitable;
  const out: LineProvenance[] = [];
  const partSteps: string[] = [];
  const o = fed.obbbDeductions;
  if (o) {
    const items: readonly [string, string, number, string][] = [
      ["Part II", "Qualified tips deduction", o.tipsDeductionCents, "Schedule 1-A Part II; IRC §224"],
      ["Part III", "Qualified overtime deduction", o.overtimeDeductionCents, "Schedule 1-A Part III; IRC §225"],
      ["Part IV", "Qualified auto loan interest deduction", o.autoLoanInterestDeductionCents, "Schedule 1-A Part IV; IRC §163(h)(4)"],
      [
        "Charitable",
        "Non-itemizer charitable deduction",
        charitableLine ? 0 : o.nonItemizerCharitableDeductionCents,
        "Schedule 1-A; IRC §170(p)",
      ],
    ];
    for (const [line, label, amt, cite] of items) {
      if (amt === 0) continue;
      const built = singleFactLine(
        ctx,
        "sched1A",
        "Schedule 1-A",
        line,
        label,
        `schedule-1a.${line.toLowerCase().replace(/\s+/g, "-")}`,
        cite,
        label,
        "input.obbbDeductions",
        amt,
      );
      out.push(built);
      const last = built.steps.at(-1);
      if (last) partSteps.push(last.id);
    }
  }
  const senior = seniorDeductionLine(ctx);
  if (senior) {
    out.push(senior);
    partSteps.push(lastStepId(senior));
  }
  const charityCents = charitableLine ? nonItemizerCharitableDeductionCents(fed) : 0;
  if (charitableLine && charityCents !== 0) {
    const t12f = trace(charitableLine, "Charitable contributions deduction for non-itemizers");
    t12f.step(
      "charity",
      `1040.${charitableLine}.charity`,
      `Form 1040 line ${charitableLine}; IRC §170(p)`,
      "Cash gifts to charity deducted by a filer who takes the standard deduction",
      [t12f.fact("charity", "Non-itemizer charitable deduction", nonItemizerCharitableSourceFor(ctx.input), charityCents)],
      charityCents,
    );
    out.push(finish(ctx, t12f));
  }
  const scheduleOneACents = charitableLine ? scheduleOneADeductionsCents(fed) : fed.obbbDeductionsCents;
  if (scheduleOneACents === 0 && !senior) return out;
  const line = lines.scheduleOneA;
  const tLine = trace(line, "Additional deductions (Schedule 1-A)");
  const fromParts =
    partSteps.length > 0 ? partSteps : [tLine.fact("obbb", "Schedule 1-A deductions", "input.obbbDeductions", scheduleOneACents)];
  tLine.step(
    "obbb",
    `1040.${line}.schedule1a`,
    `Form 1040 line ${line}; Schedule 1-A`,
    "Additional deductions carried from Schedule 1-A",
    fromParts,
    scheduleOneACents,
  );
  out.push(finish(ctx, tLine));
  return out;
}

function qbiSourceFor(input: Ctx["input"]): string {
  if (input.qbiTrades?.length) return "input.qbiTrades";
  if (input.scheduleCBusinesses?.length) return "input.scheduleCBusinesses";
  if (input.scheduleCNetProfitCents !== 0) return "input.scheduleCNetProfitCents";
  if (input.spouseScheduleCNetProfitCents !== 0) return "input.spouseScheduleCNetProfitCents";
  if (input.form1099Necs.length > 0) return "input.form1099Necs";
  if (input.form1099Miscs.some((f) => form1099MiscSeCents(f) > 0)) return "input.form1099Miscs";
  if (input.scheduleF) return "input.scheduleF";
  if (input.k1s?.length) return "input.k1s";
  if (input.scheduleK1s?.length) return "input.scheduleK1s";
  if (input.form1099Divs.some((f) => f.section199aDividendsCents > 0)) return "input.form1099Divs";
  return "input.scheduleEOrdinaryIncomeCents";
}

export function buildForm8995AndLine13(ctx: Ctx): LineProvenance[] {
  const { input, fed } = ctx;
  if (fed.qbiDeductionCents === 0 && fed.qbiLossCarryforwardOutCents === 0) return [];
  const out: LineProvenance[] = [];
  const form = fed.qbiAboveThreshold ? "Form 8995-A" : "Form 8995";
  const lineNum = fed.qbiAboveThreshold ? "39" : "15";
  const qbiSource = qbiSourceFor(input);
  const tForm = formTrace(fed.qbiAboveThreshold ? "f8995a" : "f8995", form, lineNum, "Qualified business income deduction");
  traceQbiDeduction(tForm, ctx, `${fed.qbiAboveThreshold ? "8995a.39" : "8995.15"}.qbi`, `${form} line ${lineNum}; IRC §199A`, qbiSource);
  const qbiFormLine = finish(ctx, tForm);
  out.push(qbiFormLine);

  if (fed.qbiDeductionCents !== 0) {
    const qbiLine = form1040LineLabels(fed.taxYear).qbi;
    const t13 = trace(qbiLine, `Qualified business income deduction (${form})`);
    const qbiStepId = qbiFormLine.steps.at(-1)?.id;
    t13.step(
      "qbi",
      `1040.${qbiLine}.qbi`,
      `Form 1040 line ${qbiLine}; ${form} line ${lineNum}; IRC §199A`,
      `Qualified business income deduction carried from ${form}`,
      qbiStepId ? [qbiStepId] : [t13.fact("qbi", "Qualified business income", qbiSource, fed.qbiDeductionCents)],
      fed.qbiDeductionCents,
    );
    out.push(finish(ctx, t13));
  }
  return out;
}

function isoFacts(t: LineTrace, input: Ctx["input"], engineCents: number): string[] {
  const exercises = input.isoExercises ?? [];
  const exerciseSumCents = sumSafeCents(exercises.map((e) => e.bargainElementCents));
  if (exercises.length > 0 && (input.isoBargainElementCents === 0 || input.isoBargainElementCents === exerciseSumCents)) {
    return exercises.map((exercise, index) =>
      t.fact(
        `iso.${index + 1}`,
        `Form 3921 ISO exercise #${index + 1}`,
        `input.isoExercises[${index}]`,
        exercise.bargainElementCents,
        "bargain element",
      ),
    );
  }
  return [t.fact("iso", "ISO bargain element", "input.isoBargainElementCents", engineCents)];
}

export function buildForm6251(ctx: Ctx): LineProvenance[] {
  const { input, fed, final } = ctx;
  const f6251 = fed.form6251;
  if (!f6251) return [];
  const out: LineProvenance[] = [];
  const line15Ref = priorLine(final, "15");
  const line16Ref = priorLine(final, "16");

  const from4 = [line15Ref];
  if (f6251.deductionAddBackCents !== 0) {
    const standard = fed.deductionUsed === "standard";
    const label = standard ? "Standard deduction add-back" : "Deductible taxes add-back";
    const t2a = formTrace("f6251", "Form 6251", "2a", label);
    t2a.step(
      "addback",
      "6251.2a.addback",
      "Form 6251 line 2a; IRC §56(b)(1)",
      `${label} to alternative minimum taxable income`,
      [priorLine(final, form1040LineLabels(fed.taxYear).deduction)],
      f6251.deductionAddBackCents,
    );
    const b2a = finish(ctx, t2a);
    out.push(b2a);
    from4.push(lastStepId(b2a));
  }
  if (f6251.isoBargainElementCents !== 0) {
    const t2i = formTrace("f6251", "Form 6251", "2i", "ISO exercise adjustment");
    t2i.step(
      "iso",
      "6251.2i.iso",
      "Form 6251 line 2i; IRC §56(b)(3)",
      "Bargain element of incentive stock options exercised and held past year-end",
      isoFacts(t2i, input, f6251.isoBargainElementCents),
      f6251.isoBargainElementCents,
    );
    const b2i = finish(ctx, t2i);
    out.push(b2i);
    from4.push(lastStepId(b2i));
  }

  const t4 = formTrace("f6251", "Form 6251", "4", "Alternative minimum taxable income (AMTI)");
  t4.step("amti", "6251.4.amti", "Form 6251 line 4; IRC §55(b)(2)", "Alternative minimum taxable income (AMTI)", from4, f6251.amtiCents);
  const b4 = finish(ctx, t4);
  out.push(b4);

  const t5 = formTrace("f6251", "Form 6251", "5", "AMT exemption");
  const statusFact = t5.fact(
    "status",
    "Filing status",
    "input.filingStatus",
    undefined,
    `${input.filingStatus}, tax year ${input.taxYear}`,
  );
  t5.step(
    "exemption",
    "6251.5.exemption",
    "Form 6251 line 5; IRC §55(d)",
    "AMT exemption after phaseout above threshold",
    [lastStepId(b4), statusFact],
    f6251.exemptionCents,
  );
  const b5 = finish(ctx, t5);
  out.push(b5);

  const t9 = formTrace("f6251", "Form 6251", "9", "Tentative minimum tax");
  t9.step(
    "tmt",
    "6251.9.tmt",
    "Form 6251 line 9; IRC §55(b)(1)",
    "Tentative minimum tax (26%/28% AMT brackets and preferential capital gain rates)",
    [lastStepId(b4), lastStepId(b5)],
    f6251.tentativeMinimumTaxCents,
  );
  const b9 = finish(ctx, t9);
  out.push(b9);

  const t11 = formTrace("f6251", "Form 6251", "11", "Alternative minimum tax (AMT)");
  const amtFrom = [lastStepId(b9), line16Ref];
  if (fed.amtCents === 0) {
    amtFrom.push(
      t11.assume("no-amt", "Tentative minimum tax does not exceed regular tax -> $0", "Regular tax exceeds tentative minimum tax", 0),
    );
  }
  t11.step(
    "amt",
    "6251.11.amt",
    `Form 6251 line 11; Schedule 2 line ${fed.taxYear <= 2023 ? "1" : "2"}; IRC §55(a)`,
    "Excess of tentative minimum tax over regular tax",
    amtFrom,
    fed.amtCents,
  );
  out.push(finish(ctx, t11));
  return out;
}

export function buildForm8960And8959(ctx: Ctx): LineProvenance[] {
  const { input, fed, final } = ctx;
  const out: LineProvenance[] = [];
  const agiLine = form1040LineLabels(fed.taxYear).agi;
  const labels = schedule2LineLabels(fed.taxYear);

  const tNiit = formTrace("f8960", "Form 8960 / 8959", "NIIT", "Net Investment Income Tax (3.8%)");
  const sched2Niit = final.get(`Schedule 2::${labels.niit}`);
  const niitFrom = sched2Niit
    ? [sched2Niit]
    : [
        priorLine(final, agiLine),
        tNiit.assume("no-niit", "No Net Investment Income Tax -> $0", "MAGI below NIIT threshold or no net investment income", 0),
      ];
  tNiit.step(
    "niit",
    "8960.niit",
    `Form 8960; Schedule 2 line ${labels.niit}; IRC §1411`,
    "3.8% Net Investment Income Tax",
    niitFrom,
    fed.niitCents,
  );
  out.push(finish(ctx, tNiit));

  const tMed = formTrace("f8959", "Form 8960 / 8959", "Addl Med", "Additional Medicare Tax (0.9%)");
  const medLines = fed.taxYear >= 2026 ? [labels.addlMedSe, labels.addlMedWage] : [labels.addlMedWage];
  const sched2Med = medLines.flatMap((line) => {
    const id = final.get(`Schedule 2::${line}`);
    return id ? [id] : [];
  });
  const w2Facts = includedW2Entries(input).map(({ w2, index }) =>
    tMed.fact(
      `w2.${index + 1}`,
      `W-2 #${index + 1}`,
      `input.w2s[${index}]`,
      w2.box5MedicareWagesCents ?? w2.box1WagesCents,
      "box 5 Medicare wages",
    ),
  );
  const medFrom =
    sched2Med.length > 0
      ? sched2Med
      : [...w2Facts, tMed.assume("no-addl-med", "No Additional Medicare Tax -> $0", "Medicare wages and SE income below threshold", 0)];
  const medCitation =
    medLines.length > 1
      ? `Form 8959; Schedule 2 lines ${medLines.join(" and ")}; IRC §3101(b)(2)`
      : `Form 8959; Schedule 2 line ${medLines[0]}; IRC §3101(b)(2)`;
  tMed.step(
    "addl-med",
    "8959.addl-med",
    medCitation,
    "0.9% Additional Medicare Tax above threshold",
    medFrom,
    fed.additionalMedicareTaxCents,
  );
  out.push(finish(ctx, tMed));
  return out;
}

export function buildForm8962(ctx: Ctx): LineProvenance[] {
  const { fed } = ctx;
  const f8962 = fed.form8962;
  if (!f8962) return [];
  const out: LineProvenance[] = [];
  const b24 = singleFactLine(
    ctx,
    "f8962",
    "Form 8962",
    "24",
    "Premium tax credit",
    "8962.24.ptc",
    "Form 8962 line 24; IRC §36B",
    "Total annual premium tax credit",
    "input.form8962",
    f8962.totalPtcCents,
  );
  const b25 = singleFactLine(
    ctx,
    "f8962",
    "Form 8962",
    "25",
    "Advance premium tax credit",
    "8962.25.aptc",
    "Form 8962 line 25; Form 1095-A; IRC §36B",
    "Total advance payments of premium tax credit",
    "input.form8962",
    f8962.totalAptcCents,
  );
  out.push(b24, b25);

  const s24 = lastStepId(b24);
  const s25 = lastStepId(b25);
  const t26 = formTrace("f8962", "Form 8962", "26", "Net premium tax credit");
  t26.step(
    "net-ptc",
    "8962.26.net-ptc",
    "Form 8962 line 26; Schedule 3 line 9; IRC §36B",
    "Net premium tax credit (excess of PTC over APTC)",
    [s24, s25],
    fed.netPremiumTaxCreditCents,
  );
  out.push(finish(ctx, t26));

  const repaymentLine = form8962ExcessAptcRepaymentLine(fed.taxYear);
  const tRepay = formTrace("f8962", "Form 8962", repaymentLine, "Excess advance credit repayment");
  tRepay.step(
    "repayment",
    `8962.${repaymentLine}.repayment`,
    `Form 8962 line ${repaymentLine}; Schedule 2 line ${fed.taxYear <= 2023 ? "2" : "1a"}; IRC §36B(f)(2)`,
    "Excess advance premium tax credit repayment (subject to statutory repayment cap)",
    [s24, s25],
    fed.excessAptcRepaymentCents,
  );
  out.push(finish(ctx, tRepay));
  return out;
}

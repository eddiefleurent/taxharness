import { sumSafeCents } from "../../tax/core/money.js";
import type { LineProvenance } from "../../tax/engine.js";
import type { TaxCalculationResult } from "../../tax/results.js";

function finalStepId(line: LineProvenance | undefined): string | undefined {
  return line?.steps.at(-1)?.id;
}

function schedule2PartOneLines(taxYear: number): { amt: string; aptc: string; summary: string } {
  return taxYear <= 2023 ? { amt: "1", aptc: "2", summary: "lines 1, 2, 3" } : { amt: "2", aptc: "1a", summary: "lines 1a, 2, 3" };
}

function isSchedule2Form(form: string | null): boolean {
  if (form === null || form.length === 0) return false;
  const compact = form.replace(/\s+/g, " ");
  return "schedule 2".includes(compact) || /^sch(?:ed(?:ule)?)?\.?\s*2$/.test(compact);
}

function zeroForm6251AmtLine(taxYear: number): LineProvenance {
  const { amt } = schedule2PartOneLines(taxYear);
  return {
    form: "Form 6251",
    line: "11",
    label: "Alternative minimum tax (AMT)",
    amountCents: 0,
    given: [],
    assumed: [
      {
        id: "f6251.11.none",
        statement: "No Alternative Minimum Tax triggers or AMT liability -> $0",
        reason: "Form 6251 not triggered; regular tax applies",
        amountCents: 0,
      },
    ],
    steps: [
      {
        id: "f6251.11.amt",
        ruleId: "6251.11.amt",
        citation: `Form 1040 line 17; Schedule 2 line ${amt}; Form 6251 line 11; IRC §55(a)`,
        statement: "Alternative minimum tax is $0 (Form 6251 not required for this return)",
        from: ["f6251.11.none"],
        amountCents: 0,
      },
    ],
  };
}

function zeroSchedule2AmtLine(taxYear: number, form6251Line11: LineProvenance | undefined): LineProvenance {
  const { amt } = schedule2PartOneLines(taxYear);
  const f6251Id = finalStepId(form6251Line11);
  const assumed = f6251Id
    ? []
    : [
        {
          id: `sched2.${amt}.none`,
          statement: "Form 6251 line 11 Alternative Minimum Tax is $0 -> $0",
          reason: "Form 6251 not triggered; regular tax applies",
          amountCents: 0,
        },
      ];
  return {
    form: "Schedule 2",
    line: amt,
    label: "Alternative minimum tax",
    amountCents: 0,
    given: [],
    assumed,
    steps: [
      {
        id: `sched2.${amt}.amt`,
        ruleId: `schedule-2.${amt}`,
        citation: `Schedule 2 line ${amt}; Form 6251 line 11; Form 1040 line 17; IRC §55(a)`,
        statement: "Alternative minimum tax from Form 6251 line 11 is $0",
        from: f6251Id ? [f6251Id] : [`sched2.${amt}.none`],
        amountCents: 0,
      },
    ],
  };
}

function zeroLine17(taxYear: number): LineProvenance {
  const { summary } = schedule2PartOneLines(taxYear);
  return {
    form: "Form 1040",
    line: "17",
    label: "Amount from Schedule 2, line 3 (AMT and excess APTC repayment)",
    amountCents: 0,
    given: [],
    assumed: [
      {
        id: "1040.17.none",
        statement: "No Schedule 2 Part I taxes (AMT or excess APTC repayment) -> $0",
        reason: "Form 6251 AMT and Form 8962 excess APTC repayment are $0",
        amountCents: 0,
      },
    ],
    steps: [
      {
        id: "1040.17.total",
        ruleId: "1040.17.schedule2",
        citation: `Form 1040 line 17; Schedule 2 Part I (${summary}); Form 6251; IRC §55`,
        statement: "Schedule 2 Part I total (AMT from Form 6251 plus excess APTC repayment) is $0",
        from: ["1040.17.none"],
        amountCents: 0,
      },
    ],
  };
}

function combinedLine17(
  taxYear: number,
  amtLine: LineProvenance,
  aptcLine: LineProvenance,
  amtCents: number,
  excessAptcRepaymentCents: number,
): LineProvenance {
  const { summary } = schedule2PartOneLines(taxYear);
  const totalCents = sumSafeCents([amtCents, excessAptcRepaymentCents]);
  const from = [finalStepId(amtLine), finalStepId(aptcLine)].filter((id): id is string => id !== undefined);
  return {
    form: "Form 1040",
    line: "17",
    label: "Amount from Schedule 2, line 3 (AMT and excess APTC repayment)",
    amountCents: totalCents,
    given: [],
    assumed: [],
    steps: [
      {
        id: "1040.17.total",
        ruleId: "1040.17.schedule2",
        citation: `Form 1040 line 17; Schedule 2 Part I (${summary}); Form 6251; Form 8962`,
        statement: "Sum of Schedule 2 Part I taxes (Form 6251 AMT plus Form 8962 excess APTC repayment)",
        from,
        amountCents: totalCents,
      },
    ],
  };
}

export function resolveLine17OrAmtAlias(
  pool: readonly LineProvenance[],
  result: TaxCalculationResult,
  taxYear: number,
  form: string | null,
  wanted: string,
  formMatches: (formName: string, wantedForm: string | null) => boolean,
): { selected: LineProvenance; note: string } | null {
  const sched2 = schedule2PartOneLines(taxYear);
  const isLine17 = wanted === "17" && formMatches("Form 1040", form);
  const isAmt =
    (wanted === "amt" || wanted === "alternative minimum tax") &&
    (formMatches("Form 1040", form) || formMatches("Form 6251", form) || isSchedule2Form(form));
  if (!isLine17 && !isAmt) return null;
  const form6251Line11 = pool.find((line) => line.form === "Form 6251" && line.line === "11");
  const schedule2Amt = pool.find((line) => line.form === "Schedule 2" && line.line === sched2.amt);
  const schedule2Aptc = pool.find((line) => line.form === "Schedule 2" && line.line === sched2.aptc);
  if (isAmt) {
    if (isSchedule2Form(form)) {
      if (schedule2Amt) {
        return {
          selected: schedule2Amt,
          note: `Alternative Minimum Tax on Schedule 2 line ${sched2.amt} (from Form 6251 line 11) flows to Form 1040 line 17.`,
        };
      }
      return {
        selected: zeroSchedule2AmtLine(taxYear, form6251Line11),
        note: `Schedule 2 line ${sched2.amt} carries Alternative Minimum Tax from Form 6251 line 11 ($0 on this return) to Form 1040 line 17.`,
      };
    }
    if (form6251Line11) {
      return {
        selected: form6251Line11,
        note: `Alternative Minimum Tax (Form 6251 line 11) flows to Schedule 2 line ${sched2.amt} and Form 1040 line 17.`,
      };
    }
    if (schedule2Amt) {
      return {
        selected: schedule2Amt,
        note: `Alternative Minimum Tax (Schedule 2 line ${sched2.amt}) flows from Form 6251 line 11 to Form 1040 line 17.`,
      };
    }
    return {
      selected: zeroForm6251AmtLine(taxYear),
      note: `Alternative Minimum Tax (Form 6251 line 11) flows to Schedule 2 line ${sched2.amt} and Form 1040 line 17.`,
    };
  }
  const fed = result.federal;
  const amtSource = form6251Line11 ?? schedule2Amt;
  if (fed.excessAptcRepaymentCents > 0 && schedule2Aptc) {
    if (amtSource) {
      return {
        selected: combinedLine17(taxYear, amtSource, schedule2Aptc, fed.amtCents, fed.excessAptcRepaymentCents),
        note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), combining Form 6251 AMT (Schedule 2 line ${sched2.amt}) and excess APTC repayment (Schedule 2 line ${sched2.aptc}).`,
      };
    }
    return {
      selected: schedule2Aptc,
      note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), here consisting of excess APTC repayment (Schedule 2 line ${sched2.aptc}); AMT (Form 6251 / Schedule 2 line ${sched2.amt}) is $0.`,
    };
  }
  if (form6251Line11) {
    return {
      selected: form6251Line11,
      note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), here equal to Alternative Minimum Tax from Form 6251 line 11 / Schedule 2 line ${sched2.amt}.`,
    };
  }
  if (schedule2Amt) {
    return {
      selected: schedule2Amt,
      note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), here equal to Alternative Minimum Tax from Schedule 2 line ${sched2.amt} / Form 6251 line 11.`,
    };
  }
  return {
    selected: zeroLine17(taxYear),
    note: `Form 1040 line 17 carries Schedule 2 Part I (line 3), including AMT from Form 6251 / Schedule 2 line ${sched2.amt}; no Schedule 2 Part I tax applies on this return.`,
  };
}

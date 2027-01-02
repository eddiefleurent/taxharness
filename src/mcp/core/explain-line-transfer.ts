import { describeSchedule1, describeSchedule2, describeSchedule3 } from "../../export/index.js";
import { sumSafeCents } from "../../tax/core/money.js";
import type { LineProvenance } from "../../tax/engine.js";
import type { TaxCalculationResult } from "../../tax/results.js";

const SCHEDULE_LINE_RE = /^sch(?:ed(?:ule)?)?\.?\s*([1-9][a-z0-9-]*)\s+(?:line\s*|l)([a-z0-9]+)$/i;
const FORM_1040_LINE_RE = /^(?:(?:form\s*|f)?1040)\s+(?:line\s*|l)([a-z0-9]+)$/i;
const PARENTHETICAL_RE = /^(.*?)\s*\(([^()]+)\)$/;

interface TransferSelector {
  readonly form: string;
  readonly line: string;
  readonly schedule?: string;
}

function normalizeScheduleFormName(raw: string | undefined): string {
  return (raw ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function explicitFormAllowsSchedule(explicitForm: string | null, schedule: string): boolean {
  if (explicitForm === null || explicitForm === "form 1040") return true;
  const schedNorm = normalizeScheduleFormName(`schedule ${schedule}`);
  const shortNorm = normalizeScheduleFormName(`sch ${schedule}`);
  return explicitForm === schedNorm || explicitForm === shortNorm || schedNorm.includes(explicitForm);
}

export function parseTransferSheetSelector(rawLine: string, explicitForm: string | null): TransferSelector | null {
  const trimmed = rawLine.trim();
  const schedMatch = SCHEDULE_LINE_RE.exec(trimmed);
  if (schedMatch?.[1] && schedMatch[2]) {
    const schedule = schedMatch[1].toLowerCase();
    if (!explicitFormAllowsSchedule(explicitForm, schedule)) return null;
    return { form: `schedule ${schedule}`, line: schedMatch[2], schedule };
  }
  const f1040Match = FORM_1040_LINE_RE.exec(trimmed);
  if (f1040Match?.[1]) {
    if (explicitForm !== null && !"form 1040".includes(explicitForm)) return null;
    return { form: "form 1040", line: f1040Match[1] };
  }
  return null;
}

export function splitParentheticalLine(rawLine: string): { base: string; target: string } | null {
  const match = PARENTHETICAL_RE.exec(rawLine.trim());
  if (!match) return null;
  const base = (match[1] ?? "").trim();
  const target = (match[2] ?? "").trim();
  return target.length > 0 ? { base, target } : null;
}

function zeroForm1040Line(
  line: "28" | "29",
  label: string,
  ruleId: string,
  citation: string,
  statement: string,
  reason: string,
): LineProvenance {
  const assumptionId = `1040.${line}.zero`;
  return {
    form: "Form 1040",
    line,
    label,
    amountCents: 0,
    given: [],
    assumed: [{ id: assumptionId, statement: `${statement} -> $0`, reason, amountCents: 0 }],
    steps: [{ id: `1040.${line}.val`, ruleId, citation, statement, from: [assumptionId], amountCents: 0 }],
  };
}

export function resolveFoldedForm1040Line(
  pool: readonly LineProvenance[],
  federal: TaxCalculationResult["federal"],
  form: string | null,
  wanted: string,
): { selected: LineProvenance; note?: string } | null {
  if (form !== null && !"form 1040".includes(form)) return null;
  const line1hCents = sumSafeCents([
    federal.electiveDeferrals?.totalTaxableExcessAddBackCents ?? 0,
    federal.clergyTax?.taxableExcessHousingAllowanceCents ?? 0,
  ]);
  const line1SubActive =
    (wanted === "1c" && (federal.form4137?.unreportedTipsIncomeCents ?? 0) !== 0) ||
    (wanted === "1e" && (federal.form2441?.taxableEmployerBenefitsCents ?? 0) !== 0) ||
    (wanted === "1g" && (federal.form8919?.totalWagesCents ?? 0) !== 0) ||
    (wanted === "1h" && line1hCents !== 0);
  if (line1SubActive) {
    const line1z = pool.find((entry) => entry.form === "Form 1040" && entry.line.toLowerCase() === "1z");
    if (line1z) {
      return { selected: line1z, note: `Form 1040 line ${wanted} is included in Form 1040 line 1z (total wages).` };
    }
  }
  if (wanted === "6d" && federal.socialSecurityMfsLivedApart) {
    const target =
      pool.find((entry) => entry.form === "Form 1040" && entry.line.toLowerCase() === "6b") ??
      pool.find((entry) => entry.form === "Form 1040" && entry.line.toLowerCase() === "6a");
    if (target) {
      return {
        selected: target,
        note: `Form 1040 line 6d (MFS lived apart checkbox) applies to social security benefits on line ${target.line}.`,
      };
    }
  }
  if (wanted === "28" && federal.dependentCredits.schedule8812?.lines[27] !== undefined && federal.additionalChildTaxCreditCents === 0) {
    return {
      selected: zeroForm1040Line(
        "28",
        "Additional child tax credit",
        "1040.28",
        "Form 1040 line 28; Schedule 8812; IRC §24(d)",
        "Additional child tax credit is $0",
        "Schedule 8812 line 27 computed $0 refundable additional child tax credit",
      ),
    };
  }
  if (wanted === "29" && federal.form8863 !== undefined && federal.educationRefundableCreditCents === 0) {
    return {
      selected: zeroForm1040Line(
        "29",
        "Refundable American opportunity credit",
        "1040.29",
        "Form 1040 line 29; Form 8863; IRC §25A",
        "Refundable American opportunity credit is $0",
        "Form 8863 line 8 computed $0 refundable American opportunity credit",
      ),
    };
  }
  return null;
}

export function resolveFoldedScheduleLine(
  pool: readonly LineProvenance[],
  federal: TaxCalculationResult["federal"],
  selector: TransferSelector,
): { selected: LineProvenance; note: string } | null {
  const key = `sch ${selector.schedule} l${selector.line}`.toLowerCase();
  const find = (form: string, line: string) => pool.find((entry) => entry.form === form && entry.line.toLowerCase() === line.toLowerCase());

  if (selector.schedule === "1") {
    const sch1 = describeSchedule1(federal);
    if (sch1.partOneLines.some((entry) => entry.line.toLowerCase() === key && entry.amountCents !== 0)) {
      const target = find("Schedule 1", "10") ?? find("Form 1040", "8");
      if (target) {
        return {
          selected: target,
          note: `Schedule 1 line ${selector.line} flows into ${target.form} line ${target.line} (additional income).`,
        };
      }
    }
    if (sch1.partTwoLines.some((entry) => entry.line.toLowerCase() === key && entry.amountCents !== 0)) {
      const target = find("Schedule 1", "26") ?? find("Form 1040", "10");
      if (target) {
        return {
          selected: target,
          note: `Schedule 1 line ${selector.line} flows into ${target.form} line ${target.line} (adjustments to income).`,
        };
      }
    }
  }
  if (selector.schedule === "2") {
    const sch2 = describeSchedule2(federal);
    if (sch2.partTwoLines.some((entry) => entry.line.toLowerCase() === key && entry.amountCents !== 0)) {
      const target = find("Form 1040", "23");
      if (target) {
        return { selected: target, note: `Schedule 2 line ${selector.line} flows into Form 1040 line 23 (other taxes).` };
      }
    }
  }
  if (selector.schedule === "3") {
    const sch3 = describeSchedule3(federal);
    if (sch3.nonrefundableCreditLines.some((entry) => entry.line.toLowerCase() === key && entry.amountCents !== 0)) {
      const target = find("Schedule 3", "8") ?? find("Form 1040", "20");
      if (target) {
        return {
          selected: target,
          note: `Schedule 3 line ${selector.line} flows into ${target.form} line ${target.line} (nonrefundable credits).`,
        };
      }
    }
    if (sch3.paymentLines.some((entry) => entry.line.toLowerCase() === key && entry.amountCents !== 0)) {
      const target = find("Schedule 3", "15") ?? find("Form 1040", "31");
      if (target) {
        return {
          selected: target,
          note: `Schedule 3 line ${selector.line} flows into ${target.form} line ${target.line} (other payments and refundable credits).`,
        };
      }
    }
    if (selector.line.toLowerCase() === "3" && federal.form8863 !== undefined && federal.educationNonrefundableCreditCents === 0) {
      return {
        selected: {
          form: "Schedule 3",
          line: "3",
          label: "Nonrefundable education credit",
          amountCents: 0,
          given: [],
          assumed: [
            {
              id: "sched3.3.zero",
              statement: "Nonrefundable education credit is $0 -> $0",
              reason: "Form 8863 line 19 computed $0 nonrefundable education credit",
              amountCents: 0,
            },
          ],
          steps: [
            {
              id: "sched3.3.val",
              ruleId: "schedule-3.3",
              citation: "Schedule 3 line 3; Form 8863 line 19; IRC §25A",
              statement: "Nonrefundable education credit is $0",
              from: ["sched3.3.zero"],
              amountCents: 0,
            },
          ],
        },
        note: "Form 8863 line 19 flows to Schedule 3 line 3 ($0 on this return).",
      };
    }
  }
  return null;
}

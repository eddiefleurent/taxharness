import { formatUsd, sumSafeCents } from "../core/index.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { ApportionedStateReturn, StateReturnLine, StateReturnResult } from "../core/state-types.js";
import type { TaxCalculationResult } from "../results.js";
import { enteredStateEstimatedPaymentEntries, enumerateStateWithholding } from "../states/client.js";
import { buildMultiStateSummaryLines, buildPrintedStateLines } from "./line-provenance-state-lines.js";
import { buildMaCharitableDeductionLine } from "./line-provenance-state-ma.js";
import { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

type StateRet = StateReturnResult | ApportionedStateReturn;

const isApportioned = (s: StateRet): s is ApportionedStateReturn => "apportionedTaxBeforeCreditsCents" in s;

function printed(lines: readonly StateReturnLine[], pattern: RegExp): StateReturnLine | undefined {
  return lines.filter((l) => pattern.test(l.label)).at(-1);
}

const cite = (form: string, l: StateReturnLine | undefined, fallback: string): string =>
  l ? `${form} line ${l.line} (${l.label})` : `${form} ${fallback}`;

function traceNcTaxableIncome(t: LineTrace, s: StateReturnResult): boolean {
  const agi = s.lines.find((line) => line.line === "6" && line.label === "Federal AGI");
  const total = s.lines.find((line) => line.line === "12a");
  const deductions = s.lines.filter((line) => ["9", "10b", "11"].includes(line.line));
  if (!agi || !total || !deductions.some((line) => line.line === "11")) return false;
  if (sumSafeCents(deductions.map((line) => line.amountCents)) !== total.amountCents) return false;
  if (Math.max(0, sumSafeCents([agi.amountCents, -total.amountCents])) !== s.taxableIncomeCents) return false;
  const from = [agi, ...deductions].map((line) =>
    t.step(`d400-${line.line}`, `NC.D400.${line.line}`, cite(t.form, line, ""), line.label, [], line.amountCents),
  );
  t.step(
    "taxable-income",
    "NC.taxable-income",
    `${t.form} lines 6–14`,
    "Subtract the NC deductions from federal AGI, with a floor of zero",
    from,
    s.taxableIncomeCents,
  );
  return true;
}

function stateInputFacts(
  t: LineTrace,
  input: TaxReturnInput,
  code: StateReturnResult["code"],
): { withholding: string[]; estimated: string[] } {
  const withholding = enumerateStateWithholding(input, code)
    .filter((entry) => entry.withheldCents > 0)
    .map((entry) => t.fact(entry.factKey, entry.label, entry.source, entry.withheldCents, entry.summary));
  const estimated = enteredStateEstimatedPaymentEntries(input, code).map((entry) =>
    t.fact(entry.key, entry.label, entry.source, entry.cents),
  );
  return { withholding, estimated };
}

const NY_REFUNDABLE_LINES: Readonly<Record<string, readonly string[]>> = {
  "Form IT-201": ["63", "64", "65", "67", "68", "69", "69a", "70", "70a", "71"],
  "Form IT-203": ["60", "60a", "60b", "61"],
};

function refundableCreditParts(t: LineTrace, s: StateRet, form: string, totalCents: number): { id: string; amountCents: number }[] {
  const wanted = s.code === "NY" ? (NY_REFUNDABLE_LINES[form] ?? []) : [];
  const rows = totalCents > 0 ? s.lines.filter((row) => wanted.includes(row.line) && row.amountCents !== 0) : [];
  const parts = rows.map((row, index) => ({
    id: t.step(
      `refundable-${row.line}-${index}`,
      `${s.code}.refundable-credit.${row.line}`,
      cite(form, row, "refundable credit"),
      row.label,
      [],
      row.amountCents,
    ),
    amountCents: row.amountCents,
  }));
  const remainderCents = sumSafeCents([totalCents, ...parts.map((part) => -part.amountCents)]);
  if (parts.length > 0 && remainderCents === 0) return parts;
  const id = t.component(
    "refundable",
    {
      ruleId: `${s.code}.refundable-credits`,
      citation: `${form} refundable credits`,
      statement: parts.length > 0 ? "Other refundable credits" : "Refundable credits",
      zeroStatement: "No refundable state credits -> $0",
      zeroReason: "Engine reported none",
    },
    [],
    remainderCents,
  );
  return [...parts, { id, amountCents: remainderCents }];
}

function stateLines(
  input: TaxReturnInput,
  s: StateRet,
  federal?: TaxCalculationResult["federal"],
  federalFinals?: ReadonlyMap<string, string>,
): LineProvenance[] {
  const code = s.code;
  const form = s.formName ?? `${code} return`;
  const mk = (line: string, label: string): LineTrace => new LineTrace(`state.${code}`, form, line, label);
  const residencyEntry = input.partYearStates?.find((e) => e.state === code);
  const residency = (t: LineTrace): string =>
    residencyEntry
      ? t.fact("residency", "State residency entry", "input.partYearStates", undefined, `${code} ${residencyEntry.residency}`)
      : t.fact("residency", "Filing state", "input.state", undefined, code);
  const out: LineProvenance[] = [];
  const finals = new Map<string, string>();
  const finalId = (key: string): string => {
    const id = finals.get(key);
    if (id === undefined) throw new Error(`Missing provenance step: ${key}`);
    return id;
  };
  const done = (t: LineTrace): void => {
    const b = t.build();
    const last = b.steps.at(-1);
    if (last !== undefined) finals.set(b.line, last.id);
    out.push(b);
  };

  const isMaFullYearForm1 = code === "MA" && (!isApportioned(s) || (s.residency === "full_year" && s.formName === "Form 1"));
  const maCharityLine = isMaFullYearForm1 ? buildMaCharitableDeductionLine(input, federal, form, s) : undefined;
  if (maCharityLine) {
    const last = maCharityLine.steps.at(-1);
    if (last) finals.set(maCharityLine.line, last.id);
    out.push(maCharityLine);
  }
  const maCharityCents = maCharityLine?.amountCents ?? 0;

  const agiLine =
    printed(s.lines, /^(?!.*\bspouse(?:'s)?\b)(?!.*\badjustment\b)(?!federal\b).*adjusted gross income/i) ??
    printed(s.lines, /^(?!.*\bspouse(?:'s)?\b)(?!.*\badjustment\b).*adjusted gross income/i) ??
    printed(s.lines, /adjusted gross income/i);
  if (agiLine) {
    const t = mk("agi", "State adjusted gross income");
    t.step(
      "agi",
      `${code}.agi`,
      cite(form, agiLine, "AGI"),
      "State AGI as computed on the state return",
      [residency(t)],
      agiLine.amountCents,
    );
    done(t);
  }

  const ti = mk("taxable-income", "State taxable income");
  if (code !== "NC" || isApportioned(s) || !traceNcTaxableIncome(ti, s)) {
    const maCharityRef = finals.get("charitable-deduction");
    ti.step(
      "taxable-income",
      `${code}.taxable-income`,
      cite(form, printed(s.lines, /taxable income/i), "taxable income"),
      maCharityCents > 0
        ? `State taxable income of ${formatUsd(s.taxableIncomeCents)} before the ${formatUsd(maCharityCents)} Massachusetts charitable deduction`
        : "State taxable income",
      [agiLine ? finalId("agi") : residency(ti), ...(maCharityRef ? [maCharityRef] : [])],
      s.taxableIncomeCents,
    );
  }
  done(ti);

  const apportioned = isApportioned(s);
  const absorbed = s.absorbedRefundableCreditsCents ?? 0;
  const refundable = sumSafeCents([s.refundableCreditsCents ?? 0, absorbed]);
  const displayTotalTax = sumSafeCents([s.totalTaxCents, absorbed]);
  if (apportioned) {
    const preCreditAbsorbed = s.preCreditAbsorbedRefundableCreditsCents ?? 0;
    const pre = mk("tax-before-credits", "State tax before credits");
    pre.step(
      "pre",
      `${code}.tax-before-credits`,
      `${form} apportioned tax`,
      "State tax before other-state credits",
      [finalId("taxable-income")],
      sumSafeCents([s.apportionedTaxBeforeCreditsCents, preCreditAbsorbed]),
    );
    done(pre);
  }
  const credits = mk("credits", apportioned ? "State credits" : "State refundable credits");
  const parts: { id: string; amountCents: number }[] = [];
  let otherStateId: string | undefined;
  if (apportioned) {
    otherStateId = credits.component(
      "other-state",
      {
        ruleId: `${code}.other-state-credit`,
        citation: `${form} credit for tax paid to another state`,
        statement: "Credit for tax paid to other states",
        zeroStatement: "No other-state tax credit -> $0",
        zeroReason: "No tax paid to another state applied",
      },
      [],
      s.otherStateTaxCreditCents,
    );
    parts.push({ id: otherStateId, amountCents: s.otherStateTaxCreditCents });
  }
  const refundableParts = refundableCreditParts(credits, s, form, refundable);
  parts.push(...refundableParts);
  credits.total(
    "credits",
    `${code}.credits-total`,
    form,
    apportioned ? "Total state credits" : "Refundable state credits (nonrefundable credits are already applied in total state tax)",
    parts,
  );
  done(credits);

  const tax = mk("total-tax", "State total tax");
  if (apportioned)
    tax.step(
      "tax",
      `${code}.total-tax`,
      `${form} total tax`,
      "State total tax after other-state credit (refundable credits are payments, not tax reductions)",
      [finalId("tax-before-credits"), otherStateId ?? ""],
      displayTotalTax,
    );
  else {
    const applied = s.lines.filter((l) => /credit/i.test(l.label) && l.amountCents !== 0);
    tax.step(
      "tax",
      `${code}.total-tax`,
      cite(form, printed(s.lines, /\btax\b/i), "tax computation"),
      absorbed > 0
        ? "Total state tax before refundable credits (nonrefundable credits, if any, are applied inside the state computation; refundable credits are reported in payments)"
        : applied.length > 0
          ? `Total state tax after credits applied inside the state computation (${applied.map((l) => l.label).join("; ")})`
          : maCharityCents > 0
            ? `Total state tax after the ${formatUsd(maCharityCents)} Massachusetts charitable deduction is applied to Part B taxable income`
            : "Total state tax from taxable income (nonrefundable credits, if any, are applied inside the state computation)",
      [finalId("taxable-income")],
      displayTotalTax,
    );
  }
  done(tax);

  const w = mk("withholding", "State income tax withheld");
  const facts = stateInputFacts(w, input, code);
  const none =
    facts.withholding.length === 0
      ? [w.assume("no-withholding", `No ${code} withholding provided -> $0`, "No W-2 box 17 or 1099 state withholding for this state", 0)]
      : [];
  w.step(
    "withheld",
    `${code}.withholding`,
    `${form} withholding`,
    "State tax withheld",
    [...facts.withholding, ...none],
    s.withholdingCents,
  );
  done(w);

  const pay = mk("payments", "State total payments");
  const estMeta =
    code === "CA"
      ? {
          citation: `${form} line ${form === "Form 540NR" ? "82" : "72"}`,
          statement: "California estimated tax, prior-year overpayment applied, and extension payments",
        }
      : code === "NY"
        ? {
            citation: `${form} line ${form === "Form IT-203" ? "65" : "75"}`,
            statement: "New York estimated tax, prior-year overpayment applied, and Form IT-370 extension payments",
          }
        : { citation: `${form} estimated payments`, statement: "State estimated payments" };
  const est = pay.component(
    "estimated",
    {
      ruleId: `${code}.estimated`,
      citation: estMeta.citation,
      statement: estMeta.statement,
      zeroStatement: "No state estimated payments provided -> $0",
      zeroReason: "No estimated payments entered",
    },
    stateInputFacts(pay, input, code).estimated,
    s.estimatedPaymentsCents,
  );
  const localWithholdingCents = s.localWithholdingCents ?? 0;
  const localWithholding =
    localWithholdingCents > 0
      ? pay.component(
          "local-withholding",
          {
            ruleId: `${code}.local-withholding`,
            citation: `${form} local withholding`,
            statement: "Local tax withheld",
            zeroStatement: "No local withholding provided -> $0",
            zeroReason: "No local withholding entered",
          },
          [],
          localWithholdingCents,
        )
      : undefined;
  const vaLine = (num: string) => s.lines.find((row) => row.line === num)?.amountCents ?? 0;
  const vaSettlementCents = code === "VA" ? sumSafeCents([vaLine("21"), vaLine("22"), -vaLine("33")]) : 0;
  const vaSettlement =
    code === "VA" && vaSettlementCents !== 0
      ? pay.component(
          "va-settlement",
          {
            ruleId: "VA.settlement",
            citation: `${form} lines 21, 22, and 33`,
            statement: "Virginia prior-year applied and extension payments less consumer's use tax",
            zeroStatement: "No Virginia prior-year, extension, or use-tax settlement -> $0",
            zeroReason: "No Virginia settlement amounts entered",
          },
          [],
          vaSettlementCents,
        )
      : undefined;
  pay.total(
    "payments",
    `${code}.payments-total`,
    form,
    vaSettlement
      ? "Withholding plus estimated payments plus refundable credits plus Virginia prior-year and extension payments less Virginia use tax"
      : localWithholding
        ? "Withholding plus estimated payments plus refundable credits plus local withholding"
        : "Withholding plus estimated payments plus refundable credits",
    [
      { id: finalId("withholding"), amountCents: s.withholdingCents },
      { id: est, amountCents: s.estimatedPaymentsCents },
      ...refundableParts,
      ...(localWithholding ? [{ id: localWithholding, amountCents: localWithholdingCents }] : []),
      ...(vaSettlement ? [{ id: vaSettlement, amountCents: vaSettlementCents }] : []),
    ],
  );
  done(pay);

  for (const [line, label, cents] of [
    ["refund", "State refund", s.refundCents],
    ["owed", "State amount owed", s.amountOwedCents],
  ] as const) {
    const t = mk(line, label);
    const zero = cents === 0 ? [t.assume("zero", `${label} is $0`, "Payments and tax net to the other side", 0)] : [];
    t.step(
      line,
      `${code}.${line}`,
      `${form} ${line}`,
      code === "VA" && vaLine("33") > 0
        ? `${label} is payments (including prior-year and extension credits) minus total tax minus Virginia use tax on line 33`
        : `${label} is the difference between payments and total tax`,
      [finalId("payments"), finalId("total-tax"), ...zero],
      cents,
    );
    done(t);
  }
  out.push(...buildPrintedStateLines(input, s, finals, federal, federalFinals));

  return out;
}

export function buildStateLines(
  input: TaxReturnInput,
  result: TaxCalculationResult,
  federalFinals?: ReadonlyMap<string, string>,
): Record<string, LineProvenance[]> {
  const returns: readonly StateRet[] = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns : [result.state];
  const states: Record<string, LineProvenance[]> = {};
  for (const s of returns) {
    if (s.status !== "calculated" && !isApportioned(s)) continue;
    states[s.code] = stateLines(input, s, result.federal, federalFinals);
  }
  if (result.stateReturns && result.stateReturns.length > 1) {
    states.MULTI = buildMultiStateSummaryLines(result.stateReturns);
  }
  return states;
}

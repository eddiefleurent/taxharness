import { formatUsd, sumSafeCents } from "../core/index.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { ApportionedStateReturn, StateReturnLine, StateReturnResult } from "../core/state-types.js";
import { summarizeMultiStateReturns } from "../states/apportionment.js";
import { njW2WagesCents } from "../states/client.js";
import { includedDivEntries, includedIntEntries, includedW2Entries } from "./line-provenance-support.js";
import { LineTrace } from "./line-provenance-trace.js";
import type { LineProvenance } from "./line-provenance-types.js";

type StateRet = StateReturnResult | ApportionedStateReturn;

function ncLineFacts(t: LineTrace, input: TaxReturnInput, row: StateReturnLine, summaryFinals: ReadonlyMap<string, string>): string[] {
  if (row.line === "6") {
    return [t.fact("filing-state", "Federal AGI carried to NC D-400", "input.state", row.amountCents, "NC D-400 line 6")];
  }
  if (row.line === "9" || row.line === "S18") {
    const facts = [
      ...includedIntEntries(input).flatMap(({ int: f, index: i }) =>
        f.box3UsTreasuryInterestCents > 0
          ? [
              t.fact(
                `int.${i + 1}.b3`,
                `1099-INT #${i + 1}`,
                `input.form1099Ints[${i}]`,
                f.box3UsTreasuryInterestCents,
                "box 3 U.S. Treasury interest",
              ),
            ]
          : [],
      ),
      ...includedDivEntries(input).flatMap(({ div: f, index: i }) =>
        (f.usTreasuryDividendCents ?? 0) > 0
          ? [
              t.fact(
                `div.${i + 1}.usgov`,
                `1099-DIV #${i + 1}`,
                `input.form1099Divs[${i}]`,
                f.usTreasuryDividendCents,
                "U.S. government obligations dividends",
              ),
            ]
          : [],
      ),
    ];
    return facts.length > 0
      ? facts
      : [t.assume("no-ust", "No U.S. Treasury interest or dividends -> $0", "No U.S. government obligation interest reported", 0)];
  }
  if (row.line === "10b") {
    return row.amountCents > 0
      ? [t.fact("nc-children", "NC child deduction", "input.ncQualifyingChildren", row.amountCents)]
      : [t.assume("no-nc-child", "No NC child deduction -> $0", "No qualifying children or above AGI threshold", 0)];
  }
  if (row.line === "11") {
    return [t.fact("filing-status", "Filing status", "input.filingStatus", undefined, `${input.filingStatus}, tax year ${input.taxYear}`)];
  }
  if (row.line === "14") {
    const ti = summaryFinals.get("taxable-income");
    return ti ? [ti] : [];
  }
  if (row.line === "15") {
    const tax = summaryFinals.get("total-tax");
    return tax ? [tax] : [];
  }
  if (row.line === "20") {
    const pay = summaryFinals.get("payments");
    return pay ? [pay] : [];
  }
  if (row.line === "27" || /amount owed/i.test(row.label)) {
    const owed = summaryFinals.get("owed");
    return owed ? [owed] : [];
  }
  if (/overpayment|refund/i.test(row.label)) {
    const refund = summaryFinals.get("refund");
    return refund ? [refund] : [];
  }
  return [];
}

function genericStateRef(row: StateReturnLine, summaryFinals: ReadonlyMap<string, string>): string | undefined {
  if (/\btaxable income$/i.test(row.label)) return summaryFinals.get("taxable-income");
  if (!/^federal\b/i.test(row.label) && /\badjusted gross income$/i.test(row.label)) return summaryFinals.get("agi");
  if (/\btax before credits$/i.test(row.label)) return summaryFinals.get("tax-before-credits");
  if (/\btotal tax$/i.test(row.label) || /\bincome tax\b/i.test(row.label)) return summaryFinals.get("total-tax");
  if (/\btotal payments$/i.test(row.label) || /\bwithholding & estimated/i.test(row.label)) return summaryFinals.get("payments");
  if (/\bestimated tax\b|\bestimated payments\b/i.test(row.label)) return summaryFinals.get("payments");
  if (/\bincome tax withheld$/i.test(row.label)) return summaryFinals.get("withholding");
  if (/\bamount owed$/i.test(row.label)) return summaryFinals.get("owed");
  if (/\brefund$|overpayment/i.test(row.label)) return summaryFinals.get("refund");
  return undefined;
}

function njLine15Facts(t: LineTrace, input: TaxReturnInput, row: StateReturnLine): string[] {
  const entries = includedW2Entries(input);
  const w2Facts = entries.map(({ w2, index }) => {
    const usesBox16 = w2.state.trim().toUpperCase() === "NJ" && w2.box16StateWagesCents > 0;
    return t.fact(
      `w2.${index + 1}`,
      `W-2 #${index + 1}`,
      `input.w2s[${index}]`,
      njW2WagesCents(w2),
      usesBox16
        ? "box 16 NJ state wages (includes NJ-taxable Box 12 codes E, F, G, S, W)"
        : "box 1 wages plus NJ-taxable Box 12 codes E, F, G, S, W (excludes Code D)",
    );
  });
  if (w2Facts.length === 0) {
    return [t.fact("federal-wages", "Federal wages (Form 1040 line 1z)", "federal.wagesCents", row.amountCents, "no W-2 provided")];
  }
  const w2TotalCents = sumSafeCents(entries.map(({ w2 }) => njW2WagesCents(w2)));
  const nonW2DeltaCents = sumSafeCents([row.amountCents, -w2TotalCents]);
  if (nonW2DeltaCents !== 0) {
    return [
      ...w2Facts,
      t.fact(
        "non-w2-wages",
        nonW2DeltaCents > 0 ? "Non-W-2 federal wage additions" : "Line rounding adjustment",
        "federal.wagesCents",
        nonW2DeltaCents,
        nonW2DeltaCents > 0
          ? "Form 1040 line 1b-1h items not already in W-2 state wages"
          : "rounding difference between W-2 inputs and line 15",
      ),
    ];
  }
  return w2Facts;
}

function paRentalLineFacts(t: LineTrace, input: TaxReturnInput, lineKey: string): string[] {
  const facts: string[] = [];
  (input.scheduleEProperties ?? []).forEach((prop, index) => {
    facts.push(
      t.fact(
        `pa.prop.${index + 1}`,
        `Schedule E rental property #${index + 1}`,
        `input.scheduleEProperties[${index}]`,
        sumSafeCents([prop.rentsReceivedCents, -prop.expensesCents]),
        "rental net income or loss (PA Schedule E)",
      ),
    );
  });
  if (input.scheduleEOrdinaryIncomeCents !== 0) {
    facts.push(
      t.fact(
        "pa.sch-e-ordinary",
        "Schedule E ordinary income or loss",
        "input.scheduleEOrdinaryIncomeCents",
        input.scheduleEOrdinaryIncomeCents,
      ),
    );
  }
  input.form1099Miscs.forEach((misc, index) => {
    if (misc.subjectToSeTax === true) return;
    const cents = sumSafeCents([misc.box1RentsCents, misc.box2RoyaltiesCents]);
    if (cents !== 0) {
      facts.push(t.fact(`pa.misc.${index + 1}`, `1099-MISC #${index + 1} rents and royalties`, `input.form1099Miscs[${index}]`, cents));
    }
  });
  if (lineKey === "6") {
    (input.k1s ?? []).forEach((_k1, index) => {
      facts.push(
        t.fact(`pa.k1.${index + 1}`, `Schedule K-1 #${index + 1}`, `input.k1s[${index}]`, undefined, "PA-40 class 6 pass-through"),
      );
    });
  }
  return facts.length > 0
    ? facts
    : [t.assume("no-pa-rental", "No Schedule E rental or pass-through income reported -> $0", "No PA-40 line 6 inputs", 0)];
}

const IN_RENTER_CAP_LABEL: Record<TaxReturnInput["filingStatus"], string> = {
  single: "$3,000",
  mfj: "$3,000",
  hoh: "$3,000",
  mfs: "$1,500",
};

export function buildPrintedStateLines(input: TaxReturnInput, s: StateRet, summaryFinals: ReadonlyMap<string, string>): LineProvenance[] {
  const code = s.code;
  const form = s.formName ?? `${code} return`;
  const existingSummaryKeys = new Set(summaryFinals.keys());
  const printedFinals = new Map<string, string>();
  const out: LineProvenance[] = [];
  const seenLines = new Set<string>();

  for (const row of s.lines) {
    const lineKey = row.line.trim();
    if (!lineKey || existingSummaryKeys.has(lineKey) || seenLines.has(lineKey)) continue;
    seenLines.add(lineKey);
    const t = new LineTrace(`state.${code}.printed`, form, lineKey, row.label);
    let from: string[] = [];

    const isInRenterLine = code === "IN" && (lineKey === "Sch 2 1" || lineKey === "Sch C 1");
    const isWiRenterLine = code === "WI" && lineKey === "16a";
    const isNjWagesLine = code === "NJ" && lineKey === "15" && /\bwages\b/i.test(row.label);
    const isPaRentalLine = code === "PA" && (lineKey === "6" || lineKey === "6-E");
    const ncScheduleSRefs = [...printedFinals].filter(([key]) => /^S\d|^S-OTHER$|^PTET-EXCL$/.test(key)).map(([, id]) => id);
    if (code === "NC" && lineKey === "9" && ncScheduleSRefs.length > 0) {
      from = ncScheduleSRefs;
    } else if (code === "NC" && lineKey === "12a") {
      const dedRefs = ["9", "10b", "11"].map((k) => printedFinals.get(k)).filter((id): id is string => id !== undefined);
      from = dedRefs.length > 0 ? dedRefs : [t.fact("nc-ded", "NC deductions", "input.state", row.amountCents)];
    } else if (code === "NC") {
      from = ncLineFacts(t, input, row, summaryFinals);
    } else if (isInRenterLine) {
      from = [
        t.fact(
          "in-rent-paid",
          "Indiana principal residence rent paid",
          "input.inRentPaidCents",
          input.inRentPaidCents ?? 0,
          `${IN_RENTER_CAP_LABEL[input.filingStatus]} cap under Ind. Code § 6-3-2-6`,
        ),
      ];
    } else if (isWiRenterLine) {
      from = [
        t.fact(
          "wi-rent-paid",
          "Wisconsin principal residence rent paid",
          "input.wiRentPaidCents",
          input.wiRentPaidCents ?? 0,
          input.wiRentHeatIncluded === true
            ? "heat included (Column 1, 20% rent constituting property tax; Wis. Stat. § 71.07(9))"
            : "heat not included (Column 2, 25% rent constituting property tax; Wis. Stat. § 71.07(9))",
        ),
      ];
    } else if (isNjWagesLine) {
      from = njLine15Facts(t, input, row);
    } else if (isPaRentalLine) {
      from = paRentalLineFacts(t, input, lineKey);
    } else {
      const ref = genericStateRef(row, summaryFinals);
      if (ref) from = [ref];
    }

    if (from.length === 0) {
      const fallbackRef = summaryFinals.get("taxable-income") ?? summaryFinals.get("total-tax");
      from = fallbackRef ? [fallbackRef] : [t.fact("state", "Filing state", "input.state", undefined, code)];
    }

    const citation = isInRenterLine
      ? `${form} ${lineKey}; Ind. Code § 6-3-2-6`
      : isWiRenterLine
        ? `${form} line ${lineKey}; Wis. Stat. § 71.07(9)`
        : isNjWagesLine
          ? `${form} line ${lineKey}; N.J.S.A. 54A:5-1(a)`
          : isPaRentalLine
            ? `${form} line ${lineKey}; 72 P.S. § 7303(a)(4)`
            : `${form} line ${lineKey}`;
    const stepId = t.step("line", `${code}.line.${lineKey}`, citation, row.label, from, row.amountCents);
    printedFinals.set(lineKey, stepId);
    out.push(t.build());
  }

  return out;
}

export function buildMultiStateSummaryLines(stateReturns: readonly ApportionedStateReturn[]): LineProvenance[] {
  const form = "Multi-State Summary";
  const summary = summarizeMultiStateReturns(stateReturns);
  const out: LineProvenance[] = [];
  const stateNetSteps: string[] = [];

  for (const entry of stateReturns) {
    const residency = entry.residency === "full_year" ? "Full-Year" : entry.residency === "part_year" ? "Part-Year" : "Nonresident";
    const creditNote = entry.otherStateTaxCreditCents > 0 ? `, credit ${formatUsd(entry.otherStateTaxCreditCents)}` : "";
    const label = `${entry.code} (${residency} ${entry.apportionmentRatio.toFixed(4)}${creditNote}) net tax`;
    const t = new LineTrace("state.MULTI", form, entry.code, label);
    const residencyFact = t.fact(
      `residency.${entry.code}`,
      `${entry.code} residency (${residency})`,
      "input.partYearStates",
      entry.totalTaxCents,
      `${entry.code} apportioned net tax`,
    );
    const stepId = t.step(
      `net.${entry.code}`,
      `MULTI.${entry.code}.net-tax`,
      `${entry.formName ?? `${entry.code} return`} total tax`,
      `${entry.code} net state tax after other-state credits`,
      [residencyFact],
      entry.totalTaxCents,
    );
    stateNetSteps.push(stepId);
    out.push(t.build());
  }

  const grossTrace = new LineTrace("state.MULTI", form, "Gross Tax", "Total apportioned state tax before credits");
  const grossFacts = stateReturns.map((entry) =>
    grossTrace.fact(
      `gross.${entry.code}`,
      `${entry.code} apportioned tax before credits`,
      "input.partYearStates",
      entry.apportionedTaxBeforeCreditsCents,
    ),
  );
  const grossStep = grossTrace.step(
    "gross-tax",
    "MULTI.gross-tax",
    "Multi-State Summary Gross Tax",
    "Sum of apportioned state tax before other-state credits",
    grossFacts,
    summary.totalTaxBeforeCreditsCents,
  );
  out.push(grossTrace.build());

  let creditsStep: string | undefined;
  if (summary.totalOtherStateTaxCreditCents > 0) {
    const creditsTrace = new LineTrace("state.MULTI", form, "Credits", "Total other-state tax credits");
    const creditFacts = stateReturns
      .filter((entry) => entry.otherStateTaxCreditCents > 0)
      .map((entry) =>
        creditsTrace.fact(
          `credit.${entry.code}`,
          `${entry.code} other-state credit`,
          "input.partYearStates",
          entry.otherStateTaxCreditCents,
        ),
      );
    creditsStep = creditsTrace.step(
      "credits",
      "MULTI.credits",
      "Multi-State Summary Credits",
      "Sum of credits for income taxes paid to other states",
      creditFacts,
      summary.totalOtherStateTaxCreditCents,
    );
    out.push(creditsTrace.build());
  }

  const totalTaxTrace = new LineTrace("state.MULTI", form, "Total Tax", "Total multi-state income tax");
  const totalTaxStep = totalTaxTrace.step(
    "total-tax",
    "MULTI.total-tax",
    "Multi-State Summary Total Tax",
    "Combined net income tax across all filing states",
    creditsStep ? [grossStep, creditsStep] : stateNetSteps,
    summary.totalTaxCents,
  );
  out.push(totalTaxTrace.build());

  const paymentsTrace = new LineTrace("state.MULTI", form, "Payments", "Total multi-state withholding & payments");
  const paymentFacts = stateReturns.map((entry) =>
    paymentsTrace.fact(
      `pay.${entry.code}`,
      `${entry.code} withholding, estimated payments, and refundable credits`,
      "input.partYearStates",
      sumSafeCents([entry.withholdingCents, entry.estimatedPaymentsCents, entry.refundableCreditsCents ?? 0]),
    ),
  );
  const paymentsStep = paymentsTrace.step(
    "payments",
    "MULTI.payments",
    "Multi-State Summary Payments",
    "Combined state withholding, estimated payments, and refundable credits",
    paymentFacts,
    summary.totalPaymentsCents,
  );
  out.push(paymentsTrace.build());

  const isRefund = summary.netBalanceCents >= 0;
  const balanceLine = isRefund ? "Net Refund" : "Net Owed";
  const balanceLabel = isRefund ? "Combined multi-state net refund" : "Combined multi-state net amount owed";
  const balanceTrace = new LineTrace("state.MULTI", form, balanceLine, balanceLabel);
  balanceTrace.step(
    isRefund ? "net-refund" : "net-owed",
    isRefund ? "MULTI.net-refund" : "MULTI.net-owed",
    `Multi-State Summary ${balanceLine}`,
    isRefund
      ? "Combined multi-state payments minus combined multi-state tax"
      : "Combined multi-state tax minus combined multi-state payments",
    [paymentsStep, totalTaxStep],
    Math.abs(summary.netBalanceCents),
  );
  out.push(balanceTrace.build());
  return out;
}

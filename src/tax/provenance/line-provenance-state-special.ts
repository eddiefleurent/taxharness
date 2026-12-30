import {
  countTaxpayersAtLeastAge,
  form1040LineLabels,
  formatUsd,
  isPrimaryAtLeastAge,
  isSpouseAtLeastAge,
  sumSafeCents,
  taxParamsFor,
} from "../core/index.js";
import type { TaxReturnInput } from "../core/schemas.js";
import type { StateReturnLine, StateReturnResult } from "../core/state-types.js";
import type { TaxCalculationResult } from "../results.js";
import { maAllowedCharitableDeductionCents, maCharitableDeductionCents, maPartBTaxStatement } from "./line-provenance-state-ma.js";
import { includedDivEntries, includedIntEntries } from "./line-provenance-support.js";
import type { LineTrace } from "./line-provenance-trace.js";

const VA_AGE_THRESHOLD: Record<TaxReturnInput["filingStatus"], { cents: number; label: string }> = {
  single: { cents: 5_000_000, label: "$50,000 Single" },
  hoh: { cents: 5_000_000, label: "$50,000 Single" },
  mfj: { cents: 7_500_000, label: "$75,000 MFJ" },
  mfs: { cents: 7_500_000, label: "$75,000 MFS" },
};

const WI_RENTER_CAP: Record<TaxReturnInput["filingStatus"], string> = { single: "$300", mfj: "$300", hoh: "$300", mfs: "$150" };
const WI_RENTER_CAP_MARRIED_HOH: Record<TaxReturnInput["filingStatus"], string> = { single: "$300", mfj: "$300", hoh: "$150", mfs: "$150" };

function wiQualifyingChildCount(input: TaxReturnInput): number {
  return (
    input.earnedIncomeCredit?.qualifyingChildrenCount ??
    input.federalDependentCredits?.dependents?.filter((dep) => dep.qualifyingChildUnder17 === true).length ??
    0
  );
}

interface SpecialStateLine {
  from: string[];
  statement?: string;
  citation?: string;
}

export function treasuryInterestFacts(t: LineTrace, input: TaxReturnInput): string[] {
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

function wiRenterLine(t: LineTrace, input: TaxReturnInput, lineKey: string, row: StateReturnLine): SpecialStateLine {
  const heat = input.wiRentHeatIncluded === true;
  const pct = heat ? "20%" : "25%";
  const heatLabel = heat ? "heat included" : "heat not included";
  const col = heat ? "Column 1" : "Column 2";
  const cap = input.wiMarriedHeadOfHousehold === true ? WI_RENTER_CAP_MARRIED_HOH[input.filingStatus] : WI_RENTER_CAP[input.filingStatus];
  return {
    from: [
      t.fact(
        "wi-rent-paid",
        "Wisconsin principal residence rent paid",
        "input.wiRentPaidCents",
        input.wiRentPaidCents ?? 0,
        `${heatLabel} (${col}, ${pct} rent constituting property tax; 12% credit rate; Wis. Stat. § 71.07(9))`,
      ),
    ],
    citation: `${t.form} line ${lineKey}; Wis. Stat. § 71.07(9)`,
    statement: `${row.label}: 12% credit rate applied to rent constituting property taxes (${pct} ${heatLabel}, subject to ${cap} cap)`,
  };
}

function wiEitcLine(
  t: LineTrace,
  input: TaxReturnInput,
  lineKey: string,
  row: StateReturnLine,
  federal?: TaxCalculationResult["federal"],
  federalFinals?: ReadonlyMap<string, string>,
): SpecialStateLine {
  const kids = wiQualifyingChildCount(input);
  const pct = kids >= 3 ? 34 : kids === 2 ? 11 : kids === 1 ? 4 : 0;
  const fedEicCents = federal?.earnedIncomeCreditCents ?? 0;
  const fedEicRef = federalFinals?.get("27a");
  const childSource =
    input.earnedIncomeCredit?.qualifyingChildrenCount !== undefined
      ? "input.earnedIncomeCredit.qualifyingChildrenCount"
      : input.federalDependentCredits !== undefined
        ? "input.federalDependentCredits.dependents"
        : "input.filingStatus";
  const noun = kids === 1 ? "child" : "children";
  const kidLabel = kids >= 3 ? "3+" : String(kids);
  const from: string[] = [
    fedEicRef ?? t.assume("no-fed-eic", "No federal EIC (Form 1040 line 27a) -> $0", "Federal earned income credit is $0", fedEicCents),
    t.fact(
      "wi-eitc-children",
      `${kids} qualifying ${noun} (${pct}% rate)`,
      childSource,
      undefined,
      `${pct}% of federal EIC under Wis. Stat. § 71.07(9e)`,
    ),
  ];
  return {
    from,
    citation: `${t.form} line ${lineKey}; Form 1040 line 27a; Wis. Stat. § 71.07(9e)`,
    statement: `${row.label}: ${pct}% of federal EIC (${formatUsd(fedEicCents)}) for ${kidLabel} qualifying ${noun} (f1040.27a)`,
  };
}

function vaAgeLine(
  t: LineTrace,
  input: TaxReturnInput,
  row: StateReturnLine,
  federal?: TaxCalculationResult["federal"],
  federalFinals?: ReadonlyMap<string, string>,
): SpecialStateLine {
  const isJoint = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const primarySenior = isPrimaryAtLeastAge(input, 65);
  const spouseSenior = isJoint && isSpouseAtLeastAge(input, 65);
  const seniors = Number(primarySenior) + Number(spouseSenior);
  if (seniors === 0) {
    return {
      from: [t.assume("no-va-age", "No qualifying taxpayer age 65+ -> $0", "Neither taxpayer is age 65 or older", 0)],
      statement: `${row.label}: $0 (no qualifying taxpayer age 65 or older)`,
    };
  }
  const vaThreshold = input.qualifyingSurvivingSpouse ? VA_AGE_THRESHOLD.single : VA_AGE_THRESHOLD[input.filingStatus];
  const pre1939 = countTaxpayersAtLeastAge(input, input.taxYear - 1938, isJoint);
  const incomeBasedCount = Math.max(0, seniors - pre1939);
  const thresholdCents = vaThreshold.cents;
  const taxableSsCents = federal?.socialSecurityTaxableCents ?? 0;
  const afagiCents = federal ? Math.max(0, sumSafeCents([federal.agiCents, -taxableSsCents])) : 0;
  const excessCents = Math.max(0, sumSafeCents([afagiCents, -thresholdCents]));
  const baseCents = 1_200_000 * incomeBasedCount;
  const fullCents = sumSafeCents([1_200_000 * pre1939, baseCents]);
  const dedLabel = `$12,000${incomeBasedCount > 1 ? ` × ${incomeBasedCount}` : ""}`;
  const from: string[] = [];
  if (primarySenior) {
    from.push(
      t.fact(
        "va-primary-age",
        `Primary taxpayer age ${input.primaryAge ?? "65+"}`,
        input.primaryAge !== undefined ? "input.primaryAge" : "input.obbbDeductions",
        undefined,
        "age 65+ qualifies for Virginia age deduction",
      ),
    );
  }
  if (spouseSenior) {
    from.push(
      t.fact(
        "va-spouse-age",
        `Spouse age ${input.spouseAge ?? "65+"}`,
        input.spouseAge !== undefined ? "input.spouseAge" : "input.obbbDeductions",
        undefined,
        "age 65+ qualifies for Virginia age deduction",
      ),
    );
  }
  if (federal) {
    const agiLine = form1040LineLabels(input.taxYear).agi;
    const fedAgiRef = federalFinals?.get(agiLine) ?? federalFinals?.get("11a") ?? federalFinals?.get("11");
    const fedSsRef = taxableSsCents > 0 ? federalFinals?.get("6b") : undefined;
    if (fedAgiRef) from.push(fedAgiRef);
    if (fedSsRef) from.push(fedSsRef);
    from.push(
      t.fact("va-afagi-threshold", "Filing status threshold", "input.filingStatus", undefined, `${vaThreshold.label} AFAGI threshold`),
    );
  }
  let note: string;
  if (incomeBasedCount === 0) {
    note = `$12,000${pre1939 > 1 ? ` × ${pre1939}` : ""} pre-1939 age deduction (not income-limited)`;
  } else if (row.amountCents === 0 && excessCents >= baseCents) {
    note = `phased out to $0 — AFAGI ${formatUsd(afagiCents)} exceeds the ${vaThreshold.label} threshold by ${formatUsd(excessCents)} (${dedLabel} reduced $1 for $1 above threshold)`;
  } else if (row.amountCents === 0) {
    note = `$0 claimed (${dedLabel} reduced $1 for $1 above the ${vaThreshold.label} AFAGI threshold, AFAGI ${formatUsd(afagiCents)}; or superseded by VA low-income/EITC credit)`;
  } else if (row.amountCents < fullCents) {
    note = `${dedLabel} reduced $1 for $1 above the ${vaThreshold.label} threshold (AFAGI ${formatUsd(afagiCents)} exceeds ${vaThreshold.label} by ${formatUsd(excessCents)})`;
  } else {
    note = `${dedLabel} age deduction (AFAGI ${formatUsd(afagiCents)} within the ${vaThreshold.label} threshold; reduced $1 for $1 above threshold)`;
  }
  return { from, statement: `${row.label}: ${note}` };
}

function vaSpouseVagiLine(
  t: LineTrace,
  input: TaxReturnInput,
  row: StateReturnLine,
  summaryFinals: ReadonlyMap<string, string>,
): SpecialStateLine {
  const facts: string[] = [];
  input.w2s.forEach((w, i) => {
    if (w.owner === "spouse" && w.box1WagesCents !== 0) {
      facts.push(t.fact(`va-sta-w2.${i + 1}`, `W-2 #${i + 1} (spouse)`, `input.w2s[${i}]`, w.box1WagesCents, "spouse box 1 wages"));
    }
  });
  input.form1099Ints.forEach((f, i) => {
    if ((f.owner === "spouse" || f.owner === "joint") && f.box1InterestCents !== 0) {
      facts.push(
        t.fact(
          `va-sta-int.${i + 1}`,
          `1099-INT #${i + 1} (${f.owner})`,
          `input.form1099Ints[${i}]`,
          f.box1InterestCents,
          f.owner === "joint" ? "joint box 1 interest (50/50 split)" : "spouse box 1 interest",
        ),
      );
    }
  });
  input.form1099Divs.forEach((f, i) => {
    const netDiv = sumSafeCents([f.box1aOrdinaryDividendsCents, -f.usTreasuryDividendCents]);
    if ((f.owner === "spouse" || f.owner === "joint") && netDiv !== 0) {
      facts.push(
        t.fact(
          `va-sta-div.${i + 1}`,
          `1099-DIV #${i + 1} (${f.owner})`,
          `input.form1099Divs[${i}]`,
          netDiv,
          f.owner === "joint" ? "joint net ordinary dividends (50/50 split)" : "spouse net ordinary dividends",
        ),
      );
    }
  });
  input.form1099Rs.forEach((f, i) => {
    const cents = f.box2aTaxableAmountCents ?? f.box1GrossDistributionCents;
    if (f.owner === "spouse" && cents !== 0) {
      facts.push(
        t.fact(
          `va-sta-1099r.${i + 1}`,
          `1099-R #${i + 1} (spouse)`,
          `input.form1099Rs[${i}]`,
          cents,
          f.box2aTaxableAmountCents !== undefined ? "spouse box 2a taxable pension/IRA" : "spouse box 1 gross pension/IRA",
        ),
      );
    }
  });
  input.form1099Necs.forEach((f, i) => {
    if (f.owner === "spouse" && f.box1NonemployeeCompensationCents !== 0) {
      facts.push(
        t.fact(
          `va-sta-nec.${i + 1}`,
          `1099-NEC #${i + 1} (spouse)`,
          `input.form1099Necs[${i}]`,
          f.box1NonemployeeCompensationCents,
          "spouse box 1 nonemployee compensation",
        ),
      );
    }
  });
  (input.scheduleCBusinesses ?? []).forEach((b, i) => {
    if (b.owner === "spouse" && b.grossReceiptsCents !== 0) {
      facts.push(
        t.fact(
          `va-sta-schc.${i + 1}`,
          `Schedule C #${i + 1} (spouse)`,
          `input.scheduleCBusinesses[${i}]`,
          b.grossReceiptsCents,
          "spouse Schedule C gross receipts",
        ),
      );
    }
  });
  const agiRef = summaryFinals.get("agi");
  return {
    from: facts.length > 0 ? facts : agiRef ? [agiRef] : [],
    statement: `${row.label}: spouse's directly attributed income (net of spouse adjustments and VA subtractions) plus 50/50 split of joint investment and unowned residual income`,
  };
}

export function resolveSpecialStateLine(
  t: LineTrace,
  input: TaxReturnInput,
  code: StateReturnResult["code"],
  lineKey: string,
  row: StateReturnLine,
  summaryFinals: ReadonlyMap<string, string>,
  federal?: TaxCalculationResult["federal"],
  federalFinals?: ReadonlyMap<string, string>,
  stateResult?: StateReturnResult,
): SpecialStateLine | undefined {
  if (code === "MA" && (lineKey === "1" || lineKey === "2")) {
    const requestedCharityCents = maCharitableDeductionCents(input, federal);
    if (requestedCharityCents > 0) {
      const charityCents = maAllowedCharitableDeductionCents(input, federal, stateResult);
      const refs = [summaryFinals.get("taxable-income"), summaryFinals.get("charitable-deduction")].filter(
        (id): id is string => id !== undefined,
      );
      const from = refs.length > 0 ? refs : [t.fact("state", "Filing state", "input.state", undefined, code)];
      if (lineKey === "1") {
        return {
          from,
          statement: `${row.label}: ${formatUsd(row.amountCents)} before the ${formatUsd(charityCents)} Massachusetts charitable deduction`,
        };
      }
      return {
        from,
        statement: maPartBTaxStatement(stateResult?.taxableIncomeCents ?? row.amountCents, charityCents, row.amountCents, federal),
      };
    }
  }
  if (code === "MD" && lineKey === "502SU ab") {
    return {
      from: treasuryInterestFacts(t, input),
      statement: `${row.label} from Form 1099-INT box 3 and Form 1099-DIV U.S. government obligation dividends`,
    };
  }
  if (code === "WI" && lineKey === "16a") return wiRenterLine(t, input, lineKey, row);
  if (code === "WI" && lineKey === "30") return wiEitcLine(t, input, lineKey, row, federal, federalFinals);
  if (code === "VA" && lineKey === "4") return vaAgeLine(t, input, row, federal, federalFinals);
  if (code === "VA" && lineKey === "17a") return vaSpouseVagiLine(t, input, row, summaryFinals);
  return undefined;
}

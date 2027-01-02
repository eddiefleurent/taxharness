import { formatUsd, sumSafeCents } from "../../tax/core/money.js";
import { taxParamsFor } from "../../tax/core/params.js";
import { computeScheduleCBusinessAmounts, type TaxReturnInput, type TaxReturnInputDraft } from "../../tax/core/schemas.js";
import { includedSsa1099s } from "../../tax/core/social-security.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { FILING_STATUS_LABELS, form1040DeductionLines, form8949Box, individualBreakAmounts, type ReportingBox } from "../../tax/index.js";
import { exactLotColumns, scheduleDForm8949Lots, sumColumns } from "../federal/capital-form-amounts.js";
import { projectForm8606Entries } from "../federal/form-8606-projection.js";
import { scheduleCExportSources } from "../federal/schedule-c-sources.js";
import { parseExportInput } from "../parse-export-input.js";
import { primaryStateLabel } from "./filing-plan-data.js";
import { buildExtraFilingPlanSections } from "./filing-plan-sections-extra.js";
import {
  dividendSlipFields,
  interestSlipFields,
  lotWithholdingFields,
  moneyField,
  nonemployeeSlipFields,
  paymentCardSlipFields,
  retirementSlipFields,
  retirementZeroTaxableNotes,
  socialSecuritySlipFields,
  w2SlipFields,
} from "./filing-plan-slips.js";
import type { FilingPlanField, FilingPlanSection } from "./filing-plan-types.js";

export type { FilingPlanField, FilingPlanSection } from "./filing-plan-types.js";

export function buildFilingPlanSections(
  input: TaxReturnInputDraft,
  result: TaxCalculationResult,
  preParsedInput?: TaxReturnInput,
): FilingPlanSection[] {
  const f = result.federal;
  const includesSpouse = taxParamsFor(input.taxYear, result.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const filterOwner = <T extends { owner?: string }>(items: readonly T[] | undefined): T[] =>
    (items ?? []).filter((item) => includesSpouse || item.owner !== "spouse");
  const sections: FilingPlanSection[] = [];

  sections.push({
    id: "personal",
    title: "Personal & Filing Status",
    wizardOrder: 1,
    present: true,
    notes: ["Enter legal name, SSN, address, and bank details directly in the provider UI; never pass PII to TaxHarness."],
    items: [
      { label: "Tax year", value: String(input.taxYear) },
      { label: "Filing status", value: FILING_STATUS_LABELS[result.filingStatus] },
      { label: "Primary state", value: primaryStateLabel(input.state, input.partYearStates) },
      { label: "Dependents", value: String(input.federalDependentCredits?.dependents?.length ?? 0) },
    ],
  });

  const includedW2s = filterOwner(input.w2s);
  const w2Items = includedW2s.flatMap(w2SlipFields);
  sections.push({
    id: "wages",
    title: "Wages (W-2)",
    wizardOrder: 2,
    present: includedW2s.length > 0,
    notes: w2Items.length > 0 ? [`Total W-2 wages: ${formatUsd(f.wagesCents)}`] : [],
    items: w2Items,
  });

  const includedInts = filterOwner(input.form1099Ints);
  const intItems = includedInts.flatMap(interestSlipFields);
  sections.push({
    id: "interest",
    title: "Interest (1099-INT)",
    wizardOrder: 3,
    present: includedInts.length > 0,
    notes: intItems.length > 0 ? [`Taxable interest: ${formatUsd(f.taxableInterestCents)}`] : [],
    items: intItems,
  });

  const includedDivs = filterOwner(input.form1099Divs);
  const divItems = includedDivs.flatMap(dividendSlipFields);
  sections.push({
    id: "dividends",
    title: "Dividends (1099-DIV)",
    wizardOrder: 4,
    present: includedDivs.length > 0,
    notes: divItems.length > 0 ? [`Ordinary dividends: ${formatUsd(f.ordinaryDividendsCents)}`] : [],
    items: divItems,
  });

  const parsedInput = preParsedInput ?? parseExportInput(input);
  const lots = scheduleDForm8949Lots(parsedInput, result.federal);
  const boxGroups = new Map<ReportingBox, typeof lots>();
  for (const lot of lots) {
    const box = form8949Box(lot);
    const list = boxGroups.get(box) ?? [];
    list.push(lot);
    boxGroups.set(box, list);
  }
  const capItems: FilingPlanField[] = [];
  for (const box of ["A", "B", "C", "D", "E", "F", "G", "H", "I", "J", "K", "L"] as const) {
    const group = boxGroups.get(box);
    if (!group || group.length === 0) continue;
    const {
      proceedsCents: proceeds,
      basisCents: basis,
      adjustmentCents: adjustments,
      gainLossCents: net,
    } = sumColumns(group.map(exactLotColumns));
    capItems.push({
      label: `Box ${box} (${group.length} ${group.length === 1 ? "lot" : "lots"}) Proceeds`,
      amountCents: proceeds,
      amountUsd: formatUsd(proceeds),
    });
    capItems.push({ label: `Box ${box} Cost basis`, amountCents: basis, amountUsd: formatUsd(basis) });
    if (adjustments !== 0)
      capItems.push({ label: `Box ${box} Form 8949 adjustments`, amountCents: adjustments, amountUsd: formatUsd(adjustments) });
    capItems.push({ label: `Box ${box} Net gain/(loss)`, amountCents: net, amountUsd: formatUsd(net) });
  }
  const lotWithholding = lotWithholdingFields(filterOwner(parsedInput.capitalLots));
  capItems.push(...lotWithholding);
  const hasSecuritiesBoxes = (["A", "B", "C", "D", "E", "F"] as const).some((box) => (boxGroups.get(box)?.length ?? 0) > 0);
  const hasDigitalAssetBoxes = (["G", "H", "I", "J", "K", "L"] as const).some((box) => (boxGroups.get(box)?.length ?? 0) > 0);
  const hasDigitalAssets = hasDigitalAssetBoxes || lotWithholding.some((item) => item.label.startsWith("1099-DA "));
  const capitalNotes: string[] = [];
  if (lots.length > 0) {
    if (hasSecuritiesBoxes) {
      capitalNotes.push(
        "Box A/D lots with no adjustments can be entered as broker summary totals or uploaded as Form 8949 PDF; Box B/E or wash-sale lots require lot-by-lot or Form 8949 attachment.",
      );
    }
    if (hasDigitalAssetBoxes) {
      capitalNotes.push(
        "Digital-asset transactions (Form 1099-DA / Boxes G–L) are reported separately on Form 8949 (Boxes G/J: basis reported to IRS; Boxes H/K: basis not reported to IRS; Boxes I/L: not reported on Form 1099-DA).",
      );
    }
    capitalNotes.push(`Schedule D allowable gain/(loss): ${formatUsd(f.scheduleD.allowableCapitalGainLossCents)}`);
  }
  sections.push({
    id: "capital_gains",
    title: hasDigitalAssets ? "Capital Gains & Losses (1099-B / 1099-DA / Form 8949)" : "Capital Gains & Losses (1099-B / Form 8949)",
    wizardOrder: 5,
    present: lots.length > 0 || lotWithholding.length > 0 || f.scheduleD.allowableCapitalGainLossCents !== 0,
    notes: capitalNotes,
    items: capItems,
  });

  const seItems: FilingPlanField[] = [
    ...filterOwner(input.form1099Necs).flatMap(nonemployeeSlipFields),
    ...filterOwner(input.form1099Ks).flatMap(paymentCardSlipFields),
  ];
  const businesses = parsedInput.scheduleCBusinesses?.length ? scheduleCExportSources(parsedInput, result).businesses : [];
  businesses.forEach(({ biz, paired, resolved, netProfitCents }, idx) => {
    const label = `Schedule C business #${idx + 1} (${biz.owner})`;
    const amounts = paired
      ? { grossReceiptsCents: resolved.amounts.grossReceiptsCents, netProfitCents }
      : computeScheduleCBusinessAmounts(biz);
    seItems.push(moneyField(`${label} Gross receipts`, amounts.grossReceiptsCents));
    seItems.push(moneyField(`${label} Net profit`, amounts.netProfitCents));
  });
  if (f.scheduleCNetProfitCents !== 0) seItems.push(moneyField("Schedule C net profit", f.scheduleCNetProfitCents));
  if (f.seTaxCents > 0) seItems.push(moneyField("Self-employment tax (Schedule SE)", f.seTaxCents));
  if (f.qbiDeductionCents > 0) {
    seItems.push(moneyField(`QBI deduction (${f.qbiAboveThreshold ? "Form 8995-A" : "Form 8995"})`, f.qbiDeductionCents));
  }
  sections.push({
    id: "self_employment",
    title: "Self-Employment / Schedule C",
    wizardOrder: 6,
    present: seItems.length > 0,
    notes: [],
    items: seItems,
  });

  const retItems: FilingPlanField[] = [
    ...filterOwner(input.form1099Rs).flatMap(retirementSlipFields),
    ...includedSsa1099s(input.ssa1099s ?? [], includesSpouse).flatMap(socialSecuritySlipFields),
  ];
  for (const entry of projectForm8606Entries(f)) {
    retItems.push(moneyField(entry.filingPlanLabel, entry.amountCents));
  }
  sections.push({
    id: "retirement",
    title: "Retirement (1099-R / SSA-1099 / Form 8606)",
    wizardOrder: 7,
    present: retItems.length > 0,
    notes: retirementZeroTaxableNotes(filterOwner(input.form1099Rs)),
    items: retItems,
  });

  const breaks = individualBreakAmounts(f.individualBreaks);
  const dedItems: FilingPlanField[] = [
    { label: "Deduction method", value: f.deductionUsed },
    moneyField("Deduction amount", f.deductionCents),
  ];
  if (f.hsa && f.hsa.deductionCents > 0) dedItems.push(moneyField("HSA deduction (Form 8889)", f.hsa.deductionCents));
  if (breaks.studentLoanInterestDeductionCents > 0) {
    dedItems.push(moneyField("Student loan interest deduction", breaks.studentLoanInterestDeductionCents));
  }
  if (breaks.educatorExpenseDeductionCents > 0) {
    dedItems.push(moneyField("Educator expense deduction", breaks.educatorExpenseDeductionCents));
  }
  for (const { kind, line, cents } of form1040DeductionLines(f)) {
    if (cents <= 0) continue;
    if (kind === "nonItemizerCharitable") {
      dedItems.push(moneyField(`Non-itemizer charitable deduction (Form 1040 Line ${line})`, cents));
    } else if (kind === "scheduleOneA") {
      const o = f.obbbDeductions;
      if (o) {
        if (o.tipsDeductionCents > 0) {
          dedItems.push(moneyField("Schedule 1-A Part II qualified tips deduction", o.tipsDeductionCents));
        }
        if (o.overtimeDeductionCents > 0) {
          dedItems.push(moneyField("Schedule 1-A Part III qualified overtime deduction", o.overtimeDeductionCents));
        }
        if (o.autoLoanInterestDeductionCents > 0) {
          dedItems.push(moneyField("Schedule 1-A Part IV qualified auto loan interest deduction", o.autoLoanInterestDeductionCents));
        }
        if (o.seniorDeductionCents > 0) {
          dedItems.push(moneyField("Schedule 1-A Part V senior deduction (age 65+)", o.seniorDeductionCents));
        }
      } else {
        dedItems.push(moneyField("Schedule 1-A additional deductions", cents));
      }
    }
  }
  sections.push({ id: "deductions", title: "Deductions & Adjustments", wizardOrder: 8, present: true, notes: [], items: dedItems });

  const creditItems: FilingPlanField[] = [];
  if (f.childTaxCreditAndOdcCents > 0) creditItems.push(moneyField("Child tax credit & ODC", f.childTaxCreditAndOdcCents));
  if (f.additionalChildTaxCreditCents > 0) creditItems.push(moneyField("Additional child tax credit", f.additionalChildTaxCreditCents));
  if (f.childAndDependentCareCreditCents > 0)
    creditItems.push(moneyField("Dependent care credit (2441)", f.childAndDependentCareCreditCents));
  if (f.educationNonrefundableCreditCents > 0)
    creditItems.push(moneyField("Education credit nonrefundable (8863)", f.educationNonrefundableCreditCents));
  if (f.educationRefundableCreditCents > 0)
    creditItems.push(moneyField("American opportunity refundable (8863)", f.educationRefundableCreditCents));
  if (f.earnedIncomeCreditCents > 0) creditItems.push(moneyField("Earned income credit (EIC)", f.earnedIncomeCreditCents));
  if (f.foreignTaxCreditCents > 0) creditItems.push(moneyField("Foreign tax credit (1116)", f.foreignTaxCreditCents));
  if (f.netPremiumTaxCreditCents > 0) creditItems.push(moneyField("Net premium tax credit (8962)", f.netPremiumTaxCreditCents));
  sections.push({ id: "credits", title: "Credits", wizardOrder: 9, present: creditItems.length > 0, notes: [], items: creditItems });

  const stateRows = result.stateReturns && result.stateReturns.length > 0 ? result.stateReturns : [];
  const stateItems: FilingPlanField[] = [];
  for (const s of stateRows) {
    stateItems.push({ label: `${s.code} residency`, value: s.residency });
    stateItems.push(moneyField(`${s.code} taxable income`, s.taxableIncomeCents));
    stateItems.push(moneyField(`${s.code} total tax`, s.totalTaxCents));
    stateItems.push(moneyField(`${s.code} withholding`, s.withholdingCents));
    stateItems.push(moneyField(`${s.code} refund/(owed)`, sumSafeCents([s.refundCents, -s.amountOwedCents])));
  }
  if (stateRows.length === 0 && input.state && input.state !== "none") {
    stateItems.push(moneyField(`${input.state} taxable income`, result.state.taxableIncomeCents));
    stateItems.push(moneyField(`${input.state} total tax`, result.state.totalTaxCents));
    stateItems.push(moneyField(`${input.state} withholding`, result.state.withholdingCents));
    stateItems.push(moneyField(`${input.state} refund/(owed)`, sumSafeCents([result.state.refundCents, -result.state.amountOwedCents])));
  }
  sections.push({
    id: "states",
    title: "State Returns",
    wizardOrder: 10,
    present: stateItems.length > 0,
    notes: stateRows.length > 1 ? ["File nonresident/part-year state returns before your resident state return."] : [],
    items: stateItems,
  });

  return [...sections, ...buildExtraFilingPlanSections(input, result, parsedInput)].sort(
    (left, right) => left.wizardOrder - right.wizardOrder,
  );
}

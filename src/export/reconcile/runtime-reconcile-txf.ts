import { taxParamsFor } from "../../tax/core/params.js";
import type { CapitalLot, TaxReturnInput, TaxReturnInputDraft } from "../../tax/core/schemas.js";
import type { TaxCalculationResult } from "../../tax/engine.js";
import { form8949AdjustmentCents, form8949Lots } from "../../tax/index.js";
import { scheduleDSpecialTotals } from "../federal/capital-form-amounts.js";
import { reconcileTxfBasisAdjustments, txfCostBasisCents, txfWashCents } from "../federal/txf-capital-amounts.js";
import { parseExportInput } from "../parse-export-input.js";
import {
  checkEqual,
  ExportReconciliationError,
  type ExportReconciliationIssue,
  parseAmountCents,
  roundCents,
} from "./runtime-reconcile-shared.js";
import { reconcileTxfSections } from "./runtime-reconcile-txf-sections.js";

const SHORT_TXF_CODES = new Set([321, 711, 712]);
const LONG_TXF_CODES = new Set([323, 713, 714]);

function lotTxfCode(lot: CapitalLot): number {
  const long = lot.term === "long";
  if (lot.reportedOn1099B === false) return long ? 714 : 712;
  if (lot.covered) return long ? 323 : 321;
  return long ? 713 : 711;
}

export function reconcileTxfExport(rawInput: TaxReturnInputDraft, result: TaxCalculationResult, txfText: string): void {
  const input: TaxReturnInput = parseExportInput(rawInput);
  const includesSpouse = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true).includesSpouseWages;
  const includedInts = includesSpouse ? input.form1099Ints : input.form1099Ints.filter((f) => f.owner !== "spouse");
  const includedDivs = includesSpouse ? input.form1099Divs : input.form1099Divs.filter((f) => f.owner !== "spouse");
  const issues: ExportReconciliationIssue[] = [];
  const wholeDollar = result.federal.roundingMode === "wholeDollar";
  const chunks = txfText.replace(/^\uFEFF/, "").split(/^\^\s*$/m);
  const body = chunks.slice(1);
  if (!body.length || !/^V042\s*$/m.test(chunks[0] ?? "") || body.at(-1)?.trim()) {
    throw new ExportReconciliationError([{ scope: "txf", code: "invalid_txf_structure" }]);
  }

  let pab = 0n;
  let nondividend = 0n;
  let depreciation = 0n;
  let intTaxable = 0n;
  let intTaxExempt = 0n;
  let divOrdinary = 0n;
  let divQualified = 0n;
  let divCapGain = 0n;
  let divUnrecap1250 = 0n;
  let divCollectibles28 = 0n;
  let earlyWithdrawalPenalty = 0n;
  let divWithheld = 0n;
  let intWithheld = 0n;
  let intForeignTaxPaid = 0n;
  let foreignTaxPaid = 0n;
  let exemptDivPaid = 0n;
  let k1ShortCapGain = 0n;
  let k1LongCapGain = 0n;
  let shortProceeds = 0n;
  let shortGain = 0n;
  let longProceeds = 0n;
  let longGain = 0n;
  const capByCode = new Map<number, { proceeds: bigint; basis: bigint; adjustment: bigint; gain: bigint; count: number }>();
  const codeTotals = new Map<number, bigint>();

  for (const record of body) {
    if (!record.trim()) continue;
    let code = 0;
    const amounts: bigint[] = [];
    for (const rawLine of record.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.startsWith("N")) code = Number(line.slice(1).trim());
      else if (line.startsWith("$")) {
        const parsed = parseAmountCents(line.slice(1));
        if (parsed === null) issues.push({ scope: "txf", code: "unparseable_amount", field: `N${code}` });
        else amounts.push(parsed);
      }
    }
    if (code === 287 || code === 288) intTaxable += amounts[0] ?? 0n;
    else if (code === 290) pab += amounts[0] ?? 0n;
    else if (code === 647) nondividend += amounts[0] ?? 0n;
    else if (code === 340) depreciation += amounts[0] ?? 0n;
    else if (code === 289) intTaxExempt += amounts[0] ?? 0n;
    else if (code === 286) divOrdinary += amounts[0] ?? 0n;
    else if (code === 683) divQualified += amounts[0] ?? 0n;
    else if (code === 488) divCapGain += amounts[0] ?? 0n;
    else if (code === 645) divUnrecap1250 += amounts[0] ?? 0n;
    else if (code === 644) divCollectibles28 += amounts[0] ?? 0n;
    else if (code === 265) earlyWithdrawalPenalty += amounts[0] ?? 0n;
    else if (code === 615) divWithheld += amounts[0] ?? 0n;
    else if (code === 616) intWithheld += amounts[0] ?? 0n;
    else if (code === 641) intForeignTaxPaid += amounts[0] ?? 0n;
    else if (code === 649) foreignTaxPaid += amounts[0] ?? 0n;
    else if (code === 487) exemptDivPaid += amounts[0] ?? 0n;
    else if (code === 453) k1ShortCapGain += amounts[0] ?? 0n;
    else if (code === 454) k1LongCapGain += amounts[0] ?? 0n;
    else if (SHORT_TXF_CODES.has(code) || LONG_TXF_CODES.has(code)) {
      if (amounts.length < 2 || amounts.length > 3) {
        issues.push({ scope: "txf", code: "invalid_capital_record", field: `N${code}` });
        continue;
      }
      const [basis = 0n, proceeds = 0n, adjustment = 0n] = amounts;
      const gain = proceeds - basis + adjustment;
      const prev = capByCode.get(code) ?? { proceeds: 0n, basis: 0n, adjustment: 0n, gain: 0n, count: 0 };
      capByCode.set(code, {
        proceeds: prev.proceeds + proceeds,
        basis: prev.basis + basis,
        adjustment: prev.adjustment + adjustment,
        gain: prev.gain + gain,
        count: prev.count + 1,
      });
      if (SHORT_TXF_CODES.has(code)) {
        shortProceeds += proceeds;
        shortGain += gain;
      } else {
        longProceeds += proceeds;
        longGain += gain;
      }
    } else codeTotals.set(code, (codeTotals.get(code) ?? 0n) + (amounts[0] ?? 0n));
  }

  const exemptDivCents = includedDivs.reduce((sum, f) => sum + BigInt(f.exemptInterestDividendsCents), 0n);
  const excessQualDiv = includedDivs.reduce(
    (sum, f) => sum + BigInt(Math.max(0, f.box1bQualifiedDividendsCents - f.box1aOrdinaryDividendsCents)),
    0n,
  );
  const sumInput = (values: readonly number[]): bigint => values.reduce((sum, value) => sum + BigInt(value), 0n);
  checkEqual(
    issues,
    "txf",
    "private_activity_interest_mismatch",
    pab,
    sumInput(includedInts.map((f) => f.box9PrivateActivityBondInterestCents ?? 0)),
    "N290",
  );
  checkEqual(
    issues,
    "txf",
    "nondividend_mismatch",
    nondividend,
    sumInput(includedDivs.map((f) => f.box3NondividendDistributionsCents ?? 0)),
    "N647",
  );
  checkEqual(
    issues,
    "txf",
    "depreciation_mismatch",
    depreciation,
    sumInput((input.scheduleEProperties ?? []).map((p) => -Math.abs(p.depreciationCents))),
    "N340",
  );
  checkEqual(
    issues,
    "txf",
    "taxable_interest_mismatch",
    intTaxable,
    sumInput(includedInts.flatMap((f) => [f.box1InterestCents, f.box3UsTreasuryInterestCents])),
    "N287+N288",
  );
  checkEqual(
    issues,
    "txf",
    "taxable_interest_mismatch",
    roundCents(intTaxable, wholeDollar) - BigInt(result.federal.form8815?.appliedExclusionCents ?? 0),
    BigInt(result.federal.taxableInterestCents),
    "N287+N288",
  );
  checkEqual(
    issues,
    "txf",
    "tax_exempt_interest_mismatch",
    intTaxExempt,
    sumInput(includedInts.map((f) => f.box8TaxExemptInterestCents)),
    "N289",
  );
  checkEqual(
    issues,
    "txf",
    "tax_exempt_interest_mismatch",
    roundCents(intTaxExempt + exemptDivCents, wholeDollar),
    BigInt(result.federal.taxExemptInterestCents),
    "N289",
  );
  checkEqual(
    issues,
    "txf",
    "ordinary_dividends_mismatch",
    divOrdinary,
    sumInput(includedDivs.map((f) => f.box1aOrdinaryDividendsCents)),
    "N286",
  );
  checkEqual(
    issues,
    "txf",
    "ordinary_dividends_mismatch",
    roundCents(divOrdinary, wholeDollar),
    BigInt(result.federal.ordinaryDividendsCents),
    "N286",
  );
  checkEqual(
    issues,
    "txf",
    "qualified_dividends_mismatch",
    divQualified,
    sumInput(includedDivs.map((f) => f.box1bQualifiedDividendsCents)),
    "N683",
  );
  checkEqual(
    issues,
    "txf",
    "qualified_dividends_mismatch",
    roundCents(divQualified - excessQualDiv, wholeDollar),
    BigInt(result.federal.qualifiedDividendsCents),
    "N683",
  );
  checkEqual(issues, "txf", "cap_gain_dist_mismatch", divCapGain, sumInput(includedDivs.map((f) => f.box2aCapitalGainDistCents)), "N488");
  checkEqual(
    issues,
    "txf",
    "cap_gain_dist_mismatch",
    roundCents(divCapGain, wholeDollar),
    BigInt(result.federal.scheduleD.capitalGainDistributionsCents),
    "N488",
  );
  checkEqual(
    issues,
    "txf",
    "unrecap_1250_gain_mismatch",
    divUnrecap1250,
    sumInput(includedDivs.map((f) => f.box2bUnrecap1250GainCents ?? 0)),
    "N645",
  );
  checkEqual(
    issues,
    "txf",
    "collectibles_gain_mismatch",
    divCollectibles28,
    sumInput(includedDivs.map((f) => f.box2dCollectiblesGainCents ?? 0)),
    "N644",
  );
  checkEqual(
    issues,
    "txf",
    "early_withdrawal_penalty_mismatch",
    earlyWithdrawalPenalty,
    -sumInput(includedInts.map((f) => f.box2EarlyWithdrawalPenaltyCents ?? 0)),
    "N265",
  );
  checkEqual(issues, "txf", "interest_withheld_mismatch", intWithheld, -sumInput(includedInts.map((f) => f.box4FedWithheldCents)), "N616");
  checkEqual(
    issues,
    "txf",
    "int_foreign_tax_paid_mismatch",
    intForeignTaxPaid,
    -sumInput(includedInts.map((f) => f.box6ForeignTaxPaidCents ?? 0)),
    "N641",
  );
  checkEqual(issues, "txf", "dividend_withheld_mismatch", divWithheld, -sumInput(includedDivs.map((f) => f.box4FedWithheldCents)), "N615");
  checkEqual(
    issues,
    "txf",
    "foreign_tax_paid_mismatch",
    foreignTaxPaid,
    -sumInput(includedDivs.map((f) => f.box7ForeignTaxPaidCents)),
    "N649",
  );
  checkEqual(issues, "txf", "exempt_interest_dividends_mismatch", exemptDivPaid, exemptDivCents, "N487");

  let expShortProceeds = 0n;
  let expShortGain = 0n;
  let expLongProceeds = 0n;
  let expLongGain = 0n;
  interface CodeExpectation {
    proceeds: bigint;
    basis: bigint;
    adjustment: bigint;
    gain: bigint;
    count: number;
    origProceeds: bigint;
    origBasis: bigint;
    origAdjustment: bigint;
  }
  const expByCode = new Map<number, CodeExpectation>();
  const includedLots = includesSpouse ? input : { ...input, capitalLots: input.capitalLots.filter((lot) => lot.owner !== "spouse") };
  const lots = form8949Lots(includedLots, result.federal.roundingMode);
  const basisAdjustments = wholeDollar ? reconcileTxfBasisAdjustments(lots) : new Map<number, number>();
  lots.forEach((lot, index) => {
    const code = lotTxfCode(lot);
    const proceeds = BigInt(lot.proceedsCents);
    const basis = BigInt(txfCostBasisCents(lot)) + BigInt(basisAdjustments.get(index) ?? 0);
    const adjustment = BigInt(txfWashCents(lot));
    const gain = proceeds - basis + adjustment;
    const prev: CodeExpectation = expByCode.get(code) ?? {
      proceeds: 0n,
      basis: 0n,
      adjustment: 0n,
      gain: 0n,
      count: 0,
      origProceeds: 0n,
      origBasis: 0n,
      origAdjustment: 0n,
    };
    expByCode.set(code, {
      proceeds: prev.proceeds + proceeds,
      basis: prev.basis + basis,
      adjustment: prev.adjustment + adjustment,
      gain: prev.gain + gain,
      count: prev.count + 1,
      origProceeds: prev.origProceeds + proceeds,
      origBasis: prev.origBasis + BigInt(lot.costBasisCents),
      origAdjustment: prev.origAdjustment + BigInt(form8949AdjustmentCents(lot)),
    });
    if (SHORT_TXF_CODES.has(code)) {
      expShortProceeds += proceeds;
      expShortGain += gain;
    } else {
      expLongProceeds += proceeds;
      expLongGain += gain;
    }
  });
  checkEqual(issues, "txf", "short_proceeds_mismatch", shortProceeds, expShortProceeds, "short_proceeds");
  checkEqual(issues, "txf", "short_gain_mismatch", shortGain, expShortGain, "short_gain");
  checkEqual(issues, "txf", "long_proceeds_mismatch", longProceeds, expLongProceeds, "long_proceeds");
  checkEqual(issues, "txf", "long_gain_mismatch", longGain, expLongGain, "long_gain");
  let shortRoundedGain = 0n;
  let longRoundedGain = 0n;
  let expShortRoundedGain = 0n;
  let expLongRoundedGain = 0n;
  for (const code of [...SHORT_TXF_CODES, ...LONG_TXF_CODES]) {
    const actual = capByCode.get(code) ?? { proceeds: 0n, basis: 0n, adjustment: 0n, gain: 0n, count: 0 };
    const expected = expByCode.get(code) ?? {
      proceeds: 0n,
      basis: 0n,
      adjustment: 0n,
      gain: 0n,
      count: 0,
      origProceeds: 0n,
      origBasis: 0n,
      origAdjustment: 0n,
    };
    checkEqual(issues, "txf", "capital_code_count_mismatch", BigInt(actual.count), BigInt(expected.count), `N${code}`);
    checkEqual(issues, "txf", "capital_code_basis_mismatch", actual.basis, expected.basis, `N${code}`);
    checkEqual(issues, "txf", "capital_code_adjustment_mismatch", actual.adjustment, expected.adjustment, `N${code}`);
    checkEqual(issues, "txf", "capital_code_gain_mismatch", actual.gain, expected.gain, `N${code}`);
    const roundedGain =
      roundCents(actual.proceeds, wholeDollar) - roundCents(actual.basis, wholeDollar) + roundCents(actual.adjustment, wholeDollar);
    const expRoundedGain =
      roundCents(expected.origProceeds, wholeDollar) -
      roundCents(expected.origBasis, wholeDollar) +
      roundCents(expected.origAdjustment, wholeDollar);
    checkEqual(issues, "txf", "capital_code_rounded_gain_mismatch", roundedGain, expRoundedGain, `N${code}`);
    if (SHORT_TXF_CODES.has(code)) {
      shortRoundedGain += roundedGain;
      expShortRoundedGain += expRoundedGain;
    } else {
      longRoundedGain += roundedGain;
      expLongRoundedGain += expRoundedGain;
    }
  }
  checkEqual(issues, "txf", "short_rounded_gain_mismatch", shortRoundedGain, expShortRoundedGain, "short_rounded_gain");
  checkEqual(issues, "txf", "long_rounded_gain_mismatch", longRoundedGain, expLongRoundedGain, "long_rounded_gain");
  checkEqual(issues, "txf", "k1_short_cap_gain_mismatch", k1ShortCapGain, BigInt(input.k1ShortTermCapitalGainCents), "N453");
  checkEqual(issues, "txf", "k1_long_cap_gain_mismatch", k1LongCapGain, BigInt(input.k1LongTermCapitalGainCents), "N454");
  const rounded = (cents: number) => roundCents(BigInt(cents), wholeDollar);
  const special = scheduleDSpecialTotals(result.federal.scheduleD);
  const stTotal =
    (wholeDollar ? shortRoundedGain : shortGain) +
    rounded(result.federal.scheduleD.homeSaleShortTermGainCents ?? 0) +
    rounded(result.federal.scheduleD.passThroughBasisShortTermGainCents ?? 0) +
    rounded(special.shortTermCents) +
    roundCents(k1ShortCapGain, wholeDollar) -
    rounded(input.priorShortTermLossCarryforwardCents);
  const ltTotal =
    (wholeDollar ? longRoundedGain : longGain) +
    rounded(result.federal.scheduleD.homeSaleTaxableGainCents ?? 0) +
    rounded(result.federal.scheduleD.passThroughBasisLongTermGainCents ?? 0) +
    rounded(special.longTermCents) +
    roundCents(k1LongCapGain, wholeDollar) +
    roundCents(divCapGain, wholeDollar) -
    rounded(input.priorLongTermLossCarryforwardCents);
  checkEqual(
    issues,
    "txf",
    "net_short_term_mismatch",
    stTotal,
    roundCents(BigInt(result.federal.scheduleD.netShortTermGainLossCents), wholeDollar),
    "schedule_d_line7",
  );
  checkEqual(
    issues,
    "txf",
    "net_long_term_mismatch",
    ltTotal,
    roundCents(BigInt(result.federal.scheduleD.netLongTermGainLossCents), wholeDollar),
    "schedule_d_line15",
  );
  reconcileTxfSections(input, includesSpouse, codeTotals, issues);
  if (issues.length > 0) throw new ExportReconciliationError(issues);
}

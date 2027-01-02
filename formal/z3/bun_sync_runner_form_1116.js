import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateForm1116PassiveCredit } from "../../src/tax/credits.ts";
import { totalForeignPassiveIncomeCents } from "../../src/tax/foreign-tax-credit.ts";
import { applyForm1116Line16LossAdjustments, resolveForeignTaxCredit } from "../../src/tax/form-1116-baskets.ts";
import { allocateSection911AcrossGeneralAndBranch, resolveExtendedForm1116Baskets } from "../../src/tax/form-1116-extended.ts";
import { buildBasketInterestInputs, hasIncompleteLine4bAssetInputs, scaleItemizedInterestForSection68 } from "../../src/tax/form-1116-interest.ts";
import { basketVintages } from "../../src/tax/form-1116-vintages.ts";
import { buildForm1116BasketResolution, form1116PartOneWarnings, settleAmtForm1116Carryovers } from "../../src/tax/form-1116-warnings.ts";

const FORM_1116_FIELDS = [
  "foreignTaxPaidCents",
  "priorCarryforwardCents",
  "foreignPassiveIncomeCents",
  "relatedExpensesCents",
  "grossForeignIncomeCents",
  "worldwideGrossIncomeCents",
  "line3aDeductionCents",
  "allocatedDeductionCents",
  "line4aInterestCents",
  "line4bInterestCents",
  "netForeignPassiveIncomeCents",
  "worldwideTaxableIncomeCents",
  "regularTaxCents",
  "limitationCents",
  "allowedCreditCents",
  "carryforwardOutCents",
  "qdcgAdjustmentApplied",
  "foreignQdcgCents",
  "adjustedForeignPassiveIncomeCents",
  "adjustedWorldwideTaxableIncomeCents",
];

const CATEGORY_RESULTS = {
  passive: "form1116",
  general: "form1116General",
  foreignBranch: "form1116ForeignBranch",
  section951a: "form1116Section951a",
};

function taxInput(c, fields) {
  return TaxReturnInputSchema.parse({ taxYear: c.year, filingStatus: c.status, roundingMode: c.mode, ...fields });
}

function evalForm1116(c) {
  return calculateForm1116PassiveCredit(
    {
      foreignTaxPaidCents: c.paid,
      priorCarryforwardCents: c.priorCarryforward ?? 0,
      foreignPassiveIncomeCents: c.foreignPassive,
      relatedExpensesCents: c.relatedExpenses ?? 0,
      grossForeignIncomeCents: c.grossForeign ?? 0,
      worldwideGrossIncomeCents: c.worldwideGross ?? 0,
      deductionCents: c.deduction ?? 0,
      worldwideTaxableIncomeCents: c.worldwideTi,
      regularTaxCents: c.regularTax,
      ...((c.homeMortgageInterest || c.investmentInterest) && {
        interest: {
          homeMortgageInterestCents: c.homeMortgageInterest,
          investmentInterestCents: c.investmentInterest,
          ...(c.totalGrossForeign !== undefined && { totalGrossForeignIncomeCents: c.totalGrossForeign }),
          ...(c.foreignAssets !== undefined && { foreignAssetsCents: c.foreignAssets }),
          ...(c.worldwideAssets !== undefined && { worldwideTotalAssetsCents: c.worldwideAssets }),
        },
      }),
      ...(c.qdcg && {
        qdcg: {
          foreignQdcgCents: c.qdcg.foreignQdcgCents,
          worldwideNetCapitalGainCents: c.qdcg.worldwideNetCapitalGainCents,
          ltcgBrackets: [
            { upToCents: c.qdcg.l1, rate: 0 },
            { upToCents: c.qdcg.l2, rate: 0.15 },
            { upToCents: Number.POSITIVE_INFINITY, rate: 0.2 },
          ],
          ...(c.qdcg.topRatePercent !== undefined && { topRatePercent: c.qdcg.topRatePercent }),
          ...(c.qdcg.worldwide25Cents !== undefined && { worldwide25Cents: c.qdcg.worldwide25Cents }),
          ...(c.qdcg.worldwide28Cents !== undefined && { worldwide28Cents: c.qdcg.worldwide28Cents }),
          ...(c.qdcg.stackingBaseCents !== undefined && { stackingBaseCents: c.qdcg.stackingBaseCents }),
        },
      }),
    },
    makeLineMath(c.mode),
  );
}

function evalForm1116Baskets(c) {
  if (c.scale) return { scaled: scaleItemizedInterestForSection68(...c.scale, makeLineMath(c.mode).roundRational) };
  if (c.basket) {
    const input = taxInput(c, c.assets);
    return {
      interest: buildBasketInterestInputs(c.basket, input, c.itemized, c.gross) ?? null,
      incomplete: hasIncompleteLine4bAssetInputs(input, [c.basket]),
    };
  }
  const filing = taxInput(c, {
    ...(c.foreignPassiveIncomeCents !== undefined ? { foreignPassiveIncomeCents: c.foreignPassiveIncomeCents } : {}),
    ...(c.foreignGeneralIncomeCents !== undefined ? { foreignGeneralIncomeCents: c.foreignGeneralIncomeCents } : {}),
    foreignGeneralTaxPaidCents: c.foreignGeneralTaxPaidCents ?? 0,
    priorForeignGeneralTaxCreditCarryforwardCents: c.priorForeignGeneralTaxCreditCarryforwardCents ?? 0,
    priorForeignTaxCreditCarryforwardCents: c.priorForeignTaxCreditCarryforwardCents ?? 0,
  });
  const res = resolveForeignTaxCredit(
    filing,
    {
      foreignTaxPaidCents: c.foreignTaxPaidCents ?? 0,
      priorCarryforwardCents: c.priorForeignTaxCreditCarryforwardCents ?? 0,
      totalIncomeCents: c.totalIncomeCents,
      deductionCents: c.deductionCents,
      taxableIncomeBeforeFloorCents: c.taxableIncomeBeforeFloorCents,
      seniorDeductionCents: c.seniorDeductionCents ?? 0,
      netCapitalGainCents: c.netCapitalGainCents ?? 0,
      incomeTaxCents: c.incomeTaxCents,
    },
    makeLineMath(c.mode),
    taxParamsFor(c.year, c.status),
  );
  return {
    allowedCents: res.allowedCents,
    regularCreditCents: res.regularCreditCents,
    amtDirectCreditCents: res.amtDirectCreditCents,
    carryforwardOutCents: res.carryforwardOutCents,
    requiresForm1116Review: res.requiresForm1116Review,
    passiveAllowedCreditCents: res.form1116?.allowedCreditCents ?? 0,
    passiveCarryforwardOutCents: res.form1116?.carryforwardOutCents ?? 0,
    generalAllowedCreditCents: res.form1116General?.allowedCreditCents ?? 0,
    generalCarryforwardOutCents: res.form1116General?.carryforwardOutCents ?? 0,
    hasBaskets: res.form1116Baskets !== undefined,
    regularTaxCapCents: res.form1116Baskets?.regularTaxCapCents ?? 0,
    regularTaxCapAppliedCents: res.form1116Baskets?.regularTaxCapAppliedCents ?? 0,
  };
}

const messageCents = (message) =>
  [...message.matchAll(/\$([\d,]+)\.(\d\d)/g)].map(([, dollars, cents]) => Number(`${dollars.replaceAll(",", "")}${cents}`));

function warningDetail({ code, message }) {
  if (code === "FTC_FORM_1116_EXPIRED") return /Form 1116 (\w+) carryforwards/.exec(message)[1];
  if (code !== "FTC_FORM_1116_CARRYFORWARD") return "";
  return message.includes("retains its original tax years") ? "vintages" : "aggregate";
}

function basketRow(basket) {
  const { vintages, generalCarryback } = basket;
  return {
    ...Object.fromEntries(FORM_1116_FIELDS.map((key) => [key, basket[key]])),
    ...(vintages && {
      ledger: [
        vintages.expiredCents,
        vintages.appliedCarryforwardCents,
        vintages.currentExcessCents,
        vintages.remainingVintages.map((v) => [v.taxYear, v.amountCents]),
      ],
    }),
    ...(generalCarryback && { generalCarryback }),
  };
}

function amtRow(row) {
  const { qdcg, ...fields } = row;
  return { ...fields, gainCents: qdcg ? qdcg.foreignQdcgCents : -1 };
}

const mapPresent = (record, map) =>
  Object.fromEntries(
    Object.entries(record)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [key, map(value)]),
  );

function capitalLot(_, index) {
  return { id: `lot-${index}`, source: "1099-b", broker: "Synthetic", description: "Lot", term: "long", proceedsCents: 0, costBasisCents: 0 };
}

function evalPartOne(c) {
  const input = taxInput(c, { ...c.input, ...(c.scheduleA && { scheduleA: {} }) });
  const categories = Object.fromEntries(
    Object.entries(CATEGORY_RESULTS).map(([name, key]) => {
      const basket = c.baskets[name];
      return [
        key,
        basket && {
          foreignPassiveIncomeCents: basket.income ?? 0,
          relatedExpensesCents: basket.expenses ?? 0,
          allocatedDeductionCents: basket.deduction ?? 0,
          line4aInterestCents: basket.line4a,
          line4bInterestCents: basket.line4b,
          adjustedForeignPassiveIncomeCents: basket.adjusted ?? 0,
          foreignTaxPaidCents: basket.paid ?? 0,
          priorCarryforwardCents: basket.prior ?? 0,
        },
      ];
    }),
  );
  const itemized = c.interest && { mortgageInterestCents: c.interest[0], investmentInterestCents: c.interest[1] };
  const gross = { businessDeductionsCents: c.businessDeductions, netOnlySources: c.netOnly };
  const warnings = form1116PartOneWarnings(input, gross, categories, itemized);
  const messageFor = (code) => warnings.find((w) => w.code === code)?.message;
  return {
    interest: messageFor("FTC_FORM_1116_LINE_4_INTEREST_REVIEW") !== undefined,
    lumpSum: messageFor("FTC_FORM_1116_LINE_3A_LUMP_SUM_REVIEW") !== undefined,
    line2: messageFor("FTC_FORM_1116_LINE_2_REVIEW") !== undefined,
    netOnly: /net amount for: (.*?)\. Line 3e/.exec(messageFor("FTC_FORM_1116_GROSS_INCOME_REVIEW") ?? "")?.[1] ?? null,
    losses: /on Form 1116 for: (.*?)\. That category/.exec(messageFor("FTC_FORM_1116_CATEGORY_LOSS") ?? "")?.[1] ?? null,
  };
}

function evalUntaxedCategories(c) {
  const category = (income) => ({
    foreignPassiveIncomeCents: income,
    relatedExpensesCents: 0,
    grossForeignIncomeCents: income,
    priorCarryforwardCents: 0,
    allowedCreditCents: 0,
    carryforwardOutCents: 0,
  });
  const [general, foreignBranch, section951a] = c.incomes.map(category);
  const baskets = { passiveAllowedCreditCents: 0, generalAllowedCreditCents: 0, regularTaxCapCents: 0, regularTaxCapAppliedCents: 0 };
  const ctx = { totalIncomeCents: c.gross, netCapitalGainCents: 0 };
  const warnings = [];
  const res = buildForm1116BasketResolution({
    totalGrossForeignIncomeCents: c.incomes.reduce((sum, income) => sum + income, 0),
    input: taxInput(c, {}),
    ctx,
    general,
    foreignBranch,
    section951a,
    baskets,
    warnings,
    ...(c.amtCarryover && { amtCarryover: c.amtCarryover }),
  });
  return {
    allowedCents: res.allowedCents,
    carryforwardOutCents: res.carryforwardOutCents,
    amt: mapPresent(res.amtForm1116Baskets, amtRow),
    ...(c.amtCarryover && {
      amtCarryforwardOutCents: res.amtCarryforwardOutCents,
      amtWarnings: res.warnings.map((w) => [w.code, messageCents(w.message), warningDetail(w)]),
    }),
  };
}

function evalLine16(c) {
  const baskets = mapPresent(c.baskets, (b) => ({
    foreignTaxPaidCents: b.paid,
    priorCarryforwardCents: b.prior,
    foreignPassiveIncomeCents: b.adjusted,
    relatedExpensesCents: b.expenses,
    grossForeignIncomeCents: b.adjusted,
    worldwideGrossIncomeCents: b.wti,
    line3aDeductionCents: 0,
    allocatedDeductionCents: b.deduction,
    line4aInterestCents: b.line4a,
    line4bInterestCents: b.line4b,
    netForeignPassiveIncomeCents: Math.max(0, b.adjusted - b.expenses - b.deduction - b.line4a - b.line4b),
    worldwideTaxableIncomeCents: b.wti,
    regularTaxCents: b.regTax,
    limitationCents: 0,
    allowedCreditCents: 0,
    carryforwardOutCents: 0,
    qdcgAdjustmentApplied: false,
    foreignQdcgCents: 0,
    adjustedForeignPassiveIncomeCents: b.adjusted,
    adjustedWorldwideTaxableIncomeCents: b.wti,
  }));
  const res = applyForm1116Line16LossAdjustments(baskets, makeLineMath(c.mode), c.accounts ?? undefined);
  const pick = (b) => ({
    netForeignPassiveIncomeCents: b.netForeignPassiveIncomeCents,
    limitationCents: b.limitationCents,
    allowedCreditCents: b.allowedCreditCents,
    carryforwardOutCents: b.carryforwardOutCents,
  });
  return {
    sllCreatedCents: res.sllCreatedCents,
    oflCreatedCents: res.oflCreatedCents,
    odlCreatedCents: res.odlCreatedCents,
    remainingOflByBasket: res.remainingOflByBasket,
    remainingOdlByBasket: res.remainingOdlByBasket,
    adjustments: res.adjustments,
    updated: mapPresent({ passive: res.passive, general: res.general, foreignBranch: res.foreignBranch, section951a: res.section951a }, pick),
  };
}

function evalSection911Branch(c) {
  const inp = c.inputs;
  return allocateSection911AcrossGeneralAndBranch(
    {
      generalGrossCents: inp.genGross,
      generalExpensesCents: inp.genExp,
      generalTaxPaidCents: inp.genTax,
      branchGrossCents: inp.branchGross,
      branchExpensesCents: inp.branchExp,
      branchTaxPaidCents: inp.branchTax,
      feieExclusionCents: inp.feie,
      housingExclusionCents: inp.housingExcl,
      housingDeductionCents: inp.housingDed,
      disallowedDeductionsCents: inp.disallowedDed,
      generalEarnedIncomeCents: inp.genEarned,
      branchEarnedIncomeCents: inp.branchEarned,
      ...(inp.genSe !== null && { generalSelfEmploymentCents: inp.genSe }),
      ...(inp.branchSe !== null && { branchSelfEmploymentCents: inp.branchSe }),
      ...(inp.taxOnEarned !== null && { foreignTaxOnEarnedIncomeCents: inp.taxOnEarned }),
    },
    makeLineMath(c.mode),
  );
}

function evalAmtCarryover(c) {
  const inp = c.inputs;
  const res = settleAmtForm1116Carryovers(c.year, c.mode, {
    ...(inp.passive && { passive: inp.passive }),
    ...(inp.general && { general: inp.general }),
    ...(inp.foreignBranch && { foreignBranch: inp.foreignBranch }),
    ...(inp.section951a && { section951a: inp.section951a }),
    ...(inp.amtVintages && {
      amtVintages: inp.amtVintages.map(([basket, taxYear, amountCents]) => ({ basket, taxYear, amountCents })),
    }),
  });
  const pick = (b) => ({
    foreignTaxPaidCents: b.foreignTaxPaidCents,
    priorAmtCarryforwardCents: b.priorAmtCarryforwardCents,
    amtAllowedCreditCents: b.amtAllowedCreditCents,
    amtCarryforwardOutCents: b.amtCarryforwardOutCents,
  });
  return {
    baskets: mapPresent({ passive: res.passive, general: res.general, foreignBranch: res.foreignBranch }, pick),
    section951aUnusedTaxCents: res.section951aUnusedTaxCents,
    amtCarryforwardOutCents: res.amtCarryforwardOutCents,
    remainingAmtVintages: res.remainingAmtVintages.map((v) => [v.basket, v.taxYear, v.amountCents]),
    warnings: res.warnings.map((w) => [w.code, messageCents(w.message), warningDetail(w)]),
  };
}

function paramsForCase(c) {
  if (c.withoutParams) return undefined;
  const params = taxParamsFor(c.year, c.status);
  if (c.top24Cents === undefined) return params;
  const ordinaryBrackets = params.federal.ordinaryBrackets.map((row, index) => (index === 3 ? { ...row, upToCents: c.top24Cents } : row));
  return { ...params, federal: { ...params.federal, ordinaryBrackets } };
}

function projectResolution(res) {
  const summary = res.form1116Baskets;
  return {
    allowedCents: res.allowedCents,
    regularCreditCents: res.regularCreditCents,
    amtDirectCreditCents: res.amtDirectCreditCents,
    carryforwardOutCents: res.carryforwardOutCents,
    requiresForm1116Review: res.requiresForm1116Review,
    baskets: mapPresent(Object.fromEntries(Object.entries(CATEGORY_RESULTS).map(([name, key]) => [name, res[key]])), basketRow),
    summary: summary
      ? {
          regularTaxCapCents: summary.regularTaxCapCents,
          regularTaxCapAppliedCents: summary.regularTaxCapAppliedCents,
          credits: [
            summary.passiveAllowedCreditCents,
            summary.generalAllowedCreditCents,
            summary.foreignBranchAllowedCreditCents ?? null,
            summary.section951aAllowedCreditCents ?? null,
          ],
        }
      : null,
    amt: res.amtForm1116Baskets ? mapPresent(res.amtForm1116Baskets, amtRow) : null,
    warnings: res.warnings.map((w) => [w.code, messageCents(w.message), warningDetail(w)]),
  };
}

function evalForm1116Resolution(c) {
  if (c.kind === "partOne") return evalPartOne(c);
  if (c.kind === "untaxed") return evalUntaxedCategories(c);
  if (c.kind === "line16") return evalLine16(c);
  if (c.kind === "section911Branch") return evalSection911Branch(c);
  if (c.kind === "amtCarryover") return evalAmtCarryover(c);
  const input = taxInput(c, { ...c.input, ...(c.lots && { capitalLots: Array.from({ length: c.lots }, capitalLot) }) });
  const ctx = { seniorDeductionCents: 0, netCapitalGainCents: 0, ...c.ctx };
  const math = makeLineMath(c.mode);
  const params = paramsForCase(c);
  const projected = projectResolution(resolveForeignTaxCredit(input, ctx, math, params, c.line16Accounts));
  const branchLedger = basketVintages(input, "foreign_branch", input.priorForeignBranchTaxCreditCarryforwardCents);
  const branchPriorCents = branchLedger?.priorCents ?? math.line(input.priorForeignBranchTaxCreditCarryforwardCents);
  const hasRarerBaskets =
    input.foreignBranchIncomeCents !== undefined ||
    math.line(input.foreignBranchTaxPaidCents) > 0 ||
    branchPriorCents > 0 ||
    Boolean(branchLedger?.expiredCents) ||
    input.foreignSection951aIncomeCents !== undefined ||
    math.line(input.foreignSection951aTaxPaidCents) > 0;
  if (hasRarerBaskets && !input.foreignGeneralCarryback && c.line16Accounts === undefined) {
    const direct = projectResolution(
      resolveExtendedForm1116Baskets(
        input,
        ctx,
        math,
        params,
        totalForeignPassiveIncomeCents(input),
        basketVintages(input, "passive", input.priorForeignTaxCreditCarryforwardCents),
        basketVintages(input, "general", input.priorForeignGeneralTaxCreditCarryforwardCents),
        branchLedger,
        (_input, general) => general,
      ),
    );
    return { ...projected, directExtended: direct };
  }
  return projected;
}

export function runForm1116Sync(extraForms) {
  return {
    form1116: (extraForms.form1116 ?? []).map(evalForm1116),
    form1116Baskets: (extraForms.form1116Baskets ?? []).map(evalForm1116Baskets),
    form1116Resolution: (extraForms.form1116Resolution ?? []).map(evalForm1116Resolution),
  };
}

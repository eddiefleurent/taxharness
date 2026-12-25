import { calculateReturnWithState } from "../../src/tax/core-engine.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateAmendment } from "../../src/tax/form-1040x.ts";
import {
  calculateForm2555,
  expandForm2555,
  form1116GeneralIncome,
  form2555AgiItems,
  form2555RegularTax,
} from "../../src/tax/form-2555.ts";
import { applyWashSaleRollover, priorDeferredWash } from "../../src/tax/wash-sale-rollover.ts";

function assertEq(actual, expected, label) {
  if (actual !== expected) {
    throw new RangeError(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

export function runAstMutationChecks3(input) {
  const extra = input.extraForms ?? {};

  if ((extra.creditWaterfall ?? []).length > 0) {
    const saversBase = {
      taxYear: 2025,
      filingStatus: "mfj",
      roundingMode: "wholeDollar",
      state: "none",
      w2s: [{ id: "w1", owner: "primary", employer: "Acme", box1WagesCents: 4_000_000, box2FedWithheldCents: 0 }],
      saversCredit: { primary: { contributionsCents: 200_000 }, spouse: { contributionsCents: 200_000 } },
    };
    const both18 = calculateReturnWithState(TaxReturnInputSchema.parse({ ...saversBase, primaryAge: 18, spouseAge: 18 }));
    const prim17 = calculateReturnWithState(TaxReturnInputSchema.parse({ ...saversBase, primaryAge: 17, spouseAge: 18 }));
    const sp17 = calculateReturnWithState(TaxReturnInputSchema.parse({ ...saversBase, primaryAge: 18, spouseAge: 17 }));
    const undefAges = calculateReturnWithState(TaxReturnInputSchema.parse(saversBase));
    assertEq(both18.federal.individualBreaks?.saversCredit?.primaryContributionBaseCents, 200_000, "savers age 18 primary eligible");
    assertEq(both18.federal.individualBreaks?.saversCredit?.spouseContributionBaseCents, 200_000, "savers age 18 spouse eligible");
    assertEq(prim17.federal.individualBreaks?.saversCredit?.primaryContributionBaseCents, 0, "savers age 17 primary ineligible");
    assertEq(prim17.federal.individualBreaks?.saversCredit?.spouseContributionBaseCents, 200_000, "savers age 17 primary leaves spouse");
    assertEq(sp17.federal.individualBreaks?.saversCredit?.spouseContributionBaseCents, 0, "savers age 17 spouse ineligible");
    assertEq(undefAges.federal.individualBreaks?.saversCredit?.primaryContributionBaseCents, 200_000, "savers undefined age eligible");
  }

  if ((extra.form1040x ?? []).length > 0) {
    const baseInput = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" });
    const baseCalc = calculateReturnWithState(baseInput);
    const mkCalcRes = (overrides = {}) => ({
      ...baseCalc,
      federal: {
        ...baseCalc.federal,
        ...overrides,
      },
    });
    const filedBase = {
      lines: { "1": 0, "2": 0, "3": 0, "4a": 0, "4b": 0, "5": 0, "6": 0, "7": 0, "8": 0, "10": 0, "11": 0, "12": 0, "13": 0, "14": 0, "15": 0 },
      states: [],
      classes: [],
      hasWarnings: false,
      adoption: 0,
      additionalChildTaxCreditCents: 0,
      educationRefundableCreditCents: 0,
      netPremiumTaxCreditCents: 0,
    };
    const raw = {
      original: baseInput,
      previouslyAdjusted: false,
      paidCents: 0,
      overpaymentCents: 0,
      reason: "credits",
      confirmed: true,
    };
    const rNone = calculateAmendment(baseInput, raw, () => mkCalcRes(), { ...filedBase, lines: { ...filedBase.lines, "1": 123_456 } });
    assertEq(rNone.draft, true, "1040x draft=true");
    assertEq(rNone.rows.find((r) => r.line === "1")?.originalCents, 123_456, "1040x uses filed when !previouslyAdjusted");
    assertEq(rNone.refundableCredits.schedule8812, false, "1040x refCred none 8812");
    assertEq(rNone.refundableCredits.form2439, false, "1040x refCred none 2439");
    assertEq(rNone.refundableCredits.form4136, false, "1040x refCred none 4136");
    assertEq(rNone.refundableCredits.form8863, false, "1040x refCred none 8863");
    assertEq(rNone.refundableCredits.form8885, false, "1040x refCred none 8885");
    assertEq(rNone.refundableCredits.form8962, false, "1040x refCred none 8962");
    assertEq(rNone.refundableCredits.other, undefined, "1040x refCred none other");

    const rBefore = calculateAmendment(baseInput, raw, () => mkCalcRes(), {
      ...filedBase,
      adoption: 1,
      additionalChildTaxCreditCents: 1,
      educationRefundableCreditCents: 1,
      netPremiumTaxCreditCents: 1,
    });
    assertEq(rBefore.refundableCredits.schedule8812, true, "1040x refCred before 8812");
    assertEq(rBefore.refundableCredits.form8863, true, "1040x refCred before 8863");
    assertEq(rBefore.refundableCredits.form8962, true, "1040x refCred before 8962");
    assertEq(rBefore.refundableCredits.other, "Form 8839", "1040x refCred before adoption");

    const rAfter = calculateAmendment(
      baseInput,
      raw,
      () =>
        mkCalcRes({
          additionalChildTaxCreditCents: 1,
          educationRefundableCreditCents: 1,
          netPremiumTaxCreditCents: 1,
          individualBreaks: { adoptionCredit: { refundableCreditCents: 1 } },
        }),
      filedBase,
    );
    assertEq(rAfter.refundableCredits.schedule8812, true, "1040x refCred after 8812");
    assertEq(rAfter.refundableCredits.form8863, true, "1040x refCred after 8863");
    assertEq(rAfter.refundableCredits.form8962, true, "1040x refCred after 8962");
    assertEq(rAfter.refundableCredits.other, "Form 8839", "1040x refCred after adoption");

    const claimBefore = calculateAmendment(baseInput, raw, () => mkCalcRes(), { ...filedBase, irc1341CreditCents: 1 });
    assertEq(claimBefore.refundableCredits.other, "IRC 1341", "1040x refCred before claim of right");
    const claimAfter = calculateAmendment(baseInput, raw, () => mkCalcRes({ irc1341: { schedule3Line13zCreditCents: 1 } }), filedBase);
    assertEq(claimAfter.refundableCredits.other, "IRC 1341", "1040x refCred after claim of right");

    const settle = (roundingMode) => {
      const original = TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", roundingMode });
      const amounts = { incomeTaxCents: 20_049, totalTaxCents: 20_049, totalWithheldCents: 10_050, estimatedPaymentsCents: 3_050, earnedIncomeCreditCents: 2_049, totalPaymentsCents: 16_199 };
      return calculateAmendment(original, { ...raw, original, paidCents: 7_050, overpaymentCents: 1_049 }, () => mkCalcRes(amounts), filedBase).settlement;
    };
    const cents = settle("cents");
    assertEq(["16", "17", "18", "19", "20", "21"].map((line) => cents[line]).join(","), "7050,23249,1049,22200,0,2151", "1040x cents settlement");
    const dollars = settle("wholeDollar");
    assertEq(["16", "17", "18", "19", "20", "21"].map((line) => dollars[line]).join(","), "7100,23400,1000,22400,0,2400", "1040x whole-dollar settlement");
  }

  if ((extra.form2555 ?? []).length > 0) {
    const math = makeLineMath("cents");
    const p24 = taxParamsFor(2024, "single");
    const p25s = taxParamsFor(2025, "single");
    const p25m = taxParamsFor(2025, "mfj");

    const mk2555 = (taxYear, filingStatus, entries, extraFields = {}) =>
      TaxReturnInputSchema.parse({
        taxYear,
        filingStatus,
        foreignEarnedIncome: entries,
        ...extraFields,
      });
    const entry = (overrides = {}) => ({
      owner: "primary",
      qualifyingTest: "bona_fide_residence",
      qualifyingDays: 183,
      foreignEarnedWagesCents: 20_000_000,
      housingExpensesCents: 0,
      deductionsAllocableToExcludedIncomeCents: 0,
      ...overrides,
    });

    const f24 = calculateForm2555(mk2555(2024, "single", [entry({ qualifyingDays: 183 })]), p24, math);
    assertEq(f24?.people[0]?.exclusionLimitCents, 6_325_000, "form2555 2024 leap year 183/366");
    const fSingleSpouseOnly = calculateForm2555(mk2555(2025, "single", [entry({ owner: "spouse" })]), p25s, math);
    assertEq(fSingleSpouseOnly, undefined, "form2555 single filters out spouse entry");
    assertEq(calculateForm2555(mk2555(2025, "single", []), p25s, math), undefined, "form2555 empty returns undefined");

    const agiNone = form2555AgiItems(mk2555(2025, "single", []), p25s, math);
    assertEq(agiNone.schedule1Line8dCents, 0, "form2555AgiItems undefined 8d=0");
    assertEq(agiNone.schedule1Line24jCents, 0, "form2555AgiItems undefined 24j=0");
    const agiBoth = form2555AgiItems(
      mk2555(2025, "mfj", [entry({ owner: "primary", foreignEarnedWagesCents: 5_000_000, qualifyingDays: 365 }), entry({ owner: "spouse", foreignEarnedWagesCents: 3_000_000, qualifyingDays: 365 })]),
      p25m,
      math,
    );
    assertEq(agiBoth.primaryExcludedForeignEarnedIncomeCents, 5_000_000, "form2555AgiItems primary");
    assertEq(agiBoth.spouseExcludedForeignEarnedIncomeCents, 3_000_000, "form2555AgiItems spouse");

    const no2555In = mk2555(2025, "single", []);
    const regNo = form2555RegularTax(no2555In, p25s, math, { taxableIncomeCents: 1_192_504, netCapitalGainCents: 0, unrecapturedSection1250GainCents: 0, rate28GainCents: 0 });
    assertEq(regNo.incomeTaxCents, 119_250, "form2555RegularTax no 2555 exact tax");
    const with2555In = mk2555(2025, "single", [entry({ foreignEarnedWagesCents: 5_000_000, qualifyingDays: 365 })]);
    const regYes = form2555RegularTax(with2555In, p25s, math, { taxableIncomeCents: 5_000_000, netCapitalGainCents: 0, unrecapturedSection1250GainCents: 0, rate28GainCents: 0 });
    assertEq(regYes.incomeTaxCents > regNo.incomeTaxCents, true, "form2555RegularTax stacking raises tax");
    const regOneCent = form2555RegularTax(
      mk2555(2025, "single", [entry({ foreignEarnedWagesCents: 1, qualifyingDays: 365 })]),
      p25s,
      math,
      { taxableIncomeCents: 1_192_504, netCapitalGainCents: 0, unrecapturedSection1250GainCents: 0, rate28GainCents: 0 },
    );
    assertEq(regOneCent.incomeTaxCents, 119_251, "form2555RegularTax 1c stacking crosses rounding");

    const expClamp = expandForm2555(
      mk2555(
        2025,
        "single",
        [entry({ foreignEarnedWagesCents: 5_000_000, qualifyingDays: 365, foreignTaxOnEarnedIncomeCents: 500_000 })],
        { foreignGeneralTaxPaidCents: 100_000, federalDependentCredits: { dependents: [] } },
      ),
      p25s,
      math,
    );
    assertEq(expClamp.foreignGeneralTaxPaidCents, 0, "expandForm2555 foreignGeneralTaxPaidCents floor 0");
    assertEq(expClamp.federalDependentCredits?.form2555ExclusionCents, 5_000_000, "expandForm2555 fills form2555ExclusionCents");
    const expNoDep = expandForm2555(
      mk2555(2025, "single", [entry({ foreignEarnedWagesCents: 5_000_000, qualifyingDays: 365 })]),
      p25s,
      math,
    );
    assertEq(expNoDep.federalDependentCredits, undefined, "expandForm2555 omits federalDependentCredits when absent");

    const giNone = form1116GeneralIncome(
      TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single", foreignGeneralIncomeCents: 500_000 }),
      p25s,
      math,
      0,
    );
    assertEq(giNone?.foreignIncomeCents, 500_000, "form1116GeneralIncome no f2555 income");
    assertEq(giNone?.relatedExpensesCents, 0, "form1116GeneralIncome no f2555 expenses");
    const allocEntry = [entry({ foreignEarnedWagesCents: 5_000_000, qualifyingDays: 365, deductionsAllocableToExcludedIncomeCents: 300_000 })];
    const giHighAlloc = form1116GeneralIncome(
      mk2555(2025, "single", allocEntry, { foreignGeneralIncomeCents: 6_000_000, foreignGeneralExpensesCents: 100_000 }),
      p25s,
      math,
      0,
    );
    assertEq(giHighAlloc?.foreignIncomeCents, 1_200_000, "form1116GeneralIncome alloc > expenses");
    assertEq(giHighAlloc?.relatedExpensesCents, 0, "form1116GeneralIncome relatedExpenses floor 0");
    const giHighExp = form1116GeneralIncome(
      mk2555(2025, "single", allocEntry, { foreignGeneralIncomeCents: 1_000_000, foreignGeneralExpensesCents: 500_000 }),
      p25s,
      math,
      0,
    );
    assertEq(giHighExp?.foreignIncomeCents, 0, "form1116GeneralIncome income floor 0");
    assertEq(giHighExp?.relatedExpensesCents, 200_000, "form1116GeneralIncome expenses > alloc");
    const giHighBoth = form1116GeneralIncome(
      mk2555(2025, "single", allocEntry, { foreignGeneralIncomeCents: 6_000_000, foreignGeneralExpensesCents: 500_000 }),
      p25s,
      math,
      0,
    );
    assertEq(giHighBoth?.foreignIncomeCents, 1_000_000, "form1116GeneralIncome alreadyNetted floor 0");
  }

  if ((extra.washSaleRollover ?? []).length > 0) {
    assertEq(
      priorDeferredWash({
        taxYear: 2025,
        carryoverLedger: { sourceYear: 2025, entries: [{ kind: "wash", amountCents: 100, originYear: 2024, wash: { acquisitionId: "a", lossLotId: "l", securityKey: "AAPL", microShares: 1_000_000, tackedAcquiredDate: "2024-01-01" } }] },
      }).length,
      0,
      "priorDeferredWash same sourceYear empty",
    );
    const pdw = priorDeferredWash({
      taxYear: 2025,
      carryoverLedger: {
        sourceYear: 2024,
        entries: [
          { kind: "capital", amountCents: 500, originYear: 2024 },
          { kind: "wash", amountCents: 200, originYear: 2024 },
          { kind: "wash", amountCents: 300, originYear: 2024, wash: { acquisitionId: "a1", lossLotId: "l1", securityKey: "AAPL", microShares: 1_000_000, tackedAcquiredDate: "2024-01-01" } },
        ],
      },
    });
    assertEq(pdw.length, 1, "priorDeferredWash filters wash with payload");
    assertEq(pdw[0]?.basisAdjustmentCents, 300, "priorDeferredWash basisAdjustmentCents");

    const mkLot = (overrides = {}) => ({
      id: "lot-1",
      description: "AAPL",
      symbol: "AAPL",
      quantity: 10,
      dateAcquired: "2024-12-20",
      dateSold: "2025-02-15",
      proceedsCents: 1_000_000,
      costBasisCents: 900_000,
      washSaleDisallowedCents: 0,
      term: "short",
      ...overrides,
    });
    const mkDef = (overrides = {}) => ({
      acquisitionId: "acq-1",
      lossLotId: "loss-1",
      securityKey: "AAPL",
      microShares: 3_000_000,
      basisAdjustmentCents: 30_000,
      tackedAcquiredDate: "2023-01-01",
      replacementAcquiredDate: "2024-12-20",
      ...overrides,
    });

    const splitRes = applyWashSaleRollover(
      [
        mkLot({ id: "lot-split", quantity: 10, proceedsCents: 1_000_000, costBasisCents: 800_000, esppOrdinaryIncomeCents: 100_000, basisReductionCents: 50_000 }),
        mkLot({ id: "lot-crypto", source: "crypto", quantity: 5 }),
        mkLot({ id: "lot-ira", accountType: "ira", quantity: 5 }),
        mkLot({ id: "lot-broker", quantity: 2, dateAcquired: "2024-12-21", adjustmentCode: "B", adjustmentCents: 100 }),
      ],
      [
        mkDef({ acquisitionId: "acq-b", lossLotId: "loss-2", microShares: 4_000_000, basisAdjustmentCents: 40_000 }),
        mkDef({ acquisitionId: "acq-a", lossLotId: "loss-1", microShares: 3_000_000, basisAdjustmentCents: 30_000 }),
        mkDef({ acquisitionId: "acq-c", lossLotId: "loss-3", microShares: 2_000_000, basisAdjustmentCents: 20_000, replacementAcquiredDate: "2024-12-21" }),
        mkDef({ acquisitionId: "acq-d", lossLotId: "loss-4", microShares: 1_000_000, basisAdjustmentCents: 10_000, replacementAcquiredDate: undefined }),
      ],
    );
    assertEq(splitRes.lots.length, 6, "wash rollover split creates 2 extra pieces");
    assertEq(splitRes.lots[0]?.id, "lot-split", "wash rollover piece 0 keeps lot.id");
    assertEq(splitRes.lots[0]?.quantity, 3, "wash rollover piece 0 qty=3 (acq-a sorted first)");
    assertEq(splitRes.lots[0]?.washBasisAdjustmentCents, 30_000, "wash rollover piece 0 basis adj");
    assertEq(splitRes.lots[0]?.esppOrdinaryIncomeCents, 30_000, "wash rollover piece 0 espp split");
    assertEq(splitRes.lots[0]?.basisReductionCents, 15_000, "wash rollover piece 0 reduction split");
    assertEq(splitRes.lots[4]?.id, "lot-split#rollover-2", "wash rollover piece 1 id #rollover-2");
    assertEq(splitRes.lots[4]?.quantity, 4, "wash rollover piece 1 qty=4 (acq-b)");
    assertEq(splitRes.lots[5]?.id, "lot-split#rollover-3", "wash rollover piece 2 id #rollover-3");
    assertEq(splitRes.lots[5]?.quantity, 3, "wash rollover piece 2 unadjusted remainder qty=3");
    assertEq(splitRes.lots[5]?.washBasisAdjustmentCents, undefined, "wash rollover piece 2 no wash adj");
    assertEq(splitRes.heldBasisCents, 20_000, "wash rollover heldBasisCents excludes missing_replacement_date");
    assertEq(splitRes.remaining.length, 1, "wash rollover 1 remaining (missing date)");

    const wholeAndOrder = applyWashSaleRollover(
      [
        mkLot({ id: "later-sale", quantity: 5, dateSold: "2025-03-10" }),
        mkLot({ id: "earlier-sale", quantity: 5, dateSold: "2025-01-10" }),
      ],
      [
        mkDef({ acquisitionId: "acq-1", lossLotId: "loss-z", microShares: 5_000_001, basisAdjustmentCents: 50_000, tackedAcquiredDate: "invalid-date" }),
        mkDef({ acquisitionId: "acq-1", lossLotId: "loss-a", microShares: 5_000_000, basisAdjustmentCents: 25_000, tackedAcquiredDate: "2023-01-01" }),
      ],
    );
    assertEq(wholeAndOrder.applied[0]?.lotId, "earlier-sale", "wash rollover earlier dateSold matched first");
    assertEq(wholeAndOrder.applied[0]?.lossLotId, "loss-a", "wash rollover loss-a sorted before loss-z");
    assertEq(wholeAndOrder.applied[1]?.lotId, "later-sale", "wash rollover later dateSold matched second");
    assertEq(wholeAndOrder.applied[1]?.term, "short", "wash rollover invalid tacked date falls back to lot.term");
    assertEq(wholeAndOrder.remaining.length, 1, "wash rollover 1 microShare remaining kept");
    assertEq(wholeAndOrder.remaining[0]?.microShares, 1, "wash rollover remaining microShares=1");

    const orderTie = applyWashSaleRollover(
      [mkLot({ id: "tie-lot", quantity: 2 })],
      [
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 2_000_000, basisAdjustmentCents: 11_000 }),
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 2_000_000, basisAdjustmentCents: 22_000 }),
      ],
    );
    assertEq(orderTie.applied[0]?.basisAdjustmentCents, 11_000, "wash rollover order tie preserves first entry");

    const splitExact = applyWashSaleRollover(
      [mkLot({ id: "half", quantity: 2, proceedsCents: 1_000_000, costBasisCents: 800_000 })],
      [mkDef({ acquisitionId: "h1", microShares: 1_000_000, basisAdjustmentCents: 10_000 })],
    );
    assertEq(splitExact.lots.length, 2, "wash splitExact 2 pieces");
    assertEq(splitExact.lots[0].proceedsCents, 500_000, "wash splitExact cumulative starts at 0");
    assertEq(splitExact.lots[0].quantity, 1, "wash splitExact 2-piece quantity uses part/SHARE_SCALE");

    const wholeExact = applyWashSaleRollover(
      [mkLot({ id: "whole-1", quantity: 3.0000004, proceedsCents: 300_000, costBasisCents: 200_000 })],
      [mkDef({ acquisitionId: "w1", microShares: 3_000_000, basisAdjustmentCents: 15_000 })],
    );
    assertEq(wholeExact.lots.length, 1, "wash wholeExact stays 1 lot");
    assertEq(wholeExact.lots[0].id, "whole-1", "wash wholeExact preserves id");
    assertEq(wholeExact.lots[0].quantity, 3.0000004, "wash wholeExact preserves exact lot.quantity when whole");

    const byTextRev = applyWashSaleRollover(
      [mkLot({ id: "bt-1", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 })],
      [
        mkDef({ acquisitionId: "z-acq", lossLotId: "a-loss", microShares: 1_000_000, basisAdjustmentCents: 11_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "a-acq", lossLotId: "z-loss", microShares: 1_000_000, basisAdjustmentCents: 22_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(byTextRev.lots[0].washBasisAdjustmentCents, 22_000, "wash byText a>b returns positive so a-acq beats z-acq even when z-acq has smaller lossLotId");

    const orderSameDay3 = applyWashSaleRollover(
      [
        mkLot({ id: "l-0", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
        mkLot({ id: "l-1", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
        mkLot({ id: "l-2", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
      ],
      [
        mkDef({ acquisitionId: "acq-1", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 11_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "acq-2", lossLotId: "l2", microShares: 1_000_000, basisAdjustmentCents: 22_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "acq-3", lossLotId: "l3", microShares: 1_000_000, basisAdjustmentCents: 33_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(orderSameDay3.lots[0].washBasisAdjustmentCents, 11_000, "wash compareLots index 0 first");
    assertEq(orderSameDay3.lots[1].washBasisAdjustmentCents, 22_000, "wash compareLots index 1 second (kills a.index + b.index)");
    assertEq(orderSameDay3.lots[2].washBasisAdjustmentCents, 33_000, "wash compareLots index 2 third");

    const undefDatesRev = applyWashSaleRollover(
      [
        mkLot({ id: "good-d", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
        mkLot({ id: "epoch-d", quantity: 1, dateSold: "1970-01-01", costBasisCents: 100_000 }),
        mkLot({ id: "bad-d", quantity: 1, dateSold: "bad-date", costBasisCents: 100_000 }),
      ],
      [
        mkDef({ acquisitionId: "d1", microShares: 1_000_000, basisAdjustmentCents: 5_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "d2", microShares: 1_000_000, basisAdjustmentCents: 9_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(undefDatesRev.lots[1].washBasisAdjustmentCents, 5_000, "wash epoch-d (day 0, index 1) beats bad-d (day 0, index 2)");
    assertEq(undefDatesRev.lots[2].washBasisAdjustmentCents, 9_000, "wash bad-d (day 0) beats good-d (2025)");
    assertEq(undefDatesRev.lots[0].washBasisAdjustmentCents, undefined, "wash good-d is last");

    const undefDatesBadFirst = applyWashSaleRollover(
      [
        mkLot({ id: "bad-first", quantity: 1, dateSold: "bad-date", costBasisCents: 100_000 }),
        mkLot({ id: "epoch-second", quantity: 1, dateSold: "1970-01-01", costBasisCents: 100_000 }),
      ],
      [mkDef({ acquisitionId: "d1", microShares: 1_000_000, basisAdjustmentCents: 5_000, replacementAcquiredDate: "2024-12-20" })],
    );
    assertEq(undefDatesBadFirst.lots[0].washBasisAdjustmentCents, 5_000, "wash bad-first (day 0, index 0) beats epoch-second (day 0, index 1)");

    const openSortRem = applyWashSaleRollover(
      [],
      [
        mkDef({ acquisitionId: "a-late", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 1_000, replacementAcquiredDate: "2024-12-21" }),
        mkDef({ acquisitionId: "z-early", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 2_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "z-epoch", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 3_000, replacementAcquiredDate: "1970-01-01" }),
        mkDef({ acquisitionId: "a-undef", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 4_000, replacementAcquiredDate: undefined }),
      ],
    );
    assertEq(
      openSortRem.remaining.map((r) => r.acquisitionId).join(","),
      "a-undef,z-epoch,z-early,a-late",
      "wash opens sort replacementDay ?? 0 before epoch/early/late",
    );

    const openSortRem2 = applyWashSaleRollover(
      [],
      [
        mkDef({ acquisitionId: "z-undef", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 1_000, replacementAcquiredDate: undefined }),
        mkDef({ acquisitionId: "a-epoch", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 2_000, replacementAcquiredDate: "1970-01-01" }),
        mkDef({ acquisitionId: "a-late", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 3_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(
      openSortRem2.remaining.map((r) => r.acquisitionId).join(","),
      "a-epoch,z-undef,a-late",
      "wash opens sort undef (0) ties epoch (0) by acqId and beats late",
    );

    const sameKeyOrder3 = applyWashSaleRollover(
      [
        mkLot({ id: "k0", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
        mkLot({ id: "k1", quantity: 1, dateSold: "2025-02-02", costBasisCents: 100_000 }),
        mkLot({ id: "k2", quantity: 1, dateSold: "2025-02-03", costBasisCents: 100_000 }),
      ],
      [
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 3_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 7_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 9_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(sameKeyOrder3.lots[0].washBasisAdjustmentCents, 3_000, "wash a.order - b.order first");
    assertEq(sameKeyOrder3.lots[1].washBasisAdjustmentCents, 7_000, "wash a.order - b.order second (kills a.order + b.order)");
    assertEq(sameKeyOrder3.lots[2].washBasisAdjustmentCents, 9_000, "wash a.order - b.order third");

    const byTextFwd = applyWashSaleRollover(
      [mkLot({ id: "bt-2", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 })],
      [
        mkDef({ acquisitionId: "a-acq", lossLotId: "z-loss", microShares: 1_000_000, basisAdjustmentCents: 22_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "z-acq", lossLotId: "a-loss", microShares: 1_000_000, basisAdjustmentCents: 11_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(byTextFwd.lots[0].washBasisAdjustmentCents, 22_000, "wash byText forward order kills a>b 1->0");

    const orderInterleaved = applyWashSaleRollover(
      [
        mkLot({ id: "li-0", quantity: 1, dateSold: "2025-02-02", costBasisCents: 100_000 }),
        mkLot({ id: "li-1", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
        mkLot({ id: "li-2", quantity: 1, dateSold: "2025-02-02", costBasisCents: 100_000 }),
        mkLot({ id: "li-3", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
        mkLot({ id: "li-4", quantity: 1, dateSold: "2025-02-02", costBasisCents: 100_000 }),
      ],
      [
        mkDef({ acquisitionId: "acq-1", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 11_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "acq-2", lossLotId: "l2", microShares: 1_000_000, basisAdjustmentCents: 22_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "acq-3", lossLotId: "l3", microShares: 1_000_000, basisAdjustmentCents: 33_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "acq-4", lossLotId: "l4", microShares: 1_000_000, basisAdjustmentCents: 44_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "acq-5", lossLotId: "l5", microShares: 1_000_000, basisAdjustmentCents: 55_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(orderInterleaved.lots[1].washBasisAdjustmentCents, 11_000, "wash compareLots interleaved idx 1");
    assertEq(orderInterleaved.lots[3].washBasisAdjustmentCents, 22_000, "wash compareLots interleaved idx 3");
    assertEq(orderInterleaved.lots[0].washBasisAdjustmentCents, 33_000, "wash compareLots interleaved idx 0");
    assertEq(orderInterleaved.lots[2].washBasisAdjustmentCents, 44_000, "wash compareLots interleaved idx 2");
    assertEq(orderInterleaved.lots[4].washBasisAdjustmentCents, 55_000, "wash compareLots interleaved idx 4");

    const undefDatesBoth = applyWashSaleRollover(
      [
        mkLot({ id: "u-bad-0", quantity: 1, dateSold: "bad-date", costBasisCents: 100_000 }),
        mkLot({ id: "u-good-1", quantity: 1, dateSold: "2025-02-01", costBasisCents: 100_000 }),
        mkLot({ id: "u-epoch-2", quantity: 1, dateSold: "1970-01-01", costBasisCents: 100_000 }),
        mkLot({ id: "u-bad-3", quantity: 1, dateSold: "bad-date", costBasisCents: 100_000 }),
      ],
      [
        mkDef({ acquisitionId: "d1", microShares: 1_000_000, basisAdjustmentCents: 1_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "d2", microShares: 1_000_000, basisAdjustmentCents: 2_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "d3", microShares: 1_000_000, basisAdjustmentCents: 3_000, replacementAcquiredDate: "2024-12-20" }),
      ],
    );
    assertEq(undefDatesBoth.lots[0].washBasisAdjustmentCents, 1_000, "wash u-bad-0 (day 0, idx 0) first");
    assertEq(undefDatesBoth.lots[2].washBasisAdjustmentCents, 2_000, "wash u-epoch-2 (day 0, idx 2) second");
    assertEq(undefDatesBoth.lots[3].washBasisAdjustmentCents, 3_000, "wash u-bad-3 (day 0, idx 3) third");
    assertEq(undefDatesBoth.lots[1].washBasisAdjustmentCents, undefined, "wash u-good-1 last");

    const openSortRem3 = applyWashSaleRollover(
      [],
      [
        mkDef({ acquisitionId: "b-undef", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 1_000, replacementAcquiredDate: undefined }),
        mkDef({ acquisitionId: "a-late", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 2_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "c-epoch", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 3_000, replacementAcquiredDate: "1970-01-01" }),
        mkDef({ acquisitionId: "d-undef", lossLotId: "l1", microShares: 1_000_000, basisAdjustmentCents: 4_000, replacementAcquiredDate: undefined }),
      ],
    );
    assertEq(
      openSortRem3.remaining.map((r) => r.acquisitionId).join(","),
      "b-undef,c-epoch,d-undef,a-late",
      "wash opens sort interleaved undef/epoch/late kills a/b nullish and 0->1",
    );

    const sameKeyInterleaved = applyWashSaleRollover(
      [],
      [
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 1_000, replacementAcquiredDate: "2024-12-21" }),
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 2_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 3_000, replacementAcquiredDate: "2024-12-21" }),
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 4_000, replacementAcquiredDate: "2024-12-20" }),
        mkDef({ acquisitionId: "same", lossLotId: "same", microShares: 1_000_000, basisAdjustmentCents: 5_000, replacementAcquiredDate: "2024-12-21" }),
      ],
    );
    assertEq(
      sameKeyInterleaved.remaining.map((r) => r.basisAdjustmentCents).join(","),
      "2000,4000,1000,3000,5000",
      "wash a.order - b.order interleaved kills a.order + b.order",
    );

    const undefDatesEdge = applyWashSaleRollover(
      [
        mkLot({ id: "d1-lot", quantity: 1, dateSold: "1970-01-02", costBasisCents: 100_000 }),
        mkLot({ id: "bad-lot", quantity: 1, dateSold: "bad-date", costBasisCents: 100_000 }),
      ],
      [mkDef({ acquisitionId: "e1", microShares: 1_000_000, basisAdjustmentCents: 5_000, replacementAcquiredDate: "2024-12-20" })],
    );
    assertEq(undefDatesEdge.lots[1].washBasisAdjustmentCents, 5_000, "wash bad-date (0) sorts before 1970-01-02 (1), killing 0->1#1");

    const undefDatesPre = applyWashSaleRollover(
      [
        mkLot({ id: "bad-pre", quantity: 1, dateSold: "bad-date", costBasisCents: 100_000 }),
        mkLot({ id: "pre-lot", quantity: 1, dateSold: "1969-12-31", costBasisCents: 100_000 }),
      ],
      [mkDef({ acquisitionId: "e2", microShares: 1_000_000, basisAdjustmentCents: 6_000, replacementAcquiredDate: "2024-12-20" })],
    );
    assertEq(undefDatesPre.lots[1].washBasisAdjustmentCents, 6_000, "wash 1969-12-31 (-1) sorts before bad-date (0), killing b.dateSold ?? 0");

    const filteredOut = applyWashSaleRollover(
      [
        mkLot({ id: "no-sold", quantity: 1, dateSold: undefined, costBasisCents: 100_000 }),
        mkLot({ id: "crypto", quantity: 1, source: "crypto", costBasisCents: 100_000 }),
        mkLot({ id: "ira", quantity: 1, accountType: "ira", costBasisCents: 100_000 }),
      ],
      [mkDef({ acquisitionId: "f1", microShares: 3_000_000, basisAdjustmentCents: 30_000 })],
    );
    assertEq(filteredOut.lots.every((l) => l.washBasisAdjustmentCents === undefined), true, "wash filters out unsold, crypto, and IRA lots");

    const multiConsume = applyWashSaleRollover(
      [
        mkLot({ id: "m1", quantity: 3, dateSold: "2025-02-01", costBasisCents: 300_000 }),
        mkLot({ id: "m2", quantity: 4, dateSold: "2025-02-02", costBasisCents: 400_000 }),
      ],
      [mkDef({ acquisitionId: "mc", microShares: 5_000_000, basisAdjustmentCents: 50_000 })],
    );
    assertEq(multiConsume.lots.filter((l) => l.id.startsWith("m2")).length, 2, "wash open.entry.microShares - open.takenMicro leaves 2 shares for m2");
  }
}

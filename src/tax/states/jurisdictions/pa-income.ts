import { form8949AdjustmentCents, form8949GainLossCents, summarizeNecAndMisc, taxParamsFor } from "../../core/index.js";
import type { LineMath } from "../../core/line-math.js";
import { sumSafeCents } from "../../core/money.js";
import { normalizeBox12Code, type TaxReturnInput, type W2 } from "../../core/schemas.js";
import { taxableAfter } from "../brackets.js";
import type { StateMuniInterestSummary } from "../muni-interest.js";
import { structuredScheduleEStateAmounts } from "../schedule-e-structured.js";
import type { StateFederalContext } from "../types.js";

type Owner = "primary" | "spouse";

const PA_TAXABLE_BOX12_CODES = new Set(["D", "E", "F", "G", "S"]);

function paW2CompensationCents(w2: W2): number {
  if (w2.state.trim().toUpperCase() === "PA" && w2.box16StateWagesCents > 0) {
    return w2.box16StateWagesCents;
  }
  const taxableDeferralsCents = sumSafeCents(
    (w2.box12 ?? []).filter((entry) => PA_TAXABLE_BOX12_CODES.has(normalizeBox12Code(entry.code))).map((entry) => entry.amountCents),
  );
  return sumSafeCents([w2.box1WagesCents, taxableDeferralsCents]);
}

function propertyGainCents(input: TaxReturnInput, owner: Owner, includesSpouse: boolean, math: LineMath): number {
  const lotGainCents = (matches: (lotOwner: Owner | "joint") => boolean) =>
    sumSafeCents(
      input.capitalLots
        .filter((lot) => matches(lot.owner ?? "primary"))
        .map((lot) => form8949GainLossCents(lot.proceedsCents, lot.costBasisCents, form8949AdjustmentCents(lot))),
    );
  const unassignedCents = sumSafeCents([
    input.form4797Section1231GainCents,
    input.k1ShortTermCapitalGainCents,
    input.k1LongTermCapitalGainCents,
  ]);
  if (!includesSpouse) return owner === "primary" ? Math.max(0, math.line(sumSafeCents([lotGainCents(() => true), unassignedCents]))) : 0;
  const jointCents = lotGainCents((lotOwner) => lotOwner === "joint");
  const spouseHalfCents = math.applyRationalRate(jointCents, 1n, 2n);
  const ownCents = lotGainCents((lotOwner) => lotOwner === owner);
  return Math.max(
    0,
    math.line(
      owner === "spouse"
        ? sumSafeCents([ownCents, spouseHalfCents])
        : sumSafeCents([ownCents, jointCents, -spouseHalfCents, unassignedCents]),
    ),
  );
}

export function paIncomeClasses(input: TaxReturnInput, federal: StateFederalContext, muni: StateMuniInterestSummary, math: LineMath) {
  const params = taxParamsFor(input.taxYear, input.filingStatus, input.qualifyingSurvivingSpouse === true);
  const includesSpouse = params.includesSpouseWages;
  const imported = summarizeNecAndMisc(input, params, math);
  const eachOwner = (positiveCents: (owner: Owner) => number) => sumSafeCents([positiveCents("primary"), positiveCents("spouse")]);
  const k1sOf = (owner: Owner) =>
    (input.k1s ?? []).filter((k1) => (includesSpouse && k1.owner === "spouse" ? "spouse" : "primary") === owner);
  const businessProfit = (owner: Owner) => (owner === "primary" ? imported.primarySeProfitCents : imported.spouseSeProfitCents);
  const scalarScheduleECents = sumSafeCents([input.scheduleEOrdinaryIncomeCents, imported.miscScheduleECents]);
  const { rentalNetCents } = structuredScheduleEStateAmounts(input, math);
  const wagerCostsCents = math.line(input.scheduleA?.gamblingLossesCents ?? 0);
  return {
    compensationCents: input.w2s.length > 0 ? math.line(sumSafeCents(input.w2s.map(paW2CompensationCents))) : federal.wagesCents,
    taxableInterestCents: math.line(sumSafeCents([...input.form1099Ints.map((form) => form.box1InterestCents), muni.taxableIntCents])),
    dividendCents: sumSafeCents([
      taxableAfter(sumSafeCents([federal.ordinaryDividendsCents, muni.taxableDivCents]), math.line(federal.usTreasuryDividendCents)),
      math.line(sumSafeCents(input.form1099Divs.map((form) => form.box2aCapitalGainDistCents))),
    ]),
    businessCents: eachOwner((owner) =>
      Math.max(
        0,
        sumSafeCents([businessProfit(owner), federal.farmProfit?.owner === owner ? federal.farmProfit.line34NetFarmProfitCents : 0]),
      ),
    ),
    gainCents: eachOwner((owner) => propertyGainCents(input, owner, includesSpouse, math)),
    rentalIncomeOrLossCents: math.line(sumSafeCents([scalarScheduleECents, rentalNetCents])),
    scheduleECents: math.line(
      sumSafeCents([
        Math.max(0, scalarScheduleECents),
        eachOwner((owner) => {
          const amounts = structuredScheduleEStateAmounts({ ...input, k1s: k1sOf(owner) }, math);
          return Math.max(0, sumSafeCents([amounts.k1PartnershipCents, amounts.k1SCorpCents]));
        }),
        Math.max(0, rentalNetCents),
      ]),
    ),
    otherCents: sumSafeCents([Math.max(0, imported.otherIncomeCents), taxableAfter(federal.gamblingWinningsCents ?? 0, wagerCostsCents)]),
  };
}

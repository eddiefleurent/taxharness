import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { form1116GrossIncome } from "../../src/tax/form-1116-gross-income.ts";

const BOXES = [{ covered: true }, { covered: false }, { covered: true, reportedOn1099B: false }];

const lot = ({ term, box, proceeds, basis, adjustment }) => ({
  term,
  ...BOXES[box],
  source: "1099-b",
  proceedsCents: proceeds,
  costBasisCents: basis,
  washSaleDisallowedCents: 0,
  ...(adjustment !== 0 && { adjustmentCents: adjustment, adjustmentCode: "O" }),
});

const k1Row = (k1) => ({
  passiveIncomeCents: k1.passive,
  passiveLossCents: k1.passiveLoss,
  nonpassiveIncomeCents: k1.nonpassive,
  nonpassiveLossCents: k1.nonpassiveLoss,
  ...(k1.section1231 !== 0 && { passiveSection1231GainCents: k1.section1231 }),
});

const k1Detail = ({ detail, capital }) => ({
  ordinaryBusinessCents: detail.ordinary,
  netRentalRealEstateCents: detail.rental,
  otherNetRentalCents: detail.otherRental,
  otherIncomeLossCents: detail.other,
  guaranteedPaymentsCents: detail.guaranteed,
  netShortTermCapitalGainCents: capital.short.reported,
  netLongTermCapitalGainCents: capital.long.reported,
  netSection1231GainCents: capital.section1231.reported,
});

const k1Routing = ({ capital }) => ({
  shortTermCents: capital.short.allowed,
  longTermCents: capital.long.allowed,
  section1231Cents: capital.section1231.allowed,
});

function taxReturn(c) {
  const { k1s, activities, reported } = c;
  const parsed = TaxReturnInputSchema.parse({
    taxYear: 2025,
    filingStatus: c.joint ? "mfj" : "mfs",
    roundingMode: c.mode,
    ...(c.businesses.length > 0 && {
      scheduleCBusinesses: c.businesses.map((shop, index) => ({
        id: `shop-${index}`,
        owner: shop.owner,
        grossReceiptsCents: shop.sales,
        returnsAndAllowancesCents: shop.returns,
        costOfGoodsSoldCents: shop.goods,
        otherIncomeCents: shop.other,
        suppliesCents: shop.expenses,
      })),
      form1099Necs: c.businesses.flatMap((shop, index) =>
        (shop.linked ?? []).map(([cents, owner, target], slip) => ({
          id: `nec-${index}-${slip}`,
          payer: "Client",
          owner,
          box1NonemployeeCompensationCents: cents,
          scheduleCBusinessId: target ?? `shop-${index}`,
        })),
      ),
    }),
    ...(c.properties.length > 0 && {
      scheduleEProperties: c.properties.map((home) => ({
        rentsReceivedCents: home.rents,
        royaltiesReceivedCents: home.royalties,
        suppliesCents: home.expenses,
      })),
    }),
  });
  return {
    ...parsed,
    scheduleCOwner: c.manualOwner,
    scheduleCNetProfitCents: c.owners.primary.manual,
    spouseScheduleCNetProfitCents: c.owners.spouse.manual,
    scheduleEOrdinaryIncomeCents: c.manualRental,
    ...(activities.length > 0 && { passiveActivities: activities.map((currentIncomeOrLossCents) => ({ currentIncomeOrLossCents })) }),
    ...(k1s.length > 0 && { k1s: k1s.map(k1Row) }),
    priorShortTermLossCarryforwardCents: c.carryover.short,
    priorLongTermLossCarryforwardCents: c.carryover.long,
    k1ShortTermCapitalGainCents: reported.k1Capital.short,
    k1LongTermCapitalGainCents: reported.k1Capital.long,
    form4797Section1231GainCents: reported.k1Capital.section1231,
  };
}

function incomeSources({ reported, wells, farm, futures, casualty, specialLosses, ...c }) {
  const { primary, spouse } = reported.owners;
  const [shortProceeds, shortBasis, shortAdjustments] = reported.columns.short;
  const [longProceeds, longBasis, longAdjustments] = reported.columns.long;
  const properties = wells.map(({ kind, gross }) => ({
    propertyName: kind,
    source: kind === "reported" ? "schedule_e" : "standalone",
    isWorkingInterest: kind === "working" || kind === "passive",
    nonpassiveWorkingInterest: kind === "working",
    grossIncomeCents: gross,
  }));
  return {
    scheduleCNetProfitCents: reported.scheduleCNetProfitCents,
    necMisc: {
      primaryScalarSeProfitCents: primary.profitCents,
      spouseScalarSeProfitCents: spouse.profitCents,
      primaryExpensesCents: primary.expensesCents,
      spouseExpensesCents: spouse.expensesCents,
      miscRentsCents: c.miscRents,
      miscRoyaltiesCents: c.miscRoyalties,
    },
    ...(wells.length > 0 && { oilGasBreaks: { properties } }),
    standalonePassiveOilGasWorkingInterests: properties.filter(({ propertyName }) => propertyName === "passive"),
    ...(farm && { scheduleF: { line33TotalExpensesCents: farm.expenses } }),
    scheduleDLots: c.lots.map(lot),
    scheduleD: {
      combinedCapitalGainLossCents: reported.combinedCapitalGainLossCents,
      allowableCapitalGainLossCents: reported.allowableCapitalGainLossCents,
      shortTermProceedsCents: shortProceeds,
      shortTermBasisCents: shortBasis,
      shortTermAdjustmentsCents: shortAdjustments,
      longTermProceedsCents: longProceeds,
      longTermBasisCents: longBasis,
      longTermAdjustmentsCents: longAdjustments,
    },
    ...(futures && {
      form6781: {
        line2TotalGainCents: futures.gains,
        line4Form1099BAdjustmentsCents: futures.adjustments,
        line7NetGainLossCents: futures.gains - futures.losses + futures.adjustments,
      },
    }),
    ...(c.smallBusinessStockLoss > 0 && { section1244: { totalQualifiedLossCents: c.smallBusinessStockLoss } }),
    ...(specialLosses.some((cents) => cents > 0) && {
      capitalLossSpecial: { scheduleDShortTermLossCents: -specialLosses[0], scheduleDLongTermLossCents: -specialLosses[1] },
    }),
    ...(casualty && {
      form4684: {
        line13TotalPersonalGainsCents: casualty.personalGains,
        line15NetPersonalGainCents: casualty.personalGains - casualty.personalLosses,
        sectionBTotalGainsCents: casualty.businessGains,
        sectionBLine31NetShortTermCents: 11_000,
        sectionBLine38aNetLongTermBusinessCents: 22_000,
        sectionBLine39LongTermNetGainCents: casualty.businessGains - casualty.businessLosses - 33_000,
      },
    }),
    ...(c.tradingEntries.length > 0 && { traderMtm: { entries: c.tradingEntries.map((ordinaryGainLossCents) => ({ ordinaryGainLossCents })) } }),
  };
}

export function run(c) {
  const detailed = c.k1s.filter((k1) => k1.detail !== null);
  const adjusted = {
    totalIncomeCents: c.reported.totalIncomeCents,
    scheduleEOrdinaryIncomeCents: c.reported.scheduleEOrdinaryIncomeCents,
    ...(c.operatingLoss > 0 && { nolCarryforward: { schedule1Line8aCents: -c.operatingLoss } }),
    form461: { schedule1Line8pCents: c.excessBusinessLoss },
  };
  const expansion = { details: detailed.map(k1Detail), routings: detailed.map(k1Routing), legacyOffset: c.k1s.length - detailed.length };
  const { grossIncomeCents, businessDeductionsCents, netOnlySources } = form1116GrossIncome(
    taxReturn(c),
    c.joint,
    makeLineMath(c.mode),
    incomeSources(c),
    adjusted,
    ...(detailed.length > 0 ? [expansion] : []),
  );
  return {
    grossIncomeCents,
    businessDeductionsCents,
    scheduleC: netOnlySources.includes("Schedule C net profit"),
    scheduleE: netOnlySources.includes("Schedule E net income"),
    scheduleK1: netOnlySources.includes("Schedule K-1 income"),
  };
}

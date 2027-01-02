import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateSelfEmploymentTax } from "../../src/tax/core/self-employment.ts";
import { k1PtpIncomeCents, k1QbiWarnings, qbiInputWithK1Trades } from "../../src/tax/k1-qbi.ts";
import { k1SeEarnings, k1SeSources, profitsWithK1Se } from "../../src/tax/k1-self-employment.ts";
import { k1TierRows } from "../../src/tax/schedule-k1.ts";
import { expandScheduleK1s } from "../../src/tax/schedule-k1-routing.ts";

const CATEGORIES = [
  "ordinaryBusiness", "netRentalRealEstate", "otherNetRental", "netCapital", "netSection1231", "other",
  "section179", "charitable", "investmentInterest", "section59e", "otherDeductions", "foreignTaxes",
];

const LEDGERS = ["sCorpBases", "partnershipBases"];

function k1Detail(k, form) {
  return {
    id: "k", entityName: "E", form, ...(k.ein && { ein: k.ein }), materialParticipation: Boolean(k.material),
    owner: k.owner ?? "primary", limitedPartner: Boolean(k.limited), guaranteedPaymentsServicesCents: k.gpS ?? 0,
    guaranteedPaymentsCapitalCents: k.gpC ?? 0,
    ordinaryBusinessCents: k.ordinary ?? 0, netRentalRealEstateCents: k.rental ?? 0, otherNetRentalCents: k.otherRental ?? 0,
    guaranteedPaymentsCents: k.gp ?? 0, interestCents: k.interest ?? 0, ordinaryDividendsCents: k.divs ?? 0,
    qualifiedDividendsCents: k.qualified ?? 0, royaltiesCents: k.royalties ?? 0, netShortTermCapitalGainCents: k.st ?? 0,
    netLongTermCapitalGainCents: k.lt ?? 0, netSection1231GainCents: k.s1231 ?? 0, otherIncomeLossCents: k.other ?? 0,
    section179Cents: k.s179 ?? 0, otherDeductionsCents: k.otherDed ?? 0, selfEmploymentEarningsCents: k.se ?? 0,
    foreignTaxesPaidCents: k.foreign ?? 0, amtAdjustmentCents: k.amt ?? 0, taxExemptIncomeCents: k.taxExempt ?? 0,
    nondeductibleExpensesCents: k.nonded ?? 0, distributionsCents: k.dist ?? 0, qbiIncomeCents: k.qbi ?? 0,
    qbiW2WagesCents: k.w2 ?? 0, qbiUbiaCents: k.ubia ?? 0, priorSuspendedPassiveLossCents: 0, disposedInFull: false,
    charitableCashCents: k.char ?? 0, investmentInterestCents: k.inv ?? 0, qbiIsSstb: Boolean(k.sstb),
    qbiReitDividendsCents: k.reit ?? 0, qbiPtpIncomeCents: k.ptp ?? 0,
  };
}

function basisLosses(b) {
  return {
    ...(b.carryPref && { section59e: { currentCents: 0, carryoverCents: b.carryPref } }),
    ...(b.carryOrd && { ordinaryBusiness: { currentCents: 0, carryoverCents: b.carryOrd } }),
    ...(b.carryCap && { netCapital: { currentCents: 0, carryoverCents: b.carryCap } }),
  };
}

function scheduleK1(c) {
  const link = c.unlinked ? "other" : "k";
  const b = c.basis;
  const draft = {
    taxYear: 2025, filingStatus: "single", realEstateProfessional: Boolean(c.rePro), scheduleK1s: [k1Detail(c.k1, c.form)],
    form4797Section1231GainCents: c.f4797 ?? 0,
    ...(b && c.form === "1120S" && {
      sCorpBases: [{ id: "b", entityName: "E", k1Id: link, beginningStockBasisCents: b.begin, distributionsCents: b.dist ?? 0,
        nondeductibleExpensesCents: b.nonded ?? 0, losses: basisLosses(b) }],
    }),
    ...(b && c.form !== "1120S" && {
      partnershipBases: [{ id: "b", entityName: "E", k1Id: link, beginningBasisCents: b.begin, distributionsCents: b.dist ?? 0,
        nondeductibleExpensesCents: b.nonded ?? 0, losses: basisLosses(b) }],
    }),
    ...(c.atRisk && {
      atRiskActivities: [{ id: "a", activityName: "E", k1Id: "k", priorYearNondeductibleCents: c.atRisk.priorNonded ?? 0,
        otherDeductionsCents: c.atRisk.deductions ?? 0,
        ordinaryIncomeCents: c.atRisk.ordinary ?? 0, dispositionGainLossCents: c.atRisk.disposition ?? 0,
        ...(c.atRisk.priorCarryovers && {
          priorYearCarryovers: {
            capitalCents: c.atRisk.priorCarryovers.capital ?? 0,
            section1231Cents: c.atRisk.priorCarryovers.section1231 ?? 0,
            ordinaryCents: c.atRisk.priorCarryovers.ordinary ?? 0,
            taxPreferenceCents: c.atRisk.priorCarryovers.taxPreference ?? 0,
          },
        }),
        beginningAtRiskCents: c.atRisk.begin ?? 0, increasesCents: c.atRisk.inc ?? 0, decreasesCents: c.atRisk.dec ?? 0,
        priorLossesAllowedCents: c.atRisk.priorAllowed ?? 0, priorRecaptureCents: c.atRisk.priorRecapture ?? 0 }],
    }),
  };
  const input = TaxReturnInputSchema.parse(draft);
  const out = expandScheduleK1s(input);
  const tiers = k1TierRows(input.scheduleK1s, {
    sCorpBases: [...(input.sCorpBases ?? [])],
    partnershipBases: [...(input.partnershipBases ?? [])],
    atRiskActivities: [...(input.atRiskActivities ?? [])],
  });
  const row = out.rows[0];
  const pick = (field) => CATEGORIES.map((cat) => row.categories.find((x) => x.category === cat)[field]);
  const legacy = out.input.k1s[out.input.k1s.length - 1];
  const div = out.input.form1099Divs[0];
  return {
    gross: pick("grossCents"), afterBasis: pick("afterBasisCents"), afterAtRisk: pick("afterAtRiskCents"), priorUsed: row.priorAtRiskUsedCents,
    directAfterAtRisk: CATEGORIES.map((cat) => tiers.rows[0].categories.find((x) => x.category === cat).afterAtRiskCents),
    legacy: [legacy.passiveIncomeCents, legacy.passiveLossCents, legacy.nonpassiveIncomeCents, legacy.nonpassiveLossCents, legacy.section179Cents],
    capital: [out.input.k1ShortTermCapitalGainCents, out.input.k1LongTermCapitalGainCents, out.input.form4797Section1231GainCents],
    interest: out.input.form1099Ints.map((f) => f.box1InterestCents),
    dividends: div
      ? [div.box1aOrdinaryDividendsCents, div.box1bQualifiedDividendsCents, div.box7ForeignTaxPaidCents, div.section199aDividendsCents]
      : [],
    royalties: out.input.form1099Miscs.flatMap((f) => [f.box2RoyaltiesCents, f.owner]),
    deductions: [out.input.scheduleA?.charitableCashCents ?? null, out.input.investmentInterestExpenseCents ?? null],
    qbi: legacy.qbi ? [legacy.qbi.trade, legacy.qbi.qbiCents, legacy.qbi.ptpCents, legacy.qbi.isSstb, legacy.qbi.materialParticipation] : null,
    amt: out.input.amtPreferences
      ? ["depreciationAdjustmentCents", "passiveActivitiesAdjustmentCents", "lossLimitationsAdjustmentCents", "depletionPreferenceCents",
          "intangibleDrillingCostsCents", "otherAdjustmentsCents", "taxRefundAdjustmentCents"].map((f) => out.input.amtPreferences[f])
      : [],
    unreviewed: [legacy.foreignPartnership, legacy.basisComputationRequired, legacy.someNotAtRisk],
    entity: [legacy.entityType, legacy.ein ?? null],
    se: [legacy.selfEmploymentEarningsCents, legacy.owner],
    passive1231: legacy.passiveSection1231GainCents ?? null,
    nonpassive1231: legacy.nonpassiveSection1231GainCents ?? null,
    nonpassive1231Loss: legacy.nonpassiveSection1231LossCents ?? null,
    tracked: [row.basisTracked, row.atRiskTracked],
    offset: out.legacyOffset,
    merged: [
      Array.isArray(out.input.sCorpBases), out.input.sCorpBases?.[0]?.distributionsCents ?? null,
      Array.isArray(out.input.partnershipBases), out.input.partnershipBases?.[0]?.distributionsCents ?? null,
      Array.isArray(out.input.atRiskActivities), out.input.atRiskActivities?.[0]?.ordinaryIncomeCents ?? null,
    ],
    carryovers: LEDGERS.flatMap((ledger) => out.input[ledger] ?? []).map(({ losses }) => CATEGORIES.map((cat) => losses[cat]?.carryoverCents ?? null)),
    warnings: out.warnings.map((w) => w.code),
  };
}

function w2(id, owner, box3) {
  return { id, employer: "E", owner, box1WagesCents: 0, box2FedWithheldCents: 0, box3SsWagesCents: box3, box12: [] };
}

function k1SelfEmployment(c) {
  const params = taxParamsFor(c.year, c.status);
  const math = makeLineMath(c.mode);
  const legacy = c.k1s.map((k) => ({
    ...(!k.bareOwner && { owner: k.owner ?? "primary" }),
    ...(!k.bare && { selfEmploymentEarningsCents: k.se }),
  }));
  const earnings = k1SeEarnings(legacy, params.includesSpouseWages, math.line);
  const [primary, spouse] = profitsWithK1Se(earnings, c.pOther, c.sOther);
  const input = { w2s: [w2("p", "primary", c.pBox3), w2("s", "spouse", c.sBox3)] };
  const se = calculateSelfEmploymentTax(input, params, primary + (c.pExtraSe ?? 0), spouse, math);
  const out = k1SeSources(se, earnings, {
    primarySeProfitCents: c.pOther, spouseSeProfitCents: c.sOther, primaryFarmProfitCents: 0, spouseFarmProfitCents: 0,
  });
  return {
    earnings: [out.primaryK1SeEarningsCents, out.spouseK1SeEarningsCents],
    positiveEarnings: [out.primaryK1PositiveSeEarningsCents, out.spouseK1PositiveSeEarningsCents],
    seTax: se.seTaxCents, halfSe: se.deductibleHalfSeTaxCents,
    k1Half: out.k1DeductibleHalfSeTaxCents,
    primaryK1Half: out.primaryK1DeductibleHalfSeTaxCents,
    spouseK1Half: out.spouseK1DeductibleHalfSeTaxCents,
  };
}

function k1Qbi(c) {
  const k1s = c.k1s.map((k) => ({
    ...(k.id !== undefined && { id: k.id }), entityName: "E", entityType: "P", foreignPartnership: false, basisComputationRequired: false,
    ...(k.owner !== undefined && { owner: k.owner }),
    someNotAtRisk: false, passiveIncomeCents: 0, passiveLossCents: 0, nonpassiveIncomeCents: 0, nonpassiveLossCents: 0,
    section179Cents: 0, qbiW2WagesCents: k.w2 ?? 0, qbiUbiaCents: k.ubia ?? 0, priorSuspendedLossCents: 0, disposedInFull: false,
    ...(k.se !== undefined && { selfEmploymentEarningsCents: k.se }),
    ...(k.qbi && {
      qbi: { trade: k.qbi.trade, qbiCents: k.qbi.qbiCents, ptpCents: k.qbi.ptp, isSstb: k.qbi.sstb, materialParticipation: k.qbi.material },
    }),
  }));
  const userTrades = (c.userTrades ?? []).map((id) => ({
    id, qbiCents: 0, w2WagesCents: 0, ubiaCents: 0, isSstb: false, materialParticipation: false,
  }));
  const input = {
    k1s, qbiW2WagesCents: c.input.w2, qbiUbiaCents: c.input.ubia, qbiIsSstb: c.input.sstb, qbiMaterialParticipation: c.input.material,
    ...(userTrades.length > 0 && { qbiTrades: userTrades }),
  };
  const sources = {
    scheduleCNetProfitCents: c.sources.c, scheduleFNetProfitCents: c.sources.f, hasScheduleCActivity: c.sources.active,
    businessW2WagesCents: c.sources.w2, businessUbiaCents: c.sources.ubia,
  };
  const activities = c.activities.map((a) => ({
    sourceKind: a.kind ?? "k1", sourceIndex: a.index, priorSuspendedLossCents: a.prior ?? 0, disallowedCarryforwardOutCents: a.disallowed ?? 0,
  }));
  const out = qbiInputWithK1Trades(input, sources, {
    activities,
    primaryK1HalfSeTaxCents: c.primaryHalfSe ?? c.halfSe,
    spouseK1HalfSeTaxCents: c.spouseHalfSe ?? 0,
  });
  const changed = out !== input;
  return {
    trades: changed
      ? out.qbiTrades.map((t) => [
          t.name ?? null, t.id ?? null, t.qbiCents, t.w2WagesCents, t.ubiaCents, t.isSstb, t.materialParticipation,
          t.sharesSeDeductions ?? null, t.sharesHalfSeTax ?? null, t.seOwner ?? null,
        ])
      : null,
    ptp: k1PtpIncomeCents(k1s),
    warnings: k1QbiWarnings(k1s, c.reit, c.ebl).map((w) => w.code),
  };
}

export function runScheduleK1(extraForms) {
  return {
    scheduleK1: (extraForms.scheduleK1 ?? []).map(scheduleK1),
    k1SelfEmployment: (extraForms.k1SelfEmployment ?? []).map(k1SelfEmployment),
    k1Qbi: (extraForms.k1Qbi ?? []).map(k1Qbi),
  };
}

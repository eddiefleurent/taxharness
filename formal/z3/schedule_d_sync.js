import { buildCapitalLotContext } from "../../src/tax/capital-lot-context.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  applyCapitalLossCarryforward,
  attachWashSaleChains,
  calculateScheduleD,
  scheduleDReturnInput,
  section1231OrdinaryLossCents,
} from "../../src/tax/schedule-d.ts";

const partnership = (p, index) => ({
  id: `p-${index}`,
  entityName: "P",
  beginningBasisCents: p.begin,
  contributionsCents: p.contrib,
  liabilityIncreaseCents: p.liabUp,
  liabilityDecreaseCents: p.liabDown,
  incomeCents: p.income,
  distributionsCents: p.dist,
  nondeductibleExpensesCents: p.nonded,
  losses: {},
  interestHeldOverOneYear: p.long ?? true,
});

const sCorp = (s, index) => ({
  id: `s-${index}`,
  entityName: "S",
  beginningStockBasisCents: s.begin,
  distributionsCents: s.dist,
  stockHeldOverOneYear: s.long ?? true,
  loans: s.loans.map((loan, n) => ({
    id: `loan-${n}`,
    kind: loan.kind,
    beginningBalanceCents: loan.balance,
    additionalLoansCents: loan.add,
    repaymentCents: loan.repay,
    beginningDebtBasisCents: loan.basis,
    heldOverOneYear: loan.heldOverOneYear,
  })),
});

function summary(c) {
  const input = TaxReturnInputSchema.parse({
    taxYear: c.year,
    filingStatus: c.status,
    capitalLots: c.lots.map((lot, index) => ({ id: `lot-${index}`, broker: "Broker", description: "Lot", ...lot })),
    k1ShortTermCapitalGainCents: c.k1[0],
    k1LongTermCapitalGainCents: c.k1[1],
    priorShortTermLossCarryforwardCents: c.carryovers[0],
    priorLongTermLossCarryforwardCents: c.carryovers[1],
    form4797Section1231GainCents: c.form4797,
    priorNonrecapturedSection1231LossCents: c.prior1231,
    partnershipBases: c.partnerships.map(partnership),
    sCorpBases: c.sCorps.map(sCorp),
  });
  const math = makeLineMath(c.mode);
  const [homeShort, homeLong] = c.homeSale ?? [];
  const scheduleD = calculateScheduleD(input, taxParamsFor(c.year, c.status), c.distributions, math, homeShort, homeLong, c.extras);
  applyCapitalLossCarryforward(scheduleD, c.taxable);
  return { summary: scheduleD, ordinaryCents: section1231OrdinaryLossCents(input, math, c.extras?.form4684Section1231GainCents) };
}

function owners(c) {
  const source = {
    ...TaxReturnInputSchema.parse({ taxYear: 2025, filingStatus: "single" }),
    w2s: [{ owner: "primary" }, { owner: "spouse" }],
    capitalLots: c.lots,
    capitalAcquisitions: c.buys,
    carryoverLedger: c.roll,
  };
  const context = c.context ? buildCapitalLotContext(c.lots, c.buys) : undefined;
  const { input, chain, rawChain, lotContext } = scheduleDReturnInput(source, c.joint, context);
  const scheduleD = {};
  attachWashSaleChains(scheduleD, chain);
  return {
    lots: input.capitalLots,
    wages: input.w2s.map((w2) => w2.owner),
    raw: rawChain.links,
    chains: "washSaleChains" in scheduleD ? scheduleD.washSaleChains : null,
    rollover: "washSaleRollover" in scheduleD ? scheduleD.washSaleRollover.appliedBasisAdjustmentCents : null,
    contextReused: lotContext === context,
  };
}

const KINDS = { summary, owners };

export const run = (c) => KINDS[c.kind](c);

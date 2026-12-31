import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { expectDefined } from "../../src/tax/core/money.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import { calculateFederalIncomeSources } from "../../src/tax/federal-income-sources.ts";
import { calculateCoordinatedAdjustedIncome, iterateSeHealthPtc } from "../../src/tax/se-health-ptc-iteration.ts";

const READ_BUDGET = 1_000;
const HEALTH_LINES = [
  "premiumsPaidCents",
  "eligiblePremiumsCents",
  "earnedIncomeLimitCents",
  "deductionCents",
  "nonLtcDeductionCents",
  "ltcDeductionCents",
  "excessPremiumsForScheduleACents",
];

const CREDITS = {
  steady: (c) => () => c.credit,
  swing: (c) => (deduction) => (deduction > c.at ? c.above : c.below),
  shrink: (c) => (deduction) => c.base + Math.floor((deduction + 5) / 10),
  slide: (c) => (deduction) => {
    const last = Math.min(c.limit, c.premiums) - 24 * c.step;
    return c.premiums + c.step - deduction + (deduction <= last ? c.jump : 0);
  },
};

function trialDeductions(c) {
  return iterateSeHealthPtc({ specifiedPremiumsCents: c.premiums, limitCents: c.limit, ptcForDeductionCents: CREDITS[c.shape](c) });
}

function marketplaceForm(c) {
  const { form8962, sharedBps, newlyMarried } = c;
  return {
    ...form8962,
    ...(sharedBps && {
      sharedPolicyAllocations: form8962.months.map((_, index) => ({ month: index + 1, taxpayerAllocationBps: sharedBps })),
    }),
    ...(newlyMarried && { alternativeMarriageYear: { marriageMonth: 6, taxpayerPreMarriageFamilySize: 1, spousePreMarriageFamilySize: 1 } }),
  };
}

function withReadBudget(input) {
  const { form8962 } = input;
  let reads = 0;
  return Object.defineProperty({ ...input }, "form8962", {
    enumerable: true,
    get() {
      reads += 1;
      return expectDefined(reads > READ_BUDGET ? undefined : form8962);
    },
  });
}

function taxReturn(c) {
  const parsed = TaxReturnInputSchema.parse({
    taxYear: c.taxYear,
    filingStatus: c.status,
    roundingMode: c.mode,
    state: "none",
    scheduleCNetProfitCents: c.profit,
    additionalIncomeCents: c.interest,
    primaryClaimable: c.claimedByOther === true,
    ...(c.sep > 0 && { seRetirement: { planType: "sep_ira", owner: "primary", employerContributionCents: c.sep } }),
    ...(c.health && { seHealthInsurance: { owner: "primary", ...c.health } }),
    ...(c.form8962 && { form8962: marketplaceForm(c) }),
    ...(c.carryover && {
      itemizedDeductionsCents: c.carryover.itemized,
      ...(c.carryover.medical > 0 && { scheduleA: { medicalExpensesCents: c.carryover.medical } }),
      nolCarryforward: { pre2018CarryforwardCents: c.carryover.loss, post2017CarryforwardCents: 0 },
    }),
  });
  return c.form8962 ? withReadBudget(c.noMonthRows ? { ...parsed, form8962: { ...parsed.form8962, months: [] } } : parsed) : parsed;
}

function healthLines(health, sloped) {
  const shown = Object.fromEntries(HEALTH_LINES.flatMap((key) => (health[key] === undefined ? [] : [[key, health[key]]])));
  if (!health.ptcCoordination) return { ...shown, ptcCoordination: null };
  const { iterations, ...coordination } = health.ptcCoordination;
  return { ...shown, ptcCoordination: iterations === undefined || sloped ? coordination : { ...coordination, iterations } };
}

export function run(c) {
  if (c.shape) return trialDeductions(c);
  const input = taxReturn(c);
  const params = taxParamsFor(c.taxYear, c.status);
  const math = makeLineMath(c.mode);
  const sources = calculateFederalIncomeSources(input, params, math);
  const { agiCents, seHealthInsurance } = calculateCoordinatedAdjustedIncome(input, params, math, 0, sources);
  return { agiCents, health: seHealthInsurance ? healthLines(seHealthInsurance, c.sloped) : null };
}

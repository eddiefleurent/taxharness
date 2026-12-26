import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import {
  amtCategoryIncome,
  buildBasketQdcgInputs,
  calculateForm1116PassiveCredit,
  categoryIncome,
  computePassiveBasket,
  directForeignTaxCreditCapCents,
  foreignTaxCreditAllowance,
  foreignTaxCreditAllowanceForParams,
  generalCategoryIncome,
  line3eWorldwideGrossIncomeCents,
  line18TaxableIncomeCents,
  totalForeignPassiveIncomeCents,
  totalForeignQdcgCents,
} from "../../src/tax/foreign-tax-credit.ts";

const BASKETS = ["passive", "general", "foreignBranch", "section951a"];

const brackets = ([zeroTop, fifteenTop]) => [
  { upToCents: zeroTop, rate: 0 },
  { upToCents: fifteenTop, rate: 0.15 },
  { upToCents: Number.POSITIVE_INFINITY, rate: 0.2 },
];

const taxInput = (c) => ({
  taxYear: c.year,
  filingStatus: c.status,
  qualifyingSurvivingSpouse: c.survivingSpouse,
  form1099Divs: [],
  form1099Ints: [],
  ...c.input,
});

function creditContext({ ltcgEdges, ...ctx }) {
  return { ...ctx, ...(ltcgEdges && { ltcgBrackets: brackets(ltcgEdges) }) };
}

const paramsOf = (c) => (c.withoutParams ? undefined : taxParamsFor(c.year, c.status, c.survivingSpouse));

function evalAllowance(c) {
  return {
    cap: directForeignTaxCreditCapCents(c.status),
    byStatus: foreignTaxCreditAllowance(c.paid, c.status),
    byParams: foreignTaxCreditAllowanceForParams(c.paid, taxParamsFor(c.year, c.status, c.survivingSpouse)),
  };
}

function evalSources(c) {
  return { passive: totalForeignPassiveIncomeCents(taxInput(c)) ?? null, gains: totalForeignQdcgCents(taxInput(c)) ?? null };
}

function evalLimitation(c) {
  const { qdcg, ...inputs } = c.inputs;
  const { ltcgEdges, ...facts } = qdcg ?? {};
  const form = calculateForm1116PassiveCredit(
    { ...inputs, ...(qdcg && { qdcg: { ...facts, ltcgBrackets: brackets(ltcgEdges) } }) },
    makeLineMath(c.mode),
  );
  return { form, amt: amtCategoryIncome(form) };
}

function projectGains(gains) {
  if (!gains) return null;
  const { ltcgBrackets, ...facts } = gains;
  return { ...facts, ltcgEdges: ltcgBrackets.slice(0, 2).map((row) => row.upToCents) };
}

function evalBaskets(c) {
  const [input, ctx] = [taxInput(c), creditContext(c.ctx)];
  return {
    line18: line18TaxableIncomeCents(ctx),
    line3e: line3eWorldwideGrossIncomeCents(ctx),
    general: generalCategoryIncome(input, ctx),
    entered: categoryIncome(input.foreignGeneralIncomeCents, input.foreignGeneralExpensesCents),
    gains: Object.fromEntries(BASKETS.map((basket) => [basket, projectGains(buildBasketQdcgInputs(basket, input, ctx, paramsOf(c)))])),
    form: computePassiveBasket(input, ctx, makeLineMath(c.mode), paramsOf(c), c.passiveIncome, c.vintagePrior ?? undefined),
  };
}

const KINDS = { allowance: evalAllowance, sources: evalSources, limitation: evalLimitation, baskets: evalBaskets };

export const run = (c) => KINDS[c.kind](c);

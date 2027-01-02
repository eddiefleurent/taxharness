import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { ostcDraftRows } from "../../src/tax/states/ostc-drafts.ts";
import {
  applyAggregateOstcGroup,
  buildAggregateOstcCandidate,
  claimingTaxOnIncomeCents,
  formIncomeCents,
  hasOtherStateTaxLiability,
  ostcDenominatorCents,
  prorateCentsByIncome,
  resolveOstcPtetAdjustment,
  stateAdjustedIncomeCents,
  taxOnDoubleTaxedIncomeCents,
  taxOnOverlapCents,
} from "../../src/tax/states/ostc-income-share.ts";
import { OSTC_RULES } from "../../src/tax/states/ostc-rules.ts";
import { computeOtherStateTaxCredits } from "../../src/tax/states/other-state-tax-credit.ts";

const rational = ([num, den]) => ({ num: BigInt(num), den: BigInt(den) });
const optional = (key, value) => (value === undefined ? {} : { [key]: value });
const byState = (map) => Object.fromEntries([...map].sort(([a], [b]) => (a < b ? -1 : 1)));
const explicitCredit = (spec = {}) => ({
  ...optional("otherState", spec.otherState),
  ...optional("doubleTaxedIncomeCents", spec.double),
  ...optional("actualOtherStateTaxPaidCents", spec.paid),
  ...optional("entityLevelPtetPaidCents", spec.entity),
});

function draftRow(d) {
  const entry = {
    state: d.state,
    residency: d.residency,
    ...explicitCredit(d),
    ...optional("stateSourceIncomeCents", d.source),
    ...optional("apportionmentRatio", d.enteredRatio),
    ...optional("otherStateCredits", d.credits?.map(explicitCredit)),
  };
  return {
    entry,
    ratio: rational(d.ratio),
    state: { code: d.state, status: d.status ?? "calculated" },
    taxableIncomeCents: d.taxable,
    stateIncomeCents: d.income,
    apportionedTaxBeforeCreditsCents: d.tax,
    ...optional("ostcIncomeBaseCents", d.base),
    ...optional("worldwideIncomeCents", d.worldwide),
    ...optional("hasFormIncomeBase", d.formBase),
    ...optional("enteredShareIncomeCents", d.enteredShare),
    ...optional("ostcFlatBaseByClaimant", d.flatBase),
    ...optional("taxPaidCents", d.taxPaid),
    ...optional("ostcPtetExclusionCents", d.ptetExclusion),
    ...optional("ostcPreExclusionRatio", d.preExclusionRatio && rational(d.preExclusionRatio)),
    ...optional("ostcPreExclusionSourceIncomeCents", d.preExclusionSource),
    ...optional("nc", d.treasury === undefined ? undefined : { usTreasuryDeductionCents: d.treasury }),
    ...optional("reciprocity", d.exempt === undefined ? undefined : { exempt: d.exempt }),
    ...optional("otherStateIncomeTaxCents", d.ownForm && ((income, state) => income * d.ownForm.perCent + (d.ownForm.flat[state] ?? 0))),
    ...optional(
      "otherStatesIncomeTaxCents",
      d.group && ((entries) => entries.reduce((sum, item) => sum + item.incomeCents * d.group.perCent + (d.group.flat[item.otherState] ?? 0), 0)),
    ),
  };
}

function returnInput(c) {
  return {
    taxYear: c.year ?? 2025,
    filingStatus: c.filingStatus ?? "single",
    ...optional("qualifyingSurvivingSpouse", c.qss),
    roundingMode: c.mode,
    w2s: (c.w2s ?? []).map(([state, box1WagesCents, owner, box12]) => ({
      owner: owner ?? "primary",
      state,
      box1WagesCents,
      ...optional(
        "box12",
        box12?.map(([code, amountCents]) => ({ code, amountCents })),
      ),
    })),
    form1099Ints: c.interest ? [{ owner: "primary", box1InterestCents: c.interest, box8TaxExemptInterestCents: 0 }] : [],
    form1099Divs: [],
    form1099Rs: [],
    form1099SAs: [],
    ssa1099s: [],
    form1099Miscs: [],
    form1099Necs: [],
    form1099Ks: [],
    capitalLots: [],
    scheduleCOwner: "primary",
    scheduleCNetProfitCents: 0,
    spouseScheduleCNetProfitCents: 0,
    scheduleEOrdinaryIncomeCents: 0,
    form4797Section1231GainCents: 0,
    k1ShortTermCapitalGainCents: 0,
    k1LongTermCapitalGainCents: 0,
    ...optional(
      "k1s",
      c.elections && [
        {
          owner: "primary",
          ptetElections: c.elections.map(([state, entityPtetPaidCents, ownerCreditCents, excludedPassThroughIncomeCents]) => ({
            state,
            entityPtetPaidCents,
            ownerCreditCents,
            ...optional("excludedPassThroughIncomeCents", excludedPassThroughIncomeCents),
          })),
        },
      ],
    ),
  };
}

const federalContext = (c) => ({
  wagesCents: c.wages ?? 0,
  agiCents: c.agi ?? 0,
  ...optional("socialSecurityTaxableCents", c.socialSecurity),
  ...optional("hsaDeductionCents", c.hsaDeduction),
});

function certifiedRule(c) {
  const rule = c.ruleState === undefined ? undefined : OSTC_RULES[c.ruleState];
  return c.denominator === undefined ? rule : { ...rule, denominator: c.denominator };
}

function candidateFields(candidate) {
  if (candidate === undefined) return null;
  const { otherRow, explicit, ...fields } = candidate;
  return { ...fields, otherState: otherRow.entry.state, otherTaxCents: otherRow.apportionedTaxBeforeCreditsCents, explicit };
}

function warningCodes(warnings) {
  return Object.fromEntries(Object.entries(byState(warnings)).map(([state, list]) => [state, list.map((item) => item.code)]));
}

const SHARE_ROWS = {
  overlap: (c, math) => taxOnOverlapCents(draftRow(c.row), rational(c.overlap), math),
  base: (c, math) => stateAdjustedIncomeCents(draftRow(c.row), federalContext(c), math),
  denominator: (c, math) => ostcDenominatorCents(draftRow(c.row), certifiedRule(c), federalContext(c), math),
  share: (c, math) =>
    taxOnDoubleTaxedIncomeCents(
      draftRow(c.row),
      c.double,
      c.total,
      math,
      c.options && {
        ...optional("scale", c.options.scale && BigInt(c.options.scale)),
        ...optional("minimum", c.options.minimum && rational(c.options.minimum)),
        ...optional("exactBelow", c.options.exactBelow && rational(c.options.exactBelow)),
        ...optional("truncates", c.options.truncates),
      },
    ),
  claiming: (c, math) =>
    claimingTaxOnIncomeCents(draftRow(c.row), c.otherState, c.double, certifiedRule(c), c.year ?? 2025, federalContext(c), math),
  formIncome: (c, math) => formIncomeCents(draftRow(c.row), draftRow(c.other), certifiedRule(c), math, c.eligiblePtet) ?? null,
  prorate: (c, math) => prorateCentsByIncome(c.cents, c.double, c.total, math, c.scale === undefined ? undefined : BigInt(c.scale)),
  liability: (c) => hasOtherStateTaxLiability(draftRow(c.other), c.paid, c.entity),
  ptet: (c, math) => {
    const warnings = new Map();
    const result = resolveOstcPtetAdjustment(c.claimant, draftRow(c.other), returnInput(c), c.entity, math, warnings);
    return { ...result, warnings: warningCodes(warnings) };
  },
  candidate: (c, math) =>
    candidateFields(
      buildAggregateOstcCandidate({
        res: draftRow(c.row),
        nr: draftRow(c.other),
        rule: certifiedRule(c),
        explicit: explicitCredit(c.explicit),
        overlap: rational(c.overlap),
        remOther: new Map(Object.entries(c.remaining)),
        input: returnInput(c),
        federal: federalContext(c),
        math,
      }),
    ),
  group: (c, math) => {
    const remClaim = new Map(Object.entries(c.remainingClaim));
    const remOther = new Map(Object.entries(c.remaining));
    const creditsByState = new Map();
    const candidates = c.candidates.map((item) => ({
      otherRow: draftRow(item.other),
      explicit: explicitCredit(item.explicit),
      explicitTaxPaid: item.explicitTaxPaid,
      eligiblePtetCents: item.eligiblePtet,
      ptetNetAdjustmentCents: item.ptetNet,
      incomeCents: item.income,
      overlapRatio: item.overlapRatio,
      otherTaxOnOverlap: item.otherTax,
      maxOtherCredit: item.cap,
    }));
    applyAggregateOstcGroup({ res: draftRow(c.row), candidates, remClaim, remOther, creditsByState, input: returnInput(c), math });
    return { credits: byState(creditsByState), remainingClaim: byState(remClaim), remaining: byState(remOther) };
  },
};

export function evalStateOstcSharesRow(c) {
  return SHARE_ROWS[c.kind](c, makeLineMath(c.mode));
}

export function evalStateOstcCreditsRow(c) {
  const warnings = new Map();
  const shares = c.wageShares && new Map(Object.entries(c.wageShares).map(([state, share]) => [state, rational(share)]));
  const credits = computeOtherStateTaxCredits(
    c.drafts.map(draftRow),
    returnInput(c),
    federalContext(c),
    makeLineMath(c.mode),
    warnings,
    shares,
  );
  return { credits: byState(credits), warnings: warningCodes(warnings) };
}

export function evalStateOstcDraftsRow(c) {
  const drafts = c.drafts.map((d) => ({
    entry: {
      state: d.state,
      residency: d.residency,
      ...optional("stateSourceIncomeCents", d.source),
      ...optional("apportionmentRatio", d.enteredRatio),
    },
    state: {
      code: d.state,
      ...optional(
        "lines",
        d.lines?.map(([line, amountCents]) => ({ line, label: line, amountCents })),
      ),
    },
    ostcEligibleTaxCents: d.eligible,
    ...optional("worldwideIncomeCents", d.worldwide),
    ...optional("reciprocity", d.exempt === undefined ? undefined : { exempt: d.exempt }),
    ...optional("stateModule", d.delta === undefined ? undefined : { adjustAfterOtherStateCredit: () => ({ deltaCents: d.delta }) }),
  }));
  return ostcDraftRows(drafts, returnInput(c), makeLineMath(c.mode), federalContext(c)).map((row) => ({
    state: row.entry.state,
    apportionedTaxBeforeCreditsCents: row.apportionedTaxBeforeCreditsCents,
    taxPaidCents: row.taxPaidCents,
    ...optional("ostcPtetExclusionCents", row.ostcPtetExclusionCents),
    ...optional("ostcPreExclusionRatio", row.ostcPreExclusionRatio && [Number(row.ostcPreExclusionRatio.num), Number(row.ostcPreExclusionRatio.den)]),
    ...optional("ostcPreExclusionSourceIncomeCents", row.ostcPreExclusionSourceIncomeCents),
    ...optional("ostcFlatBaseByClaimant", row.ostcFlatBaseByClaimant),
  }));
}

const SECTIONS = {
  stateOstcShares: evalStateOstcSharesRow,
  stateOstcCredits: evalStateOstcCreditsRow,
  stateOstcDrafts: evalStateOstcDraftsRow,
};

if (import.meta.main) {
  const sections = await Bun.stdin.json();
  console.log(JSON.stringify(Object.fromEntries(Object.entries(sections).map(([key, rows]) => [key, rows.map(SECTIONS[key])]))));
}

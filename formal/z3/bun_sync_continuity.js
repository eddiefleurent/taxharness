import { rollForward } from "../../src/tax/carryover-ledger.ts";
import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { taxParamsFor } from "../../src/tax/core/params.ts";
import { TaxReturnInputSchema as schema } from "../../src/tax/core/schemas.ts";
import { calculateReturn } from "../../src/tax/engine.ts";
import { finalizeForm8396Credit } from "../../src/tax/form-8396.ts";
import { calculateAdoptionCredit } from "../../src/tax/individual-credits.ts";

const payload = JSON.parse(await Bun.stdin.text());

if (payload.action === "continuity_expiry") {
  let draft = schema.parse({
    taxYear: 2024,
    state: "none",
    priorShortTermLossCarryforwardCents: 12345,
    foreignPassiveIncomeCents: 0,
    foreignBranchIncomeCents: 0,
    foreignTaxCreditVintages: [
      { basket: "passive", taxYear: 2015, amountCents: 321 },
      { basket: "foreign_branch", taxYear: 2015, amountCents: 654 },
    ],
    carryoverLedger: {
      version: 1,
      sourceYear: 2023,
      provenance: "calculated",
      warnings: [],
      expectedDocuments: [],
      entries: [{ kind: "charityCash", amountCents: 456, originYear: 2020, provenance: "calculated" }],
    },
  });
  const checks = [];
  for (let i = 0; i < 2; i += 1) {
    draft = schema.parse(rollForward(calculateReturn(draft), draft));
    checks.push([
      draft.priorShortTermLossCarryforwardCents,
      draft.carryoverLedger.entries.find((r) => r.kind === "charityCash")?.amountCents ?? 0,
      draft.foreignTaxCreditVintages?.find((v) => v.basket === "passive")?.amountCents ?? 0,
      draft.carryoverLedger.entries.find((r) => r.kind === "ftcForeignBranch")?.amountCents ?? 0,
      draft.foreignTaxCreditVintages?.find((v) => v.basket === "foreign_branch")?.amountCents ?? 0,
    ]);
    draft.foreignPassiveIncomeCents = 0;
    draft.foreignBranchIncomeCents = 0;
  }
  console.log(JSON.stringify(checks));
} else if (payload.action === "deferred_credits") {
  let draft = schema.parse({
    taxYear: 2024,
    state: "none",
    priorYearInvestmentInterestCarryforwardCents: 101,
    form5695: { priorYearCarryforwardCents: 202 },
    form8396: {
      carryforwardFromThreeYearsAgoCents: 303,
      carryforwardFromTwoYearsAgoCents: 404,
      carryforwardFromOneYearAgoCents: 505,
    },
    adoptionCredit: {
      carryforwards: [
        { originYear: 2020, amountCents: 606 },
        { originYear: 2019, amountCents: 707 },
      ],
    },
    homeOffice: { priorYearOperatingCarryoverCents: 808, priorYearDepreciationCarryoverCents: 909 },
    oilGasBreaks: { properties: [{ propertyName: "Well", priorDepletionCarryforwardCents: 1111 }] },
    foreignEarnedIncome: [
      {
        qualifyingTest: "bona_fide_residence",
        qualifyingDays: 366,
        foreignSelfEmploymentIncomeCents: 5000000,
        housingExpensesCents: 100000000,
      },
    ],
  });
  const checks = [];
  const kinds = [
    "investmentInterest",
    "cleanEnergyCredit",
    "mortgageCredit",
    "adoptionCredit",
    "homeOfficeOperating",
    "homeOfficeDepreciation",
    "depletion",
    "form2555HousingDeduction",
  ];
  for (let i = 0; i < 2; i += 1) {
    const seed = rollForward(calculateReturn(draft), draft);
    checks.push(kinds.map((k) => seed.carryoverLedger.entries.filter((r) => r.kind === k).reduce((s, r) => s + r.amountCents, 0)));
    draft = schema.parse(seed);
  }
  console.log(JSON.stringify(checks));
} else if (payload.action === "investment_interest") {
  const interest = (cents) => [{ id: "int", payer: "Synthetic", box1InterestCents: cents }];
  const rows = payload.rows.map(([opening, incomeOne, expenseOne, incomeTwo]) => {
    let draft = {
      taxYear: 2024,
      state: "none",
      priorYearInvestmentInterestCarryforwardCents: opening,
      form1099Ints: interest(incomeOne),
      scheduleA: { investmentInterest: { investmentExpensesCents: expenseOne } },
    };
    const closing = [];
    for (const income of [null, incomeTwo]) {
      if (income !== null) draft = { ...draft, form1099Ints: interest(income) };
      const parsed = schema.parse(draft);
      draft = rollForward(calculateReturn(parsed), parsed);
      closing.push(draft.priorYearInvestmentInterestCarryforwardCents ?? 0);
    }
    return closing;
  });
  console.log(JSON.stringify(rows));
} else if (payload.action === "mortgage_ladder") {
  const math = makeLineMath("cents");
  const out = payload.rows.map(([current, three, two, one, used]) => {
    const currentYear = {
      mortgageInterestPaidCents: 0,
      certificateCreditRatePercent: 0,
      rawCurrentYearCreditCents: current,
      highRateCapApplied: false,
      highRateCapCents: current,
      currentYearCreditCents: current,
      scheduleAMortgageInterestReductionCents: current,
    };
    const input = {
      mortgageInterestPaidCents: 0,
      certificateCreditRatePercent: 0,
      carryforwardFromThreeYearsAgoCents: three,
      carryforwardFromTwoYearsAgoCents: two,
      carryforwardFromOneYearAgoCents: one,
    };
    const res = finalizeForm8396Credit(input, currentYear, used, math).result;
    return [
      res.carryforwardOutFromTwoYearsAgoCents,
      res.carryforwardOutFromOneYearAgoCents,
      res.carryforwardOutFromCurrentYearCents,
      res.expiredCarryforwardCents,
      res.creditCents,
    ];
  });
  console.log(JSON.stringify(out));
} else if (payload.action === "adoption_chain") {
  const math = makeLineMath("cents");
  const out = payload.rows.map(([year, oldOrigin, newOrigin, oldAmount, newAmount, limitOne, limitTwo]) => {
    let carryforwards = [
      { originYear: oldOrigin, amountCents: oldAmount, fromPriorJointReturn: true },
      { originYear: newOrigin, amountCents: newAmount, fromPriorJointReturn: true },
    ];
    return [
      [year, limitOne],
      [year + 1, limitTwo],
    ].map(([taxYear, taxLimit]) => {
      const res = calculateAdoptionCredit({ children: [], carryforwards }, taxParamsFor(taxYear, "single"), 0, taxLimit, math);
      carryforwards = res.carryforwardsOut.map((b) => ({
        originYear: b.originYear,
        amountCents: b.amountCents,
        fromPriorJointReturn: b.fromPriorJointReturn,
      }));
      return {
        nonrefundableCreditCents: res.nonrefundableCreditCents,
        lapsedCarryforwardCents: res.lapsedCarryforwardCents,
        expiredCarryforwardCents: res.expiredCarryforwardCents,
        carryforwardOutCents: res.carryforwardOutCents,
        carryforwardsOut: res.carryforwardsOut,
      };
    });
  });
  console.log(JSON.stringify(out));
} else {
  throw new Error(`unknown continuity action: ${payload.action}`);
}

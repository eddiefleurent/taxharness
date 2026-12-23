import { describe, expect, it } from "vitest";
import {
  calculateEarnedIncomeCredit,
  type EarnedIncomeCreditContext,
  type EarnedIncomeCreditInput,
  EarnedIncomeCreditInputSchema,
} from "../../src/tax/core/eic.js";
import { EIC_YEAR_PARAMS } from "../../src/tax/core/eic-params.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { taxParamsFor } from "../../src/tax/core/params.js";
import type { FilingStatus, RoundingMode, TaxReturnInputDraft, TaxYear } from "../../src/tax/core/schemas.js";
import { needsEarnedIncomeCreditReview } from "../../src/tax/earned-income-credit-review.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { ROUNDING_MODES, runProperty, type SeededRng, TAX_YEARS } from "../helpers/property-harness.js";

type Tier = 0 | 1 | 2 | 3;

interface Scenario {
  taxYear: TaxYear;
  status: FilingStatus;
  tier: Tier;
  roundingMode: RoundingMode;
}

const OPEN_STATUSES: readonly FilingStatus[] = ["single", "hoh", "mfj"];
const TIERS: readonly Tier[] = [0, 1, 2, 3];

describe("published EIC table phaseout bands", () => {
  it.each([
    [2022, "single", 0, 11050, 413],
    [2022, "single", 3, 20150, 6925],
    [2023, "mfj", 3, 38700, 5196],
    [2024, "single", 1, 30400, 2982],
    [2025, "single", 0, 15000, 312],
  ] as const)("matches every whole-dollar income in a published %i %s band", (taxYear, status, tier, lower, expected) => {
    for (let income = lower; income < lower + 50; income++) {
      const result = calculateEarnedIncomeCredit(
        baseInput(tier),
        taxParamsFor(taxYear, status),
        context(income * 100),
        makeLineMath("wholeDollar"),
      );
      expect(result.result.creditCents).toBe(expected * 100);
    }
  });
});

function baseInput(tier: number, overrides: Partial<EarnedIncomeCreditInput> = {}): EarnedIncomeCreditInput {
  return EarnedIncomeCreditInputSchema.parse({ qualifyingChildrenCount: tier, ...overrides });
}

function context(earnedIncomeCents: number, overrides: Partial<EarnedIncomeCreditContext> = {}): EarnedIncomeCreditContext {
  return { earnedIncomeCents, combatPayCents: 0, agiCents: earnedIncomeCents, investmentIncomeCents: 0, ...overrides };
}

function run(s: Scenario, input: EarnedIncomeCreditInput, ctx: EarnedIncomeCreditContext, status: FilingStatus = s.status) {
  return calculateEarnedIncomeCredit(input, taxParamsFor(s.taxYear, status), ctx, makeLineMath(s.roundingMode));
}

function thresholds(s: Scenario) {
  const p = EIC_YEAR_PARAMS[s.taxYear];
  const joint = s.status === "mfj";
  return {
    amount: p.earnedIncomeAmountCents[s.tier],
    max: p.maxCreditCents[s.tier],
    start: (joint ? p.phaseoutStartJointCents : p.phaseoutStartOtherCents)[s.tier],
    completed: (joint ? p.completedPhaseoutJointCents : p.completedPhaseoutOtherCents)[s.tier],
    investmentLimit: p.investmentIncomeLimitCents,
  };
}

function scenario(rng: SeededRng, statuses: readonly FilingStatus[] = OPEN_STATUSES): Scenario {
  return { taxYear: rng.pick(TAX_YEARS), status: rng.pick(statuses), tier: rng.pick(TIERS), roundingMode: rng.pick(ROUNDING_MODES) };
}

describe("Earned income credit trapezoid laws (IRC section 32)", () => {
  it("is bounded by the maximum credit, zero without earnings and zero past the completed phaseout", () => {
    interface Case extends Scenario {
      earned: number;
      extraAgi: number;
      beyond: number;
    }
    runProperty<Case>({
      name: "EIC bounds and zero ends",
      runs: 600,
      baseSeed: 0x32_0001,
      generate: (rng) => ({
        ...scenario(rng),
        earned: rng.cents(0, 90_000),
        extraAgi: rng.bool(0.5) ? 0 : rng.cents(0, 40_000),
        beyond: rng.cents(0, 30_000),
      }),
      check: (c) => {
        const t = thresholds(c);
        const input = baseInput(c.tier);
        const mid = run(c, input, context(c.earned, { agiCents: c.earned + c.extraAgi })).result;
        expect(mid.creditCents).toBeGreaterThanOrEqual(0);
        expect(mid.creditCents).toBeLessThanOrEqual(t.max);
        expect(mid.maxCreditCents).toBe(t.max);
        expect(run(c, input, context(0)).result.creditCents).toBe(0);
        const past = run(c, input, context(t.completed + c.beyond)).result;
        expect(past.creditCents).toBe(0);
        const pastAgi = run(c, input, context(c.earned, { agiCents: t.completed + c.beyond })).result;
        expect(pastAgi.creditCents).toBe(0);
        if (c.roundingMode === "wholeDollar") expect(mid.creditCents % 100).toBe(0);
      },
    });
  });

  it("pays exactly the maximum credit on the plateau", () => {
    interface Case extends Scenario {
      offset: number;
    }
    runProperty<Case>({
      name: "EIC plateau equals maxCreditCents",
      runs: 600,
      baseSeed: 0x32_0002,
      generate: (rng) => ({ ...scenario(rng), offset: rng.next() }),
      check: (c) => {
        const t = thresholds(c);
        const earned = t.amount + Math.floor((t.start - t.amount) * c.offset);
        const outcome = run(c, baseInput(c.tier), context(earned));
        expect(outcome.result.creditCents).toBe(t.max);
        expect(outcome.result.disqualifiedReason).toBe(undefined);
        expect(outcome.warnings).toEqual([]);
        for (const edge of [t.amount, c.roundingMode === "wholeDollar" ? t.start - 100 : t.start]) {
          expect(run(c, baseInput(c.tier), context(edge)).result.creditCents).toBe(t.max);
        }
      },
    });
  });

  it("is non-decreasing on the phase-in, non-increasing on the phase-out and never rises with AGI", () => {
    interface Case extends Scenario {
      a: number;
      b: number;
      agiLow: number;
      agiStep: number;
      earnedMid: number;
    }
    runProperty<Case>({
      name: "EIC monotonicity",
      runs: 600,
      baseSeed: 0x32_0003,
      generate: (rng) => ({
        ...scenario(rng),
        a: rng.next(),
        b: rng.next(),
        agiLow: rng.next(),
        agiStep: rng.cents(0, 30_000),
        earnedMid: rng.next(),
      }),
      check: (c) => {
        const t = thresholds(c);
        const input = baseInput(c.tier);
        const credit = (earned: number, agi = earned) => run(c, input, context(earned, { agiCents: agi })).result.creditCents;
        const [lo, hi] = [Math.floor(t.amount * Math.min(c.a, c.b)) + 1, Math.floor(t.amount * Math.max(c.a, c.b)) + 1];
        expect(credit(lo)).toBeLessThanOrEqual(credit(hi));
        const span = t.completed - t.start;
        const [out1, out2] = [Math.min(c.a, c.b), Math.max(c.a, c.b)].map((f) => t.start + Math.floor(span * f * 1.2));
        expect(credit(out2!)).toBeLessThanOrEqual(credit(out1!));
        const earned = t.amount + Math.floor((t.completed - t.amount) * c.earnedMid * 0.5);
        const agi1 = earned + Math.floor(span * c.agiLow);
        expect(credit(earned, agi1 + c.agiStep)).toBeLessThanOrEqual(credit(earned, agi1));
        expect(credit(earned, agi1)).toBeLessThanOrEqual(credit(earned, earned));
      },
    });
  });

  it("takes the minimum of phase-in credit and AGI-phaseout limit when earned income is below the plateau and AGI exceeds phaseout start", () => {
    interface Case extends Scenario {
      earnedFrac: number;
      agiOffset: number;
    }
    runProperty<Case>({
      name: "EIC IRC 32(a)(2) min(phaseIn, maxCredit - phaseoutReduction)",
      runs: 500,
      baseSeed: 0x32_000b,
      generate: (rng) => ({ ...scenario(rng), earnedFrac: rng.next(), agiOffset: rng.cents(1, 35_000) }),
      check: (c) => {
        const t = thresholds(c);
        const earned = Math.max(100, Math.floor((t.amount - 100) * c.earnedFrac));
        const agi = t.start + c.agiOffset;
        const phaseInOnly = run(c, baseInput(c.tier), context(earned, { agiCents: earned })).result.creditCents;
        const plateauPhaseout = run(c, baseInput(c.tier), context(t.amount, { agiCents: agi })).result.creditCents;
        const combined = run(c, baseInput(c.tier), context(earned, { agiCents: agi })).result.creditCents;
        expect(combined).toBe(Math.min(phaseInOnly, plateauPhaseout));
      },
    });
  });

  it("matches the published completed phaseout threshold within the phaseout slope", () => {
    interface Case extends Scenario {
      belowCents: number;
    }
    runProperty<Case>({
      name: "EIC completed phaseout consistency",
      runs: 400,
      baseSeed: 0x32_0004,
      generate: (rng) => ({ ...scenario(rng), belowCents: rng.int(1, 1_000) }),
      check: (c) => {
        const t = thresholds(c);
        const just = run(c, baseInput(c.tier), context(t.completed - c.belowCents)).result.creditCents;
        const maxSlopeCents = c.roundingMode === "wholeDollar" ? 700 : 300;
        expect(just).toBeLessThanOrEqual(maxSlopeCents);
        expect(run(c, baseInput(c.tier), context(t.completed)).result.creditCents).toBe(0);
        const wellBelow = run(c, baseInput(c.tier), context(t.completed - 100_000)).result.creditCents;
        expect(wellBelow).toBeGreaterThan(0);
      },
    });
  });

  it("treats three or more qualifying children as the same tier", () => {
    interface Case extends Scenario {
      children: number;
      earned: number;
    }
    runProperty<Case>({
      name: "EIC child tier clamp",
      runs: 300,
      baseSeed: 0x32_0005,
      generate: (rng) => ({ ...scenario(rng), children: rng.int(3, 10), earned: rng.cents(1, 80_000) }),
      check: (c) => {
        const three = run({ ...c, tier: 3 }, baseInput(3), context(c.earned)).result;
        const many = run({ ...c, tier: 3 }, baseInput(c.children), context(c.earned)).result;
        expect(many.creditCents).toBe(three.creditCents);
        expect(many.tier).toBe(3);
      },
    });
  });

  it("never lets joint filers receive less than other filers with identical income", () => {
    interface Case extends Scenario {
      earned: number;
      extraAgi: number;
    }
    runProperty<Case>({
      name: "EIC joint thresholds dominate",
      runs: 400,
      baseSeed: 0x32_0006,
      generate: (rng) => ({ ...scenario(rng), earned: rng.cents(1, 80_000), extraAgi: rng.cents(0, 20_000) }),
      check: (c) => {
        const ctx = context(c.earned, { agiCents: c.earned + c.extraAgi });
        const joint = run(c, baseInput(c.tier), ctx, "mfj").result.creditCents;
        const single = run(c, baseInput(c.tier), ctx, "single").result.creditCents;
        const hoh = run(c, baseInput(c.tier), ctx, "hoh").result.creditCents;
        expect(joint).toBeGreaterThanOrEqual(single);
        expect(hoh).toBe(single);
      },
    });
  });
});

describe("Earned income credit disqualification laws", () => {
  it("zeroes the credit when investment income exceeds the limit and allows it at the limit", () => {
    interface Case extends Scenario {
      over: number;
    }
    runProperty<Case>({
      name: "EIC investment income limit",
      runs: 400,
      baseSeed: 0x32_0007,
      generate: (rng) => ({ ...scenario(rng), over: rng.int(1, 5_000_000) }),
      check: (c) => {
        const t = thresholds(c);
        const earned = t.amount;
        const blocked = run(c, baseInput(c.tier), context(earned, { investmentIncomeCents: t.investmentLimit + c.over }));
        expect(blocked.result.creditCents).toBe(0);
        expect(blocked.result.disqualifiedReason).toBe("investment_income_limit");
        expect(blocked.warnings.map((w) => w.code)).toEqual(["EIC_INVESTMENT_INCOME_LIMIT"]);
        const atLimit = run(c, baseInput(c.tier), context(earned, { investmentIncomeCents: t.investmentLimit }));
        expect(atLimit.result.creditCents).toBe(t.max);
        expect(atLimit.warnings).toEqual([]);
      },
    });
  });

  it("disqualifies married filing separately unless the separated-spouse exception applies with a child", () => {
    interface Case extends Scenario {
      children: number;
      exception: boolean;
    }
    runProperty<Case>({
      name: "EIC MFS rule",
      runs: 500,
      baseSeed: 0x32_0008,
      generate: (rng) => {
        const children = rng.int(0, 4);
        return { ...scenario(rng, ["mfs"]), tier: Math.min(children, 3) as Tier, children, exception: rng.bool() };
      },
      check: (c) => {
        const t = thresholds(c);
        const earned = t.amount;
        const outcome = run(c, baseInput(c.children, { mfsSeparatedSpouseException: c.exception }), context(earned));
        if (c.exception && c.children > 0) {
          const single = run(c, baseInput(c.children), context(earned), "single").result;
          expect(outcome.result.creditCents).toBe(single.creditCents);
          expect(outcome.result.creditCents).toBe(t.max);
          expect(outcome.result.disqualifiedReason).toBe(undefined);
        } else {
          expect(outcome.result.creditCents).toBe(0);
          expect(outcome.result.disqualifiedReason).toBe("mfs_ineligible");
          expect(outcome.warnings.map((w) => w.code)).toEqual(["EIC_MFS_INELIGIBLE"]);
        }
      },
    });
  });

  it("zeroes the credit for invalid SSNs, age or residency failures and missing earned income", () => {
    interface Case extends Scenario {
      ssnOk: boolean;
      ageOk: boolean;
      earned: number;
    }
    runProperty<Case>({
      name: "EIC eligibility gates",
      runs: 500,
      baseSeed: 0x32_0009,
      generate: (rng) => ({
        ...scenario(rng),
        ssnOk: rng.bool(),
        ageOk: rng.bool(),
        earned: rng.pick([0, rng.cents(-5_000, 0), rng.cents(1, 30_000)]),
      }),
      check: (c) => {
        const input = baseInput(c.tier, { allRequiredSsnsValidForEmployment: c.ssnOk, meetsAgeAndResidencyRules: c.ageOk });
        const outcome = run(c, input, context(c.earned));
        const reason = outcome.result.disqualifiedReason;
        if (!c.ssnOk) expect(reason).toBe("missing_valid_ssn");
        else if (!c.ageOk) expect(reason).toBe("age_or_residency");
        else if (c.earned <= 0) expect(reason).toBe("no_earned_income");
        else expect(reason).toBe(undefined);
        if (reason) {
          expect(outcome.result.creditCents).toBe(0);
          expect(outcome.warnings).toHaveLength(1);
        } else {
          expect(outcome.warnings).toEqual([]);
        }
      },
    });
  });
});

describe("Earned income credit combat pay election", () => {
  it("adds nontaxable combat pay to earned income only when elected", () => {
    interface Case extends Scenario {
      earned: number;
      combat: number;
      elect: boolean;
      extraAgi: number;
    }
    runProperty<Case>({
      name: "EIC combat pay election",
      runs: 500,
      baseSeed: 0x32_000a,
      generate: (rng) => ({
        ...scenario(rng),
        earned: rng.cents(1, 60_000),
        combat: rng.cents(0, 40_000),
        elect: rng.bool(),
        extraAgi: rng.cents(0, 10_000),
      }),
      check: (c) => {
        const ctx = context(c.earned, { combatPayCents: c.combat, agiCents: c.earned + c.extraAgi });
        const outcome = run(c, baseInput(c.tier, { electNontaxableCombatPay: c.elect }), ctx).result;
        expect(outcome.effectiveEarnedIncomeCents).toBe(c.elect ? c.earned + c.combat : c.earned);
        if (c.elect) {
          const folded = run(c, baseInput(c.tier), context(c.earned + c.combat, { agiCents: c.earned + c.extraAgi })).result;
          expect(outcome.creditCents).toBe(folded.creditCents);
        }
      },
    });
  });
});

describe("Earned income credit input schema", () => {
  it("applies statutory defaults and rejects out-of-range child counts", () => {
    expect(EarnedIncomeCreditInputSchema.parse({ qualifyingChildrenCount: 2 })).toEqual({
      qualifyingChildrenCount: 2,
      meetsAgeAndResidencyRules: true,
      allRequiredSsnsValidForEmployment: true,
      mfsSeparatedSpouseException: false,
      electNontaxableCombatPay: false,
      canBeClaimedAsDependent: false,
      isQualifyingChildOfAnother: false,
    });
    for (const bad of [-1, 11, 1.5]) {
      expect(EarnedIncomeCreditInputSchema.safeParse({ qualifyingChildrenCount: bad }).success).toBe(false);
    }
  });
});

describe("EIC Worksheet 1 Schedule E rents, royalties, and passive income oracle (IRC 32(i)(2)(C),(E))", () => {
  it("matches an independent Worksheet 1 Lines 1-5 oracle across 2022-2026 and both rounding modes", () => {
    const MODES = [
      "passive_rental",
      "masters_rental",
      "re_pro_rental",
      "str_rental",
      "self_rental_non_business",
      "self_rental_business",
      "royalty_prop",
      "misc_royalty",
      "misc_royalty_se",
      "passive_k1",
      "active_k1",
      "mixed_loss_floor",
    ] as const;
    type Mode = (typeof MODES)[number];
    interface Case {
      taxYear: TaxYear;
      roundingMode: RoundingMode;
      mode: Mode;
      interestCents: number;
      dividendsCents: number;
      rentGrossCents: number;
      rentExpCents: number;
      priorLossCents: number;
      k1NetCents: number;
    }
    runProperty<Case>({
      name: "EIC Worksheet 1 Lines 1-5 Schedule E oracle",
      runs: 400,
      baseSeed: 0x32_000c,
      generate: (rng) => ({
        taxYear: rng.pick(TAX_YEARS),
        roundingMode: rng.pick(ROUNDING_MODES),
        mode: rng.pick(MODES),
        interestCents: rng.cents(0, 6_000),
        dividendsCents: rng.cents(0, 4_000),
        rentGrossCents: rng.cents(2_000, 18_000),
        rentExpCents: rng.cents(0, 6_000),
        priorLossCents: rng.bool(0.4) ? rng.cents(0, 4_000) : 0,
        k1NetCents: rng.cents(2_000, 16_000),
      }),
      check: (c) => {
        const line = makeLineMath(c.roundingMode).line;
        const limit = EIC_YEAR_PARAMS[c.taxYear].investmentIncomeLimitCents;
        const intLine = line(c.interestCents);
        const divLine = line(c.dividendsCents);
        const grossLine = line(c.rentGrossCents);
        const expLine = line(c.rentExpCents);
        const priorLine = line(c.priorLossCents);
        const k1Line = line(c.k1NetCents);
        const rentNetAfterPrior = grossLine - expLine - priorLine;
        const base: TaxReturnInputDraft = {
          taxYear: c.taxYear,
          filingStatus: "single",
          roundingMode: c.roundingMode,
          state: "none",
          w2s: [{ id: "w1", owner: "primary", employer: "E", box1WagesCents: 2_000_000, box2FedWithheldCents: 0 }],
          form1099Ints: intLine > 0 ? [{ id: "i1", payer: "B", box1InterestCents: c.interestCents }] : [],
          form1099Divs: divLine > 0 ? [{ id: "d1", payer: "F", box1aOrdinaryDividendsCents: c.dividendsCents }] : [],
          earnedIncomeCredit: { qualifyingChildrenCount: 2 },
        };
        const rentProp = {
          id: "p1",
          rentsReceivedCents: c.rentGrossCents,
          repairsCents: c.rentExpCents,
          priorSuspendedLossCents: c.priorLossCents,
        };
        let draft: TaxReturnInputDraft = base;
        let oracleBucket1 = 0;
        let oracleBucket2 = 0;
        if (c.mode === "passive_rental") {
          draft = { ...base, scheduleEProperties: [{ ...rentProp, activeRentalParticipation: true }] };
          oracleBucket1 = Math.max(0, rentNetAfterPrior);
        } else if (c.mode === "masters_rental") {
          draft = { ...base, scheduleEProperties: [{ ...rentProp, priorSuspendedLossCents: 0, fairRentalDays: 10, personalUseDays: 300 }] };
        } else if (c.mode === "re_pro_rental") {
          draft = { ...base, realEstateProfessional: true, scheduleEProperties: [{ ...rentProp, materialParticipation: true }] };
        } else if (c.mode === "str_rental") {
          draft = {
            ...base,
            scheduleEProperties: [{ ...rentProp, priorSuspendedLossCents: 0, averageGuestStayDays: 5, materialParticipation: true }],
          };
        } else if (c.mode === "self_rental_non_business") {
          draft = { ...base, scheduleEProperties: [{ ...rentProp, selfRentalRecharacterization: true }] };
          oracleBucket1 = Math.max(0, rentNetAfterPrior);
        } else if (c.mode === "self_rental_business") {
          draft = { ...base, scheduleEProperties: [{ ...rentProp, selfRentalRecharacterization: true, section162RentalBusiness: true }] };
        } else if (c.mode === "royalty_prop") {
          draft = {
            ...base,
            scheduleEProperties: [{ id: "r1", propertyType: "6", royaltiesReceivedCents: c.rentGrossCents, repairsCents: c.rentExpCents }],
          };
          oracleBucket1 = Math.max(0, grossLine - expLine);
        } else if (c.mode === "misc_royalty") {
          draft = { ...base, form1099Miscs: [{ id: "m1", payer: "P", box2RoyaltiesCents: c.rentGrossCents, subjectToSeTax: false }] };
          oracleBucket1 = grossLine;
        } else if (c.mode === "misc_royalty_se") {
          draft = { ...base, form1099Miscs: [{ id: "m1", payer: "P", box2RoyaltiesCents: c.rentGrossCents, subjectToSeTax: true }] };
        } else if (c.mode === "passive_k1") {
          draft = {
            ...base,
            k1s: [
              { id: "k1", entityName: "LP", entityType: "P", passiveIncomeCents: c.k1NetCents, priorSuspendedLossCents: c.priorLossCents },
            ],
          };
          oracleBucket2 = Math.max(0, k1Line - priorLine);
        } else if (c.mode === "active_k1") {
          draft = { ...base, k1s: [{ id: "k1", entityName: "Ops", entityType: "S", nonpassiveIncomeCents: c.k1NetCents }] };
        } else {
          draft = {
            ...base,
            scheduleEProperties: [{ id: "p1", rentsReceivedCents: 100_000, repairsCents: 900_000, activeRentalParticipation: true }],
            k1s: [{ id: "k1", entityName: "LP", entityType: "P", passiveIncomeCents: c.k1NetCents }],
          };
          oracleBucket2 = k1Line;
        }
        const expectedInvestment = intLine + divLine + oracleBucket1 + oracleBucket2;
        const result = calculateReturn(draft);
        const eic = result.federal.earnedIncomeCredit;
        if (expectedInvestment > limit) {
          expect(eic?.disqualifiedReason).toBe("investment_income_limit");
          expect(result.federal.earnedIncomeCreditCents).toBe(0);
          expect(result.warnings.some((w) => w.code === "EIC_INVESTMENT_INCOME_LIMIT")).toBe(true);
          const { earnedIncomeCredit: _omitted, ...reviewDraft } = draft;
          expect(needsEarnedIncomeCreditReview(reviewDraft, calculateReturn(reviewDraft))).toBe(false);
        } else {
          expect(eic?.disqualifiedReason).toBe(undefined);
        }
      },
    });
  });
});

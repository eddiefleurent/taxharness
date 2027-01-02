import { describe, expect, it } from "vitest";
import type { EngineWarning } from "../../src/tax/core/engine-warning.js";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import { type RoundingMode, TaxReturnInputSchema, type TaxYear } from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm1116PassiveCredit, type Form1116PassiveResult } from "../../src/tax/foreign-tax-credit.js";
import { applyForm1116Line16LossAdjustments, type Form1116BasketKey, resolveForeignTaxCredit } from "../../src/tax/form-1116-baskets.js";
import { allocateSection911AcrossGeneralAndBranch } from "../../src/tax/form-1116-extended.js";
import { amtBasketVintages } from "../../src/tax/form-1116-vintages.js";
import { settleAmtForm1116Carryovers } from "../../src/tax/form-1116-warnings.js";
import { ROUNDING_MODES, runProperty, type SeededRng } from "../helpers/property-harness.js";

const TAX_YEARS: readonly TaxYear[] = [2025, 2026];
const BASKET_KEYS: readonly Form1116BasketKey[] = ["passive", "general", "foreignBranch", "section951a"];

function oracleRoundRational(num: bigint, den: bigint, mode: RoundingMode): number {
  if (den <= 0n || num <= 0n) return 0;
  if (mode === "cents") return Number((2n * num + den) / (2n * den));
  return Number(((num + 50n * den) / (100n * den)) * 100n);
}

function oracleLine(cents: number, mode: RoundingMode): number {
  if (mode === "cents") return cents;
  const sign = cents < 0 ? -1 : 1;
  return sign * Math.floor((Math.abs(cents) + 50) / 100) * 100;
}

function oracleAllocate(total: number, weights: readonly number[], mode: RoundingMode): number[] {
  const safeWeights = weights.map((w) => Math.max(0, w));
  const sumW = safeWeights.reduce((a, b) => a + b, 0);
  if (total <= 0 || sumW <= 0) return safeWeights.map(() => 0);
  let cumW = 0;
  let prevCum = 0;
  const shares = safeWeights.map((w) => {
    cumW += w;
    const cumAlloc = Math.min(total, oracleRoundRational(BigInt(total) * BigInt(cumW), BigInt(sumW), mode));
    const share = Math.min(w, Math.max(0, cumAlloc - prevCum));
    prevCum += share;
    return share;
  });
  const rem = total - shares.reduce((a, b) => a + b, 0);
  if (rem !== 0) {
    for (let i = safeWeights.length - 1; i >= 0; i--) {
      if ((safeWeights[i] ?? 0) > 0) {
        shares[i] = (shares[i] ?? 0) + rem;
        break;
      }
    }
  }
  return shares;
}

function makeBasket(
  incomeCents: number,
  expensesCents: number,
  taxPaidCents: number,
  priorCents: number,
  worldwideTiCents: number,
  regularTaxCents: number,
  mode: RoundingMode,
  allowCarryover = true,
): Form1116PassiveResult {
  const res = calculateForm1116PassiveCredit(
    {
      foreignTaxPaidCents: taxPaidCents,
      priorCarryforwardCents: allowCarryover ? priorCents : 0,
      foreignPassiveIncomeCents: incomeCents,
      relatedExpensesCents: expensesCents,
      worldwideGrossIncomeCents: Math.max(incomeCents, worldwideTiCents),
      deductionCents: 0,
      worldwideTaxableIncomeCents: worldwideTiCents,
      regularTaxCents,
    },
    makeLineMath(mode),
  );
  return allowCarryover ? res : { ...res, carryforwardOutCents: 0 };
}

describe("Form 1116 Line 16 foreign-source loss adjustments (OFL/ODL/SLL)", () => {
  it("property: live calculateReturn allocates a passive category loss proportionally across general and foreign branch baskets", () => {
    runProperty({
      name: "form-1116-live-line16-sll-allocation",
      runs: 60,
      baseSeed: 0x1116_1601,
      generate: (rng: SeededRng) => ({
        mode: rng.pick(ROUNDING_MODES),
        passiveIncome: rng.int(10_000, 30_000) * 100,
        passiveLossExcess: rng.int(5_000, 25_000) * 100,
        generalIncome: rng.int(40_000, 90_000) * 100,
        branchIncome: rng.int(30_000, 80_000) * 100,
        generalTax: rng.int(15_000, 30_000) * 100,
        branchTax: rng.int(15_000, 30_000) * 100,
      }),
      check: (c) => {
        const draft = {
          taxYear: 2025 as const,
          filingStatus: "single" as const,
          roundingMode: c.mode,
          state: "none" as const,
          w2s: [{ id: "w1", owner: "primary" as const, employer: "E", box1WagesCents: 30_000_000, box2FedWithheldCents: 0 }],
          form1099Divs: [
            {
              id: "d1",
              payer: "Fund",
              box1aOrdinaryDividendsCents: c.passiveIncome,
              box1bQualifiedDividendsCents: 0,
              box7ForeignTaxPaidCents: 200_000,
            },
          ],
          foreignPassiveIncomeCents: c.passiveIncome,
          foreignPassiveExpensesCents: c.passiveIncome + c.passiveLossExcess,
          foreignGeneralIncomeCents: c.generalIncome,
          foreignGeneralExpensesCents: 0,
          foreignGeneralTaxPaidCents: c.generalTax,
          foreignBranchIncomeCents: c.branchIncome,
          foreignBranchExpensesCents: 0,
          foreignBranchTaxPaidCents: c.branchTax,
        };
        const parsed = TaxReturnInputSchema.parse(draft);
        const res = resolveForeignTaxCredit(
          parsed,
          {
            foreignTaxPaidCents: 200_000,
            totalIncomeCents: 30_000_000 + c.passiveIncome,
            deductionCents: 1_500_000,
            taxableIncomeBeforeFloorCents: 28_500_000 + c.passiveIncome,
            seniorDeductionCents: 0,
            netCapitalGainCents: 0,
            incomeTaxCents: 7_500_000,
          },
          makeLineMath(c.mode),
          undefined,
          {},
        );
        const p = res.form1116!;
        const g = res.form1116General!;
        const b = res.form1116ForeignBranch!;
        const pPre = p.adjustedForeignPassiveIncomeCents - p.relatedExpensesCents - p.allocatedDeductionCents;
        const gPre = g.adjustedForeignPassiveIncomeCents - g.relatedExpensesCents - g.allocatedDeductionCents;
        const bPre = b.adjustedForeignPassiveIncomeCents - b.relatedExpensesCents - b.allocatedDeductionCents;
        expect(pPre).toBeLessThan(0);
        const sllPool = -pPre;
        const allocTotal = Math.min(sllPool, gPre + bPre);
        const [gCut, bCut] = oracleAllocate(allocTotal, [gPre, bPre], c.mode);
        expect(p.netForeignPassiveIncomeCents).toBe(0);
        expect(g.netForeignPassiveIncomeCents).toBe(gPre - (gCut ?? 0));
        expect(b.netForeignPassiveIncomeCents).toBe(bPre - (bCut ?? 0));
        expect(g.netForeignPassiveIncomeCents).toBeLessThan(gPre);
        expect(b.netForeignPassiveIncomeCents).toBeLessThan(bPre);
        expect(g.allowedCreditCents + g.carryforwardOutCents).toBe(g.foreignTaxPaidCents + g.priorCarryforwardCents);
        expect(b.allowedCreditCents + b.carryforwardOutCents).toBe(b.foreignTaxPaidCents + b.priorCarryforwardCents);
      },
    });
  });

  it("property: OFL, ODL, and SLL recapture matches independent IRC 904(f)/(g) oracle across both rounding modes", () => {
    runProperty({
      name: "form-1116-line16-ofl-odl-sll-oracle",
      runs: 100,
      baseSeed: 0x1116_1602,
      generate: (rng: SeededRng) => ({
        mode: rng.pick(ROUNDING_MODES),
        passiveNet: rng.int(-30_000, 60_000) * 100,
        generalNet: rng.int(20_000, 120_000) * 100,
        branchNet: rng.int(-20_000, 80_000) * 100,
        s951aNet: rng.int(0, 40_000) * 100,
        priorSllGenToPassive: rng.bool(0.6) ? rng.int(0, 25_000) * 100 : 0,
        priorSllGenToBranch: rng.bool(0.5) ? rng.int(0, 25_000) * 100 : 0,
        priorOflGeneral: rng.bool(0.6) ? rng.int(0, 40_000) * 100 : 0,
        priorOflBranch: rng.bool(0.5) ? rng.int(0, 30_000) * 100 : 0,
        priorOdlGeneral: rng.bool(0.6) ? rng.int(0, 30_000) * 100 : 0,
        priorOdlPassive: rng.bool(0.5) ? rng.int(0, 20_000) * 100 : 0,
        usSource: rng.int(-15_000, 90_000) * 100,
        oflPct: rng.pick([50, 60, 100]),
        odlPct: rng.pick([50, 75, 100]),
      }),
      check: (c) => {
        const math = makeLineMath(c.mode);
        const ti = 25_000_000;
        const regTax = 6_000_000;
        const build = (net: number, allowCarry = true) =>
          makeBasket(net >= 0 ? net : 100_000, net >= 0 ? 0 : 100_000 - net, 1_500_000, 100_000, ti, regTax, c.mode, allowCarry);
        const inputBaskets = {
          passive: build(c.passiveNet),
          general: build(c.generalNet),
          foreignBranch: build(c.branchNet),
          section951a: build(c.s951aNet, false),
        };
        const out = applyForm1116Line16LossAdjustments(inputBaskets, math, {
          usSourceTaxableIncomeCents: c.usSource,
          priorSllMatrix: { general: { passive: c.priorSllGenToPassive, foreignBranch: c.priorSllGenToBranch } },
          priorOflByBasket: { general: c.priorOflGeneral, foreignBranch: c.priorOflBranch },
          priorOdlByBasket: { general: c.priorOdlGeneral, passive: c.priorOdlPassive },
          oflRecapturePercent: c.oflPct,
          odlRecapturePercent: c.odlPct,
        });

        const preNets = [c.passiveNet, c.generalNet, c.branchNet, c.s951aNet];
        const sllPool = preNets.reduce((acc, v) => acc + Math.max(0, -v), 0);
        const posWeights = preNets.map((v) => Math.max(0, v));
        const posTotal = posWeights.reduce((a, b) => a + b, 0);
        const sllCreated = Math.min(sllPool, posTotal);
        const sllAlloc = oracleAllocate(sllCreated, posWeights, c.mode);
        const afterSll = posWeights.map((w, i) => w - (sllAlloc[i] ?? 0));

        const genSllOwed = [c.priorSllGenToPassive, 0, c.priorSllGenToBranch, 0];
        const genSllTotal = c.priorSllGenToPassive + c.priorSllGenToBranch;
        const genRecapOut = Math.min(afterSll[1] ?? 0, genSllTotal);
        const genRecapIn = oracleAllocate(genRecapOut, genSllOwed, c.mode);
        const afterSllRecap = afterSll.map((v, i) => v - (i === 1 ? genRecapOut : 0) + (genRecapIn[i] ?? 0));

        const priorOfl = [0, c.priorOflGeneral, c.priorOflBranch, 0];
        const oflRecap = afterSllRecap.map((v, i) =>
          Math.min(priorOfl[i] ?? 0, oracleRoundRational(BigInt(v) * BigInt(c.oflPct), 100n, c.mode)),
        );
        const afterOfl = afterSllRecap.map((v, i) => v - (oflRecap[i] ?? 0));

        const priorOdl = [c.priorOdlPassive, c.priorOdlGeneral, 0, 0];
        const totalPriorOdl = c.priorOdlPassive + c.priorOdlGeneral;
        const odlCap = c.usSource > 0 ? oracleRoundRational(BigInt(c.usSource) * BigInt(c.odlPct), 100n, c.mode) : 0;
        const totalOdlRecap = Math.min(totalPriorOdl, odlCap);
        const odlRecap = oracleAllocate(totalOdlRecap, priorOdl, c.mode);
        const postNets = afterOfl.map((v, i) => v + (odlRecap[i] ?? 0));

        expect(out.sllCreatedCents).toBe(sllCreated);
        expect(out.oflCreatedCents).toBe(c.usSource > 0 ? Math.min(sllPool - sllCreated, c.usSource) : 0);
        expect(out.odlCreatedCents).toBe(
          c.usSource < 0
            ? Math.min(
                -c.usSource,
                afterOfl.reduce((a, b) => a + b, 0),
              )
            : 0,
        );
        for (const [idx, key] of BASKET_KEYS.entries()) {
          const adj = out.adjustments[key]!;
          expect(adj.postLine16NetCents).toBe(postNets[idx]);
          expect(out.remainingOflByBasket[key]).toBe((priorOfl[idx] ?? 0) - (oflRecap[idx] ?? 0));
          expect(out.remainingOdlByBasket[key]).toBe((priorOdl[idx] ?? 0) - (odlRecap[idx] ?? 0));
          const b = out[key]!;
          expect(b.netForeignPassiveIncomeCents).toBe(postNets[idx]);
          if (key === "section951a") {
            expect(b.carryforwardOutCents).toBe(0);
          } else {
            expect(b.allowedCreditCents + b.carryforwardOutCents).toBe(b.foreignTaxPaidCents + b.priorCarryforwardCents);
          }
        }
      },
    });
  });
});

describe("IRC 911 foreign-branch income interaction", () => {
  it("property: allocates FEIE, housing exclusion, housing deduction, and 911(d)(6) tax across general vs branch baskets", () => {
    runProperty({
      name: "form-1116-section-911-branch-allocation-oracle",
      runs: 100,
      baseSeed: 0x1116_0911,
      generate: (rng: SeededRng) => {
        const mode = rng.pick(ROUNDING_MODES);
        const genWages = rng.int(0, 140_000) * 100;
        const genSe = rng.int(0, 80_000) * 100;
        const branchSe = rng.int(20_000, 180_000) * 100;
        const genEarned = genWages + genSe;
        const totalEarned = genEarned + branchSe;
        const housingExcl = genWages > 0 ? rng.int(0, Math.min(25_000 * 100, genWages)) : 0;
        const feie = rng.int(0, Math.min(130_000 * 100, totalEarned - housingExcl));
        const housingDed = rng.int(0, 20_000 * 100);
        const disallowedDed = rng.int(0, Math.min(8_000 * 100, feie + housingExcl));
        return {
          mode,
          genGross: genEarned + rng.int(0, 20_000) * 100,
          genExp: rng.int(0, 15_000) * 100,
          genTax: rng.int(0, 30_000) * 100,
          branchGross: branchSe + rng.int(0, 10_000) * 100,
          branchExp: rng.int(0, 15_000) * 100,
          branchTax: rng.int(5_000, 40_000) * 100,
          genEarned,
          branchEarned: branchSe,
          genSe,
          branchSe,
          housingExcl,
          feie,
          housingDed,
          disallowedDed,
          taxOnEarned: rng.int(10_000, 50_000) * 100,
        };
      },
      check: (c) => {
        const res = allocateSection911AcrossGeneralAndBranch(
          {
            generalGrossCents: c.genGross,
            generalExpensesCents: c.genExp,
            generalTaxPaidCents: c.genTax,
            branchGrossCents: c.branchGross,
            branchExpensesCents: c.branchExp,
            branchTaxPaidCents: c.branchTax,
            feieExclusionCents: c.feie,
            housingExclusionCents: c.housingExcl,
            housingDeductionCents: c.housingDed,
            disallowedDeductionsCents: c.disallowedDed,
            generalEarnedIncomeCents: c.genEarned,
            branchEarnedIncomeCents: c.branchEarned,
            generalSelfEmploymentCents: c.genSe,
            branchSelfEmploymentCents: c.branchSe,
            foreignTaxOnEarnedIncomeCents: c.taxOnEarned,
          },
          makeLineMath(c.mode),
        );
        const genEarnedL = oracleLine(c.genEarned, c.mode);
        const branchEarnedL = oracleLine(c.branchEarned, c.mode);
        const feieL = oracleLine(c.feie, c.mode);
        const housingExclL = oracleLine(c.housingExcl, c.mode);
        const housingDedL = oracleLine(c.housingDed, c.mode);
        const disallowedDedL = oracleLine(c.disallowedDed, c.mode);
        const genSeL = oracleLine(c.genSe, c.mode);
        const branchSeL = oracleLine(c.branchSe, c.mode);
        const totalExcl = Math.min(feieL + housingExclL, genEarnedL + branchEarnedL);
        expect(res.generalExclusionCents + res.branchExclusionCents).toBe(totalExcl);
        expect(res.generalExclusionCents).toBeLessThanOrEqual(genEarnedL);
        expect(res.branchExclusionCents).toBeLessThanOrEqual(branchEarnedL);
        expect(res.generalDisallowedDeductionsCents + res.branchDisallowedDeductionsCents).toBe(Math.min(disallowedDedL, totalExcl));
        const genUnexcl = genEarnedL - res.generalExclusionCents;
        const branchUnexcl = branchEarnedL - res.branchExclusionCents;
        const expectedHousingTotal = Math.min(housingDedL, Math.min(genUnexcl, genSeL) + Math.min(branchUnexcl, branchSeL));
        expect(res.generalHousingDeductionCents + res.branchHousingDeductionCents).toBe(expectedHousingTotal);
        expect(res.generalIncome.grossForeignIncomeCents).toBe(oracleLine(c.genGross, c.mode));
        expect(res.branchIncome.grossForeignIncomeCents).toBe(oracleLine(c.branchGross, c.mode));
        expect(res.generalCreditableTaxCents).toBe(oracleLine(c.genTax, c.mode) - res.generalDisallowedForeignTaxCents);
        expect(res.branchCreditableTaxCents).toBe(oracleLine(c.branchTax, c.mode) - res.branchDisallowedForeignTaxCents);
      },
    });
  });

  it("property: live calculateReturn excludes Form 2555 SE income and housing deduction from foreign branch basket", () => {
    runProperty({
      name: "form-1116-live-911-branch-se",
      runs: 40,
      baseSeed: 0x1116_2555,
      generate: (rng: SeededRng) => ({
        year: rng.pick(TAX_YEARS),
        mode: rng.pick(ROUNDING_MODES),
        branchSe: rng.int(170_000, 280_000) * 100,
        housingExpenses: rng.int(28_000, 48_000) * 100,
        branchTax: rng.int(25_000, 60_000) * 100,
      }),
      check: (c) => {
        const res = calculateReturn({
          taxYear: c.year,
          filingStatus: "single",
          roundingMode: c.mode,
          state: "none",
          scheduleCNetProfitCents: c.branchSe,
          foreignBranchIncomeCents: c.branchSe,
          foreignBranchExpensesCents: 0,
          foreignBranchTaxPaidCents: c.branchTax,
          foreignEarnedIncome: [
            {
              owner: "primary",
              qualifyingTest: "bona_fide_residence",
              qualifyingDays: 365,
              foreignSelfEmploymentIncomeCents: c.branchSe,
              housingExpensesCents: c.housingExpenses,
              foreignTaxOnEarnedIncomeCents: c.branchTax,
            },
          ],
        });
        expect(res.invariants).toEqual([]);
        const f2555 = res.federal.form2555!;
        const branch = res.federal.form1116ForeignBranch!;
        expect(branch.grossForeignIncomeCents).toBe(c.branchSe);
        expect(branch.foreignPassiveIncomeCents).toBe(Math.max(0, c.branchSe - f2555.netExclusionCents));
        expect(branch.relatedExpensesCents).toBe(f2555.housingDeductionCents);
        expect(branch.foreignTaxPaidCents).toBe(Math.max(0, c.branchTax - f2555.disallowedForeignTaxCents));
      },
    });
  });
});

describe("Separate AMT FTC carryover tracking and 10-year FIFO vintage settlement", () => {
  it("property: amtBasketVintages expires >10-year vintages, absorbs oldest-first FIFO, and conserves AMT carryforward", () => {
    runProperty({
      name: "form-1116-amt-vintages-fifo-oracle",
      runs: 120,
      baseSeed: 0x1116_a001,
      generate: (rng: SeededRng) => {
        const taxYear = rng.pick(TAX_YEARS);
        const mode = rng.pick(ROUNDING_MODES);
        const basket = rng.pick(["passive", "general", "foreign_branch"] as const);
        const entries = [
          { basket, taxYear: taxYear - 12, amountCents: rng.int(0, 15_000) * 100 + rng.pick([0, 49, 50]) },
          { basket, taxYear: taxYear - 11, amountCents: rng.int(0, 15_000) * 100 + rng.pick([0, 49, 50]) },
          { basket, taxYear: taxYear - 10, amountCents: rng.int(1_000, 20_000) * 100 + rng.pick([0, 49, 50]) },
          { basket, taxYear: taxYear - 5, amountCents: rng.int(1_000, 20_000) * 100 + rng.pick([0, 49, 50]) },
          { basket, taxYear: taxYear - 1, amountCents: rng.int(1_000, 20_000) * 100 + rng.pick([0, 49, 50]) },
        ];
        const taxPaid = rng.int(0, 40_000) * 100 + rng.pick([0, 49, 50]);
        const amtAllowed = rng.int(0, 90_000) * 100 + rng.pick([0, 49, 50]);
        return { taxYear, mode, basket, entries, taxPaid, amtAllowed };
      },
      check: (c) => {
        const ledger = amtBasketVintages(c.taxYear, c.mode, c.basket, c.entries);
        const warnings: EngineWarning[] = [];
        const settled = ledger.settleAmt(c.taxPaid, c.amtAllowed, warnings);

        const rounded = c.entries.map((e) => ({ ...e, amountCents: oracleLine(e.amountCents, c.mode) })).filter((e) => e.amountCents > 0);
        const expired = rounded.filter((e) => c.taxYear - e.taxYear > 10);
        const live = rounded.filter((e) => c.taxYear - e.taxYear <= 10).sort((a, b) => a.taxYear - b.taxYear);
        const prior = live.reduce((s, v) => s + v.amountCents, 0);
        const expiredSum = expired.reduce((s, v) => s + v.amountCents, 0);
        const paid = oracleLine(c.taxPaid, c.mode);
        const allowed = Math.min(oracleLine(c.amtAllowed, c.mode), paid + prior);
        const cfOut = paid + prior - allowed;
        const applied = Math.max(0, allowed - paid);
        const excess = Math.max(0, paid - allowed);

        expect(ledger.priorCents).toBe(prior);
        expect(ledger.expiredCents).toBe(expiredSum);
        expect(settled.amtAllowedCreditCents).toBe(allowed);
        expect(settled.amtCarryforwardOutCents).toBe(cfOut);
        expect(settled.amtAllowedCreditCents + settled.amtCarryforwardOutCents).toBe(paid + prior);
        expect(settled.vintages.appliedCarryforwardCents).toBe(applied);
        expect(settled.vintages.currentExcessCents).toBe(excess);
        expect(settled.vintages.remainingVintages.reduce((s, v) => s + v.amountCents, 0)).toBe(cfOut);
        expect(warnings.some((w) => w.code === "FTC_FORM_1116_EXPIRED")).toBe(expiredSum > 0);

        let rem = applied;
        for (const v of live) {
          const used = Math.min(rem, v.amountCents);
          rem -= used;
          const found = settled.vintages.remainingVintages.find((r) => r.taxYear === v.taxYear);
          expect(found?.amountCents ?? 0).toBe(v.amountCents - used);
        }
      },
    });
  });

  it("property: settleAmtForm1116Carryovers tracks AMT carryforward independently from regular FTC and denies 951A carryover", () => {
    runProperty({
      name: "form-1116-amt-carryovers-multi-basket-oracle",
      runs: 80,
      baseSeed: 0x1116_a002,
      generate: (rng: SeededRng) => ({
        year: rng.pick(TAX_YEARS),
        mode: rng.pick(ROUNDING_MODES),
        passivePaid: rng.int(10_000, 40_000) * 100,
        passiveAmtAllowed: rng.int(0, 50_000) * 100,
        generalPaid: rng.int(10_000, 50_000) * 100,
        generalAmtAllowed: rng.int(0, 60_000) * 100,
        branchPaid: rng.int(10_000, 40_000) * 100,
        branchAmtAllowed: rng.int(0, 50_000) * 100,
        s951aPaid: rng.int(5_000, 25_000) * 100,
        s951aAmtAllowed: rng.int(0, 25_000) * 100,
        passivePrior: rng.int(0, 15_000) * 100,
        generalPrior: rng.int(0, 15_000) * 100,
        branchPrior: rng.int(0, 15_000) * 100,
      }),
      check: (c) => {
        const parsed = TaxReturnInputSchema.parse({ taxYear: c.year, filingStatus: "single", roundingMode: c.mode });
        const amtVintages = [
          { basket: "passive" as const, taxYear: c.year - 3, amountCents: c.passivePrior },
          { basket: "general" as const, taxYear: c.year - 4, amountCents: c.generalPrior },
          { basket: "foreign_branch" as const, taxYear: c.year - 2, amountCents: c.branchPrior },
        ];
        const summary = settleAmtForm1116Carryovers(parsed.taxYear, parsed.roundingMode, {
          passive: { foreignTaxPaidCents: c.passivePaid, amtAllowedCreditCents: c.passiveAmtAllowed },
          general: { foreignTaxPaidCents: c.generalPaid, amtAllowedCreditCents: c.generalAmtAllowed },
          foreignBranch: { foreignTaxPaidCents: c.branchPaid, amtAllowedCreditCents: c.branchAmtAllowed },
          section951a: { foreignTaxPaidCents: c.s951aPaid, amtAllowedCreditCents: c.s951aAmtAllowed },
          amtVintages,
        });
        const expectedPassiveCf = c.passivePaid + c.passivePrior - Math.min(c.passiveAmtAllowed, c.passivePaid + c.passivePrior);
        const expectedGeneralCf = c.generalPaid + c.generalPrior - Math.min(c.generalAmtAllowed, c.generalPaid + c.generalPrior);
        const expectedBranchCf = c.branchPaid + c.branchPrior - Math.min(c.branchAmtAllowed, c.branchPaid + c.branchPrior);
        expect(summary.passive?.amtCarryforwardOutCents).toBe(expectedPassiveCf);
        expect(summary.general?.amtCarryforwardOutCents).toBe(expectedGeneralCf);
        expect(summary.foreignBranch?.amtCarryforwardOutCents).toBe(expectedBranchCf);
        expect(summary.amtCarryforwardOutCents).toBe(expectedPassiveCf + expectedGeneralCf + expectedBranchCf);
        expect(summary.section951aUnusedTaxCents).toBe(Math.max(0, c.s951aPaid - c.s951aAmtAllowed));
        expect(summary.remainingAmtVintages.reduce((s, v) => s + v.amountCents, 0)).toBe(summary.amtCarryforwardOutCents);
        expect(summary.warnings.some((w) => w.code === "FTC_FORM_1116_SECTION_951A_NO_CARRYOVER")).toBe(c.s951aPaid > c.s951aAmtAllowed);
      },
    });
  });
});

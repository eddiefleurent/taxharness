import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { rollForward } from "../../src/tax/carryover-ledger.js";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.js";
import { BASIS_LOSS_CATEGORIES, PartnershipBasisInputSchema, SCorpBasisInputSchema } from "../../src/tax/core/schemas-pass-through.js";
import { calculateReturn } from "../../src/tax/engine.js";
import { calculateForm7203, calculatePartnershipBasis } from "../../src/tax/form-7203.js";

const dollars = (n: number) => n * 100;

function scorp(extra: Record<string, unknown>) {
  return SCorpBasisInputSchema.parse({ id: "s1", entityName: "Acme S Corp", ...extra });
}

function wouldRealizeRepaymentGain(repay: number, basis: number, balance: number): boolean {
  if (repay <= 0 || balance <= 0) return false;
  const nontaxable = Math.min(repay, Number((BigInt(repay) * BigInt(basis) * 2n + BigInt(balance)) / (BigInt(balance) * 2n)));
  return nontaxable < repay;
}

function byCategory(rows: ReturnType<typeof calculateForm7203>["losses"]) {
  return Object.fromEntries(rows.filter((r) => r.currentCents + r.carryoverInCents > 0).map((r) => [r.category, r]));
}

describe("Form 7203 worked examples (IRC 1366(d), 1367, 1368; Reg. 1.1367-1(f)-(g), 1.1367-2)", () => {
  it("applies increases, then distributions, then nondeductible expenses, then pro-rata losses against stock and then debt basis", () => {
    const r = calculateForm7203(
      scorp({
        beginningStockBasisCents: dollars(10_000),
        increases: { ordinaryBusinessIncomeCents: dollars(5_000) },
        distributionsCents: dollars(3_000),
        nondeductibleExpensesCents: dollars(1_000),
        losses: { netRentalRealEstate: { currentCents: dollars(15_000) }, netCapital: { currentCents: dollars(5_000) } },
        loans: [{ id: "note", beginningBalanceCents: dollars(10_000), beginningDebtBasisCents: dollars(10_000) }],
      }),
    );
    const rows = byCategory(r.losses);
    expect(r.line10BeforeLossesCents).toBe(dollars(11_000));
    expect(rows.netRentalRealEstate).toMatchObject({ allowedFromStockCents: dollars(8_250), allowedFromDebtCents: dollars(6_750) });
    expect(rows.netCapital).toMatchObject({ allowedFromStockCents: dollars(2_750), allowedFromDebtCents: dollars(2_250) });
    expect(r.suspendedLossCents).toBe(0);
    expect(r.line15EndingStockBasisCents).toBe(0);
    expect(r.loans[0]?.line31EndingDebtBasisCents).toBe(dollars(1_000));
  });

  it("restores reduced debt basis from a net increase before stock basis, then taxes the unrestored part of a note repayment", () => {
    const r = calculateForm7203(
      scorp({
        increases: { ordinaryBusinessIncomeCents: dollars(12_000) },
        loans: [
          { id: "note", beginningBalanceCents: dollars(20_000), beginningDebtBasisCents: dollars(5_000), repaymentCents: dollars(10_000) },
        ],
      }),
    );
    const loan = r.loans[0];
    expect(r.line12DebtRestorationCents).toBe(dollars(12_000));
    expect(r.line15EndingStockBasisCents).toBe(0);
    expect(loan?.line26NontaxableRepaymentCents).toBe(dollars(8_500));
    expect(loan?.line34RepaymentGainCents).toBe(dollars(1_500));
    expect(loan?.repaymentGainCharacter).toBe("capital_long");
    expect(loan?.line31EndingDebtBasisCents).toBe(dollars(8_500));
  });

  it("restores basis of repaid debts before unrepaid debts under Treas. Reg. 1.1367-2(c)(2) and Form 7203 line 23", () => {
    const fullRepay = calculateForm7203(
      scorp({
        increases: { ordinaryBusinessIncomeCents: dollars(6_000) },
        loans: [
          {
            id: "repaid-note",
            beginningBalanceCents: dollars(10_000),
            beginningDebtBasisCents: dollars(4_000),
            repaymentCents: dollars(10_000),
          },
          { id: "unrepaid-note", beginningBalanceCents: dollars(10_000), beginningDebtBasisCents: dollars(4_000), repaymentCents: 0 },
        ],
      }),
    );
    expect(fullRepay.line12DebtRestorationCents).toBe(dollars(6_000));
    expect(fullRepay.loans[0]).toMatchObject({
      line23RestorationCents: dollars(6_000),
      line24DebtBasisBeforeRepaymentCents: dollars(10_000),
      line26NontaxableRepaymentCents: dollars(10_000),
      line34RepaymentGainCents: 0,
    });
    expect(fullRepay.loans[1]).toMatchObject({
      line23RestorationCents: 0,
      line24DebtBasisBeforeRepaymentCents: dollars(4_000),
      line31EndingDebtBasisCents: dollars(4_000),
      line34RepaymentGainCents: 0,
    });

    const spillover = calculateForm7203(
      scorp({
        increases: { ordinaryBusinessIncomeCents: dollars(8_000) },
        loans: [
          {
            id: "partial-repaid-note",
            beginningBalanceCents: dollars(10_000),
            beginningDebtBasisCents: dollars(4_000),
            repaymentCents: dollars(4_000),
          },
          { id: "unrepaid-note", beginningBalanceCents: dollars(10_000), beginningDebtBasisCents: dollars(4_000), repaymentCents: 0 },
        ],
      }),
    );
    expect(spillover.line12DebtRestorationCents).toBe(dollars(8_000));
    expect(spillover.loans[0]).toMatchObject({
      line23RestorationCents: dollars(6_000),
      line24DebtBasisBeforeRepaymentCents: dollars(10_000),
      line26NontaxableRepaymentCents: dollars(4_000),
      line34RepaymentGainCents: 0,
      line31EndingDebtBasisCents: dollars(6_000),
    });
    expect(spillover.loans[1]).toMatchObject({
      line23RestorationCents: dollars(2_000),
      line24DebtBasisBeforeRepaymentCents: dollars(6_000),
      line31EndingDebtBasisCents: dollars(6_000),
    });

    const zeroGainOneCent = calculateForm7203(
      scorp({
        increases: { ordinaryBusinessIncomeCents: dollars(500) },
        loans: [
          { id: "repaid-cent", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: dollars(500), repaymentCents: 1 },
          { id: "unrepaid", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: dollars(500), repaymentCents: 0 },
        ],
      }),
    );
    expect(zeroGainOneCent.line12DebtRestorationCents).toBe(dollars(500));
    expect(zeroGainOneCent.loans[0]).toMatchObject({ line23RestorationCents: dollars(250), line34RepaymentGainCents: 0 });
    expect(zeroGainOneCent.loans[1]).toMatchObject({ line23RestorationCents: dollars(250), line34RepaymentGainCents: 0 });

    const positiveGainOneCent = calculateForm7203(
      scorp({
        increases: { ordinaryBusinessIncomeCents: dollars(500) },
        loans: [
          { id: "repaid-cent-gain", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: 49_999, repaymentCents: 1 },
          { id: "unrepaid", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: dollars(500), repaymentCents: 0 },
        ],
      }),
    );
    expect(positiveGainOneCent.loans[0]).toMatchObject({ line23RestorationCents: dollars(500), line34RepaymentGainCents: 0 });
    expect(positiveGainOneCent.loans[1]).toMatchObject({ line23RestorationCents: 0, line34RepaymentGainCents: 0 });
  });

  it("includes prior-year nondeductible carryovers in net increase before restoring debt basis", () => {
    const r = calculateForm7203(
      scorp({
        increases: { ordinaryBusinessIncomeCents: dollars(1_000) },
        nondeductibleCarryoverCents: dollars(600),
        loans: [{ id: "note", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: 0 }],
      }),
    );
    const loan = r.loans[0];
    expect(r.line9NondeductibleCents).toBe(dollars(600));
    expect(r.line10BeforeLossesCents).toBe(dollars(400));
    expect(r.netIncreaseCents).toBe(dollars(400));
    expect(r.line12DebtRestorationCents).toBe(dollars(400));
    expect(loan?.line23RestorationCents).toBe(dollars(400));
    expect(loan?.line24DebtBasisBeforeRepaymentCents).toBe(dollars(400));
    expect(loan?.line31EndingDebtBasisCents).toBe(dollars(400));
    expect(r.line15EndingStockBasisCents).toBe(0);
  });

  it("treats a distribution in excess of stock basis as capital gain and leaves basis at zero", () => {
    const r = calculateForm7203(
      scorp({ beginningStockBasisCents: dollars(1_000), distributionsCents: dollars(2_500), stockHeldOverOneYear: false }),
    );
    expect(r).toMatchObject({ distributionGainCents: dollars(1_500), distributionGainTerm: "short", line15EndingStockBasisCents: 0 });
  });

  it("lets the 1.1367-1(g) election deduct losses before nondeductible expenses and carries the unabsorbed expenses forward", () => {
    const base = {
      beginningStockBasisCents: dollars(2_000),
      nondeductibleExpensesCents: dollars(1_500),
      losses: { ordinaryBusiness: { currentCents: dollars(3_000) } },
      loans: [{ id: "note", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: dollars(1_000) }],
    };
    const ordinary = calculateForm7203(scorp(base));
    const elected = calculateForm7203(scorp({ ...base, electLossesBeforeNondeductible: true }));
    expect([ordinary.allowedLossCents, ordinary.suspendedLossCents, ordinary.nondeductibleCarryoverOutCents]).toEqual([
      dollars(1_500),
      dollars(1_500),
      0,
    ]);
    expect([elected.allowedLossCents, elected.suspendedLossCents, elected.nondeductibleCarryoverOutCents]).toEqual([
      dollars(3_000),
      0,
      dollars(1_500),
    ]);
  });

  it("gives guaranteed entity debt no basis and treats open-account debt over $25,000 as a note", () => {
    const r = calculateForm7203(
      scorp({
        losses: { ordinaryBusiness: { currentCents: dollars(5_000) } },
        loans: [
          { id: "bank", kind: "guarantee", beginningBalanceCents: dollars(50_000), beginningDebtBasisCents: dollars(50_000) },
          {
            id: "open",
            kind: "open_account",
            beginningBalanceCents: dollars(40_000),
            beginningDebtBasisCents: dollars(10_000),
            repaymentCents: dollars(10_000),
          },
        ],
      }),
    );
    expect(r.loans[0]?.line29DebtBasisBeforeLossesCents).toBe(0);
    expect(r.loans[1]?.repaymentGainCharacter).toBe("capital_long");
    expect(r.warnings).toHaveLength(2);
  });

  it("limits partnership losses to outside basis after liabilities and distributions (IRC 704(d), 731, 752)", () => {
    const r = calculatePartnershipBasis(
      PartnershipBasisInputSchema.parse({
        id: "p1",
        entityName: "Main Street LP",
        beginningBasisCents: dollars(10_000),
        incomeCents: dollars(2_000),
        liabilityIncreaseCents: dollars(1_000),
        distributionsCents: dollars(3_000),
        losses: { ordinaryBusiness: { currentCents: dollars(15_000) } },
      }),
    );
    expect(r).toMatchObject({
      basisBeforeLossesCents: dollars(10_000),
      allowedLossCents: dollars(10_000),
      suspendedLossCents: dollars(5_000),
      endingBasisCents: 0,
      section731GainCents: 0,
    });
  });
});

const lossesArb = fc.array(fc.tuple(fc.constantFrom(...BASIS_LOSS_CATEGORIES), fc.nat({ max: 5_000_000 }), fc.nat({ max: 5_000_000 })), {
  maxLength: 6,
});

describe("Form 7203 properties against exact rational oracles", () => {
  it("allows exactly min(losses, available basis), splits it pro rata within a cent, and conserves every category", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 10_000_000 }),
        fc.nat({ max: 10_000_000 }),
        fc.nat({ max: 10_000_000 }),
        fc.nat({ max: 3_000_000 }),
        lossesArb,
        fc.boolean(),
        (begin, income, dist, nonded, pairs, elect) => {
          const losses: Record<string, { currentCents: number; carryoverCents: number }> = {};
          for (const [category, current, carry] of pairs) losses[category] = { currentCents: current, carryoverCents: carry };
          const r = calculateForm7203(
            scorp({
              beginningStockBasisCents: begin,
              increases: { otherIncomeCents: income },
              distributionsCents: dist,
              nondeductibleExpensesCents: nonded,
              losses,
              electLossesBeforeNondeductible: elect,
            }),
          );
          const afterDist = Math.max(0, begin + income - dist);
          const available = elect ? afterDist : Math.max(0, afterDist - nonded);
          const total = Object.values(losses).reduce((sum, l) => sum + l.currentCents + l.carryoverCents, 0);
          const allowed = Math.min(total, available);
          expect(r.allowedLossCents).toBe(allowed);
          expect(r.distributionGainCents).toBe(Math.max(0, dist - begin - income));
          for (const row of r.losses) {
            const weight = row.currentCents + row.carryoverInCents;
            expect(row.allowedFromStockCents + row.allowedFromDebtCents + row.carryoverOutCents).toBe(weight);
            if (total > 0) expect(Math.abs(row.allowedFromStockCents * total - allowed * weight)).toBeLessThanOrEqual(total);
          }
          expect(r.line15EndingStockBasisCents).toBe(elect ? Math.max(0, afterDist - allowed - nonded) : available - allowed);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("never lets distributions depend on losses, and never restores debt above its face", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 5_000_000 }),
        fc.nat({ max: 5_000_000 }),
        fc.nat({ max: 5_000_000 }),
        fc.nat({ max: 5_000_000 }),
        fc.nat({ max: 5_000_000 }),
        fc.nat({ max: 5_000_000 }),
        (begin, income, dist, loss, face, basisPart) => {
          const basis = Math.min(face, basisPart);
          const loans = [{ id: "n", beginningBalanceCents: face, beginningDebtBasisCents: basis }];
          const noLoss = calculateForm7203(
            scorp({ beginningStockBasisCents: begin, increases: { otherIncomeCents: income }, distributionsCents: dist, loans }),
          );
          const withLoss = calculateForm7203(
            scorp({
              beginningStockBasisCents: begin,
              increases: { otherIncomeCents: income },
              distributionsCents: dist,
              loans,
              losses: { other: { currentCents: loss } },
            }),
          );
          expect(withLoss.distributionGainCents).toBe(noLoss.distributionGainCents);
          const restored = Math.min(face - basis, Math.max(0, income - dist - loss));
          expect(withLoss.line12DebtRestorationCents).toBe(restored);
          expect(withLoss.loans[0]?.line24DebtBasisBeforeRepaymentCents).toBeLessThanOrEqual(face);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("splits a repayment into nontaxable basis recovery at the basis-to-face ratio and a reportable gain", () => {
    fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 9_000_000 }),
        fc.nat({ max: 9_000_000 }),
        fc.nat({ max: 9_000_000 }),
        (face, basisPart, repayPart) => {
          const basis = Math.min(face, basisPart);
          const repay = Math.min(face, repayPart);
          const loan = calculateForm7203(
            scorp({ loans: [{ id: "n", beginningBalanceCents: face, beginningDebtBasisCents: basis, repaymentCents: repay }] }),
          ).loans[0];
          const nontaxable = loan?.line26NontaxableRepaymentCents ?? -1;
          expect(nontaxable + (loan?.line34RepaymentGainCents ?? 0)).toBe(repay);
          expect(Math.abs(2 * nontaxable * face - 2 * repay * basis)).toBeLessThanOrEqual(face);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("includes prior-year loss and nondeductible carryovers in debt restoration and loan repayment gain across multiple loans (IRC 1367(b)(2)(B))", () => {
    fc.assert(
      fc.property(
        fc.nat({ max: 5_000_000 }),
        fc.nat({ max: 5_000_000 }),
        fc.nat({ max: 2_000_000 }),
        fc.nat({ max: 2_000_000 }),
        fc.nat({ max: 2_000_000 }),
        fc.nat({ max: 2_000_000 }),
        fc.nat({ max: 2_000_000 }),
        fc.integer({ min: 1, max: 4_000_000 }),
        fc.nat({ max: 4_000_000 }),
        fc.nat({ max: 4_000_000 }),
        fc.integer({ min: 1, max: 4_000_000 }),
        fc.nat({ max: 4_000_000 }),
        fc.nat({ max: 4_000_000 }),
        (begin, income, dist, curNonded, carryNonded, curLoss, carryLoss, face1, b1Part, r1Part, face2, b2Part, r2Part) => {
          const basis1 = Math.min(face1, b1Part);
          const repay1 = Math.min(face1, r1Part);
          const basis2 = Math.min(face2, b2Part);
          const repay2 = Math.min(face2, r2Part);
          const loans = [
            { id: "n1", beginningBalanceCents: face1, beginningDebtBasisCents: basis1, repaymentCents: repay1 },
            { id: "n2", beginningBalanceCents: face2, beginningDebtBasisCents: basis2, repaymentCents: repay2 },
          ];
          const baseInput = {
            beginningStockBasisCents: begin,
            increases: { ordinaryBusinessIncomeCents: income },
            distributionsCents: dist,
            nondeductibleExpensesCents: curNonded,
            losses: { ordinaryBusiness: { currentCents: curLoss, carryoverCents: 0 } },
            loans,
          };
          const withoutCarry = calculateForm7203(scorp(baseInput));
          const withCarry = calculateForm7203(
            scorp({
              ...baseInput,
              nondeductibleCarryoverCents: carryNonded,
              losses: { ordinaryBusiness: { currentCents: curLoss, carryoverCents: carryLoss } },
            }),
          );
          const expectedNetIncrease = income - dist - curNonded - carryNonded - curLoss - carryLoss;
          const red1 = face1 - basis1;
          const red2 = face2 - basis2;
          const totalRed = red1 + red2;
          const expectedRestored = Math.min(totalRed, Math.max(0, expectedNetIncrease));
          const withoutExpectedNet = income - dist - curNonded - curLoss;

          expect(withCarry.netIncreaseCents).toBe(expectedNetIncrease);
          expect(withCarry.line12DebtRestorationCents).toBe(expectedRestored);
          expect(withoutCarry.netIncreaseCents).toBe(withoutExpectedNet);
          expect(withoutCarry.line12DebtRestorationCents).toBe(Math.min(totalRed, Math.max(0, withoutExpectedNet)));
          expect(withCarry.netIncreaseCents).toBe(withoutExpectedNet - carryNonded - carryLoss);
          expect(withCarry.line12DebtRestorationCents).toBeLessThanOrEqual(withoutCarry.line12DebtRestorationCents);

          const l1 = withCarry.loans[0];
          const l2 = withCarry.loans[1];
          const r1 = l1?.line23RestorationCents ?? 0;
          const r2 = l2?.line23RestorationCents ?? 0;
          expect(r1).toBeGreaterThanOrEqual(0);
          expect(r2).toBeGreaterThanOrEqual(0);
          expect(r1 + r2).toBe(expectedRestored);
          expect(r1).toBeLessThanOrEqual(red1);
          expect(r2).toBeLessThanOrEqual(red2);
          const p1 = wouldRealizeRepaymentGain(repay1, basis1, face1);
          const p2 = wouldRealizeRepaymentGain(repay2, basis2, face2);
          const repaidRed = (p1 ? red1 : 0) + (p2 ? red2 : 0);
          const repaidBudget = Math.min(expectedRestored, repaidRed);
          const unrepaidBudget = expectedRestored - repaidBudget;
          const unrepaidRed = totalRed - repaidRed;
          if (p1 && !p2) {
            expect(r1).toBe(repaidBudget);
            expect(r2).toBe(unrepaidBudget);
          } else if (p2 && !p1) {
            expect(r2).toBe(repaidBudget);
            expect(r1).toBe(unrepaidBudget);
          } else if (p1 && p2 && repaidRed > 0) {
            expect(Math.abs(r1 * repaidRed - repaidBudget * red1)).toBeLessThanOrEqual(repaidRed);
            expect(Math.abs(r2 * repaidRed - repaidBudget * red2)).toBeLessThanOrEqual(repaidRed);
          } else if (unrepaidRed > 0) {
            expect(Math.abs(r1 * unrepaidRed - unrepaidBudget * red1)).toBeLessThanOrEqual(unrepaidRed);
            expect(Math.abs(r2 * unrepaidRed - unrepaidBudget * red2)).toBeLessThanOrEqual(unrepaidRed);
          }

          for (const [loan, face, basis, repay] of [
            [l1, face1, basis1, repay1],
            [l2, face2, basis2, repay2],
          ] as const) {
            const beforeRepay = basis + (loan?.line23RestorationCents ?? 0);
            expect(loan?.line24DebtBasisBeforeRepaymentCents).toBe(beforeRepay);
            const nontax = loan?.line26NontaxableRepaymentCents ?? 0;
            expect(nontax + (loan?.line34RepaymentGainCents ?? 0)).toBe(repay);
            expect(nontax).toBeLessThanOrEqual(repay);
            expect(nontax).toBeLessThanOrEqual(beforeRepay);
            expect(Math.abs(2 * nontax * face - 2 * repay * beforeRepay)).toBeLessThanOrEqual(face);
          }

          const line7 = Math.max(0, begin + income - dist);
          const line9 = curNonded + carryNonded;
          const nondedFromStock = Math.min(line7, line9);
          const stockForLosses = Math.max(0, line7 - nondedFromStock - expectedRestored);
          const debtBeforeNonded = (l1?.line27DebtBasisBeforeReductionsCents ?? 0) + (l2?.line27DebtBasisBeforeReductionsCents ?? 0);
          const nondedExcess = line9 - nondedFromStock;
          const debtForLosses = Math.max(0, debtBeforeNonded - nondedExcess);
          const totalLoss = curLoss + carryLoss;
          const expectedAllowed = Math.min(totalLoss, stockForLosses + debtForLosses);
          expect(withCarry.line9NondeductibleCents).toBe(line9);
          expect(withCarry.allowedLossCents).toBe(expectedAllowed);
          expect(withCarry.suspendedLossCents).toBe(totalLoss - expectedAllowed);
          expect(withCarry.allowedLossCents + withCarry.suspendedLossCents).toBe(totalLoss);
        },
      ),
      { numRuns: 300 },
    );
  });

  it("prioritizes repaid debts before unrepaid debts across arbitrary multi-loan portfolios (Treas. Reg. 1.1367-2(c)(2))", () => {
    const loanSpecArb = fc.record({
      face: fc.integer({ min: 1, max: 3_000_000 }),
      basisFrac: fc.integer({ min: 0, max: 100 }),
      add: fc.nat({ max: 1_000_000 }),
      repayMode: fc.constantFrom("none", "one_cent", "partial", "full") as fc.Arbitrary<"none" | "one_cent" | "partial" | "full">,
      guarantee: fc.boolean(),
    });
    fc.assert(
      fc.property(fc.nat({ max: 10_000_000 }), fc.array(loanSpecArb, { minLength: 2, maxLength: 5 }), (netInc, specs) => {
        const loans = specs.map((s, idx) => {
          const basis = Math.floor((s.face * s.basisFrac) / 100);
          const balance = s.face + s.add;
          const repay =
            s.repayMode === "none"
              ? 0
              : s.repayMode === "one_cent"
                ? 1
                : s.repayMode === "full"
                  ? balance
                  : Math.max(1, Math.floor(balance / 3));
          return {
            id: `loan-${idx}`,
            kind: s.guarantee ? ("guarantee" as const) : ("formal_note" as const),
            beginningBalanceCents: s.face,
            additionalLoansCents: s.add,
            beginningDebtBasisCents: basis,
            repaymentCents: repay,
          };
        });
        const res = calculateForm7203(scorp({ increases: { ordinaryBusinessIncomeCents: netInc }, loans }));
        const directLoans = loans.map((l, idx) => ({
          input: l,
          out: res.loans[idx],
          direct: l.kind !== "guarantee",
          priorRed: l.kind !== "guarantee" ? Math.max(0, l.beginningBalanceCents - l.beginningDebtBasisCents) : 0,
          priority: wouldRealizeRepaymentGain(
            l.repaymentCents,
            l.beginningDebtBasisCents + l.additionalLoansCents,
            l.beginningBalanceCents + l.additionalLoansCents,
          ),
        }));
        const totalRepaidRed = directLoans.reduce((s, d) => s + (d.priority ? d.priorRed : 0), 0);
        const totalUnrepaidRed = directLoans.reduce((s, d) => s + (!d.priority ? d.priorRed : 0), 0);
        const expectedRepaidTotal = Math.min(netInc, totalRepaidRed);
        const expectedUnrepaidTotal = Math.min(netInc - expectedRepaidTotal, totalUnrepaidRed);
        const actualRepaidTotal = directLoans.reduce((s, d) => s + (d.priority ? (d.out?.line23RestorationCents ?? 0) : 0), 0);
        const actualUnrepaidTotal = directLoans.reduce((s, d) => s + (!d.priority ? (d.out?.line23RestorationCents ?? 0) : 0), 0);

        expect(actualRepaidTotal).toBe(expectedRepaidTotal);
        expect(actualUnrepaidTotal).toBe(expectedUnrepaidTotal);
        expect(res.line12DebtRestorationCents).toBe(expectedRepaidTotal + expectedUnrepaidTotal);

        for (const d of directLoans) {
          const restored = d.out?.line23RestorationCents ?? 0;
          expect(restored).toBeGreaterThanOrEqual(0);
          expect(restored).toBeLessThanOrEqual(d.priorRed);
          if (!d.direct) {
            expect(restored).toBe(0);
          } else if (d.priority && netInc >= totalRepaidRed) {
            expect(restored).toBe(d.priorRed);
            expect(d.out?.line34RepaymentGainCents).toBe(0);
          } else if (!d.priority && netInc <= totalRepaidRed) {
            expect(restored).toBe(0);
          }
        }
      }),
      { numRuns: 300 },
    );
  });
});

describe("Form 7203 carryovers roll into the CarryoverLedger by entity and category", () => {
  it("records each suspended category and seeds next year's beginning stock, debt basis and carryover", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      sCorpBases: [
        {
          id: "acme",
          entityName: "Acme S Corp",
          beginningStockBasisCents: dollars(4_000),
          losses: { ordinaryBusiness: { currentCents: dollars(6_000) }, charitable: { currentCents: dollars(2_000) } },
          loans: [{ id: "note", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: dollars(1_000) }],
        },
      ],
    });
    const result = calculateReturn(input);
    const rolled = rollForward(result, input);
    const rows = rolled.carryoverLedger.entries.filter((e) => e.kind === "basis");
    expect(rows.map((e) => [e.source, e.lossCategory, e.amountCents])).toEqual([
      ["scorp:acme", "ordinaryBusiness", dollars(2_250)],
      ["scorp:acme", "charitable", dollars(750)],
    ]);
    expect(rolled.sCorpBases?.[0]).toMatchObject({
      beginningStockBasisCents: 0,
      losses: { ordinaryBusiness: { carryoverCents: dollars(2_250) }, charitable: { carryoverCents: dollars(750) } },
      loans: [{ id: "note", beginningBalanceCents: dollars(1_000), beginningDebtBasisCents: 0 }],
    });
  });

  it("surfaces entity warnings, unreported excess-basis gain and suspended losses as return warnings, never invariants", () => {
    const input = TaxReturnInputSchema.parse({
      taxYear: 2025,
      filingStatus: "single",
      sCorpBases: [
        {
          id: "acme",
          entityName: "Acme S Corp",
          beginningStockBasisCents: dollars(1_000),
          distributionsCents: dollars(2_000),
          losses: { ordinaryBusiness: { currentCents: dollars(500) } },
          loans: [{ id: "bank", kind: "guarantee", beginningBalanceCents: dollars(9_000) }],
        },
      ],
    });
    const result = calculateReturn(input);
    expect(result.invariants).toEqual([]);
    const codes = result.warnings.map((w) => w.code);
    expect(codes.filter((code) => code === "FORM_7203_GUARANTEED_DEBT_EXCLUDED")).toHaveLength(1);
    expect(codes).toContain("PASS_THROUGH_BASIS_LOSS_SUSPENDED");
    expect(codes).not.toContain("PASS_THROUGH_BASIS_GAIN_UNREPORTED");
    expect(result.federal.scheduleD.passThroughBasisLongTermGainCents).toBe(dollars(1_000));
    expect(result.warnings.find((w) => w.code === "FORM_7203_GUARANTEED_DEBT_EXCLUDED")?.message).toMatch(/^Acme S Corp: /);
  });
});

import assert from "node:assert/strict";
import { makeLineMath } from "../../src/tax/core/line-math.js";
import {
  TAX_YEARS,
  TaxReturnInputSchema,
  type Form8958StateWithholdingAllocation,
  type K1PtetElection,
  type RoundingMode,
  type TaxReturnInput,
  type TaxReturnInputDraft,
  type TaxYear,
} from "../../src/tax/core/schemas.js";
import { calculateReturn } from "../../src/tax/engine.js";
import {
  COMMUNITY_PROPERTY_INCOME_TAX_STATES,
  COMMUNITY_PROPERTY_STATE_META,
  communityPropertyMfsStateLines,
  isCommunityPropertyIncomeTaxState,
  reconcileStateCommunityEstimatedPayments,
  reconcileStateCommunityWithholding,
  type CommunityPropertyIncomeTaxState,
} from "../../src/tax/states/community-property.js";
import {
  isPtetActiveInYear,
  PTET_RULES,
  ptetOstcCreditabilityFor,
  type PtetAddbackTreatment,
  type PtetCreditRefundability,
  type PtetOstcCreditability,
} from "../../src/tax/states/ptet-rules.js";
import {
  applyPtetCreditSettlement,
  computeStatePtetSummary,
  k1PtetPaidForStateCents,
  ptetAddbackForStateCents,
  ptetOwnerCreditReceivedCents,
  resolveOutOfStatePtetForOstc,
} from "../../src/tax/states/ptet-settlement.js";
import type { FilingStateCode, StateFederalContext, StateReturnLine, StateReturnResult } from "../../src/tax/states/types.js";
import { bigLine } from "./state-oracle-math.js";

const MODES: readonly RoundingMode[] = ["cents", "wholeDollar"];

interface OraclePtetRule {
  readonly state: FilingStateCode;
  readonly hasPtet: boolean;
  readonly firstEffectiveYear?: number;
  readonly sunsetYear?: number;
  readonly addbackTreatment: PtetAddbackTreatment;
  readonly creditRefundability: PtetCreditRefundability;
  readonly carryforwardYears?: number;
  readonly ostcCreditability: PtetOstcCreditability;
}

const activeRule = (
  state: FilingStateCode,
  firstEffectiveYear: number,
  addbackTreatment: PtetAddbackTreatment,
  creditRefundability: PtetCreditRefundability,
  ostcCreditability: PtetOstcCreditability,
  carryforwardYears?: number,
): OraclePtetRule => ({
  state,
  hasPtet: true,
  firstEffectiveYear,
  addbackTreatment,
  creditRefundability,
  ...(carryforwardYears !== undefined ? { carryforwardYears } : {}),
  ostcCreditability,
});

const inactiveRule = (state: FilingStateCode, ostcCreditability: PtetOstcCreditability): OraclePtetRule => ({
  state,
  hasPtet: false,
  addbackTreatment: "none",
  creditRefundability: "none",
  ostcCreditability,
});

const ORACLE_PTET_RULES: readonly OraclePtetRule[] = [
  activeRule("AL", 2021, "none", "refundable", "allowed"),
  activeRule("AR", 2022, "exclusion", "none", "disallowed"),
  activeRule("AZ", 2022, "addback", "nonrefundable_carryforward", "substantially_similar", 5),
  activeRule("CA", 2021, "addback", "nonrefundable_carryforward", "substantially_similar", 5),
  activeRule("CO", 2018, "addback", "refundable", "allowed"),
  activeRule("CT", 2018, "addback", "refundable", "substantially_similar"),
  inactiveRule("DC", "disallowed"),
  inactiveRule("DE", "disallowed"),
  activeRule("GA", 2022, "exclusion", "none", "allowed"),
  activeRule("HI", 2023, "addback", "nonrefundable_no_carryforward", "disallowed"),
  activeRule("IA", 2022, "addback", "refundable", "allowed"),
  activeRule("ID", 2021, "addback", "refundable", "allowed"),
  activeRule("IL", 2021, "addback", "refundable", "substantially_similar"),
  activeRule("IN", 2022, "addback", "refundable", "allowed"),
  activeRule("KS", 2022, "addback", "refundable", "allowed"),
  activeRule("KY", 2022, "addback", "refundable", "substantially_similar"),
  activeRule("LA", 2019, "exclusion", "none", "allowed"),
  activeRule("MA", 2021, "addback", "refundable", "allowed"),
  activeRule("MD", 2020, "addback", "refundable", "allowed"),
  inactiveRule("ME", "disallowed"),
  activeRule("MI", 2021, "addback", "refundable", "disallowed"),
  activeRule("MN", 2021, "addback", "refundable", "allowed"),
  activeRule("MO", 2022, "addback", "nonrefundable_carryforward", "allowed"),
  activeRule("MS", 2022, "addback", "refundable", "allowed"),
  activeRule("MT", 2023, "addback", "refundable", "allowed"),
  activeRule("NC", 2022, "exclusion", "none", "disallowed"),
  inactiveRule("ND", "disallowed"),
  activeRule("NE", 2018, "addback", "refundable", "allowed"),
  activeRule("NJ", 2020, "addback", "refundable", "substantially_similar"),
  activeRule("NM", 2022, "exclusion", "none", "allowed"),
  activeRule("NY", 2021, "addback", "refundable", "substantially_similar"),
  activeRule("OH", 2022, "addback", "refundable", "allowed"),
  activeRule("OK", 2019, "exclusion", "none", "allowed"),
  activeRule("OR", 2022, "addback", "refundable", "allowed"),
  inactiveRule("PA", "allowed"),
  activeRule("RI", 2019, "addback", "refundable", "allowed"),
  activeRule("SC", 2021, "exclusion", "none", "allowed"),
  activeRule("UT", 2022, "addback", "nonrefundable_carryforward", "disallowed", 5),
  activeRule("VA", 2021, "addback", "refundable", "allowed"),
  inactiveRule("VT", "allowed"),
  activeRule("WI", 2018, "exclusion", "none", "allowed"),
  activeRule("WV", 2022, "addback", "nonrefundable_carryforward", "allowed", 5),
];

const ORACLE_CP_STATES: readonly CommunityPropertyIncomeTaxState[] = ["AZ", "CA", "ID", "LA", "NM", "WI"];

const ORACLE_CP_LABELS: Readonly<Record<CommunityPropertyIncomeTaxState, string>> = {
  AZ: "Arizona community-property MFS allocated withholding (ADOR Pub. 200)",
  CA: "California community-property MFS allocated withholding (FTB Pub. 1031)",
  ID: "Idaho community-property MFS allocated withholding (Form 40)",
  LA: "Louisiana community-property MFS allocated withholding (IT-540)",
  NM: "New Mexico community-property MFS allocated withholding (Form PIT-1)",
  WI: "Wisconsin marital-property MFS allocated withholding (DOR Pub. 109)",
};

function bigSum(values: readonly number[]): bigint {
  let acc = 0n;
  for (const v of values) acc += BigInt(v);
  return acc;
}

function bigMin(a: bigint, b: bigint): bigint {
  return a < b ? a : b;
}

function bigMax(a: bigint, b: bigint): bigint {
  return a > b ? a : b;
}

function oracleIsActive(rule: OraclePtetRule, taxYear: TaxYear): boolean {
  if (!rule.hasPtet) return false;
  if (rule.firstEffectiveYear !== undefined && taxYear < rule.firstEffectiveYear) return false;
  if (rule.sunsetYear !== undefined && taxYear > rule.sunsetYear) return false;
  return true;
}

function oraclePtetTotals(
  rule: OraclePtetRule,
  taxYear: TaxYear,
  elections: readonly K1PtetElection[],
  mode: RoundingMode,
): { activeInYear: boolean; entityPaidCents: number; ownerCreditCents: number; addbackCents: number } {
  const activeInYear = oracleIsActive(rule, taxYear);
  if (elections.length === 0 || !activeInYear) {
    return { activeInYear, entityPaidCents: 0, ownerCreditCents: 0, addbackCents: 0 };
  }
  const entityPaid = bigSum(elections.map((e) => bigLine(e.entityPtetPaidCents, mode)));
  const ownerCredit = bigSum(elections.map((e) => bigLine(e.ownerCreditCents, mode)));
  const addback =
    rule.addbackTreatment === "addback"
      ? bigSum(elections.map((e) => bigLine(e.federalDeductionAddbackCents ?? e.entityPtetPaidCents, mode)))
      : 0n;
  return {
    activeInYear,
    entityPaidCents: Number(entityPaid),
    ownerCreditCents: Number(ownerCredit),
    addbackCents: Number(addback),
  };
}

function makeSyntheticStateResult(
  code: FilingStateCode,
  totalTaxCents: number,
  withheldCents: number,
  includeLine76 = false,
): StateReturnResult {
  const balance = BigInt(withheldCents) - BigInt(totalTaxCents);
  const refundCents = Number(bigMax(0n, balance));
  const amountOwedCents = Number(bigMax(0n, -balance));
  const lines: StateReturnLine[] = [
    { line: "1", label: "Taxable income", amountCents: totalTaxCents * 10 },
    { line: "2", label: "State tax", amountCents: totalTaxCents },
    ...(includeLine76 ? [{ line: "76", label: "Total payments", amountCents: withheldCents }] : []),
    {
      line: "99",
      label: balance >= 0n ? `${code} refund` : `${code} amount owed`,
      amountCents: Number(balance < 0n ? -balance : balance),
    },
  ];
  return {
    code,
    name: code,
    status: "calculated",
    residency: "full_year",
    taxableIncomeCents: totalTaxCents * 10,
    totalTaxCents,
    withheldCents,
    estimatedPaymentsCents: 0,
    refundCents,
    amountOwedCents,
    lines,
    warnings: [],
  };
}

function verifyPtetRulesAndSettlement(): number {
  let checks = 0;

  const actualKeys = Object.keys(PTET_RULES).sort((a, b) => a.localeCompare(b));
  const oracleKeys = ORACLE_PTET_RULES.map((r) => r.state).sort((a, b) => a.localeCompare(b));
  assert.equal(ORACLE_PTET_RULES.length, 42, "expected 42 PTET jurisdictions in oracle");
  assert.deepEqual(actualKeys, oracleKeys, "PTET_RULES keys drifted from independent 42-jurisdiction oracle");
  checks++;

  for (const rule of ORACLE_PTET_RULES) {
    const actual = PTET_RULES[rule.state];
    assert.ok(actual, `missing PTET_RULES entry for ${rule.state}`);
    assert.equal(actual.hasPtet, rule.hasPtet, `${rule.state} hasPtet`);
    assert.equal(actual.firstEffectiveYear, rule.firstEffectiveYear, `${rule.state} firstEffectiveYear`);
    assert.equal(actual.sunsetYear, rule.sunsetYear, `${rule.state} sunsetYear`);
    assert.equal(actual.addbackTreatment, rule.addbackTreatment, `${rule.state} addbackTreatment`);
    assert.equal(actual.creditRefundability, rule.creditRefundability, `${rule.state} creditRefundability`);
    assert.equal(actual.carryforwardYears, rule.carryforwardYears, `${rule.state} carryforwardYears`);
    assert.equal(actual.ostcCreditability, rule.ostcCreditability, `${rule.state} ostcCreditability`);
    assert.equal(ptetOstcCreditabilityFor(rule.state), rule.ostcCreditability, `${rule.state} ostcCreditability fn`);
    for (const taxYear of TAX_YEARS) {
      assert.equal(
        isPtetActiveInYear(rule.state, taxYear),
        oracleIsActive(rule, taxYear),
        `${rule.state}/${taxYear} isPtetActiveInYear`,
      );
      checks++;
    }
  }

  for (const rule of ORACLE_PTET_RULES) {
    for (const mode of MODES) {
      const math = makeLineMath(mode);
      const elections: K1PtetElection[] = [
        { state: rule.state, entityPtetPaidCents: 312_350, ownerCreditCents: 300_050 },
        { state: rule.state, entityPtetPaidCents: 187_649, ownerCreditCents: 150_049, federalDeductionAddbackCents: 199_951 },
      ];
      const input2025: Pick<TaxReturnInput, "taxYear" | "k1s"> = {
        taxYear: 2025,
        k1s: [
          {
            id: "k1-1",
            entityName: "Alpha LP",
            entityType: "P",
            owner: "primary",
            ordinaryIncomeCents: 5_000_000,
            netRentalIncomeCents: 0,
            guaranteedPaymentsCents: 0,
            interestCents: 0,
            ordinaryDividendsCents: 0,
            qualifiedDividendsCents: 0,
            shortTermCapGainCents: 0,
            longTermCapGainCents: 0,
            section179DeductionCents: 0,
            selfEmploymentEarningsCents: 0,
            qbiIncomeCents: 0,
            qbiW2WagesCents: 0,
            qbiUbiaCents: 0,
            isSstb: false,
            ptetElections: elections,
          },
        ],
      };

      const expectedSummary = oraclePtetTotals(rule, 2025, elections, mode);
      const actualSummary = computeStatePtetSummary(input2025, rule.state, math);
      assert.equal(actualSummary.hasElections, true, `${rule.state}/${mode} hasElections`);
      assert.equal(actualSummary.activeInYear, expectedSummary.activeInYear, `${rule.state}/${mode} activeInYear`);
      assert.equal(actualSummary.entityPtetPaidCents, expectedSummary.entityPaidCents, `${rule.state}/${mode} entityPtetPaidCents`);
      assert.equal(actualSummary.ownerCreditCents, expectedSummary.ownerCreditCents, `${rule.state}/${mode} ownerCreditCents`);
      assert.equal(actualSummary.addbackCents, expectedSummary.addbackCents, `${rule.state}/${mode} addbackCents`);
      assert.equal(ptetAddbackForStateCents(input2025, rule.state, math), expectedSummary.addbackCents, `${rule.state}/${mode} ptetAddbackForStateCents`);
      const expectedRawPaid = Number(bigSum(elections.map((e) => bigLine(e.entityPtetPaidCents, mode))));
      assert.equal(k1PtetPaidForStateCents(input2025, rule.state, math), expectedRawPaid, `${rule.state}/${mode} k1PtetPaidForStateCents`);
      checks++;

      const scenarios: readonly { label: string; preTax: number; withheld: number; year: TaxYear }[] = [
        { label: "partial", preTax: 800_000, withheld: 100_000, year: 2025 },
        { label: "exact", preTax: expectedSummary.ownerCreditCents, withheld: 0, year: 2025 },
        { label: "excess_flip", preTax: 200_000, withheld: 50_000, year: 2025 },
        ...(rule.firstEffectiveYear && rule.firstEffectiveYear > 2022
          ? [{ label: "pre_effective", preTax: 200_000, withheld: 50_000, year: 2022 as const }]
          : []),
      ];

      for (const scenario of scenarios) {
        const scenarioInput: Pick<TaxReturnInput, "taxYear" | "k1s"> = { ...input2025, taxYear: scenario.year };
        const totals = oraclePtetTotals(rule, scenario.year, elections, mode);
        const includeLine76 = rule.state === "NY";
        const base = makeSyntheticStateResult(rule.state, scenario.preTax, scenario.withheld, includeLine76);
        const settled = applyPtetCreditSettlement(base, scenarioInput, math);

        const expectedOwnerReceived =
          rule.creditRefundability === "none"
            ? 0
            : rule.creditRefundability === "refundable"
              ? totals.ownerCreditCents
              : Number(bigMin(BigInt(totals.ownerCreditCents), bigMax(0n, BigInt(scenario.preTax))));
        assert.equal(
          ptetOwnerCreditReceivedCents(scenarioInput, rule.state, scenario.preTax, math),
          expectedOwnerReceived,
          `${rule.state}/${mode}/${scenario.label} ptetOwnerCreditReceivedCents`,
        );

        if (!totals.activeInYear) {
          assert.equal(settled.totalTaxCents, base.totalTaxCents, `${rule.state}/${mode}/${scenario.label} inactive totalTaxCents`);
          assert.equal(settled.refundCents, base.refundCents, `${rule.state}/${mode}/${scenario.label} inactive refundCents`);
          assert.equal(settled.amountOwedCents, base.amountOwedCents, `${rule.state}/${mode}/${scenario.label} inactive amountOwedCents`);
          assert.equal(settled.refundableCreditsCents, base.refundableCreditsCents, `${rule.state}/${mode}/${scenario.label} inactive refundableCreditsCents`);
          assert.ok(
            settled.warnings.some((w) => w.code === "STATE_PTET_INACTIVE_YEAR"),
            `${rule.state}/${mode}/${scenario.label} missing STATE_PTET_INACTIVE_YEAR`,
          );
          assert.equal(settled.lines.filter((l) => l.line.startsWith("PTET-")).length, 0, `${rule.state}/${mode}/${scenario.label} unexpected PTET lines`);
          checks++;
          continue;
        }

        const credit = rule.creditRefundability === "none" ? 0n : BigInt(totals.ownerCreditCents);
        const preTax = BigInt(base.totalTaxCents);
        const applied = bigMin(preTax, credit);
        const remainder = credit - applied;
        const excessRefundable = rule.creditRefundability === "refundable" ? remainder : 0n;
        const carryforward = rule.creditRefundability === "nonrefundable_carryforward" ? remainder : 0n;
        const expired = rule.creditRefundability === "nonrefundable_no_carryforward" ? remainder : 0n;
        const totalBenefit = applied + excessRefundable;
        const expectedTax = preTax - applied;
        const prevBalance = BigInt(base.refundCents) - BigInt(base.amountOwedCents);
        const newBalance = prevBalance + totalBenefit;

        assert.equal(settled.totalTaxCents, Number(expectedTax), `${rule.state}/${mode}/${scenario.label} totalTaxCents`);
        assert.equal(settled.refundCents, Number(bigMax(0n, newBalance)), `${rule.state}/${mode}/${scenario.label} refundCents`);
        assert.equal(settled.amountOwedCents, Number(bigMax(0n, -newBalance)), `${rule.state}/${mode}/${scenario.label} amountOwedCents`);
        assert.equal(settled.ptetAddbackCents ?? 0, 0, `${rule.state}/${mode}/${scenario.label} no synthetic ptetAddbackCents`);
        assert.equal(settled.ptetCreditAppliedCents ?? 0, Number(applied), `${rule.state}/${mode}/${scenario.label} ptetCreditAppliedCents`);
        assert.equal(settled.ptetCreditRefundableCents ?? 0, Number(excessRefundable), `${rule.state}/${mode}/${scenario.label} ptetCreditRefundableCents`);
        assert.equal(settled.ptetCreditCarryforwardCents ?? 0, Number(carryforward), `${rule.state}/${mode}/${scenario.label} ptetCreditCarryforwardCents`);
        assert.equal(settled.refundableCreditsCents ?? 0, Number(excessRefundable), `${rule.state}/${mode}/${scenario.label} refundableCreditsCents`);
        assert.equal(applied + excessRefundable + carryforward + expired, credit, `${rule.state}/${mode}/${scenario.label} credit conservation`);

        const addLine = settled.lines.find((l) => l.line === "PTET-ADD");
        assert.equal(addLine, undefined, `${rule.state}/${mode}/${scenario.label} no synthetic PTET-ADD`);

        const crLine = settled.lines.find((l) => l.line === "PTET-CR");
        if (credit > 0n) {
          assert.equal(crLine?.amountCents, Number(totalBenefit), `${rule.state}/${mode}/${scenario.label} PTET-CR`);
        } else {
          assert.equal(crLine, undefined, `${rule.state}/${mode}/${scenario.label} unexpected PTET-CR`);
        }

        const cfLine = settled.lines.find((l) => l.line === "PTET-CF");
        const hasCfWarning = settled.warnings.some((w) => w.code === "STATE_PTET_CREDIT_CARRYFORWARD");
        if (carryforward > 0n) {
          assert.equal(cfLine?.amountCents, Number(carryforward), `${rule.state}/${mode}/${scenario.label} PTET-CF`);
          assert.equal(hasCfWarning, true, `${rule.state}/${mode}/${scenario.label} missing carryforward warning`);
          if (rule.carryforwardYears !== undefined) {
            assert.ok(cfLine?.label.includes(`(${rule.carryforwardYears}-year limit)`), `${rule.state} PTET-CF year limit label`);
          }
        } else {
          assert.equal(cfLine, undefined, `${rule.state}/${mode}/${scenario.label} unexpected PTET-CF`);
          assert.equal(hasCfWarning, false, `${rule.state}/${mode}/${scenario.label} unexpected carryforward warning`);
        }

        const balanceLine = settled.lines.find((l) => l.line === "99");
        assert.ok(balanceLine, `${rule.state}/${mode}/${scenario.label} missing balance line`);
        if (totalBenefit > 0n) {
          const expectedSuffix = newBalance >= 0n ? "refund" : "amount owed";
          assert.ok(balanceLine.label.toLowerCase().endsWith(expectedSuffix), `${rule.state}/${mode}/${scenario.label} balance label flip`);
          assert.equal(balanceLine.amountCents, Number(newBalance < 0n ? -newBalance : newBalance), `${rule.state}/${mode}/${scenario.label} balance amount`);
        }

        if (includeLine76) {
          const line76 = settled.lines.find((l) => l.line === "76");
          assert.equal(line76?.amountCents, Number(BigInt(scenario.withheld) + excessRefundable), `NY/${mode}/${scenario.label} line 76`);
        }
        checks++;
      }

      const otherState: FilingStateCode = rule.state === "NY" ? "CA" : "NY";
      const explicitReported = 250_050;
      const expectedReported = bigLine(explicitReported, mode);
      const warningsMap = new Map<FilingStateCode, { code: string; message: string }[]>();
      const ostcExplicit = resolveOutOfStatePtetForOstc(rule.state, otherState, { k1s: [] }, explicitReported, math, warningsMap);
      const expectedEligible = rule.ostcCreditability === "disallowed" ? 0 : expectedReported;
      const expectedOstcWarn =
        rule.ostcCreditability === "disallowed"
          ? "STATE_OSTC_PTET_DISALLOWED"
          : rule.ostcCreditability === "substantially_similar"
            ? "STATE_OSTC_PTET_SIMILARITY_REVIEW"
            : undefined;
      assert.equal(ostcExplicit.reportedPtetPaidCents, expectedReported, `${rule.state}/${mode} OSTC explicit reported`);
      assert.equal(ostcExplicit.eligiblePtetPaidCents, expectedEligible, `${rule.state}/${mode} OSTC explicit eligible`);
      assert.equal(ostcExplicit.creditability, rule.ostcCreditability, `${rule.state}/${mode} OSTC creditability`);
      assert.equal(ostcExplicit.warning?.code, expectedOstcWarn, `${rule.state}/${mode} OSTC warning code`);

      const ostcZero = resolveOutOfStatePtetForOstc(rule.state, otherState, { k1s: [] }, 0, math, warningsMap);
      assert.equal(ostcZero.reportedPtetPaidCents, 0, `${rule.state}/${mode} OSTC zero reported`);
      assert.equal(ostcZero.eligiblePtetPaidCents, 0, `${rule.state}/${mode} OSTC zero eligible`);
      assert.equal(ostcZero.warning, undefined, `${rule.state}/${mode} OSTC zero warning`);

      const k1OtherInput: Pick<TaxReturnInput, "k1s"> = {
        k1s: [
          {
            id: "k1-ostc",
            entityName: "Beta LLC",
            entityType: "S",
            owner: "primary",
            ordinaryIncomeCents: 1_000_000,
            netRentalIncomeCents: 0,
            guaranteedPaymentsCents: 0,
            interestCents: 0,
            ordinaryDividendsCents: 0,
            qualifiedDividendsCents: 0,
            shortTermCapGainCents: 0,
            longTermCapGainCents: 0,
            section179DeductionCents: 0,
            selfEmploymentEarningsCents: 0,
            qbiIncomeCents: 0,
            qbiW2WagesCents: 0,
            qbiUbiaCents: 0,
            isSstb: false,
            ptetElections: [{ state: otherState, entityPtetPaidCents: 125_050, ownerCreditCents: 125_050 }],
          },
        ],
      };
      const ostcK1 = resolveOutOfStatePtetForOstc(rule.state, otherState, k1OtherInput, undefined, math);
      const expectedK1Reported = bigLine(125_050, mode);
      assert.equal(ostcK1.reportedPtetPaidCents, expectedK1Reported, `${rule.state}/${mode} OSTC K1 reported`);
      assert.equal(
        ostcK1.eligiblePtetPaidCents,
        rule.ostcCreditability === "disallowed" ? 0 : expectedK1Reported,
        `${rule.state}/${mode} OSTC K1 eligible`,
      );
      checks++;

      const baseDraft: TaxReturnInputDraft = {
        taxYear: 2025,
        filingStatus: "single",
        state: rule.state,
        roundingMode: mode,
        w2s: [{ id: "w1", employer: "Synthetic", owner: "primary", state: rule.state, box1WagesCents: 15_000_000, box2FedWithheldCents: 0, box17StateWithheldCents: 100_000 }],
        ptetNotElectedConfirmed: true,
      };
      const baseRes = calculateReturn(baseDraft);
      const ptetRes = calculateReturn({
        ...baseDraft,
        ptetNotElectedConfirmed: false,
        k1s: [
          {
            id: "k1-e2e",
            entityName: "Gamma LP",
            entityType: "P",
            owner: "primary",
            ordinaryIncomeCents: 0,
            ptetElections: [{ state: rule.state, entityPtetPaidCents: 300_050, ownerCreditCents: 2_500_050 }],
          },
        ],
      });
      assert.equal(ptetRes.state.status, "calculated", `${rule.state}/${mode} e2e calculated`);
      if (!rule.hasPtet) {
        assert.equal(ptetRes.state.totalTaxCents, baseRes.state.totalTaxCents, `${rule.state}/${mode} e2e inactive tax`);
        assert.equal(ptetRes.state.refundCents, baseRes.state.refundCents, `${rule.state}/${mode} e2e inactive refund`);
        assert.equal(ptetRes.state.amountOwedCents, baseRes.state.amountOwedCents, `${rule.state}/${mode} e2e inactive owed`);
        assert.ok(ptetRes.state.warnings.some((w) => w.code === "STATE_PTET_INACTIVE_YEAR"), `${rule.state}/${mode} e2e inactive warning`);
      } else {
        const expectedCredit = rule.creditRefundability === "none" ? 0n : BigInt(bigLine(2_500_050, mode));
        const applied = BigInt(ptetRes.state.ptetCreditAppliedCents ?? 0);
        const refundable = BigInt(ptetRes.state.ptetCreditRefundableCents ?? 0);
        const carry = BigInt(ptetRes.state.ptetCreditCarryforwardCents ?? 0);
        if (rule.creditRefundability === "nonrefundable_no_carryforward") {
          assert.ok(applied <= expectedCredit, `${rule.state}/${mode} e2e nonrefundable_no_carryforward cap`);
          assert.equal(refundable, 0n, `${rule.state}/${mode} e2e nonrefundable_no_carryforward has 0 refundable`);
          assert.equal(carry, 0n, `${rule.state}/${mode} e2e nonrefundable_no_carryforward has 0 carryforward`);
        } else {
          assert.equal(applied + refundable + carry, expectedCredit, `${rule.state}/${mode} e2e credit conservation`);
          if (rule.creditRefundability === "refundable") {
            assert.equal(carry, 0n, `${rule.state}/${mode} e2e refundable has 0 carryforward`);
          } else {
            assert.equal(refundable, 0n, `${rule.state}/${mode} e2e nonrefundable has 0 refundable`);
          }
        }
        const expectedAddback = rule.addbackTreatment === "addback" ? bigLine(300_050, mode) : 0;
        assert.equal(ptetRes.state.ptetAddbackCents ?? 0, expectedAddback, `${rule.state}/${mode} e2e addback`);
      }
      checks++;
    }
  }

  return checks;
}

function oracleSplitCommunity(allocation: Form8958StateWithholdingAllocation): {
  totalCents: number;
  taxpayerCents: number;
  spouseCents: number;
} {
  if ("ownershipItems" in allocation) {
    let tpSep = 0n;
    let spSep = 0n;
    let comm = 0n;
    for (const item of allocation.ownershipItems) {
      const amt = BigInt(item.amountCents);
      if (item.ownership === "taxpayer") tpSep += amt;
      else if (item.ownership === "spouse") spSep += amt;
      else comm += amt;
    }
    const spouseHalf = comm / 2n;
    const taxpayer = tpSep + comm - spouseHalf;
    const spouse = spSep + spouseHalf;
    const total = tpSep + spSep + comm;
    return { totalCents: Number(total), taxpayerCents: Number(taxpayer), spouseCents: Number(spouse) };
  }
  return { totalCents: allocation.totalCents, taxpayerCents: allocation.taxpayerCents, spouseCents: allocation.spouseCents };
}

function oracleReconcileCommunity(
  reportedCents: number,
  allocation: Form8958StateWithholdingAllocation | undefined,
  federalComplete: boolean,
) {
  if (!allocation) {
    return {
      applies: true,
      hasAllocation: false,
      totalCents: 0,
      taxpayerCents: 0,
      spouseCents: 0,
      allocatedSumCents: 0,
      discrepancyCents: 0,
      balanced: false,
      nonNegative: true,
      reportedCents,
      coversReported: false,
      isComplete: false,
    };
  }
  const { totalCents, taxpayerCents, spouseCents } = oracleSplitCommunity(allocation);
  const allocatedSum = BigInt(taxpayerCents) + BigInt(spouseCents);
  const discrepancy = allocatedSum - BigInt(totalCents);
  const balanced = discrepancy === 0n;
  const nonNegative = totalCents >= 0 && taxpayerCents >= 0 && spouseCents >= 0;
  const coversReported = BigInt(totalCents) >= BigInt(reportedCents);
  return {
    applies: true,
    hasAllocation: true,
    totalCents,
    taxpayerCents,
    spouseCents,
    allocatedSumCents: Number(allocatedSum),
    discrepancyCents: Number(discrepancy),
    balanced,
    nonNegative,
    reportedCents,
    coversReported,
    isComplete: federalComplete && balanced && nonNegative && coversReported,
  };
}

function makeFederalContext(isComplete: boolean): Pick<StateFederalContext, "form8958"> {
  return {
    form8958: {
      applies: true,
      isComplete,
      spouseAllocationConfirmed: isComplete,
      allRowsBalanced: isComplete,
      coversReportedIncome: isComplete,
      missingCategories: [],
      totalAmountCents: 0,
      totalTaxpayerAllocatedCents: 0,
      totalSpouseAllocatedCents: 0,
      lines: [],
    },
  };
}

function verifyCommunityPropertyOracles(): number {
  let checks = 0;

  assert.equal(COMMUNITY_PROPERTY_INCOME_TAX_STATES.size, 6, "expected 6 community-property income tax states");
  for (const state of ORACLE_CP_STATES) {
    assert.equal(isCommunityPropertyIncomeTaxState(state), true, `${state} should be CP income-tax state`);
    assert.equal(COMMUNITY_PROPERTY_STATE_META[state].lineCode, "CP", `${state} lineCode`);
    assert.equal(COMMUNITY_PROPERTY_STATE_META[state].lineLabel, ORACLE_CP_LABELS[state], `${state} lineLabel`);
    checks++;
  }
  assert.equal(isCommunityPropertyIncomeTaxState("NY"), false, "NY is not a CP state");
  assert.equal(isCommunityPropertyIncomeTaxState("TX"), false, "TX is not a CP income-tax state");
  checks++;

  const oddOwnership: Form8958StateWithholdingAllocation = {
    ownershipItems: [
      { ownership: "community", amountCents: 100_001 },
      { ownership: "taxpayer", amountCents: 25_000 },
      { ownership: "spouse", amountCents: 10_000 },
    ],
  };
  const evenOwnership: Form8958StateWithholdingAllocation = {
    ownershipItems: [
      { ownership: "community", amountCents: 100_050 },
      { ownership: "taxpayer", amountCents: 20_000 },
    ],
  };
  const explicitBalanced: Form8958StateWithholdingAllocation = {
    totalCents: 135_001,
    taxpayerCents: 75_001,
    spouseCents: 60_000,
  };
  const explicitUnbalanced: Form8958StateWithholdingAllocation = {
    totalCents: 135_001,
    taxpayerCents: 75_000,
    spouseCents: 60_000,
  };
  const explicitUnderReported: Form8958StateWithholdingAllocation = {
    totalCents: 100_000,
    taxpayerCents: 50_000,
    spouseCents: 50_000,
  };
  const explicitNegative: Form8958StateWithholdingAllocation = {
    totalCents: 135_001,
    taxpayerCents: 140_001,
    spouseCents: -5_000,
  };

  const cases: readonly {
    label: string;
    reported: number;
    allocation: Form8958StateWithholdingAllocation | undefined;
    federalComplete: boolean;
  }[] = [
    { label: "odd_ownership_complete", reported: 135_001, allocation: oddOwnership, federalComplete: true },
    { label: "odd_ownership_fed_incomplete", reported: 135_001, allocation: oddOwnership, federalComplete: false },
    { label: "even_ownership_complete", reported: 120_050, allocation: evenOwnership, federalComplete: true },
    { label: "explicit_balanced", reported: 135_001, allocation: explicitBalanced, federalComplete: true },
    { label: "explicit_unbalanced", reported: 135_001, allocation: explicitUnbalanced, federalComplete: true },
    { label: "explicit_under_reported", reported: 135_001, allocation: explicitUnderReported, federalComplete: true },
    { label: "explicit_negative", reported: 135_001, allocation: explicitNegative, federalComplete: true },
    { label: "missing_allocation", reported: 135_001, allocation: undefined, federalComplete: true },
  ];

  for (const state of ORACLE_CP_STATES) {
    for (const mode of MODES) {
      const math = makeLineMath(mode);
      for (const tc of cases) {
        const parsed = TaxReturnInputSchema.parse({
          taxYear: 2025,
          filingStatus: "mfs",
          state,
          roundingMode: mode,
          w2s: [
            {
              id: "w-cp",
              employer: "CP Co",
              owner: "primary",
              state,
              box1WagesCents: 10_000_000,
              box2FedWithheldCents: 0,
              box17StateWithheldCents: tc.reported,
            },
          ],
          stateEstimatedPaymentsCents: { [state]: tc.reported },
          ...(tc.allocation
            ? {
                form8958: {
                  spouseAllocationConfirmed: tc.federalComplete,
                  stateWithholding: { [state]: tc.allocation },
                  stateEstimatedPayments: { [state]: tc.allocation },
                },
              }
            : {}),
        });
        const federal = makeFederalContext(tc.federalComplete);
        const expected = oracleReconcileCommunity(tc.reported, tc.allocation, tc.federalComplete);
        const actualWh = reconcileStateCommunityWithholding(parsed, state, federal);
        assert.deepEqual(actualWh, expected, `${state}/${mode}/${tc.label} withholding reconciliation`);

        const actualEst = reconcileStateCommunityEstimatedPayments(parsed, state, federal);
        assert.deepEqual(actualEst, expected, `${state}/${mode}/${tc.label} estimated reconciliation`);

        const lines = communityPropertyMfsStateLines(parsed, state, federal, math);
        if (expected.isComplete) {
          assert.deepEqual(
            lines,
            [{ line: "CP", label: ORACLE_CP_LABELS[state], amountCents: bigLine(expected.taxpayerCents, mode) }],
            `${state}/${mode}/${tc.label} CP line`,
          );
        } else {
          assert.deepEqual(lines, [], `${state}/${mode}/${tc.label} incomplete should emit no CP line`);
        }
        checks++;
      }

      const singleInput = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "single",
        state,
        roundingMode: mode,
      });
      assert.equal(reconcileStateCommunityWithholding(singleInput, state, makeFederalContext(true)).applies, false);
      assert.equal(reconcileStateCommunityEstimatedPayments(singleInput, state, makeFederalContext(true)).applies, false);

      const zeroEstMfs = TaxReturnInputSchema.parse({
        taxYear: 2025,
        filingStatus: "mfs",
        state,
        roundingMode: mode,
      });
      assert.equal(reconcileStateCommunityEstimatedPayments(zeroEstMfs, state, makeFederalContext(true)).applies, false);

      const e2eRes = calculateReturn({
        taxYear: 2025,
        filingStatus: "mfs",
        state,
        roundingMode: mode,
        w2s: [
          {
            id: "w-e2e",
            employer: "CP E2E",
            owner: "primary",
            state,
            box1WagesCents: 10_000_000,
            box2FedWithheldCents: 0,
            box17StateWithheldCents: 135_001,
          },
        ],
        form8958: {
          spouseAllocationConfirmed: true,
          wages: { totalCents: 20_000_000, taxpayerCents: 10_000_000, spouseCents: 10_000_000 },
          stateWithholding: { [state]: oddOwnership },
        },
      });
      const expectedSplit = oracleSplitCommunity(oddOwnership);
      assert.equal(expectedSplit.taxpayerCents, 75_001, "odd-cent community split assigns extra cent to taxpayer");
      assert.equal(expectedSplit.spouseCents, 60_000, "odd-cent community split assigns floor half to spouse");
      const cpLine = e2eRes.state.lines.find((l) => l.line === "CP");
      assert.deepEqual(
        cpLine,
        { line: "CP", label: ORACLE_CP_LABELS[state], amountCents: bigLine(expectedSplit.taxpayerCents, mode) },
        `${state}/${mode} e2e CP line`,
      );
      checks++;
    }
  }

  return checks;
}

export function verifyPtetAndCommunityPropertyOracles(): number {
  return verifyPtetRulesAndSettlement() + verifyCommunityPropertyOracles();
}

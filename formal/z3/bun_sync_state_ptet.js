import { makeLineMath } from "../../src/tax/core/line-math.ts";
import { TaxReturnInputSchema } from "../../src/tax/core/schemas.ts";
import {
  computeOutOfStatePtetAddback,
  eligibleK1sForFilingStatus,
  reconcilePtetAddbackSettlement,
  updateBalanceLines,
  withConfirmedOstcStates,
} from "../../src/tax/states/ptet-out-of-state.ts";
import * as ptet from "../../src/tax/states/ptet-settlement.ts";
import { applyPtetCreditSettlement, computeStatePtetSummary, resolveOutOfStatePtetForOstc } from "../../src/tax/states/ptet-settlement.ts";

function makeK1(id, owner, elections) {
  return {
    id,
    entityName: `Z3 ${id}`,
    entityType: "P",
    owner,
    ordinaryIncomeCents: 0,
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
  };
}

function settlement(vector) {
  const math = makeLineMath(vector.mode);
  const balance = vector.prevRefundCents - vector.prevOwedCents;
  const baseState = {
    code: vector.state,
    name: vector.state,
    status: "calculated",
    residency: "full_year",
    taxableIncomeCents: vector.preTaxCents * 10,
    totalTaxCents: vector.preTaxCents,
    withheldCents: vector.preTaxCents + balance,
    estimatedPaymentsCents: 0,
    refundCents: vector.prevRefundCents,
    amountOwedCents: vector.prevOwedCents,
    ...(vector.prevRefundableCreditsCents > 0 ? { refundableCreditsCents: vector.prevRefundableCreditsCents } : {}),
    lines: [
      {
        line: "99",
        label: balance >= 0 ? `${vector.state} refund` : `${vector.state} amount owed`,
        amountCents: Math.abs(balance),
      },
    ],
    warnings: [],
  };
  const input = {
    taxYear: vector.taxYear,
    k1s: vector.hasElections
      ? [
          {
            id: "k1-z3",
            entityName: "Z3 LP",
            entityType: "P",
            owner: "primary",
            ordinaryIncomeCents: 0,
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
            ptetElections: [
              {
                state: vector.state,
                entityPtetPaidCents: vector.addbackRawCents,
                ownerCreditCents: vector.ownerCreditCents,
                federalDeductionAddbackCents: vector.addbackRawCents,
              },
            ],
          },
        ]
      : [],
  };
  const summary = computeStatePtetSummary(input, vector.state, math);
  const settled = applyPtetCreditSettlement(baseState, input, math);
  const actual = {
    addbackCents: summary.addbackCents,
    appliedToTaxCents: settled.ptetCreditAppliedCents ?? 0,
    excessRefundableCents: settled.ptetCreditRefundableCents ?? 0,
    carryforwardCents: settled.ptetCreditCarryforwardCents ?? 0,
    totalBenefitCents: (settled.ptetCreditAppliedCents ?? 0) + (settled.ptetCreditRefundableCents ?? 0),
    newTotalTaxCents: settled.totalTaxCents,
    newRefundableCreditsCents: settled.refundableCreditsCents ?? 0,
    newRefundCents: settled.refundCents,
    newAmountOwedCents: settled.amountOwedCents,
    inactiveWarning: settled.warnings.some((w) => w.code === "STATE_PTET_INACTIVE_YEAR") ? 1 : 0,
    carryforwardWarning: settled.warnings.some((w) => w.code === "STATE_PTET_CREDIT_CARRYFORWARD") ? 1 : 0,
  };
  return actual;
}

function ostc(vector) {
  const math = makeLineMath(vector.mode);
  const res = resolveOutOfStatePtetForOstc(vector.claimingState, vector.otherState, { k1s: [] }, vector.reportedCents, math);
  const actual = {
    reportedPtetPaidCents: res.reportedPtetPaidCents,
    eligiblePtetPaidCents: res.eligiblePtetPaidCents,
    warnDisallowed: res.warning?.code === "STATE_OSTC_PTET_DISALLOWED" ? 1 : 0,
    warnSimilar: res.warning?.code === "STATE_OSTC_PTET_SIMILARITY_REVIEW" ? 1 : 0,
  };
  return actual;
}

function outOfState(vector) {
  const math = makeLineMath(vector.mode);
  const primaryElections = [];
  if (vector.k1InStateCents > 0) {
    primaryElections.push({
      state: vector.inStateElectionState ?? vector.state,
      entityPtetPaidCents: vector.k1InStateCents,
      ownerCreditCents: 0,
      federalDeductionAddbackCents: vector.k1InStateCents,
    });
  }
  if (vector.k1APrimaryCents > 0 || vector.k1APrimaryPresent) {
    primaryElections.push({
      state: vector.sourceAElectionState ?? vector.sourceA,
      entityPtetPaidCents: vector.k1APrimaryCents,
      ownerCreditCents: 0,
      federalDeductionAddbackCents: vector.k1APrimaryCents,
    });
  }
  if (vector.k1BPrimaryCents > 0 || vector.k1BPrimaryPresent) {
    primaryElections.push({
      state: vector.sourceB,
      entityPtetPaidCents: vector.k1BPrimaryCents,
      ownerCreditCents: 0,
      federalDeductionAddbackCents: vector.k1BPrimaryCents,
    });
  }
  const k1s = [];
  if (primaryElections.length > 0) k1s.push(makeK1("k1-p", "primary", primaryElections));
  if (vector.k1ASpouseCents > 0 || vector.k1ASpousePresent) {
    k1s.push(
      makeK1("k1-s", "spouse", [
        {
          state: vector.sourceAElectionState ?? vector.sourceA,
          entityPtetPaidCents: vector.k1ASpouseCents,
          ownerCreditCents: 0,
          federalDeductionAddbackCents: vector.k1ASpouseCents,
        },
      ]),
    );
  }
  const otherStateCredits = [];
  if (vector.ostcACents > 0) {
    otherStateCredits.push({ otherState: vector.sourceA, incomeTaxedCents: 1_000_000, taxPaidCents: 0, entityLevelPtetPaidCents: vector.ostcACents });
  }
  if (vector.ostcBCents > 0) {
    otherStateCredits.push({ otherState: vector.sourceB, incomeTaxedCents: 1_000_000, taxPaidCents: 0, entityLevelPtetPaidCents: vector.ostcBCents });
  }
  const baseInput = {
    taxYear: vector.taxYear ?? 2025,
    filingStatus: vector.filingStatus,
    state: vector.state,
    partYearStates: [{ state: vector.state, residency: vector.residency, otherStateCredits }],
    k1s,
  };
  const confirmed = new Set();
  if (vector.confirmedA) confirmed.add(vector.sourceA);
  if (vector.confirmedB) confirmed.add(vector.sourceB);
  const res = vector.useHelper
    ? computeOutOfStatePtetAddback(withConfirmedOstcStates(baseInput, confirmed), vector.state, math)
    : computeOutOfStatePtetAddback(baseInput, vector.state, math, confirmed);
  const unscoped = vector.useHelper && (vector.treatment === 1 || vector.treatment === 3)
    ? computeOutOfStatePtetAddback(baseInput, vector.state, math).outOfStateAddbackCents
    : 0;
  const actual = {
    unscoped,
    outOfStateAddbackCents: res.outOfStateAddbackCents,
    spouseOutOfStateAddbackCents: res.spouseOutOfStateAddbackCents,
    ostcOnlyA: res.ostcOnlyStates.includes(vector.sourceA) ? 1 : 0,
    ostcOnlyB: res.ostcOnlyStates.includes(vector.sourceB) ? 1 : 0,
    ostcOnlyCount: res.ostcOnlyStates.length,
  };
  return actual;
}

function reconcile(vector) {
  const combinedTotal = vector.inStateAddbackCents + vector.outOfStateAddbackCents;
  const lines = vector.hasCombinedLine
    ? [{ line: "PTET-ADD", label: `${vector.state} PTET addback`, amountCents: combinedTotal }]
    : [];
  const stateObj = { code: vector.state, ptetAddbackCents: vector.appliedAddbackCents, lines };
  const res = reconcilePtetAddbackSettlement(stateObj, vector.inStateAddbackCents, vector.outOfStateAddbackCents, vector.ostcOnlyStates);
  const actual = {
    appliedAddbackCents: res.addbackFields.ptetAddbackCents ?? 0,
    appliedInStateCents: res.addbackFields.inStatePtetAddbackCents ?? 0,
    appliedOutOfStateCents: res.addbackFields.outOfStatePtetAddbackCents ?? 0,
    ostcOnlyWarning: res.ostcOnlyWarnings.some((w) => w.code === "STATE_OSTC_PTET_ADDBACK_REVIEW") ? 1 : 0,
  };
  return { ...actual, lineTotal: res.reconciledLines.reduce((acc, l) => acc + l.amountCents, 0),
    separate: res.reconciledLines.find((l) => l.line === "PTET-OOS-ADD")?.amountCents ?? 0 };
}

const math = makeLineMath("cents");
const lineRows = (lines) => lines.map(({ line, amountCents }) => [line, amountCents]);
function balanceRow(r) {
  const lines = r.merge === undefined ? [] : [["0", "Prior refund", 5], ["71", "STAR", 9], ["76", "Total payments", 8], ["76", "Other", 8]];
  if (r.code) lines.push([r.code, "State amount owed", 7]);
  const credits = r.insert ? [{ line: "PTET-CR", label: "Credit", amountCents: 2 }] : [];
  const original = lines.map(([line, label, amountCents]) => ({ line, label, amountCents }));
  const updated = updateBalanceLines(original, credits,
    r.balance, r.merge ?? 0, r.changed, r.merge ?? 0, r.state);
  return { lines: updated.map(({ line, label, amountCents }) => [line, label, amountCents]), paymentChanged: r.merge !== undefined && original[2] !== updated[2] };
}

function sources(r) {
  const [direct, reverse, other] = r.parts ?? [];
  const credit = (otherState, amount) => ({ otherState, entityLevelPtetPaidCents: amount ?? undefined });
  const input = {
    state: r.state,
    filingStatus: r.filing === "single" ? "single" : undefined, qualifyingSurvivingSpouse: r.filing === "qss",
    k1s: [{ owner: "primary" }, { owner: "spouse", ptetElections: [{ state: "NJ", entityPtetPaidCents: 505 }] }],
    partYearStates: r.parts?.length ? [
      { state: r.state, residency: "full_year", otherStateCredits: [credit("CA", 9), credit("OR", direct)] },
      { state: "OR", otherStateCredits: [credit("UT", 20), credit("CA", reverse)] },
      { state: "WA", otherStateCredits: [credit("CA", other)] }, { state: "TX" },
    ] : r.parts ?? undefined,
  };
  return { owners: eligibleK1sForFilingStatus(input).map((k) => k.owner), ...computeOutOfStatePtetAddback(input, r.state, makeLineMath(r.mode)) };
}

function summaryRow(r) {
  const election = { state: r.state, entityPtetPaidCents: 501, ownerCreditCents: 399, excludedPassThroughIncomeCents: 299 };
  const input = { taxYear: r.year, state: r.state, k1s: r.has ? [{ ptetElections: [election] }] : [{}] };
  const entry = { state: r.state, residency: r.residency };
  if (["income", "both"].includes(r.source)) entry.stateSourceIncomeCents = 1001;
  if (["agi", "both"].includes(r.source)) entry.stateSourceFederalAgiCents = 1201;
  const whole = makeLineMath("wholeDollar");
  const adjusted = ptet.adjustEntryForStatePtet(entry, input, whole);
  return { summary: computeStatePtetSummary(input, r.state, whole), entry: adjusted, same: adjusted === entry,
    local: ptet.inStatePtetAddbackForStateCents(input, r.state, whole), exclusion: ptet.ptetExclusionForStateCents(input, r.state, whole),
    paid: ptet.k1PtetPaidForStateCents(input, r.state, whole), received: ptet.ptetOwnerCreditReceivedCents(input, r.state, -1, whole),
    scope: ptet.k1PtetScopeWarnings(input).length > 0 };
}

function creditRow(r) {
  const state = { status: "calculated", code: r.state, formName: "Form IT-201", totalTaxCents: r.tax,
    amountOwedCents: 10, refundCents: 0, warnings: [], absorbedRefundableCreditsCents: r.absorbed ?? undefined,
    lines: [] };
  if (r.hasStar) state.lines.push({ line: "71", label: "STAR", amountCents: 5 });
  if (r.existing) {
    state.lines.push({ line: "PTET-EXCL", label: "Exclusion", amountCents: Number(r.credit > 0) });
  }
  state.lines.push({ line: "owed", label: "Amount owed", amountCents: 10 });
  const input = { taxYear: 2025, k1s: [{ ptetElections: [{ state: r.state, entityPtetPaidCents: 1, ownerCreditCents: r.credit }] }] };
  const settled = applyPtetCreditSettlement(state, input, math, { eligibleTaxCents: r.eligible ?? undefined, absorbedRefundableCreditsCents: r.absorbed ?? undefined });
  const { code, status, formName, warnings, lines, ...values } = settled;
  return { ...values, changed: lines.at(-1) !== state.lines.at(-1), lines: lineRows(lines), refundable: lines.some((l) => l.label.includes("(refundable)")),
    limit: lines.some((l) => l.label.includes("5-year")), warningLimit: warnings.some((w) => w.message.includes("5 years")) };
}

function singleRow(r) {
  const source = TaxReturnInputSchema.parse({ state: r.state, taxYear: 2025, filingStatus: "mfj", roundingMode: "cents" });
  source.k1s = [{ ptetElections: [{ state: "CA", ownerCreditCents: 7, entityPtetPaidCents: 4 }] }];
  const { state, nc } = ptet.calculateSingleStateWithPtet(source, {}, math, () => ({ calculate: () => ({
    state: { status: "calculated", code: r.state, totalTaxCents: 5, amountOwedCents: 3, refundCents: 0, lines: [], warnings: [] },
    ptetCreditEligibleTaxCents: r.cap ?? 9, nc: r.state === "NC" ? {} : null,
  }) }));
  return { tax: state.totalTaxCents, nc: nc.ncTaxCents, balance: nc.refundOrOwedCents, carry: state.ptetCreditCarryforwardCents ?? 0 };
}

export function evalStatePtetOutOfStateRow(row) {
  if (row.kind === "balance") return balanceRow(row);
  if (row.kind === "missing") {
    const input = { state: "CA", taxYear: 2025, partYearStates: [{ state: "CA", residency: "full_year" }] };
    return { owners: eligibleK1sForFilingStatus(input), ...computeOutOfStatePtetAddback(input, "CA", math) };
  }
  if (row.kind === "sources") return sources(row);
  if (row.kind === "lines") {
    const state = { code: row.state, ptetAddbackCents: row.applied ?? undefined,
      lines: row.lines.map(([line, amountCents]) => ({ line, label: line, amountCents })) };
    const result = reconcilePtetAddbackSettlement(state, row.local, row.away, ["OR"]);
    return { fields: result.addbackFields, lines: lineRows(result.reconciledLines), warning: result.ostcOnlyWarnings.length > 0 };
  }
  return row.kind === "oos" ? outOfState(row) : reconcile(row);
}

export function evalStatePtetSettlementRow(row) {
  if (row.kind === "missing") {
    const input = { taxYear: 2025 };
    return { local: ptet.inStatePtetAddbackForStateCents(input, "GA", math),
      exclusion: ptet.ptetExclusionForStateCents(input, "GA", math), received: ptet.ptetOwnerCreditReceivedCents(input, "CA", 10, math) };
  }
  if (row.kind === "summary") return summaryRow(row);
  if (row.kind === "excluded") {
    const input = { taxYear: 2025, k1s: [{ ptetElections: [{ state: "GA", entityPtetPaidCents: 1, ownerCreditCents: 1 }] }] };
    return ptet.ptetExclusionForStateCents(input, "GA", math);
  }
  if (row.kind === "credit") return creditRow(row);
  if (row.kind === "single") return singleRow(row);
  if (row.kind === "scope") return ptet.k1PtetScopeWarnings({ state: row.state, taxYear: row.year ?? undefined,
    k1s: [{}], ptetNotElectedConfirmed: row.confirm, partYearStates: row.many ? [{ state: "CA" }, { state: "NY" }] : undefined }).length > 0;
  if (row.kind === "warnings") {
    const warnings = new Map();
    const input = { k1s: [{ ptetElections: [{ state: "NY", entityPtetPaidCents: 1 }] }] };
    const first = resolveOutOfStatePtetForOstc(row.state, "NY", input, undefined, math, warnings);
    resolveOutOfStatePtetForOstc(row.state, "NY", input, 1, math, warnings);
    const repeated = (warnings.get(row.state) ?? []).filter((w) => w.code !== "STATE_PTET_REVIEW").length;
    if (first.warning) warnings.get(row.state).push({ code: "STATE_PTET_REVIEW", message: first.warning.message });
    resolveOutOfStatePtetForOstc(row.state, "NJ", input, 1, math, warnings);
    return { repeated, eligible: first.eligiblePtetPaidCents, codes: (warnings.get(row.state) ?? []).filter((w) => w.code !== "STATE_PTET_REVIEW").map((w) => w.code) };
  }
  if (row.kind === "status") {
    const state = { code: row.status === "none" ? "none" : "CA", status: row.status === "unsupported" ? "unsupported" : "calculated",
      totalTaxCents: 1, amountOwedCents: 1, refundCents: 0, ptetAddbackCents: 1, lines: [], warnings: [] };
    const election = { state: row.status === "noElection" ? "OR" : "CA", entityPtetPaidCents: 1, ownerCreditCents: 1 };
    const input = { state: "CA", taxYear: 2025, k1s: row.status === "empty" ? [] : [{ ptetElections: [election] }] };
    const settled = applyPtetCreditSettlement(state, input, math);
    return { same: state === settled, away: settled.outOfStatePtetAddbackCents ?? 0 };
  }
  return row.kind === "settlement" ? settlement(row) : ostc(row);
}

if (import.meta.main) {
  const { settlementRows = [], ostcRows = [], outOfStateRows = [], reconcileRows = [] } = await Bun.stdin.json();
  console.log(JSON.stringify([
    ...settlementRows.map(({ vector }) => settlement(vector)),
    ...ostcRows.map(({ vector }) => ostc(vector)),
    ...outOfStateRows.map(({ vector }) => outOfState(vector)),
    ...reconcileRows.map(({ vector }) => reconcile(vector)),
  ]));
}

"""Federal worksheet gaps: bounded single-filer slices; each model also generates engine expectations."""

import json
import subprocess
from pathlib import Path

from z3 import And, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import (
    ROOT, ROUNDING_MODES, CheckError, _line_nonneg, _line_signed, _max0,
    _min2, _round_nonneg, concrete_values, expect_counterexample, prove, read,
)
from form_6251 import AMT_PARAMS


def _general(values, year, mode, mutant):
    # Full foreign fraction, no deduction/QDCG/combined reduction; line 23 = regular tax.
    paid, old, limit, capacity = [_line_nonneg(x, mode) for x in values]
    used = _min2(paid + old, limit)
    excess = _max0(paid - limit)
    back = _min2(paid + old - used if mutant else excess, capacity)
    forward = paid + old - used
    new = excess - back
    remaining = paid + old - used - excess
    fields = dict(allowedCreditCents=used, carryforwardOutCents=forward,
                  currentYearExcessCents=excess, carrybackCents=back,
                  currentYearCarryforwardCents=new, priorCarryforwardRemainingCents=remaining)
    law = And(back >= 0, back <= capacity, new >= 0, Or(back == capacity, new == 0),
              back <= _max0(paid - limit), remaining == _max0(old - _max0(limit - paid)),
              forward == back + new + remaining, used + forward == paid + old)
    return fields, law


def _qbi(values, year, mode, mutant):
    # Single Schedule C below threshold, no REIT/capital gain or minimum deduction.
    profit = _line_signed(values[0], mode)
    half, pension, health, prior, tagged = [_line_nonneg(x, mode) for x in values[1:6]]
    sstb = values[6] == 1
    stranded = If(sstb, 0, _min2(prior, tagged))
    adjusted = profit - half - pension - health
    net = adjusted + (health if mutant else 0) - (prior - stranded)
    carry = _max0(-net) + stranded
    deduction = _min2(_round_nonneg(_max0(net), 5, mode), 2_000_000)
    fields = dict(qbiLossCarryforwardOutCents=carry, qbiSstbLossCarryforwardOutCents=stranded,
                  qbiDeductionCents=deduction)
    law = And(carry >= stranded, carry + adjusted == prior + _max0(net),
              Implies(adjusted <= 0, And(carry == prior - adjusted, deduction == 0)),
              Implies(And(Not(sstb), tagged >= prior, adjusted >= 0), carry == prior),
              Implies(sstb, stranded == 0))
    return fields, law


def _rental(values, year, mode, mutant):
    income, adj, half, royalties, rent, k1, section179, loss = [_line_nonneg(x, mode) for x in values]
    other = rent + k1 - section179
    add = 0 if mutant else half
    magi = _max0(income + royalties + other - adj + add)
    cap = _min2(2_500_000, _round_nonneg(_max0(15_000_000 - magi), 2, mode))
    allowed = _min2(loss, cap)
    suspended = loss - allowed
    fields = dict(specialAllowanceCents=allowed, passiveLossAllowedCents=allowed,
                  passiveLossDisallowedCents=suspended, scheduleEOrdinaryIncomeCents=other + royalties - allowed)
    effective = income + royalties + rent + k1 - section179 - (adj - half)
    law = And(allowed >= 0, suspended >= 0, allowed + suspended == loss,
              Implies(effective >= 15_000_000, allowed == 0),
              Implies(effective <= 10_000_000, allowed == _min2(loss, 2_500_000)),
              Implies(And(effective > 10_000_000, effective < 15_000_000),
                      allowed == _min2(loss, _round_nonneg(15_000_000 - effective, 2, mode))))
    return fields, law


def _preferences(values, year, mode, mutant):
    direct, interest, dividends, qsbs, salt, taxes, reduction, senior = values
    bond = _line_nonneg(direct + interest + dividends, mode)
    pref = _line_nonneg(qsbs, mode)
    add = _line_nonneg(salt, mode) + _line_nonneg(taxes, mode) - _line_nonneg(reduction, mode)
    baseline = 12_000_000 + add + _line_nonneg(senior, mode)
    amti = baseline + bond + (0 if mutant else pref)
    base, threshold, _, rate = AMT_PARAMS[year, "single"]

    def exemption(amount):
        return _max0(base - _round_nonneg(_max0(amount - threshold) * rate, 100, mode))

    exempt = exemption(amti)
    taxable = _max0(amti - exempt)
    fields = dict(amtiCents=amti, deductionAddBackCents=add, privateActivityBondInterestCents=bond,
                  exemptionCents=exempt, amtTaxableExcessCents=taxable)
    law = And(amti - baseline == bond + pref, exempt <= exemption(baseline),
              taxable >= baseline - exemption(baseline) + bond + pref,
              Implies(amti <= threshold, exempt == base))
    return fields, law


# Synthetic cents, including half-dollar boundaries, old-only excess, signed
# losses, both sides of the rental taper, and phaseout-crossing preferences.
_CASES = {
    _general: [
        (20000, 55000, 10000, 5000), (10000, 55000, 20000, 30000),
        (22550, 12549, 5000, 50000), (101, 500, 51, 0), (0, 10000, 0, 8000),
    ],
    _qbi: [
        (-40050, 0, 0, 0, 20000, 15000, 0), (40000, 900, 20000, 30000, 5000, 1000, 1),
        (120000, 5000, 1449, 150, 70000, 20000, 0), (20000, 0, 0, 0, 50000, 50000, 1),
        (20000000, 0, 0, 0, 50000, 50000, 0),
    ],
    _rental: [
        (11000000, 500000, 300000, 400000, 30000, 40000, 10000, 3000000),
        (15000000, 50, 50, 0, 0, 0, 0, 100000), (10000000, 0, 0, 0, 0, 0, 0, 3000000),
        (9800000, 200000, 200000, 100000, 100000, 150000, 50000, 50000),
    ],
    _preferences: [
        (25, 25, 40, 10050, 10000, 5000, 0, 200000),
        (100000, 200000, 300000, 51000000, 2000000, 30000, 50000, 0),
        (90000000, 0, 0, 0, 100000, 0, 0, 0),
    ],
}


def _plans():
    for model, vectors in _CASES.items():
        for year in ((2025,) if model is _qbi else (2025, 2026)):
            for mode in ROUNDING_MODES:
                yield model, vectors, year, mode


def prove_federal_worksheet_gaps():
    snippets = {
        "src/tax/form-1116-baskets.ts": [
            "if (!evidence?.eligible || evidence.priorTaxYear !== input.taxYear - 1 || input.foreignGeneralIncomeCents === undefined) return general;",
            "const currentYearExcessCents = Math.max(0, general.foreignTaxPaidCents - general.limitationCents);",
            "const carrybackCents = Math.min(currentYearExcessCents, priorExcessLimitationCents);",
            "currentYearCarryforwardCents: currentYearExcessCents - carrybackCents,",
            "if (combined.general && combined.baskets.regularTaxCapAppliedCents === 0) {",
            "combined.general = allocateGeneralCarryback(input, combined.general, math);",
        ],
        "src/tax/form-8995a.ts": [
            "const strandedPriorSstbCents = input.qbiIsSstb ? 0 : priorSstbInput;",
            "q.scheduleCNetProfitCents, q.scheduleFNetProfitCents ?? 0, -q.deductibleHalfSeTaxCents, -(q.seRetirementDeductionCents ?? 0), -(q.seHealthInsuranceDeductionCents ?? 0),",
            "const netBusinessQbiCents = sumSafeCents([applicableBusinessQbiCents, -applicablePriorLossCents]);",
        ],
        "src/tax/form-8582.ts": [
            "export function form8582AddsBackHalfSeTax(_taxYear: number): boolean {",
            "return true;",
            "sumSafeCents([args.incomeBeforeScheduleECents, args.portfolioRoyaltiesCents, args.magiScheduleECents, -args.adjustmentsCents, halfSeAddBackCents, form8582ExclusionAddBackCents(args.input, args.math),",
            "const magiScheduleECents = sumSafeCents([additionalRentalCents, Math.max(0, reProNetCents), otherNonPassiveScheduleECents, dispositionLossReleaseCents, Math.max(0, line4NetCents),",
            "const totalAdditionalNonPassiveCents = sumSafeCents([additionalRentalCents, nonPassiveK1NetCents, scalarScheduleECents]);",
        ],
        "src/tax/form-6251.ts": [
            "const qsbsAmtPreferenceCents = line(inputs.qsbsAmtPreferenceCents ?? 0);",
            "sumSafeCents([inputs.saltCappedCents, inputs.otherTaxesCents ?? 0, -(inputs.section68ReductionCents ?? 0)])",
            "deductionAddBackCents, seniorDeductionAddBackCents, isoBargainElementCents, privateActivityBondInterestCents, qsbsAmtPreferenceCents,",
        ],
    }
    try:
        check_snippets(snippets, {path: read(path) for path in snippets})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    for model, vectors, year, mode in _plans():
        name = f"WorksheetGap {model.__name__} {year} {mode}"
        xs = Ints(" ".join(f"gap_{i}" for i in range(len(vectors[0]))))
        domain = [And(x >= (-100_000_000 if i == 0 and model is _qbi else 0), x <= 100_000_000)
                  for i, x in enumerate(xs)]
        if model is _rental:
            domain.extend([xs[2] <= xs[1], xs[6] <= xs[5]])
        elif model is _preferences:
            domain.extend([xs[6] <= xs[4], xs[7] <= 600_000])
        elif model is _qbi:
            domain.append(xs[6] <= 1)
        _, law = model(xs, year, mode, False)
        _, mutant = model(xs, year, mode, True)
        prove(name, [*domain, Not(law)])
        candidates = Or(*(And(*(x == v for x, v in zip(xs, row))) for row in vectors))
        expect_counterexample(name + " mutant", [*domain, candidates, Not(mutant)])


def replay_federal_worksheet_gaps():
    cases = []
    for model, vectors, year, mode in _plans():
        for vector in vectors:
            fields, _ = model([IntVal(n) for n in vector], year, mode, False)
            cases.append(dict(kind=model.__name__, year=year, mode=mode, values=vector, expected=concrete_values(fields)))
    runner = Path(__file__).with_name("bun_sync_federal_worksheet_gaps.js")
    try:
        result = subprocess.run(["bun", str(runner)], input=json.dumps(cases), cwd=ROOT,
                                capture_output=True, text=True, timeout=60)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"Federal worksheet gap Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"Federal worksheet gap engine drift: {result.stderr or result.stdout}")
    print(f"  Federal worksheet gap replay: {len(cases)} engine cases")

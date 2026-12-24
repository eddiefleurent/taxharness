"""Federal gap sweep: SALT foreign MAGI, Form 8582 exclusion MAGI, QBI shared SE allocation, AMT/8801 by status.

Each model returns (engine fields, statutory law). Z3 proves the law for every
slice the kernel depends on, finds a counterexample for each named mutant, and
the concrete vectors are replayed through the Bun engine in
bun_sync_federal_gaps_sweep.js.
"""

import json
import os
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or, Sum

from anchors import AnchorDrift, check_snippets
from common import (ROOT, ROUNDING_MODES, CheckError, _line_nonneg, _line_signed, _max0, _min2, _round_nonneg,
                    concrete_values, expect_counterexample, prove, read)
from form_6251 import AMT_PARAMS, _amt_schedule_tax_z3

STATUSES = ("single", "mfj", "hoh", "mfs", "qss")
SALT = {
    2025: (4_000_000, 1_000_000, {"general": 50_000_000, "mfs": 25_000_000}),
    2026: (4_040_000, 1_000_000, {"general": 50_500_000, "mfs": 25_250_000}),
}
PASSIVE = {"general": (2_500_000, 15_000_000), "mfs": (1_250_000, 7_500_000)}
MFS_AMT_ADJUSTMENT_START = {2025: 90_035_000, 2026: 64_020_000}
IRS_MFS_AMT_EXAMPLES = ((2025, 92_035_000, 500_000), (2026, 66_020_000, 1_000_000))


def _kind(status):
    return "mfs" if status == "mfs" else "general"


def _amt_key(status):
    return "mfj" if status == "qss" else status


def _unit(mode):
    return 1 if mode == "cents" else 100


def _rounds_to(result, num, den, mode):
    if mode == "cents":
        return And(2 * (den * result - num) <= den, 2 * (den * result - num) > -den)
    return And(den * result - num <= 50 * den, den * result - num > -50 * den, result % 100 == 0)


def _rounds_at_least(target, num, den, mode):
    return 2 * (den * target - num) <= den if mode == "cents" else den * target - num <= 50 * den


def _salt_limit(magi, year, status, mode, separate_first=False):
    line1, floor9, starts = SALT[year]
    start, halve = starts[_kind(status)], status == "mfs"
    cap, floor = (line1 // 2, floor9 // 2) if halve and separate_first else (line1, floor9)
    reduction = _round_nonneg(_max0(magi - start) * 3, 10, mode)
    line9 = If(magi <= start, cap, If(reduction >= cap - floor, floor, cap - reduction))
    return _round_nonneg(line9, 2, mode) if halve and not separate_first else line9


def _salt(values, year, status, mode, mutant):
    agi, feie, housing, housing_deduction, possession, paid = values
    lined = [_line_nonneg(x, mode) for x in (feie, housing, housing_deduction, possession)]
    exclusions = sum(lined)
    counted = exclusions - lined[2] if mutant == "housing_deduction" else exclusions
    magi = agi if mutant == "magi" else agi + counted
    limit = _salt_limit(magi, year, status, mode, separate_first=mutant == "mfs_order")
    capped = _min2(_line_nonneg(paid, mode), limit)
    fields = dict(saltMagiCents=magi, saltLimitCents=limit, saltCappedCents=capped)
    line1, floor9, starts = SALT[year]
    start, eff, unit = starts[_kind(status)], 2 if status == "mfs" else 1, _unit(mode)
    true_magi = agi + exclusions
    excess = true_magi - start

    def line9_is(line9):
        return Or(And(line9 == floor9, _rounds_at_least(line1 - floor9, 3 * excess, 10, mode)),
                  And(line9 > floor9, _rounds_to(line1 - line9, 3 * excess, 10, mode)))

    halves = [line9_is(eff * limit - d) for d in ((0, unit) if eff == 2 else (0,))]
    law = And(magi == true_magi, eff * limit >= floor9, eff * limit <= line1,
              Implies(true_magi <= start, eff * limit == line1),
              Implies(excess >= (line1 - floor9) * 4, eff * limit == floor9),
              Implies(true_magi > start, Or(*halves)), capped <= limit,
              limit <= _salt_limit(agi, year, status, mode))
    return fields, law


def _passive_allowance(magi, status, mode):
    maximum, zero_at = PASSIVE[_kind(status)]
    return _min2(maximum, _round_nonneg(_max0(zero_at - magi), 2, mode))


def _passive(values, year, status, mode, mutant):
    income, adj, half, royalties, ira_adopt, bond_adopt, loss = values
    income_l, adj_l, half_l, roy_l, loss_l = [_line_nonneg(x, mode) for x in (income, adj, half, royalties, loss)]
    ira_l, bond_l = _line_nonneg(ira_adopt, mode), _line_nonneg(bond_adopt, mode)
    adoption = If(ira_l >= bond_l, ira_l, bond_l)
    add_half = half_l if year <= 2025 else IntVal(0)
    magi = _max0(income_l + roy_l - adj_l + add_half + (0 if mutant else adoption))
    allowed = _min2(loss_l, _passive_allowance(magi, status, mode))
    suspended = loss_l - allowed
    fields = dict(specialAllowanceCents=allowed, passiveLossAllowedCents=allowed,
                  passiveLossDisallowedCents=suspended, scheduleEOrdinaryIncomeCents=roy_l - allowed)
    maximum, zero_at = PASSIVE[_kind(status)]
    effective = income_l + roy_l - adj_l + add_half + adoption
    without = _max0(effective - adoption)
    law = And(allowed >= 0, suspended >= 0, allowed + suspended == loss_l, adoption >= ira_l, adoption >= bond_l,
              allowed <= _min2(loss_l, _passive_allowance(without, status, mode)),
              Implies(effective >= zero_at, allowed == 0),
              Implies(And(effective >= 0, effective <= zero_at - 2 * maximum), allowed == _min2(loss_l, maximum)),
              Implies(And(effective > zero_at - 2 * maximum, effective < zero_at),
                      allowed == _min2(loss_l, _round_nonneg(zero_at - effective, 2, mode))))
    return fields, law


def _hamilton_spec(total, weights, pool, unit):
    ws = sum(weights)
    return [sum(pool) == total, *[And(s >= 0, s <= total, s % unit == 0) for s in pool],
            *[Implies(w == 0, s == 0) for s, w in zip(pool, weights)],
            *[And(ws * s - total * w < unit * ws, ws * s - total * w > -unit * ws) for s, w in zip(pool, weights)]]


def _hamilton(total, weights, unit, mutant, ratio_vars=None):
    weight_sum = sum(weights)
    if mutant == "biased":
        shares, seen = [], BoolVal(False)
        for w in weights:
            shares.append(If(And(w > 0, Not(seen)), total, IntVal(0)))
            seen = Or(seen, w > 0)
        return shares
    den, units = If(weight_sum > 0, weight_sum, IntVal(1)), total / unit
    floors = [q for q, _ in ratio_vars] if ratio_vars else [If(weight_sum > 0, units * w / den, IntVal(0)) for w in weights]
    rems = [r for _, r in ratio_vars] if ratio_vars else [If(weight_sum > 0, units * w - f * den, IntVal(0)) for f, w in zip(floors, weights)]
    leftover = If(weight_sum > 0, units - sum(floors), IntVal(0))
    shares = []
    for i, w in enumerate(weights):
        beaten = [If(And(wj > 0, Or(rems[j] > rems[i], And(rems[j] == rems[i], j < i))), 1, 0) for j, wj in enumerate(weights) if j != i]
        shares.append(If(And(weight_sum > 0, w > 0), unit * (floors[i] + If(Sum(beaten) < leftover, 1, 0)), IntVal(0)))
    return shares


def _concrete(value):
    return value if isinstance(value, int) else value.as_long()


def _qbi_shared(values, year, status, mode, mutant, abstract_pools=False):
    half, pension, health = [_line_nonneg(v, mode) for v in values[:3]]
    lined = [_line_signed(IntVal(q) if isinstance(q, int) else q, mode) for q in values[3:6]]
    kinds, owners = [_concrete(f) for f in values[6:9]], [_concrete(f) for f in values[9:11]]
    ret_target = _concrete(values[11]) if len(values) > 11 else 0
    ret_elig = [i == ret_target - 1 for i in range(3)] if ret_target in (1, 2) else [k == 1 or k == 2 + owners[0] for k in kinds]
    eligible = [[k == 1 for k in kinds], ret_elig, [k == 1 or k == 2 + owners[1] for k in kinds]]
    every = [any(flags[i] for flags in eligible) for i in range(len(lined))]
    unit, shares, total, bounds, assumptions, pools = _unit(mode), [IntVal(0) for _ in lined], IntVal(0), [], [], []
    for cents, flags in zip((half, pension, health), eligible):
        match = next((p for p in pools if p[1] == flags), None)
        if not match:
            pools.append([IntVal(0), flags])
        (match or pools[-1])[0] += cents
    for pi, (cents, flags) in enumerate(pools):
        if not any(flags):
            continue
        positive = [_max0(q - s) if f else IntVal(0) for q, s, f in zip(lined, shares, flags)]
        has_pos = Or(*[p > 0 for p in positive])
        weights = [If(has_pos, p, IntVal(1 if f else 0)) for p, f in zip(positive, flags)]
        weight_sum = sum(weights)
        bounds += [cents >= 0, cents % unit == 0, weight_sum > 0, *[w >= 0 for w in weights], *[w == 0 for w, f in zip(weights, flags) if not f]]
        if abstract_pools and mutant is None:
            pool = Ints(f"qp_{pi}_0 qp_{pi}_1 qp_{pi}_2")
            assumptions.extend(_hamilton_spec(cents, weights, pool, unit))
        else:
            pool = _hamilton(cents, weights, unit, mutant)
        total = total + cents
        bounds += [And(s >= 0, s <= cents, s % unit == 0) for s in pool] + [s == 0 for s, f in zip(pool, flags) if not f]
        bounds += [And(weight_sum * s - cents * w < unit * weight_sum, weight_sum * s - cents * w > -unit * weight_sum) for s, w in zip(pool, weights)]
        shares = [s + p for s, p in zip(shares, pool)]
    fields = {f"share{i}": s for i, s in enumerate(shares)}
    fields.update({f"adjusted{i}": q - s for i, (q, s) in enumerate(zip(lined, shares))})
    fields["sharedTotal"] = sum(shares)
    law = And(sum(shares) == total, *bounds, *[s == 0 for s, f in zip(shares, every) if not f],
              sum(fields[f"adjusted{i}"] for i in range(len(lined))) == sum(lined) - sum(shares))
    return (fields, law, assumptions) if abstract_pools else (fields, law)


def _amt(values, year, status, mode, mutant):
    ti, iso, pab, qsbs, salt, taxes, reduction, senior, credit, net_regular = values
    base, threshold, rate28, pct = AMT_PARAMS[year, _amt_key(status)]
    add = IntVal(0) if mutant == "omit_itemized" else salt + taxes - reduction
    iso_pref = IntVal(0) if mutant == "omit_iso" else _line_nonneg(iso, mode)
    pab_pref = IntVal(0) if mutant == "omit_pab" else _line_nonneg(pab, mode)
    qsbs_pref = IntVal(0) if mutant == "omit_qsbs" else _line_nonneg(qsbs, mode)
    prefs = iso_pref + pab_pref + qsbs_pref
    raw = ti + add + senior + prefs
    mfs_start = threshold + base * (100 // pct)
    mfs_adj = _min2(base, _round_nonneg(_max0(raw - mfs_start) * pct, 100, mode))
    mfs_adj = mfs_adj if status == "mfs" and mutant != "mfs_adjustment" else IntVal(0)
    amti = raw + mfs_adj
    reduction_amt = _round_nonneg(_max0(amti - threshold) * pct, 100, mode)
    exemption = IntVal(base) if mutant == "exemption" else _max0(base - reduction_amt)
    excess = _max0(amti - exemption)
    tmt = _amt_schedule_tax_z3(excess, rate28, mode)
    available = _line_nonneg(credit, mode)
    limit = _max0(net_regular - tmt)
    used = _min2(available, net_regular) if mutant == "credit" else _min2(available, limit)
    fields = dict(amtiCents=amti, mfsHighIncomeAdjustmentCents=mfs_adj, exemptionCents=exemption,
                  amtTaxableExcessCents=excess, tentativeMinimumTaxCents=tmt,
                  priorYearAmtCreditUsedCents=used, amtCreditCarryforwardOutCents=available - used)
    carry = fields["amtCreditCarryforwardOutCents"]
    start = MFS_AMT_ADJUSTMENT_START[year]
    mfs_law = And(Implies(raw <= start, mfs_adj == 0),
                  Implies(raw > start, If(_rounds_at_least(base, pct * (raw - start), 100, mode),
                                          mfs_adj == base, _rounds_to(mfs_adj, pct * (raw - start), 100, mode))))
    exemption_law = And(Implies(amti <= threshold, exemption == base),
                        Implies(amti > threshold, If(_rounds_at_least(base, pct * (amti - threshold), 100, mode),
                                                     exemption == 0,
                                                     _rounds_to(base - exemption, pct * (amti - threshold), 100, mode))))
    rate_law = If(excess <= rate28, _rounds_to(tmt, 26 * excess, 100, mode),
                  _rounds_to(tmt, 28 * excess - 2 * rate28, 100, mode))
    credit_law = And(used + carry == available, carry >= 0,
                     Implies(available <= net_regular - tmt, And(used == available, carry == 0)),
                     Implies(available > net_regular - tmt, used == _max0(net_regular - tmt)))
    stat_raw = ti + salt + taxes - reduction + senior + _line_nonneg(iso, mode) + _line_nonneg(pab, mode) + _line_nonneg(qsbs, mode)
    law = And(amti == stat_raw + mfs_adj, mfs_law if status == "mfs" else mfs_adj == 0,
              exemption_law, excess == If(amti > exemption, amti - exemption, 0), rate_law, credit_law)
    return fields, law


_CASES = {
    _salt: [
        (49_000_000, 2_000_000, 0, 0, 0, 6_000_000), (50_000_000, 0, 0, 0, 0, 6_000_000),
        (45_000_000, 10_000_000, 1_500_050, 0, 0, 6_000_000), (24_000_000, 0, 0, 0, 1_000_050, 3_000_000),
        (40_000_000, 30_000_000, 0, 0, 0, 900_000), (60_000_000, 0, 0, 0, 0, 6_000_000),
        (25_000_000, 2_000_000, 0, 0, 0, 4_000_000), (50_000_000, 0, 0, 1_000_000, 0, 9_000_000),
        (25_000_000, 0, 0, 3_500_011, 0, 4_000_000), (25_000_000, 0, 0, 0, 0, 4_000_000),
    ],
    _passive: [
        (11_000_000, 500_000, 300_000, 400_000, 1_000_000, 0, 3_000_000),
        (9_000_000, 0, 0, 0, 0, 1_500_050, 3_000_000), (5_000_000, 0, 0, 0, 300_000, 500_000, 1_000_000),
        (14_000_000, 0, 0, 0, 1_000_050, 1_000_050, 2_000_000), (7_000_000, 200_000, 100_000, 0, 600_000, 0, 50_000),
        (5_000_000, 0, 0, 0, 1_000_000, 0, 2_000_000),
    ],
    _qbi_shared: [
        (707_500, 300_000, 120_050, 10_000_000, 5_000_000, 2_500_000, 1, 1, 1, 0, 0),
        (100, 0, 1, 3, 3, 3, 1, 1, 1, 0, 0), (707_500, 0, 0, 10_000_000, -2_000_000, 0, 1, 1, 0, 0, 0),
        (500_000, 0, 0, -1_000_000, -50_000, 7_000_000, 1, 1, 0, 0, 0), (1_000_000, 50_000, 0, 6_000_000, 4_000_000, 0, 0, 1, 1, 0, 0),
        (250_050, 0, 0, 0, 0, 0, 1, 0, 1, 0, 0), (20_000, 0, 0, 1_000_000, 1_000_000, 1_000_000, 1, 1, 1, 0, 0),
        (1_000_000, 0, 0, -50_000, 0, -1, 1, 1, 1, 0, 0),
        (1, 0, 0, 1_000, 2_000, 0, 1, 1, 0, 0, 0), (1_000, 0, 0, 1, -50, 0, 1, 1, 0, 0, 0),
        (1_000, 0, 0, 1, 5, 0, 1, 0, 0, 0, 0), (1_000, 0, 0, -5, -5, 7, 1, 1, 0, 0, 0),
        (500_000, 1_500_000, 1_200_000, 10_000_000, 10_000_000, 0, 1, 3, 0, 0, 0), (500_000, 1_500_000, 1_200_000, 10_000_000, 10_000_000, 0, 1, 3, 0, 1, 1),
        (500_000, 1_500_000, 1_200_000, 10_000_000, 10_000_000, 10_000_000, 1, 2, 3, 0, 1), (0, 1_500_000, 1_200_000, 6_000_000, 4_000_000, 2_000_000, 2, 3, 1, 1, 0),
        (707_500, 300_000, 120_050, 1_000_000, 9_000_000, 0, 1, 2, 0, 0, 0), (1_000_000, 200_000, 100_000, 100_000, -50_000, 0, 1, 2, 0, 0, 0),
        (707_500, 300_000, 120_050, 5_000_000, 5_000_000, 0, 2, 3, 0, 0, 1), (0, 1_000_000, 0, 10_000_000, 10_000_000, 5_000_000, 1, 1, 1, 0, 0, 1),
        (0, 1_000_000, 0, 10_000_000, 10_000_000, 5_000_000, 1, 1, 1, 0, 0, 2), (0, 1_000_000, 0, 10_000_000, 10_000_000, 0, 1, 2, 0, 0, 0, 3),
    ],
    _amt: [
        (12_000_000, 5_000_000, 25, 10_050, 1_000_000, 5_000, 0, 200_000, 300_000, 3_500_000),
        (60_000_000, 10_000_000, 100_000, 0, 2_000_000, 30_000, 50_000, 0, 1_500_000, 18_000_000),
        (110_000_000, 0, 0, 51_000_000, 1_000_000, 0, 0, 0, 5_000_000, 40_000_000),
        (30_000_000, 40_000_000, 0, 0, 1_000_000, 0, 0, 600_000, 2_000_000, 1_000_000),
        (8_000_000, 0, 300_000, 0, 1_000_000, 0, 0, 0, 900_000, 1_500_000),
        (92_035_000, 0, 0, 0, 0, 0, 0, 0, 0, 0), (66_020_000, 0, 0, 0, 0, 0, 0, 0, 0, 0),
    ],
}
_MUTANTS = {
    _salt: (("magi", None), ("housing_deduction", None), ("mfs_order", "mfs")),
    _passive: (("magi", None),),
    _qbi_shared: (("biased", None),),
    _amt: (("mfs_adjustment", "mfs"), ("exemption", None), ("credit", None), ("omit_qsbs", None), ("omit_iso", None), ("omit_pab", None), ("omit_itemized", None)),
}


def _plans():
    for model, vectors in _CASES.items():
        for year in (2025, 2026):
            for status in STATUSES:
                for mode in ROUNDING_MODES:
                    yield model, vectors, year, status, mode


def _domain(model, xs):
    domain = [And(x >= 0, x <= 1_000_000_000) for x in xs]
    if model is _amt:
        domain.extend([xs[6] <= xs[4], xs[7] <= 600_000])
    return domain


def _snippets():
    return {
        "src/tax/core/salt-limit.ts": [
            "line(input.foreignEarnedIncomeExclusionCents ?? 0),",
            "line(input.foreignHousingExclusionCents ?? 0),",
            "line(input.foreignHousingDeductionCents ?? 0),",
            "line(input.possessionIncomeExclusionCents ?? 0)",
            "maxCents: worksheet.capCents,",
            'return phaseDown.separateReturnHalf ? math.roundRational(BigInt(line9Cents), 2n) : line9Cents;',
        ],
        "src/tax/schedule-a.ts": [
            "const saltLimitCents = saltLimitForMagiCents(saltMagi, params, math);",
        ],
        "src/tax/form-8582.ts": [
            "line(input.iraDeduction?.excludedEmployerAdoptionBenefitsCents ?? 0),",
            "line(input.form8815?.excludedEmployerAdoptionBenefitsCents ?? 0),",
        ],
        "src/tax/qbi-shared-deductions.ts": [
            "const units = quotas.map((quota) => quota / totalWeight);",
            "|| compareTieKeys(a.key, b.key) || a.index - b.index,",
            "for (const { index } of order.slice(0, leftover)) units[index] = (units[index] ?? 0n) + 1n;",
            "const match = merged.find(({ eligible }) => eligible.every((flag, index) => flag === pool.eligible[index]));",
            "const remaining = zip(baseQbi, shares).map(([qbi, share]) => sumSafeCents([qbi, -share]));",
        ],
        "src/tax/form-6251.ts": [
            "const creditLimitCents = Math.max(0, sumSafeCents([netRegularTaxCents, -form.tentativeMinimumTaxCents]));",
            "const priorYearAmtCreditUsedCents = Math.min(form.priorYearAmtCreditAvailableCents, creditLimitCents);",
        ],
    }


def _prove_hamilton_step():
    total_u, w0, w1, w2 = Ints("hs_u hs_w0 hs_w1 hs_w2")
    qs, rs = Ints("hs_q0 hs_q1 hs_q2"), Ints("hs_r0 hs_r1 hs_r2")
    ws_list, ws = [w0, w1, w2], w0 + w1 + w2
    rels = [total_u >= 0, w0 >= 0, w1 >= 0, w2 >= 0, ws > 0,
            *[And(qv >= 0, rv >= 0, rv < ws, qv * ws + rv == total_u * w) for qv, rv, w in zip(qs, rs, ws_list)]]
    leftover = total_u - sum(qs)
    prove("FederalGapSweep_qbi_shared Hamilton remainder identity", [*rels, leftover * ws != sum(rs)])
    pool = _hamilton(total_u, ws_list, 1, None, ratio_vars=list(zip(qs, rs)))
    prove("FederalGapSweep_qbi_shared Hamilton symbolic pool", [*rels, leftover * ws == sum(rs), Not(And(*_hamilton_spec(total_u, ws_list, pool, 1)))])


def _prove_qbi_kernel():
    _prove_hamilton_step()
    for mode in ROUNDING_MODES:
        name, vectors = f"FederalGapSweep_qbi_shared {mode}", _CASES[_qbi_shared]
        for index, row in enumerate(vectors):
            h, p, s = Ints(f"qs_h{index} qs_p{index} qs_s{index}")
            domain = [And(x >= 0, x <= 100_000_000) for x in (h, p, s)]
            if all(kind < 2 for kind in row[6:9]) and (len(row) <= 11 or row[11] in (0, 3)):
                _, law = _qbi_shared([h, p, s, *row[3:]], 2025, "single", mode, None)
                prove(f"{name} Hamilton bounds#{index}", [*domain, Not(law)])
            else:
                _, law, assumptions = _qbi_shared([h, p, s, *row[3:]], 2025, "single", mode, None, abstract_pools=True)
                prove(f"{name} Hamilton bounds#{index}", [*domain, *assumptions, Not(law)])
        h, p, s = Ints("qs_mh qs_mp qs_ms")
        _, biased = _qbi_shared([h, p, s, *vectors[0][3:]], 2025, "single", mode, "biased")
        expect_counterexample(name + " biased total-conserving mutant", [*(And(x >= 0, x <= 100_000_000) for x in (h, p, s)), Not(biased)])


def _check_irs_mfs_amt_examples():
    for year, raw, expected in IRS_MFS_AMT_EXAMPLES:
        for mode in ROUNDING_MODES:
            fields, _ = _amt([IntVal(raw), *[IntVal(0)] * 9], year, "mfs", mode, None)
            if (got := concrete_values(fields)["mfsHighIncomeAdjustmentCents"]) != expected:
                raise CheckError(1, f"FAIL Form 6251 MFS adjustment {year} {raw}: {got} != {expected}")


def prove_federal_gaps_sweep():
    snippets = _snippets()
    try:
        check_snippets(snippets, {path: read(path) for path in snippets})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    _check_irs_mfs_amt_examples()
    _prove_qbi_kernel()
    for model, vectors, year, status, mode in _plans():
        if model is _qbi_shared:
            continue
        name = f"FederalGapSweep{model.__name__} {year} {status} {mode}"
        xs = Ints(" ".join(f"sweep_{i}" for i in range(len(vectors[0]))))
        domain = _domain(model, xs)
        _, law = model(xs, year, status, mode, None)
        prove(name, [*domain, Not(law)])
        candidates = Or(*(And(*(x == v for x, v in zip(xs, row))) for row in vectors))
        for mutant, only in _MUTANTS[model]:
            if only is not None and status != only:
                continue
            _, broken = model(xs, year, status, mode, mutant)
            expect_counterexample(f"{name} {mutant} mutant", [*domain, candidates, Not(broken)])


def replay_federal_gaps_sweep():
    cases = []
    for model, vectors, year, status, mode in _plans():
        for vector in vectors:
            fields, _ = model([IntVal(n) for n in vector], year, status, mode, None)
            cases.append(dict(kind=model.__name__, year=year, status=status, mode=mode, values=vector,
                              expected=concrete_values(fields)))
    runner = Path(__file__).with_name("bun_sync_federal_gaps_sweep.js")
    try:
        result = subprocess.run(["bun", str(runner)], input=json.dumps(cases), cwd=ROOT,
                                capture_output=True, text=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"Federal gap sweep Bun replay failed: {exc}") from exc
    if result.returncode or result.stdout.strip() != str(len(cases)):
        raise CheckError(3, f"Federal gap sweep engine drift: {result.stderr or result.stdout}")
    print(f"  Federal gap sweep replay: {len(cases)} engine cases")
    capture = os.environ.get("TAXHARNESS_GAPS_SWEEP_CAPTURE")
    if capture:
        Path(capture).write_text(json.dumps(cases))

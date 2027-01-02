"""State wage reciprocity eligibility, source allocation, and part-year shares."""

from decimal import Decimal
from itertools import product
from pathlib import Path

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, concrete_values, expect_counterexample, prove, z3_apply, z3_line, zmax, zmin
from state_anchor_definitions_graduated import STATE_RECIPROCITY_ANCHORS
from state_helper_replay import check_anchors, replay
from z3_rounding import z3_round_half_up_nonneg

RECIPROCAL = frozenset("""
DC:MD DC:VA IA:IL IL:KY IL:MI IL:WI IN:KY IN:MI IN:OH IN:PA IN:WI KY:MI KY:OH KY:VA KY:WI KY:WV
MD:PA MD:VA MD:WV MI:MN MI:OH MI:WI MN:ND MT:ND NJ:PA OH:PA OH:WV PA:VA PA:WV VA:WV
""".split())
REVERSE = frozenset("AZ:CA AZ:IN AZ:OR AZ:VA CA:OR CA:VA IN:OR OR:VA".split())


def _eligible(nr, resident_count, nr_count, entry_flat, entry_pair, resident_flat, resident_pair, all_reciprocal):
    explicit = Or(And(resident_count == 1, entry_flat), entry_pair, And(nr_count == 1, resident_flat), resident_pair)
    return And(nr, resident_count > 0, Not(explicit), all_reciprocal)


def _work_wages(code, w2s):
    return sum((If(state == code, If(box16 > 0, box16, box1), 0) for state, box1, box16 in w2s), IntVal(0))


def _safe_den(den):
    return If(den > 0, den, 1)


def _rate(cents, num, den, mode):
    return z3_apply(cents, zmin(den, zmax(0, num)), _safe_den(den), mode)


def _is_wage_share(wages, agi, num, den):
    scale = zmax(1000, den)
    rounded = z3_round_half_up_nonneg(zmin(wages, agi) * scale, _safe_den(agi))
    return And(wages > 0, agi > 0, num > 0, num < den, den <= 1_000_000, rounded * den == num * scale)


def _mixed_source(has_ratio, source, raw_wages, work_wages, agi, num, den, mode):
    prorated = _rate(agi, num, den, mode)
    raw_prorated = _rate(agi, num, den, "cents")
    is_wage_share = Or(_is_wage_share(work_wages, agi, num, den), _is_wage_share(raw_wages, agi, num, den))
    near_wages = And(mode == "wholeDollar", prorated - work_wages <= 100, raw_prorated - raw_wages <= 50)
    return If(Not(has_ratio), z3_line(source, mode), If(num <= 0, 0, If(agi <= 0, z3_line(source, mode),
              If(And(prorated > work_wages, Or(is_wage_share, near_wages)), work_wages, prorated))))


def _allocation(eligible, wage_only, local, source, work_wages):
    mixed = And(eligible, Not(wage_only), source > 0, work_wages > 0)
    applied = Or(And(eligible, wage_only), mixed)
    exclusion = If(applied, If(wage_only, zmax(0, source), zmin(source, work_wages)), 0)
    remaining = If(mixed, source - exclusion, 0)
    return dict(
        applied=applied, mixed=mixed, exclusion=exclusion,
        remaining=remaining, pre=If(applied, If(wage_only, exclusion, source), 0),
        exempt=And(applied, remaining == 0), local=And(applied, local), line=exclusion > 0,
        exemptTaxable=IntVal(0), exemptTax=IntVal(0),
    )


def _share_inputs(federal_wages, w2s, moves, mode):
    raw_box1 = sum((box1 for _, box1, _ in w2s), IntVal(0))
    denominator = federal_wages - z3_line(raw_box1, mode) + raw_box1
    work_wages = [_work_wages(code, w2s) for code, _, _, _ in moves]
    valid = And(len(moves) >= 2, federal_wages > 0, *(
        And(Not(has_ratio), Not(has_agi), source == wages)
        for (_, has_ratio, has_agi, source), wages in zip(moves, work_wages, strict=True)
    ))
    return valid, denominator, work_wages


def prove_state_reciprocity():
    check_anchors(STATE_RECIPROCITY_ANCHORS)
    nr, flat, pair, res_flat, res_pair, reciprocal, wage_only, local = [
        Bool(f"recip_{name}") for name in ("nr", "flat", "pair", "res_flat", "res_pair", "pair_ok", "wage_only", "local")
    ]
    resident_count, nr_count, source, work_wages = Ints("recip_res_count recip_nr_count recip_source recip_work")
    eligible = _eligible(nr, resident_count, nr_count, flat, pair, res_flat, res_pair, reciprocal)
    prove("Reciprocity requires unanimous eligible resident pairs and yields to explicit OSTC", [
        Not(And(Implies(eligible, And(nr, resident_count > 0, reciprocal, Not(pair), Not(res_pair))),
                Implies(And(eligible, resident_count == 1), Not(flat)),
                Implies(And(eligible, nr_count == 1), Not(res_flat)),
                Implies(And(nr, resident_count > 0, reciprocal, Not(Or(flat, pair, res_flat, res_pair))), eligible))),
    ])
    result = _allocation(eligible, wage_only, local, source, work_wages)
    proof = And(
        Implies(Not(eligible), And(result["exclusion"] == 0, Not(result["applied"]), Not(result["local"]))),
        Implies(result["mixed"], And(result["exclusion"] > 0, result["exclusion"] <= work_wages,
                                    result["remaining"] >= 0, result["remaining"] + result["exclusion"] == source,
                                    result["exempt"] == (source <= work_wages))),
        Implies(And(eligible, wage_only), And(result["exempt"], result["exclusion"] == zmax(0, source))),
        Implies(Not(local), Not(result["local"])),
    )
    prove("Mixed income never loses nonreciprocal source and state-only exclusion never applies locally", [Not(proof)])
    expect_counterexample("Ignoring the explicit other-state credit election changes eligibility", [
        Not(eligible), pair, _eligible(nr, resident_count, nr_count, flat, False, res_flat, res_pair, reciprocal),
    ])

    agi, wages, box1_a, box1_b, box16_a, box16_b = Ints("recip_agi recip_wages recip_b1a recip_b1b recip_b16a recip_b16b")
    w2s = [(0, box1_a, box16_a), (1, box1_b, box16_b)]
    for mode in ROUNDING_MODES:
        # Use one exact decimal share to keep the source-bound arithmetic linear.
        num, den = IntVal(125), IntVal(1000)
        source_at_share = _mixed_source(True, source, wages, z3_line(wages, mode), agi, num, den, mode)
        prorated = _rate(agi, num, den, mode)
        prove(f"An explicit mixed-source ratio may only be snapped down to work wages ({mode})", [
            agi > 0, wages >= 0,
            Not(And(source_at_share >= 0, source_at_share <= prorated,
                    Implies(source_at_share != prorated, source_at_share == z3_line(wages, mode)))),
        ])
        moves = [(0, False, False, box1_a), (1, False, False, box1_b)]
        valid, denominator, numerators = _share_inputs(wages, w2s, moves, mode)
        prove(f"Box 1 fallback for two wage-only moves restores unrounded federal wages ({mode})", [
            wages > 0, box16_a <= 0, box16_b <= 0,
            Not(And(valid, numerators[0] == box1_a, numerators[1] == box1_b,
                    denominator - box1_a - box1_b == wages - z3_line(box1_a + box1_b, mode))),
        ])


def _entry(code, residency="nonresident", **fields):
    return dict(state=code, residency=residency, **fields)


def cases():
    residents = [_entry("MI", "full_year")]
    entry = _entry("IN", stateSourceIncomeCents=700)
    base = dict(home=residents, entry=entry, agi=1000, wages=600, w2s=[[" in ", 700, 500], ["IN", 49, 0], ["xx", 999, 999]])
    variations = [
        {}, dict(wageOnly=True), dict(w2s=[]), dict(home=[]), dict(entry=_entry("IN", "full_year")),
        dict(entry=_entry("IN", "part_year")), dict(home=[_entry("AZ", "full_year")]),
        dict(entry=_entry("IN", "full_year"), wageOnly=True),
        dict(home=[*residents, _entry("AK", "part_year")]),
        dict(home=[*residents, _entry("OH", "part_year")]),
        dict(home=[_entry("MI", "full_year", actualOtherStateTaxPaidCents=0)]),
        dict(home=[_entry("MI", "full_year", doubleTaxedIncomeCents=0)]),
        dict(home=[_entry("MI", "full_year", otherStateCredits=[{"otherState": "IN"}])]),
        dict(home=[_entry("MI", "full_year", otherStateCredits=[{"otherState": "PA"}])]),
        dict(home=[_entry("MI", "full_year", actualOtherStateTaxPaidCents=0)], extra=[_entry("NJ")]),
        dict(entry=dict(entry, actualOtherStateTaxPaidCents=0)),
        dict(entry=dict(entry, doubleTaxedIncomeCents=0)),
        dict(home=[*residents, _entry("OH", "part_year")], entry=dict(entry, doubleTaxedIncomeCents=0)),
        dict(entry=dict(entry, otherStateCredits=[{"otherState": "MI"}])),
        dict(entry=dict(entry, otherStateCredits=[])),
        dict(entry=_entry("DC", stateSourceIncomeCents=199), w2s=[["dc ", 110, -1]]),
        dict(entry=_entry("IN"), wageOnly=True),
        dict(entry=_entry("IN", stateSourceIncomeCents=-1), wageOnly=True),
        dict(entry=_entry("IN", apportionmentRatio="0.5", stateSourceIncomeCents=321), wageOnly=True),
        dict(entry=_entry("IN", apportionmentRatio="1.1"), wageOnly=True, allowAbove=True, scale=1000),
        dict(entry=_entry("IN", apportionmentRatio="0.501"), wageOnly=True, scale=100),
        dict(entry=_entry("IN"), wageOnly=False),
        dict(entry=_entry("IN", stateSourceIncomeCents=0)),
        dict(entry=_entry("IN", apportionmentRatio="0")),
        dict(entry=_entry("IN", apportionmentRatio="0", stateSourceIncomeCents=255), agi=0),
        dict(entry=_entry("IN", apportionmentRatio="-0.1")),
        dict(entry=_entry("IN", apportionmentRatio="0.8"), agi=0),
        dict(entry=_entry("IN", apportionmentRatio="0.8", stateSourceIncomeCents=255), agi=0),
        dict(entry=_entry("IN", apportionmentRatio="0.8", stateSourceIncomeCents=255), agi=1),
        dict(entry=_entry("IN", apportionmentRatio="0.8", stateSourceIncomeCents=255), worldwide=-100),
        dict(entry=_entry("IN", apportionmentRatio="0.8", stateSourceIncomeCents=255), worldwide=1000),
        dict(entry=_entry("IN", apportionmentRatio="0.1")),
        dict(entry=_entry("IN", apportionmentRatio="1.001"), agi=610),
        dict(entry=_entry("IN", apportionmentRatio="0.123"), agi=10_000, w2s=[["IN", 1226, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="1"), agi=10_000, w2s=[["IN", 9996, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.5"), agi=10_000, w2s=[["IN", 4996, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.5"), agi=1_001_999, w2s=[["IN", 500_451, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.001"), agi=1900, w2s=[["IN", 1, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.123456"), agi=900_000_000, w2s=[["IN", 111_110_100, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.1234567"), agi=900_000_000, w2s=[["IN", 111_111_000, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.45"), agi=1000, w2s=[["IN", 425, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.451"), agi=1000, w2s=[["IN", 400, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.45"), agi=1000, w2s=[["IN", 400, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.55"), agi=1000, w2s=[["IN", 500, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.5"), agi=890, w2s=[["IN", 449, 0]]),
        dict(entry=_entry("IN", apportionmentRatio="0.5"), agi=1001, w2s=[["IN", 500, 0]]),
        dict(entry=_entry("IN", stateSourceIncomeCents=80), w2s=[["IN", 49, 0]]),
        dict(entry=_entry("IN", stateSourceIncomeCents=2), w2s=[["IN", 300, 1]]),
    ]
    rows = [dict(base | variant, mode=mode) for mode, variant in product(ROUNDING_MODES, variations)]
    moves = [_entry("MI", "part_year", stateSourceIncomeCents=150), _entry("IN", "part_year", stateSourceIncomeCents=309)]
    for mode in ROUNDING_MODES:
        for move_rows, wages in (
            (moves, 501), (moves, 0), (moves, -1), (moves, 1), (moves[:1], 501), ([], 501),
            ([moves[0], dict(moves[1], apportionmentRatio="0.3")], 501),
            ([moves[0], dict(moves[1], stateSourceFederalAgiCents=0)], 501),
            ([moves[0], dict(moves[1], stateSourceIncomeCents=308)], 501),
            ([moves[0], _entry("IN", "part_year")], 501),
        ):
            rows.append(dict(base, mode=mode, home=move_rows, w2s=[["MI", 151, 150], [" in ", 309, 0], ["NY", 51, 0]], wages=wages))
    return rows


def _ratio(entry):
    value = entry.get("apportionmentRatio")
    if value is None:
        return BoolVal(False), IntVal(0), IntVal(1)
    sign, digits, exponent = Decimal(value).as_tuple()
    numerator = int("".join(map(str, digits))) * (-1 if sign else 1)
    return BoolVal(True), IntVal(numerator * 10**max(0, exponent)), IntVal(10**max(0, -exponent))


def _is_explicit(entry):
    return any(key in entry for key in ("actualOtherStateTaxPaidCents", "doubleTaxedIncomeCents"))


def _row_model(vector):
    entry, mode = vector["entry"], vector["mode"]
    code = entry["state"]
    entries = [*vector["home"], *vector.get("extra", []), entry]
    residents = [row for row in entries if row["residency"] != "nonresident"]
    pairs = [":".join(sorted((row["state"], code))) for row in residents]
    eligible = _eligible(
        entry["residency"] == "nonresident", len(residents), len(entries) - len(residents),
        _is_explicit(entry), bool(entry.get("otherStateCredits")), any(map(_is_explicit, residents)),
        any(item["otherState"] == code for row in residents for item in row.get("otherStateCredits", [])),
        all(pair not in REVERSE and (pair in RECIPROCAL or code == "DC") for pair in pairs),
    )
    w2s = [(state.strip().upper(), IntVal(box1), IntVal(box16)) for state, box1, box16 in vector["w2s"]]
    raw = _work_wages(code, w2s)
    work = z3_line(raw, mode)
    agi, federal_wages = IntVal(vector.get("worldwide", vector["agi"])), IntVal(vector["wages"])
    ratio, num, den = _ratio(entry)
    source = IntVal(entry.get("stateSourceIncomeCents", 0))
    scale = vector.get("scale")
    allow_above = vector.get("allowAbove", False)
    num_wage = num if allow_above else zmin(den, zmax(0, num))
    if scale:
        num_wage, den_wage = z3_round_half_up_nonneg(num_wage * scale, den), IntVal(scale)
    else:
        den_wage = den
    wage_only = vector.get("wageOnly", False)
    wage_source = If(ratio, z3_apply(federal_wages, num_wage, den_wage, mode), z3_line(source, mode))
    mixed_source = _mixed_source(ratio, source, raw, work, agi, num, den, mode)
    allocation = _allocation(eligible, wage_only, code != "IN", If(wage_only, wage_source, mixed_source), work)
    allocation["entrySource"] = If(allocation["mixed"], allocation["remaining"], source)
    allocation["hasSource"] = Or(allocation["mixed"], "stateSourceIncomeCents" in entry)
    allocation["hasRatio"] = And(Not(allocation["mixed"]), ratio)
    moves = [(row["state"], "apportionmentRatio" in row, "stateSourceFederalAgiCents" in row,
              IntVal(row.get("stateSourceIncomeCents", -1))) for row in entries if row["residency"] == "part_year"]
    valid, denominator, numerators = _share_inputs(federal_wages, w2s, moves, mode)
    shares = dict(valid=valid, denominator=denominator, **{str(index): value for index, value in enumerate(numerators)})
    return code, [row["state"] for row in residents], [move[0] for move in moves], allocation, shares


def expected(vector):
    code, residents, moves, allocation_ast, shares_ast = _row_model(vector)
    allocation, shares = concrete_values(allocation_ast), concrete_values(shares_ast)
    applied, exclusion = allocation["applied"], allocation["exclusion"]
    return dict(
        state=code, hasRatio=allocation["hasRatio"], source=allocation["entrySource"] if allocation["hasSource"] else None,
        residents=residents if applied else [], exclusion=exclusion, exempt=allocation["exempt"], local=allocation["local"],
        pre=allocation["pre"] if applied else None,
        wageLines=[["Reciprocity", f"{code} wages exempt under reciprocity with {', '.join(residents)}", exclusion]]
        if allocation["line"] else [],
        exemptLines=[["Taxable", f"{code} taxable income after reciprocity", allocation["exemptTaxable"]],
                     ["Tax", f"{code} income tax after reciprocity", allocation["exemptTax"]]],
        shares=[[state, str(shares[str(index)]), str(shares["denominator"])] for index, state in enumerate(moves)]
        if shares["valid"] else None,
    )


def replay_state_reciprocity():
    replay(Path(__file__).with_name("bun_sync_state_reciprocity.js"), cases, expected)

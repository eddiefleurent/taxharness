"""Z3 proofs and Bun replay for the shared state itemized deduction helpers.

Anchored on `src/tax/states/itemized-deductions.ts`:
- `cappedCharitableDeductionCents` 60/50/30 percent ceilings and floor ordering
- `stateItemizedDeductionCents` component sum, investment interest, and overrides
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

import state_itemized_cases
from anchors import AnchorDrift, check_snippets
from common import (
    ROOT,
    ROUNDING_MODES,
    CheckError,
    concrete_values,
    expect_counterexample,
    nonnegative_line,
    prove,
    rate_nonnegative,
    read,
    zmax,
    zmin,
)
from state_anchor_definitions import STATE_ITEMIZED_DEDUCTIONS_ANCHORS

CHARITY_POOLS = ("cash", "nc30", "nc50", "cons")
CHARITY_MUTANTS = ("skip_floor", "skip_cash_ceiling", "noncash30_ignores_shared_room")
SUM_MUTANTS = (
    "drop_investment_interest", "ignore_federal_charity", "ignore_no_floor_charity", "ignore_entered_charitable_cash",
    "require_entered_schedule_a", "skip_total_cap", "drop_casualty_loss", "medical_floor_kept_in_cents",
)
SUM_FIELDS = (
    "gross", "ltc", "mortgage", "beforeMcc", "interest", "otherTaxes", "charity",
    "gambling", "gamblingUncapped", "other", "casualty", "realEstate", "personal", "salt", "scheduleACash",
)


def _absorb_floor_order(lined, remaining, order):
    after = {}
    for name in order:
        used = zmin(remaining, lined[name])
        after[name] = lined[name] - used
        remaining = remaining - used
    return after


def state_charity_model(pools, extra_cash, farmer, floor, agi, mode: str, mutant: str | None = None):
    lined = {name: nonnegative_line(pools[name], mode) for name in CHARITY_POOLS}
    cons_carry = nonnegative_line(pools.get("consCarry", IntVal(0)), mode)
    lined["cash"] = lined["cash"] + zmax(0, extra_cash)
    remaining = IntVal(0) if mutant == "skip_floor" else zmax(0, floor)
    after_50 = _absorb_floor_order(lined, remaining, ("nc30", "cons", "nc50", "cash"))
    after_100 = _absorb_floor_order(lined, remaining, ("nc30", "nc50", "cash", "cons"))
    after = {name: If(farmer, after_100[name], after_50[name]) for name in CHARITY_POOLS}

    positive_agi = zmax(0, agi)
    sixty, half, thirty = (rate_nonnegative(positive_agi, n, d, mode) for n, d in ((3, 5), (1, 2), (3, 10)))
    cash = after["cash"] if mutant == "skip_cash_ceiling" else zmin(after["cash"], sixty)
    room = zmax(0, half - cash)
    nc50 = zmin(after["nc50"], room)
    nc30 = zmin(after["nc30"], thirty)
    if mutant != "noncash30_ignores_shared_room":
        nc30 = zmin(nc30, zmax(0, room - nc50))
    ceiling = If(farmer, positive_agi, half)
    cons_room = zmax(0, ceiling - cash - nc50 - nc30)
    cons_cur = zmin(after["cons"], cons_room)
    cons_cf = zmin(cons_carry, cons_room - cons_cur)
    cons = cons_cur + cons_cf
    return cash + nc50 + nc30 + cons


def state_itemized_sum_model(v, flags, caps, agi, floor_bps, mutant: str | None = None, mode: str = "cents"):
    has_sch = flags["hasScheduleA"]
    entered = has_sch if mutant == "require_entered_schedule_a" else Or(has_sch, v["interest"] > 0, v["casualty"] > 0)

    def capped(value, name):
        return zmin(value, caps[name]) if name in caps else value

    def tax_line(name):
        return If(has_sch, nonnegative_line(v[name], mode), IntVal(0))

    gross = v["gross"] if flags["includeLtc"] else zmax(0, v["gross"] - v["ltc"])
    floor_mode = "cents" if mutant == "medical_floor_kept_in_cents" else mode
    medical = zmax(0, gross - rate_nonnegative(zmax(0, agi), floor_bps, 10_000, floor_mode))
    mortgage = capped(zmax(0, v["beforeMcc"] if flags["useBeforeMcc"] else v["mortgage"]), "mortgage")
    property_taxes = capped(
        If(flags["includeRealEstate"], tax_line("realEstate"), 0)
        + If(flags["includePersonal"], tax_line("personal"), 0),
        "realEstate",
    )
    interest_source = flags.get("federalInterest", v["interest"])
    interest = If(flags["includeInterest"], zmax(0, interest_source), 0)
    if mutant == "drop_investment_interest":
        interest = IntVal(0)
    base_charity = v["charity"] if mutant == "ignore_federal_charity" else flags.get("federalCharity", v["charity"])
    charity_agi = zmax(0, flags.get("federalAgi", agi))
    no_floor_cash = (
        v["scheduleACash"]
        if mutant == "ignore_entered_charitable_cash"
        else flags.get("enteredCharitableCash", v["scheduleACash"])
    )
    no_floor_charity = zmin(nonnegative_line(no_floor_cash, mode), rate_nonnegative(charity_agi, 3, 5, mode))
    use_no_floor = BoolVal(False) if mutant == "ignore_no_floor_charity" else And(flags["noFloorCharity"], has_sch)
    charity_source = If(use_no_floor, no_floor_charity, base_charity)
    total = (
        medical
        + capped(mortgage + property_taxes, "mortgageAndProperty")
        + interest
        + If(flags["includeOtherTaxes"], zmax(0, v["otherTaxes"]), 0)
        + capped(If(flags["includeSalt"], tax_line("salt"), 0), "salt")
        + If(flags["includeCharitable"], zmax(0, charity_source), 0)
        + If(flags["includeGambling"], v["gamblingUncapped"] if flags["uncapped90"] else v["gambling"], 0)
        + If(flags["includeOther"], zmax(0, v["other"]), 0)
        + (IntVal(0) if mutant == "drop_casualty_loss" else If(flags["includeCasualty"], zmax(0, v["casualty"]), 0))
    )
    if mutant != "skip_total_cap":
        total = capped(total, "total")
    return If(entered, total, IntVal(0))


def _prove_charity() -> None:
    pools = dict(zip(CHARITY_POOLS, Ints("sic_cash sic_nc30 sic_nc50 sic_cons"), strict=True))
    extra, floor, higher_floor, agi = Ints("sic_extra sic_floor sic_higher_floor sic_agi")
    farmer = BoolVal(False)
    domain = [*(term >= 0 for term in pools.values()), extra >= 0, floor >= 0, higher_floor >= floor, agi >= 0]
    for mode in ROUNDING_MODES:
        for farmer in (BoolVal(False), BoolVal(True)):
            total = state_charity_model(pools, extra, farmer, floor, agi, mode)
            entered = sum(nonnegative_line(term, mode) for term in pools.values()) + extra
            ceiling = zmax(
                rate_nonnegative(agi, 3, 5, mode),
                If(farmer, agi, rate_nonnegative(agi, 1, 2, mode)),
            )
            law = And(total >= 0, total <= ceiling, total <= zmax(0, entered - floor))
            prove(f"state charity {mode} farmer={farmer} bounded by ceilings and gifts above floor", [*domain, Not(law)])
    total = state_charity_model(pools, extra, BoolVal(False), floor, agi, "cents")
    zero = dict.fromkeys(CHARITY_POOLS, IntVal(0))
    for mutant, gifts in (
        ("skip_floor", [pools["cash"] == 10_000, pools["nc30"] == 0, floor == 500, agi == 1_000_000]),
        ("skip_cash_ceiling", [pools["cash"] == 900_000, pools["nc30"] == 0, floor == 0, agi == 1_000_000]),
        ("noncash30_ignores_shared_room", [pools["cash"] == 450_000, pools["nc30"] == 300_000, floor == 0, agi == 1_000_000]),
    ):
        fixed = [*gifts, pools["nc50"] == zero["nc50"], pools["cons"] == zero["cons"], extra == 0]
        broken = state_charity_model(pools, extra, BoolVal(False), floor, agi, "cents", mutant=mutant)
        expect_counterexample(f"state charity mutant {mutant}", [*fixed, Not(broken == total)])


def _symbolic_sum_inputs():
    v = {name: Int(f"sis_{name}") for name in SUM_FIELDS}
    flags = {
        name: BoolVal(True)
        for name in (
            "includeLtc", "includeRealEstate", "includePersonal", "includeInterest", "includeOtherTaxes",
            "includeSalt", "includeCharitable", "includeGambling", "includeOther", "includeCasualty",
        )
    }
    flags.update(useBeforeMcc=BoolVal(False), uncapped90=BoolVal(False), hasScheduleA=BoolVal(True), noFloorCharity=BoolVal(False))
    return v, flags


def _prove_sum() -> None:
    v, flags = _symbolic_sum_inputs()
    agi, cap, federal_interest, federal_charity, entered_cash = Ints(
        "sis_agi sis_cap sis_fed_interest sis_fed_charity sis_entered_cash",
    )
    domain = [
        *(term >= 0 for term in v.values()), agi >= 0, cap >= 0, federal_interest >= 0, federal_charity >= 0, entered_cash >= 0,
    ]
    base = state_itemized_sum_model(v, flags, {}, agi, 750)
    without = state_itemized_sum_model(v, {**flags, "includeInterest": BoolVal(False)}, {}, agi, 750)
    capped = state_itemized_sum_model(v, flags, {"total": cap}, agi, 750)
    no_casualty = state_itemized_sum_model(v, {**flags, "includeCasualty": BoolVal(False)}, {}, agi, 750)
    prove("state itemized sum adds casualty losses exactly once", [*domain, Not(base - no_casualty == v["casualty"])])
    prove("state itemized sum adds investment interest exactly once", [*domain, Not(base - without == v["interest"])])
    prove("state itemized total cap bounds a non-negative deduction", [*domain, Not(And(capped >= 0, capped <= cap, capped <= base))])
    overridden = state_itemized_sum_model(
        v, {**flags, "federalInterest": federal_interest, "federalCharity": federal_charity}, {}, agi, 750,
    )
    prove(
        "state itemized federal interest and charity replace component amounts",
        [*domain, Not(overridden == base - v["interest"] - v["charity"] + federal_interest + federal_charity)],
    )
    absent = {**flags, "hasScheduleA": BoolVal(False)}
    no_sch = state_itemized_sum_model(v, absent, {}, agi, 750)
    prove(
        "state itemized without entered Schedule A keeps investment interest and drops to zero without it",
        [*domain, Not(And(Implies(And(v["interest"] == 0, v["casualty"] == 0), no_sch == 0), Implies(v["interest"] > 0, no_sch >= v["interest"])))],
    )
    whole = state_itemized_sum_model(v, flags, {}, agi, 750, mode="wholeDollar")
    kept = state_itemized_sum_model(v, flags, {}, agi, 750, mutant="medical_floor_kept_in_cents", mode="wholeDollar")
    worksheet = [agi == 12_530_000, *(v[name] == 0 for name in SUM_FIELDS if name != "gross"), v["gross"] == 1_750_000]
    prove("state itemized medical floor rounds to whole dollars", [*worksheet, whole != 810_200])
    expect_counterexample("state itemized mutant medical_floor_kept_in_cents", [*worksheet, kept != 810_200])
    fixed = [
        *domain, v["interest"] == 700, v["casualty"] == 800, v["charity"] == 900, v["scheduleACash"] == 1_200,
        federal_charity == 400, entered_cash == 600, agi == 10_000, cap == 100,
    ]
    fed_flags = {**flags, "federalCharity": federal_charity}
    no_floor_flags = {**fed_flags, "noFloorCharity": BoolVal(True)}
    entered_cash_flags = {**no_floor_flags, "enteredCharitableCash": entered_cash}
    for mutant, use_flags, use_caps in (
        ("drop_investment_interest", flags, {}),
        ("ignore_federal_charity", fed_flags, {}),
        ("ignore_no_floor_charity", no_floor_flags, {}),
        ("ignore_entered_charitable_cash", entered_cash_flags, {}),
        ("require_entered_schedule_a", absent, {}),
        ("skip_total_cap", flags, {"total": cap}),
        ("drop_casualty_loss", flags, {}),
    ):
        good = state_itemized_sum_model(v, use_flags, use_caps, agi, 750)
        broken = state_itemized_sum_model(v, use_flags, use_caps, agi, 750, mutant=mutant)
        expect_counterexample(f"state itemized mutant {mutant}", [*fixed, Not(good == broken)])


def prove_state_itemized_deductions() -> None:
    try:
        check_snippets(
            STATE_ITEMIZED_DEDUCTIONS_ANCHORS,
            {path: read(path) for path in STATE_ITEMIZED_DEDUCTIONS_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc
    old, new, modern_cap, legacy_cap = Ints("state_old_debt state_new_debt state_modern_cap state_legacy_cap")
    protected = zmin(old, legacy_cap)
    worksheet = protected + zmin(new, zmax(0, modern_cap - protected))
    combined = zmin(old + new, zmax(modern_cap, protected))
    prove("state combined debt limit preserves separate pre- and post-2017 allowances",
          [old >= 0, new >= 0, modern_cap >= 0, legacy_cap >= modern_cap, worksheet != combined])
    _prove_charity()
    _prove_sum()


def _charity_row(vec: dict, mutant: str | None = None) -> int:
    pools = {name: IntVal(vec[name]) for name in CHARITY_POOLS}
    pools["consCarry"] = IntVal(vec.get("consCarry", 0))
    mode = vec["mode"]
    floor = rate_nonnegative(zmax(0, IntVal(vec["agi"])), 1, 200, mode)
    total = state_charity_model(
        pools, IntVal(0), BoolVal(vec["farmer"]), floor, IntVal(vec["agi"]), mode, mutant=mutant,
    )
    return concrete_values({"total": total})["total"]


def _sum_row(vec: dict, mutant: str | None = None) -> int:
    values = {name: IntVal(vec["values"][name]) for name in SUM_FIELDS}
    flags = {name: BoolVal(value) for name, value in vec["flags"].items()}
    for name in ("federalInterest", "federalCharity", "federalAgi"):
        if name in vec["federal"]:
            flags[name] = IntVal(vec["federal"][name])
    if "enteredCharitableCash" in vec:
        flags["enteredCharitableCash"] = IntVal(vec["enteredCharitableCash"])
    caps = {name: IntVal(value) for name, value in vec["caps"].items()}
    total = state_itemized_sum_model(
        values, flags, caps, IntVal(vec["agi"]), IntVal(vec["floorBps"]), mutant=mutant, mode=vec["mode"],
    )
    return concrete_values({"total": total})["total"]


def _charity_vectors() -> list[dict]:
    scenarios = (
        dict(agi=10_000_000, cash=9_000_049, nc30=0, nc50=0, cons=0, farmer=False),
        dict(agi=10_000_000, cash=4_500_000, nc30=3_000_050, nc50=0, cons=0, farmer=False),
        dict(agi=10_000_000, cash=1_000_050, nc30=20_000, nc50=15_000, cons=0, farmer=False),
        dict(agi=10_000_000, cash=2_000_000, nc30=1_000_000, nc50=4_000_000, cons=3_000_000, farmer=False),
        dict(agi=10_000_000, cash=2_000_000, nc30=0, nc50=0, cons=20_000_000, farmer=True),
        dict(agi=10_000_000, cash=6_050_000, nc30=0, nc50=0, cons=4_000_000, farmer=True),
        dict(agi=40_000_000, cash=0, nc30=0, nc50=0, cons=0, consCarry=5_000_000, farmer=False),
        dict(agi=1_000_000, cash=0, nc30=800_000, nc50=0, cons=0, farmer=False),
        dict(agi=100, cash=50, nc30=0, nc50=0, cons=0, farmer=False),
        dict(agi=1_000_000, cash=600_000, nc30=100_000, nc50=100_000, cons=500_000, farmer=False),
        dict(agi=1_000_000, cash=0, nc30=0, nc50=0, cons=900_000, farmer=False),
        dict(agi=-500, cash=1_000, nc30=1_000, nc50=1_000, cons=0, farmer=False),
    )
    return [dict(mode=mode, **scenario) for mode in ROUNDING_MODES for scenario in scenarios]


def _sum_vectors() -> list[dict]:
    values = dict(
        gross=1_200_000, ltc=200_000, mortgage=800_000, beforeMcc=900_000, interest=70_000, otherTaxes=30_000,
        charity=500_000, gambling=90_000, gamblingUncapped=100_000, other=40_000, casualty=2_000_000, realEstate=600_049,
        personal=50_050, salt=450_000, scheduleACash=0,
    )
    on = dict(
        hasScheduleA=True, includeLtc=True, includeRealEstate=True, includePersonal=True, includeInterest=True,
        includeOtherTaxes=True, includeSalt=True, includeCharitable=True, includeGambling=True, includeOther=True,
        includeCasualty=True, useBeforeMcc=False, uncapped90=False, noFloorCharity=False,
    )
    off = {**on, **{name: False for name in on if name.startswith("include")}}
    base = dict(values=values, flags=on, federal={}, caps={}, agi=10_000_000, floorBps=750)
    scenarios = (
        base,
        {**base, "flags": off},
        {**base, "flags": {**on, "useBeforeMcc": True, "uncapped90": True}, "floorBps": 1000},
        {**base, "federal": dict(federalInterest=123_400, federalCharity=222_200)},
        {**base, "flags": {**on, "noFloorCharity": True}, "values": {**values, "scheduleACash": 2_000_000}, "federal": dict(federalCharity=1_950_000)},
        {**base, "flags": {**on, "noFloorCharity": True}, "values": {**values, "scheduleACash": 2_000_000}, "enteredCharitableCash": 1_000_000, "federal": dict(federalCharity=950_000)},
        {**base, "flags": {**on, "noFloorCharity": True}, "values": {**values, "scheduleACash": 2_000_000}, "enteredCharitableCash": 0, "federal": dict(federalCharity=0)},
        {**base, "flags": {**on, "noFloorCharity": True}, "values": {**values, "scheduleACash": 7_000_000}, "federal": dict(federalAgi=5_000_000, federalCharity=2_975_000)},
        {**base, "flags": {**on, "hasScheduleA": False, "noFloorCharity": True}, "federal": dict(federalCharity=222_200)},
        {**base, "caps": dict(mortgage=500_000, realEstate=400_000, mortgageAndProperty=850_000, salt=100_000)},
        {**base, "caps": dict(total=1_000_000)},
        {**base, "flags": {**on, "hasScheduleA": False}},
        {**base, "flags": {**on, "hasScheduleA": False}, "values": {**values, "interest": 0}},
        {**base, "flags": {**on, "hasScheduleA": False}, "values": {**values, "interest": 0, "casualty": 0}},
        {**base, "flags": {**on, "includeCasualty": False}, "agi": 12_530_000},
    )
    return [dict(mode=mode, **scenario) for mode in ROUNDING_MODES for scenario in scenarios]


def cases() -> list[dict]:
    return state_itemized_cases.cases() + [dict(kind="charity", **v) for v in _charity_vectors()] + [dict(kind="sum", **v) for v in _sum_vectors()]


def expected(vector: dict) -> dict:
    if vector["kind"] == "charity":
        return {"charity": [_charity_row(vector)] * 2}
    if vector["kind"] == "sum":
        return {"total": _sum_row(vector)}
    return state_itemized_cases.expected(vector)


def replay_state_itemized_deductions() -> None:
    charity = [dict(vector=v, expected=_charity_row(v)) for v in _charity_vectors()]
    sums = [dict(vector=v, expected=_sum_row(v)) for v in _sum_vectors()]
    for mutants, rows, model in ((CHARITY_MUTANTS, charity, _charity_row), (SUM_MUTANTS, sums, _sum_row)):
        for mutant in mutants:
            if not any(model(row["vector"], mutant) != row["expected"] for row in rows):
                raise CheckError(3, f"State itemized replay does not distinguish {mutant} mutant")
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_itemized_deductions.js"))],
            input=json.dumps(dict(rows=cases())),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State itemized Bun invocation failed: {exc}") from exc
    if completed.returncode or json.loads(completed.stdout) != [expected(v) for v in cases()]:
        raise CheckError(3, f"State itemized Bun replay failed: {completed.stderr or completed.stdout}")
    print(f"  State itemized replay: {len(charity)} charity caps and {len(sums)} component sum cases")

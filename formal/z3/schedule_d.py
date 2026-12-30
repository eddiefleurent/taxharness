"""Z3 proofs and concrete evaluator for Schedule D capital loss carryforward."""

from __future__ import annotations

from z3 import And, If, Implies, Ints, IntVal, Not

from common import CheckError, concrete_cents, expect_counterexample, prove

def schedule_d_model(st, lt, taxable, cap, *, cap_on: bool = True, used_mode: str = "line3", st_floor: bool = True):
    if used_mode not in ("line3", "noline3"):
        raise CheckError(1, f"unknown schedule-d used mode {used_mode}")
    combined = st + lt
    allowable = If(combined >= -cap, combined, -cap) if cap_on else combined
    loss2 = -allowable
    loss3 = If(taxable + loss2 > 0, taxable + loss2, 0)
    clamped = If(loss2 < loss3, loss2, loss3)
    used = loss2 if used_mode == "noline3" else clamped
    st_loss = If(-st > 0, -st, 0)
    lt_gain = If(lt > 0, lt, 0)
    st_raw = st_loss - (used + lt_gain)
    st_carry = If(st_raw > 0, st_raw, 0) if st_floor else st_raw
    lt_loss = If(-lt > 0, -lt, 0)
    st_gain = If(st > 0, st, 0)
    beyond = used - st_loss
    beyond = If(beyond > 0, beyond, 0)
    lt_raw = lt_loss - (st_gain + beyond)
    lt_carry = If(lt_raw > 0, lt_raw, 0)
    active = combined < 0
    return {
        "combined": combined,
        "allowable": allowable,
        "loss2": loss2,
        "loss3": loss3,
        "used": If(active, used, 0),
        "st": If(active, st_carry, 0),
        "lt": If(active, lt_carry, 0),
        "active": active,
    }


def schedule_d_expected(case: dict) -> dict[str, int]:
    res = schedule_d_model(IntVal(case["st"]), IntVal(case["lt"]), IntVal(case["ti"]), IntVal(case["cap"]))
    return concrete_cents({
        "allowable": res["allowable"],
        "stCarry": res["st"],
        "ltCarry": res["lt"],
        "total": res["st"] + res["lt"],
    })


def prove_schedule_d() -> None:
    proceeds, reported, net, wash = Ints("proceeds reported net wash")
    corrected = reported - (net - wash)
    prove(
        "schedule-d noncovered code B preserves exact gain including wash loss",
        [proceeds - corrected + wash != proceeds - reported + net],
    )
    cap, net_st, net_lt, taxable = Ints("cap st lt ti")
    domain = cap > 0
    live = schedule_d_model(net_st, net_lt, taxable, cap)
    prove(
        "schedule-d deduction and line-3 used bounds",
        [domain, Not(And(
            live["allowable"] >= -cap,
            live["allowable"] >= live["combined"],
            Implies(live["active"], And(live["allowable"] <= 0, -live["allowable"] <= cap)),
            live["used"] >= 0,
            live["used"] <= cap,
            live["used"] <= live["loss3"],
        ))],
    )
    prove(
        "schedule-d carryover is nonnegative",
        [domain, Not(And(live["st"] >= 0, live["lt"] >= 0))],
    )
    prove(
        "schedule-d conservation netST + netLT - appliedLoss = -(carryST + carryLT)",
        [domain, live["active"], Not(
            live["combined"] - (-live["used"]) == -(live["st"] + live["lt"])
        )],
    )
    stepped_st = schedule_d_model(net_st + 1, net_lt, taxable, cap)
    stepped_lt = schedule_d_model(net_st, net_lt + 1, taxable, cap)
    prove(
        "schedule-d one extra cent of short-term gain never cuts the 1040 line or raises carryover",
        [domain, Not(And(
            stepped_st["allowable"] >= live["allowable"],
            stepped_st["st"] + stepped_st["lt"] <= live["st"] + live["lt"],
        ))],
    )
    prove(
        "schedule-d one extra cent of long-term gain never cuts the 1040 line or raises carryover",
        [domain, Not(And(
            stepped_lt["allowable"] >= live["allowable"],
            stepped_lt["st"] + stepped_lt["lt"] <= live["st"] + live["lt"],
        ))],
    )
    bare = schedule_d_model(net_st, net_lt, taxable, cap, cap_on=False)
    expect_counterexample(
        "schedule-d without the loss cap",
        [domain, Not(bare["allowable"] >= -cap)],
    )
    unfloored = schedule_d_model(net_st, net_lt, taxable, cap, st_floor=False)
    expect_counterexample(
        "schedule-d without the short-term carry floor",
        [domain, Not(And(unfloored["st"] >= 0, unfloored["lt"] >= 0))],
    )
    no_line3 = schedule_d_model(net_st, net_lt, taxable, cap, used_mode="noline3")
    expect_counterexample(
        "schedule-d without the taxable-income line 3 clamp",
        [domain, Not(no_line3["used"] <= no_line3["loss3"])],
    )

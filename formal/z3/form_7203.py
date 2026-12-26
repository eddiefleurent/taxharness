"""Bounded Z3 proofs and concrete evaluator for Form 7203 S-corporation stock/debt basis and IRC 704(d) partnership basis."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or

from common import concrete_values

OPEN_ACCOUNT_NOTE_THRESHOLD_CENTS = 2_500_000
CATEGORY_COUNT = 12


def _sum(values):
    total = IntVal(0)
    for value in values:
        total = total + value
    return total


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _min(a, b):
    return If(a < b, a, b)


def round_half_up(num, den):
    return (num * 2 + den) / (den * 2)


class Contracts:
    def __init__(self, prefix: str):
        self.prefix = prefix
        self.count = 0
        self.constraints: list = []

    def fresh(self):
        self.count += 1
        return Int(f"{self.prefix}{self.count}")


def pro_rata_shares(total, weights, *, cumulative: bool = True, ctx: Contracts | None = None):
    whole = _sum(weights)
    capped = _max0(_min(total, whole))
    active = whole != 0
    if ctx is not None and cumulative:
        shares = [ctx.fresh() for _ in weights]
        ctx.constraints.extend(And(sh >= 0, sh <= _max0(w)) for sh, w in zip(shares, weights, strict=True))
        ctx.constraints.append(_sum(shares) == If(active, capped, IntVal(0)))
        return shares
    shares = []
    running = IntVal(0)
    allocated = IntVal(0)
    for weight in weights:
        running = running + weight
        if cumulative:
            nxt = If(active, round_half_up(capped * running, whole), IntVal(0))
            share = nxt - allocated
            allocated = nxt
        else:
            share = If(active, round_half_up(capped * weight, whole), IntVal(0))
        shares.append(share)
    return shares


def nontaxable_repayment(repay, basis, balance, ctx: Contracts | None = None):
    if ctx is not None:
        n = ctx.fresh()
        ctx.constraints.append(
            If(Or(repay <= 0, balance <= 0, basis <= 0), n == 0, If(basis >= balance, n == repay, And(n >= 0, n <= repay, n <= basis)))
        )
        return n
    proportional = _min(repay, round_half_up(repay * basis, If(balance > 0, balance, IntVal(1))))
    return If(balance <= 0, IntVal(0), proportional)


def allocate_losses(totals, stock_available, debt_available, *, cumulative: bool = True, ctx: Contracts | None = None):
    from_stock = pro_rata_shares(stock_available, totals, cumulative=cumulative, ctx=ctx)
    remaining = [t - s for t, s in zip(totals, from_stock, strict=True)]
    from_debt = pro_rata_shares(debt_available, remaining, cumulative=cumulative, ctx=ctx)
    carry = [r - d for r, d in zip(remaining, from_debt, strict=True)]
    return from_stock, from_debt, carry


def form_7203_model(
    begin, contrib, increase_total, dist, nonded, other_dec, totals, loans, *,
    elect: bool = False, cumulative: bool = True, cap_restoration: bool = True, distributions_first: bool = True,
    repaid_first: bool = True, prioritize_zero_gain: bool = False, ctx: Contracts | None = None,
):
    line5 = begin + contrib + increase_total
    gain = _max0(dist - line5)
    line7 = _max0(line5 - dist) if distributions_first else line5
    loss_total = _sum(totals)
    net_increase = increase_total - dist - nonded - loss_total
    reductions = [If(direct, _max0(bal - basis), IntVal(0)) for direct, bal, _add, _rep, basis in loans]
    priorities = [
        (rep > 0) if prioritize_zero_gain else (nontaxable_repayment(rep, basis + add, bal + add, ctx) < rep)
        for _direct, bal, add, rep, basis in loans
    ]
    available = _max0(net_increase)
    if cap_restoration:
        if repaid_first:
            repaid_reds = [If(prio, r, IntVal(0)) for prio, r in zip(priorities, reductions, strict=True)]
            repaid_rest = pro_rata_shares(available, repaid_reds, cumulative=cumulative, ctx=ctx)
            rem_inc = available - _sum(repaid_rest)
            unrepaid_reds = [If(prio, IntVal(0), r) for prio, r in zip(priorities, reductions, strict=True)]
            unrepaid_rest = pro_rata_shares(rem_inc, unrepaid_reds, cumulative=cumulative, ctx=ctx)
            restoration = [a + b for a, b in zip(repaid_rest, unrepaid_rest, strict=True)]
        else:
            restoration = pro_rata_shares(available, reductions, cumulative=cumulative, ctx=ctx)
    else:
        restoration = [If(r > 0, available, IntVal(0)) for r in reductions]
    line12 = _sum(restoration)
    nonded_stock = IntVal(0) if elect else _min(line7, nonded)
    line10 = line7 - nonded_stock
    stock_for_losses = _max0(line10 - line12)
    staged = []
    for (direct, bal, add, rep, basis), rest in zip(loans, restoration, strict=True):
        b = If(direct, basis, IntVal(0))
        a = If(direct, add, IntVal(0))
        balance = bal + add
        before = b + a + rest
        nontax = If(direct, nontaxable_repayment(rep, before, balance, ctx), rep)
        staged.append({"balance": balance, "before": before, "nontax": nontax, "line27": before - nontax, "rep": rep})
    nonded_excess = IntVal(0) if elect else nonded - nonded_stock
    to_debt = pro_rata_shares(nonded_excess, [s["line27"] for s in staged], cumulative=cumulative, ctx=ctx)
    line29 = [_max0(s["line27"] - d) for s, d in zip(staged, to_debt, strict=True)]
    from_stock, from_debt, carry = allocate_losses(totals, stock_for_losses, _sum(line29), cumulative=cumulative, ctx=ctx)
    line11 = _sum(from_stock)
    debt_loss = pro_rata_shares(_sum(from_debt), line29, cumulative=cumulative, ctx=ctx)
    after_loss = [b - d for b, d in zip(line29, debt_loss, strict=True)]
    stock_after = stock_for_losses - line11
    elect_stock = _min(stock_after, nonded) if elect else IntVal(0)
    elect_debt = pro_rata_shares((nonded if elect else IntVal(0)) - elect_stock, after_loss, cumulative=cumulative, ctx=ctx)
    nonded_carry = nonded - elect_stock - _sum(elect_debt) if elect else IntVal(0)
    line15 = _max0(stock_after - elect_stock - other_dec)
    line31 = [a - e for a, e in zip(after_loss, elect_debt, strict=True)]
    gain34 = [_max0(s["rep"] - s["nontax"]) for s in staged]
    return {
        "line5": line5, "gain": gain, "line7": line7, "line10": line10, "line11": line11, "line12": line12, "line15": line15,
        "netIncrease": net_increase, "stockForLosses": stock_for_losses, "priority": priorities, "restoration": restoration,
        "line24": [s["before"] for s in staged], "balance": [s["balance"] for s in staged], "nontax": [s["nontax"] for s in staged],
        "line29": line29, "line31": line31, "gain34": gain34, "fromStock": from_stock, "fromDebt": from_debt, "carry": carry, "nondedCarry": nonded_carry,
    }


def partnership_model(begin, contrib, liab_up, liab_down, income, dist, nonded, totals, *, distributions_first: bool = True, ctx: Contracts | None = None):
    before = begin + contrib + liab_up + income
    distributions = dist + liab_down
    gain = _max0(distributions - before)
    after_dist = _max0(before - distributions) if distributions_first else before
    before_losses = _max0(after_dist - nonded)
    allowed, _debt, carry = allocate_losses(totals, before_losses, IntVal(0), ctx=ctx)
    ending = before_losses - _sum(allowed)
    if not distributions_first:
        ending = _max0(ending - distributions)
    return {"gain": gain, "beforeLosses": before_losses, "allowed": allowed, "carry": carry, "ending": ending}


def _character(loan: dict, ending: int) -> str:
    note = loan["kind"] == "formal_note" or ending > OPEN_ACCOUNT_NOTE_THRESHOLD_CENTS
    if not note:
        return "ordinary"
    return "capital_long" if loan.get("heldOverOneYear", True) else "capital_short"


def _totals(case: dict) -> list:
    return [IntVal(cur + carry) for cur, carry in case["losses"]]


def form_7203_expected(case: dict) -> dict:
    if case["kind"] == "partnership":
        p = case
        m = partnership_model(*(IntVal(p[k]) for k in ("begin", "contrib", "liabUp", "liabDown", "income", "dist", "nonded")), _totals(p))
        v = concrete_values({"gain": m["gain"], "ending": m["ending"], **{f"a{i}": a for i, a in enumerate(m["allowed"])}, **{f"c{i}": c for i, c in enumerate(m["carry"])}})
        n = len(p["losses"])
        return {"gain": v["gain"], "ending": v["ending"], "allowed": [v[f"a{i}"] for i in range(n)], "carry": [v[f"c{i}"] for i in range(n)]}
    loans = [(BoolVal(ln["kind"] != "guarantee"), IntVal(ln["balance"]), IntVal(ln["add"]), IntVal(ln["repay"]), IntVal(ln["basis"])) for ln in case["loans"]]
    m = form_7203_model(
        IntVal(case["begin"]), IntVal(case["contrib"]), IntVal(case["increase"]), IntVal(case["dist"]),
        IntVal(case["nonded"] + case.get("nondedCarry", 0)), IntVal(case["otherDec"]), _totals(case), loans, elect=case["elect"],
    )
    fields = {k: m[k] for k in ("gain", "line11", "line12", "line15", "nondedCarry")}
    for key in ("fromStock", "fromDebt", "carry", "line31", "gain34", "nontax"):
        for i, term in enumerate(m[key]):
            fields[f"{key}{i}"] = term
    v = concrete_values(fields)
    n, k = len(case["losses"]), len(case["loans"])
    lists = {key: [v[f"{key}{i}"] for i in range(n if key in ("fromStock", "fromDebt", "carry") else k)] for key in ("fromStock", "fromDebt", "carry", "line31", "gain34", "nontax")}
    characters = [_character(ln, ln["balance"] + ln["add"] - ln["repay"]) for ln in case["loans"]]
    warnings = int(any(ln["kind"] == "guarantee" for ln in case["loans"])) + sum(
        1 for ln in case["loans"] if ln["kind"] == "open_account" and ln["balance"] + ln["add"] - ln["repay"] > OPEN_ACCOUNT_NOTE_THRESHOLD_CENTS
    )
    return {"warnings": warnings, "gain": v["gain"], "line11": v["line11"], "line12": v["line12"], "line15": v["line15"], "nondedCarry": v["nondedCarry"], **lists, "characters": characters}


def _lemmas(prove, expect_counterexample) -> None:
    total, w1, w2, w3 = Ints("prTotal prW1 prW2 prW3")
    small = And(total >= 0, total <= 300, w1 >= 0, w1 <= 100, w2 >= 0, w2 <= 100, w3 >= 0, w3 <= 100)
    shares = pro_rata_shares(total, [w1, w2, w3])
    prove(
        "pro-rata cumulative half-up shares stay within each weight and sum to min(total, weights)",
        [small, Not(And(*[And(sh >= 0, sh <= w) for sh, w in zip(shares, [w1, w2, w3], strict=True)], _sum(shares) == _min(total, w1 + w2 + w3)))],
    )
    flat = pro_rata_shares(total, [w1, w2, w3], cumulative=False)
    expect_counterexample("pro-rata mutant with independent rounding over-allocates", [small, _sum(flat) != _min(total, w1 + w2 + w3)])
    rep, basis, bal = Ints("nrRepay nrBasis nrBalance")
    n = nontaxable_repayment(rep, basis, bal)
    prove(
        "Form 7203 line 26 nontaxable repayment never exceeds the repayment or the debt basis",
        [And(rep >= 0, rep <= 200, basis >= 0, basis <= 200, bal >= 0, bal <= 200, rep <= bal), Not(And(n >= 0, n <= rep, n <= basis))],
    )


def prove_form_7203(prove, expect_counterexample) -> None:
    _lemmas(prove, expect_counterexample)
    begin, contrib, inc, dist, nonded, other = Ints("f72Begin f72Contrib f72Inc f72Dist f72Nonded f72Other")
    l1, l2 = Ints("f72L1 f72L2")
    bal, add, rep, basis = Ints("f72Bal f72Add f72Rep f72Basis")
    bound = 10**9
    domain = And(*[And(x >= 0, x <= bound) for x in (begin, contrib, inc, dist, nonded, other, l1, l2, bal, add, rep, basis)], basis <= bal, rep <= bal + add)
    loan = [(BoolVal(True), bal, add, rep, basis)]
    for elect in (False, True):
        ctx = Contracts("f72c" + ("e" if elect else "d"))
        m = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], loan, elect=elect, ctx=ctx)
        label = "with the 1.1367-1(g) election" if elect else "in the default order"
        prove(
            f"Form 7203 {label} conserves every loss category and never allows more than stock plus debt basis",
            [
                domain,
                *ctx.constraints,
                Not(
                    And(
                        *[And(s >= 0, d >= 0, c >= 0, s + d + c == t) for s, d, c, t in zip(m["fromStock"], m["fromDebt"], m["carry"], [l1, l2], strict=True)],
                        m["line11"] <= m["stockForLosses"],
                        _sum(m["fromDebt"]) <= _sum(m["line29"]),
                        m["line15"] >= 0,
                        *[x >= 0 for x in m["line31"]],
                    )
                ),
            ],
        )
    ctx = Contracts("f72m")
    m = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], loan, ctx=ctx)
    prove(
        "Form 7203 distributions reduce stock basis first and any excess is gain, never a negative basis",
        [domain, *ctx.constraints, Not(And(m["line7"] + dist - m["gain"] == m["line5"], Implies(m["gain"] > 0, m["line7"] == 0), m["gain"] >= 0))],
    )
    prove(
        "Form 7203 debt basis restoration never exceeds the prior reduction, the net increase, or the loan face",
        [domain, *ctx.constraints, Not(And(m["line12"] <= _max0(m["netIncrease"]), m["line12"] <= bal - basis, m["line24"][0] <= m["balance"][0]))],
    )
    c_l1, c_l2, c_nd = Ints("f72CarryL1 f72CarryL2 f72CarryNd")
    cdom = And(domain, c_l1 >= 0, c_l1 <= bound, c_l2 >= 0, c_l2 <= bound, c_nd >= 0, c_nd <= bound)
    cctx = Contracts("f72cy")
    with_carry = form_7203_model(
        begin, contrib, inc, dist, nonded + c_nd, other, [l1 + c_l1, l2 + c_l2], loan, ctx=cctx,
    )
    prove(
        "Form 7203 prior-year loss and nondeductible carryovers reduce net increase for debt basis restoration",
        [
            cdom,
            *ctx.constraints,
            *cctx.constraints,
            Not(with_carry["netIncrease"] == m["netIncrease"] - c_nd - c_l1 - c_l2),
        ],
    )
    prove(
        "Form 7203 repayment splits into a nontaxable part within debt basis and a reportable gain",
        [domain, *ctx.constraints, Not(And(m["nontax"][0] + m["gain34"][0] == rep, m["nontax"][0] <= m["line24"][0], m["nontax"][0] >= 0))],
    )
    ectx = Contracts("f72x")
    elect = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], loan, elect=True, ctx=ectx)
    prove(
        "the 1.1367-1(g) election never allows less loss than the default ordering",
        [
            domain,
            *ctx.constraints,
            *ectx.constraints,
            *[a == b for a, b in zip(m["restoration"] + m["nontax"], elect["restoration"] + elect["nontax"], strict=True)],
            Not(_sum(elect["fromStock"]) + _sum(elect["fromDebt"]) >= _sum(m["fromStock"]) + _sum(m["fromDebt"])),
        ],
    )
    lctx = Contracts("f72l")
    late = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], loan, distributions_first=False, ctx=lctx)
    expect_counterexample(
        "Form 7203 mutant that applies losses before distributions allows loss the distribution already absorbed",
        [
            domain,
            *ctx.constraints,
            *lctx.constraints,
            *[a == b for a, b in zip(m["restoration"] + m["nontax"], late["restoration"] + late["nontax"], strict=True)],
            nonded == 0,
            Not(_sum(late["fromStock"]) == _sum(m["fromStock"])),
        ],
    )
    rctx = Contracts("f72r")
    loose = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], loan, cap_restoration=False, ctx=rctx)
    expect_counterexample(
        "Form 7203 mutant that restores the whole net increase lifts debt basis above the loan face",
        [domain, *rctx.constraints, loose["line24"][0] > loose["balance"][0]],
    )
    bal2, basis2 = Ints("f72Bal2 f72Basis2")
    two_dom = And(domain, rep > 0, bal2 >= 0, bal2 <= bound, basis2 >= 0, basis2 <= bal2)
    two_loans = [(BoolVal(True), bal, add, rep, basis), (BoolVal(True), bal2, IntVal(0), IntVal(0), basis2)]
    tctx = Contracts("f72t")
    two = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], two_loans, ctx=tctx)
    red1, red2 = bal - basis, bal2 - basis2
    prove(
        "Treas. Reg. 1.1367-2(c)(2) restores gain-bearing repaid debt first and eliminates its repayment gain when net increase covers it",
        [
            two_dom,
            *tctx.constraints,
            Not(
                And(
                    two["restoration"][0] + two["restoration"][1] == _min(_max0(two["netIncrease"]), red1 + red2),
                    Implies(two["priority"][0], two["restoration"][0] == _min(_max0(two["netIncrease"]), red1)),
                    Implies(And(two["priority"][0], two["netIncrease"] <= red1), two["restoration"][1] == 0),
                    Implies(And(two["priority"][0], two["netIncrease"] >= red1), two["gain34"][0] == 0),
                )
            ),
        ],
    )
    nctx = Contracts("f72n")
    naive = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], two_loans, repaid_first=False, ctx=nctx)
    expect_counterexample(
        "Form 7203 mutant that ignores repaid-debt priority leaves taxable repayment gain despite sufficient net increase",
        [two_dom, *nctx.constraints, naive["netIncrease"] >= red1, naive["gain34"][0] > 0],
    )
    zctx = Contracts("f72z")
    over = form_7203_model(begin, contrib, inc, dist, nonded, other, [l1, l2], two_loans, prioritize_zero_gain=True, ctx=zctx)
    expect_counterexample(
        "Form 7203 mutant that prioritizes a zero-gain repayment steers all restoration away from an equal unrepaid note",
        [two_dom, *tctx.constraints, *zctx.constraints, Not(two["priority"][0]), red1 == red2, two["netIncrease"] == red1, red1 > 0, over["restoration"][1] == 0, two["restoration"][1] > 0],
    )
    pb, pc, up, down, pinc, pdist, pnd = Ints("pbBegin pbContrib pbUp pbDown pbInc pbDist pbNonded")
    pdom = And(*[And(x >= 0, x <= bound) for x in (pb, pc, up, down, pinc, pdist, pnd, l1, l2)])
    pctx = Contracts("pbc")
    p = partnership_model(pb, pc, up, down, pinc, pdist, pnd, [l1, l2], ctx=pctx)
    prove(
        "IRC 704(d) partnership basis allows losses only up to basis after distributions and never goes negative",
        [pdom, *pctx.constraints, Not(And(p["ending"] >= 0, _sum(p["allowed"]) <= p["beforeLosses"], *[a + c == t for a, c, t in zip(p["allowed"], p["carry"], [l1, l2], strict=True)], p["gain"] >= 0))],
    )
    plctx = Contracts("pbl")
    pl = partnership_model(pb, pc, up, down, pinc, pdist, pnd, [l1, l2], distributions_first=False, ctx=plctx)
    expect_counterexample(
        "partnership mutant that applies losses before distributions allows loss the distribution already absorbed",
        [pdom, *pctx.constraints, *plctx.constraints, pnd == 0, Not(_sum(pl["allowed"]) == _sum(p["allowed"]))],
    )

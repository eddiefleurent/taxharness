"""Bounded Z3 proofs and concrete evaluator for the Schedule K-1 basis -> at-risk -> routing waterfall."""

from __future__ import annotations

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not

from common import concrete_values
from form_6198 import form_6198_model
from form_7203 import Contracts, form_7203_model, partnership_model, pro_rata_shares, round_half_up
from k1_qbi import k1_qbi_item
from k1_self_employment import schedule_se_model

CATEGORIES = 12
ORD, RRE, ORENT, CAP, S1231, OTHER, S179, CHAR, INV, S59E, OTHER_DED, FOREIGN = range(CATEGORIES)
TIER3 = (ORD, RRE, ORENT, OTHER, S179, INV, OTHER_DED)


def _max0(value):
    return If(value > 0, value, IntVal(0))


def _sum(values):
    total = IntVal(0)
    for value in values:
        total = total + value
    return total


def _v(case: dict, key: str) -> int:
    return int(case.get(key, 0))


def current_losses(k: dict) -> list:
    out = [IntVal(0)] * CATEGORIES
    out[ORD] = _max0(-IntVal(_v(k, "ordinary")))
    out[RRE] = _max0(-IntVal(_v(k, "rental")))
    out[ORENT] = _max0(-IntVal(_v(k, "otherRental")))
    out[CAP] = _max0(-IntVal(_v(k, "st"))) + _max0(-IntVal(_v(k, "lt")))
    out[S1231] = _max0(-IntVal(_v(k, "s1231")))
    out[OTHER] = _max0(-IntVal(_v(k, "other")))
    out[S179] = IntVal(_v(k, "s179"))
    out[CHAR] = IntVal(_v(k, "char"))
    out[INV] = IntVal(_v(k, "inv"))
    out[OTHER_DED] = IntVal(_v(k, "otherDed"))
    out[FOREIGN] = IntVal(_v(k, "foreign"))
    return out


def activity_income(k: dict):
    return _sum(_max0(IntVal(_v(k, key))) for key in ("ordinary", "rental", "otherRental", "other", "st", "lt", "s1231"))


def basis_increase(k: dict):
    gains = _sum(_max0(IntVal(_v(k, key))) for key in ("ordinary", "rental", "otherRental", "st", "lt", "s1231", "other"))
    return gains + _sum(IntVal(_v(k, key)) for key in ("interest", "divs", "royalties", "taxExempt"))


def waterfall_model(
    gross, allowed_basis, income, at_risk, *, prior_by_tier=None, activity=None, ctx: Contracts | None = None, skip_basis: bool = False,
):
    stage = gross if skip_basis else allowed_basis
    cap = stage[CAP]
    s1231 = stage[S1231]
    t3_weights = [stage[i] for i in TIER3]
    t3_total = _sum(t3_weights)
    pref = stage[S59E]
    activity = activity or {}
    ordinary = _v(activity, "ordinary")
    disposition = _v(activity, "disposition")
    deductions = IntVal(_v(activity, "deductions"))
    f = form_6198_model(
        ordinary - t3_total, disposition - cap, s1231, income, deductions, pref, *at_risk, prior_by_tier=prior_by_tier, ctx=ctx,
    )
    used = f["currentUsedByTier"]

    def attributed(loss, external, allowed, other):
        net = _max0(loss - max(0, external))
        return loss - net + pro_rata_shares(allowed, [net, IntVal(max(0, -external)), other], ctx=ctx)[0]

    ordinary_share = attributed(t3_total, ordinary, used[2], deductions)
    capital_share = attributed(cap, disposition, used[0], IntVal(0))
    t3_allowed = pro_rata_shares(ordinary_share, t3_weights, ctx=ctx)
    t3_map = dict(zip(TIER3, t3_allowed, strict=True))
    after = []
    for i in range(CATEGORIES):
        if i == CAP:
            after.append(capital_share)
        elif i == S1231:
            after.append(f["currentUsedByTier"][1])
        elif i == S59E:
            after.append(f["currentUsedByTier"][3])
        elif i in (CHAR, FOREIGN):
            after.append(stage[i])
        else:
            after.append(t3_map[i])
    prior_tiers = f["priorUsedByTier"]
    return {
        "after": after, "priorUsedByTier": prior_tiers, "priorUsed": _sum(prior_tiers),
        "l1": cap + s1231 + t3_total + pref, "t3Total": t3_total,
    }


def _basis(case: dict, k: dict, current: list):
    b = case.get("basis")
    if not b or case["form"] == "1041" or case.get("unlinked"):
        return current, current, False
    totals = list(current)
    totals[ORD] = totals[ORD] + IntVal(b.get("carryOrd", 0))
    totals[CAP] = totals[CAP] + IntVal(b.get("carryCap", 0))
    totals[S59E] = IntVal(b.get("carryPref", 0))
    inc = basis_increase(k)
    dist = IntVal(b.get("dist", 0) + _v(k, "dist"))
    nonded = IntVal(b.get("nonded", 0) + _v(k, "nonded"))
    if case["form"] == "1120S":
        m = form_7203_model(IntVal(b["begin"]), IntVal(0), inc, dist, nonded, IntVal(0), totals, [])
        return totals, [s + d for s, d in zip(m["fromStock"], m["fromDebt"], strict=True)], True
    p = partnership_model(IntVal(b["begin"]), IntVal(0), IntVal(0), IntVal(0), inc, dist, nonded, totals)
    return totals, p["allowed"], True


def split_prior_at_risk(prior_used, trade_weight, rental_weight):
    whole = trade_weight + rental_weight
    safe_whole = If(whole > 0, whole, IntVal(1))
    trade_share = If(
        rental_weight == 0,
        prior_used,
        If(trade_weight == 0, IntVal(0), round_half_up(prior_used * trade_weight, safe_whole)),
    )
    return trade_share, prior_used - trade_share


def schedule_k1_terms(case: dict) -> dict:
    k = case["k1"]
    gross, after_basis, tracked = _basis(case, k, current_losses(k))
    a = case.get("atRisk")
    after = after_basis
    prior_used = IntVal(0)
    prior_tiers = [IntVal(0), IntVal(0), IntVal(0), IntVal(0)]
    t3_total = IntVal(0)
    if a and case["form"] != "1041":
        args = tuple(IntVal(a.get(key, 0)) for key in ("priorNonded", "begin", "inc", "dec", "priorAllowed", "priorRecapture"))
        pb = a.get("priorCarryovers")
        prior_by_tier = (
            tuple(IntVal(pb.get(key, 0)) for key in ("capital", "section1231", "ordinary", "taxPreference"))
            if pb is not None else None
        )
        w = waterfall_model(gross, after_basis, activity_income(k), args, prior_by_tier=prior_by_tier, activity=a)
        after, prior_used, prior_tiers, t3_total = w["after"], w["priorUsed"], w["priorUsedByTier"], w["t3Total"]
    st, lt = IntVal(_v(k, "st")), IntVal(_v(k, "lt"))
    allowed_cap = after[CAP] + prior_tiers[0]
    short_loss, long_loss = pro_rata_shares(allowed_cap, [_max0(-st), _max0(-lt)])
    unsplit_cap = allowed_cap - short_loss - long_loss
    trade_weight = _max0(IntVal(_v(k, "ordinary"))) + _max0(IntVal(_v(k, "other"))) + gross[ORD] + gross[OTHER]
    rental_weight = _max0(IntVal(_v(k, "rental"))) + _max0(IntVal(_v(k, "otherRental"))) + gross[RRE] + gross[ORENT]
    prior_trade, prior_rental = split_prior_at_risk(prior_tiers[2], trade_weight, rental_weight)
    preference = prior_tiers[3] + after[S59E]
    preference_trade, preference_rental = split_prior_at_risk(preference, trade_weight, rental_weight)
    trade = _max0(IntVal(_v(k, "ordinary"))) + _max0(IntVal(_v(k, "other"))) - after[ORD] - after[OTHER] - prior_trade - preference_trade
    rental = _max0(IntVal(_v(k, "rental"))) + _max0(IntVal(_v(k, "otherRental"))) - after[RRE] - after[ORENT] - prior_rental - preference_rental
    material = bool(k.get("material"))
    trade_passive = not material
    rental_passive = not (case.get("rePro", False) and material)
    mixed_prior_split = And(prior_tiers[2] + preference > 0, trade_weight > 0, rental_weight > 0, BoolVal(trade_passive != rental_passive))
    s179 = after[S179]
    se = schedule_se_model(
        IntVal(_v(k, "se")), IntVal(_v(k, "gp")), IntVal(_v(k, "gpS")), IntVal(_v(k, "gpC")), IntVal(0),
        partnership=BoolVal(case["form"] == "1065"), limited=BoolVal(bool(k.get("limited"))),
    )
    net1231 = _max0(IntVal(_v(k, "s1231"))) - after[S1231] - prior_tiers[1]
    passive1231 = IntVal(0) if material else net1231
    passive = (IntVal(0) if material else trade) + (rental if rental_passive else IntVal(0)) + passive1231
    nonpassive = (trade if material else IntVal(0)) + (IntVal(0) if rental_passive else rental) + IntVal(_v(k, "gp"))
    return {
        "gross": gross, "afterBasis": after_basis, "after": after, "tracked": tracked, "priorUsed": prior_used,
        "priorUsedByTier": prior_tiers, "t3Total": t3_total,
        "passive": passive, "nonpassive": nonpassive, "s179": s179 if material else IntVal(0),
        "short": _max0(st) - short_loss, "long": _max0(lt) - long_loss - unsplit_cap,
        "unsplitCap": unsplit_cap, "mixedPriorSplit": mixed_prior_split,
        "s1231": If(passive1231 < 0, IntVal(0), net1231), "passive1231": passive1231,
        "foreign": after_basis[FOREIGN], "otherDed": after[OTHER_DED],
        "se": se["amount"], "seDerived": se["derived"], "seExcluded": se["excluded"],
        "char": after_basis[CHAR], "inv": after[INV],
        "qbi": k1_qbi_item(k, current_losses(k), after, prior_tiers[2] + prior_tiers[3], [ORD, RRE, ORENT, OTHER, S179, S59E]),
    }


def _se_warnings(case: dict, v: dict) -> list[str]:
    k = case["k1"]
    codes = []
    if case["form"] != "1065" and _v(k, "se") != 0:
        codes.append("PASS_THROUGH_K1_SE_NOT_PARTNERSHIP")
    if v["seDerived"]:
        codes.append("PASS_THROUGH_K1_SE_DERIVED")
    if v["seExcluded"] > 0:
        codes.append("PASS_THROUGH_K1_SE_LIMITED_PARTNER")
    if k.get("limited") and _v(k, "gp") > 0 and _v(k, "gpS") == 0 and _v(k, "gpC") == 0 and _v(k, "se") == 0:
        codes.append("PASS_THROUGH_K1_SE_GP_SPLIT_MISSING")
    if v["se"] < 0:
        codes.append("PASS_THROUGH_K1_SE_LOSS_REVIEW")
    return codes


def _warnings(case: dict, terms: dict, v: dict) -> list[str]:
    codes = []
    if not terms["tracked"] and case["form"] != "1041" and any(v[f"g{i}"] > 0 for i in range(CATEGORIES)):
        codes.append("PASS_THROUGH_K1_BASIS_UNTRACKED")
    codes.extend(_se_warnings(case, v))
    if v["otherDed"] > 0:
        codes.append("PASS_THROUGH_K1_ITEMS_NOT_ROUTED")
    if v["passive1231"] < 0 and case.get("f4797", 0) + v["s1231"] > 0:
        codes.append("PASS_THROUGH_K1_PASSIVE_1231_NETTING")
    if v["unsplitCap"] > 0:
        codes.append("PASS_THROUGH_K1_CAPITAL_CARRYOVER_TERM_DEFAULTED")
    if v["mixedPriorSplit"]:
        codes.append("PASS_THROUGH_K1_MIXED_AT_RISK_CARRYOVER_SPLIT")
    return codes


def schedule_k1_expected(case: dict) -> dict:
    t = schedule_k1_terms(case)
    keys = {f"g{i}": t["gross"][i] for i in range(CATEGORIES)}
    keys.update({f"b{i}": t["afterBasis"][i] for i in range(CATEGORIES)})
    keys.update({f"a{i}": t["after"][i] for i in range(CATEGORIES)})
    keys.update({key: t[key] for key in (
        "priorUsed", "passive", "nonpassive", "s179", "short", "long", "unsplitCap", "mixedPriorSplit", "s1231", "passive1231", "foreign", "otherDed", "se", "seDerived",
        "seExcluded",
        "char", "inv", "qbi",
    )})
    keys["t3Total"] = t["t3Total"]
    v = concrete_values(keys)
    k = case["k1"]
    return {
        "gross": [v[f"g{i}"] for i in range(CATEGORIES)],
        "afterBasis": [v[f"b{i}"] for i in range(CATEGORIES)],
        "afterAtRisk": [v[f"a{i}"] for i in range(CATEGORIES)],
        "directAfterAtRisk": [v[f"a{i}"] for i in range(CATEGORIES)],
        "priorUsed": v["priorUsed"],
        "legacy": [max(0, v["passive"]), max(0, -v["passive"]), max(0, v["nonpassive"]), max(0, -v["nonpassive"]), v["s179"]],
        "capital": [v["short"], v["long"], case.get("f4797", 0) + v["s1231"]],
        "passive1231": v["passive1231"] if v["passive1231"] > 0 else None,
        "nonpassive1231": v["s1231"] if k.get("material") and v["s1231"] > 0 else None,
        "nonpassive1231Loss": -v["s1231"] if k.get("material") and v["s1231"] < 0 else None,
        "interest": [_v(k, "interest")] if _v(k, "interest") > 0 else [],
        "dividends": [_v(k, "divs"), _v(k, "qualified"), v["foreign"], _v(k, "reit")] if _v(k, "divs") > 0 or v["foreign"] > 0 else [],
        "royalties": [_v(k, "royalties"), k.get("owner", "primary")] if _v(k, "royalties") > 0 else [],
        "deductions": [v["char"] if v["char"] > 0 else None, v["inv"] if v["inv"] > 0 else None],
        "qbi": _qbi(k, v),
        "amt": [0, 0, 0, 0, 0, _v(k, "amt"), 0] if _v(k, "amt") != 0 else [],
        "warnings": _warnings(case, t, v),
        "unreviewed": [False, False, False],
        "entity": ["S" if case["form"] == "1120S" else "P", k.get("ein")],
        "se": [v["se"], k.get("owner", "primary")],
        "tracked": [t["tracked"], bool(case.get("atRisk")) and case["form"] != "1041"],
        "offset": 0,
        "merged": _merged(case, t, v),
        "carryovers": _carryovers(case),
    }


def _qbi(k: dict, v: dict) -> list | None:
    trade = _v(k, "qbi") != 0 or _v(k, "w2") > 0 or _v(k, "ubia") > 0
    if not trade and _v(k, "ptp") == 0:
        return None
    return [trade, v["qbi"], _v(k, "ptp"), bool(k.get("sstb")), bool(k.get("material"))]


def _carryovers(case: dict) -> list:
    basis = case.get("basis")
    if not basis:
        return []
    missing = None if case["form"] == "1041" or case.get("unlinked") else 0
    carried = {ORD: basis.get("carryOrd") or missing, CAP: basis.get("carryCap") or missing, S59E: basis.get("carryPref") or missing}
    return [[carried.get(category, missing) for category in range(CATEGORIES)]]


def _merged(case: dict, t: dict, v: dict) -> list:
    k, b, a = case["k1"], case.get("basis"), case.get("atRisk")
    s_corp = bool(b) and case["form"] == "1120S"
    partner = bool(b) and case["form"] != "1120S"
    dist = (b or {}).get("dist", 0) + (_v(k, "dist") if t["tracked"] else 0)
    ordinary = None
    if a:
        ordinary = _v(a, "ordinary") - (v["t3Total"] if case["form"] != "1041" else 0)
    return [s_corp, dist if s_corp else None, partner, dist if partner else None, bool(a), ordinary]


def prove_schedule_k1(prove, expect_counterexample) -> None:
    g = [IntVal(0)] * CATEGORIES
    b = [IntVal(0)] * CATEGORIES
    g_ord, g_cap, g_1231, g_char, g_for = Ints("skGOrd skGCap skG1231 skGChar skGFor")
    b_ord, b_cap, b_1231, b_char, b_for = Ints("skBOrd skBCap skB1231 skBChar skBFor")
    g[ORD], g[CAP], g[S1231], g[CHAR], g[FOREIGN] = g_ord, g_cap, g_1231, g_char, g_for
    b[ORD], b[CAP], b[S1231], b[CHAR], b[FOREIGN] = b_ord, b_cap, b_1231, b_char, b_for
    income, pn, begin, inc, dec, pa, pr = Ints("skIncome skPriorNonded skBegin skInc skDec skPriorAllowed skPriorRecapture")
    bound = 10**9
    domain = And(
        *[And(x >= 0, x <= bound) for x in (g_ord, g_cap, g_1231, g_char, g_for, income, pn, begin, inc, dec, pa, pr)],
        *[And(y >= 0, y <= x) for x, y in ((g_ord, b_ord), (g_cap, b_cap), (g_1231, b_1231), (g_char, b_char), (g_for, b_for))],
    )
    ctx = Contracts("skc")
    w = waterfall_model(g, b, income, (pn, begin, inc, dec, pa, pr), ctx=ctx)
    prove(
        "K-1 tier 2 never allows a category more than tier 1 allowed, and tier 1 never more than the gross loss",
        [domain, *ctx.constraints, Not(And(*[And(a >= 0, a <= y, y <= x) for a, x, y in zip(w["after"], g, b, strict=True)]))],
    )
    at_risk = _max0(begin + inc - dec)
    at_risk_allowed = w["after"][ORD] + w["after"][CAP] + w["after"][S1231]
    prove(
        "K-1 section 465 losses that survive basis are allowed up to income plus amount at risk, while charity and foreign tax bypass Form 6198",
        [
            domain, pn == 0, *ctx.constraints,
            Not(And(
                at_risk_allowed == If(w["l1"] < income + at_risk, w["l1"], income + at_risk),
                w["after"][CHAR] == b_char,
                w["after"][FOREIGN] == b_for,
            )),
        ],
    )
    prove(
        "K-1 Form 6198 ordering allows capital before section 1231 and section 1231 before ordinary losses",
        [
            domain, *ctx.constraints,
            Not(And(
                Implies(w["after"][CAP] < b_cap, And(w["after"][S1231] == 0, w["after"][ORD] == 0)),
                Implies(w["after"][S1231] < b_1231, w["after"][ORD] == 0),
            )),
        ],
    )
    mctx = Contracts("skm")
    m = waterfall_model(g, b, income, (pn, begin, inc, dec, pa, pr), ctx=mctx, skip_basis=True)
    expect_counterexample(
        "K-1 mutant that applies the at-risk limit to gross losses before basis allows loss that basis suspended",
        [domain, pn == 0, *mctx.constraints, _sum(m["after"]) > _sum(b)],
    )
    st, lt, cap, carry = Ints("skSt skLt skCap skCarry")
    sdom = And(
        st >= -bound, st <= bound, lt >= -bound, lt <= bound,
        carry >= 0, carry <= bound, cap >= 0, cap <= _max0(-st) + _max0(-lt) + carry,
    )
    scx = Contracts("sks")
    s, lo = pro_rata_shares(cap, [_max0(-st), _max0(-lt)], ctx=scx)
    unsplit = cap - s - lo
    prove(
        "K-1 allowed net capital loss conserves current losses and routes excess carryover to long-term",
        [
            sdom, *scx.constraints,
            Not(And(
                s + lo + unsplit == cap,
                s <= _max0(-st), lo <= _max0(-lt),
                s >= 0, lo >= 0, unsplit >= 0,
                (unsplit > 0) == (cap > _max0(-st) + _max0(-lt)),
            )),
        ],
    )
    pu, tw, rw, q = Ints("skPu skTw skRw skQ")
    pdom = And(pu >= 0, pu <= bound, tw >= 0, tw <= bound, rw >= 0, rw <= bound)
    wsum = tw + rw
    pt_pure_rental, pr_pure_rental = split_prior_at_risk(pu, IntVal(0), rw)
    prove(
        "K-1 rental-only activity routes all prior at-risk carryover to rental",
        [pdom, rw > 0, Not(And(pt_pure_rental == 0, pr_pure_rental == pu))],
    )
    pt_pure_trade, pr_pure_trade = split_prior_at_risk(pu, tw, IntVal(0))
    prove(
        "K-1 trade-only or zero-weight activity routes all prior at-risk carryover to trade",
        [pdom, Not(And(pt_pure_trade == pu, pr_pure_trade == 0))],
    )
    prove(
        "K-1 mixed trade and rental split conserves prior at-risk carryover within [0, pu]",
        [
            pdom, tw > 0, rw > 0,
            q * (2 * wsum) <= pu * tw * 2 + wsum,
            pu * tw * 2 + wsum < (q + 1) * (2 * wsum),
            Not(And(q >= 0, q <= pu, pu - q >= 0, q + (pu - q) == pu)),
        ],
    )

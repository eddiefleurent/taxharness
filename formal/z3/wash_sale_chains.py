"""Bounded Z3 proofs and concrete evaluator for wash-sale chains and cross-account ledger."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Int, Ints, IntVal, Not, Or, Q, Real, ToReal

from common import _abs, _max0, _min2, concrete_values
from wash_sale_budget import prove_wash_sale_budget, wash_sale_budget_expected

WASH_WINDOW_DAYS = 30
SHARE_UNITS_FAST_MARGIN = Q(1, 1000)
SHARE_UNITS_FLOAT_ERR_BOUND = Q(1, 10000)


def pro_rata_z3(cents, part, whole: int):
    return (cents * part + (whole // 2)) / whole


def wash_sale_3lot_model(
    loss_cents,
    u1,
    u2,
    u3,
    whole: int,
    *,
    cumulative: bool = True,
):
    if cumulative:
        c1 = u1
        c2 = u1 + u2
        c3 = u1 + u2 + u3
        d1 = pro_rata_z3(loss_cents, c1, whole)
        a1 = d1
        d2 = pro_rata_z3(loss_cents, c2, whole) - a1
        a2 = a1 + d2
        d3 = pro_rata_z3(loss_cents, c3, whole) - a2
        a3 = a2 + d3
    else:
        d1 = pro_rata_z3(loss_cents, u1, whole)
        d2 = pro_rata_z3(loss_cents, u2, whole)
        d3 = pro_rata_z3(loss_cents, u3, whole)
        a3 = d1 + d2 + d3
    return {"d1": d1, "d2": d2, "d3": d3, "total": a3}


def wash_match_eligibility_model(
    loss_sold,
    rep_acq,
    rep_sold,
    has_rep_sold,
    same_acct,
    is_crypto,
    is_mtm=BoolVal(False),
    *,
    window_days: int = WASH_WINDOW_DAYS,
    exclude_crypto: bool = True,
    exclude_mtm: bool = True,
):
    del rep_sold, has_rep_sold
    in_window = And(rep_acq >= loss_sold - window_days, rep_acq <= loss_sold + window_days)
    not_crypto = Not(is_crypto) if exclude_crypto else BoolVal(True)
    not_mtm = Not(is_mtm) if exclude_mtm else BoolVal(True)
    return And(not_crypto, not_mtm, Not(same_acct), in_window)


def single_account_short_circuit_model(
    entries: list[tuple],
    *,
    require_defined_account: bool = True,
    exclude_exempt: bool = True,
):
    """Model buildCapitalLotContext's singleAccount / singleLedgerAccount tracker over finite entries.

    Each entry is (is_exempt, has_acct, acct_id).
    """
    non_exempt_count = IntVal(0)
    has_first = BoolVal(False)
    first_acct = IntVal(0)
    single_acct = BoolVal(True)
    for is_exempt, has_acct, acct_id in entries:
        active = Not(is_exempt) if exclude_exempt else BoolVal(True)
        non_exempt_count = If(active, non_exempt_count + 1, non_exempt_count)
        next_single = If(
            Not(has_acct),
            BoolVal(False) if require_defined_account else single_acct,
            If(Not(has_first), single_acct, If(first_acct != acct_id, BoolVal(False), single_acct)),
        )
        next_has_first = If(has_acct, BoolVal(True), has_first)
        next_first_acct = If(And(has_acct, Not(has_first)), acct_id, first_acct)
        single_acct = If(active, next_single, single_acct)
        has_first = If(active, next_has_first, has_first)
        first_acct = If(active, next_first_acct, first_acct)
    return Or(non_exempt_count == 0, And(single_acct, has_first))


def unsold_parsed_buys_model(
    sold_total,
    b1,
    b2,
    *,
    decrement_sold: bool = True,
):
    """Model sequential same-key inventory deduction in unsoldParsedBuys."""
    taken1 = _min2(sold_total, b1)
    sold_after1 = (sold_total - taken1) if decrement_sold else sold_total
    rem1 = b1 - taken1
    taken2 = _min2(sold_after1, b2)
    sold_after2 = (sold_after1 - taken2) if decrement_sold else sold_after1
    rem2 = b2 - taken2
    return {
        "taken1": taken1,
        "taken2": taken2,
        "rem1": rem1,
        "rem2": rem2,
        "soldAfter2": sold_after2,
    }


def wash_link_model(
    disallowed,
    loss_sold,
    piece_acq,
    rep_acq,
    rep_ira,
    *,
    ira_permanent: bool = True,
    tack_sign: int = -1,
):
    held_days = loss_sold - piece_acq
    tacked_day = rep_acq + tack_sign * held_days
    basis_add = If(rep_ira, IntVal(0), disallowed) if ira_permanent else disallowed
    perm_disallowed = If(rep_ira, disallowed, IntVal(0)) if ira_permanent else IntVal(0)
    return {
        "basisAddCents": basis_add,
        "permanentDisallowedCents": perm_disallowed,
        "tackedDay": tacked_day,
    }


def wash_sale_chains_expected(case: dict) -> dict:
    if case["kind"].startswith("budget_"):
        return wash_sale_budget_expected(case)
    if case["kind"] == "pro_rata_3lot":
        whole = int(case["whole"])
        vals = concrete_values(
            wash_sale_3lot_model(
                IntVal(case["lossCents"]),
                IntVal(case["u1"]),
                IntVal(case["u2"]),
                IntVal(case["u3"]),
                whole,
            )
        )
        return {
            "disallowed": [vals["d1"], vals["d2"], vals["d3"]],
            "firstShare": vals["d1"],
            "ledgerDisallowed": [vals["d1"], vals["d2"], vals["d3"]],
            "totalDisallowedCents": vals["total"],
        }
    if case["kind"] == "eligibility":
        is_mtm = bool(
            case.get("isMarkToMarket", False)
            or case.get("lossIsMarkToMarket", False)
            or case.get("repIsMarkToMarket", False)
        )
        elig = wash_match_eligibility_model(
            IntVal(case["lossSoldDay"]),
            IntVal(case["repAcqDay"]),
            IntVal(case.get("repSoldDay", 0)),
            BoolVal(case.get("repSoldDay") is not None),
            BoolVal(case["sameAccount"]),
            BoolVal(bool(case["isCrypto"] or case.get("repIsCrypto", False))),
            BoolVal(is_mtm),
        )
        vals = concrete_values({"eligible": elig})
        return {"eligible": vals["eligible"], "ledgerEligible": vals["eligible"]}
    link = wash_link_model(
        IntVal(case["disallowedCents"]),
        IntVal(case["lossSoldDay"]),
        IntVal(case["pieceAcqDay"]),
        IntVal(case["repAcqDay"]),
        BoolVal(case["repIra"]),
    )
    vals = concrete_values(link)
    return {
        "basisAddCents": vals["basisAddCents"],
        "permanentDisallowedCents": vals["permanentDisallowedCents"],
        "tackedDay": vals["tackedDay"],
    }


def prove_wash_sale_chains(prove, expect_counterexample) -> None:
    prove_wash_sale_budget(prove, expect_counterexample)
    loss_cents, u1, u2, u3 = Ints("wsLossCents wsU1 wsU2 wsU3")
    for whole in (3, 7, 10):
        m = wash_sale_3lot_model(loss_cents, u1, u2, u3, whole)
        extra = Int("wsAdditionalBasis")
        revised = wash_sale_3lot_model(loss_cents + extra, u1, u2, u3, whole)
        total_u = u1 + u2 + u3
        prove(
            f"wash-sale fully matched loss passes added basis through existing shares (whole={whole})",
            [loss_cents >= 0, extra >= 0, u1 >= 0, u2 >= 0, u3 >= 0, total_u == whole,
             revised["total"] - m["total"] != extra],
        )
        dom = [loss_cents >= 0, u1 >= 0, u2 >= 0, u3 >= 0, total_u <= whole]
        prove(
            f"wash-sale 3-lot cumulative pro-rata conservation (whole={whole})",
            [
                *dom,
                Not(And(
                    m["d1"] >= 0,
                    m["d2"] >= 0,
                    m["d3"] >= 0,
                    m["total"] == pro_rata_z3(loss_cents, total_u, whole),
                    m["total"] <= loss_cents,
                    Implies(total_u == whole, m["total"] == loss_cents),
                )),
            ],
        )

    per_match_mut = wash_sale_3lot_model(loss_cents, u1, u2, u3, 3, cumulative=False)
    expect_counterexample(
        "wash-sale per-match rounding mutant violates cumulative conservation",
        [
            loss_cents >= 0,
            u1 >= 0,
            u2 >= 0,
            u3 >= 0,
            u1 + u2 + u3 == 3,
            Not(per_match_mut["total"] == loss_cents),
        ],
    )

    loss_sold, rep_acq, rep_sold = Ints("wsLossSold wsRepAcq wsRepSold")
    has_rep_sold, same_acct, is_crypto, is_mtm = (
        Bool("wsHasRepSold"),
        Bool("wsSameAcct"),
        Bool("wsIsCrypto"),
        Bool("wsIsMtm"),
    )
    elig = wash_match_eligibility_model(loss_sold, rep_acq, rep_sold, has_rep_sold, same_acct, is_crypto, is_mtm)
    prove(
        "wash-sale 30-day window, crypto/MTM exclusion, same-account, and pre-sold eligibility",
        [
            Not(And(
                Implies(elig, _abs(rep_acq - loss_sold) <= WASH_WINDOW_DAYS),
                Implies(elig, Not(same_acct)),
                Implies(elig, Not(is_crypto)),
                Implies(elig, Not(is_mtm)),
                Implies(
                    And(
                        Not(is_crypto),
                        Not(is_mtm),
                        Not(same_acct),
                        _abs(rep_acq - loss_sold) == WASH_WINDOW_DAYS,
                    ),
                    elig,
                ),
                Implies(
                    And(
                        Not(is_crypto),
                        Not(is_mtm),
                        Not(same_acct),
                        _abs(rep_acq - loss_sold) <= WASH_WINDOW_DAYS,
                        has_rep_sold,
                        rep_sold <= loss_sold,
                    ),
                    elig,
                ),
                Implies(_abs(rep_acq - loss_sold) > WASH_WINDOW_DAYS, Not(elig)),
            )),
        ],
    )

    win31_mut = wash_match_eligibility_model(loss_sold, rep_acq, rep_sold, has_rep_sold, same_acct, is_crypto, is_mtm, window_days=31)
    expect_counterexample(
        "wash-sale 31-day window mutant accepts out-of-window replacement",
        [win31_mut, Not(_abs(rep_acq - loss_sold) <= WASH_WINDOW_DAYS)],
    )
    sold_mut = And(elig, Or(Not(has_rep_sold), rep_sold > loss_sold))
    expect_counterexample(
        "wash-sale already-sold guard mutant rejects replacement sold on or before loss sale",
        [elig, has_rep_sold, rep_sold <= loss_sold, Not(sold_mut)],
    )
    crypto_mut = wash_match_eligibility_model(loss_sold, rep_acq, rep_sold, has_rep_sold, same_acct, is_crypto, is_mtm, exclude_crypto=False)
    expect_counterexample(
        "wash-sale missing crypto exclusion accepts crypto replacement",
        [crypto_mut, is_crypto],
    )
    mtm_mut = wash_match_eligibility_model(loss_sold, rep_acq, rep_sold, has_rep_sold, same_acct, is_crypto, is_mtm, exclude_mtm=False)
    expect_counterexample(
        "wash-sale missing mark-to-market exclusion accepts IRC 475(f) lot",
        [mtm_mut, is_mtm],
    )

    disallowed, piece_acq = Ints("wsDisallowed wsPieceAcq")
    rep_ira = Bool("wsRepIra")
    link = wash_link_model(disallowed, loss_sold, piece_acq, rep_acq, rep_ira)
    final_sold = Int("wsFinalSold")
    prove(
        "wash-sale IRA permanent disallowance and holding-period tacking",
        [
            disallowed >= 0,
            loss_sold >= piece_acq,
            final_sold >= rep_acq,
            Not(And(
                link["basisAddCents"] + link["permanentDisallowedCents"] == disallowed,
                Implies(rep_ira, And(link["basisAddCents"] == 0, link["permanentDisallowedCents"] == disallowed)),
                Implies(Not(rep_ira), And(link["basisAddCents"] == disallowed, link["permanentDisallowedCents"] == 0)),
                link["tackedDay"] <= rep_acq,
                (final_sold - link["tackedDay"]) == (final_sold - rep_acq) + (loss_sold - piece_acq),
            )),
        ],
    )

    ira_mut = wash_link_model(disallowed, loss_sold, piece_acq, rep_acq, rep_ira, ira_permanent=False)
    expect_counterexample(
        "wash-sale IRA basis-add mutant violates permanent disallowance",
        [disallowed > 0, rep_ira, Not(ira_mut["basisAddCents"] == 0)],
    )
    tack_mut = wash_link_model(disallowed, loss_sold, piece_acq, rep_acq, rep_ira, tack_sign=1)
    expect_counterexample(
        "wash-sale inverted tacking-sign mutant shortens holding period",
        [disallowed >= 0, loss_sold > piece_acq, final_sold >= rep_acq, Not((final_sold - tack_mut["tackedDay"]) == (final_sold - rep_acq) + (loss_sold - piece_acq))],
    )

    # singleAccount / singleLedgerAccount short-circuit soundness (capital-lot-context.ts)
    ex1, ex2, ex3 = Bool("scExempt1"), Bool("scExempt2"), Bool("scExempt3")
    ha1, ha2, ha3 = Bool("scHasAcct1"), Bool("scHasAcct2"), Bool("scHasAcct3")
    a1, a2, a3 = Ints("scAcct1 scAcct2 scAcct3")
    sc_entries = [(ex1, ha1, a1), (ex2, ha2, a2), (ex3, ha3, a3)]
    single_acct = single_account_short_circuit_model(sc_entries)
    has_cross_pair = Or(*[
        And(Not(ex_i), Not(ex_j), Not(And(ha_i, ha_j, a_i == a_j)))
        for i, (ex_i, ha_i, a_i) in enumerate(sc_entries)
        for ex_j, ha_j, a_j in sc_entries[i + 1 :]
    ])
    prove(
        "capital-lot-context singleAccount short-circuit excludes all cross-account active pairs",
        [Not(And(Implies(single_acct, Not(has_cross_pair)), Implies(And(ex1, Not(ex2), ha2, Not(ex3), ha3, a2 == a3), single_acct)))],
    )
    sc_missing_acct_mut = single_account_short_circuit_model(sc_entries, require_defined_account=False)
    expect_counterexample(
        "capital-lot-context missing undefined-account check breaks singleAccount soundness",
        [sc_missing_acct_mut, has_cross_pair],
    )

    # unsoldParsedBuys inventory unit conservation (capital-lot-context.ts)
    sold_total, buy1, buy2 = Ints("upbSoldTotal upbBuy1 upbBuy2")
    upb = unsold_parsed_buys_model(sold_total, buy1, buy2)
    upb_dom = [sold_total >= 0, buy1 > 0, buy2 > 0]
    prove(
        "capital-lot-context unsoldParsedBuys unit conservation",
        [
            *upb_dom,
            Not(And(
                upb["taken1"] >= 0, upb["taken2"] >= 0, upb["rem1"] >= 0, upb["rem2"] >= 0, upb["soldAfter2"] >= 0,
                upb["taken1"] + upb["taken2"] == _min2(sold_total, buy1 + buy2),
                upb["rem1"] + upb["rem2"] + upb["taken1"] + upb["taken2"] == buy1 + buy2,
                upb["soldAfter2"] + upb["taken1"] + upb["taken2"] == sold_total,
                upb["rem1"] + upb["rem2"] == _max0(buy1 + buy2 - sold_total),
            )),
        ],
    )
    upb_mut = unsold_parsed_buys_model(sold_total, buy1, buy2, decrement_sold=False)
    expect_counterexample(
        "capital-lot-context unsoldParsedBuys non-decrementing mutant over-deducts sold units",
        [*upb_dom, Not(upb_mut["taken1"] + upb_mut["taken2"] <= sold_total)],
    )

    # shareUnits float fast-path equivalence to exact rational half-up rounding (wash-sale-ledger.ts)
    exact_scaled, float_scaled = Real("suExactScaled"), Real("suFloatScaled")
    fl, exact_round = Ints("suFloor suExactRound")
    frac = float_scaled - ToReal(fl)
    fast_units = If(frac > Q(1, 2), fl + 1, fl)
    float_err_ok = And(float_scaled - exact_scaled <= SHARE_UNITS_FLOAT_ERR_BOUND, exact_scaled - float_scaled <= SHARE_UNITS_FLOAT_ERR_BOUND)
    floor_def = And(ToReal(fl) <= float_scaled, float_scaled < ToReal(fl + 1))
    exact_round_def = And(ToReal(exact_round) <= exact_scaled + Q(1, 2), exact_scaled + Q(1, 2) < ToReal(exact_round + 1))
    fast_guard = Or(frac - Q(1, 2) > SHARE_UNITS_FAST_MARGIN, Q(1, 2) - frac > SHARE_UNITS_FAST_MARGIN)
    prove(
        "wash-sale-ledger shareUnits float fast-path matches exact rational half-up rounding",
        [exact_scaled > 0, float_scaled >= 0, float_err_ok, floor_def, exact_round_def, fast_guard, Not(And(fast_units == exact_round, (fast_units > 0) == (exact_round > 0)))],
    )
    expect_counterexample(
        "wash-sale-ledger shareUnits zero-margin mutant diverges from exact rational half-up rounding",
        [exact_scaled > 0, float_scaled >= 0, float_err_ok, floor_def, exact_round_def, frac != Q(1, 2), fast_units != exact_round],
    )

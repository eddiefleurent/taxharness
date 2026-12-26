"""Z3 proofs and concrete evaluator for Form 8839 Adoption Credit."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or, substitute

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values
from tapers import taper_ratio_model

ADOPTION_CARRYFORWARD_YEARS = 5

ADOPTION_PARAMS: dict[int, tuple[int, int, int, int]] = {
    2022: (1_489_000, 22_341_000, 26_341_000, 0),
    2023: (1_595_000, 23_923_000, 27_923_000, 0),
    2024: (1_681_000, 25_215_000, 29_215_000, 0),
    2025: (1_728_000, 25_919_000, 29_919_000, 500_000),
    2026: (1_767_000, 26_508_000, 30_508_000, 512_000),
}


def _child_adoption_model(
    has_share,
    share_c,
    prior_exp,
    qual_exp,
    special_needs,
    magi,
    year: int,
    mode: str,
):
    max_yr, phase_start, phase_end, _ = ADOPTION_PARAMS[year]
    max_c = If(has_share, _min2(_line_nonneg(share_c, mode), IntVal(max_yr)), IntVal(max_yr))
    room = _max0(max_c - _line_nonneg(prior_exp, mode))
    tentative = If(special_needs, room, _min2(room, _line_nonneg(qual_exp, mode)))
    taper_rounding = "wholeDollar" if mode == "wholeDollar" else "halfUp"
    after_phase = taper_ratio_model(
        tentative,
        IntVal(0),
        magi,
        IntVal(phase_start),
        IntVal(phase_end - phase_start),
        taper_rounding,
        "reduction",
    )
    phase_red = tentative - after_phase
    return {
        "maxCreditCents": max_c,
        "tentativeCreditCents": tentative,
        "phaseoutReductionCents": phase_red,
        "creditAfterPhaseoutCents": after_phase,
    }


def form_8839_model(
    buckets: list[tuple],
    children: list[tuple],
    magi,
    tax_limit,
    year: int,
    status: str,
    mode: str,
    *,
    filter_expired: bool = True,
    enforce_mfs_current: bool = True,
    enforce_mfs_joint_origin: bool = True,
    cap_refundable: bool = True,
    shared_refundable_cap: bool = False,
    fifo_carryforward_first: bool = True,
    mfs_lived_apart: bool = False,
):
    _, _, _, ref_cap = ADOPTION_PARAMS[year]
    mfs_exception = status == "mfs" and mfs_lived_apart
    current_allowed = ((status != "mfs") or mfs_exception) if enforce_mfs_current else True
    needs_joint = ((status == "mfs") and not mfs_exception) if enforce_mfs_joint_origin else False
    limit = _max0(tax_limit)

    invalid_sum = IntVal(0)
    expired_sum = IntVal(0)
    live_in_sum = IntVal(0)
    eligible_cf_sum = IntVal(0)
    lapsed_sum = IntVal(0)
    cf_out_prior = IntVal(0)
    used_prior_list = []
    rem_prior_list = []

    child_models = []
    remaining_ref_cap = IntVal(ref_cap)
    if current_allowed:
        for ch in children:
            base = _child_adoption_model(*ch, magi, year, mode)
            after_phase = base["creditAfterPhaseoutCents"]
            if not cap_refundable:
                refundable = after_phase
            elif shared_refundable_cap:
                refundable = _min2(after_phase, remaining_ref_cap)
                remaining_ref_cap = remaining_ref_cap - refundable
            else:
                refundable = _min2(after_phase, IntVal(ref_cap))
            nonrefundable = after_phase - refundable
            child_models.append({
                **base,
                "refundableCreditCents": refundable,
                "nonrefundableCreditCents": nonrefundable,
            })
    refundable_total = sum((cm["refundableCreditCents"] for cm in child_models), IntVal(0))
    current_nonref = sum((cm["nonrefundableCreditCents"] for cm in child_models), IntVal(0))

    room = limit
    current_used = IntVal(0)
    if not fifo_carryforward_first:
        current_used = _min2(room, current_nonref)
        room = room - current_used

    for origin_yr, raw_amt, from_joint in buckets:
        amt = _line_nonneg(raw_amt, mode)
        pos = amt > 0
        is_invalid = And(pos, origin_yr >= year)
        is_expired = And(pos, IntVal(year) - origin_yr > ADOPTION_CARRYFORWARD_YEARS) if filter_expired else BoolVal(False)
        is_live = And(pos, origin_yr < year, Not(is_expired))
        invalid_sum = invalid_sum + If(is_invalid, amt, IntVal(0))
        expired_sum = expired_sum + If(is_expired, amt, IntVal(0))
        live_amt = If(is_live, amt, IntVal(0))
        live_in_sum = live_in_sum + live_amt
        elig = And(is_live, Or(Not(BoolVal(needs_joint)), from_joint))
        eligible_cf_sum = eligible_cf_sum + If(elig, amt, IntVal(0))
        used = If(elig, _min2(room, live_amt), IntVal(0))
        room = room - used
        rem = live_amt - used
        carryable = IntVal(year + 1) - origin_yr <= ADOPTION_CARRYFORWARD_YEARS
        cf_out_prior = cf_out_prior + If(And(is_live, carryable), rem, IntVal(0))
        lapsed_sum = lapsed_sum + If(And(is_live, Not(carryable)), rem, IntVal(0))
        used_prior_list.append(used)
        rem_prior_list.append(rem)

    if fifo_carryforward_first:
        current_used = _min2(room, current_nonref)
    current_rem = current_nonref - current_used
    cf_out_total = cf_out_prior + current_rem
    nonref_used = sum(used_prior_list, current_used)
    return {
        "magiCents": magi,
        "childModels": child_models,
        "usedPrior": used_prior_list,
        "remPrior": rem_prior_list,
        "refundableCreditCents": refundable_total,
        "currentNonrefundableCents": current_nonref,
        "nonrefundableAvailableCents": eligible_cf_sum + current_nonref,
        "carryforwardInCents": live_in_sum,
        "eligibleCarryforwardCents": eligible_cf_sum,
        "expiredCarryforwardCents": expired_sum,
        "invalidCarryforwardCents": invalid_sum,
        "lapsedCarryforwardCents": lapsed_sum,
        "taxLimitCents": limit,
        "nonrefundableCreditCents": nonref_used,
        "carryforwardOutCents": cf_out_total,
        "currentUsedCents": current_used,
        "currentRemainingCents": current_rem,
    }


def form_8839_expected(case: dict) -> dict:
    # Sort buckets by originYear matching live.sort((a, b) => a.originYear - b.originYear).
    sorted_buckets = sorted(case.get("carryforwards", []), key=lambda b: b["originYear"])
    buckets = [
        (IntVal(b["originYear"]), IntVal(b["amountCents"]), BoolVal(b["fromPriorJointReturn"]))
        for b in sorted_buckets
    ]
    children = [
        (
            BoolVal(ch.get("maxCreditShareCents") is not None),
            IntVal(ch.get("maxCreditShareCents") or 0),
            IntVal(ch.get("priorYearExpensesCents", 0)),
            IntVal(ch.get("qualifiedExpensesCents", 0)),
            BoolVal(ch.get("specialNeedsFinalized", False)),
        )
        for ch in case.get("children", [])
    ]
    model = form_8839_model(
        buckets, children, IntVal(case["magi"]), IntVal(case["taxLimit"]),
        case["year"], case["status"], case["mode"],
        mfs_lived_apart=bool(case.get("mfsLivedApartException", False)),
    )
    scalar_keys = (
        "magiCents", "refundableCreditCents", "nonrefundableAvailableCents",
        "carryforwardInCents", "eligibleCarryforwardCents", "expiredCarryforwardCents",
        "invalidCarryforwardCents", "lapsedCarryforwardCents", "taxLimitCents",
        "nonrefundableCreditCents", "carryforwardOutCents",
    )
    vals = concrete_values({k: model[k] for k in scalar_keys})
    # Per-bucket carryforward ledger: production sorts live buckets by originYear, consumes
    # FIFO, drops non-carryable remainders, and appends any current-year remainder as a new
    # bucket tagged fromPriorJointReturn iff the filer is MFJ (includesSpouseWages).
    rem_vals = concrete_values({f"rem{i}": e for i, e in enumerate(model["remPrior"])})
    current_rem = concrete_values({"current": model["currentRemainingCents"]})["current"]
    year = case["year"]
    buckets_out = []
    for i, bucket in enumerate(sorted_buckets):
        amount = rem_vals[f"rem{i}"]
        if amount > 0 and year + 1 - bucket["originYear"] <= ADOPTION_CARRYFORWARD_YEARS:
            buckets_out.append({
                "originYear": bucket["originYear"],
                "amountCents": amount,
                "fromPriorJointReturn": bool(bucket["fromPriorJointReturn"]),
            })
    if current_rem > 0:
        buckets_out.append({
            "originYear": year,
            "amountCents": current_rem,
            "fromPriorJointReturn": case["status"] == "mfj",
        })
    vals["carryforwardsOut"] = buckets_out
    return vals


def prove_form_8839(prove, expect_counterexample) -> None:
    o1, o2, o3, a1, a2, a3 = Ints("f8839O1 f8839O2 f8839O3 f8839A1 f8839A2 f8839A3")
    j1, j2, j3 = Bool("f8839J1"), Bool("f8839J2"), Bool("f8839J3")
    s1, p1, q1, s2, p2, q2 = Ints("f8839S1 f8839P1 f8839Q1 f8839S2 f8839P2 f8839Q2")
    hs1, sn1, hs2, sn2 = Bool("f8839Hs1"), Bool("f8839Sn1"), Bool("f8839Hs2"), Bool("f8839Sn2")
    magi1, magi2, tlim = Ints("f8839Magi1 f8839Magi2 f8839Tlim")

    buckets = [(o1, a1, j1), (o2, a2, j2), (o3, a3, j3)]
    children = [(hs1, s1, p1, q1, sn1), (hs2, s2, p2, q2, sn2)]
    dom = [o1 <= o2, o2 <= o3, a1 >= 0, a2 >= 0, a3 >= 0, s1 >= 0, p1 >= 0, q1 >= 0, s2 >= 0, p2 >= 0, q2 >= 0]

    def _baseline_assertions(m1, status, year, mode, mfs_lived_apart=False):
        origins, joints, amts = [o1, o2, o3], [j1, j2, j3], [a1, a2, a3]
        restricted_mfs = status == "mfs" and not mfs_lived_apart
        zero_use = [
            Implies(
                Or(origins[i] >= IntVal(year), IntVal(year) - origins[i] > ADOPTION_CARRYFORWARD_YEARS,
                   And(BoolVal(restricted_mfs), Not(joints[i]))),
                m1["usedPrior"][i] == 0,
            ) for i in range(3)
        ]
        transitive_fifo = [
            Implies(
                And(m1["usedPrior"][j] > 0, origins[i] < IntVal(year),
                    IntVal(year) - origins[i] <= ADOPTION_CARRYFORWARD_YEARS,
                    Or(BoolVal(not restricted_mfs), joints[i])),
                m1["remPrior"][i] == 0,
            ) for i in range(3) for j in range(i + 1, 3)
        ]
        # Current-first law: any positive current-year use exhausts every
        # eligible prior bucket (used_i == avail_i, avail_i = lined raw amount).
        current_first = [
            Implies(
                And(m1["currentUsedCents"] > 0, origins[i] < IntVal(year),
                    IntVal(year) - origins[i] <= ADOPTION_CARRYFORWARD_YEARS,
                    Or(BoolVal(not restricted_mfs), joints[i])),
                m1["usedPrior"][i] == _line_nonneg(amts[i], mode),
            ) for i in range(3)
        ]
        return [
            m1["nonrefundableCreditCents"] >= 0,
            m1["nonrefundableCreditCents"] <= _max0(tlim),
            m1["nonrefundableCreditCents"] <= m1["nonrefundableAvailableCents"],
            m1["carryforwardOutCents"] >= 0,
            m1["lapsedCarryforwardCents"] >= 0,
            m1["carryforwardInCents"] + m1["currentNonrefundableCents"]
            == m1["nonrefundableCreditCents"] + m1["carryforwardOutCents"] + m1["lapsedCarryforwardCents"],
            Implies(BoolVal(restricted_mfs), And(
                m1["refundableCreditCents"] == 0, m1["currentNonrefundableCents"] == 0)),
            *zero_use, *transitive_fifo, *current_first,
        ]

    for mode in ROUNDING_MODES:
        for year, (max_yr, _, phase_end, ref_cap) in ADOPTION_PARAMS.items():
            c1 = _child_adoption_model(hs1, s1, p1, q1, sn1, magi1, year, mode)
            c2 = _child_adoption_model(hs1, s1, p1, q1, sn1, magi2, year, mode)
            prove(
                f"form-8839 {year} {mode} per-child bounds and MAGI antitonicity via taper_ratio_model",
                [
                    s1 >= 0, p1 >= 0, q1 >= 0, magi2 >= magi1,
                    Not(And(
                        c1["creditAfterPhaseoutCents"] >= 0,
                        c2["creditAfterPhaseoutCents"] >= 0,
                        c1["creditAfterPhaseoutCents"] <= max_yr,
                        Implies(magi1 >= phase_end, c1["creditAfterPhaseoutCents"] == 0),
                        c2["creditAfterPhaseoutCents"] <= c1["creditAfterPhaseoutCents"],
                    )),
                ],
            )
            replacements = []
            child_bounds = []
            for index, child in enumerate(children):
                earlier, later = Ints(f"f8839After{index} f8839Later{index}")
                for magi, credit in ((magi1, earlier), (magi2, later)):
                    model = _child_adoption_model(*child, magi, year, mode)
                    replacements.append((model["creditAfterPhaseoutCents"], credit))
                child_bounds.extend([0 <= later, later <= earlier, earlier <= max_yr])
            # single/mfj/hoh share identical adoption rules; mfs gates current-year credit and joint-origin carryforwards unless mfs_lived_apart is set.
            m_single = None
            for status, mfs_apart in (("single", False), ("mfs", False), ("mfs", True)):
                m1 = form_8839_model(buckets, children, magi1, tlim, year, status, mode, mfs_lived_apart=mfs_apart)
                m2 = form_8839_model(buckets, children, magi2, tlim, year, status, mode, mfs_lived_apart=mfs_apart)
                if status == "single":
                    m_single = m1
                after_phase_sum = sum((cm["creditAfterPhaseoutCents"] for cm in m1["childModels"]), IntVal(0))
                parity_checks = (
                    [
                        m1["refundableCreditCents"] == m_single["refundableCreditCents"],
                        m1["nonrefundableAvailableCents"] == m_single["nonrefundableAvailableCents"],
                        m1["eligibleCarryforwardCents"] == m_single["eligibleCarryforwardCents"],
                        m1["nonrefundableCreditCents"] == m_single["nonrefundableCreditCents"],
                        m1["carryforwardOutCents"] == m_single["carryforwardOutCents"],
                        m1["lapsedCarryforwardCents"] == m_single["lapsedCarryforwardCents"],
                    ]
                    if mfs_apart and m_single is not None
                    else []
                )
                prove(
                    f"form-8839 {year} {status} apart={mfs_apart} {mode} per-child refundable caps, MAGI antitonicity, FIFO, MFS gates, and conservation",
                    [
                        *dom, magi2 >= magi1, *child_bounds,
                        substitute(Not(And(
                            m1["refundableCreditCents"] >= 0,
                            m1["refundableCreditCents"] <= 2 * ref_cap,
                            *[cm["refundableCreditCents"] <= ref_cap for cm in m1["childModels"]],
                            m1["refundableCreditCents"] + m1["currentNonrefundableCents"] == after_phase_sum,
                            m2["refundableCreditCents"] <= m1["refundableCreditCents"],
                            m2["currentNonrefundableCents"] <= m1["currentNonrefundableCents"],
                            *_baseline_assertions(m1, status, year, mode, mfs_lived_apart=mfs_apart),
                            *parity_checks,
                        )), *replacements),
                    ],
                )

    no_exp = form_8839_model(buckets, children, magi1, tlim, 2025, "single", "cents", filter_expired=False)
    expect_counterexample(
        "form-8839 omitting expired bucket filter allows 6-year-old carryforward",
        [*dom, o1 == 2019, a1 > 0, tlim >= a1, Not(no_exp["usedPrior"][0] == 0)],
    )
    no_mfs_j = form_8839_model(buckets, children, magi1, tlim, 2025, "mfs", "cents", enforce_mfs_joint_origin=False)
    expect_counterexample(
        "form-8839 omitting MFS joint-origin gate uses non-joint carryforward",
        [*dom, o1 == 2023, a1 > 0, Not(j1), tlim >= a1, Not(no_mfs_j["usedPrior"][0] == 0)],
    )
    no_ref_cap = form_8839_model(buckets, children, magi1, tlim, 2025, "single", "cents", cap_refundable=False)
    expect_counterexample(
        "form-8839 uncapped refundable mutant exceeds 2025 $5,000 per-child cap",
        [*dom, Not(no_ref_cap["refundableCreditCents"] <= 1_000_000)],
    )
    shared_ref_cap = form_8839_model(
        buckets, children, magi1, tlim, 2025, "single", "cents", shared_refundable_cap=True,
    )
    expect_counterexample(
        "form-8839 shared return refundable cap mutant undercredits second child",
        [*dom, magi1 == 0, q1 >= 500_000, q2 >= 500_000,
         shared_ref_cap["childModels"][0]["refundableCreditCents"] == 500_000,
         shared_ref_cap["childModels"][1]["refundableCreditCents"] == 0],
    )
    # Current-first mutant (fifo_carryforward_first=False) run against the exact
    # baseline theorem above: it must falsify that theorem (used_current > 0 while
    # an eligible bucket is not exhausted), not merely lapse more than baseline.
    lifo = form_8839_model(buckets, children, magi1, tlim, 2025, "single", "cents", fifo_carryforward_first=False)
    expect_counterexample(
        "form-8839 current-first mutant falsifies baseline current-first theorem on lapsing bucket",
        [*dom, o1 == 2020, a1 > 0, a2 == 0, a3 == 0, q1 > 0, tlim > 0,
         lifo["currentUsedCents"] > 0, lifo["usedPrior"][0] != _line_nonneg(a1, "cents"),
         Not(And(*_baseline_assertions(lifo, "single", 2025, "cents")))],
    )

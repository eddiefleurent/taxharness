"""Z3 proofs and concrete evaluators for Form 8582 (aggregate and activity-level)."""

from __future__ import annotations

from z3 import Or as Or
from common import _alloc_prop_z3 as _alloc_prop_z3, _line_nonneg as _line_nonneg, _line_signed as _line_signed, _max0 as _max0, _min2 as _min2, _round_nonneg as _round_nonneg, concrete_values as concrete_values

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import (
    ROUNDING_MODES, expect_counterexample, nonnegative_line, prove, rate_nonnegative, z3_line, zmax, zmin,
)

def form_8582_model(
    rental_raw,
    additional_rental,
    royalties,
    income_before,
    adjustments,
    max_allow,
    zero_at,
    active_ok,
    mode: str,
    *,
    prior_suspended=0,
    prior_non_active=0,
    prior_active_ok=True,
    half_se=0,
    tax_year: int = 2025,
    disposed_all=False,
    cap_enabled: bool = True,
    active_gate: bool = True,
    release_on_disposition: bool = True,
    include_prior_suspended: bool = True,
    respect_prior_active_gate: bool = True,
    apply_half_se_rule: bool = True,
    force_half_se_addback: bool = False,
):
    rental = z3_line(rental_raw, mode) + additional_rental
    prior_active_raw = nonnegative_line(prior_suspended, mode) if include_prior_suspended else IntVal(0)
    prior_non_active_raw = nonnegative_line(prior_non_active, mode) if include_prior_suspended else IntVal(0)
    prior_active_expr = BoolVal(prior_active_ok) if isinstance(prior_active_ok, bool) else prior_active_ok
    eligible_prior = If(prior_active_expr, prior_active_raw, 0)
    ineligible_prior = prior_non_active_raw + If(prior_active_expr, 0, prior_active_raw)
    prior = eligible_prior + ineligible_prior
    passive_income = zmax(0, rental)
    current_loss = zmax(0, -rental)
    net_passive = rental - prior
    adds_back_half_se = (tax_year <= 2025) if apply_half_se_rule else False
    if force_half_se_addback:
        adds_back_half_se = True
    half_se_addback = half_se if adds_back_half_se else IntVal(0)
    magi = zmax(0, income_before + royalties - adjustments + half_se_addback)
    pos_room = zmax(0, zero_at - magi)
    phased = rate_nonnegative(pos_room, 1, 2, mode)
    raw_allow = zmin(max_allow, phased)
    allow = If(active_ok, raw_allow, 0) if active_gate else raw_allow
    net_loss = -net_passive
    eligible_active_loss = zmax(0, -(rental - eligible_prior))
    special_cap = zmin(net_loss, zmin(eligible_active_loss, allow)) if respect_prior_active_gate else zmin(net_loss, allow)
    disposed_expr = BoolVal(disposed_all) if isinstance(disposed_all, bool) else disposed_all
    if not cap_enabled:
        allowed_net_loss = If(net_passive >= 0, 0, net_loss)
    elif release_on_disposition:
        allowed_net_loss = If(net_passive >= 0, 0, If(disposed_expr, net_loss, special_cap))
    else:
        allowed_net_loss = If(net_passive >= 0, 0, special_cap)
    allowed_loss = If(net_passive >= 0, prior, passive_income + allowed_net_loss)
    sched_e = If(net_passive >= 0, net_passive + royalties, -allowed_net_loss + royalties)
    disallowed = If(net_passive >= 0, 0, net_loss - allowed_net_loss)
    return {
        "rental": rental,
        "prior": prior,
        "eligiblePrior": eligible_prior,
        "ineligiblePrior": ineligible_prior,
        "eligibleActiveLoss": eligible_active_loss,
        "currentLoss": current_loss,
        "netPassive": net_passive,
        "magi": magi,
        "scheduleEOrdinaryIncomeCents": sched_e,
        "allowedNetLoss": allowed_net_loss,
        "passiveLossAllowedCents": allowed_loss,
        "passiveLossDisallowedCents": disallowed,
        "allow": allow,
    }


def prove_form_8582() -> None:
    rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, prior_susp, prior_non_act, half_se = Ints(
        "rep8582 add8582 roy8582 inc8582 adj8582 max8582 zero8582 prior8582 pna8582 hse8582"
    )
    active, prior_active, disposed = Bool("active8582"), Bool("priorActive8582"), Bool("disposed8582")
    domain = And(
        max_allow > 0, zero_at >= 2 * max_allow, royalties >= 0, adj >= 0,
        prior_susp >= 0, prior_non_act >= 0, half_se >= 0,
    )

    for mode in ROUNDING_MODES:
        for year in (2025, 2026):
            live = form_8582_model(
                rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, mode,
                prior_suspended=prior_susp, prior_non_active=prior_non_act, prior_active_ok=prior_active,
                half_se=half_se, tax_year=year, disposed_all=disposed,
            )
            prove(
                f"form-8582 {mode} {year} passive loss conservation, non-active prior gate, disposition release, and MAGI gates",
                [domain, Not(And(
                    live["passiveLossDisallowedCents"] >= 0,
                    live["passiveLossAllowedCents"] >= 0,
                    live["passiveLossAllowedCents"] + live["passiveLossDisallowedCents"] == live["currentLoss"] + live["prior"],
                    live["scheduleEOrdinaryIncomeCents"] == live["rental"] - live["prior"] + live["passiveLossDisallowedCents"] + royalties,
                    Implies(live["netPassive"] >= 0, And(
                        live["scheduleEOrdinaryIncomeCents"] == live["rental"] - live["prior"] + royalties,
                        live["passiveLossAllowedCents"] == live["prior"],
                        live["passiveLossDisallowedCents"] == 0,
                    )),
                    Implies(disposed, And(
                        live["passiveLossDisallowedCents"] == 0,
                        live["passiveLossAllowedCents"] == live["currentLoss"] + live["prior"],
                        live["scheduleEOrdinaryIncomeCents"] == live["rental"] - live["prior"] + royalties,
                    )),
                    Implies(And(Not(disposed), live["netPassive"] < 0), And(
                        live["allowedNetLoss"] <= max_allow,
                        live["allowedNetLoss"] <= live["eligibleActiveLoss"],
                    )),
                    Implies(And(Not(disposed), live["rental"] >= 0, live["eligiblePrior"] == 0), live["allowedNetLoss"] == 0),
                    Implies(And(Not(disposed), live["netPassive"] < 0, Not(active)), And(
                        live["allowedNetLoss"] == 0,
                        live["passiveLossDisallowedCents"] == -live["netPassive"],
                    )),
                    Implies(And(Not(disposed), live["netPassive"] < 0, live["magi"] >= zero_at), live["allowedNetLoss"] == 0),
                ))],
            )
        step = form_8582_model(
            rental_raw, add_rental, royalties, inc_before + 1, adj, max_allow, zero_at, active, mode,
            prior_suspended=prior_susp, prior_non_active=prior_non_act, prior_active_ok=prior_active,
            half_se=half_se, tax_year=2025, disposed_all=False,
        )
        base_nd = form_8582_model(
            rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, mode,
            prior_suspended=prior_susp, prior_non_active=prior_non_act, prior_active_ok=prior_active,
            half_se=half_se, tax_year=2025, disposed_all=False,
        )
        base_2026 = form_8582_model(
            rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, mode,
            prior_suspended=prior_susp, prior_non_active=prior_non_act, prior_active_ok=prior_active,
            half_se=half_se, tax_year=2026, disposed_all=False,
        )
        prove(
            f"form-8582 {mode} higher MAGI never increases allowed loss and 2025 half-SE add-back never exceeds 2026 allowance",
            [domain, Not(And(
                step["passiveLossAllowedCents"] <= base_nd["passiveLossAllowedCents"],
                base_nd["magi"] >= base_2026["magi"],
                base_nd["passiveLossAllowedCents"] <= base_2026["passiveLossAllowedCents"],
            ))],
        )
    uncapped = form_8582_model(
        rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, "cents",
        prior_suspended=prior_susp, disposed_all=False, cap_enabled=False,
    )
    expect_counterexample(
        "form-8582 without the active-rental allowance cap",
        [domain, uncapped["netPassive"] < 0, Not(uncapped["allowedNetLoss"] <= max_allow)],
    )
    no_active = form_8582_model(
        rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, "cents",
        prior_suspended=prior_susp, disposed_all=False, active_gate=False,
    )
    expect_counterexample(
        "form-8582 ignoring active-participation / MFS living-apart gate",
        [domain, no_active["netPassive"] < 0, Not(active), Not(no_active["allowedNetLoss"] == 0)],
    )
    no_prior_active_gate = form_8582_model(
        rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, "cents",
        prior_suspended=IntVal(0), prior_non_active=prior_non_act, disposed_all=False, respect_prior_active_gate=False,
    )
    expect_counterexample(
        "form-8582 applying $25k special allowance to non-active prior suspended passive losses",
        [domain, rental_raw >= 0, add_rental == 0, prior_non_act > rental_raw, active,
         Not(no_prior_active_gate["allowedNetLoss"] == 0)],
    )
    no_release = form_8582_model(
        rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, "cents",
        prior_suspended=prior_susp, disposed_all=True, release_on_disposition=False,
    )
    expect_counterexample(
        "form-8582 ignoring full-disposition passive loss release",
        [domain, Not(no_release["passiveLossDisallowedCents"] == 0)],
    )
    no_prior = form_8582_model(
        rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, "cents",
        prior_suspended=prior_susp, disposed_all=disposed, include_prior_suspended=False,
    )
    expect_counterexample(
        "form-8582 dropping prior-year suspended passive loss from conservation",
        [domain, prior_susp > 0, Not(no_prior["passiveLossAllowedCents"] + no_prior["passiveLossDisallowedCents"] == no_prior["currentLoss"] + prior_susp)],
    )
    no_half_se_2025 = form_8582_model(
        rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, "cents",
        half_se=half_se, tax_year=2025, disposed_all=False, apply_half_se_rule=False,
    )
    expect_counterexample(
        "form-8582 pre-2026 omitting half-SE MAGI add-back understates MAGI",
        [domain, half_se > 0, inc_before + royalties >= adj,
         no_half_se_2025["magi"] < inc_before + royalties - adj + half_se],
    )
    forced_half_se_2026 = form_8582_model(
        rental_raw, add_rental, royalties, inc_before, adj, max_allow, zero_at, active, "cents",
        half_se=half_se, tax_year=2026, disposed_all=False, force_half_se_addback=True,
    )
    expect_counterexample(
        "form-8582 2026 wrongly adding back half-SE to MAGI overstates MAGI",
        [domain, half_se > 0, inc_before + royalties >= adj,
         forced_half_se_2026["magi"] > inc_before + royalties - adj],
    )
    a_ira, a_8815, a_8582, b_ira, b_8582, f8_proc, f8_int, f8_qual, other_ab = Ints(
        "f8582AIra f8582A8815 f8582A8582 f8582BIra f8582B8582 f8582F8P f8582F8I f8582F8Q f8582Other"
    )
    ab_dom = [
        a_ira >= 0, a_8815 >= 0, a_8582 >= 0, b_ira >= 0, b_8582 >= 0,
        f8_proc >= 0, f8_int >= 0, f8_qual >= 0, other_ab >= 0,
    ]
    for mode in ROUNDING_MODES:
        la_ira, la_8815, la_8582 = nonnegative_line(a_ira, mode), nonnegative_line(a_8815, mode), nonnegative_line(a_8582, mode)
        lb_ira, lb_8582, l_other = nonnegative_line(b_ira, mode), nonnegative_line(b_8582, mode), nonnegative_line(other_ab, mode)
        has_8815 = Or(nonnegative_line(f8_proc, mode) > 0, nonnegative_line(f8_int, mode) > 0, nonnegative_line(f8_qual, mode) > 0)
        rec_adopt = zmax(zmax(la_ira, la_8815), la_8582)
        rec_bond = If(has_8815, IntVal(0), zmax(lb_ira, lb_8582))
        total_ab = rec_adopt + rec_bond + l_other
        prove(
            f"form-8582 {mode} exclusion add-back reconciles adoption and pre-Form-8815 savings bond exclusions",
            [*ab_dom, Not(And(
                Implies(Not(has_8815), And(
                    total_ab >= la_ira + lb_ira + l_other,
                    total_ab >= la_8582 + lb_8582 + l_other,
                    total_ab >= la_8815 + lb_ira + l_other,
                )),
                Implies(has_8815, total_ab == rec_adopt + l_other),
                total_ab <= la_ira + la_8815 + la_8582 + lb_ira + lb_8582 + l_other,
            ))],
        )
    expect_counterexample(
        "form-8582 exclusion add-back ignoring iraDeduction savings bond exclusion understates add-back",
        [*ab_dom, f8_proc == 0, f8_int == 0, f8_qual == 0, b_ira > b_8582,
         zmax(zmax(a_ira, a_8815), a_8582) + b_8582 + other_ab < zmax(zmax(a_ira, a_8815), a_8582) + zmax(b_ira, b_8582) + other_ab],
    )
    expect_counterexample(
        "form-8582 exclusion add-back double-counting manual savings bond interest when Form 8815 is active",
        [*ab_dom, f8_proc > 0, b_ira > 0,
         zmax(zmax(a_ira, a_8815), a_8582) + zmax(b_ira, b_8582) + other_ab > zmax(zmax(a_ira, a_8815), a_8582) + other_ab],
    )

from form_8582_activities import form_8582_activities_model as form_8582_activities_model, form_8582_activities_expected as form_8582_activities_expected, prove_form_8582_activities as prove_form_8582_activities  # noqa: E402

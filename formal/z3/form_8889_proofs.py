"""Extracted helpers for form_8889."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, Implies, Ints, IntVal, Not, is_true, simplify
from common import (
    CheckError, HSA_LIMITS, ROUNDING_MODES, expect_counterexample,
    nonnegative_line, prove, rate_nonnegative, zmax, zmin,
)

from form_8889 import hsa_account_model, hsa_conservation, hsa_effective_months, hsa_family_split, hsa_prorated_limit


def prove_hsa() -> None:
    family, agreed_share, employer, direct, limit, prior_excess = Ints("family agreedShare employer direct limit hsaPriorExcess")
    base_lim, months, s_months, med_start, gross, rollover, earnings, timely_w, qualified, acct_val = Ints(
        "hsaBaseLim hsaMonths hsaSpouseMonths hsaMedStart hsaGross hsaRoll hsaEarn hsaTimelyW hsaQual hsaAcctVal"
    )
    gross2, timely_w2, qualified2 = Ints("hsaGross2 hsaTimelyW2 hsaQual2")
    has_agreement, last_month, dist_exc, owner_age_65 = (
        Bool("agreed"), Bool("hsaLastMonth"), Bool("hsaDistExc"), Bool("hsaOwnerAge65"),
    )
    family_domain = [family > 0, family % 100 == 0, agreed_share >= 0]
    full_domain = [
        limit >= 0, employer >= 0, direct >= 0, prior_excess >= 0,
        gross >= 0, rollover >= 0, earnings >= 0, timely_w >= 0, qualified >= 0, acct_val >= 0,
    ]
    for mode in ROUNDING_MODES:
        primary, spouse = hsa_family_split(family, agreed_share, has_agreement, mode)
        aligned = And(primary % 100 == 0, spouse % 100 == 0) if mode == "wholeDollar" else True
        prove(f"form-8889 {mode} family split conserves the full family limit, including odd-dollar totals", [
            *family_domain, Not(And(primary >= 0, spouse >= 0, primary + spouse == family, aligned)),
        ])
        p_med, s_med = hsa_family_split(
            family, agreed_share, has_agreement, mode, primary_months=months, spouse_months=s_months,
        )
        p_cap = rate_nonnegative(family * months, 1, 12, mode)
        s_cap = rate_nonnegative(family * s_months, 1, 12, mode)
        comb_cap = rate_nonnegative(family * zmax(months, s_months), 1, 12, mode)
        prove(f"form-8889 {mode} Medicare-aware family split gives full limit to single eligible spouse and conserves overlap", [
            *family_domain, months >= 0, months <= 12, s_months >= 0, s_months <= 12,
            Not(And(
                p_med >= 0, s_med >= 0,
                p_med <= p_cap, s_med <= s_cap,
                p_med + s_med == comb_cap,
                Implies(s_months == 0, And(p_med == p_cap, s_med == 0)),
                Implies(months == 0, And(p_med == 0, s_med == s_cap)),
            )),
        ])
        prorated = hsa_prorated_limit(nonnegative_line(base_lim, mode), months, last_month, mode)
        prorated_step = hsa_prorated_limit(nonnegative_line(base_lim, mode), months + 1, last_month, mode)
        prove(f"form-8889 {mode} partial-year monthly proration and last-month rule", [
            base_lim >= 0, months >= 0, months <= 12,
            Not(And(
                prorated >= 0,
                prorated <= nonnegative_line(base_lim, mode),
                Implies(months == 0, prorated == 0),
                Implies(And(last_month, months > 0), prorated == nonnegative_line(base_lim, mode)),
                Implies(months < 12, prorated_step >= prorated),
            )),
        ])
        med_eff = hsa_effective_months(months, last_month, med_start)
        med_prorated = hsa_prorated_limit(nonnegative_line(base_lim, mode), months, last_month, mode, medicare_start_month=med_start)
        med_step = hsa_prorated_limit(nonnegative_line(base_lim, mode), months, last_month, mode, medicare_start_month=med_start + 1)
        prove(f"form-8889 {mode} Medicare-enrollment proration caps months and disables last-month rule", [
            base_lim >= 0, months >= 0, months <= 12, med_start >= 1, med_start <= 12,
            Not(And(
                med_eff >= 0,
                med_eff <= months,
                med_eff <= med_start - 1,
                med_prorated >= 0,
                med_prorated <= prorated,
                Implies(med_start == 1, med_prorated == 0),
                Implies(med_start < 12, med_step >= med_prorated),
            )),
        ])
        account = hsa_account_model(
            limit, nonnegative_line(employer, mode), nonnegative_line(direct, mode),
            prior_excess=nonnegative_line(prior_excess, mode),
            gross=nonnegative_line(gross, mode),
            rollover=nonnegative_line(rollover, mode),
            earnings=nonnegative_line(earnings, mode),
            timely_withdrawn=nonnegative_line(timely_w, mode),
            qualified=nonnegative_line(qualified, mode),
            additional_tax_exception=dist_exc,
            owner_age_65_or_older=owner_age_65,
            year_end_value=nonnegative_line(acct_val, mode),
            mode=mode,
        )
        emp_l = account["employerBox12WCents"]
        dir_l = account["directContributionsCents"]
        prior_l = account["priorYearExcessCents"]
        reduced_l = account["priorYearExcessReducedByDistributionsCents"]
        rem_prior_l = prior_l - reduced_l
        gross_l = account["grossDistributionCents"]
        qual_l = nonnegative_line(qualified, mode)
        roll_l = nonnegative_line(rollover, mode)
        earn_l = nonnegative_line(earnings, mode)
        tw_l = nonnegative_line(timely_w, mode)
        val_l = nonnegative_line(acct_val, mode)
        prove(f"form-8889 {mode} conservation, Line 44 prior-excess reduction, absorption, direct-first withdrawal, and 5329 excise", [
            *full_domain, Not(And(
                hsa_conservation(account),
                Implies(account["taxableDistributionCents"] >= prior_l, And(
                    reduced_l == prior_l,
                    account["priorYearExcessAbsorbedCents"] == 0,
                    account["unabsorbedPriorExcess"] == 0,
                )),
                Implies(account["unusedLimit"] >= rem_prior_l, account["priorYearExcessAbsorbedCents"] == rem_prior_l),
                Implies(account["remainingEmployer"] + account["remainingDirect"] + rem_prior_l <= limit, And(
                    account["priorYearExcessAbsorbedCents"] == rem_prior_l,
                    account["excessContributionCents"] == 0,
                    account["excessContributionExciseCents"] == 0,
                )),
                account["directWithdrawal"] + account["employerWithdrawal"] <= account["withdrawn"],
                account["remainingDirect"] + account["remainingEmployer"]
                == dir_l + emp_l - (account["directWithdrawal"] + account["employerWithdrawal"]),
                Implies(account["withdrawn"] <= dir_l, account["employerWithdrawal"] == 0),
                account["taxableExcessEmployerCents"] >= 0,
                account["taxableExcessEmployerCents"] <= zmax(0, emp_l - limit),
                Implies(emp_l <= limit, account["taxableExcessEmployerCents"] == 0),
                Implies(And(emp_l > limit, account["withdrawn"] == 0),
                        account["taxableExcessEmployerCents"] == emp_l - limit),
                Implies(And(emp_l > limit, dir_l == 0, prior_l == 0, account["withdrawn"] == emp_l - limit),
                        And(account["excessContributionCents"] == 0,
                            account["excessContributionExciseCents"] == 0,
                            account["taxableExcessEmployerCents"] == emp_l - limit)),
                account["taxableDistributionCents"] >= 0,
                account["taxableDistributionCents"] <= gross_l,
                Implies(roll_l + earn_l + tw_l + qual_l >= gross_l, account["taxableDistributionCents"] == 0),
                account["distributionAdditionalTaxCents"] >= 0,
                Implies(dist_exc, account["distributionAdditionalTaxCents"] == 0),
                Implies(owner_age_65, account["distributionAdditionalTaxCents"] == 0),
                Implies(
                    And(Not(owner_age_65), Not(dist_exc)),
                    account["distributionAdditionalTaxCents"] == rate_nonnegative(account["taxableDistributionCents"], 1, 5, mode),
                ),
                account["excessContributionExciseCents"] >= 0,
                account["excessContributionExciseCents"] <= rate_nonnegative(val_l, 3, 50, mode),
                Implies(account["excessContributionCents"] == 0, account["excessContributionExciseCents"] == 0),
            )),
        ])
        multi = hsa_account_model(
            limit, nonnegative_line(employer, mode), nonnegative_line(direct, mode),
            distributions=[
                {"gross": nonnegative_line(gross, mode), "timely_withdrawn": nonnegative_line(timely_w, mode),
                 "qualified": nonnegative_line(qualified, mode)},
                {"gross": nonnegative_line(gross2, mode), "timely_withdrawn": nonnegative_line(timely_w2, mode),
                 "qualified": nonnegative_line(qualified2, mode)},
            ],
            mode=mode,
        )
        prove(f"form-8889 {mode} multi-1099-SA sequential direct-first withdrawal conservation", [
            *full_domain, gross2 >= 0, timely_w2 >= 0, qualified2 >= 0, Not(And(
                hsa_conservation(multi),
                multi["remainingDirect"] + multi["remainingEmployer"]
                == multi["directContributionsCents"] + multi["employerBox12WCents"]
                - (multi["directWithdrawal"] + multi["employerWithdrawal"]),
                Implies(multi["withdrawn"] <= multi["directContributionsCents"], multi["employerWithdrawal"] == 0),
                multi["taxableExcessEmployerCents"] <= zmax(0, multi["employerBox12WCents"] - limit),
            )),
        ])
    primary, spouse = hsa_family_split(family, agreed_share, has_agreement, "wholeDollar", round_both=True)
    expect_counterexample("form-8889 independently rounding both spouses' shares", [
        *family_domain, family == HSA_LIMITS[2026][1], has_agreement, primary + spouse != family,
    ])
    p_bad_med, _ = hsa_family_split(
        family, agreed_share, BoolVal(False), "cents", primary_months=IntVal(12), spouse_months=IntVal(0),
        split_before_months=True,
    )
    expect_counterexample("form-8889 halving eligible spouse's family limit when other spouse is on Medicare all year", [
        *family_domain, Not(p_bad_med == family),
    ])
    expect_counterexample("form-8889 deduction ignoring employer contributions", [
        limit > 0, employer > 0, direct > 0,
        Not(hsa_conservation(hsa_account_model(limit, employer, direct, subtract_employer=False))),
    ])
    emp_first = hsa_account_model(
        limit, employer, direct, gross=gross, rollover=rollover, earnings=earnings,
        timely_withdrawn=timely_w, qualified=qualified, year_end_value=acct_val,
        direct_first=False,
    )
    expect_counterexample("form-8889 timely withdrawal reducing employer Box 12 W before direct contributions", [
        *full_domain, emp_first["withdrawn"] <= direct, emp_first["employerWithdrawal"] > 0,
    ])
    no_tax_emp = hsa_account_model(
        limit, employer, direct, gross=gross, rollover=rollover, earnings=earnings,
        timely_withdrawn=timely_w, qualified=qualified, year_end_value=acct_val,
        include_taxable_excess_employer=False,
    )
    expect_counterexample("form-8889 omitting taxableExcessEmployerCents from taxable income", [
        *full_domain, employer > limit, direct == 0, no_tax_emp["withdrawn"] == employer - limit,
        no_tax_emp["taxableIncomeCents"] < employer - limit,
    ])
    uncapped_excise = hsa_account_model(
        limit, employer, direct, gross=gross, rollover=rollover, earnings=earnings,
        timely_withdrawn=timely_w, qualified=qualified, year_end_value=acct_val,
        cap_excise_by_value=False,
    )
    expect_counterexample("form-5329 HSA 6% excise ignoring year-end account value cap", [
        *full_domain, uncapped_excise["excessContributionExciseCents"] > rate_nonnegative(acct_val, 3, 50, "cents"),
    ])
    no_qual = hsa_account_model(
        limit, employer, direct, gross=gross, rollover=rollover, earnings=earnings,
        timely_withdrawn=timely_w, qualified=qualified, year_end_value=acct_val,
        subtract_qualified=False,
    )
    expect_counterexample("form-8889 charging 20% additional tax on qualified medical expenses", [
        *full_domain, qualified >= gross, no_qual["distributionAdditionalTaxCents"] > 0,
    ])
    no_age_65 = hsa_account_model(
        limit, employer, direct, gross=gross, rollover=rollover, earnings=earnings,
        timely_withdrawn=timely_w, qualified=qualified, year_end_value=acct_val,
        owner_age_65_or_older=BoolVal(True), respect_age_65=False,
    )
    expect_counterexample("form-8889 charging 20% additional tax when HSA owner is age 65 or older", [
        *full_domain, no_age_65["distributionAdditionalTaxCents"] > 0,
    ])
    med_allow_last = hsa_effective_months(months, BoolVal(True), med_start, medicare_blocks_last_month=False)
    expect_counterexample("form-8889 Medicare enrollment allowing last-month rule override", [
        months >= 1, months <= 12, med_start >= 1, med_start <= 12, Not(med_allow_last <= med_start - 1),
    ])
    med_ignored = hsa_effective_months(months, BoolVal(False), med_start, respect_medicare=False)
    expect_counterexample("form-8889 ignoring medicareStartMonth proration", [
        months >= 1, months <= 12, med_start >= 1, med_start <= 12, Not(med_ignored <= med_start - 1),
    ])
    no_dist_reduce = hsa_account_model(
        limit, IntVal(0), IntVal(0), prior_excess=prior_excess, gross=gross,
        reduce_prior_by_taxable_dist=False,
    )
    expect_counterexample("form-8889 failing to reduce prior-year excess by Form 5329 Line 44 taxable distributions", [
        *full_domain, prior_excess > 0, gross >= prior_excess, limit >= prior_excess,
        Not(And(no_dist_reduce["priorYearExcessAbsorbedCents"] == 0, no_dist_reduce["excessContributionCents"] == 0)),
    ])
    no_absorb_prior = hsa_account_model(
        limit, employer, direct, prior_excess=prior_excess, absorb_prior_excess=False,
    )
    expect_counterexample("form-8889 failing to absorb prior-year excess into unused limit", [
        *full_domain, prior_excess > 0, employer + direct < limit,
        Not(no_absorb_prior["priorYearExcessAbsorbedCents"] == zmin(prior_excess, limit - employer - direct)),
    ])
    drop_unabsorbed_prior = hsa_account_model(
        limit, employer, direct, prior_excess=prior_excess, include_unabsorbed_prior_in_excess=False,
    )
    expect_counterexample("form-5329 dropping unabsorbed prior-year HSA excess from 6% excise", [
        *full_domain, prior_excess > 0, Not(hsa_conservation(drop_unabsorbed_prior)),
    ])
    witness = hsa_account_model(IntVal(440_000), IntVal(440_100), IntVal(0))
    if not is_true(simplify(And(
        hsa_conservation(witness),
        witness["deductionCents"] == 0, witness["excessContributionCents"] == 100,
        witness["deductionCents"] + witness["employerBox12WCents"] + witness["excessContributionCents"] == 440_200,
    ))):
        raise CheckError(4, "CHANGED finding form-8889 employer-only excess")
    print("finding: form-8889 employer 440100 and limit 440000 leave 100 excess already included in Box 12 W")

"""Z3 proofs and models for Forms 8889 and 5329 (HSA deductions, excess, and distributions)."""

from __future__ import annotations

from z3 import Bool as Bool, Ints as Ints, Not as Not, is_true as is_true
from common import CheckError as CheckError, ROUNDING_MODES as ROUNDING_MODES, expect_counterexample as expect_counterexample, prove as prove

from z3 import And, BoolVal, If, Implies, IntVal, Or, simplify

from common import (
    HSA_LIMITS, concrete_cents, nonnegative_line, rate_nonnegative, zmax, zmin,
)

def hsa_family_split(
    family,
    agreed_share,
    has_agreement,
    mode: str,
    *,
    primary_months=12,
    spouse_months=12,
    round_both=False,
    split_before_months=False,
):
    if split_before_months:
        default_share = family / 2
        p_raw = If(has_agreement, zmin(family, nonnegative_line(agreed_share, mode)), nonnegative_line(default_share, mode))
        s_raw = family - p_raw
        return rate_nonnegative(p_raw * primary_months, 1, 12, mode), rate_nonnegative(s_raw * spouse_months, 1, 12, mode)
    p_max = rate_nonnegative(family * primary_months, 1, 12, mode)
    s_max = rate_nonnegative(family * spouse_months, 1, 12, mode)
    combined = rate_nonnegative(family * zmax(primary_months, spouse_months), 1, 12, mode)
    overlap = rate_nonnegative(family * zmin(primary_months, spouse_months), 1, 12, mode)
    p_overlap = rate_nonnegative(overlap, 1, 2, mode)
    s_def = If(primary_months >= spouse_months, overlap - p_overlap, combined - p_overlap)
    p_def = If(primary_months >= spouse_months, combined - s_def, p_overlap)
    p_min = zmax(0, combined - s_max)
    p_agreed = zmax(p_min, zmin(p_max, nonnegative_line(agreed_share, mode)))
    s_agreed = combined - p_agreed
    if round_both:
        unrounded_share = If(has_agreement, zmin(combined, agreed_share), overlap / 2)
        s_both = nonnegative_line(combined - unrounded_share, mode)
        p_both = If(has_agreement, p_agreed, p_overlap)
        return If(Or(primary_months == 0, spouse_months == 0), p_max, p_both), If(Or(primary_months == 0, spouse_months == 0), s_max, s_both)
    p_shared = If(has_agreement, p_agreed, p_def)
    s_shared = If(has_agreement, s_agreed, s_def)
    return (
        If(Or(primary_months == 0, spouse_months == 0), p_max, p_shared),
        If(Or(primary_months == 0, spouse_months == 0), s_max, s_shared),
    )


def hsa_account_model(
    limit,
    employer,
    direct,
    *,
    prior_excess=0,
    effective_months=12,
    subtract_employer=True,
    gross=0,
    rollover=0,
    earnings=0,
    timely_withdrawn=0,
    qualified=0,
    additional_tax_exception=False,
    distributions: list[dict] | None = None,
    year_end_value=None,
    mode: str = "cents",
    direct_first: bool = True,
    cap_excise_by_value: bool = True,
    subtract_qualified: bool = True,
    include_taxable_excess_employer: bool = True,
    reduce_prior_by_taxable_dist: bool = True,
    absorb_prior_excess: bool = True,
    include_unabsorbed_prior_in_excess: bool = True,
    last_month_failure=0,
    qhfd_failure=0,
    owner_age_65_or_older=False,
    respect_age_65: bool = True,
):
    dist_list = distributions if distributions is not None else [{
        "gross": gross, "rollover": rollover, "earnings": earnings,
        "timely_withdrawn": timely_withdrawn, "qualified": qualified,
        "additional_tax_exception": additional_tax_exception,
    }]
    rem_employer = employer
    rem_direct = direct
    reducible_excess = zmax(0, employer + direct - limit)
    emp_w_total = IntVal(0)
    dir_w_total = IntVal(0)
    withdrawn_total = IntVal(0)
    gross_total = IntVal(0)
    taxable_dist_total = IntVal(0)
    earnings_total = IntVal(0)
    penalized_total = IntVal(0)
    for d in dist_list:
        code = d.get("distribution_code")
        d_gross = d.get("gross", 0)
        if code == "4":
            d_gross = zmax(d_gross, d.get("box4_fmv", 0))
        d_roll = IntVal(0) if code == "5" else zmin(d_gross, d.get("rollover", 0))
        d_earn = zmin(d_gross - d_roll, d.get("earnings", 0))
        d_withdrawn = IntVal(0) if code == "5" else zmin(d_gross - d_roll - d_earn, d.get("timely_withdrawn", 0))
        d_reducible = zmin(reducible_excess, d_withdrawn)
        if direct_first:
            dw = zmin(rem_direct, d_reducible)
            rem_direct = rem_direct - dw
            ew = zmin(rem_employer, zmax(0, d_reducible - dw))
            rem_employer = zmax(0, rem_employer - ew)
        else:
            ew = zmin(rem_employer, d_reducible)
            rem_employer = rem_employer - ew
            dw = zmin(rem_direct, zmax(0, d_reducible - ew))
            rem_direct = zmax(0, rem_direct - dw)
        reducible_excess = zmax(0, reducible_excess - dw - ew)
        dir_w_total = dir_w_total + dw
        emp_w_total = emp_w_total + ew
        withdrawn_total = withdrawn_total + d_withdrawn
        ord_dist = d_gross - d_roll - d_earn - d_withdrawn
        d_qual = IntVal(0) if code == "5" else d.get("qualified", 0)
        d_taxable = zmax(0, ord_dist - d_qual) if subtract_qualified else zmax(0, ord_dist)
        exc = d.get("additional_tax_exception", False)
        age_exempt = owner_age_65_or_older if respect_age_65 else False
        if age_exempt is True or exc is True or code in ("3", "4", "6"):
            d_penalized = IntVal(0)
        elif age_exempt is False and exc is False:
            d_penalized = d_taxable
        elif age_exempt is False:
            d_penalized = If(exc, 0, d_taxable)
        elif exc is False:
            d_penalized = If(age_exempt, 0, d_taxable)
        else:
            d_penalized = If(Or(age_exempt, exc), 0, d_taxable)
        gross_total = gross_total + d_gross
        taxable_dist_total = taxable_dist_total + d_taxable
        earnings_total = earnings_total + d_earn
        penalized_total = penalized_total + d_penalized

    current_excess = zmax(0, rem_employer + rem_direct - limit)
    unused_limit = zmax(0, limit - (rem_employer + rem_direct))
    prior_reduced_by_dist = zmin(prior_excess, taxable_dist_total) if reduce_prior_by_taxable_dist else IntVal(0)
    remaining_prior = prior_excess - prior_reduced_by_dist
    prior_absorbed = zmin(remaining_prior, unused_limit) if absorb_prior_excess else IntVal(0)
    unabsorbed_prior = remaining_prior - prior_absorbed
    excess = current_excess + (unabsorbed_prior if include_unabsorbed_prior_in_excess else IntVal(0))
    excess_employer = zmax(0, rem_employer - limit)
    taxable_excess_employer = zmin(zmax(0, employer - limit), excess_employer + emp_w_total)
    penalty = rate_nonnegative(penalized_total, 1, 5, mode)
    excise_base = excess if (year_end_value is None or not cap_excise_by_value) else zmin(excess, year_end_value)
    excise = rate_nonnegative(excise_base, 3, 50, mode)
    part3_income = last_month_failure + qhfd_failure
    part3_tax = rate_nonnegative(part3_income, 1, 10, mode)
    taxable_income = (
        taxable_dist_total + earnings_total + part3_income
        + (taxable_excess_employer if include_taxable_excess_employer else IntVal(0))
    )
    current_deduction = zmin(rem_direct, zmax(0, limit - rem_employer) if subtract_employer else limit)
    return {
        "annualLimitCents": limit,
        "effectiveEligibleMonths": effective_months,
        "employerBox12WCents": employer,
        "directContributionsCents": direct,
        "priorYearExcessCents": prior_excess,
        "priorYearExcessReducedByDistributionsCents": prior_reduced_by_dist,
        "priorYearExcessAbsorbedCents": prior_absorbed,
        "unabsorbedPriorExcess": unabsorbed_prior,
        "unusedLimit": unused_limit,
        "remainingEmployer": rem_employer,
        "remainingDirect": rem_direct,
        "directWithdrawal": dir_w_total,
        "employerWithdrawal": emp_w_total,
        "withdrawn": withdrawn_total,
        "deductionCents": current_deduction + prior_absorbed,
        "excessContributionCents": excess,
        "grossDistributionCents": gross_total,
        "taxableDistributionCents": taxable_dist_total,
        "earningsOnExcessCents": earnings_total,
        "excessEmployerContributionCents": excess_employer,
        "taxableExcessEmployerCents": taxable_excess_employer,
        "distributionAdditionalTaxCents": penalty,
        "excessContributionExciseCents": excise,
        "lastMonthRuleFailureCents": last_month_failure,
        "qhfdFailureCents": qhfd_failure,
        "part3TotalIncomeCents": part3_income,
        "part3AdditionalTaxCents": part3_tax,
        "taxableIncomeCents": taxable_income,
        "additionalTaxesCents": penalty + excise + part3_tax,
    }


def hsa_effective_months(
    months,
    last_month_rule,
    medicare_start_month=None,
    *,
    respect_medicare: bool = True,
    medicare_blocks_last_month: bool = True,
):
    if medicare_start_month is not None and respect_medicare:
        pre_medicare = zmin(months, medicare_start_month - 1)
        if medicare_blocks_last_month:
            return pre_medicare
        return If(And(last_month_rule, months > 0), 12, pre_medicare)
    return If(And(last_month_rule, months > 0), 12, months)


def hsa_prorated_limit(
    base_plus_catchup,
    months,
    last_month_rule,
    mode: str,
    *,
    medicare_start_month=None,
    respect_medicare: bool = True,
    medicare_blocks_last_month: bool = True,
):
    eff_months = hsa_effective_months(
        months, last_month_rule, medicare_start_month,
        respect_medicare=respect_medicare,
        medicare_blocks_last_month=medicare_blocks_last_month,
    )
    return rate_nonnegative(base_plus_catchup * eff_months, 1, 12, mode)


def hsa_conservation(account: dict):
    limit = account["annualLimitCents"]
    employer = account["remainingEmployer"]
    prior_excess = account["priorYearExcessCents"]
    reduced = account["priorYearExcessReducedByDistributionsCents"]
    remaining_prior = prior_excess - reduced
    total = employer + account["remainingDirect"] + remaining_prior
    deduction, excess = account["deductionCents"], account["excessContributionCents"]
    return And(
        deduction >= 0, excess >= 0,
        reduced >= 0,
        reduced <= prior_excess,
        reduced <= account["taxableDistributionCents"],
        account["priorYearExcessAbsorbedCents"] >= 0,
        account["priorYearExcessAbsorbedCents"] <= remaining_prior,
        account["priorYearExcessAbsorbedCents"] <= account["unusedLimit"],
        Implies(total >= limit, excess == total - limit),
        Implies(total >= limit, deduction + zmin(employer, limit) + excess == total),
        Implies(total >= limit, deduction + employer + excess == total + zmax(0, employer - limit)),
        Implies(total <= limit, And(excess == 0, deduction + employer == total)),
    )


def prove_hsa(*args, **kwargs):
    from form_8889_proofs import prove_hsa as _prove

    return _prove(*args, **kwargs)

def hsa_case_model(case: dict, mode: str) -> dict:
    self_limit, family_limit = HSA_LIMITS[case["year"]]
    limits = {"self": self_limit, "family": family_limit}
    coverage = case.get("coverage")
    joint = case["status"] == "mfj"
    spouse_coverage = case.get("spouseCoverage") if case["status"] in ("mfj", "mfs") else None
    spouse_employer = nonnegative_line(IntVal(case.get("spouseEmployer", 0)), mode)
    spouse_direct = nonnegative_line(IntVal(case.get("spouseDirect", 0)), mode)
    spouse_prior_excess = nonnegative_line(IntVal(case.get("spousePriorExcess", 0)), mode)
    if joint and spouse_coverage is None and (
        simplify(spouse_employer + spouse_direct).as_long() > 0
        or (coverage == "family" and simplify(spouse_prior_excess).as_long() > 0)
    ):
        spouse_coverage = coverage
    if spouse_coverage == "none":
        spouse_coverage = None

    def eff_months_for(prefix: str):
        def key(label):
            return prefix + label[0].upper() + label[1:] if prefix else label
        months = case.get(key("months"), 12)
        med_start = case.get(key("medicareStartMonth"))
        return hsa_effective_months(
            IntVal(months), BoolVal(bool(case.get(key("lastMonth")))),
            IntVal(med_start) if med_start is not None else None,
        )

    p_claim = bool(case.get("primaryClaimable"))
    s_claim = joint and bool(case.get("spouseClaimable"))
    p_eff = eff_months_for("") if coverage else IntVal(0)
    s_eff = eff_months_for("spouse") if spouse_coverage else IntVal(0)
    primary_base = rate_nonnegative(IntVal(limits.get(coverage, 0)) * p_eff, 1, 12, mode)
    spouse_base = rate_nonnegative(IntVal(limits.get(spouse_coverage, 0)) * s_eff, 1, 12, mode)
    if spouse_coverage and "family" in (coverage, spouse_coverage) and not p_claim and not s_claim:
        primary_base, spouse_base = hsa_family_split(
            IntVal(family_limit), IntVal(case.get("agreed", 0)), BoolVal("agreed" in case), mode,
            primary_months=p_eff, spouse_months=s_eff,
        )

    def account(base_limit, eff_months, prefix, employer, direct, prior_excess, catchup, claimable, owner_age_65):
        def key(label):
            return prefix + label[0].upper() + label[1:] if prefix else label
        catchup_limit = rate_nonnegative(IntVal(100_000 if catchup else 0) * eff_months, 1, 12, mode)
        limit = IntVal(0) if claimable else base_limit + catchup_limit
        raw_dists = case.get(key("distributions"), [])
        dists = [
            {
                "gross": nonnegative_line(IntVal(d.get("box1GrossDistributionCents", 0)), mode),
                "rollover": nonnegative_line(IntVal(d.get("rolloverCents", 0)), mode),
                "earnings": nonnegative_line(IntVal(d.get("box2EarningsOnExcessCents", 0)), mode),
                "timely_withdrawn": nonnegative_line(IntVal(d.get("timelyExcessContributionWithdrawalCents", 0)), mode),
                "qualified": nonnegative_line(IntVal(d.get("qualifiedMedicalExpensesCents", 0)), mode),
                "additional_tax_exception": bool(d.get("additionalTaxException")),
                "distribution_code": d.get("distributionCode"),
                "box4_fmv": nonnegative_line(IntVal(d.get("box4FmvOnDateOfDeathCents", 0) or 0), mode),
            }
            for d in raw_dists
        ]
        full = hsa_account_model(
            limit, employer, direct,
            last_month_failure=nonnegative_line(IntVal(case.get(key("lastMonthFailure"), 0)), mode),
            qhfd_failure=nonnegative_line(IntVal(case.get(key("qhfdFailure"), 0)), mode),
            prior_excess=prior_excess,
            effective_months=eff_months,
            distributions=dists,
            year_end_value=nonnegative_line(IntVal(case[key("value")]), mode) if key("value") in case else None,
            owner_age_65_or_older=owner_age_65,
            mode=mode,
        )
        return {
            field: full[field]
            for field in (
                "annualLimitCents", "effectiveEligibleMonths", "employerBox12WCents", "directContributionsCents",
                "priorYearExcessCents", "priorYearExcessReducedByDistributionsCents", "priorYearExcessAbsorbedCents",
                "deductionCents", "excessContributionCents", "grossDistributionCents",
                "taxableDistributionCents", "earningsOnExcessCents", "excessEmployerContributionCents",
                "distributionAdditionalTaxCents", "excessContributionExciseCents",
                "lastMonthRuleFailureCents", "qhfdFailureCents", "part3TotalIncomeCents", "part3AdditionalTaxCents",
                "taxableIncomeCents", "additionalTaxesCents",
            )
        }

    p_age_65 = case["primaryAge"] >= 65 if case.get("primaryAge") is not None else bool(case.get("primaryAge65OrOlder"))
    s_age_65 = case["spouseAge"] >= 65 if case.get("spouseAge") is not None else bool(case.get("spouseAge65OrOlder"))
    p_age_55 = case["primaryAge"] >= 55 if case.get("primaryAge") is not None else bool(case.get("primaryCatchup")) or p_age_65
    s_age_55 = case["spouseAge"] >= 55 if case.get("spouseAge") is not None else bool(case.get("spouseCatchup")) or s_age_65
    primary = account(
        primary_base, p_eff, "",
        nonnegative_line(IntVal(case.get("employer", 0)), mode),
        nonnegative_line(IntVal(case.get("direct", 0)), mode),
        nonnegative_line(IntVal(case.get("priorExcess", 0)), mode),
        p_age_55, p_claim, p_age_65,
    )
    accounts = {"primary": primary}
    if joint and (
        spouse_coverage or case.get("spouseDistributions") or simplify(spouse_employer + spouse_direct + spouse_prior_excess).as_long() > 0
        or case.get("spouseLastMonthFailure") or case.get("spouseQhfdFailure")
    ):
        accounts["spouse"] = account(
            spouse_base, s_eff, "spouse", spouse_employer, spouse_direct, spouse_prior_excess, s_age_55, s_claim, s_age_65,
        )
    return {
        **{owner: concrete_cents(acc) for owner, acc in accounts.items()},
        **concrete_cents({
            key: sum(acc[key] for acc in accounts.values())
            for key in (
                "deductionCents", "priorYearExcessAbsorbedCents", "excessContributionCents",
                "lastMonthRuleFailureCents", "qhfdFailureCents", "part3TotalIncomeCents", "part3AdditionalTaxCents",
                "taxableIncomeCents", "additionalTaxesCents",
            )
        }),
    }


_EXCLUDED_ACCOUNT_TYPES = ("archerMsa", "maMsa")


def _form_8889_distributions(forms: list[dict]) -> list[dict]:
    return [f for f in forms if f.get("accountType") not in _EXCLUDED_ACCOUNT_TYPES and f.get("distributionCode") != "6"]


def hsa_case_expected(case: dict, mode: str) -> dict | None:
    case = {
        **case,
        "distributions": _form_8889_distributions(case.get("distributions", [])),
        "spouseDistributions": _form_8889_distributions(case.get("spouseDistributions", [])),
    }
    if not case.get("noHsa"):
        return hsa_case_model(case, mode)
    joint = case["status"] == "mfj"
    primary_employer = simplify(nonnegative_line(IntVal(case.get("employer", 0)), mode)).as_long()
    spouse_employer = simplify(nonnegative_line(IntVal(case.get("spouseEmployer", 0)), mode)).as_long() if joint else 0
    if (
        not case["distributions"]
        and not (joint and case["spouseDistributions"])
        and primary_employer == 0
        and spouse_employer == 0
    ):
        return None
    keep = (
        "year", "status", "mode", "distributions", "spouseDistributions",
        "primaryAge", "spouseAge", "primaryAge65OrOlder", "spouseAge65OrOlder",
    )
    extra = {"employer": case.get("employer", 0), "spouseEmployer": case.get("spouseEmployer", 0) if joint else 0}
    return hsa_case_model({**{k: case[k] for k in keep if k in case}, **extra, "coverage": "self", "months": 0, "spouseMonths": 0}, mode)

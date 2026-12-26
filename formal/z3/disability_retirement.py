"""Bounded Z3 proofs and concrete evaluator for disability retirement earned income and review gating."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _line_nonneg, concrete_values


def disability_earned_income_2_model(
    d0,
    ira0,
    sp0,
    tax0,
    d1,
    ira1,
    sp1,
    tax1,
    includes_spouse_wages,
    filter_owner: str | None,
    mode: str,
    *,
    gate_disability: bool = True,
    exclude_ira: bool = True,
    enforce_spouse_gate: bool = True,
):
    def item_earned(dis, is_ira, is_sp, taxable):
        dis_ok = dis if gate_disability else BoolVal(True)
        ira_ok = Not(is_ira) if exclude_ira else BoolVal(True)
        if filter_owner == "primary":
            owner_ok = Not(is_sp)
        elif filter_owner == "spouse":
            owner_ok = is_sp
        else:
            owner_ok = Or(includes_spouse_wages, Not(is_sp)) if enforce_spouse_gate else BoolVal(True)
        return If(And(dis_ok, ira_ok, owner_ok), _line_nonneg(taxable, mode), IntVal(0))

    e0 = item_earned(d0, ira0, sp0, tax0)
    e1 = item_earned(d1, ira1, sp1, tax1)
    return {"e0": e0, "e1": e1, "total": e0 + e1}


def review_includes_spouse(year_known, status_known, joint):
    """A draft return without a year or a filing status keeps the spouse's pension in the review."""
    return Or(Not(year_known), Not(status_known), joint)


def disability_review_model(
    includes_spouse_wages,
    is_spouse,
    is_ira_sep_simple,
    is_roth_conv,
    starts_with_s,
    flag_is_undefined,
    starts_with_3,
    gross_cents,
    *,
    require_undefined_flag: bool = True,
    require_code_3: bool = True,
):
    owner_ok = Or(includes_spouse_wages, Not(is_spouse))
    flag_ok = flag_is_undefined if require_undefined_flag else BoolVal(True)
    code_ok = starts_with_3 if require_code_3 else BoolVal(True)
    return And(
        owner_ok,
        Not(is_ira_sep_simple),
        Not(is_roth_conv),
        Not(starts_with_s),
        flag_ok,
        code_ok,
        gross_cents > 0,
    )


def disability_retirement_expected(case: dict) -> dict:
    if case["kind"] == "earned":
        rows = case["rows"]
        m = disability_earned_income_2_model(
            BoolVal(rows[0]["disability"]),
            BoolVal(rows[0]["isIra"]),
            BoolVal(rows[0].get("owner") == "spouse"),
            IntVal(rows[0]["taxableCents"]),
            BoolVal(rows[1]["disability"]),
            BoolVal(rows[1]["isIra"]),
            BoolVal(rows[1].get("owner") == "spouse"),
            IntVal(rows[1]["taxableCents"]),
            BoolVal(case["includesSpouseWages"]),
            case.get("filterOwner"),
            case["mode"],
        )
        return {"earnedCents": concrete_values(m)["total"]}
    known = (BoolVal(not case.get(key)) for key in ("yearUnknown", "statusUnknown"))
    flagged = disability_review_model(
        review_includes_spouse(*known, BoolVal(case["includesSpouseWages"])),
        BoolVal(case["owner"] == "spouse"),
        BoolVal(case["iraSepSimple"]),
        BoolVal(case["isRothConversion"]),
        BoolVal(case["startsWithS"]),
        BoolVal(case["flagUndefined"]),
        BoolVal(case["startsWith3"]),
        IntVal(case["grossCents"]),
    )
    return {"flagged": concrete_values({"flagged": flagged})["flagged"]}


def prove_disability_retirement(prove, expect_counterexample) -> None:
    tax0, tax1, gross = Ints("drTax0 drTax1 drGross")
    d0, ira0, sp0, d1, ira1, sp1, inc_sp = (
        Bool("drD0"),
        Bool("drIra0"),
        Bool("drSp0"),
        Bool("drD1"),
        Bool("drIra1"),
        Bool("drSp1"),
        Bool("drIncSp"),
    )
    domain = And(tax0 >= 0, tax1 >= 0, gross >= 0)

    for mode in ROUNDING_MODES:
        m_all = disability_earned_income_2_model(d0, ira0, sp0, tax0, d1, ira1, sp1, tax1, inc_sp, None, mode)
        m_pri = disability_earned_income_2_model(d0, ira0, sp0, tax0, d1, ira1, sp1, tax1, inc_sp, "primary", mode)
        m_sp = disability_earned_income_2_model(d0, ira0, sp0, tax0, d1, ira1, sp1, tax1, inc_sp, "spouse", mode)
        prove(
            f"disability retirement earned income bounds, IRA exclusion, and owner partition ({mode})",
            [
                domain,
                Not(
                    And(
                        m_all["total"] >= 0,
                        m_all["total"] <= _line_nonneg(tax0, mode) + _line_nonneg(tax1, mode),
                        Implies(Or(Not(d0), ira0), m_all["e0"] == 0),
                        Implies(And(Not(inc_sp), sp0), m_all["e0"] == 0),
                        Implies(inc_sp, m_all["total"] == m_pri["total"] + m_sp["total"]),
                        Implies(Not(inc_sp), m_all["total"] == m_pri["total"]),
                    )
                ),
            ],
        )

    is_sp, is_ira_s, is_roth, starts_s, undef_flag, starts_3 = (
        Bool("drRevSp"),
        Bool("drRevIra"),
        Bool("drRevRoth"),
        Bool("drRevS"),
        Bool("drRevUndef"),
        Bool("drRev3"),
    )
    rev = disability_review_model(inc_sp, is_sp, is_ira_s, is_roth, starts_s, undef_flag, starts_3, gross)
    prove(
        "disability retirement review gating requires undefined flag, code 3, non-IRA, and positive gross",
        [
            domain,
            Not(
                And(
                    Implies(Not(undef_flag), Not(rev)),
                    Implies(Not(starts_3), Not(rev)),
                    Implies(Or(is_ira_s, is_roth, starts_s, gross == 0), Not(rev)),
                    Implies(And(Not(inc_sp), is_sp), Not(rev)),
                )
            ),
        ],
    )

    year_known, status_known, joint = Bool("drYearKnown"), Bool("drStatusKnown"), Bool("drJoint")
    includes = review_includes_spouse(year_known, status_known, joint)
    draft = disability_review_model(includes, is_sp, is_ira_s, is_roth, starts_s, undef_flag, starts_3, gross)
    whole = disability_review_model(BoolVal(True), is_sp, is_ira_s, is_roth, starts_s, undef_flag, starts_3, gross)
    prove("disability retirement review keeps a spouse row while the return draft is incomplete",
          [domain, Not(And(Implies(Not(And(year_known, status_known)), draft == whole), Implies(joint, draft == whole)))])
    by_status = disability_review_model(joint, is_sp, is_ira_s, is_roth, starts_s, undef_flag, starts_3, gross)
    expect_counterexample("disability retirement review that drops a spouse row from an incomplete draft",
                          [domain, Not(status_known), draft, Not(by_status)])

    mut_flag = disability_earned_income_2_model(
        d0, ira0, sp0, tax0, d1, ira1, sp1, tax1, inc_sp, None, "cents", gate_disability=False
    )
    expect_counterexample(
        "disability retirement ungated-flag mutant counts non-disability distribution as earned income",
        [domain, Not(d0), mut_flag["e0"] > 0],
    )

    mut_ira = disability_earned_income_2_model(
        d0, ira0, sp0, tax0, d1, ira1, sp1, tax1, inc_sp, None, "cents", exclude_ira=False
    )
    expect_counterexample(
        "disability retirement included-IRA mutant counts IRA distribution as earned income",
        [domain, ira0, mut_ira["e0"] > 0],
    )

    mut_sp = disability_earned_income_2_model(
        d0, ira0, sp0, tax0, d1, ira1, sp1, tax1, inc_sp, None, "cents", enforce_spouse_gate=False
    )
    expect_counterexample(
        "disability retirement ungated-spouse mutant counts spouse pension when includesSpouseWages is false",
        [domain, Not(inc_sp), sp0, mut_sp["e0"] > 0],
    )

    mut_rev_flag = disability_review_model(
        inc_sp, is_sp, is_ira_s, is_roth, starts_s, undef_flag, starts_3, gross, require_undefined_flag=False
    )
    expect_counterexample(
        "disability retirement review mutant flags explicitly classified disability pension",
        [domain, Not(undef_flag), mut_rev_flag],
    )

    mut_rev_code = disability_review_model(
        inc_sp, is_sp, is_ira_s, is_roth, starts_s, undef_flag, starts_3, gross, require_code_3=False
    )
    expect_counterexample(
        "disability retirement review mutant flags non-code-3 distribution",
        [domain, Not(starts_3), mut_rev_code],
    )

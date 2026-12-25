"""Z3 proofs and Bun replay for shared state municipal bond interest taxability.

Anchored on `src/tax/states/muni-interest.ts`:
- Federally exempt territory overrides (PR, GU, VI, AS, MP) across all state treatments
- `all_muni_exempt`, `all_muni_taxable`, `out_of_state_taxable`, and no-rule state rules
- Utah `reciprocal_taxable` (including TX) and NH 2024 reciprocal sunset logic
- 1099-DIV `inStateExemptInterestDividendsCents` clamping and monotonicity
- Taxable + exempt conservation, rounding modes, and `stateMuniAmtOverlapCents`
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

from z3 import And, BoolVal, If, Implies, Ints, IntVal, Not, Or

from anchors import AnchorDrift, check_snippets
from common import ROOT, ROUNDING_MODES, CheckError, concrete_values, expect_counterexample, prove, read, z3_line, zmax, zmin
from state_anchor_definitions import STATE_MUNI_INTEREST_ANCHORS

# Issuer classification codes for Z3 symbolic modeling:
# 0 = empty/unlabeled, 1 = in-state, 2 = federally exempt territory (PR/GU/VI/AS/MP),
# 3 = NH (reciprocal sunset after 2024), 4 = other UT reciprocal exempt state, 5 = other out-of-state.
ISSUER_EMPTY = 0
ISSUER_IN_STATE = 1
ISSUER_TERRITORY = 2
ISSUER_NH = 3
ISSUER_UT_RECIP = 4
ISSUER_OTHER = 5

TREATMENTS = ("out_of_state_taxable", "all_muni_taxable", "all_muni_exempt", "reciprocal_taxable")
TERRITORIES = frozenset({"PR", "GU", "VI", "AS", "MP"})
UT_RECIPROCAL = frozenset({"UT", "AK", "DC", "FL", "IN", "ND", "NH", "NV", "SD", "TN", "TX", "WA", "WY"})


def _is_exempt_issuer(issuer_kind, treatment: str, has_tax_year, tax_year, mutant: str | None = None):
    territory = BoolVal(False) if mutant == "skip_territory_exemption" else (issuer_kind == ISSUER_TERRITORY)
    if treatment == "all_muni_taxable":
        in_state_bug = issuer_kind == ISSUER_IN_STATE if mutant == "all_muni_taxable_exempts_in_state" else BoolVal(False)
        return And(issuer_kind != ISSUER_EMPTY, Or(territory, in_state_bug))
    if treatment == "reciprocal_taxable":
        if mutant == "nh_2024_exempt":
            nh_blocked = BoolVal(False)
        elif mutant == "nh_2025_taxable":
            nh_blocked = And(issuer_kind == ISSUER_NH, has_tax_year == 1, tax_year <= 2025)
        else:
            nh_blocked = And(issuer_kind == ISSUER_NH, has_tax_year == 1, tax_year <= 2024)
        ut_recip = Or(issuer_kind == ISSUER_IN_STATE, issuer_kind == ISSUER_NH, issuer_kind == ISSUER_UT_RECIP)
        return And(issuer_kind != ISSUER_EMPTY, Or(territory, And(Not(nh_blocked), ut_recip)))
    return And(issuer_kind != ISSUER_EMPTY, Or(territory, issuer_kind == ISSUER_IN_STATE))


def _split_1099_int(raw_amount, issuer_kind, treatment: str, has_tax_year, tax_year, mutant: str | None = None):
    amount = zmax(IntVal(0), raw_amount)
    if treatment == "none":
        return IntVal(0), IntVal(0), IntVal(0)
    if treatment == "all_muni_exempt" and mutant != "all_muni_exempt_taxes_oos":
        return IntVal(0), amount, IntVal(0)
    exempt = _is_exempt_issuer(issuer_kind, treatment, has_tax_year, tax_year, mutant=mutant)
    taxable_c = If(amount <= 0, IntVal(0), If(exempt, IntVal(0), amount))
    exempt_c = If(amount <= 0, IntVal(0), If(exempt, amount, IntVal(0)))
    unlabeled = If(
        And(amount > 0, Not(exempt), BoolVal(treatment != "all_muni_taxable"), issuer_kind == ISSUER_EMPTY),
        IntVal(1),
        IntVal(0),
    )
    return taxable_c, exempt_c, unlabeled


def _split_1099_div(raw_amount, issuer_kind, has_override, override_cents, treatment: str, has_tax_year, tax_year, mutant: str | None = None):
    amount = zmax(IntVal(0), raw_amount)
    if treatment == "none":
        return IntVal(0), IntVal(0), IntVal(0)
    if treatment == "all_muni_exempt" and mutant != "all_muni_exempt_taxes_oos":
        return IntVal(0), amount, IntVal(0)
    if treatment == "all_muni_taxable" and mutant != "all_muni_taxable_honors_div_override":
        territory = BoolVal(False) if mutant == "skip_territory_exemption" else (issuer_kind == ISSUER_TERRITORY)
        taxable_c = If(amount <= 0, IntVal(0), If(territory, IntVal(0), amount))
        exempt_c = If(amount <= 0, IntVal(0), If(territory, amount, IntVal(0)))
        return taxable_c, exempt_c, IntVal(0)
    if mutant == "skip_div_upper_clamp":
        clamped_exempt = zmax(IntVal(0), override_cents)
    elif mutant == "skip_div_lower_clamp":
        clamped_exempt = zmin(amount, override_cents)
    else:
        clamped_exempt = zmin(amount, zmax(IntVal(0), override_cents))
    exempt = _is_exempt_issuer(issuer_kind, treatment, has_tax_year, tax_year, mutant=mutant)
    no_ov_taxable = If(exempt, IntVal(0), amount)
    no_ov_exempt = If(exempt, amount, IntVal(0))
    no_ov_unlabeled = If(And(Not(exempt), issuer_kind == ISSUER_EMPTY), IntVal(1), IntVal(0))
    taxable_c = If(amount <= 0, IntVal(0), If(has_override == 1, amount - clamped_exempt, no_ov_taxable))
    exempt_c = If(amount <= 0, IntVal(0), If(has_override == 1, clamped_exempt, no_ov_exempt))
    unlabeled = If(amount <= 0, IntVal(0), If(has_override == 1, IntVal(0), no_ov_unlabeled))
    return taxable_c, exempt_c, unlabeled


def _summary_model(int_forms, div_forms, treatment: str, has_tax_year, tax_year, mode: str, mutant: str | None = None):
    if treatment == "none":
        return {
            "taxableIntCents": IntVal(0),
            "taxableDivCents": IntVal(0),
            "outOfStateMuniInterestCents": IntVal(0),
            "inStateExemptInterestCents": IntVal(0),
            "hasWarning": IntVal(0),
        }
    int_splits = [_split_1099_int(a, k, treatment, has_tax_year, tax_year, mutant=mutant) for a, k in int_forms]
    div_splits = [
        _split_1099_div(a, k, ho, ov, treatment, has_tax_year, tax_year, mutant=mutant)
        for a, k, ho, ov in div_forms
    ]
    taxable_int = z3_line(sum((s[0] for s in int_splits), IntVal(0)), mode)
    taxable_div = z3_line(sum((s[0] for s in div_splits), IntVal(0)), mode)
    oos_total = z3_line(taxable_int + taxable_div, mode)
    exempt_total = z3_line(
        sum((s[1] for s in int_splits), IntVal(0)) + sum((s[1] for s in div_splits), IntVal(0)),
        mode,
    )
    has_warn = If(
        sum((s[2] for s in int_splits), IntVal(0)) + sum((s[2] for s in div_splits), IntVal(0)) > 0,
        IntVal(1),
        IntVal(0),
    )
    return {
        "taxableIntCents": taxable_int,
        "taxableDivCents": taxable_div,
        "outOfStateMuniInterestCents": oos_total,
        "inStateExemptInterestCents": exempt_total,
        "hasWarning": has_warn,
    }


def _amt_overlap_model(int_forms, div_forms, treatment: str, federal_pab, mode: str, mutant: str | None = None):
    contribs = []
    for a, k, pab in int_forms:
        tax_c = _split_1099_int(a, k, treatment, IntVal(0), IntVal(0), mutant=mutant)[0]
        contribs.append(pab if mutant == "skip_amt_taxable_cap" else zmin(pab, tax_c))
    for a, k, ho, ov, pab in div_forms:
        tax_c = _split_1099_div(a, k, ho, ov, treatment, IntVal(0), IntVal(0), mutant=mutant)[0]
        contribs.append(pab if mutant == "skip_amt_taxable_cap" else zmin(pab, tax_c))
    rounded = z3_line(sum(contribs, IntVal(0)), mode)
    capped = rounded if mutant == "skip_amt_federal_cap" else zmin(federal_pab, rounded)
    return If(federal_pab <= 0, IntVal(0), capped)


def prove_state_muni_interest() -> None:
    try:
        check_snippets(
            STATE_MUNI_INTEREST_ANCHORS,
            {path: read(path) for path in STATE_MUNI_INTEREST_ANCHORS},
        )
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc

    amt1, amt2, ov1, ov2, kind, yr, has_yr, has_ov, pab1, pab2, fed_pab = Ints(
        "mi_amt1 mi_amt2 mi_ov1 mi_ov2 mi_kind mi_yr mi_has_yr mi_has_ov mi_pab1 mi_pab2 mi_fed_pab"
    )
    domain = [
        kind >= ISSUER_EMPTY,
        kind <= ISSUER_OTHER,
        Or(has_yr == 0, has_yr == 1),
        Or(has_ov == 0, has_ov == 1),
        yr >= 2020,
        yr <= 2030,
    ]

    for treatment in TREATMENTS:
        # 1. Per-form conservation, non-negativity, and territory exemption
        itax, iex, iun = _split_1099_int(amt1, kind, treatment, has_yr, yr)
        dtax, dex, dun = _split_1099_div(amt2, kind, has_ov, ov1, treatment, has_yr, yr)
        nn1 = zmax(IntVal(0), amt1)
        nn2 = zmax(IntVal(0), amt2)
        checks = [
            itax >= 0,
            iex >= 0,
            itax + iex == nn1,
            dtax >= 0,
            dex >= 0,
            dtax + dex == nn2,
            Implies(kind == ISSUER_TERRITORY, And(itax == 0, iex == nn1, iun == 0)),
            Implies(And(kind == ISSUER_TERRITORY, has_ov == 0), And(dtax == 0, dex == nn2, dun == 0)),
        ]
        if treatment == "all_muni_exempt":
            checks.extend([itax == 0, iex == nn1, iun == 0, dtax == 0, dex == nn2, dun == 0])
        elif treatment == "all_muni_taxable":
            checks.extend(
                [
                    iun == 0,
                    dun == 0,
                    Implies(kind != ISSUER_TERRITORY, And(itax == nn1, iex == 0, dtax == nn2, dex == 0)),
                    Implies(kind == ISSUER_TERRITORY, And(dtax == 0, dex == nn2)),
                ]
            )
        prove(f"state muni interest conservation & rules ({treatment})", [*domain, Not(And(*checks))])

        # 2. 1099-DIV override clamping & monotonicity (for non-exempt/non-all-taxable treatments)
        if treatment in ("out_of_state_taxable", "reciprocal_taxable"):
            dt1, de1, du1 = _split_1099_div(amt2, kind, IntVal(1), ov1, treatment, has_yr, yr)
            dt2, de2, _ = _split_1099_div(amt2, kind, IntVal(1), ov2, treatment, has_yr, yr)
            prove(
                f"state muni interest 1099-DIV override clamping & monotonicity ({treatment})",
                [
                    *domain,
                    Not(
                        And(
                            de1 >= 0,
                            de1 <= nn2,
                            dt1 >= 0,
                            dt1 <= nn2,
                            dt1 + de1 == nn2,
                            du1 == 0,
                            Implies(ov1 <= 0, de1 == 0),
                            Implies(ov1 >= nn2, And(de1 == nn2, dt1 == 0)),
                            Implies(ov1 <= ov2, And(de1 <= de2, dt2 <= dt1)),
                        )
                    ),
                ],
            )

        # 3. Summary conservation & AMT overlap bounds across rounding modes
        for mode in ROUNDING_MODES:
            res = _summary_model([(amt1, kind)], [(amt2, kind, has_ov, ov1)], treatment, has_yr, yr, mode)
            nn_total = nn1 + nn2
            s_checks = [
                res["taxableIntCents"] >= 0,
                res["taxableDivCents"] >= 0,
                res["outOfStateMuniInterestCents"] >= 0,
                res["inStateExemptInterestCents"] >= 0,
                res["outOfStateMuniInterestCents"] == res["taxableIntCents"] + res["taxableDivCents"],
            ]
            if mode == "cents":
                s_checks.append(res["outOfStateMuniInterestCents"] + res["inStateExemptInterestCents"] == nn_total)
            else:
                s_checks.extend(
                    [
                        res["taxableIntCents"] % 100 == 0,
                        res["taxableDivCents"] % 100 == 0,
                        res["outOfStateMuniInterestCents"] % 100 == 0,
                        res["inStateExemptInterestCents"] % 100 == 0,
                    ]
                )
            prove(f"state muni interest summary conservation ({treatment}, {mode})", [*domain, Not(And(*s_checks))])

            ov_amt = _amt_overlap_model(
                [(amt1, kind, pab1)],
                [(amt2, kind, has_ov, ov1, pab2)],
                treatment,
                fed_pab,
                mode,
            )
            a_checks = [
                ov_amt >= 0,
                Implies(fed_pab <= 0, ov_amt == 0),
                Implies(fed_pab > 0, ov_amt <= fed_pab),
                Implies(And(pab1 == 0, pab2 == 0), ov_amt == 0),
                Implies(And(kind == ISSUER_TERRITORY, has_ov == 0), ov_amt == 0),
            ]
            if treatment == "all_muni_exempt":
                a_checks.append(ov_amt == 0)
            if mode == "cents":
                a_checks.append(ov_amt <= pab1 + pab2)
            prove(
                f"state muni AMT overlap bounds ({treatment}, {mode})",
                [*domain, pab1 >= 0, pab2 >= 0, Not(And(*a_checks))],
            )

    # 4. Utah NH 2024 reciprocal sunset theorem
    nh_itax, nh_iex, _ = _split_1099_int(amt1, IntVal(ISSUER_NH), "reciprocal_taxable", IntVal(1), yr)
    nh_dtax, nh_dex, _ = _split_1099_div(amt2, IntVal(ISSUER_NH), IntVal(0), IntVal(0), "reciprocal_taxable", IntVal(1), yr)
    prove(
        "state muni interest UT NH 2024 reciprocal sunset",
        [
            amt1 > 0,
            amt2 > 0,
            yr >= 2020,
            yr <= 2030,
            Not(
                And(
                    Implies(yr <= 2024, And(nh_itax == amt1, nh_iex == 0, nh_dtax == amt2, nh_dex == 0)),
                    Implies(yr >= 2025, And(nh_itax == 0, nh_iex == amt1, nh_dtax == 0, nh_dex == amt2)),
                )
            ),
        ],
    )

    # 5. Theorem-falsifying mutants
    expect_counterexample("state muni interest skips territory exemption", [amt1 > 0, Not(_split_1099_int(amt1, IntVal(ISSUER_TERRITORY), "all_muni_taxable", IntVal(1), IntVal(2025), mutant="skip_territory_exemption")[0] == 0)])
    expect_counterexample("state muni interest exempts NH in 2024 under UT reciprocal", [amt1 > 0, Not(_split_1099_int(amt1, IntVal(ISSUER_NH), "reciprocal_taxable", IntVal(1), IntVal(2024), mutant="nh_2024_exempt")[0] == amt1)])
    expect_counterexample("state muni interest taxes NH in 2025 under UT reciprocal", [amt1 > 0, Not(_split_1099_int(amt1, IntVal(ISSUER_NH), "reciprocal_taxable", IntVal(1), IntVal(2025), mutant="nh_2025_taxable")[0] == 0)])
    expect_counterexample("state muni interest skips 1099-DIV upper clamp", [amt2 > 0, ov1 > amt2, Not(_split_1099_div(amt2, IntVal(ISSUER_OTHER), IntVal(1), ov1, "out_of_state_taxable", IntVal(1), IntVal(2025), mutant="skip_div_upper_clamp")[0] >= 0)])
    expect_counterexample("state muni interest skips 1099-DIV lower clamp", [amt2 > 0, ov1 < 0, Not(_split_1099_div(amt2, IntVal(ISSUER_OTHER), IntVal(1), ov1, "out_of_state_taxable", IntVal(1), IntVal(2025), mutant="skip_div_lower_clamp")[1] >= 0)])
    expect_counterexample("state muni interest taxes out-of-state under all_muni_exempt", [amt1 > 0, Not(_split_1099_int(amt1, IntVal(ISSUER_OTHER), "all_muni_exempt", IntVal(1), IntVal(2025), mutant="all_muni_exempt_taxes_oos")[0] == 0)])
    expect_counterexample("state muni interest exempts in-state under all_muni_taxable", [amt1 > 0, Not(_split_1099_int(amt1, IntVal(ISSUER_IN_STATE), "all_muni_taxable", IntVal(1), IntVal(2025), mutant="all_muni_taxable_exempts_in_state")[0] == amt1)])
    expect_counterexample("state muni interest honors 1099-DIV override under all_muni_taxable", [amt2 > 0, ov1 > 0, Not(_split_1099_div(amt2, IntVal(ISSUER_IN_STATE), IntVal(1), ov1, "all_muni_taxable", IntVal(1), IntVal(2025), mutant="all_muni_taxable_honors_div_override")[0] == amt2)])
    expect_counterexample("state muni AMT overlap skips federal PAB cap", [amt1 > 0, pab1 > 0, fed_pab > 0, fed_pab < pab1, pab1 <= amt1, Not(_amt_overlap_model([(amt1, IntVal(ISSUER_OTHER), pab1)], [], "out_of_state_taxable", fed_pab, "cents", mutant="skip_amt_federal_cap") <= fed_pab)])
    expect_counterexample("state muni AMT overlap skips taxable cap", [amt1 > 0, pab1 > 0, fed_pab >= pab1, Not(_amt_overlap_model([(amt1, IntVal(ISSUER_TERRITORY), pab1)], [], "out_of_state_taxable", fed_pab, "cents", mutant="skip_amt_taxable_cap") == 0)])


def _classify_issuer(issuer: str, state: str, treatment: str) -> int:
    code = issuer.strip().upper()
    if not code:
        return ISSUER_EMPTY
    if code in TERRITORIES:
        return ISSUER_TERRITORY
    if code == state:
        return ISSUER_IN_STATE
    if treatment == "reciprocal_taxable":
        if code == "NH":
            return ISSUER_NH
        if code in UT_RECIPROCAL:
            return ISSUER_UT_RECIP
    return ISSUER_OTHER


def _expected_row(vec: dict, mutant: str | None = None) -> dict[str, int]:
    state = vec["state"]
    treatment = vec["treatment"]
    bond_only = vec.get("useBondIssuerStateOnly", False)
    int_forms, int_amt_forms = [], []
    for f in vec["form1099Ints"]:
        bond_issuer = (f.get("bondIssuerState") or "").strip()
        state_issuer = (f.get("state") or "").strip()
        raw_issuer = bond_issuer if bond_only else (bond_issuer or state_issuer)
        kind = IntVal(_classify_issuer(raw_issuer, state, treatment))
        amt = IntVal(f["box8TaxExemptInterestCents"])
        int_forms.append((amt, kind))
        int_amt_forms.append((amt, kind, IntVal(f.get("box9PrivateActivityBondInterestCents", 0))))
    div_forms, div_amt_forms = [], []
    for f in vec["form1099Divs"]:
        raw_issuer = (f.get("state") or "").strip()
        has_ov = IntVal(1 if "inStateExemptInterestDividendsCents" in f else 0)
        ov_val = IntVal(f.get("inStateExemptInterestDividendsCents", 0))
        kind = IntVal(_classify_issuer(raw_issuer, state, treatment))
        amt = IntVal(f["exemptInterestDividendsCents"])
        div_forms.append((amt, kind, has_ov, ov_val))
        div_amt_forms.append((amt, kind, has_ov, ov_val, IntVal(f.get("box13SpecifiedPrivateActivityBondInterestCents", 0))))
    has_yr = IntVal(1 if vec["taxYear"] is not None else 0)
    yr = IntVal(vec["taxYear"] or 0)
    fields = _summary_model(int_forms, div_forms, treatment, has_yr, yr, vec["mode"], mutant=mutant)
    fields["amtOverlapCents"] = _amt_overlap_model(int_amt_forms, div_amt_forms, treatment, IntVal(vec["federalPabCents"]), vec["mode"], mutant=mutant)
    return concrete_values(fields)


def _bun(payload: dict) -> object:
    try:
        completed = subprocess.run(
            ["bun", str(Path(__file__).with_name("bun_sync_state_muni_interest.js"))],
            input=json.dumps(payload),
            cwd=ROOT,
            capture_output=True,
            text=True,
            timeout=60,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise CheckError(3, f"State muni interest Bun invocation failed: {exc}") from exc
    if completed.returncode:
        raise CheckError(3, f"State muni interest Bun replay failed: {completed.stderr}")
    return json.loads(completed.stdout)


def replay_state_muni_interest() -> None:
    scenarios = (
        dict(label="ca_in_and_out_of_state", state="CA", treatment="out_of_state_taxable", taxYear=2025, federalPabCents=90_000, form1099Ints=[dict(box8TaxExemptInterestCents=100_050, box9PrivateActivityBondInterestCents=20_000, state="CA", bondIssuerState="   "), dict(box8TaxExemptInterestCents=250_060, box9PrivateActivityBondInterestCents=60_050, state="NY")], form1099Divs=[dict(exemptInterestDividendsCents=80_040, box13SpecifiedPrivateActivityBondInterestCents=15_000, state="PR")]),
        dict(label="ca_unlabeled_warning", state="CA", treatment="out_of_state_taxable", taxYear=2025, federalPabCents=0, form1099Ints=[dict(box8TaxExemptInterestCents=50_000, box9PrivateActivityBondInterestCents=10_000, state="")], form1099Divs=[dict(exemptInterestDividendsCents=20_000, box13SpecifiedPrivateActivityBondInterestCents=0, state="")]),
        dict(label="ca_div_clamping_normal_and_overflow", state="CA", treatment="out_of_state_taxable", taxYear=2025, federalPabCents=100_000, form1099Ints=[], form1099Divs=[dict(exemptInterestDividendsCents=100_000, inStateExemptInterestDividendsCents=35_050, box13SpecifiedPrivateActivityBondInterestCents=50_000, state=""), dict(exemptInterestDividendsCents=40_000, inStateExemptInterestDividendsCents=99_000, box13SpecifiedPrivateActivityBondInterestCents=25_000, state="NY"), dict(exemptInterestDividendsCents=30_000, inStateExemptInterestDividendsCents=-5_000, box13SpecifiedPrivateActivityBondInterestCents=10_000, state="NY")]),
        dict(label="pa_bond_issuer_only", state="PA", treatment="out_of_state_taxable", useBondIssuerStateOnly=True, taxYear=2025, federalPabCents=50_000, form1099Ints=[dict(box8TaxExemptInterestCents=120_000, box9PrivateActivityBondInterestCents=30_000, state="PA"), dict(box8TaxExemptInterestCents=90_000, box9PrivateActivityBondInterestCents=40_000, state="NY", bondIssuerState="PA")], form1099Divs=[]),
        dict(label="in_all_muni_exempt", state="IN", treatment="all_muni_exempt", taxYear=2025, federalPabCents=80_000, form1099Ints=[dict(box8TaxExemptInterestCents=150_050, box9PrivateActivityBondInterestCents=50_000, state="NY")], form1099Divs=[dict(exemptInterestDividendsCents=75_000, box13SpecifiedPrivateActivityBondInterestCents=30_000, state="CA")]),
        dict(label="il_all_muni_taxable_with_territory", state="IL", treatment="all_muni_taxable", taxYear=2025, federalPabCents=40_000, form1099Ints=[dict(box8TaxExemptInterestCents=100_000, box9PrivateActivityBondInterestCents=75_000, state="IL"), dict(box8TaxExemptInterestCents=60_000, box9PrivateActivityBondInterestCents=20_000, state="GU")], form1099Divs=[dict(exemptInterestDividendsCents=80_000, inStateExemptInterestDividendsCents=80_000, box13SpecifiedPrivateActivityBondInterestCents=10_000, state="IL"), dict(exemptInterestDividendsCents=25_000, box13SpecifiedPrivateActivityBondInterestCents=5_000, state="VI")]),
        dict(label="ut_nh_2024_taxable_and_tx_exempt", state="UT", treatment="reciprocal_taxable", taxYear=2024, federalPabCents=50_000, form1099Ints=[dict(box8TaxExemptInterestCents=110_000, box9PrivateActivityBondInterestCents=0, state="NH"), dict(box8TaxExemptInterestCents=70_000, box9PrivateActivityBondInterestCents=0, state="FL"), dict(box8TaxExemptInterestCents=55_000, box9PrivateActivityBondInterestCents=0, state="TX")], form1099Divs=[dict(exemptInterestDividendsCents=45_000, box13SpecifiedPrivateActivityBondInterestCents=0, state="NH")]),
        dict(label="ut_nh_2025_exempt", state="UT", treatment="reciprocal_taxable", taxYear=2025, federalPabCents=50_000, form1099Ints=[dict(box8TaxExemptInterestCents=110_000, box9PrivateActivityBondInterestCents=0, state="NH"), dict(box8TaxExemptInterestCents=70_000, box9PrivateActivityBondInterestCents=20_000, state="NY"), dict(box8TaxExemptInterestCents=30_000, box9PrivateActivityBondInterestCents=0, state="TX")], form1099Divs=[dict(exemptInterestDividendsCents=45_000, box13SpecifiedPrivateActivityBondInterestCents=0, state="NH")]),
        dict(label="ut_nh_no_tax_year", state="UT", treatment="reciprocal_taxable", taxYear=None, federalPabCents=0, form1099Ints=[dict(box8TaxExemptInterestCents=65_000, box9PrivateActivityBondInterestCents=0, state="NH")], form1099Divs=[]),
        dict(label="tx_no_rule_state", state="TX", treatment="none", taxYear=2025, federalPabCents=50_000, form1099Ints=[dict(box8TaxExemptInterestCents=100_000, box9PrivateActivityBondInterestCents=20_000, state="NY")], form1099Divs=[dict(exemptInterestDividendsCents=40_000, box13SpecifiedPrivateActivityBondInterestCents=10_000, state="CA")]),
    )
    vectors = [dict(mode=mode, **sc) for mode in ROUNDING_MODES for sc in scenarios]
    rows = [dict(vector=v, expected=_expected_row(v)) for v in vectors]

    for mutant in (
        "skip_territory_exemption",
        "nh_2024_exempt",
        "nh_2025_taxable",
        "skip_div_upper_clamp",
        "skip_div_lower_clamp",
        "all_muni_exempt_taxes_oos",
        "all_muni_taxable_exempts_in_state",
        "all_muni_taxable_honors_div_override",
        "skip_amt_federal_cap",
        "skip_amt_taxable_cap",
    ):
        if not any(_expected_row(v, mutant) != row["expected"] for v, row in zip(vectors, rows, strict=True)):
            raise CheckError(3, f"State muni interest replay does not distinguish {mutant} mutant")

    checked = _bun(dict(rows=rows))
    if checked != len(rows):
        raise CheckError(3, f"State muni interest incomplete replay: {checked} != {len(rows)}")
    print(f"  State muni interest replay: {len(rows)} cases across {len(ROUNDING_MODES)} rounding modes")

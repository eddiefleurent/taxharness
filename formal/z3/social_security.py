"""Z3 proofs and concrete evaluator for IRC § 86 Social Security benefit taxation."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _line_signed, _max0, _min2, _round_nonneg, concrete_values

def social_security_model(
    status: str,
    gross,
    magi_ex_ss,
    tax_exempt_int,
    mfs_lived_apart,
    mode: str,
    *,
    enforce_85_cap: bool = True,
    enforce_mfs_zero_base: bool = True,
):
    gross_line = _line_signed(gross, mode)
    tx_int_line = _line_nonneg(tax_exempt_int, mode)
    magi_line = _line_signed(magi_ex_ss, mode)

    if status == "mfj":
        base_val, adj_val = 3_200_000, 4_400_000
    elif status == "mfs":
        if enforce_mfs_zero_base:
            base_val = If(mfs_lived_apart, IntVal(2_500_000), IntVal(0))
            adj_val = If(mfs_lived_apart, IntVal(3_400_000), IntVal(0))
        else:
            base_val = IntVal(2_500_000)
            adj_val = IntVal(3_400_000)
    else:
        base_val, adj_val = 2_500_000, 3_400_000

    base_c = IntVal(base_val) if isinstance(base_val, int) else base_val
    adj_c = IntVal(adj_val) if isinstance(adj_val, int) else adj_val

    half_gross = _round_nonneg(gross_line, IntVal(2), mode)
    prov = half_gross + magi_line + tx_int_line
    max_taxable = _round_nonneg(gross_line * 85, IntVal(100), mode)

    zero_case = prov <= base_c
    mfs_zero_base_case = adj_c == 0
    raw_mfs_taxable = _round_nonneg(_max0(prov) * 85, IntVal(100), mode)
    mfs_taxable = _min2(max_taxable, raw_mfs_taxable) if enforce_85_cap else raw_mfs_taxable

    excess_base = _max0(prov - base_c)
    tier1 = _min2(half_gross, _round_nonneg(excess_base, IntVal(2), mode))
    tier1_cap = _round_nonneg(_max0(adj_c - base_c), IntVal(2), mode)
    capped_tier1 = _min2(tier1, tier1_cap)
    excess_adj = _max0(prov - adj_c)
    tier2 = _round_nonneg(excess_adj * 85, IntVal(100), mode)
    raw_tier2_total = capped_tier1 + tier2
    tier2_taxable = _min2(max_taxable, raw_tier2_total) if enforce_85_cap else raw_tier2_total

    taxable = If(
        gross_line <= 0,
        IntVal(0),
        If(
            zero_case,
            IntVal(0),
            If(
                mfs_zero_base_case,
                mfs_taxable,
                If(prov <= adj_c, tier1, tier2_taxable),
            ),
        ),
    )
    nontaxable = _max0(gross_line - taxable)
    return {
        "grossCents": gross_line,
        "taxableCents": taxable,
        "nontaxableCents": nontaxable,
        "provisionalIncomeCents": prov,
        "baseCents": base_c,
        "adjustedBaseCents": adj_c,
        "halfGrossCents": half_gross,
        "maxTaxableCents": max_taxable,
    }


def social_security_expected(case: dict) -> dict:
    model = social_security_model(
        case["status"],
        IntVal(case["gross"]),
        IntVal(case["magiExSs"]),
        IntVal(case["taxExemptInt"]),
        BoolVal(bool(case["mfsLivedApart"])),
        case["mode"],
    )
    is_mfs = case["status"] == "mfs"
    reported = And(model["grossCents"] > 0, BoolVal(is_mfs))
    vals = concrete_values({
        **model,
        "mfsLivedApart": And(reported, BoolVal(case["mfsLivedApart"] is True)),
        "mfsWarning": And(reported, BoolVal(case["mfsLivedApart"] is None)),
        "negativeWarning": model["grossCents"] < 0,
    })
    return {key: vals[key] for key in ("grossCents", "taxableCents", "nontaxableCents", "mfsLivedApart", "mfsWarning", "negativeWarning")}


def prove_social_security(prove, expect_counterexample) -> None:
    gross, magi1, magi2, tx1, tx2 = Ints("ssGross ssMagi1 ssMagi2 ssTx1 ssTx2")
    lived_apart = Bool("ssLivedApart")
    dom1 = [gross >= 0, gross <= 20_000_000, magi1 >= -1_000_000, magi1 <= 50_000_000, tx1 >= 0, tx1 <= 5_000_000]

    for mode in ROUNDING_MODES:
        for status in ("single", "hoh", "mfj", "mfs"):
            m1 = social_security_model(status, gross, magi1, tx1, lived_apart, mode)
            m2 = social_security_model(status, gross, magi2, tx2, lived_apart, mode)
            prove(f"irc-86 {status} {mode} statutory caps (0% / 50% / 85%) and nontaxable conservation", [
                *dom1,
                Not(And(
                    m1["taxableCents"] >= 0,
                    m1["taxableCents"] <= m1["maxTaxableCents"],
                    m1["taxableCents"] <= m1["grossCents"],
                    m1["taxableCents"] + m1["nontaxableCents"] == m1["grossCents"],
                    Implies(m1["provisionalIncomeCents"] <= m1["baseCents"], m1["taxableCents"] == 0),
                    Implies(
                        And(m1["adjustedBaseCents"] > 0, m1["provisionalIncomeCents"] <= m1["adjustedBaseCents"]),
                        m1["taxableCents"] <= m1["halfGrossCents"],
                    ),
                )),
            ])
            prove(f"irc-86 {status} {mode} provisional income monotonicity", [
                *dom1,
                magi2 >= magi1, magi2 <= 50_000_000, tx2 >= tx1, tx2 <= 5_000_000,
                Not(And(
                    m1["provisionalIncomeCents"] <= m2["provisionalIncomeCents"],
                    m1["taxableCents"] <= m2["taxableCents"],
                )),
            ])

    no_85_cap = social_security_model("single", gross, magi1, tx1, BoolVal(False), "cents", enforce_85_cap=False)
    expect_counterexample(
        "irc-86 omitting 85% statutory cap allows taxable benefits to exceed 85% of gross",
        [*dom1, Not(no_85_cap["taxableCents"] <= no_85_cap["maxTaxableCents"])],
    )
    no_mfs_zero = social_security_model("mfs", gross, magi1, tx1, BoolVal(False), "cents", enforce_mfs_zero_base=False)
    expect_counterexample(
        "irc-86 omitting MFS lived-together $0 base exempts positive provisional income",
        [*dom1, gross > 0, no_mfs_zero["provisionalIncomeCents"] > 0, no_mfs_zero["taxableCents"] == 0],
    )

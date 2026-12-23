"""Z3 proofs and concrete evaluator for Form 8880 Saver's Credit."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_cents

SAVERS_CONTRIBUTION_CAP = 200_000

SAVERS_LIMITS: dict[tuple[int, str], tuple[int, int, int]] = {
    (2022, "single"): (2_050_000, 2_200_000, 3_400_000),
    (2022, "hoh"): (3_075_000, 3_300_000, 5_100_000),
    (2022, "mfj"): (4_100_000, 4_400_000, 6_800_000),
    (2022, "mfs"): (2_050_000, 2_200_000, 3_400_000),
    (2023, "single"): (2_175_000, 2_375_000, 3_650_000),
    (2023, "hoh"): (3_262_500, 3_562_500, 5_475_000),
    (2023, "mfj"): (4_350_000, 4_750_000, 7_300_000),
    (2023, "mfs"): (2_175_000, 2_375_000, 3_650_000),
    (2024, "single"): (2_300_000, 2_500_000, 3_825_000),
    (2024, "hoh"): (3_450_000, 3_750_000, 5_737_500),
    (2024, "mfj"): (4_600_000, 5_000_000, 7_650_000),
    (2024, "mfs"): (2_300_000, 2_500_000, 3_825_000),
    (2025, "single"): (2_375_000, 2_550_000, 3_950_000),
    (2025, "hoh"): (3_562_500, 3_825_000, 5_925_000),
    (2025, "mfj"): (4_750_000, 5_100_000, 7_900_000),
    (2025, "mfs"): (2_375_000, 2_550_000, 3_950_000),
    (2026, "single"): (2_425_000, 2_625_000, 4_025_000),
    (2026, "hoh"): (3_637_500, 3_937_500, 6_037_500),
    (2026, "mfj"): (4_850_000, 5_250_000, 8_050_000),
    (2026, "mfs"): (2_425_000, 2_625_000, 4_025_000),
}


def _person_base(contrib, dist, ineligible, mode: str, cap_contrib: bool):
    net = _max0(_line_nonneg(contrib, mode) - _line_nonneg(dist, mode))
    capped = _min2(net, IntVal(SAVERS_CONTRIBUTION_CAP)) if cap_contrib else net
    return If(ineligible, IntVal(0), capped)


def form_8880_model(
    p_contrib,
    p_dist,
    p_ineligible,
    s_contrib,
    s_dist,
    s_ineligible,
    agi,
    tax_limit,
    year: int,
    status: str,
    mode: str,
    *,
    cap_contrib: bool = True,
    gate_spouse_mfj: bool = True,
    cap_nonrefundable: bool = True,
    inclusive_cliffs: bool = True,
):
    fifty, twenty, ten = SAVERS_LIMITS[(year, status)]
    p_base = _person_base(p_contrib, p_dist, p_ineligible, mode, cap_contrib)
    include_spouse = (status == "mfj") if gate_spouse_mfj else True
    s_base = _person_base(s_contrib, s_dist, s_ineligible, mode, cap_contrib) if include_spouse else IntVal(0)
    total_base = p_base + s_base

    if inclusive_cliffs:
        rate = If(agi <= fifty, IntVal(50), If(agi <= twenty, IntVal(20), If(agi <= ten, IntVal(10), IntVal(0))))
    else:
        rate = If(agi < fifty, IntVal(50), If(agi < twenty, IntVal(20), If(agi < ten, IntVal(10), IntVal(0))))

    tentative = _round_nonneg(total_base * rate, 100, mode)
    limit = _max0(tax_limit)
    credit = _min2(tentative, limit) if cap_nonrefundable else tentative
    return {
        "agiCents": agi,
        "ratePercent": rate,
        "primaryContributionBaseCents": p_base,
        "spouseContributionBaseCents": s_base,
        "contributionBaseCents": total_base,
        "tentativeCreditCents": tentative,
        "taxLimitCents": limit,
        "creditCents": credit,
    }


def form_8880_expected(case: dict) -> dict[str, int]:
    primary = case.get("primary") or {}
    spouse = case.get("spouse") or {}
    model = form_8880_model(
        IntVal(primary.get("contributionsCents", 0)),
        IntVal(primary.get("distributionsCents", 0)),
        BoolVal(bool(primary.get("ineligible", False)) or not primary),
        IntVal(spouse.get("contributionsCents", 0)),
        IntVal(spouse.get("distributionsCents", 0)),
        BoolVal(bool(spouse.get("ineligible", False)) or not spouse),
        IntVal(case["agi"]),
        IntVal(case["taxLimit"]),
        case["year"],
        case["status"],
        case["mode"],
    )
    return concrete_cents(model)


def prove_form_8880(prove, expect_counterexample) -> None:
    pc, pd, sc, sd, agi1, agi2, tlim = Ints("f8880Pc f8880Pd f8880Sc f8880Sd f8880Agi1 f8880Agi2 f8880Tlim")
    pin, sin = Bool("f8880Pin"), Bool("f8880Sin")
    dom = [pc >= 0, pd >= 0, sc >= 0, sd >= 0]

    for mode in ROUNDING_MODES:
        for (year, status), (fifty, twenty, ten) in SAVERS_LIMITS.items():
            m1 = form_8880_model(pc, pd, pin, sc, sd, sin, agi1, tlim, year, status, mode)
            m2 = form_8880_model(pc, pd, pin, sc, sd, sin, agi2, tlim, year, status, mode)
            max_base = 400_000 if status == "mfj" else 200_000
            prove(
                f"form-8880 {year} {status} {mode} caps, MFJ spouse gate, AGI rate cliffs, and nonrefundability",
                [
                    *dom,
                    Not(And(
                        m1["primaryContributionBaseCents"] >= 0,
                        m1["primaryContributionBaseCents"] <= SAVERS_CONTRIBUTION_CAP,
                        m1["spouseContributionBaseCents"] >= 0,
                        m1["spouseContributionBaseCents"] <= (SAVERS_CONTRIBUTION_CAP if status == "mfj" else 0),
                        m1["contributionBaseCents"] == m1["primaryContributionBaseCents"] + m1["spouseContributionBaseCents"],
                        m1["contributionBaseCents"] <= max_base,
                        Implies(pin, m1["primaryContributionBaseCents"] == 0),
                        Implies(sin, m1["spouseContributionBaseCents"] == 0),
                        Implies(agi1 <= fifty, m1["ratePercent"] == 50),
                        Implies(And(agi1 > fifty, agi1 <= twenty), m1["ratePercent"] == 20),
                        Implies(And(agi1 > twenty, agi1 <= ten), m1["ratePercent"] == 10),
                        Implies(agi1 > ten, m1["ratePercent"] == 0),
                        m1["creditCents"] >= 0,
                        m1["creditCents"] <= m1["tentativeCreditCents"],
                        m1["creditCents"] <= _max0(tlim),
                    )),
                ],
            )
            prove(
                f"form-8880 {year} {status} {mode} AGI antitonicity",
                [
                    *dom,
                    agi2 >= agi1,
                    Not(And(
                        m2["ratePercent"] <= m1["ratePercent"],
                        m2["tentativeCreditCents"] <= m1["tentativeCreditCents"],
                        m2["creditCents"] <= m1["creditCents"],
                    )),
                ],
            )

    uncapped = form_8880_model(pc, pd, pin, sc, sd, sin, agi1, tlim, 2025, "single", "cents", cap_contrib=False)
    expect_counterexample(
        "form-8880 uncapped contribution mutant exceeds $2,000 per-person cap",
        [*dom, Not(uncapped["primaryContributionBaseCents"] <= SAVERS_CONTRIBUTION_CAP)],
    )
    bad_spouse = form_8880_model(pc, pd, pin, sc, sd, sin, agi1, tlim, 2025, "single", "cents", gate_spouse_mfj=False)
    expect_counterexample(
        "form-8880 non-MFJ spouse inclusion mutant grants spouse contribution base",
        [*dom, Not(bad_spouse["spouseContributionBaseCents"] == 0)],
    )
    bad_nonref = form_8880_model(pc, pd, pin, sc, sd, sin, agi1, tlim, 2025, "mfj", "cents", cap_nonrefundable=False)
    expect_counterexample(
        "form-8880 uncapped nonrefundable mutant exceeds tax liability",
        [*dom, Not(bad_nonref["creditCents"] <= _max0(tlim))],
    )
    strict_cliff = form_8880_model(pc, pd, pin, sc, sd, sin, IntVal(2_375_000), tlim, 2025, "single", "cents", inclusive_cliffs=False)
    expect_counterexample(
        "form-8880 strict-less-than cliff mutant drops 50% rate at exact threshold",
        [*dom, Not(strict_cliff["ratePercent"] == 50)],
    )

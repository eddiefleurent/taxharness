"""Z3 model of `src/tax/states/part-year-methods.ts` and the certified rows that pin its whole output.

Every row expects the complete observable result (amounts, warnings, form lines and labels),
so any behavior change in the module is visible to the standalone proof task and to the
`extraForms.statePartYearMethods` replay section.
"""

from __future__ import annotations

from z3 import And, If, IntVal, Or

from common import ROUNDING_MODES, _line_nonneg, _round_nonneg, concrete_values, zmax, zmin


def prorate_rel(cents, num, den, mode: str, q, rem):
    product = cents * num
    if mode == "cents":
        return q, And(2 * den * q + rem == 2 * product + den, rem >= 0, rem < 2 * den)
    return 100 * q, And(100 * den * q + rem == product + 50 * den, rem >= 0, rem < 100 * den)


def _prorate(cents, num, den, mode: str):
    return _round_nonneg(cents * num, den, mode)


def settle_credits(tax_before, prorated_nonref, prorated_ref, nonref_orig, ref_orig, mode: str, mutant: str | None = None):
    if mutant == "uncapped_nonrefundable":
        nonref = prorated_nonref
    else:
        nonref = zmin(tax_before, prorated_nonref)
    after_nonref = _line_nonneg(zmax(IntVal(0), tax_before - nonref), mode)
    ref = _line_nonneg(prorated_ref, mode)
    total_tax = zmax(IntVal(0), after_nonref - ref)
    ref_excess = zmax(IntVal(0), ref - after_nonref)
    absorbed = IntVal(0) if mutant == "drop_absorbed_refundable" else zmin(after_nonref, ref)
    has_warning = If(Or(nonref_orig > 0, ref_orig > 0), IntVal(1), IntVal(0))
    return dict(
        nonrefundableCents=nonref,
        afterNonrefundableCents=after_nonref,
        totalTaxCents=total_tax,
        refundableCreditsCents=ref_excess,
        absorbedRefundableCreditsCents=absorbed,
        hasCreditWarning=has_warning,
    )


def _concrete(term) -> int:
    return concrete_values({"value": term})["value"]


def _prorated_cents(cents: int, num: int, den: int, mode: str) -> int:
    return _concrete(_prorate(IntVal(cents), IntVal(num), IntVal(den), mode))


def _line(line: str, label: str, cents: int) -> dict:
    return {"line": line, "label": label, "amountCents": cents}


def _credit_warning(code: str, basis: str = "the income ratio") -> dict:
    return {
        "code": "STATE_PART_YEAR_CREDIT_PRORATION",
        "message": f"{code} part-year/nonresident credits are prorated by {basis}; verify each credit's own residency rules on the nonresident form.",
    }


def _loss_warning(code: str) -> dict:
    return {
        "code": "STATE_PART_YEAR_OUT_OF_STATE_LOSS_REVIEW",
        "message": f"{code}-source income exceeds worldwide income because out-of-state losses offset it; verify {code}'s loss sourcing, carryover and ratio rules on the nonresident/part-year form.",
    }


GENERIC_PAYMENT_LINES = {"withholding": "Withholding", "estimated": "Estimated", "refund": "Refund", "owed": "Owed"}
METHOD_WARNING = {"code": "SYNTHETIC_METHOD_NOTE", "message": "Synthetic method note."}
PLAN_WARNING = {"code": "SYNTHETIC_PLAN_NOTE", "message": "Synthetic plan note."}
PART_YEAR_WARNING = {"code": "SYNTHETIC_PART_YEAR_NOTE", "message": "Synthetic part-year note."}


def _ratio_expected(vec: dict, worldwide: int, mutant: str | None = None) -> dict:
    code, mode = vec["code"], vec["mode"]
    source = vec.get("source")
    loss_source = None if vec.get("explicitRatio") else source
    out_of_state_loss = loss_source is not None and loss_source > 0 and loss_source > worldwide
    on_source = out_of_state_loss and vec.get("onSource") is not None
    resident = {**vec["onSource"], "taxable": source} if on_source else vec["resident"]
    num, den = (1, 1) if on_source else (vec["num"], vec["den"])

    def prorate(cents: int) -> int:
        return _prorated_cents(cents, num, den, mode)

    total = resident["totalTax"]
    post = resident.get("post", 0)
    refundable = resident.get("refundable")
    rows = dict((line, cents) for line, cents in resident.get("lines", []))
    newborn = rows.get("4n", 0)
    ostc_base = resident.get("ostc", total)
    carried = prorate(newborn) if mutant == "prorate_newborn_line" else newborn
    sub_post = 0 if mutant == "skip_post_credit_subtraction" else post
    tax = max(0, prorate(total + post) - sub_post)
    out = {
        "worldwideIncomeCents": worldwide,
        "formName": "Part-year form",
        "taxableIncomeCents": prorate(resident["taxable"]),
        "totalTaxCents": tax,
        "ostcEligibleTaxCents": max(0, prorate(ostc_base + post) - sub_post),
    }
    if "ptet" in resident:
        out["ptetCreditEligibleTaxCents"] = max(0, prorate(resident["ptet"] + post) - sub_post)
    absorbed = prorate(resident.get("absorbed", 0))
    if absorbed > 0:
        out["absorbedRefundableCreditsCents"] = absorbed
    out["refundableCreditsCents"] = prorate(refundable or 0)
    out["paymentLines"] = GENERIC_PAYMENT_LINES
    credits = resident.get("applied", 0) > 0 or (refundable or 0) > 0
    out["warnings"] = [
        *([_credit_warning(code)] if credits else []),
        *([_loss_warning(code)] if out_of_state_loss else []),
        *([METHOD_WARNING] if vec.get("methodWarnings") else []),
    ]
    suffix = f" on the greater {code}-source income" if on_source else ""
    lines = [_line("Base", f"{code} taxable income as if a full-year resident{suffix}", resident["taxable"])]
    if code == "RI":
        lines.append(_line("FullExcess", "Full-year refundable excess", refundable or 0))
    if code == "AR":
        lines.append(_line("Gross", "Arkansas tax before credits", rows.get("6", total)))
    keep_newborn = code == "KS" or mutant == "newborn_line_any_state"
    if keep_newborn and "4n" in rows and mutant != "drop_newborn_line":
        lines.append(_line("4n", "4n", carried))
    if code in ("MO", "OK"):
        lines.extend(_line(line, line, cents) for line, cents in resident.get("lines", []) if line in ("PTET-ADD", "MUNI-ADD"))
    label = f"{num / den:.4f}"
    kind = "Part-year" if vec["residency"] == "part_year" else "Nonresident"
    shown_worldwide = prorate(worldwide) if mutant == "prorate_worldwide_line" else worldwide
    lines.extend(
        [
            _line("Worldwide", f"{code} income from all sources", shown_worldwide),
            _line("Full", f"{code} tax as if a full-year resident", total),
            _line("Ratio", f"{kind} income ratio {label}", max(0, source if source is not None else prorate(worldwide))),
            _line("Tax", f"Apportioned {code} income tax ({label})", tax),
        ]
    )
    out["lines"] = lines
    return out


def _prorated_expected(vec: dict, mutant: str | None = None) -> dict:
    code, mode = vec["code"], vec["mode"]
    num, den = vec["num"], vec["den"]
    share_num, share_den = vec.get("deductionShare", (num, den))
    credit_num, credit_den = (num, den) if mutant == "income_ratio_credits" else vec.get("creditShare", (num, den))
    source = vec.get("source")
    if vec.get("explicitRatio") or source is None:
        income = _prorated_cents(vec["totalIncome"], num, den, mode)
    else:
        income = _concrete(_line_nonneg(IntVal(max(0, source)), mode))
    deduction = vec.get("unprorated", 0) + _prorated_cents(vec["deduction"], share_num, share_den, mode)
    taxable = max(0, income - deduction)
    tax_before = _concrete(_line_nonneg(_round_nonneg(IntVal(taxable * vec["rateMillionths"]), 1_000_000, mode), mode))
    nonref, ref = vec["nonref"], vec["ref"]
    settled = concrete_values(
        settle_credits(
            IntVal(tax_before),
            IntVal(_prorated_cents(nonref, credit_num, credit_den, mode)),
            IntVal(_prorated_cents(ref, credit_num, credit_den, mode)),
            IntVal(nonref),
            IntVal(ref),
            mode,
            mutant=mutant,
        )
    )
    taxable_line = _concrete(_line_nonneg(IntVal(taxable), mode))
    out = {
        "worldwideIncomeCents": vec["totalIncome"],
        **({"ratioScale": vec["ratioScale"]} if "ratioScale" in vec else {}),
        "formName": "Prorated form",
        "taxableIncomeCents": taxable_line,
        "totalTaxCents": settled["totalTaxCents"],
        "ostcEligibleTaxCents": settled["afterNonrefundableCents"],
    }
    if settled["absorbedRefundableCreditsCents"] > 0:
        out["ptetCreditEligibleTaxCents"] = settled["afterNonrefundableCents"]
        out["absorbedRefundableCreditsCents"] = settled["absorbedRefundableCreditsCents"]
    out["refundableCreditsCents"] = settled["refundableCreditsCents"]
    out["paymentLines"] = vec.get("paymentLines", GENERIC_PAYMENT_LINES)
    basis = vec.get("creditBasis", "the income ratio")
    out["warnings"] = [
        *([_credit_warning(code, basis)] if settled["hasCreditWarning"] else []),
        *([PLAN_WARNING] if vec.get("planWarnings") else []),
        *([PART_YEAR_WARNING] if vec.get("partYearWarnings") and vec["residency"] == "part_year" else []),
    ]
    label = f"{share_num / share_den:.4f}"
    lines = []
    if code == "DE":
        lines.append(_line("Worldwide", "Delaware worldwide AGI", vec["totalIncome"]))
        lines.append(_line("FullDed", "Delaware full-year deduction", vec["deduction"]))
    lines.extend(
        [
            _line("L1", f"{code}-source income", income),
            _line("L2", f"Prorated {code} deductions and exemptions ({label})", deduction),
            _line("L3", f"{code} taxable income", taxable_line),
            _line("L4", f"{code} income tax at resident rates", tax_before),
        ]
    )
    if settled["nonrefundableCents"] > 0:
        lines.append(_line("Credits", f"Prorated {code} nonrefundable credits", settled["nonrefundableCents"]))
    out["lines"] = lines
    return out


def _wrap_expected(vec: dict, mutant: str | None = None) -> dict:
    if vec.get("preset"):
        return {"apportionment": {"worldwideIncomeCents": 7, "formName": "Preset form"}}
    if vec["status"] != "calculated":
        return {"apportionment": None}
    worldwide = vec.get("resolved", vec["agi"])
    return {"apportionment": _ratio_expected(vec, worldwide, mutant)}


def expected(vec: dict, mutant: str | None = None) -> dict:
    if vec["kind"] == "ratio":
        return _ratio_expected(vec, vec["worldwide"], mutant)
    if vec["kind"] == "wrap":
        return _wrap_expected(vec, mutant)
    return _prorated_expected(vec, mutant)


def _ratio(label: str, resident: dict, **fields) -> dict:
    base = dict(kind="ratio", label=label, code="CA", residency="part_year", resident=resident, num=3, den=8, source=3_750_000, worldwide=10_000_000)
    return {**base, **fields}


def _ratio_cases() -> tuple[dict, ...]:
    bare = dict(taxable=8_000_000, totalTax=400_000)
    full = dict(taxable=10_000_000, totalTax=500_000, ostc=520_000, post=25_000, absorbed=10_000, refundable=5_000)
    additions = [["1", 90_000], ["PTET-ADD", 5_000], ["MUNI-ADD", 7_000], ["REFUND-SUB", 2_000]]
    kansas = dict(taxable=3_259_500, totalTax=173_100, lines=[["1", 90_000], ["4n", 232_000]])
    greater = dict(taxable=0, totalTax=900_000, ostc=910_000, absorbed=4_000, refundable=6_000)
    loss = dict(source=12_000_000, worldwide=8_000_000, num=1, den=2)
    return (
        _ratio("every_resident_amount", full, methodWarnings=True),
        _ratio("no_optional_amounts", bare),
        _ratio("full_year", bare, num=1, den=1, source=8_000_000, worldwide=8_000_000),
        _ratio("zero_ratio", full, num=0, den=1, source=0, worldwide=5_000_000),
        _ratio("zero_credits", {**bare, "applied": 0, "refundable": 0}),
        _ratio("one_cent_applied_credit", {**bare, "applied": 1}),
        _ratio("one_cent_refundable_credit", {**bare, "refundable": 1}),
        _ratio("pte_credit_base", {**full, "ptet": 480_000}),
        _ratio("one_cent_absorbed", {**bare, "absorbed": 1}, num=1, den=1),
        _ratio("source_equals_worldwide", bare, source=8_000_000, worldwide=8_000_000, onSource=greater),
        _ratio("out_of_state_loss_on_source", full, onSource=greater, **loss),
        _ratio("out_of_state_loss_without_on_source", full, **loss),
        _ratio("zero_source_negative_worldwide", bare, source=0, worldwide=-100_000),
        _ratio("one_cent_source_zero_worldwide", bare, source=1, worldwide=0),
        _ratio("explicit_ratio_ignores_source_loss", bare, explicitRatio=True, onSource=greater, **loss),
        _ratio("no_source_amount", bare, source=None, explicitRatio=True),
        _ratio("negative_source", bare, source=-5_000, residency="nonresident"),
        _ratio("ri_with_refundable", {**bare, "refundable": 30_000}, code="RI"),
        _ratio("ri_without_refundable", bare, code="RI"),
        _ratio("ar_line_six", {**bare, "lines": [["1", 90_000], ["6", 455_000]]}, code="AR"),
        _ratio("ar_without_line_six", {**bare, "lines": [["1", 90_000]]}, code="AR"),
        _ratio("ks_newborn_half", kansas, code="KS", num=1, den=2, source=2_500_000, worldwide=5_000_000),
        _ratio("ks_newborn_zero_ratio", kansas, code="KS", num=0, den=1, source=0, worldwide=5_000_000),
        _ratio("ks_newborn_on_source", kansas, code="KS", num=1, den=2, source=6_000_000, worldwide=5_000_000, onSource=kansas),
        _ratio("ks_no_newborn", {**kansas, "lines": [["1", 90_000]]}, code="KS"),
        _ratio("other_state_4n_not_carried", kansas, num=1, den=2),
        _ratio("mo_additions", {**bare, "lines": additions}, code="MO", residency="nonresident"),
        _ratio("ok_additions", {**bare, "lines": additions}, code="OK", residency="nonresident"),
        _ratio("me_additions_not_carried", {**bare, "lines": additions}, code="ME"),
    )


def _prorated(label: str, **fields) -> dict:
    base = dict(
        kind="prorated", label=label, code="VA", residency="part_year", totalIncome=10_000_000, source=4_500_000,
        deduction=1_500_000, rateMillionths=50_000, nonref=0, ref=0, num=45, den=100,
    )
    return {**base, **fields}


def _prorated_cases() -> tuple[dict, ...]:
    return (
        _prorated("credit_absorb", unprorated=50_000, nonref=100_000, ref=120_000),
        _prorated("refundable_excess", totalIncome=4_000_000, source=None, deduction=1_200_000, rateMillionths=40_000, nonref=400_000, ref=250_000, num=1, den=2),
        _prorated("no_credits", totalIncome=6_000_000, source=2_000_000, deduction=800_000, rateMillionths=55_000, num=1, den=3),
        _prorated("day_share_credits", source=6_000_000, nonref=90_000, ref=649_000, num=3, den=4, creditShare=(5_014, 10_000), creditBasis="the share of the year as a resident"),
        _prorated("one_cent_nonrefundable", nonref=1, num=1, den=1),
        _prorated("one_cent_refundable", ref=1, num=1, den=1),
        _prorated("explicit_ratio_wins_over_source", explicitRatio=True, source=9_000_000),
        _prorated("no_source_no_ratio", source=None),
        _prorated("negative_source", source=-20_000),
        _prorated("ratio_scale_and_deduction_share", ratioScale="1000000", deductionShare=(1, 4), residency="nonresident"),
        _prorated("credits_from_callback", nonref=40_000, ref=10_000, creditsCallback=True),
        _prorated("custom_payment_lines", paymentLines={"withholding": "70A", "estimated": "70B", "refund": "73", "owed": "76"}),
        _prorated("part_year_notes", planWarnings=True, partYearWarnings=True),
        _prorated("nonresident_notes", planWarnings=True, partYearWarnings=True, residency="nonresident"),
        _prorated("delaware_lines", code="DE", nonref=11_000),
    )


def _wrap(label: str, **fields) -> dict:
    base = dict(
        kind="wrap", label=label, code="CA", status="calculated", residency="part_year", num=3, den=8,
        source=3_750_000, agi=10_000_000, resident=dict(taxable=8_000_000, totalTax=400_000),
    )
    return {**base, **fields}


def cases() -> list[dict]:
    scenarios = (
        *_ratio_cases(),
        *_prorated_cases(),
        _wrap("wraps_with_agi_and_warnings", methodWarnings=True),
        _wrap("wraps_with_resolved_worldwide", resolved=9_000_000),
        _wrap("keeps_existing_method", preset=True),
        _wrap("skips_uncalculated_resident", status="unsupported"),
    )
    return [{**scenario, "mode": mode} for mode in ROUNDING_MODES for scenario in scenarios]

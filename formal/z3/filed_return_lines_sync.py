"""Form 1040-X line model, proofs, and certified Bun-sync cases for src/tax/filed-values.ts."""

from __future__ import annotations

from z3 import And, BoolVal, If, Ints, IntVal, Not

from capital_assets_sync_common import bounded
from common import _max0, concrete_values, expect_counterexample, prove

LINE_6 = ("incomeTaxCents", "amtCents", "excessAptcRepaymentCents")
SCHEDULE_3 = ("foreignTaxCreditCents", "childAndDependentCareCreditCents", "priorYearAmtCreditUsedCents", "educationNonrefundableCreditCents", "scheduleRCreditCents")
SCHEDULE_2 = ("seTaxCents", "niitCents", "additionalMedicareTaxCents", "earlyDistributionPenaltyCents", "uncollectedFicaTaxCents")
WITHHELD = ("totalWithheldCents", "excessSocialSecurityCreditCents")
REFUNDABLE = ("additionalChildTaxCreditCents", "educationRefundableCreditCents", "netPremiumTaxCreditCents")
MUTANTS = ("negative_line_8", "count_estimates_twice", "schedule_1a_before_2025")


def amended_lines_z3(t, has_1a, mutant: str | None = None) -> dict:
    """Form 1040-X lines 1-15 from the filed AGI, deductions, tax, credits, and payments."""
    line_3 = t["agi"] - t["deduction"]
    line_4b = t["schedule1a"] if mutant == "schedule_1a_before_2025" else If(has_1a, t["schedule1a"], 0)
    net = t["tax"] - t["credits"]
    line_8 = net if mutant == "negative_line_8" else _max0(net)
    other_payments = t["payments"] - t["withheld"] - t["earned"] - (0 if mutant == "count_estimates_twice" else t["estimated"])
    return {
        "1": t["agi"], "2": t["deduction"], "3": line_3, "4a": t["qbi"], "4b": line_4b, "5": _max0(line_3 - t["qbi"] - line_4b), "6": t["tax"], "7": t["credits"],
        "8": line_8, "10": t["other"], "11": line_8 + t["other"], "12": t["withheld"], "13": t["estimated"], "14": t["earned"], "15": other_payments,
    }


def prove_filed_return_lines_sync() -> None:
    names = ("agi", "deduction", "qbi", "schedule1a", "tax", "credits", "other", "withheld", "estimated", "earned", "extra")
    symbols = dict(zip(names, Ints(" ".join(f"fr_{name}" for name in names)), strict=True))
    has_1a = symbols["agi"] % 2 == 0
    dom = [bounded(0, 1_000_000_000, *symbols.values())]
    terms = {**symbols, "payments": symbols["withheld"] + symbols["estimated"] + symbols["earned"] + symbols["extra"]}

    def law(mutant: str | None):
        r = amended_lines_z3(terms, has_1a, mutant)
        return And(
            r["8"] >= 0, r["5"] >= 0, r["12"] + r["13"] + r["14"] + r["15"] == terms["payments"], r["11"] >= r["10"],
            If(has_1a, r["5"] == _max0(r["3"] - r["4a"] - r["4b"]), And(r["4b"] == 0, r["5"] == _max0(r["3"] - r["4a"]))),
        )

    prove("filed return lines conserve payments and keep tax after credits nonnegative", [*dom, Not(law(None))])
    for mutant in MUTANTS:
        expect_counterexample(f"filed return lines {mutant}", [*dom, Not(law(mutant))])


def _lines(case: dict) -> dict:
    f, credits = case["federal"], case["breaks"]
    terms = {
        "agi": f["agiCents"], "deduction": f["deductionCents"], "qbi": f["qbiDeductionCents"], "schedule1a": f["obbbDeductionsCents"], "tax": sum(f[key] for key in LINE_6),
        "credits": f["childTaxCreditAndOdcCents"] + sum(f[key] for key in SCHEDULE_3) + sum(credits.values()) - credits.get("adoptionRefundable", 0),
        "other": sum(f[key] for key in SCHEDULE_2), "withheld": sum(f[key] for key in WITHHELD), "estimated": f["estimatedPaymentsCents"],
        "earned": f["earnedIncomeCreditCents"], "payments": case["payments"],
    }
    return concrete_values(amended_lines_z3({key: IntVal(value) for key, value in terms.items()}, BoolVal(f["taxYear"] >= 2025)))


def filed_return_lines_sync_expected(case: dict) -> dict | str | int | bool:
    if case["kind"] == "schedule1a":
        return case["year"] >= 2025
    if case["kind"] == "default":
        return case.get("credit", 0)
    lines = _lines(case)
    tampered = case.get("tamper")
    if tampered or lines["15"] < 0:
        return "rejected"
    f = case["federal"]
    states = case["states"] or [case["state"]]
    return {
        "lines": lines, "states": [code for code in states if code != "none"], "hasWarnings": case["warnings"] > 0, "classes": f["classes"],
        "adoption": case["breaks"].get("adoptionRefundable", 0), **{key: f[key] for key in REFUNDABLE}, "irc1341CreditCents": case["claimOfRight"] or 0,
    }


def filed_return_lines_sync_cases() -> list[dict]:
    amounts = (*LINE_6, *SCHEDULE_3, *SCHEDULE_2, *WITHHELD, *REFUNDABLE, "childTaxCreditAndOdcCents", "estimatedPaymentsCents", "earnedIncomeCreditCents")
    federal = {key: 1_009 * (index + 3) + index * index for index, key in enumerate(amounts)}
    federal |= {"taxYear": 2025, "agiCents": 15_000_003, "deductionCents": 1_575_000, "qbiDeductionCents": 120_011, "obbbDeductionsCents": 90_017, "classes": ["qualifying-child"]}
    federal |= {"incomeTaxCents": 2_345_678}
    credits = {"savers": 5_003, "partOne": 7_001, "partTwo": 9_007, "adoption": 11_003, "mortgage": 13_007, "adoptionRefundable": 17_011}
    base = {"kind": "lines", "federal": federal, "breaks": credits, "states": [], "state": "CA", "warnings": 0, "claimOfRight": None, "extra": 44_001}

    def row(changes: dict | None = None, **extra) -> dict:
        entry = {**base, **extra, "federal": {**federal, **(changes or {})}}
        f = entry["federal"]
        entry["payments"] = sum(f[key] for key in (*WITHHELD, "estimatedPaymentsCents", "earnedIncomeCreditCents")) + entry["extra"]
        lines = _lines(entry)
        return {**entry, "taxable": lines["5"], "totalTax": lines["11"]}

    return [
        row(), row(breaks={}, claimOfRight=0), row(claimOfRight=31_013, warnings=1), row(claimOfRight=31_013, warnings=2, states=["NY", "none", "NJ"]), row(state="none"), row(states=["none"]),
        row({"taxYear": 2024}), row({"taxYear": 2022, "obbbDeductionsCents": 0}), row({"taxYear": 2026}), row({"incomeTaxCents": 0}), row({"incomeTaxCents": 0, "amtCents": 0, "excessAptcRepaymentCents": 0}),
        row({"agiCents": 1_000_000}), row({"agiCents": -500_000}), row({"agiCents": 1_785_029}), row({"agiCents": 1_785_028}), row(extra=0), row(extra=-1), row(extra=1),
        *[row(tamper=field) for field in ("taxable", "totalTax", "invariant", "taxYear")],
        *[{"kind": "schedule1a", "year": year} for year in range(2022, 2027)], {"kind": "default"}, {"kind": "default", "credit": 77},
    ]

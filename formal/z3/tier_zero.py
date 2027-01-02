"""Tier-zero return payment application and refund/amount-owed accounting."""

from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Int, IntVal, Not, Or

from common import expect_counterexample, prove
from graduated_replay import replay_bun_cases
from z3_rounding import concrete_cents, z3_line


def prove_tier_zero() -> None:
    has_form, nc, federal_only, has_payment = [Bool(name) for name in ("has_form", "nc", "federal_only", "has_payment")]
    tax, estimated, specific, legacy = [Int(name) for name in ("tax", "estimated", "specific", "legacy")]
    rounded = Bool("rounded")

    def model(mutant=""):
        raw = If(has_payment, specific, If(And(nc, mutant != "no_nc_fallback"), legacy, 0))
        line = If(And(rounded, mutant != "skip_rounding"), z3_line(raw, "wholeDollar"), raw)
        placeholder_payment = If(federal_only, 0, line)
        posted = If(Or(has_form, mutant == "apply_without_form"), estimated, 0)
        balance = posted + tax if mutant == "add_tax" else posted - tax
        refund = If(balance > 0, balance, 0)
        owed = If(balance < 0, -balance, 0)
        warn = And(Not(has_form), estimated >= 0 if mutant == "warn_on_zero" else estimated > 0)
        return placeholder_payment > 0, posted, refund, owed, warn

    def law(result):
        placeholder_warn, posted, refund, owed, warn = result
        cutoff = If(rounded, 50, 1)
        return And(
            Implies(federal_only, Not(placeholder_warn)),
            Implies(And(Not(federal_only), has_payment), placeholder_warn == (specific >= cutoff)),
            Implies(And(Not(federal_only), Not(has_payment)), placeholder_warn == And(nc, legacy >= cutoff)),
            Implies(has_form, And(posted == estimated, Not(warn))),
            Implies(Not(has_form), And(posted == 0, warn == (estimated > 0))),
            refund >= 0, owed >= 0, Or(refund == 0, owed == 0),
            refund + tax == posted + owed,
        )

    prove("tier-zero payments are applied only to calculated forms and reconcile the net balance", [Not(law(model()))])
    for mutant in ("no_nc_fallback", "skip_rounding", "apply_without_form", "add_tax", "warn_on_zero"):
        expect_counterexample(f"tier-zero {mutant}", [Not(law(model(mutant)))])


STATE_INFO = {
    "none": ("Federal only", "federal_only"),
    "NC": ("North Carolina", "calculated"),
    "AK": ("Alaska", "no_income_tax"),
    "WA": ("Washington", "no_income_tax"),
}
BALANCE_FIELDS = dict(taxableIncomeCents=0, totalTaxCents=0, withholdingCents=0, estimatedPaymentsCents=0, refundCents=0, amountOwedCents=0)
EMPTY_NC_FIELDS = (
    "federalAgiCents ncAdditionsCents usTreasuryDeductionCents ncAgiDeductionsCents ncChildDeductionPerChildCents "
    "ncChildDeductionCents ncStandardDeductionCents ncTotalDeductionsCents ncTaxableIncomeCents ncTaxRate ncTaxCents "
    "ncUseTaxCents ncWithheldCents ncEstimatedPaymentsCents ncTotalPaymentsCents ncApplyToEstimatedTaxCents "
    "ncVoluntaryContributionsCents refundOrOwedCents"
).split()


def tier_zero_sync_cases() -> list[dict]:
    placeholders = [
        dict(kind="placeholder", input=dict(state=code, w2s=[], **payments, **legacy), mode=mode)
        for code, mode, legacy, payments in product(
            STATE_INFO, ("identity", "wholeDollar"), ({}, {"ncEstimatedPaymentsCents": 123}),
            ({}, {"stateEstimatedPaymentsCents": {"NC": 0}}, {"stateEstimatedPaymentsCents": {"AK": 49, "NC": 50, "WA": 149, "none": 99}},
             {"stateEstimatedPaymentsCents": {"NC": 1}}, {"stateEstimatedPaymentsCents": {"WA": -50}}),
        )
    ]
    specials = [
        dict(kind="special", mode=mode, params=dict(
            code=code, formName=form, taxableIncomeCents=259, computedTaxCents=tax, estimatedPaymentsCents=payments,
            lines=[{"line": "1", "label": "Taxable amount", "amountCents": 259}],
            warnings=[{"code": "EXISTING", "message": "Keep original warning."}],
        ))
        for code, mode, form, tax, payments in product(
            ("WA", "AK", "NC"), ("identity", "wholeDollar"), (None, "Special tax", ""), (0, 1, 51, 200), (0, 1, 49, 51, 400),
        )
    ]
    return [dict(kind="emptyNc"), *placeholders, *specials]


def _warning(code: str, amount: int) -> list[dict]:
    if amount <= 0:
        return []
    return [dict(
        code="STATE_ESTIMATED_PAYMENTS_NOT_APPLIED",
        message=f"No {code} income tax return is calculated, so state estimated payments were not applied to a refund or balance due.",
    )]


def _line(cents: int, mode: str) -> int:
    return concrete_cents({"line": z3_line(IntVal(cents), "cents" if mode == "identity" else mode)})["line"]


def tier_zero_sync_expected(case: dict) -> dict:
    kind = case["kind"]
    if kind == "emptyNc":
        return dict.fromkeys(EMPTY_NC_FIELDS, 0)
    mode = case["mode"]
    if kind == "placeholder":
        source = case["input"]
        code = source["state"]
        name, status = STATE_INFO[code]
        raw_payments = source.get("stateEstimatedPaymentsCents", {}).get(
            code, source.get("ncEstimatedPaymentsCents", 0) if code == "NC" else 0,
        )
        return dict(code=code, name=name, status=status, formName=None, lines=[], **BALANCE_FIELDS,
                    warnings=_warning(code, _line(raw_payments, mode) if code != "none" else 0))
    params = case["params"]
    code, tax, incoming = params["code"], params["computedTaxCents"], params["estimatedPaymentsCents"]
    name, support = STATE_INFO[code]
    calculated = params["formName"] is not None
    credited = incoming if calculated else 0
    refund, owed = (credited - tax, 0) if credited >= tax else (0, tax - credited)
    return dict(nc=None, state=dict(
        code=code, name=name, status="calculated" if tax > 0 else support, formName=params["formName"],
        taxableIncomeCents=_line(params["taxableIncomeCents"], mode), totalTaxCents=_line(tax, mode),
        withholdingCents=0, estimatedPaymentsCents=credited, refundCents=refund, amountOwedCents=owed,
        lines=params["lines"], warnings=params["warnings"] + ([] if calculated else _warning(code, incoming)),
    ))


def replay_tier_zero() -> None:
    replay_bun_cases(Path(__file__).with_name("bun_sync_tier_zero.js"), tier_zero_sync_cases(), tier_zero_sync_expected, "tier-zero")


if __name__ == "__main__":
    prove_tier_zero()
    replay_tier_zero()

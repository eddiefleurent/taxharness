"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-8824.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, _max0, _min2, concrete_values, expect_counterexample, prove

AMOUNT_KEYS = ("basis", "fmv", "cash", "paid", "relieved", "assumed", "expenses", "recapture", "s1250")
FLAG_KEYS = ("real", "short", "combined", "has_cap")
MUTANTS = (
    "recognize_loss", "defer_personal_property", "mortgage_boot_ignores_cash_paid",
    "section121_covers_depreciation", "section121_basis_dropped", "boot_not_reduced_by_section121",
)


def form_8824_full_model(x: dict, mode: str, mutant: str | None = None):
    basis, fmv, cash, paid, relieved, assumed, expenses, requested, total_1250 = (_line_nonneg(x[key], mode) for key in AMOUNT_KEYS)
    real = BoolVal(True) if mutant == "defer_personal_property" else x["real"]
    mortgage_boot = _max0(relieved - assumed - (0 if mutant == "mortgage_boot_ignores_cash_paid" else paid))
    boot = _max0(cash + mortgage_boot - expenses)
    realized = fmv + cash + relieved - basis - paid - assumed - expenses
    gain = _max0(realized)

    cap = If(x["combined"], If(x["has_cap"], _line_nonneg(x["cap"], mode), x["context_cap"]), 0)
    depreciation = IntVal(0) if mutant == "section121_covers_depreciation" else _min2(gain, requested + total_1250)
    excluded = _min2(gain - depreciation, cap)
    taxable_boot = boot if mutant == "boot_not_reduced_by_section121" else _max0(boot - excluded)
    after_121 = gain - excluded
    recognized = realized if mutant == "recognize_loss" else If(real, _min2(after_121, taxable_boot), after_121)
    deferred = after_121 - recognized
    loss = _max0(-realized)
    basis_exclusion = IntVal(0) if mutant == "section121_basis_dropped" else excluded
    new_basis = basis + paid + assumed + expenses + recognized + basis_exclusion - cash - relieved
    ordinary = _min2(recognized, requested)
    capital = recognized - ordinary
    long_gain = If(x["short"], 0, capital)

    fields = dict(
        relinquishedBasisCents=basis,
        likeKindFmvReceivedCents=fmv,
        cashBootReceivedCents=cash,
        bootPaidCents=paid,
        liabilitiesRelievedCents=relieved,
        liabilitiesAssumedCents=assumed,
        exchangeExpensesCents=expenses,
        netMortgageBootReceivedCents=mortgage_boot,
        netBootReceivedCents=boot,
        realizedGainOrLossCents=realized,
        section121ExcludedGainCents=excluded,
        recognizedGainCents=recognized,
        deferredGainCents=deferred,
        deferredLossCents=loss,
        newBasisCents=new_basis,
        ordinaryRecaptureCents=ordinary,
        recognizedShortTermGainCents=If(x["short"], capital, 0),
        recognizedLongTermGainCents=long_gain,
        recognizedUnrecaptured1250GainCents=If(x["short"], 0, _min2(long_gain, total_1250)),
        lossWarningCents=If(loss > 0, loss, -1),
        personalPropertyWarning=Not(x["real"]),
        combinedWarning=x["combined"],
    )
    law = And(
        excluded + recognized + deferred - loss == realized,
        # Rev. Proc. 2005-14: replacement basis is FMV less deferred gain plus deferred loss.
        new_basis == fmv - deferred + loss,
        recognized >= 0,
        Implies(realized <= 0, And(recognized == 0, excluded == 0)),
        Implies(Not(x["real"]), deferred == 0),
        Implies(x["real"], recognized <= _max0(cash + _max0(relieved - assumed - paid) - expenses - excluded)),
        excluded <= _max0(gain - requested - total_1250),
        Implies(Not(x["combined"]), excluded == 0),
        ordinary + fields["recognizedShortTermGainCents"] + long_gain == recognized,
        fields["recognizedUnrecaptured1250GainCents"] <= long_gain,
    )
    return fields, law


def prove_form_8824_sync() -> None:
    x = {key: Ints(f"f8824_{key}")[0] for key in (*AMOUNT_KEYS, "cap", "context_cap")} | {key: Bool(f"f8824_{key}") for key in FLAG_KEYS}
    dom = [And(x[key] >= 0, x[key] <= 200_000_000) for key in (*AMOUNT_KEYS, "cap", "context_cap")]
    for mode in ROUNDING_MODES:
        _, law = form_8824_full_model(x, mode)
        prove(f"form-8824 full {mode}", [*dom, Not(law)])
        for mutant in MUTANTS:
            _, broken = form_8824_full_model(x, mode, mutant)
            expect_counterexample(f"form-8824 full {mode} {mutant}", [*dom, Not(broken)])


def form_8824_sync_cases() -> list[dict]:
    swap = {"basis": 20_000_050, "fmv": 45_000_000, "cash": 5_000_000, "expenses": 300_000}
    loan = {**swap, "relieved": 12_000_000, "assumed": 4_000_000, "paid": 1_000_000}
    home = {**loan, "combined": True}
    base = [
        {"absent": True},
        {**swap},
        {**swap, "propertyType": "section1231"},
        {**swap, "propertyType": "capital"},
        {**swap, "relatedParty": True, "recapture": 1_500_000, "s1250": 2_000_000},
        {**swap, "short": True, "recapture": 1_500_000, "s1250": 2_000_000},
        {**swap, "recapture": 9_000_000},
        {**swap, "s1250": 9_000_000},
        {**swap, "real": False},
        {**swap, "real": False, "fmv": 10_000_000},
        {**swap, "cash": 0},
        {**swap, "fmv": 10_000_000},
        {"basis": 1_000_000, "fmv": 1_000_000},
        {"basis": 1_000_001, "fmv": 1_000_000},
        {"basis": 1_000_000, "fmv": 1_000_001, "cash": 0, "combined": True, "cap": 700},
        {**loan},
        {**loan, "assumed": 20_000_000},
        {**home},
        {**home, "contextCap": 25_000_000},
        {**home, "contextCap": 2_000_000, "recapture": 600_000, "s1250": 700_000},
        {**home, "contextCap": 25_000_000, "cap": 3_000_000},
        {**home, "cap": 0, "contextCap": 25_000_000},
        {**home, "cap": 1},
        {**home, "cap": 2_000_050, "short": True},
        {**home, "cap": 90_000_000, "recapture": 4_000_000, "s1250": 5_000_000},
        {**home, "cap": 90_000_000, "real": False},
        {**home, "cap": 3_000_000, "real": False},
        {**home, "cap": 3_000_000, "fmv": 1_000_000},
        {**loan, "cap": 3_000_000, "contextCap": 25_000_000},
    ]
    return [{"mode": mode, **row} for mode in ROUNDING_MODES for row in base]


def form_8824_sync_expected(case: dict) -> dict:
    if case.get("absent"):
        return {"present": False}
    x = {key: IntVal(case.get(key, 0)) for key in (*AMOUNT_KEYS, "cap")} | dict(
        context_cap=IntVal(case.get("contextCap", 0)),
        real=BoolVal(case.get("real", True)),
        short=BoolVal(case.get("short", False)),
        combined=BoolVal(case.get("combined", False)),
        has_cap=BoolVal("cap" in case),
    )
    fields, _ = form_8824_full_model(x, case["mode"])
    facts = [case.get("propertyType"), "short" if case.get("short", False) else "long", case.get("real", True)]
    return {"present": True, "facts": facts, **concrete_values(fields), "relatedPartyWarning": case.get("relatedParty", False)}

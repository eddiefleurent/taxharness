"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/form-6252.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import (
    ROUNDING_MODES, _line_nonneg, _max0, _min2, _round_div_rel, _round_nonneg, concrete_values,
    expect_counterexample, prove, z3_round_half_up_nonneg,
)

RATIO_SCALE = 1_000_000
AMOUNT_KEYS = ("selling", "mortgage", "basis", "expenses", "recapture", "current", "prior", "s1250", "rate28")
MUTANTS = (
    "recapture_in_later_years", "recapture_not_in_basis", "excess_mortgage_every_year",
    "uncapped_cumulative_gain", "s1250_ignores_prior_years", "rate28_before_s1250",
)


def form_6252_full_model(x: dict, mode: str, mutant: str | None = None, rounded_payments: tuple | None = None):
    selling, mortgage, basis, expenses, requested, current, prior_raw, total_1250, total_28 = (
        _line_nonneg(x[key], mode) for key in AMOUNT_KEYS
    )
    sale_year, short, override = x["sale_year"], x["short"], x["override"]
    prior = If(sale_year, 0, prior_raw)
    raw_gain = selling - basis - expenses
    positive_gain = _max0(raw_gain)
    recapture = _min2(requested, positive_gain)
    ordinary = recapture if mutant == "recapture_in_later_years" else If(sale_year, recapture, 0)
    installment_basis = basis + expenses + (0 if mutant == "recapture_not_in_basis" else recapture)
    gross_profit = _max0(selling - installment_basis)
    excess = _max0(mortgage - installment_basis)
    contract = _max0(selling - mortgage + excess)
    payments = current + (excess if mutant == "excess_mortgage_every_year" else If(sale_year, excess, 0))
    cumulative = prior + payments

    ratio_num = _min2(_max0(x["ratio_num"]), IntVal(RATIO_SCALE))
    by_contract = And(Not(override), gross_profit > 0)
    rate_num = If(override, ratio_num, If(by_contract, gross_profit, 0))
    rate_den = If(override, RATIO_SCALE, If(by_contract, contract, 1))
    raw_prior, raw_cumulative, raw_current = rounded_payments or (
        _round_nonneg(paid * rate_num, rate_den, mode) for paid in (prior, cumulative, payments)
    )
    has_profit = gross_profit > 0
    prior_gain = If(has_profit, _min2(gross_profit, raw_prior), raw_prior)
    cumulative_gain = raw_cumulative if mutant == "uncapped_cumulative_gain" else _min2(gross_profit, raw_cumulative)
    installment_gain = If(has_profit, _max0(cumulative_gain - prior_gain), raw_current)
    remaining = If(has_profit, _max0(gross_profit - cumulative_gain), 0)
    long_gain = If(short, 0, installment_gain)

    prior_1250 = IntVal(0) if mutant == "s1250_ignores_prior_years" else _min2(total_1250, prior_gain)
    gain_1250 = If(short, 0, _min2(long_gain, _max0(total_1250 - prior_1250)))
    prior_28 = _min2(total_28, _max0(prior_gain - prior_1250))
    room_28 = long_gain if mutant == "rate28_before_s1250" else _max0(long_gain - gain_1250)
    gain_28 = If(short, 0, _min2(room_28, _max0(total_28 - prior_28)))

    fields = dict(
        sellingPriceCents=selling,
        mortgagesAssumedCents=mortgage,
        adjustedBasisCents=basis,
        sellingExpensesCents=expenses,
        ordinaryRecaptureCents=ordinary,
        installmentBasisCents=installment_basis,
        grossProfitCents=gross_profit,
        excessMortgageOverBasisCents=excess,
        contractPriceCents=contract,
        paymentsReceivedCurrentYearCents=current,
        currentYearTotalPaymentsCents=payments,
        priorYearPaymentsReceivedCents=prior,
        recognizedInstallmentGainCents=installment_gain,
        recognizedShortTermGainCents=If(short, installment_gain, 0),
        recognizedLongTermGainCents=long_gain,
        recognizedUnrecaptured1250GainCents=gain_1250,
        recognizedRate28GainCents=gain_28,
        totalRecognizedGainCents=ordinary + installment_gain,
        remainingDeferredGainCents=remaining,
        grossProfitRatioPpm=z3_round_half_up_nonneg(rate_num * RATIO_SCALE, rate_den),
        lossWarningCents=If(And(selling > 0, raw_gain < 0), -raw_gain, -1),
    )
    law = And(
        Implies(has_profit, And(gross_profit <= contract, gross_profit + recapture == positive_gain)),
        ordinary == If(sale_year, _min2(requested, positive_gain), 0),
        payments == current + If(sale_year, excess, 0),
        excess == _max0(mortgage - installment_basis),
        Implies(has_profit, contract == If(excess > 0, gross_profit, selling - mortgage)),
        Implies(has_profit, prior_gain + installment_gain + remaining == gross_profit),
        Implies(And(has_profit, payments == 0), installment_gain == 0),
        gain_1250 + gain_28 <= long_gain,
        Implies(And(Not(short), prior_gain >= total_1250 + total_28), And(gain_1250 == 0, gain_28 == 0)),
        gain_1250 <= total_1250,
        gain_28 <= total_28,
    )
    rounding_facts = And(
        raw_prior >= 0,
        raw_cumulative >= raw_prior,
        Implies(payments == 0, raw_cumulative == raw_prior),
        Implies(payments == 0, raw_current == 0),
        raw_current >= 0,
    )
    return fields, rounding_facts, law


def _prove_rounding_lemmas(mode: str) -> None:
    """Discharge the payment-rounding facts that the linear Form 6252 theorem relies on."""
    a, b, n, p, q, den, qp, rp, qq, rq = Ints("f62_a f62_b f62_n f62_p f62_q f62_den f62_qp f62_rp f62_qq f62_rq")
    prove(f"form-6252 {mode} payment scaling is monotone", [a >= 0, b >= a, n >= 0, a * n > b * n])
    low, low_rel = _round_div_rel(p, den, mode, (qp, rp))
    high, high_rel = _round_div_rel(q, den, mode, (qq, rq))
    dom = [den > 0, p >= 0, q >= p, low_rel, high_rel]
    prove(f"form-6252 {mode} rounded gain is monotone in payments", [*dom, low > high])
    prove(f"form-6252 {mode} rounded gain is nonnegative", [*dom, low < 0])
    prove(f"form-6252 {mode} no payment means no rounded gain", [*dom, p == 0, low != 0])


def prove_form_6252_sync() -> None:
    x = {key: Ints(f"f62_{key}")[0] for key in (*AMOUNT_KEYS, "ratio_num")}
    x |= {key: Bool(f"f62_{key}") for key in ("sale_year", "short", "override")}
    rounded = Ints("f62_round_prior f62_round_cumulative f62_round_current")
    dom = [And(x[key] >= 0, x[key] <= 200_000_000) for key in AMOUNT_KEYS]
    for mode in ROUNDING_MODES:
        _prove_rounding_lemmas(mode)
        _, facts, law = form_6252_full_model(x, mode, rounded_payments=rounded)
        prove(f"form-6252 full {mode}", [*dom, facts, Not(law)])
        for mutant in MUTANTS:
            _, facts, broken = form_6252_full_model(x, mode, mutant, rounded)
            expect_counterexample(f"form-6252 full {mode} {mutant}", [*dom, facts, Not(broken)])


def form_6252_sync_cases() -> list[dict]:
    sale = {"selling": 50_000_000, "basis": 20_000_050, "expenses": 1_000_000, "current": 10_000_000}
    later = {**sale, "saleYear": False, "prior": 12_345_678}
    base = [
        {"absent": True},
        {**sale},
        {**sale, "recapture": 2_500_000, "relatedParty": True, "s1250": 3_000_000, "rate28": 1_500_000},
        {**sale, "mortgage": 5_000_000, "short": True, "s1250": 3_000_000, "rate28": 1_500_000},
        {**sale, "mortgage": 30_000_000, "prior": 4_000_000},
        {**later, "mortgage": 30_000_000, "recapture": 1_000_000},
        {**later, "s1250": 8_000_000, "rate28": 2_000_000},
        {**later, "s1250": 2_000_000, "rate28": 9_000_000},
        {**later, "s1250": 7_100_000, "rate28": 500_000},
        {**later, "s1250": 20_000_000, "rate28": 3_000_000},
        {**later, "prior": 25_000_000, "s1250": 2_000_000, "rate28": 1_000_000},
        {**later, "current": 40_000_000, "s1250": 90_000, "rate28": 80_000},
        {**later, "current": 0},
        {**later, "prior": 90_000_000, "s1250": 90_000_000},
        {**sale, "mortgage": 60_000_000, "basis": 55_000_000},
        {"selling": 1_000_000, "basis": 3_000_000, "current": 200_000, "recapture": 400_000},
        {"selling": 1_000_000, "basis": 3_000_000, "mortgage": 1_500_000, "current": 200_000},
        {"selling": 0, "basis": 3_000_000, "current": 200_000},
        {"selling": 1, "basis": 500, "current": 200_000},
        {"selling": 1, "current": 1},
        {"selling": 1, "current": 50, "ratioPpm": 1_000_000},
        {"selling": 3_000_000, "basis": 3_000_000, "current": 200_000, "recapture": 5_000, "rate28": 400},
        {**later, "ratioPpm": 333_333, "s1250": 5_000_000, "rate28": 6_000_000},
        {**later, "ratioPpm": 1_500_000},
        {**later, "ratioPpm": -250_000},
        {**later, "ratioPpm": 0, "percentPpm": 900_000},
        {**later, "percentPpm": 612_345, "s1250": 5_000_000},
        {**later, "percentPpm": 1_000_000, "current": 100_000},
        {**later, "percentPpm": 1_400_000, "current": 100_000},
        {**later, "percentPpm": 5_000, "prior": 0},
        {**later, "percentPpm": -5_000},
        {**later, "ratioPpm": 1_000_000, "current": 0, "prior": 30_000_000, "rate28": 1_000_000},
        {**later, "basis": 60_000_000, "ratioPpm": 250_000, "s1250": 3_500_000, "rate28": 1_000_000},
        {**sale, "basis": 60_000_000, "percentPpm": 250_000},
    ]
    return [{"mode": mode, **row} for mode in ROUNDING_MODES for row in base]


def form_6252_sync_expected(case: dict) -> dict:
    if case.get("absent"):
        return {"present": False}
    x = {key: IntVal(case.get(key, 0)) for key in AMOUNT_KEYS} | dict(
        ratio_num=IntVal(case.get("ratioPpm", case.get("percentPpm", 0))),
        sale_year=BoolVal(case.get("saleYear", True)),
        short=BoolVal(case.get("short", False)),
        override=BoolVal("ratioPpm" in case or "percentPpm" in case),
    )
    fields, _, _ = form_6252_full_model(x, case["mode"])
    facts = [case.get("saleYear", True), "short" if case.get("short", False) else "long", "capital"]
    return {"present": True, "facts": facts, **concrete_values(fields), "relatedPartyWarning": case.get("relatedParty", False)}

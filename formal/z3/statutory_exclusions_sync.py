"""Full Z3 model, proofs, and certified Bun-sync cases for src/tax/statutory-exclusions.ts."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, _line_nonneg, concrete_values, expect_counterexample, prove


def statutory_exclusions_full_model(
    has_input,
    injury,
    punitive,
    va_dis,
    foster,
    travel,
    rewards,
    bank_bonus,
    reported,
    mode: str,
    mutant: str | None = None,
):
    inj_l = _line_nonneg(injury, mode)
    pun_l = _line_nonneg(punitive, mode)
    va_l = _line_nonneg(va_dis, mode)
    fos_l = _line_nonneg(foster, mode)
    trv_l = _line_nonneg(travel, mode)
    rew_l = _line_nonneg(rewards, mode)
    bnk_l = _line_nonneg(bank_bonus, mode)

    tot_excl = (
        inj_l + va_l + fos_l + trv_l + rew_l + pun_l
        if mutant == "exclude_punitive"
        else inj_l + va_l + fos_l + trv_l + rew_l
    )
    all_zero = And(tot_excl == 0, pun_l == 0, bnk_l == 0)
    present = And(has_input, Not(all_zero))

    rep_active = And(present, reported, tot_excl > 0)
    sched1_adj = (
        If(present, -tot_excl, IntVal(0))
        if mutant == "always_subtract"
        else If(rep_active, -tot_excl, IntVal(0))
    )
    warn_reported = BoolVal(False) if mutant == "drop_reported_warning" else rep_active
    warn_punitive = And(present, pun_l > 0)
    warn_bank = And(present, bnk_l > 0)

    fields = dict(
        present=present,
        personalInjurySettlementCents=If(present, inj_l, IntVal(0)),
        personalInjuryPunitiveOrInterestCents=If(present, pun_l, IntVal(0)),
        vaDisabilityPayCents=If(present, va_l, IntVal(0)),
        fosterCarePaymentsCents=If(present, fos_l, IntVal(0)),
        accountablePlanTravelStipendsCents=If(present, trv_l, IntVal(0)),
        cardRewardsAndMilesCents=If(present, rew_l, IntVal(0)),
        nonPurchaseBankOrReferralBonusCents=If(present, bnk_l, IntVal(0)),
        totalExcludedReceiptsCents=If(present, tot_excl, IntVal(0)),
        schedule1ExclusionAdjustmentCents=sched1_adj,
        reportedInTaxableIncome=And(present, reported),
        warnReported=warn_reported,
        warnPunitive=warn_punitive,
        warnBankBonus=warn_bank,
        itemInjury=And(warn_reported, inj_l > 0),
        itemVa=And(warn_reported, va_l > 0),
        itemFoster=And(warn_reported, fos_l > 0),
        itemTravel=And(warn_reported, trv_l > 0),
        itemRewards=And(warn_reported, rew_l > 0),
    )
    all_receipts = inj_l + pun_l + va_l + fos_l + trv_l + rew_l + bnk_l
    law = And(
        Implies(Not(has_input), Not(present)),
        Implies(all_zero, Not(present)),
        Implies(present, fields["totalExcludedReceiptsCents"] + pun_l + bnk_l == all_receipts),
        Implies(Not(present), And(sched1_adj == 0, Not(warn_reported), Not(warn_punitive), Not(warn_bank))),
        Implies(And(present, Not(reported)), And(sched1_adj == 0, Not(warn_reported))),
        Implies(And(present, reported, tot_excl > 0), And(sched1_adj == -tot_excl, warn_reported)),
        Implies(And(present, reported, tot_excl == 0), And(sched1_adj == 0, Not(warn_reported))),
        warn_punitive == And(present, pun_l > 0),
        warn_bank == And(present, bnk_l > 0),
    )
    return fields, law


def prove_statutory_exclusions_sync() -> None:
    has_in, rep = Bool("se_has"), Bool("se_rep")
    xs = Ints("se_inj se_pun se_va se_fos se_trv se_rew se_bnk")
    dom = [And(x >= 0, x <= 20_000_000) for x in xs]
    for mode in ROUNDING_MODES:
        _, law = statutory_exclusions_full_model(has_in, *xs, rep, mode)
        prove(f"statutory-exclusions full {mode}", [*dom, Not(law)])
        for mut in ("exclude_punitive", "always_subtract", "drop_reported_warning"):
            _, bad = statutory_exclusions_full_model(has_in, *xs, rep, mode, mutant=mut)
            expect_counterexample(f"statutory-exclusions full {mode} {mut}", [*dom, Not(bad)])


def statutory_exclusions_sync_cases() -> list[dict]:
    cases: list[dict] = []
    for mode in ROUNDING_MODES:
        cases.append({"mode": mode, "hasInput": False})
        rows = (
            (0, 0, 0, 0, 0, 0, 0, False),
            (0, 0, 0, 0, 0, 0, 0, True),
            (1, 0, 0, 0, 0, 0, 0, True),
            (0, 1, 0, 0, 0, 0, 0, True),
            (0, 0, 1, 0, 0, 0, 0, True),
            (0, 0, 0, 1, 0, 0, 0, True),
            (0, 0, 0, 0, 1, 0, 0, True),
            (0, 0, 0, 0, 0, 1, 0, True),
            (0, 0, 0, 0, 0, 0, 1, True),
            (0, 1, 0, 0, 0, 0, 0, False),
            (0, 0, 0, 0, 0, 0, 1, False),
            (250_050, 50_050, 100_000, 30_050, 20_000, 15_050, 10_050, True),
            (250_050, 50_050, 100_000, 30_050, 20_000, 15_050, 10_050, False),
        )
        for inj, pun, va, fos, trv, rew, bnk, rep in rows:
            cases.append({
                "mode": mode,
                "hasInput": True,
                "personalInjurySettlementCents": inj,
                "personalInjuryPunitiveOrInterestCents": pun,
                "vaDisabilityPayCents": va,
                "fosterCarePaymentsCents": fos,
                "accountablePlanTravelStipendsCents": trv,
                "cardRewardsAndMilesCents": rew,
                "nonPurchaseBankOrReferralBonusCents": bnk,
                "reportedInTaxableIncome": rep,
            })
    return cases


def statutory_exclusions_sync_expected(case: dict) -> dict:
    has_in = bool(case.get("hasInput", True))
    fields, _ = statutory_exclusions_full_model(
        BoolVal(has_in),
        IntVal(case.get("personalInjurySettlementCents", 0)),
        IntVal(case.get("personalInjuryPunitiveOrInterestCents", 0)),
        IntVal(case.get("vaDisabilityPayCents", 0)),
        IntVal(case.get("fosterCarePaymentsCents", 0)),
        IntVal(case.get("accountablePlanTravelStipendsCents", 0)),
        IntVal(case.get("cardRewardsAndMilesCents", 0)),
        IntVal(case.get("nonPurchaseBankOrReferralBonusCents", 0)),
        BoolVal(bool(case.get("reportedInTaxableIncome", False))),
        case["mode"],
    )
    v = concrete_values(fields)
    for key in (
        "present",
        "reportedInTaxableIncome",
        "warnReported",
        "warnPunitive",
        "warnBankBonus",
        "itemInjury",
        "itemVa",
        "itemFoster",
        "itemTravel",
        "itemRewards",
    ):
        v[key] = bool(v[key])
    return v

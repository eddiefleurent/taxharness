"""Z3 proofs and concrete evaluator for Form 8949 capital adjustments (ESPP & wash sales)."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, _max0, _min2, concrete_values


def form_8949_espp_model(fmv, purchase_price, *, negate_adjustment: bool = True):
    ordinary = _max0(fmv - purchase_price)
    adj = If(ordinary > 0, -ordinary if negate_adjustment else ordinary, IntVal(0))
    has_code_b = ordinary > 0
    return {
        "ordinaryIncomeCents": ordinary,
        "adjustmentCents": adj,
        "hasCodeB": has_code_b,
    }


def form_8949_lot_model(
    proceeds,
    cost_basis,
    wash_sale,
    espp_ordinary,
    has_explicit_adj,
    explicit_adj,
    explicit_is_w,
    explicit_has_w=None,
    explicit_has_code=None,
    *,
    wash_basis_adj=None,
    basis_reduction=None,
    negate_espp: bool = True,
    cap_wash_at_loss: bool = True,
    use_espp_adjusted_basis: bool = True,
    include_basis_reduction: bool = True,
):
    if explicit_has_w is None:
        explicit_has_w = explicit_is_w
    if explicit_has_code is None:
        explicit_has_code = explicit_has_w
    if wash_basis_adj is None:
        wash_basis_adj = IntVal(0)
    if basis_reduction is None:
        basis_reduction = IntVal(0)
    basis_change = (espp_ordinary + wash_basis_adj) - (basis_reduction if include_basis_reduction else IntVal(0))
    has_non_w_or_combo_explicit = And(has_explicit_adj, Not(explicit_is_w))
    has_precombined_w = And(has_non_w_or_combo_explicit, explicit_has_w)
    uncoded_adj_is_wash = And(has_explicit_adj, Not(explicit_has_code), wash_sale > 0, explicit_adj == wash_sale)
    espp_adj = If(
        has_non_w_or_combo_explicit,
        IntVal(0),
        If(basis_change == 0, IntVal(0), -basis_change if negate_espp else basis_change),
    )
    raw_wash = If(And(has_explicit_adj, explicit_is_w), _max0(explicit_adj), wash_sale)
    non_wash_adj = If(has_non_w_or_combo_explicit, explicit_adj, espp_adj)
    adj_basis = (cost_basis - non_wash_adj) if use_espp_adjusted_basis else cost_basis
    econ_loss = adj_basis - proceeds
    capped_wash = If(
        raw_wash <= 0,
        IntVal(0),
        If(
            cap_wash_at_loss,
            If(econ_loss <= 0, IntVal(0), _min2(raw_wash, econ_loss)),
            raw_wash,
        ),
    )
    eff_wash = If(uncoded_adj_is_wash, IntVal(0), If(has_precombined_w, wash_sale, capped_wash))
    total_adj = If(
        has_explicit_adj,
        If(
            explicit_is_w,
            eff_wash + espp_adj,
            If(explicit_has_w, explicit_adj, explicit_adj + eff_wash),
        ),
        eff_wash + espp_adj,
    )
    gain_loss = proceeds - cost_basis + total_adj

    auto_has_w = eff_wash > 0
    auto_has_b = And(Not(has_non_w_or_combo_explicit), basis_change != 0)
    return {
        "basisChangeCents": basis_change,
        "esppBasisAdjustmentCents": espp_adj,
        "effectiveWashSaleCents": eff_wash,
        "form8949AdjustmentCents": total_adj,
        "form8949GainLossCents": gain_loss,
        "economicLossCents": econ_loss,
        "codeHasB": auto_has_b,
        "codeHasW": auto_has_w,
        "uncodedIsWash": uncoded_adj_is_wash,
    }


def form_8949_adjustments_cases() -> list[dict]:
    specs = (
        {"kind": "espp", "fmv": 500_000, "purchasePrice": 400_000},
        {"kind": "espp", "fmv": 400_000, "purchasePrice": 400_000},
        {"kind": "espp", "fmv": 350_000, "purchasePrice": 400_000},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 0},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 0},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 250_000, "esppOrdinaryIncomeCents": 0},
        {"kind": "lot", "proceedsCents": 1_200_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 100_000, "esppOrdinaryIncomeCents": 0},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 150_000},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 200_000, "esppOrdinaryIncomeCents": 150_000},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 400_000, "esppOrdinaryIncomeCents": 150_000},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 150_000, "adjustmentCents": 120_000, "adjustmentCode": "W"},
        # Below-cap explicit W: 40_000 < economic loss 100_000 and != wash 80_000, so effectiveWashSaleCents must be 40_000.
        {"kind": "lot", "proceedsCents": 100_000, "costBasisCents": 200_000, "washSaleDisallowedCents": 80_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": 40_000, "adjustmentCode": "W"},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 150_000, "adjustmentCents": -80_000, "adjustmentCode": "B"},
        {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 250_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": -80_000, "adjustmentCode": "B"},
        *({"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": wash, "esppOrdinaryIncomeCents": 0, "adjustmentCents": adj} for wash, adj in ((50_000, 0), (0, 0), (1, 1), (1, 2))),
        {"kind": "lot", "proceedsCents": 100_000, "costBasisCents": 200_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": 50_000},
        # Explicit BW: signed net column differs from separately reported washSaleDisallowedCents, which effectiveWashSale preserves.
        {"kind": "lot", "proceedsCents": 830_000, "costBasisCents": 0, "washSaleDisallowedCents": 100_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": -50_000, "adjustmentCode": "BW"},
        *({"kind": "espp", "fmv": 100 + gap, "purchasePrice": 100} for gap in (-1, 0, 1, 2)),
        *({"kind": "lot", "proceedsCents": 100, "costBasisCents": 200, **fields} for fields in (
            {}, {"esppOrdinaryIncomeCents": 0}, {"esppOrdinaryIncomeCents": 1}, {"washBasisAdjustmentCents": 1}, {"basisReductionCents": 1}, {"basisReductionCents": 0},
            {"washSaleDisallowedCents": 1}, {"washSaleDisallowedCents": 1, "basisReductionCents": 1}, {"adjustmentCents": 0, "adjustmentCode": "W"},
            {"adjustmentCents": 1, "adjustmentCode": "W", "esppOrdinaryIncomeCents": 1}, {"adjustmentCents": -1, "adjustmentCode": "W", "washSaleDisallowedCents": 5},
            {"adjustmentCents": 5, "adjustmentCode": "B", "washSaleDisallowedCents": 1}, {"adjustmentCents": 100, "adjustmentCode": "B", "washSaleDisallowedCents": 1},
            {"adjustmentCents": 0, "adjustmentCode": "BW", "washSaleDisallowedCents": 1}, {"adjustmentCode": "B", "washSaleDisallowedCents": 1},
        )),
        *({"kind": "lot", "proceedsCents": 200 - loss, "costBasisCents": 200, "washSaleDisallowedCents": wash} for loss in (-1, 0, 1, 2) for wash in (1, 10)),
    )
    return [{"mode": mode, **spec} for mode in ROUNDING_MODES for spec in specs]


def form_8949_adjustments_expected(case: dict) -> dict:
    if case["kind"] == "espp":
        model = form_8949_espp_model(IntVal(case["fmv"]), IntVal(case["purchasePrice"]))
        vals = concrete_values(model)
        return {
            "ordinaryIncomeCents": vals["ordinaryIncomeCents"],
            "adjustmentCents": vals["adjustmentCents"],
            "adjustmentCode": "B" if vals["hasCodeB"] else None,
        }
    has_exp = case.get("adjustmentCents") is not None
    exp_adj = case.get("adjustmentCents") or 0
    exp_code = case.get("adjustmentCode") or ""
    model = form_8949_lot_model(
        IntVal(case["proceedsCents"]),
        IntVal(case["costBasisCents"]),
        IntVal(case.get("washSaleDisallowedCents", 0)),
        IntVal(case.get("esppOrdinaryIncomeCents", 0)),
        BoolVal(has_exp),
        IntVal(exp_adj),
        BoolVal(exp_code == "W"),
        BoolVal("W" in exp_code),
        BoolVal(bool(exp_code)),
        wash_basis_adj=IntVal(case.get("washBasisAdjustmentCents", 0)),
        basis_reduction=IntVal(case.get("basisReductionCents", 0)),
    )
    vals = concrete_values(model)
    codes = set() if exp_code == "W" else set(exp_code)
    if vals["codeHasW"]:
        codes.add("W")
    if vals["codeHasB"]:
        codes.add("B")
    return {
        "esppBasisAdjustmentCents": vals["esppBasisAdjustmentCents"],
        "effectiveWashSaleCents": vals["effectiveWashSaleCents"],
        "form8949AdjustmentCents": vals["form8949AdjustmentCents"],
        "form8949AdjustmentCode": "".join(sorted(codes)),
        "form8949GainLossCents": vals["form8949GainLossCents"],
        "uncodedAdjustmentIsWash": vals["uncodedIsWash"],
    }


def prove_form_8949_adjustments(prove, expect_counterexample) -> None:
    fmv, price = Ints("f8949Fmv f8949Price")
    espp = form_8949_espp_model(fmv, price)
    prove(
        "form-8949 ESPP disqualifying adjustment non-positivity and code B consistency",
        [
            fmv >= 0,
            price >= 0,
            Not(And(
                espp["ordinaryIncomeCents"] >= 0,
                espp["ordinaryIncomeCents"] == _max0(fmv - price),
                espp["adjustmentCents"] <= 0,
                espp["adjustmentCents"] == -espp["ordinaryIncomeCents"],
                espp["hasCodeB"] == (espp["ordinaryIncomeCents"] > 0),
            )),
        ],
    )

    proc, basis, wash, espp_ord, wash_basis, basis_red, exp_adj = Ints(
        "f8949Proc f8949Basis f8949Wash f8949EsppOrd f8949WashBasis f8949BasisRed f8949ExpAdj"
    )
    has_exp, exp_is_w, exp_has_w, exp_has_code = (
        Bool("f8949HasExp"),
        Bool("f8949ExpIsW"),
        Bool("f8949ExpHasW"),
        Bool("f8949ExpHasCode"),
    )
    dom = [proc >= 0, basis >= 0, wash >= 0, espp_ord >= 0, wash_basis >= 0, basis_red >= 0]
    basis_change = (espp_ord + wash_basis) - basis_red

    auto = form_8949_lot_model(
        proc, basis, wash, espp_ord, BoolVal(False), IntVal(0), BoolVal(False),
        wash_basis_adj=wash_basis, basis_reduction=basis_red,
    )
    # Independent basis-adjusted economic loss, expressed directly from the lot
    # inputs (adjusted basis = basis + basis_change): the baseline law caps wash
    # sales against this expression, not the model's own economicLossCents.
    independent_espp_economic_loss = _max0((basis + basis_change) - proc)
    prove(
        "form-8949 auto adjustments: sign-aware basis conservation, wash-sale loss cap, codes B/W/BW, and gain/loss conservation",
        [
            *dom,
            Not(And(
                auto["esppBasisAdjustmentCents"] == -basis_change,
                Implies(basis_change >= 0, auto["esppBasisAdjustmentCents"] <= 0),
                Implies(basis_change <= 0, auto["esppBasisAdjustmentCents"] >= 0),
                auto["effectiveWashSaleCents"] >= 0,
                auto["effectiveWashSaleCents"] <= wash,
                auto["effectiveWashSaleCents"] <= _max0(auto["economicLossCents"]),
                auto["effectiveWashSaleCents"] == _min2(wash, independent_espp_economic_loss),
                Implies(proc >= basis - auto["esppBasisAdjustmentCents"], auto["effectiveWashSaleCents"] == 0),
                auto["form8949AdjustmentCents"] == auto["effectiveWashSaleCents"] + auto["esppBasisAdjustmentCents"],
                auto["form8949GainLossCents"] == proc - basis + auto["form8949AdjustmentCents"],
                Implies(auto["effectiveWashSaleCents"] > 0, auto["form8949GainLossCents"] <= 0),
                auto["codeHasB"] == (basis_change != 0),
                auto["codeHasW"] == (auto["effectiveWashSaleCents"] > 0),
                And(auto["codeHasB"], auto["codeHasW"]) == And(basis_change != 0, auto["effectiveWashSaleCents"] > 0),
            )),
        ],
    )

    general = form_8949_lot_model(
        proc, basis, wash, espp_ord, has_exp, exp_adj, exp_is_w, exp_has_w, exp_has_code,
        wash_basis_adj=wash_basis, basis_reduction=basis_red,
    )
    independent_non_w_economic_loss = _max0((basis - exp_adj) - proc)
    uncoded_dup_wash = And(has_exp, Not(exp_has_code), wash > 0, exp_adj == wash)
    prove(
        "form-8949 general lot conservation and explicit-adjustment precedence",
        [
            *dom,
            Implies(exp_is_w, exp_has_w),
            Implies(exp_has_w, exp_has_code),
            Not(And(
                Implies(Not(has_exp), general["esppBasisAdjustmentCents"] == -basis_change),
                Implies(And(has_exp, Not(exp_is_w)), general["esppBasisAdjustmentCents"] == 0),
                Implies(And(has_exp, exp_is_w), general["esppBasisAdjustmentCents"] == -basis_change),
                Implies(And(Or(Not(has_exp), exp_is_w), basis_change >= 0), general["esppBasisAdjustmentCents"] <= 0),
                Implies(And(Or(Not(has_exp), exp_is_w), basis_change <= 0), general["esppBasisAdjustmentCents"] >= 0),
                general["uncodedIsWash"] == uncoded_dup_wash,
                Implies(uncoded_dup_wash, general["effectiveWashSaleCents"] == 0),
                Implies(uncoded_dup_wash, general["form8949AdjustmentCents"] == exp_adj),
                Implies(uncoded_dup_wash, Not(general["codeHasW"])),
                Implies(And(has_exp, Not(exp_is_w), exp_has_w), general["effectiveWashSaleCents"] == wash),
                Implies(
                    And(has_exp, Not(exp_has_w), Not(uncoded_dup_wash)),
                    general["effectiveWashSaleCents"] == _min2(wash, independent_non_w_economic_loss),
                ),
                Implies(And(has_exp, exp_is_w), general["effectiveWashSaleCents"] == _min2(_max0(exp_adj), independent_espp_economic_loss)),
                Implies(And(has_exp, Not(exp_is_w), exp_has_w), general["form8949AdjustmentCents"] == exp_adj),
                Implies(
                    And(has_exp, Not(exp_has_w)),
                    general["form8949AdjustmentCents"] == exp_adj + general["effectiveWashSaleCents"],
                ),
                Implies(
                    And(has_exp, exp_is_w),
                    general["form8949AdjustmentCents"] == general["effectiveWashSaleCents"] + general["esppBasisAdjustmentCents"],
                ),
                Implies(And(has_exp, Not(exp_has_w)), general["codeHasW"] == (general["effectiveWashSaleCents"] > 0)),
                Implies(And(has_exp, exp_is_w), general["codeHasW"] == (general["effectiveWashSaleCents"] > 0)),
                Implies(And(has_exp, exp_is_w), general["codeHasB"] == (basis_change != 0)),
                Implies(And(has_exp, Not(exp_is_w)), Not(general["codeHasB"])),
                general["form8949GainLossCents"] == proc - basis + general["form8949AdjustmentCents"],
            )),
        ],
    )

    pos_espp = form_8949_lot_model(proc, basis, wash, espp_ord, BoolVal(False), IntVal(0), BoolVal(False), negate_espp=False)
    expect_counterexample(
        "form-8949 positive ESPP adjustment mutant violates non-positivity",
        [proc >= 0, basis >= 0, wash >= 0, espp_ord >= 0, Not(pos_espp["esppBasisAdjustmentCents"] <= 0)],
    )
    uncapped_wash = form_8949_lot_model(
        proc, basis, wash, espp_ord, BoolVal(False), IntVal(0), BoolVal(False),
        wash_basis_adj=wash_basis, basis_reduction=basis_red, cap_wash_at_loss=False,
    )
    expect_counterexample(
        "form-8949 uncapped wash-sale mutant turns economic loss into taxable gain",
        [*dom, uncapped_wash["effectiveWashSaleCents"] > 0, Not(uncapped_wash["form8949GainLossCents"] <= 0)],
    )
    unadj_basis = form_8949_lot_model(
        proc, basis, wash, espp_ord, BoolVal(False), IntVal(0), BoolVal(False),
        wash_basis_adj=wash_basis, basis_reduction=basis_red, use_espp_adjusted_basis=False,
    )
    expect_counterexample(
        "form-8949 unadjusted-basis wash-sale mutant under-caps wash sale on ESPP lot",
        [*dom, espp_ord > 0, basis_red == 0, wash > 0, Not(unadj_basis["effectiveWashSaleCents"] == _min2(wash, independent_espp_economic_loss))],
    )
    omitted_red = form_8949_lot_model(
        proc, basis, wash, espp_ord, BoolVal(False), IntVal(0), BoolVal(False),
        wash_basis_adj=wash_basis, basis_reduction=basis_red, include_basis_reduction=False,
    )
    expect_counterexample(
        "form-8949 omitted basisReductionCents mutant violates sign-aware basis conservation",
        [*dom, basis_red > 0, Not(omitted_red["esppBasisAdjustmentCents"] == -basis_change)],
    )

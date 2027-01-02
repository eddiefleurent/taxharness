"""Integer-cent apportionment draft selection and return aggregation."""

import struct

from z3 import And, BoolVal, Bools, Float64, If, Implies, Int, Ints, IntVal, Not, Or, RNE, ToReal, fpDiv, fpToFP, fpToIEEEBV

from common import concrete_values, expect_counterexample, prove, z3_apply, z3_line, zmax

MISSING = -10**18
AMOUNTS = (
    "apportionedTaxBeforeCreditsCents", "otherStateTaxCreditCents", "totalTaxCents", "localTaxCents",
    "withholdingCents", "estimatedPaymentsCents", "localWithholdingCents", "refundableCreditsCents",
    "paymentsAdjustmentCents", "refundCents", "amountOwedCents",
)
SUM_KEYS = dict(zip(
    AMOUNTS,
    ("totalTaxBeforeCreditsCents", "totalOtherStateTaxCreditCents", "totalTaxCents", "totalLocalTaxCents",
     "totalWithholdingCents", "totalEstimatedPaymentsCents", None, None, None, "totalRefundCents", "totalAmountOwedCents"),
    strict=True,
))


def optional(value, default):
    return If(value != MISSING, value, default)


def _draft(full, exempt, local_exempt, calculated, no_tax, form, explicit, source, federal, state, base, app, statutory, mode, num, den):
    def value(fields, key):
        return fields.get(key, IntVal(MISSING))

    def state_value(key, default=0):
        return optional(value(state, key), default)

    def base_value(key, default=0):
        return optional(value(base, key), default)

    def rule_value(key, default=0):
        return optional(value(app, key), default)

    def share(amount):
        return z3_apply(amount, num, den, mode)

    def choose_rule(key, default=MISSING):
        return If(statutory, rule_value(key, default), default)

    def prorated(key):
        return If(full, share(state_value(key)), If(
            And(statutory, value(app, key) != MISSING),
            value(app, key),
            If(exempt, 0, share(state_value(key))),
        ))

    full_exempt = And(exempt, local_exempt)
    # Full-year entry ratios are one; still honor the function's supplied ratio at this seam.
    taxable = If(full_exempt, 0, If(And(full, exempt), 0, prorated("taxableIncomeCents")))
    tax = If(full_exempt, 0, If(And(full, exempt), 0, prorated("totalTaxCents")))
    withholding = If(no_tax, z3_line(state["reportedWithholding"], mode), state["withholdingCents"])
    estimated = If(Or(calculated, form), state["estimatedPaymentsCents"], 0)
    refundable = If(full_exempt, 0, If(full, state_value("refundableCreditsCents"),
                                      If(statutory, rule_value("refundableCreditsCents"), If(exempt, 0, share(state_value("refundableCreditsCents"))))))
    local_withholding = If(full, state_value("localWithholdingCents"),
                           If(full_exempt, 0, choose_rule("localWithholdingCents", 0)))
    ostc_tax = value(base, "ostcEligibleTaxCents")
    ostc = If(exempt, 0, If(full, optional(ostc_tax, tax),
                            If(statutory, rule_value("ostcEligibleTaxCents", tax), If(ostc_tax != MISSING, share(ostc_tax), tax))))
    worldwide = rule_value("worldwide", federal)
    income = base_value("ostcIncomeBaseCents", base_value("stateIncomeCents", worldwide))
    ostc_income = If(full, income, optional(choose_rule("ostcIncomeBaseCents"),
                                          If(source != MISSING, zmax(IntVal(0), source), share(income))))
    base_ptet = value(base, "ptetCreditEligibleTaxCents")
    ptet = If(exempt, 0, If(full, base_ptet, If(statutory, value(app, "ptetCreditEligibleTaxCents"),
                                              If(base_ptet != MISSING, share(base_ptet), MISSING))))
    absorbed = If(full_exempt, 0, If(full, base_value("absorbedRefundableCreditsCents"),
                                    If(statutory, rule_value("absorbedRefundableCreditsCents"),
                                       If(exempt, 0, share(base_value("absorbedRefundableCreditsCents"))))))
    return dict(
        taxableIncomeCents=taxable, apportionedTaxBeforeCreditsCents=tax,
        withholdingCents=withholding, estimatedPaymentsCents=estimated, refundableCreditsCents=refundable,
        ostcEligibleTaxCents=ostc, ostcIncomeBaseCents=ostc_income, worldwideIncomeCents=worldwide,
        ptetCreditEligibleTaxCents=ptet,
        absorbedRefundableCreditsCents=absorbed, stateIncomeCents=base_value("stateIncomeCents", taxable),
        enteredShareIncomeCents=If(explicit, share(worldwide), MISSING),
        hasFormIncomeBase=And(value(base, "ostcIncomeBaseCents") != MISSING, Not(base["omits"])),
        barsOtherStateCredit=If(full, base["bars"], And(statutory, app["bars"])),
        totalPaymentsCents=withholding + estimated + refundable + local_withholding,
        hasStatutory=statutory, hasModule=base["module"], nc=base_value("nc", MISSING),
        hasOtherTax=And(full, base["otherTax"]), hasOtherTaxes=And(full, base["otherTaxes"]),
    )


def _summary(rows, mutant=None):
    totals = {key: sum((row[field] for row in rows), IntVal(0)) for key, field in ((key, field) for field, key in SUM_KEYS.items() if key)}
    payments = sum((sum(row[key] for key in (
        "withholdingCents", "localWithholdingCents", "estimatedPaymentsCents", "refundableCreditsCents", "paymentsAdjustmentCents",
    )) for row in rows), IntVal(0))
    tax = totals["totalTaxCents"]
    return dict(stateCount=len(rows), **totals, totalPaymentsCents=payments, netBalanceCents=payments + tax if mutant == "adds_tax" else payments - tax)


def prove_amounts():
    first, second = ({field: Int(f"{prefix}_{field}") for field in AMOUNTS} for prefix in ("summary_a", "summary_b"))
    totals = _summary([first, second])
    reverse = _summary([second, first])
    empty = _summary([])
    prove("apportionment aggregate is order-independent and empty returns are zero", [
        Not(And(*(totals[key] == reverse[key] for key in totals), *(value == 0 for value in empty.values()))),
    ])
    prove("apportionment aggregate conserves payments less liability", [
        totals["netBalanceCents"] + first["totalTaxCents"] + second["totalTaxCents"] != totals["totalPaymentsCents"],
    ])
    expect_counterexample("apportionment aggregate adds liability instead of subtracting it", [
        _summary([first, second], "adds_tax")["netBalanceCents"] != totals["netBalanceCents"],
    ])

    full, exempt, local, calc, no_tax, form, explicit, statutory = Bools("draft_full draft_exempt draft_local draft_calc draft_no_tax draft_form draft_explicit draft_stat")
    source, federal, liability, override, withheld, reported, estimated, refundable = Ints(
        "draft_source draft_federal draft_liability draft_override draft_withheld draft_reported draft_est draft_refundable"
    )
    state = dict(taxableIncomeCents=liability, totalTaxCents=liability, refundableCreditsCents=refundable,
                 withholdingCents=withheld, reportedWithholding=reported, estimatedPaymentsCents=estimated)
    empty_base = dict.fromkeys(("omits", "bars", "module", "otherTax", "otherTaxes"), BoolVal(False))
    for mode in ("cents", "wholeDollar"):
        draft = _draft(full, exempt, local, calc, no_tax, form, explicit, source, federal, state, empty_base,
                       dict(totalTaxCents=override, bars=BoolVal(False)), statutory, mode, IntVal(1), IntVal(2))
        prove(f"apportionment draft precedence and withholding conservation ({mode})", [
            Implies(full, Not(statutory)),
            override != MISSING,
            Not(And(
                Implies(And(exempt, local), And(draft["taxableIncomeCents"] == 0, draft["refundableCreditsCents"] == 0)),
                Implies(exempt, And(draft["ostcEligibleTaxCents"] == 0, draft["ptetCreditEligibleTaxCents"] == 0)),
                Implies(And(statutory, Not(And(exempt, local))), draft["apportionedTaxBeforeCreditsCents"] == override),
                Implies(And(Not(full), source != MISSING, source < 0), draft["ostcIncomeBaseCents"] == 0),
                Implies(And(Not(calc), Not(form)), draft["estimatedPaymentsCents"] == 0),
                draft["withholdingCents"] == If(no_tax, z3_line(reported, mode), withheld),
                draft["totalPaymentsCents"] == draft["withholdingCents"] + draft["estimatedPaymentsCents"] + draft["refundableCreditsCents"],
            )),
        ])


def draft_expected(v):
    entry, state = v["entry"], {key: IntVal(value) for key, value in v["state"].items() if isinstance(value, int)}
    state["reportedWithholding"] = IntVal(v.get("reportedWithholding", 0))
    base_input, rule = v.get("base", {}), v.get("statutory", {})
    base = {key: IntVal(value) for key, value in base_input.items() if type(value) is int}
    base.update({key: BoolVal(base_input.get(key, False)) for key in ("omits", "bars", "otherTax", "otherTaxes")})
    base["module"] = BoolVal(v.get("module", False))
    app = {key: IntVal(value) for key, value in rule.items() if type(value) is int}
    app["bars"] = BoolVal(rule.get("bars", False))
    app["worldwide"] = IntVal(v.get("worldwide", MISSING))
    full = entry["residency"] == "full_year"
    num, den = (IntVal(n) for n in v["ratio"])
    values = _draft(
        BoolVal(full), BoolVal(v.get("exempt", False)), BoolVal(v.get("localExempt", False)),
        BoolVal(v["state"]["status"] == "calculated"), BoolVal(v["state"]["status"] == "no_income_tax"),
        BoolVal(v["state"]["formName"] is not None), BoolVal("apportionmentRatio" in entry),
        IntVal(entry.get("stateSourceIncomeCents", MISSING)), IntVal(v["agi"]), state, base, app,
        BoolVal(not full and "statutory" in v), v["mode"], num, den,
    )
    fp_num, fp_den = (fpToFP(RNE(), ToReal(n), Float64()) for n in (num, den))
    values = concrete_values({**values, "ratioBits": fpToIEEEBV(fpDiv(RNE(), fp_num, fp_den))})
    ratio = struct.unpack(">d", values.pop("ratioBits").to_bytes(8, "big"))[0]
    nc = values.pop("nc")
    return dict(**{key: value for key, value in values.items() if value != MISSING},
                nc=None if nc == MISSING else dict(ncTaxCents=nc), apportionmentRatio=ratio)


def summary_expected(v):
    rows = [{field: IntVal(row.get(field, 0)) for field in AMOUNTS} for row in v["returns"]]
    return concrete_values(_summary(rows))

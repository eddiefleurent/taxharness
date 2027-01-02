"""Presentation decisions and Z3-backed rendering for apportionment replay."""

from z3 import And, Bools, If, IntVal, Ints, Not, Or

from common import concrete_values, expect_counterexample, prove, z3_abs

MISSING = -10**18


def presentation_kind(form, calculated, statutory, tax, payments, balance, full, credit, nc, mutant=None):
    available = And(Or(form, mutant == "ignore_form"), Or(calculated, And(statutory, Or(tax > 0, payments > 0, balance > 0))))
    return If(Not(available), 0, If(And(full, credit == 0), 1, If(nc, 2, If(statutory, 3, If(full, 4, 5)))))


def prove_presentation():
    calculated, statutory, full, nc = Bools("present_calculated present_statutory present_full present_nc")
    tax, payments, balance, credit = Ints("present_tax present_payments present_balance present_credit")
    args = (False, calculated, statutory, tax, payments, balance, full, credit, nc)
    prove("apportionment does not expose statutory payment lines without a form", [presentation_kind(*args) != 0])
    expect_counterexample("apportionment presentation without the form gate", [
        presentation_kind(*args, mutant="ignore_form") != presentation_kind(*args),
    ])


def line(number, label, amount):
    return dict(line=number, label=label, amountCents=amount)


def _credit_lines(code, credit, tax, sources, nc=False):
    if nc:
        return [line("16", f"Credit for income tax paid to other state ({sources})", credit),
                line("17", "Net NC income tax after credits", tax)]
    return [line("Credit", f"Other-state tax credit ({sources})", credit), line("Net Tax", f"Net {code} income tax after credits", tax)]


def presentation(entry, state, statutory, spec, fields, sources, exempt, local_exempt, reciprocity_lines):
    code, residency = entry["state"], entry["residency"]
    credit, tax, balance, payments = (fields[k] for k in ("credit", "tax", "balance", "draftPayments"))
    flags = concrete_values(dict(
        kind=presentation_kind(state["formName"] is not None, state["status"] == "calculated", statutory is not None,
                               IntVal(fields["before"]), IntVal(payments), IntVal(balance), residency == "full_year", IntVal(credit), "nc" in spec),
        refund=IntVal(balance) >= 0, amount=z3_abs(IntVal(balance)), credited=IntVal(credit) > 0,
        exemptBody=And(exempt, Or(local_exempt, not (statutory or {}).get("preservesReciprocityLines", False))),
        custom=And(IntVal(credit) > 0, "custom" in spec, Or(statutory is None, not exempt)),
        unadjustedPayments=IntVal(payments) + state.get("paymentsAdjustmentCents", 0),
    ))
    kind, refund, amount = (flags[k] for k in ("kind", "refund", "amount"))
    form = state["formName"]
    if kind == 0:
        return None, [], MISSING
    if kind == 1:
        return form, state["lines"], MISSING
    if kind == 2:
        kept = statutory["lines"] if statutory is not None else [
            item for item in state["lines"] if item["line"] not in ("18", "20", "27", "28", "29", "30", "31", "32", "33", "34")
        ]
        credits = _credit_lines(code, credit, tax, sources, nc=True) if flags["credited"] else []
        return (statutory or {}).get("formName", form), [
            *kept, *credits, line("20", "NC withholding & estimated payments", payments),
            line("28" if refund else "27", "NC overpayment before optional fund contributions" if refund else "NC amount owed", amount),
        ], MISSING
    cp = [item for item in state["lines"] if item["line"] == "CP"]
    credits = _credit_lines(code, credit, tax, sources) if flags["credited"] else []
    custom = spec.get("custom") if flags["custom"] else None
    local = custom.get("localTaxCents", MISSING) if custom is not None else MISSING
    balance_label = f"{code} {'refund' if refund else 'amount owed'}"
    if kind == 3:
        body = ([line("Taxable", f"{code} taxable income after reciprocity", 0), line("Tax", f"{code} income tax after reciprocity", 0)]
                if flags["exemptBody"] else statutory["lines"])
        extra = [item for item in cp if item["line"] not in {b["line"] for b in body}]
        numbers = statutory["paymentLines"]
        estimated_label = {"CA": "CA estimated tax and other payments", "NY": "NY estimated tax payments and amount paid with Form IT-370"}.get(
            code, f"{code} estimated payments",
        )
        return statutory["formName"], [
            *reciprocity_lines, *(custom["lines"] if custom is not None else [*body, *credits]), *extra,
            line(numbers["withholding"], f"{code} withholding", fields["withholding"]),
            line(numbers["estimated"], estimated_label, state["estimatedPaymentsCents"]),
            line(numbers["refund" if refund else "owed"], balance_label, amount),
        ], local
    payment_lines = [
        line("Payments", f"{code} withholding & estimated payments", flags["unadjustedPayments"]),
        line("Refund" if refund else "Owed", balance_label, amount),
    ]
    if kind == 4:
        if custom is not None:
            body = custom["lines"]
        elif flags["credited"] and "format" in spec:
            body = spec["format"]
        else:
            body = [item for i, item in enumerate(state["lines"])
                    if i < len(state["lines"]) - 2 or item["line"] in ("21", "22", "33", "76")]
            body += credits
        return form, [*body, *payment_lines], local
    form_name = form if form.startswith(code) else f"{code} {form}"
    residency_label = "Part-Year" if residency == "part_year" else "Nonresident"
    ratio_label = f'{fields["ratio"]:.4f}'
    return f"{form_name} ({residency_label})", [
        line("Base", f"Full-year {code} taxable income", state["taxableIncomeCents"]), *reciprocity_lines,
        line("Apportioned", f"Prorated {code} taxable income ({ratio_label})", fields["taxable"]),
        line("Tax", f"Prorated {code} income tax ({ratio_label})", fields["before"]),
        *credits, *cp, *payment_lines,
    ], MISSING

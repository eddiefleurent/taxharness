"""Compose the certified amount and presentation kernels into public return rows."""

from z3 import And, If, IntVal, Or

from common import concrete_values, zmax
from state_apportionment_amounts import MISSING, settle
from state_apportionment_presentation import line, presentation
from state_apportionment_summary_presentation import post_expected, warnings_expected


def warning(code, message):
    return dict(code=code, message=message)


def module_output(entry, spec, available=True):
    code = entry["state"]
    state = dict(code=code, status="calculated", formName=f"{code} FORM", taxableIncomeCents=10_000,
                 totalTaxCents=1000, withholdingCents=100, estimatedPaymentsCents=200, refundCents=0,
                 amountOwedCents=0, warnings=[], lines=[])
    stat = None
    if available:
        state.update(spec.get("state", {}))
        if entry["residency"] != "full_year" and "statutory" in spec:
            stat = dict(formName=f"{code} STAT", taxableIncomeCents=4000, totalTaxCents=600, lines=[],
                        paymentLines=dict(withholding="W", estimated="E", refund="R", owed="O"))
            stat.update(spec["statutory"])
    else:
        state.update(status="no_income_tax" if code == "TX" else "calculated", formName=None, taxableIncomeCents=0,
                     totalTaxCents=0, withholdingCents=0, estimatedPaymentsCents=0)
    return state, stat


def _local_fields(state, statutory, post, custom_local, draft, full, freed, credit):
    stat = statutory or {}
    stat_adj = IntVal(stat.get("paymentsAdjustmentCents", MISSING))
    stat_wh = IntVal(stat.get("localWithholdingCents", MISSING))
    override = IntVal(post.get("localTaxCents", custom_local))
    full_exempt = draft["reciprocal"] and state["code"] != "IN"
    eligible = IntVal(draft.get("ptetCreditEligibleTaxCents", MISSING))
    return dict(
        localTaxCents=If(override != MISSING, override, If(full, state.get("localTaxCents", MISSING),
                         If(full_exempt, 0, stat.get("localTaxCents", MISSING)))),
        localWithholdingCents=If(full, If(stat_adj == MISSING, state.get("localWithholdingCents", MISSING), MISSING),
                                If(And(not full_exempt, stat_wh > 0), stat_wh, MISSING)),
        paymentsAdjustmentCents=If(stat_adj != MISSING, stat_adj, state.get("paymentsAdjustmentCents", 0)),
        ptetEligible=If(eligible != MISSING, zmax(IntVal(0), eligible - credit), MISSING),
        absorbed=zmax(IntVal(0), IntVal(draft["absorbedRefundableCreditsCents"]) - freed),
    )


def finished_row(v, slot, credits, confirmed, post_calls, ptet_warnings=()):
    entry, original, statutory, d, spec = (slot[k] for k in ("entry", "state", "statutory", "draft", "spec"))
    code, residency = entry["state"], entry["residency"]
    credit_ast = sum((IntVal(c["creditCents"]) for c in credits), IntVal(0))
    credit = concrete_values(dict(credit=credit_ast))["credit"]
    post_vector = dict(state=original, residency=residency, credit=credit, eligible=d["ostcEligibleTaxCents"], mode=v["mode"])
    if statutory is not None:
        post_vector["statutory"] = statutory
    if "post" in spec:
        post_vector["adjusted"] = spec["post"]
    adjustment = post_expected(post_vector)
    post = adjustment["result"]
    if adjustment["calls"]:
        post_calls.append([code, credit])
    state, adjusted_stat = post["state"], post.get("statutory")
    statutory = statutory or {}
    payments = IntVal(d["totalPaymentsCents"])
    wh, est, refundable = (IntVal(d[k]) for k in ("withholdingCents", "estimatedPaymentsCents", "refundableCreditsCents"))
    fields = concrete_values(dict(
        **settle(IntVal(d["apportionedTaxBeforeCreditsCents"]), credit_ast, IntVal(post["deltaCents"]), wh,
                 payments - wh - est - refundable, est, refundable, IntVal(d["absorbedRefundableCreditsCents"]),
                 IntVal(statutory.get("paymentsAdjustmentCents", original.get("paymentsAdjustmentCents", 0)))),
        credit=credit_ast, before=IntVal(d["apportionedTaxBeforeCreditsCents"]), taxable=IntVal(d["taxableIncomeCents"]),
        withholding=wh, eligible=IntVal(d["ostcEligibleTaxCents"]) - credit_ast, draftPayments=payments,
    ))
    exclusion = concrete_values(dict(amount=If(d["reciprocal"], v.get("wages", 0) * IntVal(d["fraction"][0]) / d["fraction"][1], 0)))["amount"]
    recip_lines = [line("Reciprocity", f"{code} wages exempt under reciprocity with {', '.join(d['residentCodes'])}", exclusion)] if exclusion > 0 else []
    fields["ratio"] = d["apportionmentRatio"]
    form, lines, local = presentation(entry, state, adjusted_stat, spec, fields, ", ".join(c["otherState"] for c in credits),
                                     d["reciprocal"], d["reciprocal"] and code != "IN", recip_lines)
    locals_ = concrete_values(dict(
        **_local_fields(state, adjusted_stat, post, local, d, residency == "full_year", fields["freed"], credit_ast),
        calculated=And(
            state["status"] == "no_income_tax",
            Or(IntVal(fields["tax"]) > 0, credit_ast > 0, And(form is not None, IntVal(fields["payments"]) > 0)),
        ),
        delta=IntVal(post["deltaCents"]),
    ))
    warning_vector = dict(entry=entry, state=original, credit=credit, credits=credits, eligible=fields["eligible"],
                          withholding=d["withholdingCents"], statutory=statutory.get("warnings", []),
                          ptet=list(ptet_warnings), excluded=statutory.get("excludeResidentWarningCodes", []))
    row = {k: value for k, value in state.items() if k not in (
        "refundableCreditsCents", "absorbedRefundableCreditsCents", "localTaxCents", "localWithholdingCents",
    )}
    row.update(status="calculated" if locals_["calculated"] else state["status"], code=code, residency=residency,
               apportionmentRatio=d["apportionmentRatio"], apportionedTaxBeforeCreditsCents=fields["before"],
               ostcEligibleTaxCents=d["ostcEligibleTaxCents"], otherStateTaxCreditCents=credit, otherStateTaxCredits=credits,
               taxableIncomeCents=fields["taxable"], totalTaxCents=fields["tax"], withholdingCents=d["withholdingCents"],
               estimatedPaymentsCents=d["estimatedPaymentsCents"], refundCents=fields["refund"], amountOwedCents=fields["owed"],
               formName=form, lines=lines, warnings=warnings_expected(warning_vector))
    for key in ("localTaxCents", "localWithholdingCents"):
        if locals_[key] != MISSING:
            row[key] = locals_[key]
    for key, value in (("refundableCreditsCents", fields["refundable"]), ("absorbedRefundableCreditsCents", locals_["absorbed"]),
                       ("preCreditAbsorbedRefundableCreditsCents", d["absorbedRefundableCreditsCents"]),
                       ("localSurtaxOstcAdjustmentCents", locals_["delta"]),
                       ("yonkersOstcAdjustmentCents", locals_["delta"] if code == "NY" else 0)):
        if value > 0:
            row[key] = value
    if locals_["paymentsAdjustmentCents"]:
        row["paymentsAdjustmentCents"] = locals_["paymentsAdjustmentCents"]
    if adjusted_stat is not None and "deductionUsed" in adjusted_stat:
        row["deductionUsed"] = adjusted_stat["deductionUsed"]
    wired_addback = (
        adjusted_stat["ptetAddbackCents"]
        if adjusted_stat is not None and "ptetAddbackCents" in adjusted_stat
        else state.get("ptetAddbackCents", next((r["amountCents"] for r in state["lines"] if r["line"] in ("PTET-ADD", "PTET-OOS-ADD")), 0))
    )
    if wired_addback > 0:
        row["ptetAddbackCents"] = wired_addback
    wired_exclusion = state.get("ptetExclusionCents", next((r["amountCents"] for r in state["lines"] if r["line"] == "PTET-EXCL"), 0))
    if wired_exclusion > 0:
        row["ptetExclusionCents"] = wired_exclusion
    from state_apportionment_ptet import settled_ptet

    return settled_ptet(v, row, locals_, confirmed)

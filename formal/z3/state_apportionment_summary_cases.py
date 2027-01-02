"""Synthetic vectors for direct replay of apportionment summary entry points."""

from common import ROUNDING_MODES
from state_apportionment_summary_presentation import NC_PAYMENT_LINES, OSTC_ESTIMATE, SURTAX, W2_MISMATCH


def _line(name, cents):
    return dict(line=name, label=f"Line {name}", amountCents=cents)


def _credit(code, credit=1, paid=None, reverse=False):
    item = dict(otherState=code, creditCents=credit, reverseCredit=reverse)
    return item if paid is None else dict(item, entityLevelPtetPaidCents=paid)


def _drafts():
    state = dict(status="calculated", formName="State return", taxableIncomeCents=10_625, totalTaxCents=1_675,
                 withholdingCents=421, estimatedPaymentsCents=69)
    base = dict(ostcIncomeBaseCents=18_375, stateIncomeCents=16_789, ostcEligibleTaxCents=696,
                ptetCreditEligibleTaxCents=593, absorbedRefundableCreditsCents=303, nc=415, bars=True, otherTax=True, otherTaxes=True)
    stat = dict(taxableIncomeCents=6_295, totalTaxCents=812, localWithholdingCents=77, refundableCreditsCents=325,
                ostcEligibleTaxCents=519, ostcIncomeBaseCents=7_342, ptetCreditEligibleTaxCents=271, absorbedRefundableCreditsCents=193, bars=True)

    def row(residency="part_year", source=None, explicit=False, values=None, status="calculated", form=True, **options):
        entry = dict(state="CO", residency=residency)
        ratio = [1, 1] if residency == "full_year" else [1, 2]
        if source is not None:
            entry["stateSourceIncomeCents"] = source
        if explicit:
            entry["apportionmentRatio"] = 0.5
        return dict(kind="draft", entry=entry, ratio=ratio, agi=20_599,
                    state=dict(state, **(values or {})) | dict(status=status, formName=state["formName"] if form else None), **options)

    generous = dict(refundableCreditsCents=606, localWithholdingCents=83)
    return [
        row(), row(explicit=True), row(module=True, source=-101), row(source=6321, localExempt=True),
        row(residency="full_year"), row(residency="full_year", values=generous, base=base, module=True),
        row(residency="full_year", base=dict(ostcIncomeBaseCents=0, omits=True, otherTax=True)),
        row(residency="full_year", base=dict(otherTaxes=True), worldwide=0),
        row(residency="full_year", values=generous, exempt=True, localExempt=True, statutory=stat),
        row(residency="nonresident", values=generous, base=base, explicit=True, worldwide=14_599),
        row(base=dict(stateIncomeCents=13_633, otherTax=True, otherTaxes=True)), row(worldwide=22_399, explicit=True),
        row(base=dict(ostcEligibleTaxCents=0, ptetCreditEligibleTaxCents=0), statutory={}),
        row(values=generous, base=base, statutory={}, worldwide=27_983),
        row(values=generous, base=base, statutory=stat, exempt=True),
        row(values=generous, base=base, statutory=stat, exempt=True, localExempt=True),
        row(values=generous, base=base, statutory=stat, source=3771),
        row(statutory=dict(taxableIncomeCents=0, totalTaxCents=0, ostcIncomeBaseCents=0, ostcEligibleTaxCents=0)),
        row(values=generous, base=base, exempt=True),
        row(exempt=True, localExempt=True), row(exempt=True, statutory={}),
        row(status="no_income_tax", form=False, reportedWithholding=191),
        row(status="no_income_tax", reportedWithholding=203), row(status="calculated", form=False),
        row(status="not_calculated", form=False),
    ]


def _summaries():
    first = dict(apportionedTaxBeforeCreditsCents=1200, otherStateTaxCreditCents=200, totalTaxCents=1000,
                 withholdingCents=725, estimatedPaymentsCents=200, localWithholdingCents=40, localTaxCents=95,
                 refundableCreditsCents=300, paymentsAdjustmentCents=-5, refundCents=260, amountOwedCents=0)
    second = dict(apportionedTaxBeforeCreditsCents=300, otherStateTaxCreditCents=0, totalTaxCents=300,
                  withholdingCents=50, estimatedPaymentsCents=0, refundCents=0, amountOwedCents=250)
    return [dict(kind="summary", returns=rows) for rows in ([], [second], [first, second], [second, first])]


def _credits():
    first = _credit("NY", paid=1)
    second = _credit("CA", paid=200)

    def ptet(residency="full_year", state="IA", credits=(first,), elections=None, resident=True, tax_year=2025):
        row = dict(kind="ptet", residency=residency, state=state, inputResident=resident, taxYear=tax_year,
                   elections={"NY": 1} if elections is None else elections)
        return row if credits is None else dict(row, credits=list(credits))

    def post(residency="full_year", credit=45, local=105, stat_local=205, stat=True, adjusted=None):
        state = dict(lines=[_line("state", 2)])
        if local is not None:
            state["localTaxCents"] = local
        row = dict(kind="post", residency=residency, credit=credit, eligible=95, state=state)
        if stat:
            row["statutory"] = dict(lines=[_line("stat", 3)])
            if stat_local is not None:
                row["statutory"]["localTaxCents"] = stat_local
        return row if adjusted is None else dict(row, adjusted=adjusted)

    def custom(credit=1, formatter=True, **fields):
        return dict(kind="custom", residency="part_year", formName="IA 1040", lines=[_line("original", 3)],
                    credits=[first, second], credit=credit, formatter=formatter, result=dict(lines=[_line("custom", 7)], localTaxCents=32), **fields)

    return [
        ptet(), ptet(residency="part_year", state="CO", credits=(first, first, second), elections={"NY": 100, "CA": 250}),
        ptet(residency="nonresident"), ptet(state="UT", elections={"NY": 1000}), ptet(credits=None),
        ptet(credits=()), ptet(credits=(_credit("NY", credit=0, paid=100),), elections={"NY": 100}),
        ptet(credits=(_credit("NY", paid=0),), elections={"NY": 100}),
        ptet(credits=(_credit("NY"),), elections={"NY": 100}),
        ptet(credits=(first,), elections={}), ptet(credits=(first,), elections={"CA": 100}), ptet(resident=False),
        ptet(credits=(first, _credit("CA", credit=0, paid=100), _credit("SC", paid=0)), elections={"NY": 100, "CA": 250, "SC": 250}),
        ptet(state="DC", credits=(_credit("MD"),), elections={"MD": 100}, tax_year=2025),
        ptet(state="DC", credits=(_credit("MD"),), elections={"MD": 100}, tax_year=2026),
        ptet(state="DC", credits=(_credit("MD", credit=0),), elections={"MD": 100}, tax_year=2026),
        post(adjusted=dict(deltaCents=1)), post(adjusted=dict(deltaCents=275)),
        post(adjusted=dict(deltaCents=0, localTaxCents=0)), post(adjusted=dict(deltaCents=-1)),
        post(local=-105, adjusted=dict(deltaCents=0)),
        post(residency="part_year", stat=False, adjusted=dict(deltaCents=30, localTaxCents=8, lines=[])),
        post(residency="part_year", adjusted=dict(deltaCents=5, localTaxCents=8, statutoryLines=[_line("recalc", 8)])),
        post(local=None, stat_local=None, adjusted=dict(deltaCents=1)),
        post(local=None, stat_local=None, adjusted=dict(deltaCents=1, localTaxCents=0)),
        post(residency="nonresident", adjusted=dict(deltaCents=51)), post(credit=0, adjusted=dict(deltaCents=51)),
        post(credit=1, adjusted=dict(deltaCents=51)), post(), post(stat=False),
        custom(), custom(localTax=0), custom(credit=0), custom(credit=4, formatter=False),
    ]


def _presentation():
    general, excluded = "STATE_APPORTIONMENT_INCOMPLETE", "STATE_APPORTIONMENT_INPUTS_DISAGREE"

    def warning(code, where):
        return dict(code=code, message=f"{where} {code}")

    def warn(code="IA", residency="full_year", eligible=8, credit=0, withholding=0, status="calculated", **extra):
        return dict(kind="warnings", entry=dict(state=code, residency=residency), eligible=eligible, credit=credit,
                    withholding=withholding, credits=[_credit("SC"), _credit("VA", reverse=extra.pop("reverse", False))],
                    state=dict(status=status, warnings=[warning(key, "base") for key in (W2_MISMATCH, SURTAX, general, excluded)]),
                    **extra)

    extras = dict(statutory=[warning(SURTAX, "statutory"), warning(excluded, "statutory")], ptet=[warning(SURTAX, "ptet")],
                  excluded=[excluded])
    nc = dict(state=dict(lines=[_line("14", 1000), *(_line(line, 7) for line in sorted(NC_PAYMENT_LINES))]), totalPaymentsCents=218)
    return [
        warn(), warn(residency="nonresident", **extras), warn(residency="part_year", eligible=0, **extras),
        warn(eligible=0, **extras), warn(eligible=1, credit=1, **extras),
        warn(code="TX", eligible=0, status="no_income_tax", withholding=1, **extras),
        warn(code="TX", status="no_income_tax", withholding=0), warn(code="CO", withholding=3, credit=1, reverse=True),
        warn(code="IN", credit=1, ptet=[warning(OSTC_ESTIMATE, "ptet")]),
        warn(code="IN", credit=0, ptet=[warning(OSTC_ESTIMATE, "ptet")]),
        warn(code="IN", credit=1, statutory=[warning(OSTC_ESTIMATE, "statutory")]),
        dict(kind="warnings", entry=dict(state="IN", residency="full_year"), eligible=8, credit=1, withholding=0,
             credits=[_credit("CA")], state=dict(status="calculated", warnings=[warning(OSTC_ESTIMATE, "base")])),
        dict(kind="warnings", entry=dict(state="IN", residency="full_year"), eligible=8, credit=1, withholding=0,
             credits=[_credit("CA")], state=dict(status="calculated", warnings=[warning(OSTC_ESTIMATE, "base")]),
             excluded=[OSTC_ESTIMATE]),
        *(dict(kind="nc", row=row, credit=credit, credits=[_credit("SC"), _credit("VA")], tax=130, balance=balance)
          for row, credit, balance in (
              (nc, 0, 0), (nc, 1, -12), (nc, 10, 1),
              (dict(nc, statutory=dict(lines=[_line("20", 9), _line("15", 8)])), 0, 25),
              (dict(nc, statutory=dict(lines=[])), 0, 0),
          )),
    ]


def cases():
    return [dict(mode=mode, **row) for mode in ROUNDING_MODES for row in (*_drafts(), *_summaries(), *_credits(), *_presentation())]

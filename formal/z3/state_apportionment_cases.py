"""Independent resolver inputs for the apportionment orchestration proof."""

from common import ROUNDING_MODES
from state_apportionment_presentation import line
from state_apportionment_summary_presentation import SURTAX


def _entry(code, residency="full_year", ratio=None, **fields):
    return dict(state=code, residency=residency, **fields, **({"apportionmentRatio": ratio} if ratio is not None else {}))


def _credit(code, paid=300, entity=None):
    return dict(otherState=code, doubleTaxedIncomeCents=100_000, actualOtherStateTaxPaidCents=paid,
                **({"entityLevelPtetPaidCents": entity} if entity is not None else {}))


def _case(name, entries, modules, primary="none", **fields):
    return dict(id=name, entries=entries, modules=modules, primary=primary, agi=100_000, **fields)


def _ordinary():
    dup = dict(code="STATE_APPORTIONMENT_ESTIMATE", message="Duplicate resolver advisory")
    nc = dict(ncTaxCents=88, ncTaxableIncomeCents=99, refundOrOwedCents=77, ncUseTaxCents=12)
    return [
        _case("federal-only", [], {}),
        _case("no-admissions", [_entry("CO", "nonresident")], {"CO": {}}),
        _case("missing-resolver", [_entry("TX")], {}, primary="TX"),
        _case("eligibility-order", [
            _entry("CO", "part_year", 0.5, startDate="2025-09-01", endDate="2025-06-01"),
            _entry("IA", "part_year", 0.75), _entry("UT", "nonresident"), _entry("NE", "nonresident", 0.5),
        ], {"CO": {}, "IA": {}, "UT": {}, "NE": dict(state=dict(status="coming_soon"))}, primary="CO"),
        _case("source-conflict", [_entry("CO", "part_year", 0.5, stateSourceIncomeCents=27_000)], {"CO": {}}),
        _case("source-only", [_entry("CO", "part_year", stateSourceIncomeCents=60_000)], {"CO": {"worldwide": 120_000}}),
        _case("bare-form", [_entry("CO", "nonresident", 0.5)],
              {"CO": dict(state=dict(formName="Form 104", withholdingCents=300, paymentsAdjustmentCents=37,
                                     lines=[line("CP", "Community property", 1)]))}),
        _case("primary-and-dedup", [_entry("CO"), _entry("UT")],
              {code: dict(state=dict(warnings=[dup], localTaxCents=155, localWithholdingCents=85,
                                     refundableCreditsCents=27, paymentsAdjustmentCents=-15,
                                     lines=[line("CP", "Community property", 1)]),
                          base=dict(absorbedRefundableCreditsCents=101)) for code in ("CO", "UT")}, primary="UT"),
        _case("nc-nonresident", [_entry("NC", "nonresident", 0.5)],
              {"NC": dict(nc=nc, statutory=dict(formName="NC Statutory", localWithholdingCents=5, deductionUsed="itemized"))}),
        _case("nc-full", [_entry("NC")], {"NC": dict(nc=nc, state=dict(withholdingCents=2000))}, primary="NC"),
        _case("nc-generic", [_entry("NC", "nonresident", 0.5)], {"NC": dict(nc=nc)}),
        _case("statutory-cp", [_entry("NY", "part_year", 0.5)],
              {"NY": dict(statutory=dict(lines=[line("CP", "Statutory CP", 51)], localTaxCents=125, localWithholdingCents=34,
                                         paymentsAdjustmentCents=-41),
                          state=dict(withholdingCents=900, lines=[line("CP", "Base CP", 2), line("99", "Ignored", 3)]))}),
        _case("no-tax-estimated", [_entry("TX", "nonresident", 0.5)],
              {"TX": dict(state=dict(status="no_income_tax", formName=None, taxableIncomeCents=0, totalTaxCents=0))},
              input=dict(stateEstimatedPaymentsCents={"TX": 1})),
        *(_case("one-cent-" + label, [_entry("TX", "nonresident", 0.5)],
                {"TX": dict(statutory=dict(totalTaxCents=tax, localWithholdingCents=local),
                            state=dict(status="no_income_tax", totalTaxCents=0, estimatedPaymentsCents=0, paymentsAdjustmentCents=adj))},
                input=dict(w2s=[dict(id="w", owner="primary", employer="Fixture", state="TX", box1WagesCents=100_000,
                                     box2FedWithheldCents=0, box17StateWithheldCents=paid)]) if paid else {})
          for label, tax, paid, local, adj in (("tax", 1, 0, 0, 0), ("payment", 0, 1, 0, -1), ("balance", 0, 0, 0, 1),
                                                ("local", 0, 0, 1, 0), ("settled", 1, 1, 0, 0))),
        _case("one-cent-fields", [_entry("CO")], {"CO": dict(base=dict(absorbedRefundableCreditsCents=1),
              state=dict(refundableCreditsCents=1, lines=[line("PTET-ADD", "Add-back", 1), line("PTET-EXCL", "Exclusion", 1)]))}),
        _case("statutory-ptet-override", [_entry("CO", "part_year", 0.5)],
              {"CO": dict(statutory=dict(ptetAddbackCents=250), state=dict(lines=[line("PTET-ADD", "Add-back", 500)]))}),
        _case("statutory-ptet-zero", [_entry("CO", "part_year", 0.5)],
              {"CO": dict(statutory=dict(ptetAddbackCents=0), state=dict(ptetAddbackCents=500))}),
        _case("warning-pairs", [_entry("CO", "nonresident", 0.5)], {"CO": dict(state=dict(warnings=[dup]))}),
        _case("statutory-no-tax-form", [_entry("TX", "nonresident", 0.5)],
              {"TX": dict(statutory=dict(totalTaxCents=0), state=dict(status="no_income_tax", totalTaxCents=0))}),
        _case("statutory-no-tax-empty", [_entry("TX", "nonresident", 0.5)],
              {"TX": dict(statutory=dict(totalTaxCents=0), state=dict(status="no_income_tax", totalTaxCents=0, estimatedPaymentsCents=0))}),
        _case("statutory-no-tax-positive", [_entry("TX", "nonresident", 0.5)],
              {"TX": dict(statutory=dict(totalTaxCents=600), state=dict(status="no_income_tax", totalTaxCents=0, estimatedPaymentsCents=0))}),
        _case("statutory-no-tax-credit-zeroes-tax",
              [_entry("TX", "part_year", 0.5, otherStateCredits=[_credit("CO", paid=1)]), _entry("CO", "nonresident", 0.5)],
              {"TX": dict(statutory=dict(totalTaxCents=1, ostcIncomeBaseCents=100_000),
                          state=dict(status="no_income_tax", totalTaxCents=0, estimatedPaymentsCents=0)), "CO": {}}),
        *(_case(f"reciprocal-{home}-{work}-{keeps}", [_entry(home), _entry(work, "nonresident", 0.5)],
                {home: {}, work: dict(statutory=dict(preservesReciprocityLines=keeps, localTaxCents=244,
                                                     localWithholdingCents=29, lines=[line("10", "Statutory body", 99)]))},
                primary=home, wages=100_000) for home, work, keeps in (("IA", "IL", False), ("MI", "IN", False), ("MI", "IN", True))),
    ]


def _with_credits():
    entries = [_entry("NY", otherStateCredits=[_credit("CO")]), _entry("CO", "nonresident", 0.5)]
    base_lines = [line("4", "Keep in body", 20), line("98", "Discard unlisted at tail", 10), line("99", "Discard", 30)]
    one_credit = [_entry("NY", otherStateCredits=[_credit("CO", paid=1)]), entries[1]]
    ia_credit = [_entry("IA", otherStateCredits=[_credit("CO", paid=1000)]), entries[1]]
    return [
        _case("full-year-credit", entries, {"NY": dict(state=dict(lines=base_lines, paymentsAdjustmentCents=44)), "CO": {}}, primary="NY"),
        _case("custom", entries, {"NY": dict(custom=dict(lines=[line("C", "Custom presentation", 55)], localTaxCents=36),
                                            state=dict(localTaxCents=37)), "CO": {}}, primary="NY"),
        _case("formatter", entries, {"NY": dict(format=[line("F", "Formatter output", 1)]), "CO": {}}, primary="NY"),
        _case("one-cent-formatter", one_credit, {"NY": dict(post=dict(deltaCents=1), format=[line("F", "Formatter output", 1)]),
                                               "CO": {}}, primary="NY"),
        _case("one-cent-credit-lines", one_credit, {"NY": {}, "CO": {}}, primary="NY"),
        _case("ia-no-remaining-tax", ia_credit, {"IA": dict(state=dict(warnings=[dict(code=SURTAX, message="Surtax review")])),
                                               "CO": {}}, primary="IA"),
        _case("explicit-zero-local-withholding", [_entry("CO", "nonresident", 0.5)],
              {"CO": dict(statutory=dict(localWithholdingCents=0))}),
        _case("ptet-credit-eligibility-floor", [_entry("UT", otherStateCredits=[_credit("CO")]), entries[1]],
              {"UT": dict(base=dict(ptetCreditEligibleTaxCents=200)), "CO": {}}, primary="UT",
              input=dict(k1s=[dict(id="fixture-k1", entityName="Test partnership", entityType="P",
                                   ptetElections=[dict(state="UT", entityPtetPaidCents=400, ownerCreditCents=1500)])])),
        _case("freed", entries, {"NY": dict(post=dict(deltaCents=900, localTaxCents=21, lines=base_lines),
                                           base=dict(absorbedRefundableCreditsCents=130),
                                           state=dict(refundableCreditsCents=100, withholdingCents=100)), "CO": {}}, primary="NY"),
        _case("statutory-credit", [_entry("IA", "part_year", 0.5, otherStateCredits=[_credit("CO")]), entries[1]],
              {"IA": dict(statutory=dict(localTaxCents=200, localWithholdingCents=25, ostcIncomeBaseCents=100_000),
                          custom=dict(lines=[line("C", "Statutory custom", 29)], localTaxCents=37),
                          post=dict(deltaCents=100, statutoryLines=[line("D", "Adjusted statutory", 99)])),
               "CO": {}}, primary="IA"),
        _case("statutory-post-lines", [_entry("IA", "part_year", 0.5, otherStateCredits=[_credit("CO")]), entries[1]],
              {"IA": dict(statutory=dict(localWithholdingCents=1, ostcIncomeBaseCents=100_000),
                          post=dict(deltaCents=100, statutoryLines=[line("D", "Adjusted statutory", 99)])), "CO": {}}, primary="IA"),
        _case("wage-only-movers", [_entry("CO", "part_year", stateSourceIncomeCents=50_000),
                                  _entry("UT", "part_year", stateSourceIncomeCents=50_000)],
              {code: dict(worldwide=80_000) for code in ("CO", "UT")}, wages=100_000,
              input=dict(w2s=[dict(id=code, owner="primary", employer="Fixture", state=code, box1WagesCents=50_000,
                                   box2FedWithheldCents=0, box17StateWithheldCents=0) for code in ("CO", "UT")])),
        *(_case(f"in-ca-flat-{label}",
                [_entry("IN"), _entry("CA", "nonresident", stateSourceIncomeCents=50_000)],
                {"IN": dict(state=dict(taxableIncomeCents=100_000, totalTaxCents=5_000)),
                 "CA": dict(state=dict(totalTaxCents=4_000))},
                primary="IN", hsaDeduction=hsa)
          for label, hsa in (("direct", 0), ("hsa-fallback", 20_000), ("hsa-rounding", 40))),
    ]


def _ptet():
    sources = [_entry("CO", "nonresident", 0.5), _entry("SC", "nonresident", 0.5)]
    replacement = [dict(_credit("CO", paid=900, entity=100), doubleTaxedIncomeCents=100),
                   dict(_credit("SC", entity=200), doubleTaxedIncomeCents=100_000_000)]

    def passes(name, options, credit_items, resident=None):
        entries = [resident or _entry("IA", otherStateCredits=credit_items), *(source for source in sources if source["state"] in {item["otherState"] for item in credit_items})]
        return _case(name, entries, {"IA": dict(passes=options), "CO": {}, "SC": {}}, primary="CO", ptet=True,
                     input=dict(partYearStates=entries))

    rollback = passes("rolled-back", [{}, dict(base=dict(barsOtherStateCredit=True), state=dict(totalTaxCents=1900))],
                      [_credit("CO", entity=100)])
    repeated = dict(rollback, id="rollback-repeated-entry", entries=[*rollback["entries"], _entry("IA", "nonresident", 0.5)])
    return [
        passes("confirmed", [{}, dict(state=dict(totalTaxCents=1100, ptetAddbackCents=100))], [_credit("CO", entity=100)]),
        passes("ratio-fallback", [dict(sourced=75_000), dict(state=dict(totalTaxCents=1100, ptetAddbackCents=100))],
               [_credit("CO", entity=100)], _entry("IA", "part_year", otherStateCredits=[_credit("CO", entity=100)])),
        rollback, repeated,
        passes("shrunk", [{}, dict(state=dict(totalTaxCents=400)), dict(state=dict(totalTaxCents=1500, ptetAddbackCents=100))],
               [_credit("CO", entity=100), _credit("SC", entity=200)]),
        passes("replaced-source", [dict(base=dict(ostcIncomeBaseCents=100)),
                                   dict(base=dict(ostcIncomeBaseCents=100_000_000), state=dict(totalTaxCents=400)),
                                   dict(state=dict(totalTaxCents=1500, ptetAddbackCents=200))],
               replacement),
        _case("limited-ptet", [_entry("UT")],
              {"UT": dict(base=dict(ptetCreditEligibleTaxCents=1600, absorbedRefundableCreditsCents=300),
                          state=dict(ptetAddbackCents=400))}, primary="UT",
              input=dict(k1s=[dict(id="fixture-k1", entityName="Test partnership", entityType="P",
                                   ptetElections=[dict(state="UT", entityPtetPaidCents=400, ownerCreditCents=1500)])])),
    ]


def cases():
    return [dict(mode=mode, **row) for mode in ROUNDING_MODES for row in (*_ordinary(), *_with_credits(), *_ptet())]

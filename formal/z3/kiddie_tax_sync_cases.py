"""Certified replay rows for Form 8615 applicability, line, preferential-gain, and return-adapter behavior."""

from __future__ import annotations

from common import ROUNDING_MODES

PARENT = {"parentTaxableIncomeCents": 20_000_050, "parentFilingStatus": "mfj"}
CHILD = {"childSubjectToKiddieTax": True, **PARENT}
GAINS = {"qualifiedDividendsCents": 100_050, "netCapitalGainCents": 500_000, "rate28GainCents": 150_050, "unrecapturedSection1250GainCents": 120_000}


def _form(entry: dict, mode: str, status: str = "single", year: int = 2025, standard: int | None = None, **changes) -> dict:
    args = {
        "input": entry, "totalIncomeCents": 2_000_050, "earnedIncomeCents": 300_000, "taxableIncomeCents": 1_500_050, "childQualifiedDividendsAndLtcgCents": 0,
        "childRegularTaxCents": 100_000, "useItemized": False, **changes,
    }
    return {"kind": "form", "args": args, "mode": mode, "status": status, "taxYear": year, **({"standardDeduction": standard} if standard else {})}


def _applicability_rows() -> list[dict]:
    rows = [
        _form({**PARENT, "childAgeAtYearEnd": age, **support, **student, **alive}, "cents")
        for age in (17, 18, 19, 23, 24) for support in ({}, {"earnedIncomeNotMoreThanHalfSupport": True}, {"earnedIncomeNotMoreThanHalfSupport": False})
        for student in ({}, {"childFullTimeStudent": True}) for alive in ({}, {"atLeastOneParentAliveAtYearEnd": False})
    ]
    rows += [_form({**PARENT, "childAgeAtYearEnd": 17, "atLeastOneParentAliveAtYearEnd": True}, "cents"), _form(PARENT, "cents"), _form({**CHILD, "childSubjectToKiddieTax": False, "childAgeAtYearEnd": 10}, "cents")]
    rows += [_form(CHILD, "cents", "mfj", qualifyingSurvivingSpouse=flag) for flag in (True, False)] + [_form(CHILD, "cents", status) for status in ("mfj", "mfs", "hoh")]
    rows += [_form({"childSubjectToKiddieTax": True, "unearnedIncomeCents": 100}, "cents", year=year) for year in (2022, 2023, 2024, 2025, 2026)]
    return rows


def _line_rows(mode: str) -> list[dict]:
    rows = [_form({**CHILD, "unearnedIncomeCents": cents}, mode) for cents in (269_900, 270_000, 270_100, 1_770_000, 1_770_100, 9_000_000)]
    rows += [_form(CHILD, mode, taxableIncomeCents=cents, childRegularTaxCents=0) for cents in (-100, 0, 100, 1_429_900, 1_430_050, 1_430_100, 9_000_000)]
    rows += [_form({**CHILD, "earnedIncomeCents": 77_050}, mode), _form(CHILD, mode, earnedIncomeCents=-500_000), _form(CHILD, mode, totalIncomeCents=100_000)]
    rows += [_form(CHILD, mode, earlyWithdrawalPenaltyCents=cents) for cents in (-50_000, 0, 50_050)]
    rows += [_form({**CHILD, "itemizedDeductionsDirectlyConnectedCents": cents}, mode, useItemized=itemized) for cents in (100_000, 135_000, 135_100, 200_050) for itemized in (True, False)] + [_form(CHILD, mode, useItemized=True)]
    for missing in ("parentTaxableIncomeCents", "parentFilingStatus"):
        partial = {key: value for key, value in CHILD.items() if key != missing}
        rows += [_form({**partial, "otherChildrenNetUnearnedIncomeCents": 200_000, "parentRate28GainCents": 100}, mode), _form({**partial, "unearnedIncomeCents": 100}, mode)]
    sibling = {**CHILD, "otherChildrenNetUnearnedIncomeCents": 700_050}
    rows += [_form(sibling, mode), _form({**sibling, "otherChildrenPreferentialIncome": GAINS}, mode), _form({**sibling, "otherChildrenPreferentialIncome": {}}, mode), _form({**sibling, "unearnedIncomeCents": 100}, mode)]
    rows += [_form({**sibling, "otherChildrenNetUnearnedIncomeCents": 100}, mode), _form({**sibling, "otherChildrenNetUnearnedIncomeCents": 0}, mode)]
    rows += [_form(CHILD, mode, childRegularTaxCents=cents) for cents in (0, 900_000)] + [_form({**CHILD, "parentTaxableIncomeCents": cents, "parentFilingStatus": status}, mode, status, 2026) for cents in (0, 90_000_000) for status in ("single", "mfs")]
    return rows


def _gain_rows(mode: str) -> list[dict]:
    rows = []
    parents = (
        {}, {"parentQualifiedDividendsAndLtcgCents": 900_050}, {"parentQualifiedDividendsAndLtcgCents": 90_000_000}, {"parentRate28GainCents": 400_050}, {"parentUnrecapturedSection1250GainCents": 300_050},
        {"parentQualifiedDividendsAndLtcgCents": 900_050, "parentRate28GainCents": 400_050, "parentUnrecapturedSection1250GainCents": 300_050},
        {"parentQualifiedDividendsAndLtcgCents": 900_050, "parentRate28GainCents": 700_050, "parentUnrecapturedSection1250GainCents": 600_050},
        {"parentTaxableIncomeCents": 500_050, "parentQualifiedDividendsAndLtcgCents": 900_050, "parentRate28GainCents": 300_050, "parentUnrecapturedSection1250GainCents": 600_050},
        {"parentQualifiedDividendsAndLtcgCents": 100_000, "parentRate28GainCents": 100_000}, {"parentQualifiedDividendsAndLtcgCents": 100_000, "parentUnrecapturedSection1250GainCents": 100},
        {"parentQualifiedDividendsAndLtcgCents": 100_000, "parentRate28GainCents": 100},
    )
    children = (
        {}, {"childQualifiedDividendsAndLtcgCents": 800_050}, {"childQualifiedDividendsAndLtcgCents": 800_050, "childQualifiedDividendsCents": 300_050},
        {"childQualifiedDividendsAndLtcgCents": 800_050, "childNetCapitalGainCents": 500_000, "childQualifiedDividendsCents": 300_050, "rate28GainCents": 200_050, "unrecapturedSection1250GainCents": 150_050},
        {"childQualifiedDividendsAndLtcgCents": 800_050, "childNetCapitalGainCents": 500_000, "childQualifiedDividendsCents": 300_050, "rate28GainCents": 900_050},
        {"childQualifiedDividendsAndLtcgCents": 800_050, "childNetCapitalGainCents": 500_000, "childQualifiedDividendsCents": 300_050, "unrecapturedSection1250GainCents": 900_050},
        {"childQualifiedDividendsAndLtcgCents": 400_000, "childNetCapitalGainCents": 400_000}, {"childQualifiedDividendsAndLtcgCents": 0, "childNetCapitalGainCents": 1, "childQualifiedDividendsCents": 0, "rate28GainCents": 1},
        {"childQualifiedDividendsAndLtcgCents": 1_600_000, "childNetCapitalGainCents": 1_600_000, "childQualifiedDividendsCents": 0, "rate28GainCents": 1, "unrecapturedSection1250GainCents": 1},
    )
    for parent in parents:
        for child in children:
            rows.append(_form({**CHILD, "parentTaxableIncomeCents": 9_800_050, "otherChildrenNetUnearnedIncomeCents": 700_050, "otherChildrenPreferentialIncome": GAINS, **parent}, mode, **child))
    split = children[3]
    rows += [_form(CHILD, mode, taxableIncomeCents=taxable, **split, **extra) for taxable in (400_000, 900_000, 1_200_050) for extra in ({}, {"childAgiCents": 1_800_050}, {"childWorksheet3DeductionCents": 600_050}, {"useItemized": True})]
    rows += [_form(CHILD, mode, "single", 2025, 700_000, taxableIncomeCents=900_000, **split), _form(CHILD, mode, taxableIncomeCents=900_000, totalIncomeCents=-100, **split)]
    rows += [_form({**CHILD, "unearnedIncomeCents": 100, "parentRate28GainCents": 100}, mode, **split)]
    return rows


def _return_rows(mode: str) -> list[dict]:
    base = {
        "kind": "return", "input": CHILD, "sources": {"scheduleCNetProfitCents": 0}, "adj": {"totalIncomeCents": 3_000_050}, "ded": {"useItemized": False, "netCapitalGainCents": 0},
        "wages": 200_000, "taxable": 1_400_050, "incomeTax": 90_000, "mode": mode, "status": "single", "taxYear": 2025,
    }
    gains = {"useItemized": False, "netCapitalGainCents": 900_050, "rate28GainCents": 200_050, "unrecapturedSection1250GainCents": 100_050}
    direct = {**CHILD, "itemizedDeductionsDirectlyConnectedCents": 180_050}
    itemized = {**gains, "useItemized": True}
    changes = [
        {"input": None}, {}, {"sources": {"scheduleCNetProfitCents": 150_050, "scheduleFNetProfitCents": 70_050}}, {"sources": {"scheduleCNetProfitCents": -150_050, "scheduleFNetProfitCents": -70_050}},
        {"sources": {"scheduleCNetProfitCents": -150_050, "scheduleFNetProfitCents": 70_050}}, {"sources": {"scheduleCNetProfitCents": 150_050, "scheduleFNetProfitCents": -70_050}},
        *[{"sources": {"scheduleCNetProfitCents": cents, "scheduleFNetProfitCents": cents}} for cents in (-1, 1)], {"adj": {"totalIncomeCents": 3_000_050, "nolCarryforward": {"schedule1Line8aCents": -500_050}}},
        *[{"sources": {"scheduleCNetProfitCents": -400_050, "scheduleFNetProfitCents": -99_950}, "adj": {"totalIncomeCents": 2_000_050, "form461": {"schedule1Line8pCents": cents}}} for cents in (0, 187_000, 500_000, 600_000)],
        {"wages": -100_000}, {"wages": -100_000, "input": {**CHILD, "earnedIncomeCents": 55_050}}, {"wages": 1}, {"wages": 0, "sources": {"scheduleCNetProfitCents": 0}}, {"ded": gains}, {"ded": {**gains, "deductionCents": 800_050}},
        {"ded": {**gains, "netCapitalGainCents": -100}}, {"ded": {**gains, "scheduleDLine10Cents": 300_050}}, {"ded": itemized}, {"ded": itemized, "input": direct}, {"ded": gains, "input": direct},
        {"ded": {**itemized, "deductionCents": 800_050}, "input": direct}, {"ded": {**itemized, "deductionCents": 800_050, "scheduleA": {"itemizedDeductionsCents": 950_050}}, "input": direct},
        {"ded": {**itemized, "deductionCents": 100_050}, "input": direct}, {"adj": {"totalIncomeCents": 3_000_050, "agiCents": 2_200_050, "earlyWithdrawalPenaltyCents": 40_050}, "ded": gains},
        {"status": "mfj", "survivingSpouse": True}, {"status": "mfj"}, {"status": "mfj", "survivingSpouse": False}, {"taxYear": 2026, "status": "hoh", "ded": gains},
        {"ded": {"useItemized": False, "netCapitalGainCents": 900_050}}, {"ded": {"useItemized": False, "netCapitalGainCents": 1}, "sources": {"scheduleCNetProfitCents": 0, "qualifiedDividendsCents": 1}},
    ]
    changes += [{"ded": gains, "sources": {"scheduleCNetProfitCents": 0, "qualifiedDividendsCents": cents}} for cents in (-100, 0, 300_050, 2_000_000)]
    return [{**base, **change, "taxable": taxable} for change in changes for taxable in (1_400_050, 2_900_050)]


def _one_cent_rows() -> list[dict]:
    """Boundary rows where a single cent changes a line, swept across amounts so that rate rounding exposes it."""
    rich = {**CHILD, "parentTaxableIncomeCents": 60_000_000}
    gain_only = {"childQualifiedDividendsAndLtcgCents": 700_050, "childQualifiedDividendsCents": 0, "childNetCapitalGainCents": 700_050}
    exact = {"totalIncomeCents": 3_000_050, "taxableIncomeCents": 750_000, "childAgiCents": 700_050, **gain_only}
    rows = [
        _form(CHILD, "cents", useItemized=True, **exact), _form(CHILD, "cents", taxableIncomeCents=1), _form({**CHILD, "otherChildrenNetUnearnedIncomeCents": 1}, "cents"),
        _form(CHILD, "cents", childQualifiedDividendsAndLtcgCents=400_000, childQualifiedDividendsCents=400_000), *[_form({**CHILD, key: 1}, "cents") for key in ("parentRate28GainCents", "parentUnrecapturedSection1250GainCents")],
        _form({**CHILD, "unearnedIncomeCents": 3_000_050}, "cents", **{key: value for key, value in exact.items() if key != "childAgiCents"} | {"totalIncomeCents": -100}),
    ]
    whole_return = {**_return_rows("cents")[0], "adj": {"totalIncomeCents": 3_000_050, "agiCents": 800_050}, "sources": {"scheduleCNetProfitCents": 0, "qualifiedDividendsCents": 0}, "taxable": 750_000, "wages": 0}
    itemized = {"useItemized": True, "netCapitalGainCents": 800_050, "deductionCents": 100_000}
    rows += [{**whole_return, "input": entry, "ded": itemized} for entry in (CHILD, {**CHILD, "itemizedDeductionsDirectlyConnectedCents": 180_050})]
    near_edge = {**_return_rows("wholeDollar")[0], "input": rich, "taxable": 4_843_000}
    rows += [{**near_edge, "ded": {"useItemized": False, "netCapitalGainCents": cents}} for cents in (4_100, 4_200, 4_300)]
    for extra in range(20):
        gains = {"childQualifiedDividendsAndLtcgCents": 900_050 + extra, "childQualifiedDividendsCents": 0, "childNetCapitalGainCents": 900_050 + extra}
        preferential = {**rich, "parentQualifiedDividendsAndLtcgCents": 900_050 + extra}
        one = {"childQualifiedDividendsAndLtcgCents": 1, "childQualifiedDividendsCents": 0, "childNetCapitalGainCents": 1, "rate28GainCents": 1}
        wealthy = {"totalIncomeCents": 62_000_000, "earnedIncomeCents": 55_000_000, "taxableIncomeCents": 60_000_000, "childRegularTaxCents": 0}
        rows += [{**_return_rows(mode)[0], "input": rich, "ded": {"useItemized": False, "netCapitalGainCents": 900_050 + extra}, "taxable": 2_900_050} for mode in ROUNDING_MODES]
        rows += [_form(rich, "cents", **gains, **{key: 1}) for key in ("rate28GainCents", "unrecapturedSection1250GainCents")]
        rows += [_form({**preferential, key: 400_000}, "cents") for key in ("parentRate28GainCents", "parentUnrecapturedSection1250GainCents")]
        rows += [_form({**preferential, "parentRate28GainCents": rate_28, "parentUnrecapturedSection1250GainCents": 600_050}, "cents") for rate_28 in (700_050, 2_000_000)]
        rows += [_form({**preferential, "unearnedIncomeCents": unearned}, "cents", taxableIncomeCents=taxable, **one) for unearned, taxable in ((500_000, 1_500_050), (3_000_050, 9_000_000))]
        rows += [_form(rich, "cents", **wealthy, **{key: cents + 4_000_000 + 26 * extra if cents else 0 for key, cents in gains.items()}, **special) for special in ({}, {"rate28GainCents": 100_000}, {"unrecapturedSection1250GainCents": 100_000})]
        rows.append(_form({**rich, "parentTaxableIncomeCents": 60_000_000 + extra}, "cents", taxableIncomeCents=1, childRegularTaxCents=0))
    return rows


def kiddie_tax_sync_cases() -> list[dict]:
    rows = [*_applicability_rows(), *_one_cent_rows()]
    for mode in ROUNDING_MODES:
        rows += [*_line_rows(mode), *_gain_rows(mode), *_return_rows(mode)]
    return rows

"""Independent state payment, FICA and municipal disclosure cases."""

from fractions import Fraction

import state_brackets
import state_muni_interest
from state_ostc_model import floor0, least, line, times


def bracket_cases():
    rows = state_brackets.cases()
    for income in (-1, 1, 100):
        rows.append(dict(mode="cents", income=income, e1=100, e2=200, r1=499999 if income == 1 else 500000,
                         r2=750000, r3=900000, b1=0, b2=60, b3=140, scaleNum=3, scaleDen=2))
    for mode in ("cents", "wholeDollar"):
        for tax, credit, paid, estimated, extras in [
            (0, 0, 0, 0, {}), (3000, 1, 100, 1, dict(named=True, local=1, added=1, applied=1, eligible=0, ptet=0)),
            (101, 102, 20, 150, dict(named=True, local=155, added=65, applied=50, eligible=200, ptet=90, absorbed=33)),
            (900, 1500, 502, 100, dict(eligible=330, applied=111, local=110)),
            (1, 0, 0, 0, dict(absorbed=1)), (3000, 0, 200, 0, dict(named=True)),
        ]:
            rows.append(dict(kind="payment", mode=mode, tax=tax, credit=credit, paid=paid, estimated=estimated, **extras))
        for status, age, gain, combined, tax, credit in [
            ("mfj", 65, 33, 44, 100, 256), ("single", 64, -25, 100, -1, -1), ("mfs", 40, 40, 5, 500, 250),
        ]:
            rows.append(dict(kind="facts", mode=mode, status=status, age=age, gain=gain, combined=combined, tax=tax, credit=credit))
        for ss, med, box3, box5, cap in [(0, 0, 0, None, None), (1, 1, 1, 2, None), (0, 0, 1, 0, None), (1, 1, 5000000, 5000000, None),
                                         (100, 200, 500, 600, 10_000), (0, 0, 22_000_000, 22_000_000, None),
                                         (0, 0, 3_150_000, 8_000_000, 120_000)]:
            rows.append(dict(kind="fica", mode=mode, ss=ss, med=med, box3=box3, box5=box5, cap=cap))
    return rows


def payment(row):
    def amount(key):
        return floor0(line(row.get(key, 0), row["mode"]))
    tax, credit, paid, estimated, local, added, applied = map(amount, ("tax", "credit", "paid", "estimated", "local", "added", "applied"))
    eligible = amount("eligible") if "eligible" in row else tax
    absorbed = amount("absorbed") + least(tax, credit)
    balance = paid+estimated+local+added+credit-tax
    named = row.get("named", False)
    label = "Oregon" if named else "State"
    lines = [["W" if named else "wh", label+" withholding", paid]]
    if estimated:
        lines.append(["est", label+" estimated payments", estimated])
    code = ("R" if named else "refund") if balance >= 0 else ("D" if named else "owed")
    lines.append([code, ("Oregon" if named else "State-only")+(" refund" if balance >= 0 else " amount owed"), abs(balance)])
    warnings = ["STATE_W2_STATE_MISMATCH"] if row["paid"] else []
    if named:
        warnings.insert(0, "STATE_PTET_REVIEW")
    state = dict(totalTaxCents=floor0(tax-credit), withholdingCents=paid, estimatedPaymentsCents=estimated,
                 refundCents=floor0(balance), amountOwedCents=floor0(-balance), lines=lines, warnings=warnings)
    out = dict(state=state, ostcEligibleTaxCents=eligible, postApportionmentCreditCents=0)
    if local:
        state["localWithholdingCents"] = local
    if "local" in row:
        state["localTaxCents"] = local
    if absorbed:
        state["absorbedRefundableCreditsCents"] = out["absorbedRefundableCreditsCents"] = absorbed
        out["ptetCreditEligibleTaxCents"] = eligible
    if "ptet" in row:
        out["ptetCreditEligibleTaxCents"] = amount("ptet")
    if credit > tax:
        state["refundableCreditsCents"] = credit-tax
    if applied:
        out["appliedCreditsCents"] = applied
    return out


def bracket_expected(row):
    mode = row["mode"]
    if "kind" not in row:
        return state_brackets._expected_row(row)
    if row["kind"] == "payment":
        return payment(row)
    if row["kind"] == "fica":
        ss = row["ss"] or times(row["box3"] or 5_000_000, Fraction(62, 1000), mode)
        med = row["med"] or times(5_000_000 if row["box5"] is None else row["box5"], Fraction(145, 10000), mode)
        primary = least(ss, times(17_610_000, Fraction(62, 1000), mode))+med
        spouse = times(1_000_000, Fraction(62, 1000), mode)+times(1_000_000, Fraction(145, 10000), mode)
        cap = row["cap"] or 50_000_000
        return dict(fica=least(cap, primary)+least(cap, spouse))
    joint = row["status"] == "mfj"
    tax, credits = floor0(row["tax"]), floor0(row["credit"])
    return dict(treasury=line(160, mode)-line(49, mode), gain=floor0(least(row["gain"], row["combined"])),
                basic=3_150_000, standard=0 if row["status"] == "mfs" else 1_575_000, seniors=int(row["age"] >= 65),
                filers=2 if joint else 1, children=int(joint), dependents=3 if joint else 0, exemptions=5 if joint else 1,
                taxable=floor0(tax-credits), split=dict(totalTaxCents=floor0(tax-credits), refundableCreditsCents=floor0(credits-tax),
                ostcEligibleTaxCents=tax, absorbedRefundableCreditsCents=least(tax, credits)), bases=[1, 0], edge=100, salt=4_000_000)


def muni_cases():
    rows = state_muni_interest.cases()
    for state, issuer, amt, div, details, year, pab in [
        ("NY", "", 0, 0, {}, 2025, 0), ("NY", "CA", 1, 2, {}, 2025, 0), ("CA", "CA", 0, 0, {}, 2025, 0),
        ("CA", "NY", 1, 1, dict(usTerritoryExemptInterestDividendsCents=1, inStateMuniAssetPercent=50), 2025, 2), ("NY", "", 1, 1, {}, 2025, 1),
        ("NY", "NY", 2, 1, {}, 2025, 2), ("NY", "", 0, 3, {}, 2025, 4),
        ("NY", "", 4, 0, {}, 2025, 0), ("NY", "PR", 2, 8, dict(inStateExemptInterestDividendsCents=3), 2025, 8),
        ("NY", "PR", 2, 8, dict(usTerritoryExemptInterestDividendsCents=3), 2025, 8),
        ("NY", "", 0, 8, dict(usTerritoryExemptInterestDividendsCents=8), 2025, 8),
        ("NY", "CA", 3, 1, dict(usTerritoryExemptInterestDividendsCents=-2), 2025, 1),
        ("IL", "NY", 0, 3, {}, 2025, 1), ("IL", "PR", 0, 1, {}, 2025, 1),
        ("IA", "", 2, 1, {}, 2025, 4), ("IA", "PR", 1, 3, dict(inStateExemptInterestDividendsCents=1), 2025, 1),
        ("CA", "CA", 1, 1, {}, 2025, 1), ("CA", "CA", 1, 2, dict(inStateMuniAssetPercent=50), 2025, 1),
        ("CA", "NY", 1, 2, {}, 2025, 1), ("CA", "NH", 1, 2, {}, 2024, 1),
        ("CA", "PR", 0, 2, dict(inStateMuniAssetPercent=45), 2025, 1),
        ("MN", "PR", 0, 2, dict(inStateMuniAssetPercent=45), 2025, 1),
        ("UT", "TX", 3, 2, {}, 2024, 1), ("UT", "NH", 2, 3, {}, None, 1),
        ("UT", "CA", 1, 3, {}, 2025, 1),
    ]:
        treatment = {"UT": "reciprocal_taxable", "IL": "all_muni_taxable", "IA": "all_muni_taxable"}.get(state, "out_of_state_taxable")
        rows.append(dict(state=state, treatment=treatment, taxYear=year, mode="cents", federalPabCents=pab,
                         form1099Ints=[dict(box8TaxExemptInterestCents=amt, state=issuer)],
                         form1099Divs=[dict(exemptInterestDividendsCents=div, box13SpecifiedPrivateActivityBondInterestCents=div,
                                            state=issuer, **details)], disclosure=True))
    return rows


def muni_expected(row):
    expected = state_muni_interest._expected_row(row)
    if row.get("disclosure"):
        direct, fund = row["form1099Ints"][0], row["form1099Divs"][0]
        if not direct["state"] and expected["hasWarning"]:
            expected["review"] = dict(code="STATE_MUNI_BOND_STATE_REVIEW", interest=bool(direct["box8TaxExemptInterestCents"]),
                                      dividends=bool(fund["exemptInterestDividendsCents"]), bond=False)
        else:
            expected["review"] = None
    return expected

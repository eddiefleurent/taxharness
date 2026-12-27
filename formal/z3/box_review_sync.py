"""Broker evidence and aggregate dividend dominance."""

from itertools import product

from z3 import And, Ints, Not, Or, is_true, simplify

from common import expect_counterexample, prove
from pipeline_crossfoot import box_dominance_finding_z3, w2_sub_dominance_finding_z3

U, C, G = "box2bUnrecap1250GainCents", "box2dCollectiblesGainCents", "box2aCapitalGainDistributionsCents"


def dividend_issue(u, c, g):
    return Or(c > g, And(c > 0, u > g - c))


def proof():
    u, c, g = Ints("u c g")
    expect_counterexample(
        "checking collectibles alone misses combined gain excess",
        [u > 0, c > 0, u <= g, c <= g, dividend_issue(u, c, g) != (c > g)],
    )
    prove("no duplicate dividend finding", [u >= 0, g >= 0, c >= 0, dividend_issue(u, c, g) != And(c > 0, u + c > g)])
    prove(
        "combined gain exceeds remaining distribution",
        [u >= 0, c > 0, c <= g, Not(box_dominance_finding_z3(False, True, u + c, True, g) == (u > g - c))],
    )


def cases():
    evidence = ["description", "quantity", "dateSold", "dateAcquired", "gainLossCents"]
    sales = [{}, *[{k: v} for k in evidence for v in (0, 1)], dict(description="sale", voided=True)]
    sales.extend({"quantity": 1, k: 0} for k in ("proceedsCents", "basisCents", "washSaleCents"))
    dividends = [{k: v for k, v in zip((U, C, G), triple) if v is not None} for triple in product((None, 0, 1, 2), repeat=3)]
    return [
        dict(page=dict(capitalLots=sales, form1099BSummaries=sales)),
        dict(page=dict(form1099Divs=dividends)),
        dict(
            page=dict(
                w2s=[
                    dict(box1WagesCents=100, box2FedWithheldCents=101),
                    dict(box1WagesCents=100, states=[dict(box16StateWagesCents=40, box17StateWithheldCents=50)], locals=[dict(box18LocalWagesCents=30, box19LocalWithheldCents=40)]),
                    dict(box1WagesCents=100, states=[dict(box17StateWithheldCents=101)], locals=[dict(box19LocalWithheldCents=101)]),
                    dict(states=[dict(box17StateWithheldCents=1)], locals=[dict(box19LocalWithheldCents=1)]),
                    dict(voided=True, box1WagesCents=100, box2FedWithheldCents=101, states=[dict(box16StateWagesCents=40, box17StateWithheldCents=50)], locals=[dict(box18LocalWagesCents=30, box19LocalWithheldCents=40)]),
                ]
            )
        ),
        dict(
            page=dict(
                form1099Ints=[
                    dict(box4FedWithheldCents=n, **extra)
                    for extra in (
                        {},
                        dict(box1InterestCents=1),
                        dict(box1InterestCents=0, box3UsTreasuryInterestCents=0, box8TaxExemptInterestCents=0),
                    )
                    for n in (0, 1, 2)
                ]
            )
        ),
    ]


def expected(c):
    findings = []
    for group, rows in c["page"].items():
        for i, row in enumerate(rows):
            path = f"{group}[{i}]"
            if group == "w2s":
                voided = bool(row.get("voided", False))
                has_b1, b1 = "box1WagesCents" in row, row.get("box1WagesCents", 0)
                if is_true(simplify(box_dominance_finding_z3(voided, "box2FedWithheldCents" in row, row.get("box2FedWithheldCents", 0), has_b1, b1))):
                    findings.append([path, "missing" if not has_b1 else "excess"])
                for st in row.get("states") or []:
                    has_s, sv = "box16StateWagesCents" in st, st.get("box16StateWagesCents", 0)
                    if is_true(simplify(w2_sub_dominance_finding_z3(voided, "box17StateWithheldCents" in st, st.get("box17StateWithheldCents", 0), has_s, sv, has_b1, b1))):
                        kind = "missing" if (not has_s and not has_b1) else "excess"
                        findings.append([path, f"{kind}:state_wages" if has_s else kind])
                for loc in row.get("locals") or []:
                    has_l, lv = "box18LocalWagesCents" in loc, loc.get("box18LocalWagesCents", 0)
                    if is_true(simplify(w2_sub_dominance_finding_z3(voided, "box19LocalWithheldCents" in loc, loc.get("box19LocalWithheldCents", 0), has_l, lv, has_b1, b1))):
                        kind = "missing" if (not has_l and not has_b1) else "excess"
                        findings.append([path, f"{kind}:local_wages" if has_l else kind])
            elif group == "form1099Divs":
                u, v, g = row.get(U, 0), row.get(C, 0), row.get(G, 0)
                if is_true(simplify(dividend_issue(u, v, g))):
                    findings.append([path, "missing" if G not in row else "excess"])
            elif group == "form1099Ints":
                if row["box4FedWithheldCents"] > row.get("box1InterestCents", 0):
                    findings.append([path, "missing" if len(row) == 1 else "excess"])
            elif not row.get("voided") and not set(row).intersection(("proceedsCents", "basisCents", "washSaleCents")):
                if "gainLossCents" in row or any(row.values()):
                    findings.append([path, "empty_read"])
    return dict(findings=findings)

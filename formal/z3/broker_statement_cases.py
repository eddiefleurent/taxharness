"""Synthetic normalized sales and subtotal partitions."""

from itertools import product

from sale_intervals_sync import KEYS

BASE = dict(term="short", proceedsCents=200, basisCents=100)
DETAIL = dict(BASE, source="1099-b", covered=True)


def case(s, d, **opts):
    pages = []
    if s is not None:
        pages.append(dict(pageIndex=0, page=dict(form1099BSummaries=[s])))
    if d is not None:
        pages.append(dict(pageIndex=1, page=dict(capitalLots=[d])))
    return dict(pages=pages, **opts)


def cases():
    rows = []
    for box in "ABCDEFGHIJKL":
        for term, covered in product(("short", "unknown", "long"), (True, False)):
            d = dict(DETAIL, form8949Box=box, term=term, covered=covered)
            rows.append(case(None, d))
            rows.append(case(dict(d, source="crypto"), None))
    for acquired, sold in product(("2023-06-15", "inherited", "various", ""), ("2024-06-15", "2024-06-16", "bad", "")):
        for term in ("short", "unknown", "long"):
            rows.append(case(BASE, dict(DETAIL, term=term, dateAcquired=acquired, dateSold=sold)))
    for term, covered, reported in product(("short", "unknown", "long"), (True, False, None), (True, False, None)):
        d = dict(BASE, source="1099-b", term=term)
        if covered is not None:
            d["covered"] = covered
        if reported is not None:
            d["reportedOn1099B"] = reported
        rows.append(case(dict(BASE, covered=True), d))
        rows.append(case(dict(BASE, form8949Box="A"), d))
    for rounded, gain, wash in product((True, False), (None, 0, 1, 99, 100, 101, 200, 400), (None, 0, 100)):
        s = dict(BASE, wholeDollar=rounded)
        if gain is not None:
            s["gainLossCents"] = gain
        if wash is not None:
            s["washSaleCents"] = wash
        for d in (
            None,
            DETAIL,
            dict(DETAIL, gainLossCents=200),
            dict(DETAIL, proceedsCents=149, washSaleCents=100),
            dict(DETAIL, basisCents=200, gainLossCents=100, washSaleCents=0),
        ):
            rows.append(case(s, d))
    for s in (
        dict(rowCount=1, term="unknown"),
        dict(BASE, rowCount=0),
        dict(BASE, rowCount=2),
        dict(BASE, voided=True),
        dict(BASE, source="crypto"),
        dict(BASE, term="unknown"),
        dict(BASE, accountLast4="abcd"),
        dict(BASE, corrected=True),
        dict(basisCents=100, term="short"),
        dict(proceedsCents=200, term="short"),
        dict(term="short", basisCents=100, gainLossCents=0),
    ):
        for d in (
            None,
            DETAIL,
            dict(DETAIL, voided=True),
            dict(DETAIL, corrected=True),
            dict(DETAIL, accountLast4="1234"),
            dict(term="short", source="1099-b", basisCents=100),
            dict(term="short", source="1099-b", proceedsCents=200),
        ):
            rows.append(case(s, d))
    for p, b, w, gain in [
        (200, 100, 0, 100),
        (100, 100, 0, 0),
        (201, 100, 0, 100),
        (100, 200, 100, 0),
        (201, 101, 100, 100),
        (200, 199, 0, 100),
        (100, 100, 100, 200),
        (151, 100, 0, 0),
        (200, 100, 100, 300),
        (100, 100, 100, 0),
        (100, 100, 0, 100),
        (200, 100, 100, 100),
    ]:
        for wash in (None, w):
            s = dict(BASE, proceedsCents=p, basisCents=b, gainLossCents=gain, wholeDollar=True)
            if wash is not None:
                s["washSaleCents"] = wash
            d = dict(s, source="1099-b", covered=True)
            rows.extend([case(s, None), case(s, d), case(s, {k: v for k, v in d.items() if k != "gainLossCents"})])
            for k in KEYS[:2]:
                rows.append(case(s, {key: v for key, v in d.items() if key not in (k, "gainLossCents")}))
    for key in KEYS[:2]:
        rows.append(case({key: 0, "term": "unknown", "rowCount": 0}, None))
        rows.append(case({key: 1, "term": "unknown", "rowCount": 0}, None))
    rows.append(case(dict(BASE, rowCount=1), None))
    rows.append(case(dict(BASE, rowCount=0, proceedsCents=0, basisCents=0), None))
    rows.append(case(dict(BASE, term="unknown", covered=True), dict(DETAIL, covered=False)))
    rows.append(case(dict(BASE, term="unknown"), dict(DETAIL, term="long")))
    for box in ("A", "D"):
        for account in ("", "abcd"):
            for inherited in (True, False):
                s = dict(BASE, accountLast4="abcd", form8949Box=box, term="unknown")
                d = dict(DETAIL, accountLast4=account, term="unknown")
                rows.append(case(s, d, inherit=inherited))
                rows.append(case(s, dict(d, form8949Box="A"), inherit=inherited))
                rows.append(case(s, dict(d, proceedsCents=199), inherit=inherited))
    for v in (0, 1, 99, 100, 101):
        for k in KEYS[:2]:
            s = dict(BASE, gainLossCents=0, wholeDollar=True)
            s.pop(k)
            rows.append(case(s, dict(DETAIL, gainLossCents=v)))
            rows.append(case(s, dict(DETAIL, proceedsCents=v, basisCents=100, washSaleCents=0)))
            rows.append(case(dict(s, gainLossCents=100), None))
            d = dict(DETAIL, gainLossCents=v)
            d.pop(k)
            rows.append(case(s, d))
    for p, b, w, g in [(100, 1, 0, 0), (100, 1, 0, 200), (100, 199, 0, 0), (100, 200, 0, -200), (201, 101, 0, 100), (200, 100, 0, 100)]:
        d = dict(DETAIL, proceedsCents=p, basisCents=b, washSaleCents=w)
        s = dict(BASE, wholeDollar=True, gainLossCents=g)
        rows.extend([case(s, d), case(s, dict(d, gainLossCents=g)), case(dict(s, proceedsCents=p, basisCents=b, washSaleCents=w), None)])
    for inherited in (True, False):
        rows.append(case(dict(BASE, accountLast4="1234"), DETAIL, inherit=inherited))
        rows.append(case(dict(BASE, accountLast4="1234", basisCents=101), DETAIL, inherit=inherited))
        rows.append(case(dict(BASE, accountLast4="1234"), dict(DETAIL, accountLast4="1234"), inherit=inherited))
    rows.append(case(dict(BASE, rowCount=1, term="long"), DETAIL))
    rows.append(case(dict(BASE, corrected=False), None))
    rows.append(case(dict(BASE, source="crypto", covered=False), None))
    rows.append(case(dict(BASE, covered=True), None))
    rows.append(case(dict(BASE, reportedOn1099B=False), None))
    rows.append(
        dict(
            kind="separate",
            pages=[
                dict(pageIndex=0, page=dict(form1099BSummaries=[BASE, dict(BASE, term="long")])),
                dict(pageIndex=1, page=dict(capitalLots=[DETAIL])),
            ],
        )
    )
    for key in ("term", "accountLast4", "covered", "form8949Box", "source"):
        values = dict(
            term=["short", "long"], accountLast4=["1234", "5678"], covered=[True, False], form8949Box=["A", "B"], source=["1099-b", "crypto"]
        )[key]
        summaries = [dict(BASE, **{key: v}) if key != "term" else dict(BASE, term=v) for v in values]
        d = dict(BASE, source="1099-b", term="unknown")
        rows.append(
            dict(
                kind="shared",
                field=key,
                pages=[dict(pageIndex=0, page=dict(form1099BSummaries=summaries)), dict(pageIndex=1, page=dict(capitalLots=[d]))],
            )
        )
    rows.append(
        dict(
            kind="payer",
            pages=[
                dict(pageIndex=i, page=dict(form1099BSummaries=[dict(BASE, payerOrEmployerName=name)]))
                for i, name in enumerate(["Test", "Other"])
            ]
            + [dict(pageIndex=2, page=dict(capitalLots=[DETAIL]))],
        )
    )
    s = dict(BASE, wholeDollar=True, gainLossCents=100, washSaleCents=0, proceedsCents=151, basisCents=1)
    rows.extend([case(s, None), case(s, dict(s, source="1099-b", covered=True))])
    for k in KEYS[:2]:
        partial = dict(BASE, accountLast4="1234", form8949Box="A")
        partial.pop(k)
        rows.append(case(partial, dict(DETAIL, term="unknown"), inherit=True))
    rows.append(case(dict(BASE, form8949Box="A"), dict(DETAIL, accountLast4="1234"), inherit=True))
    rows.append(case(dict(BASE, form8949Box="A", accountLast4="1234"), dict(DETAIL, form8949Box="A"), inherit=True))
    rows.append(case(dict(BASE, accountLast4="1234"), dict(DETAIL, form8949Box="A"), inherit=True))
    rows.append(case(dict(BASE, proceedsCents=201, gainLossCents=101, wholeDollar=True), None))
    for discount, gain, rounded in [
        (50, 50, False),
        (50, 100, False),
        (100, 0, True),
        (100, 100, True),
        (100, 200, True),
    ]:
        s = dict(BASE, marketDiscountCents=discount, gainLossCents=gain, wholeDollar=rounded)
        d = dict(DETAIL, marketDiscountCents=discount)
        rows.extend([case(s, None), case(s, d), case(s, dict(d, gainLossCents=gain))])
    rows.append(
        case(
            dict(BASE, wholeDollar=True, marketDiscountCents=100, gainLossCents=100),
            dict(DETAIL, marketDiscountCents=100, gainLossCents=100),
        )
    )
    md_zero = dict(BASE, wholeDollar=True, proceedsCents=150, basisCents=1, marketDiscountCents=0, gainLossCents=200)
    rows.extend([case(md_zero, None), case(md_zero, dict(md_zero, source="1099-b", covered=True))])
    rows.extend(multiple_cases())
    return rows


def multiple_cases():
    rows = []
    for deferred in ([], [1]):
        for account in ("1234", "abcd"):
            summary = dict(BASE, accountLast4=account, payerOrEmployerName="Synthetic", rowCount=2)
            details = [dict(DETAIL, payerOrEmployerName="Synthetic", proceedsCents=v, basisCents=v // 2) for v in (80, 120)]
            rows.append(dict(kind="continuation", deferred=deferred, inherit=False, pages=[
                dict(pageIndex=0, page=dict(form1099BSummaries=[summary])),
                dict(pageIndex=1, page=dict(capitalLots=details)),
            ]))
    for header in (
        dict(accountLast4="abcd"),
        dict(accountLast4="abcd", voided=True),
        dict(accountLast4="abcd", payerOrEmployerName="Other"),
        dict(accountLast4="abcd", payerOrEmployerName="Test"),
        {},
    ):
        for account, deferred in product(("", "1234", "abcd"), (True, False)):
            d = dict(DETAIL, payerOrEmployerName="Test", accountLast4=account)
            rows.append(
                dict(
                    kind="header",
                    pages=[dict(pageIndex=1, page=dict(capitalLots=[d], form1099BSummaries=[header]))],
                    deferred=[1] if deferred else [],
                )
            )
    for orders in ((2, 1, 0), (0, 2, 1)):
        rows.append(dict(kind="order", pages=[dict(pageIndex=i, page=dict(capitalLots=[DETAIL])) for i in orders]))
    for n, count, total in product((None, 1), (None, 1, 2), (199, 200, 400)):
        child = dict(BASE, accountLast4="1234")
        parent = dict(BASE, proceedsCents=total, wholeDollar=total == 199)
        if count is not None:
            parent["rowCount"] = count
        if n is not None:
            child["rowCount"] = n
        for detail in (True, False):
            pages = [dict(pageIndex=i, page=dict(form1099BSummaries=[r])) for i, r in enumerate([parent, child])]
            if detail:
                pages.append(dict(pageIndex=2, page=dict(capitalLots=[dict(DETAIL, accountLast4="1234")])))
            rows.append(dict(kind="rollup", pages=pages))
    for basis in (100, 300):
        parent = dict(BASE, wholeDollar=True, basisCents=basis)
        child = dict(BASE, proceedsCents=201, accountLast4="1234")
        rows.append(dict(kind="rounded", pages=[dict(pageIndex=i, page=dict(form1099BSummaries=[r])) for i, r in enumerate([parent, child])]))
    for mismatch in (False, True):
        s_a = dict(BASE, accountLast4="1234", form8949Box="A", payerOrEmployerName="MultiAcct", rowCount=1)
        s_b = dict(BASE, accountLast4="5678", form8949Box="D", term="long", payerOrEmployerName="MultiAcct", rowCount=1, proceedsCents=300)
        d_a = dict(DETAIL, accountLast4="1234", form8949Box="A", payerOrEmployerName="MultiAcct")
        d_b = dict(DETAIL, accountLast4="5678", form8949Box="D", term="long", payerOrEmployerName="MultiAcct", proceedsCents=301 if mismatch else 300)
        rows.append(
            dict(
                kind="multi_account",
                mismatch=mismatch,
                pages=[
                    dict(pageIndex=0, page=dict(form1099BSummaries=[s_a, s_b])),
                    dict(pageIndex=1, page=dict(capitalLots=[d_a])),
                    dict(pageIndex=2, page=dict(capitalLots=[d_b])),
                ],
            )
        )
    return rows

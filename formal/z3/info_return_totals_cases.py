"""Independent information-return replay expectations and boundary rows."""

from itertools import product

OWNERS = ("primary", "spouse")
NEC_AMOUNT = "box1NonemployeeCompensationCents"


def _totals_cases() -> list[dict]:
    populated = dict(
        form1099Gs=[dict(box1UnemploymentCents=14, box4FederalWithholdingCents=2), dict(box1UnemploymentCents=17, box4FederalWithholdingCents=5)],
        formW2Gs=[dict(box1GrossWinningsCents=25, box4FederalWithholdingCents=3), dict(box1GrossWinningsCents=31, box4FederalWithholdingCents=7)],
        form1098Es=[dict(box1StudentLoanInterestCents=97), dict(box1StudentLoanInterestCents=61)],
        form1099Ks=[
            dict(owner="primary", box1aGrossAmountCents=113, box4FederalWithholdingCents=11),
            dict(owner="primary", box1aGrossAmountCents=127, isPersonalOrNonBusiness=False, box4FederalWithholdingCents=13),
            dict(owner="spouse", box1aGrossAmountCents=131, box4FederalWithholdingCents=17),
            dict(owner="spouse", box1aGrossAmountCents=337, isPersonalOrNonBusiness=True, box4FederalWithholdingCents=19),
        ],
        capitalLots=[dict(box4FedWithheldCents=23), {}, dict(box4FedWithheldCents=29)],
    )
    sources = [dict.fromkeys(populated, []), populated,
               *(dict.fromkeys(populated, []) | {field: forms} for field, forms in populated.items())]
    overtime = [
        {}, {"obbb": {"qualifiedOvertimeCents": 0}}, {"obbb": {"qualifiedOvertimeCents": 0, "spouseQualifiedOvertimeCents": 17}},
        {"obbb": {"qualifiedOvertimeCents": 0, "primaryQualifiedOvertimeCents": 13}},
        {"obbb": {"qualifiedOvertimeCents": 0, "primaryQualifiedOvertimeCents": 13, "spouseQualifiedOvertimeCents": 17}},
        {"obbb": {"qualifiedOvertimeCents": 53, "primaryQualifiedOvertimeCents": 13, "spouseQualifiedOvertimeCents": 17}},
        {"obbb": {"qualifiedOvertimeCents": 1, "primaryQualifiedOvertimeCents": 13, "spouseQualifiedOvertimeCents": 17}},
    ]
    return [dict(kind="totals", source=source | manual, joint=joint, **ot) for source, manual, joint, ot in product(
        sources, ({}, {"gamblingWinningsCents": 71}), (False, True), overtime,
    )]


def _statutory_cases() -> list[dict]:
    wages = [
        {"box1WagesCents": 30, "box16StateWagesCents": 26, "box13": {"statutoryEmployee": True}},
        {"owner": "primary", "box1WagesCents": 40, "box16StateWagesCents": 44, "box5MedicareWagesCents": 0,
         "box13": {"statutoryEmployee": True}},
        {"owner": "spouse", "box1WagesCents": 80, "box16StateWagesCents": 90, "box5MedicareWagesCents": 94,
         "box13": {"statutoryEmployee": True}},
        {"owner": "spouse", "box1WagesCents": 110, "box13": {"statutoryEmployee": False}},
        {"owner": "primary", "box1WagesCents": 240},
        {"owner": "primary", "box1WagesCents": 0, "box16StateWagesCents": 7, "box13": {"statutoryEmployee": True}},
    ]
    businesses = (
        {"statutoryEmployee": True, "grossReceiptsCents": 20},
        {"owner": "primary", "statutoryEmployee": False, "grossReceiptsCents": 1000},
        {"owner": "primary", "statutoryEmployee": True},
        {"owner": "spouse", "statutoryEmployee": True, "grossReceiptsCents": 10},
    )
    cases = [dict(kind="statutory", joint=joint, source=source) for joint, source in product(
        (False, True), ({}, {"w2s": []}, {"w2s": wages}, {"scheduleCBusinesses": list(businesses)}),
    )]
    cases.extend(dict(kind="statutory", joint=joint, source={
        "w2s": wages, "scheduleCBusinesses": [
            *businesses, dict(owner="primary", statutoryEmployee=True, grossReceiptsCents=primary),
            dict(owner="spouse", statutoryEmployee=True, grossReceiptsCents=spouse),
        ],
    }) for joint, primary, spouse in product((False, True), (0, 49, 50, 51), (0, 69, 70, 71)))
    cases.extend(dict(kind="statutory", joint=False, source={
        "w2s": [dict(box1WagesCents=1, box13=dict(statutoryEmployee=True)), *other],
        "scheduleCBusinesses": [dict(statutoryEmployee=True, grossReceiptsCents=total)],
    }) for other, total in (([], 1), ([wages[0]], 31)))
    return cases


def _nec_cases() -> list[dict]:
    first = dict(id="preferred", businessName="business", owner="primary", grossReceiptsCents=113)
    second = dict(id="secondary", businessName="preferred", owner="primary", grossReceiptsCents=131)
    third = dict(id="spouse", businessName="business", owner="spouse", grossReceiptsCents=151)
    odd = dict(id="excluded", businessName="secondary", owner="primary", grossReceiptsCents=173)
    businesses = [
        [], [first], [first, second, third],
        [first, second, first | {"id": "duplicate"}],
        [first, second, first | {"businessName": "another"}],
        [odd | {"statutoryEmployee": True}, odd | {"isTraderBusiness": True}, first, second, third],
        [odd | {"id": "preferred", "statutoryEmployee": True}, odd | {"id": "preferred", "isTraderBusiness": True}, second, third],
    ]
    nec = [dict(owner=owner, **{NEC_AMOUNT: 23 + i}, **({"scheduleCBusinessId": key} if key is not None else {}))
           for i, (owner, key) in enumerate(product(OWNERS, (None, "", "preferred", "business", "secondary", "missing", "excluded", "spouse")))]
    return [dict(kind="nec", source={"form1099Necs": forms} | ({"scheduleCBusinesses": rows} if rows is not None else {}))
            for rows, forms in product((None, *businesses), ([], *([form] for form in nec), [*nec, nec[2]]))]


def info_return_totals_sync_cases() -> list[dict]:
    return [*_totals_cases(), *_statutory_cases(), *_nec_cases()]


def _expected_totals(case: dict) -> dict:
    source = case["source"]
    unemployment = sum(row["box1UnemploymentCents"] for row in source["form1099Gs"])
    w2g = sum(row["box1GrossWinningsCents"] for row in source["formW2Gs"])
    interest = sum(row["box1StudentLoanInterestCents"] for row in source["form1098Es"])
    withholding = sum(row["box4FederalWithholdingCents"] for group in ("form1099Gs", "formW2Gs", "form1099Ks") for row in source[group])
    withholding += sum(row.get("box4FedWithheldCents", 0) for row in source["capitalLots"])
    business = [sum(row["box1aGrossAmountCents"] for row in source["form1099Ks"]
                    if row["owner"] == owner and not row.get("isPersonalOrNonBusiness", False)) for owner in OWNERS]
    ot = case.get("obbb", {})
    overtime = ot.get("qualifiedOvertimeCents", 0)
    if overtime <= 0:
        overtime = ot.get("primaryQualifiedOvertimeCents", 0) + (ot.get("spouseQualifiedOvertimeCents", 0) if case["joint"] else 0)
    return dict(unemployment=unemployment, w2g=w2g, combined=w2g + source.get("gamblingWinningsCents", 0),
                interest=interest, withholding=withholding, business=business, overtime=overtime)


def _expected_statutory(case: dict) -> dict:
    source = case["source"]
    wages, gross = dict.fromkeys(OWNERS, 0), dict.fromkeys(OWNERS, 0)
    details = source.get("w2s", [])
    for w2 in details:
        if w2.get("box13", {}).get("statutoryEmployee"):
            wages[w2.get("owner", "primary")] += max(w2["box1WagesCents"], 0)
    for business in source.get("scheduleCBusinesses", []):
        if business.get("statutoryEmployee"):
            gross[business.get("owner", "primary")] += business.get("grossReceiptsCents", 0)
    covered = {owner for owner in (OWNERS if case["joint"] else OWNERS[:1]) if 0 < wages[owner] <= gross[owner]}
    updated = [
        w2 | {"box1WagesCents": 0, "box16StateWagesCents": 0, "box5MedicareWagesCents": w2.get("box5MedicareWagesCents", w2["box1WagesCents"])}
        if w2.get("owner", "primary") in covered and w2.get("box13", {}).get("statutoryEmployee") and w2["box1WagesCents"] > 0
        else w2 for w2 in details
    ]
    return dict(wages=list(wages.values()), gross=list(gross.values()), same=not covered,
                result=source | {"w2s": updated} if covered else source)


def _expected_nec(case: dict) -> dict:
    source = case["source"]
    forms = source["form1099Necs"]
    businesses = source.get("scheduleCBusinesses", [])
    links = []
    additions = [0] * len(businesses)
    updated = []
    for form in forms:
        key = form.get("scheduleCBusinessId")
        ranks = {}
        if key:
            for i, business in enumerate(businesses):
                if business["owner"] != form["owner"] or business.get("statutoryEmployee") or business.get("isTraderBusiness"):
                    continue
                if key == business["id"]:
                    ranks[i] = 2
                elif key == business["businessName"]:
                    ranks[i] = 1
        best = [i for i, rank in ranks.items() if rank == max(ranks.values())]
        index = best[0] if len(best) == 1 else -1
        links.append(index)
        if index >= 0:
            additions[index] += form[NEC_AMOUNT]
            updated.append(form | {NEC_AMOUNT: 0})
        else:
            updated.append(form)
    if links and max(links) >= 0:
        result = dict(form1099Necs=updated, scheduleCBusinesses=[
            business | {"grossReceiptsCents": business["grossReceiptsCents"] + additional}
            for business, additional in zip(businesses, additions, strict=True)
        ])
        return dict(links=links, same=False, result=result)
    return dict(links=links, same=True, result=source)


def info_return_totals_sync_expected(case: dict) -> dict:
    return {"totals": _expected_totals, "statutory": _expected_statutory, "nec": _expected_nec}[case["kind"]](case)

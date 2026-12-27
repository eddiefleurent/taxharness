"""Independent bounded federal source aggregation and gain routing."""

from z3 import IntVal, Ints, Or

from capital_assets_sync_common import scalar
from common import expect_counterexample, _max0, _min2, prove
from individual_return_sync_common import rated


def collectible(total, long, net, loss):
    return _min2(_max0(total - loss), _max0(_min2(long, net)))


def proof():
    total, long, net, loss = Ints("collectible_gain long_gain combined_gain prior_loss")
    value = collectible(total, long, net, loss)
    prove("collectible component lies within positive net gain", [Or(value < 0, value > _max0(net), value > _max0(long))])
    expect_counterexample("collectibles omit combined gain cap", [net >= 0, long >= 0, loss >= 0, collectible(total, long, long, loss) > net])


def cases():
    rows = [{}, {"single": True}]
    for owner in ("primary", "spouse"):
        profit = {"scheduleCNetProfitCents": 500000, "spouseScheduleCNetProfitCents": 300000}
        rows.append(
            {
                "input": {
                    **profit,
                    "scheduleF": {"owner": owner, "raisedProductsSalesCents": 100000},
                    "homeOffice": {"owner": owner, "squareFeet": 100},
                    "form4562": {"assets": [{"owner": owner, "costBasisCents": 20000, "recoveryPeriodYears": 5, "section179ElectedCents": 20000}]},
                }
            }
        )
        for exempt, amount in ((False, None), (True, None), (True, 120000)):
            clergy = {"owner": owner, "housingAllowanceCents": 100000, "form4361Approved": exempt}
            if amount:
                clergy["ministerialScheduleCProfitCents"] = amount
            rows.append({"input": {**profit, "clergyTax": clergy}})
        rows.append(
            {
                "input": {
                    "primaryAge": 75,
                    "spouseAge": 75,
                    "qcd": {owner: {"distributionCents": 10000}},
                    "form1099Rs": [
                        {
                            "id": "r",
                            "payer": "P",
                            "owner": owner,
                            "box1GrossDistributionCents": 50000,
                            "box2aTaxableAmountCents": 50000,
                            "box7DistributionCode": "7",
                            "iraSepSimple": True,
                        }
                    ],
                }
            }
        )
    for override in (None, 20000):
        for working in (False, True):
            rows.append(
                {
                    "input": {
                        "oilGasBreaks": {"properties": [{"propertyName": "P", "grossIncomeCents": 2000, "isWorkingInterest": working}]},
                        "w2s": [
                            {"id": o, "employer": "E", "owner": o, "box1WagesCents": n, "box2FedWithheldCents": 0}
                            for o, n in (("primary", 120000), ("spouse", 40000))
                        ],
                    },
                    **({"override": override} if override else {}),
                }
            )
    for short, prior, total, part in [(10, 20, 100, 80), (10, 20, 100, 30), (0, 0, 100, 100), (100, 0, 100, 80), (0, 100, 100, 80), (1, 2, 5, 0)]:
        rows.append(
            {
                "input": {
                    "form1099Divs": [
                        {"id": "d", "payer": "P", "box1aOrdinaryDividendsCents": 0, "box2aCapitalGainDistCents": total, "box2dCollectiblesGainCents": part}
                    ],
                    "priorShortTermLossCarryforwardCents": short,
                    "priorLongTermLossCarryforwardCents": prior,
                }
            }
        )
    for short in (True, False):
        home = {"salePriceCents": 3000000, "adjustedBasisCents": 1000000, "ownershipMonths": 6, "useMonths": 0, "isShortTerm": short}
        for extras in (
            {},
            {"form8824": {"combinedSection121Exclusion": True, "relinquishedBasisCents": 5000, "likeKindFmvReceivedCents": 5000}},
            {
                "involuntaryConversion": {
                    "propertyType": "principal_residence",
                    "insuranceOrCondemnationProceedsCents": 5000,
                    "adjustedBasisCents": 1000,
                    "electDeferral": False,
                    "term": "long",
                }
            },
        ):
            rows.append({"input": {"homeSale": home, **extras}})
    rows.extend(
        [
            {"input": {"priorNonrecapturedSection1231LossCents": 100}},
            {"input": {"homeSale": home, "form8824": {"combinedSection121Exclusion": False, "relinquishedBasisCents": 5000, "likeKindFmvReceivedCents": 5000}}},
            {
                "input": {
                    "form1099Divs": [
                        {"id": "d", "payer": "P", "box1aOrdinaryDividendsCents": 0, "box2aCapitalGainDistCents": 1, "box2dCollectiblesGainCents": 1}
                    ]
                }
            },
        ]
    )
    rows.append({"input": {"form8824": {"combinedSection121Exclusion": True, "likeKindFmvReceivedCents": 5000, "relinquishedBasisCents": 5000}}})
    rows.append(
        {
            "input": {
                "primaryAge": 75,
                "spouseAge": 75,
                "qcd": {"primary": {"distributionCents": 10000}},
                "form1099Rs": [
                    {
                        "id": "rp",
                        "payer": "P",
                        "owner": "primary",
                        "box1GrossDistributionCents": 50000,
                        "box2aTaxableAmountCents": 50000,
                        "box7DistributionCode": "7",
                        "iraSepSimple": True,
                    },
                    {
                        "id": "rs",
                        "payer": "P",
                        "owner": "spouse",
                        "box1GrossDistributionCents": 50000,
                        "box2aTaxableAmountCents": 50000,
                        "box7DistributionCode": "7",
                        "iraSepSimple": True,
                    },
                ],
            }
        }
    )
    rows.append(
        {
            "single": True,
            "input": {
                "primaryAge": 75,
                "qcd": {"primary": {"distributionCents": 1}},
                "form1099Rs": [
                    {
                        "id": "r",
                        "payer": "P",
                        "owner": "primary",
                        "box1GrossDistributionCents": 50000,
                        "box2aTaxableAmountCents": 50000,
                        "box7DistributionCode": "7",
                        "iraSepSimple": True,
                    }
                ],
            },
        }
    )
    for loss in (30, 100, 110):
        rows.append(
            {
                "input": {
                    "capitalLots": [
                        {
                            "id": "l",
                            "broker": "P",
                            "source": "1099-b",
                            "description": "X",
                            "term": "long",
                            "proceedsCents": 0,
                            "costBasisCents": loss,
                            "covered": True,
                            "washSaleDisallowedCents": 0,
                        }
                    ],
                    "form1099Divs": [
                        {"id": "d", "payer": "P", "box1aOrdinaryDividendsCents": 0, "box2aCapitalGainDistCents": 100, "box2dCollectiblesGainCents": 90}
                    ],
                }
            }
        )
    rows.append(
        {
            "input": {
                "capitalLots": [
                    {
                        "id": "s",
                        "broker": "P",
                        "source": "1099-b",
                        "description": "Y",
                        "term": "short",
                        "proceedsCents": 100,
                        "costBasisCents": 0,
                        "covered": True,
                        "washSaleDisallowedCents": 0,
                    },
                    {
                        "id": "l",
                        "broker": "P",
                        "source": "1099-b",
                        "description": "X",
                        "term": "long",
                        "proceedsCents": 0,
                        "costBasisCents": 40,
                        "covered": True,
                        "washSaleDisallowedCents": 0,
                    },
                ],
                "form1099Divs": [
                    {"id": "d", "payer": "P", "box1aOrdinaryDividendsCents": 0, "box2aCapitalGainDistCents": 100, "box2dCollectiblesGainCents": 90}
                ],
            }
        }
    )
    return rows


def expected(c):
    i = c.get("input", {})
    p, s = i.get("scheduleCNetProfitCents", 0), i.get("spouseScheduleCNetProfitCents", 0)
    profits = [p, s, 0, 0]

    def index(obj):
        return int(obj.get("owner") == "spouse")

    for asset in i.get("form4562", {}).get("assets", []):
        profits[index(asset)] -= asset["section179ElectedCents"]
    if office := i.get("homeOffice"):
        profits[index(office)] -= office["squareFeet"] * 500
    if farm := i.get("scheduleF"):
        profits[2 + index(farm)] = farm["raisedProductsSalesCents"]
    se = [profits[j] + profits[j + 2] for j in range(2)]
    if clergy := i.get("clergyTax"):
        j = index(clergy)
        se[j] += -clergy.get("ministerialScheduleCProfitCents", se[j]) if clergy["form4361Approved"] else clergy["housingAllowanceCents"]
    wages = [sum(w["box1WagesCents"] for w in i.get("w2s", []) if index(w) == j) for j in range(2)]
    oil = i.get("oilGasBreaks", {}).get("properties", [{}])[0]
    working = oil.get("isWorkingInterest", False)
    if working:
        profits[0] = rated(oil["grossIncomeCents"], 85, 100, "cents")
    cap = rated(c.get("override", sum(wages) + oil["grossIncomeCents"]), 65, 100, "cents") if oil else None
    div = i.get("form1099Divs", [{}])[0]
    prior = i.get("priorLongTermLossCarryforwardCents", 0)
    short = i.get("priorShortTermLossCarryforwardCents", 0)
    def gains(term):
        return sum(r["proceedsCents"] - r["costBasisCents"] for r in i.get("capitalLots", []) if r["term"] == term)

    long = div.get("box2aCapitalGainDistCents", 0) - prior + gains("long")
    net = long - short + gains("short")
    rate = scalar(collectible(*map(IntVal, (div.get("box2dCollectiblesGainCents", 0), long, net, prior + max(0, short - gains("short"))))))
    home = 0
    if sale := i.get("homeSale"):
        gain = sale["salePriceCents"] - sale["adjustedBasisCents"]
        if conversion := i.get("involuntaryConversion"):
            gain = conversion["insuranceOrCondemnationProceedsCents"] - conversion["adjustedBasisCents"]
        elif i.get("form8824", {}).get("combinedSection121Exclusion"):
            gain = 0
        home = gain if not sale["isShortTerm"] or "involuntaryConversion" in i else 0
        net += gain
        long += home
    return dict(
        wages=[*wages, sum(wages)],
        profits=profits,
        activity=bool(p or s or working),
        net=sum(rated(x, 9235, 10000, "cents") for x in se if x > 0),
        ira=sum(r["box2aTaxableAmountCents"] - i["qcd"].get(r["owner"], {}).get("distributionCents", 0) for r in i.get("form1099Rs", [])),
        cap=cap,
        gain=net,
        long=long,
        home=home,
        rate=rate or None,
        ordinary=0,
        warnings=True,
    )

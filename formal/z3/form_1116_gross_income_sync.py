"""Form 1116 line 3e gross income from all sources, counted from receipts and gains instead of from the net lines of the return."""

from __future__ import annotations

from itertools import product

from z3 import BoolVal, If, Int, IntVal, Or

from capital_assets_sync_common import scalar
from common import ROUNDING_MODES, _line_signed, _max0, concrete_values, expect_counterexample, prove

__all__ = ["cases", "expected", "proof"]
CAPITAL_LOSS_LIMIT = 300_000
K1_CAPITAL = ("short", "long", "section1231")
K1_OPERATING = ("ordinary", "rental", "otherRental", "other")


def total(values):
    return sum(values, IntVal(0))


def loss(value):
    return _max0(-value)


def on_return(case, owner):
    """A separate return leaves out the spouse's activities."""
    return case["joint"] or owner == "primary"


class Ledger:
    """What each activity took in, what it gave up, and the net amount the return reports for it."""

    def __init__(self, case):
        self.case, self.receipts, self.costs = case, [], []
        self.net = {"scheduleC": IntVal(0), "scheduleE": IntVal(0), "capital": IntVal(0), "ordinary": IntVal(0)}
        self.business()
        self.business_costs = total(self.costs)
        self.rental()
        self.capital()

    def line(self, cents):
        return _line_signed(IntVal(cents) if isinstance(cents, int) else cents, self.case["mode"])

    def book(self, schedule, receipts, costs):
        self.receipts.append(receipts)
        self.costs.append(costs)
        self.net[schedule] = self.net[schedule] + receipts - costs

    def signed(self, schedule, net):
        """A net amount with no detail: a profit is the least it took in, and a loss took in nothing that is known."""
        self.book(schedule, _max0(net), loss(net))

    def business(self):
        case = self.case
        for owner in ("primary", "spouse"):
            facts = case["owners"][owner]
            if on_return(case, owner):
                self.book("scheduleC", self.line(facts["nec"]), self.line(facts["expenses"]))
            if on_return(case, case["manualOwner"] if owner == "primary" else "spouse"):
                self.signed("scheduleC", self.line(facts["manual"]))
        for shop in case["businesses"]:
            if on_return(case, shop["owner"]):
                linked = sum(cents for cents, owner, target in shop.get("linked", []) if owner == shop["owner"] and target is None)
                sold = self.line(shop["sales"] + linked) - self.line(shop["returns"]) - self.line(shop["goods"]) + self.line(shop["other"])
                self.book("scheduleC", sold, self.line(shop["expenses"]))
        for well in case["wells"]:
            if well["kind"] == "working":
                self.book("scheduleC", IntVal(well["gross"]), IntVal(well["costs"]))
        if case["farm"] is not None:
            self.book("ordinary", IntVal(case["farm"]["sales"]), IntVal(case["farm"]["expenses"]))

    def rental(self):
        case = self.case
        for home in case["properties"]:
            self.book("scheduleE", self.line(home["rents"]) + self.line(home["royalties"]), self.line(home["expenses"]))
        for activity in case["activities"]:
            self.signed("scheduleE", self.line(activity))
        if not case["activities"]:
            self.signed("scheduleE", self.line(case["manualRental"]))
        self.book("scheduleE", IntVal(case["miscRents"]) + IntVal(case["miscRoyalties"]), IntVal(0))
        for well in case["wells"]:
            if well["kind"] in ("royalty", "passive"):
                self.book("scheduleE", IntVal(well["gross"]), IntVal(well["costs"]))
        columns, moved, hidden = [], [], []
        for k1 in case["k1s"]:
            columns.append(self.line(k1["passive"]) + self.line(k1["nonpassive"]))
            moved.append(IntVal(k1["section1231"]))
            netted = IntVal(k1["passive"] + k1["nonpassive"] - k1["section1231"])
            before = _max0(netted)
            if k1["detail"] is not None:
                before = total(_max0(IntVal(k1["detail"][box])) for box in K1_OPERATING) + IntVal(k1["detail"]["guaranteed"])
            hidden.append(before - netted)
            self.book("scheduleE", IntVal(0), self.line(k1["passiveLoss"]) + self.line(k1["nonpassiveLoss"]))
        # Losses that the K-1 columns already netted come back as one rounded amount. The section 1231 part is a capital item.
        shown, losses = total(columns) - self.line(total(moved)), self.line(total(hidden))
        self.book("scheduleE", shown + losses, losses)

    def sales(self, term):
        """Rounded Form 8949 columns by reporting box: every sale, and only the sales with a gain."""
        everything, gains = [], []
        for box in range(3):
            rows = [lot for lot in self.case["lots"] if lot["term"] == term and lot["box"] == box]
            for column, wanted in ((everything, rows), (gains, [lot for lot in rows if lot["proceeds"] - lot["basis"] + lot["adjustment"] > 0])):
                column.append([self.line(total(IntVal(lot[key]) for lot in wanted)) for key in ("proceeds", "basis", "adjustment")])
        return [total(columns) for columns in zip(*everything, strict=True)], total(p - b + a for p, b, a in gains)

    def capital(self):
        case = self.case
        self.columns = {}
        for term in ("short", "long"):
            self.columns[term], gains = self.sales(term)
            proceeds, basis, adjustment = self.columns[term]
            self.book("capital", gains, gains - (proceeds - basis + adjustment))
            self.book("capital", IntVal(0), self.line(case["carryover"][term]))
        self.k1_capital = {}
        for kind in K1_CAPITAL:
            routed = [k1["capital"][kind] for k1 in case["k1s"] if k1["detail"] is not None]
            entered = case["enteredK1"][kind]
            self.k1_capital[kind] = entered + sum(item["allowed"] for item in routed)
            before = self.line(_max0(IntVal(entered)) + total(_max0(IntVal(item["reported"])) for item in routed))
            self.book("capital", before, before - self.line(self.k1_capital[kind]))
        futures = case["futures"]
        if futures is not None:
            self.book("capital", IntVal(futures["gains"]), IntVal(futures["losses"]))
            self.signed("capital", IntVal(futures["adjustments"]))
        for cents in case["specialLosses"]:
            self.book("capital", IntVal(0), IntVal(cents))
        self.book("ordinary", IntVal(0), IntVal(case["smallBusinessStockLoss"]))
        casualty = case["casualty"]
        if casualty is not None:
            self.book("capital", IntVal(casualty["personalGains"]), IntVal(casualty["personalLosses"]))
            self.book("capital", IntVal(casualty["businessGains"]), IntVal(casualty["businessLosses"]))
        for entry in case["tradingEntries"]:
            self.signed("ordinary", IntVal(entry))
        combined = self.net["capital"]
        self.allowed = If(combined < -CAPITAL_LOSS_LIMIT, IntVal(-CAPITAL_LOSS_LIMIT), combined)

    def gross(self):
        return IntVal(self.case["wages"]) + total(self.receipts)

    def reported(self):
        """Total income on the return, after the net operating loss and before-limit business loss lines that gross income ignores."""
        net = self.net
        lines = IntVal(self.case["wages"]) + net["scheduleC"] + net["scheduleE"] + net["ordinary"] + self.allowed
        return lines - IntVal(self.case["operatingLoss"]) + IntVal(self.case["excessBusinessLoss"])


def estimates_used(case):
    """Net-only entries whose gross receipts the return does not show."""
    def moved(values):
        return Or(BoolVal(False), *[IntVal(value) != 0 for value in values])

    k1s = [IntVal(k1[column]) > 0 for k1 in case["k1s"] for column in ("passive", "passiveLoss", "nonpassive", "nonpassiveLoss")]
    return {
        "scheduleC": moved([case["owners"]["primary"]["manual"], case["owners"]["spouse"]["manual"]]),
        "scheduleE": moved([case["manualRental"], *case["activities"]]), "scheduleK1": Or(BoolVal(False), *k1s),
    }


def proof():
    taken, spent, signed, spare = (Int(f"fgi_{name}") for name in ("taken", "spent", "signed", "spare"))
    capital, other, operating_loss = (Int(f"fgi_{name}") for name in ("capital", "other", "operating_loss"))
    facts = [taken >= 0, spent >= 0, spare >= 0, other >= 0, operating_loss >= 0]
    allowed = If(capital < -CAPITAL_LOSS_LIMIT, IntVal(-CAPITAL_LOSS_LIMIT), capital)
    for mode in ROUNDING_MODES:
        def line(cents, mode=mode):
            return _line_signed(cents, mode)

        profit = line(taken) - line(spent) + line(signed)
        income = line(other) + profit + allowed - operating_loss
        gross = line(other) + line(taken) + _max0(line(signed)) + _max0(capital)
        restored = income + operating_loss + line(spent) + loss(line(signed)) + (capital - allowed) + loss(capital)
        prove(f"adding back each deduction, loss and carryforward leaves only receipts and gains ({mode})", [*facts, restored != gross])
        prove(f"gross income is never below the income that is left after deductions ({mode})", [*facts, gross < income])
        cheaper = line(other) + (line(taken) - line(spare) + line(signed)) + line(spare) + loss(line(signed))
        prove(f"spending more does not change gross income ({mode})", [
            *facts, cheaper != line(other) + profit + line(spent) + loss(line(signed)),
        ])
    expect_counterexample("the net line of the return is not gross income", [*facts, taken - spent != taken])
    expect_counterexample("the $3,000 loss limit hides the rest of a capital loss", [allowed + loss(capital) != _max0(capital), capital < 0])


def expected(case):
    ledger = Ledger(case)
    return concrete_values({
        "grossIncomeCents": ledger.gross(), "businessDeductionsCents": ledger.business_costs, **estimates_used(case),
    })


def _case(**changes):
    empty = {"nec": 0, "expenses": 0, "manual": 0}
    return {
        "mode": "cents", "joint": True, "manualOwner": "primary", "owners": {"primary": empty, "spouse": empty}, "businesses": [], "wells": [],
        "farm": None, "properties": [], "activities": [], "manualRental": 0, "miscRents": 0, "miscRoyalties": 0, "k1s": [], "lots": [],
        "carryover": {"short": 0, "long": 0}, "enteredK1": dict.fromkeys(K1_CAPITAL, 0), "futures": None, "specialLosses": [0, 0],
        "smallBusinessStockLoss": 0, "casualty": None, "tradingEntries": [], "wages": 5_000_000, "operatingLoss": 0, "excessBusinessLoss": 0,
        **changes,
    }


def _owner(**changes):
    return {"nec": 0, "expenses": 0, "manual": 0, **changes}


def _k1(passive=0, nonpassive=0, *, section1231=0, gain1231=None, detail=None, passive_loss=0, nonpassive_loss=0, **capital):
    boxes = None if detail is None else {**dict.fromkeys((*K1_OPERATING, "guaranteed"), 0), **detail}
    return {
        "passive": passive, "nonpassive": nonpassive, "section1231": section1231, "detail": boxes, "passiveLoss": passive_loss, "nonpassiveLoss": nonpassive_loss,
        "capital": {kind: {**capital, "section1231": gain1231}.get(kind) or {"reported": 0, "allowed": 0} for kind in K1_CAPITAL},
    }


def _lot(term, box, proceeds, basis, adjustment=0):
    return {"term": term, "box": box, "proceeds": proceeds, "basis": basis, "adjustment": adjustment}


def _everything():
    shop = {"owner": "primary", "sales": 900_151, "returns": 10_049, "goods": 200_050, "other": 5_051, "expenses": 300_149}
    details = {"ordinary": 40_051, "rental": -90_049, "otherRental": 3_051, "other": -2_049, "guaranteed": 7_150}
    return {
        "owners": {"primary": _owner(nec=700_051, expenses=100_049, manual=-30_151), "spouse": _owner(nec=300_050, expenses=20_051, manual=12_049)},
        "businesses": [shop, {**shop, "owner": "spouse", "sales": 1_100_049, "expenses": 1_500_051}],
        "wells": [{"kind": kind, "gross": gross, "costs": costs} for kind, gross, costs in (("working", 80_000, 30_000), ("royalty", 60_000, 5_000), ("passive", 40_000, 70_000), ("reported", 9_000, 100))],
        "farm": {"sales": 400_000, "expenses": 650_000},
        "properties": [{"rents": 500_051, "royalties": 0, "expenses": 700_049}, {"rents": 0, "royalties": 80_050, "expenses": 1_051}],
        "activities": [50_051, -120_049], "manualRental": 999_999, "miscRents": 11_000, "miscRoyalties": 12_000,
        "k1s": [
            _k1(20_051, 3_049, section1231=4_050), _k1(-50_051, 0), _k1(-40_151, -1_095, section1231=600, detail=details, passive_loss=2_050, nonpassive_loss=1_051,
                short={"reported": -5_051, "allowed": -2_000}, long={"reported": 9_051, "allowed": 9_051}, gain1231={"reported": -7_051, "allowed": -6_000}),
            _k1(1_051, 0, detail={"ordinary": 1_051}, short={"reported": 3_051, "allowed": 3_051}, long={"reported": -8_050, "allowed": -8_050}, gain1231={"reported": 4_051, "allowed": 4_051}),
        ],
        "lots": [_lot(term, box, proceeds + box * 1_000 + (7 if term == "long" else 0), basis, adjustment) for term in ("short", "long") for box in range(3)
                 for proceeds, basis, adjustment in ((100_049, 60_051, 0), (30_051, 90_049, 0), (50_030, 50_030 + box * 1_000 + (7 if term == "long" else 0), 0), (20_040, 25_049, 9_051))],
        "carryover": {"short": 70_051, "long": 90_049}, "enteredK1": {"short": 8_051, "long": -6_049, "section1231": 5_050},
        "futures": {"gains": 90_000, "losses": 130_000, "adjustments": 4_000}, "specialLosses": [15_000, 25_000], "smallBusinessStockLoss": 45_000,
        "casualty": {"personalGains": 30_000, "personalLosses": 20_000, "businessGains": 80_000, "businessLosses": 10_000},
        "tradingEntries": [60_000, -85_000], "operatingLoss": 333_000, "excessBusinessLoss": 77_000,
    }


def _facts():
    everything = _everything()
    rows = [_case(), _case(wages=0)]
    for mode, joint, manual_owner in product(ROUNDING_MODES, (True, False), ("primary", "spouse")):
        rows.append(_case(**everything, mode=mode, joint=joint, manualOwner=manual_owner))
        for key, value in everything.items():
            rows.append(_case(**{key: value}, mode=mode, joint=joint, manualOwner=manual_owner))
        rows.append(_case(**{**everything, "activities": []}, mode=mode, joint=joint, manualOwner=manual_owner))
    for cents in (1, -1, 50, -50):
        rows += [
            _case(owners={"primary": _owner(manual=cents), "spouse": _owner()}), _case(owners={"primary": _owner(), "spouse": _owner(manual=cents)}),
            _case(manualRental=cents), _case(activities=[cents]), _case(activities=[cents, 0]), _case(tradingEntries=[cents]), _case(activities=[0], manualRental=cents),
            _case(futures={"gains": 0, "losses": 0, "adjustments": cents}), _case(k1s=[_k1(cents, 0)]), _case(k1s=[_k1(0, cents)]),
        ]
    rows += [
        _case(activities=[0]), _case(k1s=[_k1()]), _case(k1s=[_k1(passive_loss=1)]), _case(k1s=[_k1(nonpassive_loss=1)]), _case(k1s=[_k1(), _k1(1)]),
        _case(k1s=[_k1(2, 2, passive_loss=2, nonpassive_loss=2)]), _case(lots=[_lot("short", 0, 1, 0)]), _case(lots=[_lot("long", 2, 0, 1)]),
        _case(mode="wholeDollar", lots=[_lot("short", 0, 100, 0), _lot("short", 0, 50, 20, -30)]),
        _case(lots=[_lot("short", 1, 0, 500_000)]), _case(carryover={"short": 0, "long": 900_000}),
    ]
    shop = {"owner": "primary", "sales": 149, "returns": 0, "goods": 0, "other": 0, "expenses": 0}
    slips = [(149, "primary", None), (2, "primary", None), (700, "spouse", None), (900, "primary", "missing")]
    rows += [_case(businesses=[{**shop, "linked": slips}], mode=mode, joint=joint) for mode in ROUNDING_MODES for joint in (True, False)]
    return rows


def _reported(case):
    ledger = Ledger(case)
    parts = {
        "totalIncomeCents": ledger.reported(), "scheduleCNetProfitCents": ledger.net["scheduleC"], "scheduleEOrdinaryIncomeCents": ledger.net["scheduleE"],
        "combinedCapitalGainLossCents": ledger.net["capital"], "allowableCapitalGainLossCents": ledger.allowed,
    }
    scalars = {}
    for owner in ("primary", "spouse"):
        facts, amount = case["owners"][owner], IntVal(0)
        if on_return(case, owner):
            amount = ledger.line(facts["nec"]) - ledger.line(facts["expenses"])
        if on_return(case, case["manualOwner"] if owner == "primary" else "spouse"):
            amount = amount + ledger.line(facts["manual"])
        scalars[owner] = {"profitCents": scalar(amount), "expensesCents": scalar(ledger.line(facts["expenses"])) if on_return(case, owner) else 0}
    columns = {term: [scalar(value) for value in values] for term, values in ledger.columns.items()}
    return {**concrete_values(parts), "owners": scalars, "columns": columns, "k1Capital": ledger.k1_capital}


def cases():
    return [{**case, "reported": _reported(case)} for case in _facts()]

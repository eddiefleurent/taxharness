"""Integer-cent laws for state Schedule E sources, deductions, and dispositions."""

from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Ints, IntVal, Not, Or

from common import ROUNDING_MODES, concrete_values, expect_counterexample, prove, z3_line, zmax
from state_anchor_definitions_graduated import STATE_SCHEDULE_HELPERS_ANCHORS
from state_helper_replay import check_anchors, replay


def _schedule(k1s, rentals, mode):
    def by_entity(entity):
        return sum(If(kind == entity, z3_line(ordinary, mode) + z3_line(passive, mode)
                      - z3_line(loss, mode) - z3_line(section179, mode) - z3_line(passive_loss, mode), 0)
                   for kind, ordinary, loss, section179, passive, passive_loss in k1s)

    return dict(
        k1PartnershipCents=by_entity(0),
        k1SCorpCents=by_entity(1),
        rentalNetCents=sum(z3_line(rents, mode) + z3_line(royalties, mode) - z3_line(expenses, mode)
                           - z3_line(depreciation, mode) for rents, royalties, expenses, depreciation in rentals),
    )


def _deduction(mfs, spouse, standard, itemized):
    mandatory = And(mfs, spouse)
    use_itemized = Or(mandatory, itemized > standard)
    return mandatory, dict(
        standardDeductionCents=If(mandatory, 0, standard),
        deductionCents=If(use_itemized, itemized, standard),
        usedItemized=use_itemized,
    )


def _disposition(lots, section1231, short, long, dividends, mode):
    net = sum((proceeds - basis + adjustment for proceeds, basis, adjustment in lots), IntVal(0))
    return z3_line(zmax(0, net + section1231 + short + long + sum(dividends)), mode)


def prove_state_schedule_helpers():
    check_anchors(STATE_SCHEDULE_HELPERS_ANCHORS)
    standard, itemized = Ints("deduction_standard deduction_itemized")
    mandatory, result = _deduction(Bool("deduction_mfs"), Bool("deduction_spouse"), standard, itemized)
    prove("mandatory MFS itemization overrides a larger standard deduction; ordinary ties prefer standard", [
        Not(And(
            Implies(mandatory, And(result["standardDeductionCents"] == 0, result["deductionCents"] == itemized, result["usedItemized"])),
            Implies(Not(mandatory), And(result["standardDeductionCents"] == standard, result["deductionCents"] >= standard,
                                        result["deductionCents"] >= itemized, result["usedItemized"] == (itemized > standard))),
        )),
    ])
    expect_counterexample("Choosing the larger deduction even when MFS itemization is mandatory", [
        mandatory, itemized >= 0, standard > itemized, result["deductionCents"] != standard,
    ])

    kind, ordinary, loss, expensing, passive, passive_loss, rent, royalty, expense, depreciation = Ints(
        "sched_kind sched_ordinary sched_loss sched_expensing sched_passive sched_passive_loss sched_rent sched_royalty sched_expense sched_depreciation"
    )
    proceeds, basis, adjustment, section1231, short, long, dividend = Ints(
        "disp_proceeds disp_basis disp_adjust disp_1231 disp_short disp_long disp_dividend"
    )
    for mode in ROUNDING_MODES:
        sources = _schedule([(kind, ordinary, loss, expensing, passive, passive_loss)], [(rent, royalty, expense, depreciation)], mode)
        extra_loss = _schedule([(kind, ordinary, loss + 100, expensing, passive, passive_loss)],
                               [(rent, royalty, expense + 100, depreciation)], mode)
        prove(f"Schedule E entity segregation and separate rental loss ({mode})", [
            kind >= 0, kind <= 1, loss >= 0, expense >= 0,
            Not(And(Implies(kind == 0, sources["k1SCorpCents"] == 0),
                    Implies(kind == 1, sources["k1PartnershipCents"] == 0),
                    sources["k1PartnershipCents"] + sources["k1SCorpCents"]
                    == extra_loss["k1PartnershipCents"] + extra_loss["k1SCorpCents"] + 100,
                    sources["rentalNetCents"] == extra_loss["rentalNetCents"] + 100)),
        ])
        net = proceeds - basis + adjustment + section1231 + short + long + dividend
        gain = _disposition([(proceeds, basis, adjustment)], section1231, short, long, [dividend], mode)
        more = _disposition([(proceeds, basis + 100, adjustment)], section1231, short, long, [dividend], mode)
        prove(f"Disposition gain cannot be negative or increase with basis ({mode})", [
            Not(And(gain >= 0, more <= gain, Implies(net <= 0, gain == 0),
                    Implies(net > 0, gain == z3_line(net, mode)))),
        ])


def cases():
    schedules = [
        dict(k1s=[], rentals=[]),
        dict(k1s=[["P", 451, 149, 50, 250, 51], ["S", 253, 101, 99, 49, 52], ["P", 12, 0, 0, 0, 0]],
             rentals=[[1550, 51, 51, 52], [49, 200, 424, 77]]),
        dict(k1s=[["S", 0, 51, 0, 0, 0]], rentals=[[49, 49, 499, 49]]),
        dict(),
    ]
    dispositions = [
        dict(lots=[], gains=[0, 0, 0], dividends=[]),
        dict(lots=[[289, 154, -15], [521, 234, 50]], gains=[651, 105, 305], dividends=[163, 19]),
        dict(lots=[[289, 444, -100]], gains=[25, -19, 45], dividends=[51]),
        dict(lots=[[145, 100, 1]], gains=[1, 1, 1], dividends=[1]),
    ]
    return [dict(mode=mode, **schedules[index % len(schedules)], **dispositions[index % len(dispositions)],
                 filing=filing, spouse=spouse, standard=standard, itemized=itemized)
            for mode in ROUNDING_MODES
            for index, (filing, spouse, (standard, itemized)) in enumerate(product(
                ("mfs", "mfj", "single"), (None, False, True), ((100, 99), (100, 100), (100, 101), (0, 0))
            ))]


def expected(vector):
    mode = vector["mode"]
    schedule = _schedule(
        [(IntVal(0 if kind == "P" else 1), *map(IntVal, amounts)) for kind, *amounts in vector.get("k1s", [])],
        [list(map(IntVal, row)) for row in vector.get("rentals", [])], mode,
    )
    mandatory, deduction = _deduction(vector["filing"] == "mfs", vector["spouse"] is True,
                                      IntVal(vector["standard"]), IntVal(vector["itemized"]))
    gain = _disposition([list(map(IntVal, row)) for row in vector["lots"]], *map(IntVal, vector["gains"]),
                        list(map(IntVal, vector["dividends"])), mode)
    return dict(schedule=concrete_values(schedule), deduction=concrete_values(deduction),
                **concrete_values(dict(mandatory=mandatory, gain=gain)))


def replay_state_schedule_helpers():
    replay(Path(__file__).with_name("bun_sync_state_schedule_helpers.js"), cases, expected)

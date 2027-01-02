"""Joint-spouse attribution and state AGI, step, and percentage worksheet laws."""

from itertools import product
from pathlib import Path

from z3 import And, Bool, If, Implies, Ints, IntVal, Not

from common import ROUNDING_MODES, concrete_values, expect_counterexample, prove, z3_apply, z3_line, zmax, zmin
from state_anchor_definitions_graduated import STATE_NORTHEAST_HELPERS_ANCHORS
from state_helper_replay import check_anchors, replay

POSITIVE_SPOUSE_FIELDS = (
    "spouseSeProfitCents", "spouseTaxableNonIraPensionCents", "spouseTaxableIraDistributionCents",
    "spouseCapitalGainLossCents", "spouseSocialSecurityTaxableCents",
)
NEGATIVE_SPOUSE_FIELDS = (
    "spouseDeductibleHalfSeTaxCents", "spouseSeRetirementDeductionCents", "spouseSeHealthInsuranceDeductionCents",
    "spouseEducatorDeductionCents", "spouseStudentLoanInterestDeductionCents", "spouseHsaDeductionCents",
    "spouseIraDeductionCents",
)


def _spouse(joint, surviving, total, attributed):
    spouse = zmin(zmax(0, total), zmax(0, attributed))
    return And(joint, Not(surviving)), dict(primaryCents=total - spouse, spouseCents=spouse)


def _agi(agi, interest, dividends, mode):
    treasury = z3_line(interest + dividends, mode)
    return treasury, zmax(0, agi - treasury)


def _steps(excess, width):
    return If(excess > 0, (excess + width - 1) / width, 0)


def _stepped(amount, start, width, step, maximum):
    return If(And(amount > start, width > 0), zmin(maximum, _steps(amount - start, width) * step), 0)


def _declining(agi, maximum, start, step):
    return zmax(0, maximum - _steps(agi - start, step) * step)


def _credit(tax, agi, bands, mode):
    rate = IntVal(0)
    for ceiling, percent in reversed(bands):
        rate = If(agi <= 100 * ceiling, percent, rate)
    return If(And(tax > 0, rate > 0), zmin(tax, z3_apply(tax, rate, IntVal(100), mode)), 0)


def _phase(amount, agi, start, width, mode):
    fifths = zmax(0, 5 - _steps(agi - start, width))
    return If(And(amount > 0, agi > start), z3_apply(amount, fifths, IntVal(5), mode), zmax(0, amount))


def prove_state_northeast_helpers():
    check_anchors(STATE_NORTHEAST_HELPERS_ANCHORS)
    total, attributed, agi, interest, dividends, tax = Ints("ne_total ne_attributed ne_agi ne_interest ne_dividends ne_tax")
    joint, surviving = Bool("ne_joint"), Bool("ne_surviving")
    applies, portions = _spouse(joint, surviving, total, attributed)
    spouse, primary = portions["spouseCents"], portions["primaryCents"]
    prove("Joint spouse attribution conserves AGI and clamps only the spouse portion", [
        Not(And(Implies(surviving, Not(applies)), Implies(joint & Not(surviving), applies),
                primary + spouse == total, spouse >= 0, spouse <= zmax(0, total),
                Implies(attributed <= 0, spouse == 0), Implies(And(total >= 0, attributed >= total), spouse == total))),
    ])
    start, amount, step, maximum = Ints("ne_start ne_amount ne_step ne_maximum")
    width = IntVal(137)
    expect_counterexample("Floor rounding misses the first occupied step", [
        step > 0, maximum >= step, amount == start + 1,
        _stepped(amount, start, width, step, maximum) != ((amount - start) / width) * step,
    ])
    for width in map(IntVal, (1, 137, 100_000)):
        stepped = _stepped(amount, start, width, step, maximum)
        prove(f"Step increases at the first cent of each band and stays capped ({width})", [
            step >= 0, maximum >= 0,
            Not(And(stepped >= 0, stepped <= maximum, Implies(amount <= start, stepped == 0),
                    Implies(And(amount > start, amount <= start + width), stepped == zmin(maximum, step)),
                    _stepped(amount + 1, start, width, step, maximum) >= stepped)),
        ])
        decline = _declining(agi, maximum, start, width)
        prove(f"Declining exemption is conserved below threshold and never rises ({width})", [
            maximum >= 0, Not(And(decline >= 0, decline <= maximum, Implies(agi <= start, decline == maximum),
                                _declining(agi + 1, maximum, start, width) <= decline)),
        ])
    for mode in ROUNDING_MODES:
        treasury, state = _agi(agi, interest, dividends, mode)
        credit = _credit(tax, agi, [(10, 80), (20, 40)], mode)
        prove(f"State AGI excludes Treasury receipts and a band credit cannot exceed tax ({mode})", [
            Not(And(state >= 0, Implies(agi >= treasury, state + treasury == agi),
                    Implies(agi < treasury, state == 0), credit >= 0, credit <= zmax(0, tax),
                    Implies(agi > 2000, credit == 0))),
        ])
        width = IntVal(137)
        # Enumerate the five possible reductions, keeping all eligible amounts symbolic.
        for band in range(6):
            phase = _phase(amount, agi, start, width, mode)
            domain = [agi <= start] if band == 0 else [agi > start + (band - 1) * width]
            if 0 < band < 5:
                domain.append(agi <= start + band * width)
            target = amount if band == 0 else z3_apply(amount, IntVal(5 - band), IntVal(5), mode)
            prove(f"Phaseout fifths match statutory bands ({mode}, {band})", [amount >= 0, *domain, phase != target])


def cases():
    federal = {field: (index + 1) * 73 for index, field in enumerate(POSITIVE_SPOUSE_FIELDS + NEGATIVE_SPOUSE_FIELDS)}
    portions = (
        dict(filing="mfj", w2s=[["primary", 9000], ["spouse", 4242], ["spouse", 112]], federal=federal, total=9000, subtract=175),
        dict(filing="mfj", w2s=[["spouse", 500]], federal={}, total=40, subtract=0),
        dict(filing="mfj", w2s=[["spouse", 499]], federal={}, total=1000, subtract=0),
        dict(filing="mfj", w2s=[["primary", 99]], federal={}, total=150, subtract=20),
        dict(filing="mfj", w2s=[["spouse", 499]], federal={}, total=-63, subtract=0),
        dict(filing="mfj", surviving=True, w2s=[["spouse", 499]], federal={}, total=1000, subtract=0),
        dict(filing="mfs", w2s=[["spouse", 499]], federal={}, total=1000, subtract=0),
    )
    scenarios = (
        dict(agi=-51, treasury=[75, 74], stepped=[500, 100, 199, 53, 52], declining=[1001, 100, 500, 500],
             credit=dict(tax=0, agi=0, ceilings=[dict(upToDollars=10, rate=70)]), phase=[-49, 50, 20, 10]),
        dict(agi=600, treasury=[25, 25], stepped=[100, 100, 25, 33, 400], declining=[100, 500, 100, 75],
             credit=dict(tax=147, agi=1000, ceilings=[dict(upToDollars=10, rate=31), dict(upToDollars=20, rate=71)]), phase=[201, 100, 100, 99]),
        dict(agi=150, treasury=[150, 55], stepped=[101, 100, 25, 33, 400], declining=[101, 500, 100, 75],
             credit=dict(tax=149, agi=1001, ceilings=[dict(upToDollars=10, rate=31), dict(upToDollars=20, rate=71)]), phase=[201, 101, 100, 99]),
        dict(agi=123, treasury=[50, 49], stepped=[125, 100, 25, 33, 400], declining=[175, 500, 100, 75],
             credit=dict(tax=149, agi=2001, ceilings=[dict(upToDollars=10, rate=31), dict(upToDollars=20, rate=71)]), phase=[113, 200, 100, 99]),
        dict(agi=100, treasury=[0, 0], stepped=[126, 100, 25, 33, 400], declining=[176, 500, 100, 75],
             credit=dict(tax=150, agi=2000, ceilings=[dict(upToDollars=20, rate=100)]), phase=[51, 599, 100, 99]),
        dict(agi=100, treasury=[0, 0], stepped=[126, 100, 0, 33, 400], declining=[170, 20, 100, 75],
             credit=dict(tax=35, agi=0, ceilings=[dict(upToDollars=10, rate=200)]), phase=[50, 496, 100, 99]),
        dict(agi=800, treasury=[100, 200], stepped=[126, 100, -1, 33, 400], declining=[99, 100, 100, 75],
             credit=dict(tax=150, agi=0, ceilings=[dict(upToDollars=10, rate=0), dict(upToDollars=20, rate=50)]), phase=[0, 500, 100, 99]),
        dict(agi=151, treasury=[75, 76], stepped=[99, 100, 25, 33, 400], declining=[0, 0, 100, 75],
             credit=dict(tax=149, agi=0, ceilings=[]), phase=[151, 0, 100, 99]),
        dict(agi=120, treasury=[0, 0], stepped=[2, 1, 1, 2, 10], declining=[0, 0, 100, 75],
             credit=dict(tax=1, agi=0, ceilings=[dict(upToDollars=10, rate=100)]), phase=[1, 150, 100, 100]),
        dict(agi=120, treasury=[0, 0], stepped=[2, 1, 2, 2, 10], declining=[0, 0, 100, 75],
             credit=dict(tax=250, agi=0, ceilings=[dict(upToDollars=10, rate=1)]), phase=[0, 150, 100, 0]),
        dict(agi=120, treasury=[0, 0], stepped=[2, 1, 2, 2, 10], declining=[0, 0, 100, 75],
             credit=dict(tax=250, agi=0, ceilings=[dict(upToDollars=10, rate=1)]), phase=[75, 150, 100, 0]),
        dict(agi=120, treasury=[0, 0], stepped=[1, 1, 2, 2, -1], declining=[0, 0, 100, 75],
             credit=dict(tax=0, agi=0, ceilings=[dict(upToDollars=10, rate=100)]), phase=[75, 150, 100, 0]),
    )
    return [dict(mode=mode, **portion, **scenario) for mode, portion, scenario in product(ROUNDING_MODES, portions, scenarios)]


def expected(vector):
    federal, mode = vector["federal"], vector["mode"]
    attributed = sum((If(owner == "spouse", IntVal(amount), 0) for owner, amount in vector["w2s"]), IntVal(0))
    attributed += sum(IntVal(federal.get(field, 0)) for field in POSITIVE_SPOUSE_FIELDS)
    attributed -= sum(IntVal(federal.get(field, 0)) for field in NEGATIVE_SPOUSE_FIELDS) + IntVal(vector["subtract"])
    applies, portions = _spouse(vector["filing"] == "mfj", vector.get("surviving", False), IntVal(vector["total"]), attributed)
    treasury, agi = _agi(IntVal(vector["agi"]), *map(IntVal, vector["treasury"]), mode)
    credit = vector["credit"]
    bands = [(band["upToDollars"], band["rate"]) for band in credit["ceilings"]]
    amount, phase_agi, start, width = map(IntVal, vector["phase"])
    phase_error = And(amount > 0, phase_agi > start, width <= 0)
    result = concrete_values(dict(
        joint=applies, treasury=treasury, agi=agi,
        stepped=_stepped(*map(IntVal, vector["stepped"])),
        declining=_declining(*map(IntVal, vector["declining"])),
        credit=_credit(IntVal(credit["tax"]), IntVal(credit["agi"]), bands, mode),
        phaseError=phase_error, phase=If(phase_error, 0, _phase(amount, phase_agi, start, width, mode)),
    ))
    result["portions"] = concrete_values(portions) if result.pop("joint") else None
    if result.pop("phaseError"):
        result["phase"] = "RangeError"
    return result


def replay_state_northeast_helpers():
    replay(Path(__file__).with_name("bun_sync_state_northeast_helpers.js"), cases, expected)

"""Schedule D Parts I-III: printed lines, IRC 1222 netting, 1231(a)/(c), 1211(b), 1212(b) and per-owner wash sale chains."""

from __future__ import annotations

from z3 import And, Bool, BoolVal, If, Ints, IntVal, Not, Sum

import wash_matching_sync
from capital_assets_sync_common import own_ids
from common import _line_signed, concrete_values, expect_counterexample, prove
from form_8949_adjustments import form_8949_adjustments_expected
from pass_through_gains import pass_through_gains_expected, section_1231_netting
from schedule_d import schedule_d_model
from schedule_d_sync_cases import schedule_d_sync_cases as cases

__all__ = ["cases", "expected", "proof"]
LOSS_LIMITS = {"single": 300_000, "hoh": 300_000, "mfj": 300_000, "mfs": 150_000}
GAIN_FORMS = ("form6252", "form8824", "involuntaryConversion", "form4684", "qofInclusion", "giftAnnuity")
LOSS_FORMS = ("section1244", "capitalLossSpecial")
PRINTED_LINES = 3


def total(values):
    return Sum([IntVal(0), *values])


def printed_column(rows, mode, *, round_each_lot=False):
    """Schedule D lines 1b/8b, 2/9 and 3/10 each round their own Form 8949 total, never the separate lots."""
    if round_each_lot:
        return total([_line_signed(amount, mode) for _, amount in rows])
    return total([_line_signed(total([amount for line, amount in rows if line == printed]), mode) for printed in range(PRINTED_LINES)])


def net_part(proceeds, basis, adjustments, entries, carryover, *, add_carryover=False):
    """Schedule D line 7 or 15: the carryover arrives as a positive amount and is always a loss."""
    return proceeds - basis + adjustments + total(entries) + (carryover if add_carryover else -carryover)


def loss_on_line_21(combined, limit, *, limited=True):
    """IRC 1211(b): losses beyond gains offset at most $3,000 of other income, $1,500 on a separate return."""
    return If(combined < -limit, -limit, combined) if limited else combined


def owned_losses(links, *, keep_all=False):
    """Disallowed losses that belong on this return when the spouse files separately."""
    return total([amount if keep_all else If(spouse, 0, amount) for amount, spouse in links])


def prove_printed_columns():
    amounts = list(Ints("sds_lot_a sds_lot_b sds_lot_c sds_lot_d"))
    exact = total(amounts)
    for spread in ((0, 0, 0, 0), (0, 0, 1, 2), (0, 1, 1, 2)):
        rows = list(zip(spread, amounts, strict=True))
        used = len(set(spread))
        rounded = printed_column(rows, "wholeDollar")
        prove(f"Schedule D rounds once per printed line {spread}", [
            Not(And(rounded % 100 == 0, rounded - exact <= 50 * used, exact - rounded <= 50 * used, printed_column(rows, "cents") == exact)),
        ])
        each = printed_column(rows, "wholeDollar", round_each_lot=True)
        expect_counterexample(f"Schedule D rounding every lot drifts {spread}", [each - exact > 50 * used])


def prove_netting():
    st_gain, lt_gain, st_carry, lt_carry, business, casualty, lookback, limit = Ints(
        "sds_st sds_lt sds_st_carry sds_lt_carry sds_4797 sds_4684 sds_lookback sds_limit"
    )
    domain = [st_carry >= 0, lt_carry >= 0, lookback >= 0, limit > 0]
    split = section_1231_netting(business + casualty, lookback)
    zero = IntVal(0)
    short = net_part(st_gain, zero, zero, [], st_carry)
    long = net_part(lt_gain, zero, zero, [split["scheduleD"]], lt_carry)
    everything = st_gain + lt_gain + business + casualty - st_carry - lt_carry
    prove("Schedule D plus Form 4797 ordinary income accounts for every gain, loss and carryover", [
        *domain, Not(short + long + split["ordinary"] == everything),
    ])
    prove("a prior-year loss carryover never raises either part of Schedule D", [*domain, Not(And(short <= st_gain, long <= lt_gain + split["scheduleD"]))])
    added = net_part(st_gain, zero, zero, [], st_carry, add_carryover=True)
    expect_counterexample("carryover added as a gain", [*domain, added > st_gain])
    kept = section_1231_netting(business + casualty, lookback, lookback=False)
    expect_counterexample("IRC 1231(c) recapture skipped", [*domain, lookback > 0, kept["scheduleD"] > split["scheduleD"]])
    combined = short + long
    allowed = loss_on_line_21(combined, limit)
    prove("IRC 1211(b) keeps gains whole and caps only the net loss", [
        *domain, Not(And(allowed >= -limit, allowed >= combined, If(combined >= -limit, allowed == combined, allowed == -limit))),
    ])
    expect_counterexample("net capital loss deducted without the IRC 1211(b) limit", [*domain, loss_on_line_21(combined, limit, limited=False) < -limit])
    prove("line 21 matches the loss limit used by the capital loss carryover worksheet", [
        *domain, allowed != schedule_d_model(short, long, zero, limit)["allowable"],
    ])


def prove_owned_losses():
    amounts = list(Ints("sds_link_a sds_link_b sds_link_c"))
    owners = [Bool(f"sds_spouse_{name}") for name in "abc"]
    domain = [amount >= 0 for amount in amounts]
    mine = owned_losses(zip(amounts, owners, strict=True))
    theirs = owned_losses([(amount, Not(owner)) for amount, owner in zip(amounts, owners, strict=True)])
    prove("separate returns split wash sale losses by the seller without overlap", [*domain, Not(And(mine >= 0, theirs >= 0, mine + theirs == total(amounts)))])
    everything = owned_losses(zip(amounts, owners, strict=True), keep_all=True)
    expect_counterexample("both spouses report the same disallowed loss", [*domain, everything + theirs > total(amounts)])


def proof():
    prove_printed_columns()
    prove_netting()
    prove_owned_losses()


def printed_line(lot):
    """Part I and Part II order: basis reported to the IRS, basis not reported, no Form 1099-B or 1099-DA."""
    if not lot["reportedOn1099B"]:
        return 2
    return 0 if lot["covered"] else 1


def printed_lot(lot):
    line = printed_line(lot)
    found = form_8949_adjustments_expected({"kind": "lot", **lot})
    wash = found["effectiveWashSaleCents"]
    adjustment = found["form8949AdjustmentCents"]
    if line == 1 and found["form8949AdjustmentCode"] in ("B", "BW"):
        adjustment = wash
    basis = lot["proceedsCents"] + adjustment - found["form8949GainLossCents"]
    return line, lot["proceedsCents"], basis, wash, adjustment


def printed_part(lots, term, mode):
    rows = [printed_lot(lot) for lot in lots if lot["term"] == term.lower()]
    prefix = f"{term.lower()}Term"
    return {
        f"{prefix}{name}Cents": printed_column([(row[0], IntVal(row[index])) for row in rows], mode)
        for index, name in enumerate(("Proceeds", "Basis", "WashSales", "Adjustments"), start=1)
    }


def summary_expected(case):
    mode, extras = case["mode"], case.get("extras", {})
    routed = pass_through_gains_expected({
        "sCorps": case["sCorps"], "partnerships": case["partnerships"], "net1231": 0, "prior": 0, "passiveIncome": 0, "passiveGains": [],
    })["basis"]
    out, optional, nets = {}, {}, {}
    business = _line_signed(IntVal(case["form4797"]), mode) + _line_signed(IntVal(extras.get("form4684Section1231GainCents", 0)), mode)
    split = section_1231_netting(business, _line_signed(IntVal(case["prior1231"]), mode))
    home_keys = {"Short": "homeSaleShortTermGainCents", "Long": "homeSaleTaxableGainCents"}
    for index, term in enumerate(("Short", "Long")):
        prefix = f"{term.lower()}Term"
        part = printed_part(case["lots"], term, mode)
        k1 = _line_signed(IntVal(case["k1"][index]), mode)
        optional[f"passThroughBasis{term}TermGainCents"] = _line_signed(IntVal(routed[index]), mode)
        optional[home_keys[term]] = IntVal(case.get("homeSale", (0, 0))[index])
        reported = [*(f"{form}{term}TermGainCents" for form in GAIN_FORMS), f"form6781{term}TermGainLossCents", *(f"{form}{term}TermLossCents" for form in LOSS_FORMS)]
        optional.update({key: IntVal(extras.get(key, 0)) for key in reported})
        entries = [k1, *(value for key, value in optional.items() if f"{term}Term" in key or key == home_keys[term])]
        if term == "Long":
            entries += [split["scheduleD"], IntVal(case["distributions"])]
        nets[term] = net_part(
            part[f"{prefix}ProceedsCents"], part[f"{prefix}BasisCents"], part[f"{prefix}AdjustmentsCents"],
            entries, _line_signed(IntVal(case["carryovers"][index]), mode),
        )
        out.update({**part, f"k1{term}TermGainLossCents": k1, f"net{term}TermGainLossCents": nets[term]})
    limit = IntVal(LOSS_LIMITS[case["status"]])
    carried = schedule_d_model(nets["Short"], nets["Long"], IntVal(case["taxable"]), limit)
    values = concrete_values({
        **out,
        "form4797Section1231GainLossCents": split["scheduleD"],
        "capitalGainDistributionsCents": IntVal(case["distributions"]),
        "combinedCapitalGainLossCents": nets["Short"] + nets["Long"],
        "allowableCapitalGainLossCents": loss_on_line_21(nets["Short"] + nets["Long"], limit),
        "shortTermCapitalLossCarryforwardCents": carried["st"],
        "longTermCapitalLossCarryforwardCents": carried["lt"],
        "capitalLossCarryforwardCents": carried["st"] + carried["lt"],
    })
    shown = concrete_values({**optional, "section1231RecapturedCents": split["recaptured"]})
    ordinary = split["ordinary"] + _line_signed(IntVal(routed[2]), mode)
    return {"summary": {**values, **{key: value for key, value in shown.items() if value != 0}}, **concrete_values({"ordinaryCents": ordinary})}


def owners_expected(case):
    found = wash_matching_sync.expected({"ledger": False, **{key: case[key] for key in ("lots", "buys", "roll") if key in case}})
    separate = not case["joint"]
    spouse = {lot["id"] for lot in own_ids(case["lots"]) if lot["owner"] == "spouse"}
    links = found["summary"]["links"] if found["summary"] else []
    later = found["summary"]["deferred"] if found["summary"] else []

    def mine(row):
        return not (separate and row["lossLotId"] in spouse)

    def owned(rows, key):
        return owned_losses([(IntVal(row[key]), BoolVal(not mine(row))) for row in rows])

    totals = concrete_values({
        "appliedDisallowedCents": owned(links, "disallowedLossCents"),
        "deferredBasisCarryforwardCents": owned(later, "basisAdjustmentCents"),
        "permanentIraDisallowedCents": owned([row for row in links if row["permanentDisallowance"]], "disallowedLossCents"),
    })
    kept = [row for row in links if mine(row)]
    return {
        "lots": [lot for lot in found["lots"] if not (separate and lot["owner"] == "spouse")],
        "wages": ["primary"] if separate else ["primary", "spouse"],
        "raw": links,
        "chains": {"links": kept, "deferred": [row for row in later if mine(row)], **totals} if kept else None,
        "rollover": found["rolled"],
        "contextReused": found["context"] if case["context"] else False,
    }


KINDS = {"summary": summary_expected, "owners": owners_expected}


def expected(case):
    return KINDS[case["kind"]](case)

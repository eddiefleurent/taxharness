"""Bounded Z3 proofs and concrete evaluator for confirmed filed-packet carryover rollover into CarryoverLedger."""

from __future__ import annotations

from z3 import And, Bool, Bools, BoolVal, If, Implies, Ints, IntVal, Not, Or

from common import concrete_values

FTC_YEARS = 10
CHARITY_YEARS = 5
CONSERVATION_YEARS = 15
SAFE_HARBOR_AGI_THRESHOLD_CENTS = {"single": 15_000_000, "mfj": 15_000_000, "hoh": 15_000_000, "mfs": 7_500_000}
JOINT_STATUSES = frozenset({"mfj"})


def vintage_live_model(target, origin, years: int, *, inclusive: bool = True):
    age = target - origin
    return And(target > origin, age <= years if inclusive else age < years)


def ledger_row_valid_model(source_year, origin, term: int):
    age = source_year + 1 - origin
    return And(age >= 1, age <= term)


def safe_harbor_model(tax, agi, threshold, *, strict: bool = True):
    high = agi > threshold if strict else agi >= threshold
    percent = If(high, IntVal(110), IntVal(100))
    return {"percent": percent, "required": (tax * percent + 50) / 100}


def harbor_hydration_model(
    tax_defined,
    agi_defined,
    status_defined,
    tax,
    agi,
    status,
    *,
    require_tax: bool = True,
    require_agi: bool = True,
    carry_status: bool = True,
):
    required = []
    if require_tax:
        required.append(tax_defined)
    if require_agi:
        required.append(agi_defined)
    confirmed = And(*required) if required else BoolVal(True)
    carried = And(confirmed, status_defined) if carry_status else BoolVal(False)
    return {
        "hydrated": confirmed,
        "tax": If(confirmed, tax, IntVal(-1)),
        "agi": If(confirmed, agi, IntVal(-1)),
        "status": If(carried, status, IntVal(-1)),
    }


def ledger_total_model(amounts, nol_pre, nol_post, spouse, joint, *, keep_spouse_always: bool = False):
    positive = [If(a > 0, a, IntVal(0)) for a in amounts]
    nol = If(nol_pre + nol_post > 0, nol_pre + nol_post, IntVal(0))
    spouse_kept = If(Or(joint, BoolVal(keep_spouse_always)), If(spouse > 0, spouse, IntVal(0)), IntVal(0))
    total = nol + spouse_kept
    rows = If(nol > 0, IntVal(1), IntVal(0)) + If(spouse_kept > 0, IntVal(1), IntVal(0))
    for value in positive:
        total = total + value
        rows = rows + If(value > 0, IntVal(1), IntVal(0))
    return {"total": total, "spouseKept": spouse_kept, "rows": rows}


VINTAGE_KINDS = {
    "passive": "ftcPassive", "general": "ftcGeneral", "foreign_branch": "ftcForeignBranch",
    "cash": "charityCash", "nonCash": "charityNonCash", "conservation": "charityConservation",
}


def _years(case: dict) -> int:
    if case["kind"] == "ftc":
        return FTC_YEARS
    return CONSERVATION_YEARS if case.get("charityKind") == "conservation" else CHARITY_YEARS


def _harbor_expected(case: dict) -> dict:
    tax = case.get("taxCents")
    agi = case.get("agiCents")
    status = case.get("status")
    confirmed = tax is not None and agi is not None
    result = {
        "safeHarborPresent": False,
        "hydratedTaxCents": tax if confirmed else None,
        "hydratedAgiCents": agi if confirmed else None,
        "hydratedStatus": status if confirmed else None,
        "percent": None,
        "requiredCents": None,
        "thresholdCents": None,
    }
    if not confirmed or status is None:
        return result
    threshold = SAFE_HARBOR_AGI_THRESHOLD_CENTS[status]
    vals = concrete_values(safe_harbor_model(IntVal(tax), IntVal(agi), IntVal(threshold)))
    result.update(
        safeHarborPresent=True,
        percent=vals["percent"],
        requiredCents=vals["required"],
        thresholdCents=threshold,
    )
    return result


def prior_packet_rollover_expected(case: dict) -> dict:
    if case["kind"] in ("ftc", "charity"):
        live = concrete_values({"k": vintage_live_model(IntVal(case["target"]), IntVal(case["originYear"]), _years(case))})["k"]
        kind = VINTAGE_KINDS[case.get("basket") or case.get("charityKind") or ""]
        return {"kinds": [kind] if live else [], "expiredWarning": not live}
    if case["kind"] in ("harbor", "harbor_partial"):
        return _harbor_expected(case)
    spouse = case["spouseIra"]
    joint = case["status"] in JOINT_STATUSES
    m = ledger_total_model(
        [IntVal(v) for v in case["amounts"]],
        IntVal(case["nolPre"]),
        IntVal(case["nolPost"]),
        IntVal(0 if spouse is None else spouse),
        BoolVal(joint),
    )
    vals = concrete_values(m)
    return {
        "ledgerTotalCents": vals["total"],
        "spouseIraCents": vals["spouseKept"],
        "rowCount": vals["rows"],
        "spouseDropped": spouse is not None and not joint,
        "passiveWarning": case["amounts"][6] > 0,
        "washWarning": False,
    }


def prove_prior_packet_rollover(prove, expect_counterexample) -> None:
    target, origin = Ints("ppTarget ppOrigin")
    year_domain = And(target >= 2001, target <= 2100, origin >= 1980, origin <= 2100)
    for label, years in (("Form 1116 vintage", FTC_YEARS), ("charitable vintage", CHARITY_YEARS), ("conservation vintage", CONSERVATION_YEARS)):
        prove(
            f"prior packet rollover keeps a {label} only when the CarryoverLedger accepts it as unexpired",
            [year_domain, Not(Implies(vintage_live_model(target, origin, years), ledger_row_valid_model(target - 1, origin, years)))],
        )
        prove(
            f"prior packet rollover never drops a live {label}",
            [year_domain, Not(Implies(ledger_row_valid_model(target - 1, origin, years), vintage_live_model(target, origin, years)))],
        )
    expect_counterexample(
        "vintage mutant using a strict age bound drops a final-year Form 1116 carryover",
        [year_domain, ledger_row_valid_model(target - 1, origin, FTC_YEARS), Not(vintage_live_model(target, origin, FTC_YEARS, inclusive=False))],
    )
    tax, agi, threshold = Ints("ppTax ppAgi ppThreshold")
    money = And(tax >= 0, tax <= 10**12, agi >= -(10**12), agi <= 10**12, threshold > 0, threshold <= 10**9)
    m = safe_harbor_model(tax, agi, threshold)
    prove(
        "Form 2210 prior-year safe harbor pays at least the prior-year tax and 110% only above the AGI threshold",
        [
            money,
            Not(
                And(
                    m["required"] >= tax,
                    Implies(agi <= threshold, m["required"] == tax),
                    Implies(agi > threshold, And(m["required"] * 10 - tax * 11 <= 5, tax * 11 - m["required"] * 10 <= 5)),
                )
            ),
        ],
    )
    loose = safe_harbor_model(tax, agi, threshold, strict=False)
    expect_counterexample(
        "safe-harbor mutant applies 110% at an AGI exactly equal to the threshold",
        [money, tax > 0, agi == threshold, loose["required"] != tax],
    )
    tax_defined, agi_defined, status_defined = Bools("ppHarborTaxDefined ppHarborAgiDefined ppHarborStatusDefined")
    harbor_tax, harbor_agi, harbor_status = Ints("ppHarborTax ppHarborAgi ppHarborStatus")
    hydration = harbor_hydration_model(
        tax_defined, agi_defined, status_defined, harbor_tax, harbor_agi, harbor_status,
    )
    prove(
        "prior packet hydrates Form 2210 prior-year tax and AGI only when both are confirmed",
        [
            Not(
                And(
                    Implies(hydration["hydrated"], And(tax_defined, agi_defined)),
                    Implies(And(tax_defined, agi_defined), hydration["hydrated"]),
                    Implies(hydration["hydrated"], And(hydration["tax"] == harbor_tax, hydration["agi"] == harbor_agi)),
                    Implies(Not(hydration["hydrated"]), And(hydration["tax"] == -1, hydration["agi"] == -1)),
                )
            )
        ],
    )
    prove(
        "prior packet carries prior-year filing status into hydrated Form 2210 when supplied",
        [
            Not(
                And(
                    Implies(And(hydration["hydrated"], status_defined), hydration["status"] == harbor_status),
                    Implies(Not(And(hydration["hydrated"], status_defined)), hydration["status"] == -1),
                )
            )
        ],
    )
    no_agi = harbor_hydration_model(
        tax_defined, agi_defined, status_defined, harbor_tax, harbor_agi, harbor_status, require_agi=False,
    )
    expect_counterexample(
        "safe-harbor hydration mutant accepts prior-year tax without prior-year AGI",
        [tax_defined, Not(agi_defined), no_agi["hydrated"], no_agi["tax"] == harbor_tax],
    )
    no_tax = harbor_hydration_model(
        tax_defined, agi_defined, status_defined, harbor_tax, harbor_agi, harbor_status, require_tax=False,
    )
    expect_counterexample(
        "safe-harbor hydration mutant accepts prior-year AGI without prior-year tax",
        [agi_defined, Not(tax_defined), no_tax["hydrated"], no_tax["agi"] == harbor_agi],
    )
    no_status = harbor_hydration_model(
        tax_defined, agi_defined, status_defined, harbor_tax, harbor_agi, harbor_status, carry_status=False,
    )
    expect_counterexample(
        "safe-harbor hydration mutant drops prior-year filing status",
        [tax_defined, agi_defined, status_defined, harbor_status >= 0, no_status["status"] != harbor_status],
    )
    a1, a2, a3, pre, post, spouse = Ints("ppA1 ppA2 ppA3 ppPre ppPost ppSpouse")
    joint = Bool("ppJoint")
    amounts = And(*[v >= 0 for v in (a1, a2, a3, pre, post, spouse)])
    ledger = ledger_total_model([a1, a2, a3], pre, post, spouse, joint)
    prove(
        "prior packet ledger conserves every confirmed nonnegative balance and drops spouse IRA basis off a joint return",
        [amounts, Not(And(ledger["total"] == a1 + a2 + a3 + pre + post + If(joint, spouse, IntVal(0)), Implies(Not(joint), ledger["spouseKept"] == 0)))],
    )
    leaky = ledger_total_model([a1, a2, a3], pre, post, spouse, joint, keep_spouse_always=True)
    expect_counterexample(
        "ledger mutant keeps spouse Form 8606 basis on a separate return",
        [amounts, Not(joint), spouse > 0, leaky["spouseKept"] != 0],
    )

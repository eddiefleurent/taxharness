"""Z3 model of the shared other-state tax credit kernels in `src/tax/states/`.

A resident state credits tax that another state charges on the same income. The credit is the
least of the resident worksheet cap, the other state's tax on that income, and what is left of
each state's tax. The model covers `ostc-drafts.ts`, `ostc-income-share.ts` and
`other-state-tax-credit.ts`; rounding, caps and ledgers are evaluated as Z3 terms.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from fractions import Fraction

from z3 import IntVal

from common import concrete_values, z3_apply, z3_line, zmax, zmin

EXCISE_ONLY = {"WA"}
REVERSE_PAIRS = {frozenset(pair.split(":")) for pair in ("AZ:CA", "AZ:IN", "AZ:OR", "AZ:VA", "CA:OR", "CA:VA", "IN:OR", "OR:VA")}
WAGE_AGREEMENTS = {frozenset(pair.split(":")) for pair in (
    "DC:MD", "DC:VA", "IL:KY", "IL:WI", "IN:KY", "IN:OH", "IN:PA", "IN:WI", "KY:OH", "KY:VA", "KY:WI", "KY:WV",
    "MD:PA", "MD:VA", "MD:WV", "MN:ND", "NJ:PA", "OH:PA", "OH:WV", "PA:VA", "PA:WV", "VA:WV",
)}
IN_RATES = {2022: 323, 2023: 315, 2024: 305, 2025: 300, 2026: 295}
PTET_REVIEW = {"AZ", "CA", "IL", "KY", "NJ", "NY"}
PTET_BARRED = {"AR", "DC", "WA"}
PTET_CAPPED_CREDIT = {"AZ", "CA", "MO", "WV"}
PTET_NO_CREDIT = {"AR", "DC", "GA", "NC", "PA", "SC", "WA", "WI"}


@dataclass(frozen=True)
class Form:
    """How one state's printed worksheet limits the credit."""

    basis: str = "state_agi"
    method: str = "proportional"
    scale: int | None = 10_000
    truncates: bool = False
    minimum: Fraction | None = None
    exact_below: Fraction | None = None
    compares_taxable: bool = False
    aggregates: bool = False
    excluded: frozenset = field(default_factory=frozenset)
    full_tax_sources: frozenset = field(default_factory=frozenset)


NO_OSTC_RULE_STATES = {"AK", "FL", "NH", "NV", "SD", "TN", "TX", "WY"}


def form_for(state: str | None, year: int = 2025) -> Form | None:
    if state is None or state in NO_OSTC_RULE_STATES:
        return None
    special = {
        "AR": Form(aggregates=True),
        "IL": Form(scale=1_000),
        "MN": Form(scale=100_000),
        "NJ": Form(scale=1_000_000),
        "MD": Form(scale=1_000_000, compares_taxable=True),
        "MO": Form(scale=1_000 if year == 2026 else 100, exact_below=Fraction(5, 1_000)),
        "OH": Form(truncates=True),
        "OR": Form(scale=1_000),
        "PA": Form(basis="taxable_income", method="flat", scale=None),
        "IN": Form(basis="taxable_income", method="flat", scale=None),
        "VA": Form(basis="taxable_income", scale=1_000, minimum=Fraction(1, 1_000), compares_taxable=True, excluded=frozenset({"DC"})),
        "WA": Form(method="washington", scale=None),
        "WI": Form(method="wisconsin", full_tax_sources=frozenset({"IA", "IL", "MI", "MN"})),
    }
    return special.get(state, Form())


def flat_rate(state: str, year: int) -> Fraction | None:
    return {"PA": Fraction(307, 10_000), "IN": Fraction(IN_RATES[year], 10_000)}.get(state)


def _value(term) -> int:
    return concrete_values({"value": term})["value"]


def least(*values: int) -> int:
    term = IntVal(values[0])
    for value in values[1:]:
        term = zmin(term, IntVal(value))
    return _value(term)


def floor0(value: int) -> int:
    return _value(zmax(IntVal(0), IntVal(value)))


def times(cents: int, rate: Fraction, mode: str) -> int:
    return _value(z3_apply(IntVal(cents), rate.numerator, rate.denominator, mode))


def line(cents: int, mode: str) -> int:
    return _value(z3_line(IntVal(cents), mode))


def ratio_of(row: dict) -> Fraction:
    return Fraction(*row["ratio"])


def printed_share(share: Fraction, scale: int, truncates: bool = False) -> Fraction:
    numerator = share.numerator * scale
    units = _value(IntVal(numerator) / share.denominator if truncates else z3_apply(IntVal(numerator), 1, share.denominator, "cents"))
    return Fraction(units, scale)


def tax_on_overlap(row: dict, overlap: Fraction, mode: str) -> int:
    share = ratio_of(row)
    return row["tax"] if overlap >= share else least(row["tax"], times(row["tax"], overlap / share, mode))


def income_base(row: dict, facts: dict) -> int:
    mode, agi = facts["mode"], facts.get("agi", 0)
    if row["state"] == "NC":
        agi = floor0(agi - row.get("treasury", 0) - line(facts.get("socialSecurity", 0), mode))
    if "base" in row:
        return row["base"]
    if row["residency"] == "full_year":
        return agi if row["state"] == "NC" else row["income"]
    return row["source"] if "source" in row else times(agi, ratio_of(row), mode)


def denominator(row: dict, form: Form | None, facts: dict) -> int:
    basis = facts.get("denominator", form.basis if form else "state_agi")
    if basis == "taxable_income":
        return row["taxable"]
    if basis == "federal_agi":
        if row["residency"] == "full_year":
            return facts["agi"]
        return row["source"] if "source" in row else times(facts["agi"], ratio_of(row), facts["mode"])
    return income_base(row, facts)


def tax_on_income(tax: int, income: int, total: int, mode: str, scale=None, truncates=False, minimum=None, exact_below=None) -> int:
    if income <= 0 or total <= 0 or tax <= 0:
        return 0
    share = Fraction(least(income, total), total)
    if scale is not None and (exact_below is None or share >= exact_below):
        share = printed_share(share, scale, truncates)
    if minimum is not None:
        share = max(minimum, share)
    return least(tax, times(tax, share, mode))


def claiming_tax(row: dict, other: str, income: int, form: Form | None, facts: dict) -> int:
    own = row.get("ownForm")
    if own is not None:
        return least(row["tax"], line(floor0(income * own["perCent"] + own["flat"].get(other, 0)), facts["mode"]))
    if form is not None and form.method == "washington":
        return floor0(row["tax"]) if income > 0 else 0
    limits = {} if form is None else dict(scale=form.scale, truncates=form.truncates, minimum=form.minimum, exact_below=form.exact_below)
    return tax_on_income(row["tax"], income, denominator(row, form, facts), facts["mode"], **limits)


def _flat_income_on_form(row: dict, other: dict, source: int, use_pre: bool) -> int | None:
    adjustment = other.get("flatBase", {}).get(row["state"])
    if adjustment and adjustment.get("unattributable") is True:
        return None
    identified = adjustment.get("w2AddbackCents", 0) if adjustment else 0
    other_worldwide = other.get("worldwide")
    if other_worldwide is not None and use_pre:
        other_worldwide = other_worldwide + other.get("ptetExclusion", 0)
    claiming_worldwide = row.get("worldwide")
    if other_worldwide is not None and claiming_worldwide is not None and other_worldwide - identified > claiming_worldwide:
        return None
    if not adjustment:
        return source
    box1 = adjustment["w2Box1Cents"]
    excluded = least(identified, floor0(source - box1))
    return floor0(source - excluded)


def income_on_form(row: dict, other: dict, form: Form | None, facts: dict, eligible_ptet: int = 0) -> int | None:
    entered = "enteredRatio" in other
    use_pre = not entered and eligible_ptet > 0 and "preExclusionSource" in other
    source = other["preExclusionSource"] if use_pre else other.get("enteredShare" if entered else "source")
    basis = facts.get("denominator", form.basis if form else None)
    has_worksheet = row.get("formBase", False) or "ownForm" in row or basis == "taxable_income"
    if source is None or row["residency"] != "full_year" or not has_worksheet or other.get("exempt", False):
        return None
    if form is None or form.method not in ("proportional", "flat") or (entered and form.truncates):
        return None
    if form.method == "flat":
        return _flat_income_on_form(row, other, source, use_pre)
    if not form.compares_taxable or other.get("status", "calculated") != "calculated":
        return source
    taxable = other["taxable"] + other.get("ptetExclusion", 0) if use_pre else other["taxable"]
    other_ratio = Fraction(*other["preExclusionRatio"]) if use_pre and "preExclusionRatio" in other else ratio_of(other)
    if taxable <= source:
        return taxable
    return least(source, times(taxable, other_ratio, facts["mode"]))


def ptet_paid(claimant: str, other: dict, entity: int | None, facts: dict, warnings: dict) -> tuple[int, int]:
    mode, state = facts["mode"], other["state"]
    elections = [row for row in facts.get("elections", ()) if row[0] == state]
    reported = line(entity, mode) if entity is not None else sum(line(paid, mode) for _, paid, _ in elections)
    code = "STATE_OSTC_PTET_DISALLOWED" if claimant in PTET_BARRED else "STATE_OSTC_PTET_SIMILARITY_REVIEW" if claimant in PTET_REVIEW else None
    if reported > 0 and code is not None and (claimant, state) not in warnings.setdefault("seen", set()):
        warnings["seen"].add((claimant, state))
        warnings.setdefault("codes", {}).setdefault(claimant, []).append(code)
    eligible = 0 if claimant in PTET_BARRED else floor0(reported)
    received = 0
    if elections and other.get("status", "calculated") == "calculated":
        received = 0 if state in PTET_NO_CREDIT else sum(line(owner, mode) for _, _, owner in elections)
        if state in PTET_CAPPED_CREDIT:
            received = least(received, floor0(other["tax"]))
    return eligible, eligible - received


def owes_other_state(other: dict, paid: int | None, eligible: int) -> bool:
    return paid is not None or eligible > 0 or (other.get("status", "calculated") == "calculated" and ratio_of(other) > 0 and other["tax"] > 0)


def leftover_after(remaining: int, credit: int, ptet_net: int) -> int:
    """Entity-level tax is used first; only the rest of the credit uses up the individual tax."""
    return remaining - least(remaining, floor0(credit - floor0(ptet_net)))


def credit_item(other: str, share, resident_tax: int, other_tax: int, credit: int, explicit: dict, paid: int | None, eligible: int, reverse: bool = False) -> dict:
    item = {"otherState": other, "overlapRatio": share, "residentTaxOnOverlapCents": resident_tax, "nonresidentTaxPaidOnOverlapCents": other_tax, "creditCents": credit}
    if reverse:
        item["reverseCredit"] = True
    if explicit.get("double") is not None:
        item["doubleTaxedIncomeCents"] = explicit["double"]
    if paid is not None:
        item["actualOtherStateTaxPaidCents"] = paid
    if eligible > 0:
        item["entityLevelPtetPaidCents"] = eligible
    return item


def settled_other(row: dict) -> dict:
    return {**row, "tax": row.get("taxPaid", row["tax"])}


def ratio_float(amount: int, total: int) -> float:
    return min(1, amount / total) if total > 0 else 0


def candidate(row: dict, draft: dict, explicit: dict, overlap: Fraction, remaining: dict, facts: dict, form: Form, warnings: dict) -> dict | None:
    other, mode, double = settled_other(draft), facts["mode"], explicit.get("double")
    if other["state"] in EXCISE_ONLY | form.excluded:
        return None
    eligible, net = ptet_paid(row["state"], other, explicit.get("entity"), facts, warnings)
    if not owes_other_state(other, explicit.get("paid"), eligible):
        return None
    paid = None if explicit.get("paid") is None else line(explicit["paid"], mode) + eligible
    income = double if double is not None else income_on_form(row, other, form, facts, eligible) if overlap > 0 else None
    if income is None or income <= 0:
        return None
    raw = tax_on_overlap(other, overlap, mode) if double is None else tax_on_income(other["tax"], income, income_base(other, facts), mode)
    other_tax = paid if paid is not None else floor0(raw + net)
    cap = floor0(least(other_tax, paid if paid is not None else floor0(remaining.get(other["state"], 0) + net)))
    if cap <= 0:
        return None
    share = float(overlap) if double is None else ratio_float(income, denominator(row, form, facts))
    out = {"explicitTaxPaid": paid} if paid is not None else {}
    out.update(eligiblePtetCents=eligible, ptetNetAdjustmentCents=net, incomeCents=income, overlapRatio=share, otherTaxOnOverlap=other_tax, maxOtherCredit=cap)
    named = {"double": "doubleTaxedIncomeCents", "paid": "actualOtherStateTaxPaidCents", "entity": "entityLevelPtetPaidCents"}
    out.update(otherState=other["state"], otherTaxCents=other["tax"], explicit={named[key]: value for key, value in explicit.items() if key in named and value is not None})
    return out


def largest_remainder(total: int, weights: list[int], rooms: list[int], unit: int) -> list[int]:
    """Whole units by weight; leftover units go round by size of remainder, never past a state's own cap."""
    units = total // unit
    shares = [_value(IntVal(units * weight) / sum(weights)) for weight in weights]
    order = sorted(range(len(weights)), key=lambda i: (-(units * weights[i] % sum(weights)), i))
    left = units - sum(shares)
    while left > 0:
        takers = [i for i in order if shares[i] < rooms[i] // unit][:left]
        if not takers:
            break
        for i in takers:
            shares[i] += 1
        left -= len(takers)
    return [share * unit for share in shares]


def aggregate(row: dict, found: list[dict], claim: dict, remaining: dict, credits: dict, facts: dict) -> None:
    own = row.get("group")
    if row.get("status", "calculated") != "calculated" or ratio_of(row) <= 0 or own is None:
        return
    mode, state = facts["mode"], row["state"]
    together = sum(item["incomeCents"] * own["perCent"] + own["flat"].get(item["otherState"], 0) for item in found)
    cap = least(row["tax"], line(floor0(together), mode))
    weights = [item["maxOtherCredit"] for item in found]
    total = floor0(least(cap, sum(weights), claim.get(state, 0)))
    if total <= 0:
        return
    unit = 100 if mode == "wholeDollar" else 1
    shares = largest_remainder(total, weights, weights, unit)
    if cap <= sum(weights):
        shown = largest_remainder(cap, weights, weights, unit)
    else:
        extra = largest_remainder(cap - sum(weights), weights, [cap] * len(weights), unit)
        shown = [weight + more for weight, more in zip(weights, extra, strict=True)]
    claim[state] = claim.get(state, 0) - total
    items = credits.setdefault(state, [])
    for item, credit, resident_tax in zip(found, shares, shown, strict=True):
        if credit <= 0:
            continue
        other, paid = item["otherState"], item.get("explicitTaxPaid")
        if paid is None:
            remaining[other] = leftover_after(remaining.get(other, 0), credit, item["ptetNetAdjustmentCents"])
        explicit = {"double": item["explicit"].get("doubleTaxedIncomeCents")}
        items.append(credit_item(other, item["overlapRatio"], resident_tax, item["otherTaxOnOverlap"], credit, explicit, paid, item["eligiblePtetCents"]))

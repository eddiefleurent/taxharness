"""Z3-backed model of which states credit which: pairs, reverse credits, part-year overlap and ledgers.

`credits_expected` mirrors one multi-state return. Residents claim against nonresident states in
alphabetical order, states with a reverse agreement give the credit on the nonresident return, and
two part-year states share only the income that both of them count.
"""

from __future__ import annotations

from fractions import Fraction
from itertools import combinations

import state_ostc_model as kernel
from state_ostc_model import EXCISE_ONLY, REVERSE_PAIRS, WAGE_AGREEMENTS, floor0, least, line, ratio_of, times

SMALLEST_PART_YEAR_OVERLAP = Fraction(1, 1_000)
EXPLICIT = ("double", "paid", "entity")


def is_reverse(a: str, b: str) -> bool:
    return frozenset((a, b)) in REVERSE_PAIRS


def has_investment_income(facts: dict) -> bool:
    return bool(facts.get("interest")) or "elections" in facts


def border_worksheet(claimant: dict, other: dict, double: int, facts: dict, counts: tuple[int, int]) -> bool:
    """Virginia Schedule OSC border-state rule for a return whose only income is border-state wages."""
    wages = dict(facts.get("w2s", ()))
    total = facts.get("agi", 0)
    return (
        claimant["state"] == "VA"
        and other["state"] in {"KY", "MD", "NC", "WV"}
        and claimant["residency"] == "full_year"
        and counts == (1, 1)
        and 0 < double <= claimant["taxable"]
        and not has_investment_income(facts)
        and total > 0
        and total >= facts.get("wages", 0)
        and set(state for state, cents in wages.items() if cents > 0) <= {other["state"]}
        and line(wages.get(other["state"], 0), facts["mode"]) >= max(total, double)
    )


class Ledger:
    """What is left of each state's tax, the credits found so far, and the flat-rate credit used."""

    def __init__(self, facts: dict, residents: list[dict], nonresidents: list[dict], mutant: str | None) -> None:
        self.facts, self.mutant = facts, mutant
        self.year = facts.get("year", 2025)
        self.counts = (len(residents), len(nonresidents))
        self.resident_tax = {row["state"]: row["tax"] for row in residents}
        self.nonresident_tax = {row["state"]: row["tax"] for row in nonresidents}
        self.flat_used: dict[str, int] = {}
        self.credits: dict[str, list[dict]] = {}
        self.warnings: dict = {}

    def pair(self, claimant: dict, draft: dict, claim: dict, remaining: dict, explicit: dict, reverse: bool, overlap: Fraction) -> None:
        facts, mode = self.facts, self.facts["mode"]
        other, form = kernel.settled_other(draft), kernel.form_for(claimant["state"], self.year)
        state, double = claimant["state"], explicit.get("double")
        if other["state"] in EXCISE_ONLY or (form and other["state"] in form.excluded):
            return
        if claimant.get("status", "calculated") != "calculated" or ratio_of(claimant) <= 0 or claimant["tax"] <= 0:
            return
        eligible, net = kernel.ptet_paid(state, other, explicit.get("entity"), facts, self.warnings)
        if not kernel.owes_other_state(other, explicit.get("paid"), eligible):
            return
        paid = None if explicit.get("paid") is None else line(explicit["paid"], mode) + eligible
        rate = kernel.flat_rate(state, self.year)
        if double is not None:
            resident_tax, other_tax, share = self.explicit_income(claimant, other, double, paid, net, form, rate)
            flat_applied, flat_fallback = rate is not None, False
        elif overlap > 0:
            resident_tax, other_tax, share, flat_applied, flat_fallback = self.ratio_income(
                claimant, other, overlap, paid, net, form, rate, eligible
            )
        else:
            return
        if form and other["state"] in form.full_tax_sources and double != 0:
            resident_tax = claimant["tax"]
        left = floor0(remaining[other["state"]] + net) if paid is None else paid
        credit = floor0(least(resident_tax, other_tax, claim[state], left))
        if self.mutant == "ignore_claim_ledger":
            credit = floor0(least(resident_tax, other_tax, left))
        if flat_applied and self.mutant != "ignore_flat_ledger":
            used = self.flat_used.get(state, 0)
            credit = least(credit, times(claimant["taxable"], rate, mode) - used)
            self.flat_used[state] = used + credit
        if credit <= 0:
            return
        if flat_fallback:
            self.warnings.setdefault("codes", {}).setdefault(state, []).append("STATE_OTHER_STATE_TAX_CREDIT_ESTIMATE")
        claim[state] -= credit
        if paid is None:
            remaining[other["state"]] = kernel.leftover_after(remaining[other["state"]], credit, net)
        if reverse:
            resident_tax, other_tax = other_tax, resident_tax
        item = kernel.credit_item(other["state"], share, resident_tax, other_tax, credit, explicit, paid, eligible, reverse)
        self.credits.setdefault(state, []).append(item)

    def explicit_income(self, claimant, other, double, paid, net, form, rate):
        facts, mode = self.facts, self.facts["mode"]
        scale = form.scale if form and form.method == "wisconsin" else None
        base = kernel.income_base(other, facts)
        if paid is None:
            other_tax = floor0(kernel.tax_on_income(other["tax"], double, base, mode, scale=scale) + net)
        else:
            other_tax = paid if scale is None else kernel.tax_on_income(paid, double, base, mode, scale=scale)
        if border_worksheet(claimant, other, double, facts, self.counts) and self.mutant != "skip_border_worksheet":
            return claimant["tax"], other_tax, 1
        if rate is not None:
            resident_tax = times(least(double, claimant["taxable"]), rate, mode)
        else:
            resident_tax = kernel.claiming_tax(claimant, other["state"], double, form, facts)
        return resident_tax, other_tax, kernel.ratio_float(double, kernel.denominator(claimant, form, facts))

    def ratio_income(self, claimant, other, overlap, paid, net, form, rate, eligible=0):
        facts, mode = self.facts, self.facts["mode"]
        income = kernel.income_on_form(claimant, other, form, facts, eligible)
        if income is None:
            resident_tax = kernel.tax_on_overlap(claimant, overlap, mode)
            share = float(overlap)
        elif rate is not None:
            resident_tax = times(least(income, claimant["taxable"]), rate, mode)
            share = kernel.ratio_float(income, kernel.denominator(claimant, form, facts))
        else:
            resident_tax = kernel.claiming_tax(claimant, other["state"], income, form, facts)
            share = kernel.ratio_float(income, kernel.denominator(claimant, form, facts))
        other_tax = paid if paid is not None else floor0(kernel.tax_on_overlap(other, overlap, mode) + net)
        flat_fallback = income is None and rate is not None and claimant["residency"] == "full_year"
        return resident_tax, other_tax, share, rate is not None and income is not None, flat_fallback


def _listed(row: dict, other: str) -> dict | None:
    return next((item for item in row.get("credits", ()) if item["otherState"] == other), None)


def _entered(resident: dict, nonresident: dict, only_nonresident: bool, only_resident: bool) -> dict:
    """Entries on the credit list come first, then the state row itself when it can mean only one pair."""
    sources = [_listed(resident, nonresident["state"]) or {}, _listed(nonresident, resident["state"]) or {}]
    rows = [nonresident] * only_resident + [resident] * only_nonresident
    found = {}
    for key in EXPLICIT:
        places = sources if key == "entity" else [*sources, *rows]
        found[key] = next((place[key] for place in places if place.get(key) is not None), None)
    return found


def _taxes_income(rows: list[dict]) -> list[dict]:
    return [row for row in rows if row["state"] not in EXCISE_ONLY]


def _has_eligible_ptet(claimant_state: str, other: dict, entity: int | None, facts: dict) -> bool:
    if "preExclusionRatio" not in other or claimant_state in kernel.PTET_BARRED:
        return False
    mode = facts["mode"]
    if entity is not None:
        return line(entity, mode) > 0
    return sum(line(paid, mode) for state, paid, *_ in facts.get("elections", ()) if state == other["state"]) > 0


def _res_nr_overlap(residents: list[dict], nonresidents: list[dict], res: dict, nr: dict, facts: dict) -> Fraction:
    if res["state"] in EXCISE_ONLY:
        return Fraction(0)
    only_nr, only_res = len(_taxes_income(nonresidents)) == 1, len(_taxes_income(residents)) == 1

    def nr_ratio(row: dict) -> Fraction:
        entity = _entered(res, row, only_nr, only_res).get("entity")
        return Fraction(*row["preExclusionRatio"]) if _has_eligible_ptet(res["state"], row, entity, facts) else ratio_of(row)

    resident_share = sum(map(ratio_of, _taxes_income(residents)), Fraction(0))
    other_share = sum((nr_ratio(row) for row in _taxes_income(nonresidents) if not row.get("exempt")), Fraction(0))
    counted_twice = min(max(resident_share + other_share - 1, Fraction(0)), resident_share, other_share)
    if counted_twice <= 0:
        return Fraction(0)
    return counted_twice * ratio_of(res) / resident_share * nr_ratio(nr) / other_share


def _nonresident_pairs(ledger: Ledger, residents: list[dict], nonresidents: list[dict], wage_only: bool) -> None:
    facts = ledger.facts
    only_nr = len(_taxes_income(nonresidents)) == 1
    for res in residents:
        only_res = len(residents) == 1 if res["state"] in EXCISE_ONLY else len(_taxes_income(residents)) == 1
        form = kernel.form_for(res["state"], ledger.year)
        together = (
            form is not None and form.aggregates and res["residency"] == "full_year" and "group" in res and len(nonresidents) > 1
        )
        found = []
        for nr in nonresidents:
            reverse = is_reverse(res["state"], nr["state"])
            explicit = _entered(res, nr, only_nr, only_res)
            agreement = frozenset((res["state"], nr["state"])) in WAGE_AGREEMENTS or nr["state"] == "DC"
            if agreement and (wage_only or nr.get("exempt")) and all(value is None for value in explicit.values()):
                continue
            overlap = _res_nr_overlap(residents, nonresidents, res, nr, facts)
            if together:
                item = kernel.candidate(res, nr, explicit, overlap, ledger.nonresident_tax, facts, form, ledger.warnings)
                found += [item] if item else []
            elif reverse and ledger.mutant != "ignore_reverse_agreement":
                ledger.pair(nr, res, ledger.nonresident_tax, ledger.resident_tax, explicit, True, overlap)
            else:
                ledger.pair(res, nr, ledger.resident_tax, ledger.nonresident_tax, explicit, False, overlap)
        if found:
            kernel.aggregate(res, found, ledger.resident_tax, ledger.nonresident_tax, ledger.credits, facts)


def _part_year_pairs(ledger: Ledger, part_years: list[dict], wage_shares: dict) -> None:
    counted = _taxes_income(part_years)
    tax = ledger.resident_tax
    for a, b in combinations(part_years, 2):
        listed = [(a, b, _listed(a, b["state"])), (b, a, _listed(b, a["state"]))]
        entered = [row for row in (a, b) if "double" in row or "paid" in row]
        pair_allows_top = len(part_years) == 2 if {a["state"], b["state"]} & EXCISE_ONLY else len(counted) == 2
        if any(item is not None for _, _, item in listed):
            for claimant, other, item in listed:
                if item is not None:
                    ledger.pair(claimant, other, tax, tax, item, False, Fraction(0))
        elif pair_allows_top and entered:
            claimant = entered[0]
            other = b if claimant is a else a
            explicit = {key: claimant.get(key, other.get(key)) for key in ("double", "paid")}
            ledger.pair(claimant, other, tax, tax, explicit, False, Fraction(0))
        elif not {a["state"], b["state"]} & EXCISE_ONLY:
            reverse = is_reverse(a["state"], b["state"])
            claimant, other = (b, a) if reverse else (a, b)
            other_ratio = (
                Fraction(*other["preExclusionRatio"])
                if _has_eligible_ptet(claimant["state"], other, None, ledger.facts)
                else ratio_of(other)
            )
            shares = [
                Fraction(*wage_shares[row["state"]]) if row["state"] in wage_shares
                else other_ratio if row["state"] == other["state"]
                else ratio_of(row)
                for row in counted
            ]
            excess = max(sum(shares, Fraction(0)) - 1, Fraction(0))
            if excess > SMALLEST_PART_YEAR_OVERLAP:
                ledger.pair(claimant, other, tax, tax, {}, reverse, min(excess, ratio_of(claimant), other_ratio))


PTET_EXCLUSION_STATES = {"AR", "GA", "LA", "NC", "NM", "OK", "SC", "WI"}
RATIO_ABOVE_ONE = {"CO", "NC", "NJ", "NY"}
STATE_W2_BOX12_ADDBACKS = {"CA": {"W"}, "NJ": {"E", "F", "G", "S", "W"}, "PA": {"D", "E", "F", "G", "S"}}
FLAT_OSTC_CLAIMANTS = ("IN", "PA")
HSA_DISALLOWING_STATES = {"CA", "NJ"}


def _sum_box12(w2s: list[tuple], codes: set[str], includes_spouse: bool, mode: str) -> int:
    def sum_owner(is_spouse: bool) -> int:
        total = sum(
            floor0(amt)
            for _, _, owner, entries in w2s
            if (owner == "spouse") == is_spouse
            for code, amt in entries
            if code.strip().upper() in codes
        )
        return line(total, mode)

    return sum_owner(False) + (sum_owner(True) if includes_spouse else 0)


def _flat_base_draft(row: dict, flat_claimants: list[str], facts: dict) -> dict:
    other_code = row["state"]
    other_codes = STATE_W2_BOX12_ADDBACKS.get(other_code)
    if row["residency"] != "nonresident" or row.get("exempt") or not other_codes or not flat_claimants:
        return {}
    mode = facts["mode"]
    includes_spouse = facts.get("filingStatus", "single") == "mfj" and not facts.get("qss", False)
    parsed = [
        (item[0], item[1], item[2] if len(item) > 2 else "primary", item[3] if len(item) > 3 else ())
        for item in facts.get("w2s", ())
    ]
    included = [w2 for w2 in parsed if includes_spouse or w2[2] != "spouse"]
    other_w2s = [w2 for w2 in included if w2[0].strip().upper() == other_code]
    non_other_w2s = [w2 for w2 in included if w2[0].strip().upper() != other_code]
    w2_box1 = line(sum(w2[1] for w2 in other_w2s), mode)
    direct_hsa = line(facts.get("hsaDeduction", 0), mode) if other_code in HSA_DISALLOWING_STATES else 0
    ca_lines = row.get("lines", ()) if other_code == "CA" else ()
    ca_additions = (
        next((amt for code, amt in ca_lines if code == "16"), 0) - next((amt for code, amt in ca_lines if code == "PTET-ADD"), 0)
        if other_code == "CA"
        else 0
    )
    by_claimant = {}
    for claimant in flat_claimants:
        if claimant == other_code:
            continue
        diff_codes = other_codes - STATE_W2_BOX12_ADDBACKS.get(claimant, set())
        w2_addback = _sum_box12(other_w2s, diff_codes, includes_spouse, mode)
        untagged = _sum_box12(non_other_w2s, diff_codes, includes_spouse, mode)
        ca_extra = (ca_additions - w2_addback) if other_code == "CA" else 0
        unattributable = untagged > 0 or direct_hsa > 0 or ca_extra > 0
        if unattributable or w2_addback > 0:
            by_claimant[claimant] = {"w2AddbackCents": w2_addback, "w2Box1Cents": w2_box1, "unattributable": unattributable}
    return {"ostcFlatBaseByClaimant": by_claimant} if by_claimant else {}


def _pre_exclusion_draft(row: dict, facts: dict) -> dict:
    if row["residency"] == "full_year" or "enteredRatio" in row or row.get("exempt") or "source" not in row or "worldwide" not in row:
        return {}
    if row["state"] not in PTET_EXCLUSION_STATES:
        return {}
    mode = facts["mode"]
    elections = [item for item in facts.get("elections", ()) if item[0] == row["state"]]
    entity = sum(line(item[1], mode) for item in elections)
    exclusion = sum(line(item[3], mode) for item in elections if len(item) > 3 and item[3] is not None)
    if exclusion <= 0 or entity <= 0:
        return {}
    pre_source = row["source"] + exclusion
    pre_worldwide = row["worldwide"] + exclusion
    if pre_source <= 0:
        ratio = Fraction(0)
    elif pre_worldwide <= 0:
        ratio = Fraction(1)
    elif row["state"] in RATIO_ABOVE_ONE:
        ratio = Fraction(pre_source, pre_worldwide)
    else:
        ratio = Fraction(1) if pre_source >= pre_worldwide else Fraction(pre_source, pre_worldwide)
    return {
        "ostcPtetExclusionCents": exclusion,
        "ostcPreExclusionRatio": [ratio.numerator, ratio.denominator],
        "ostcPreExclusionSourceIncomeCents": floor0(pre_source),
    }


def drafts_expected(facts: dict) -> list[dict]:
    """The credit base is tax after refundable credits; a negative local adjustment lowers tax paid."""
    flat_claimants = [
        code for code in FLAT_OSTC_CLAIMANTS
        if any(draft["state"] == code and draft["residency"] == "full_year" for draft in facts["drafts"])
    ]
    out = []
    for row in facts["drafts"]:
        eligible = row["eligible"]
        delta = row.get("delta", 0) if row["residency"] != "nonresident" and eligible > 0 else 0
        out.append({
            "state": row["state"],
            "apportionedTaxBeforeCreditsCents": eligible,
            "taxPaidCents": floor0(eligible + least(0, delta)),
            **_pre_exclusion_draft(row, facts),
            **_flat_base_draft(row, flat_claimants, facts),
        })
    return out


def shares_expected(row: dict, mutant: str | None = None):
    """Leaf worksheet steps of `ostc-income-share.ts`, one row kind per printed step."""
    kind, mode = row["kind"], row["mode"]
    form = kernel.form_for(row.get("ruleState"), row.get("year", 2025))
    if kind == "overlap":
        return kernel.tax_on_overlap(row["row"], Fraction(*row["overlap"]), mode)
    if kind == "base":
        return kernel.income_base(row["row"], row)
    if kind == "denominator":
        return kernel.denominator(row["row"], form, row)
    if kind == "share":
        options = row.get("options", {})
        limits = {name: Fraction(*options[key]) for name, key in (("minimum", "minimum"), ("exact_below", "exactBelow")) if key in options}
        truncates = options.get("truncates", False) and mutant != "round_truncated_share"
        return kernel.tax_on_income(row["row"]["tax"], row["double"], row["total"], mode, options.get("scale"), truncates, **limits)
    if kind == "claiming":
        return kernel.claiming_tax(row["row"], row["otherState"], row["double"], form, row)
    if kind == "formIncome":
        return kernel.income_on_form(row["row"], row["other"], form, row, row.get("eligiblePtet", 0))
    if kind == "prorate":
        return kernel.tax_on_income(row["cents"], row["double"], row["total"], mode, row["scale"])
    if kind == "liability":
        return kernel.owes_other_state(row["other"], row.get("paid"), row["entity"])
    warnings: dict = {}
    if kind == "ptet":
        eligible, net = kernel.ptet_paid(row["claimant"], row["other"], row.get("entity"), row, warnings)
        return {"eligiblePtetCents": eligible, "ptetNetAdjustmentCents": net, "warnings": warnings.get("codes", {})}
    if kind == "candidate":
        overlap = Fraction(*row["overlap"])
        return kernel.candidate(row["row"], row["other"], row["explicit"], overlap, row["remaining"], row, form, warnings)
    names = {"cap": "maxOtherCredit", "income": "incomeCents", "eligiblePtet": "eligiblePtetCents", "ptetNet": "ptetNetAdjustmentCents",
             "overlapRatio": "overlapRatio", "otherTax": "otherTaxOnOverlap", "explicitTaxPaid": "explicitTaxPaid"}
    found = []
    for item in row["candidates"]:
        explicit = {"doubleTaxedIncomeCents": item["explicit"]["double"]} if "double" in item["explicit"] else {}
        found.append({**{names[key]: value for key, value in item.items() if key in names}, "otherState": item["other"]["state"], "explicit": explicit})
    claim, remaining, credits = dict(row["remainingClaim"]), dict(row["remaining"]), {}
    kernel.aggregate(row["row"], found, claim, remaining, credits, row)
    return {"credits": credits, "remainingClaim": claim, "remaining": remaining}


def credits_expected(facts: dict, mutant: str | None = None) -> dict:
    rows = sorted(facts["drafts"], key=lambda row: row["state"])
    residents = [row for row in rows if row["residency"] != "nonresident"]
    nonresidents = [row for row in rows if row["residency"] == "nonresident"]
    ledger = Ledger(facts, residents, nonresidents, mutant)
    wages = facts.get("wages", 0)
    wage_only = wages > 0 and not has_investment_income(facts) and facts.get("agi", 0) == wages
    _nonresident_pairs(ledger, residents, nonresidents, wage_only)
    _part_year_pairs(ledger, [row for row in residents if row["residency"] == "part_year"], facts.get("wageShares", {}))
    return {"credits": ledger.credits, "warnings": ledger.warnings.get("codes", {})}

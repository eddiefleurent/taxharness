"""Z3-backed model of `ostc-drafts.ts` draft-row preparation (PTET pre-exclusion and flat-rate base)."""

from __future__ import annotations

from fractions import Fraction

from state_ostc_model import floor0, least, line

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

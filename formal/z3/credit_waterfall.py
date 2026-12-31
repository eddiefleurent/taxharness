"""Z3 proofs and concrete evaluator for the federal nonrefundable credit waterfall."""

from __future__ import annotations

from z3 import BoolVal, IntVal

from common import OASDI_BASES, _line_nonneg, _max0, _min2, _round_nonneg, concrete_cents
from credit_waterfall_proofs import prove_credit_waterfall as prove_credit_waterfall
from dependent_credits import dependent_credits_model
from form_2441 import form_2441_expected
from form_6251 import form_6251_expected
from form_8839 import form_8839_expected
from form_8863 import form_8863_expected
from form_8880 import form_8880_expected
from form_8962 import form_8962_expected
from obbb import obbb_model
from qdcg import qdcg_expected


def credit_waterfall_model(
    regular_after_ftc,
    tmt,
    excess_aptc,
    t_care,
    t_edu,
    t_savers,
    t_ctc,
    t_mortgage,
    t_adoption,
    t_mtc,
    *,
    t_schedule_r=None,
    t_form5695_part2=None,
    t_form5695_part1=None,
    chain_caps: bool = True,
    deduct_schedule_r_in_8801: bool = True,
    deduct_form5695_in_8801: bool = True,
    deduct_adoption_in_8801: bool = True,
    subtract_tmt_in_8801: bool = True,
    swap_schedule_r_savers: bool = False,
    swap_form5695_part2_ctc: bool = False,
    swap_mortgage_adoption: bool = False,
    swap_adoption_form5695_part1: bool = False,
):
    t_schedule_r = IntVal(0) if t_schedule_r is None else t_schedule_r
    t_form5695_part2 = IntVal(0) if t_form5695_part2 is None else t_form5695_part2
    t_form5695_part1 = IntVal(0) if t_form5695_part1 is None else t_form5695_part1

    amt = _max0(tmt - regular_after_ftc)
    tax_after_ftc = regular_after_ftc + amt + excess_aptc

    care = _min2(t_care, _max0(tax_after_ftc))
    rem_after_care = tax_after_ftc - care

    edu = _min2(t_edu, _max0(rem_after_care))
    rem_after_edu = rem_after_care - edu

    if swap_schedule_r_savers:
        # Mutant: Saver's Credit is consumed before Schedule R.
        savers = _min2(t_savers, _max0(rem_after_edu))
        rem_after_savers_mid = rem_after_edu - savers
        schedule_r = _min2(t_schedule_r, _max0(rem_after_savers_mid))
        rem_after_schedule_r = rem_after_edu - schedule_r
        rem_after_savers = rem_after_savers_mid - schedule_r
    else:
        schedule_r = _min2(t_schedule_r, _max0(rem_after_edu))
        rem_after_schedule_r = rem_after_edu - schedule_r
        savers_cap = _max0(rem_after_schedule_r) if chain_caps else _max0(tax_after_ftc)
        savers = _min2(t_savers, savers_cap)
        rem_after_savers = rem_after_schedule_r - savers

    if swap_form5695_part2_ctc:
        # Mutant: CTC/ODC is consumed before Form 5695 Part II.
        ctc = _min2(t_ctc, _max0(rem_after_savers))
        rem_after_ctc_mid = rem_after_savers - ctc
        form5695_part2 = _min2(t_form5695_part2, _max0(rem_after_ctc_mid))
        rem_after_form5695_part2 = rem_after_savers - form5695_part2
        rem_after_ctc = rem_after_ctc_mid - form5695_part2
    else:
        form5695_part2 = _min2(t_form5695_part2, _max0(rem_after_savers))
        rem_after_form5695_part2 = rem_after_savers - form5695_part2
        ctc = _min2(t_ctc, _max0(rem_after_form5695_part2))
        rem_after_ctc = rem_after_form5695_part2 - ctc

    if swap_mortgage_adoption:
        # Mutant: adoption is consumed before the Form 8396 mortgage credit.
        adoption = _min2(t_adoption, _max0(rem_after_ctc))
        rem_after_adoption = rem_after_ctc - adoption
        mortgage = _min2(t_mortgage, _max0(rem_after_adoption))
        rem_after_mortgage = rem_after_adoption - mortgage
        form5695_part1 = _min2(t_form5695_part1, _max0(rem_after_mortgage))
        rem_after_form5695_part1 = rem_after_mortgage - form5695_part1
    elif swap_adoption_form5695_part1:
        # Mutant: Form 5695 Part I is consumed before the adoption credit.
        mortgage = _min2(t_mortgage, _max0(rem_after_ctc))
        rem_after_mortgage = rem_after_ctc - mortgage
        form5695_part1 = _min2(t_form5695_part1, _max0(rem_after_mortgage))
        rem_after_f5695_mid = rem_after_mortgage - form5695_part1
        adoption = _min2(t_adoption, _max0(rem_after_f5695_mid))
        rem_after_adoption = rem_after_mortgage - adoption
        rem_after_form5695_part1 = rem_after_f5695_mid - adoption
    else:
        mortgage = _min2(t_mortgage, _max0(rem_after_ctc))
        rem_after_mortgage = rem_after_ctc - mortgage
        adoption = _min2(t_adoption, _max0(rem_after_mortgage))
        rem_after_adoption = rem_after_mortgage - adoption
        form5695_part1 = _min2(t_form5695_part1, _max0(rem_after_adoption))
        rem_after_form5695_part1 = rem_after_adoption - form5695_part1

    sched_r_8801 = schedule_r if deduct_schedule_r_in_8801 else IntVal(0)
    f5695_8801 = (form5695_part2 + form5695_part1) if deduct_form5695_in_8801 else IntVal(0)
    adopt_8801 = adoption if deduct_adoption_in_8801 else IntVal(0)
    net_regular_tax = (
        regular_after_ftc - care - edu - sched_r_8801 - savers - f5695_8801 - ctc - adopt_8801 - mortgage + excess_aptc
    )
    mtc_limit = _max0(net_regular_tax - tmt) if subtract_tmt_in_8801 else _max0(net_regular_tax)
    mtc = _min2(t_mtc, mtc_limit)

    fed_tax_after_credits = rem_after_savers - form5695_part2 - form5695_part1 - ctc - adoption - mortgage - mtc
    total_credits = (
        care + edu + schedule_r + savers + form5695_part2 + ctc + mortgage + adoption + form5695_part1 + mtc
    )
    return {
        "amtCents": amt,
        "excessAptcRepaymentCents": excess_aptc,
        "priorYearMinTaxCreditCents": mtc,
        "taxAfterForeignCreditCents": tax_after_ftc,
        "childAndDependentCareCreditCents": care,
        "educationNonrefundableCreditCents": edu,
        "scheduleRCreditCents": schedule_r,
        "saversCreditCents": savers,
        "form5695PartIICreditCents": form5695_part2,
        "childTaxCreditAndOdcCents": ctc,
        "mortgageInterestCreditCents": mortgage,
        "adoptionNonrefundableCreditCents": adoption,
        "form5695PartICreditCents": form5695_part1,
        "priorYearAmtCreditUsedCents": mtc,
        "netRegularTaxFor8801Cents": net_regular_tax,
        "taxAfterCareCreditCents": rem_after_care,
        "taxAfterEducationCreditCents": rem_after_edu,
        "taxAfterScheduleRCents": rem_after_schedule_r,
        "taxAfterSaversCreditCents": rem_after_savers,
        "taxAfterForm5695PartIICents": rem_after_form5695_part2,
        "taxAfterDependentCreditsCents": rem_after_ctc,
        "taxAfterMortgageCreditCents": rem_after_mortgage,
        "taxAfterAdoptionCreditCents": rem_after_adoption,
        "taxAfterForm5695PartICents": rem_after_form5695_part1,
        "federalIncomeTaxAfterCreditsCents": fed_tax_after_credits,
        "totalNonrefundableCreditsCents": total_credits,
    }


def _mortgage_tentative_cents(paid_cents: int, rate_percent: int, mode: str) -> int:
    # Form 8396 current-year tentative at a rate <= 20% (no high-rate cap applies):
    # the rational rate applied to the lined mortgage interest paid.
    expr = _round_nonneg(_line_nonneg(IntVal(paid_cents), mode) * rate_percent, 100, mode)
    return concrete_cents({"tentative": expr})["tentative"]


DEPENDENT_STANDARD_DEDUCTION = {2025: (135_000, 45_000)}
AGED_ADD_STD_DED = {
    2022: (140_000, 175_000),
    2023: (150_000, 185_000),
    2024: (155_000, 195_000),
    2025: (160_000, 200_000),
    2026: (165_000, 205_000),
}
SCHEDULE_R_RULES = {
    "mfj": (500_000, 750_000, 1_000_000, False),
    "single": (500_000, 500_000, 750_000, False),
    "hoh": (500_000, 500_000, 750_000, False),
    "mfs": (375_000, 375_000, 500_000, True),
}


def _dependent_standard_deduction(standard: int, year: int, earned: int) -> int:
    minimum, addon = DEPENDENT_STANDARD_DEDUCTION[year]
    return min(standard, max(minimum, earned + addon))


def _schedule_r_tentative_cents(case: dict, agi: int, status: str, mode: str) -> int:
    form = case.get("scheduleR")
    if form is None:
        return 0
    initial_c, both_initial_c, agi_limit_c, requires_apart = SCHEDULE_R_RULES[status]
    if requires_apart and not form.get("livedApartAllYear"):
        return 0
    members = [(case.get("primaryAge") or 0, bool(form.get("primaryDisabled")))]
    if status == "mfj":
        members.append((case.get("spouseAge") or 0, bool(form.get("spouseDisabled"))))
    qualifying = [(age, dis) for age, dis in members if age >= 65 or dis]
    if not qualifying:
        return 0
    statutory = both_initial_c if len(qualifying) == 2 else initial_c
    cap = sum(initial_c if age >= 65 else 0 for age, _ in qualifying)
    initial_amt = min(statutory, cap)
    agi_excess = max(0, agi - agi_limit_c)
    agi_red = concrete_cents({"v": _round_nonneg(IntVal(agi_excess), 2, mode)})["v"]
    pension = concrete_cents({"v": _line_nonneg(IntVal(form.get("nontaxablePensionAndDisabilityCents", 0)), mode)})["v"]
    reduction = pension + agi_red
    credit_base = max(0, initial_amt - reduction)
    return concrete_cents({"v": _round_nonneg(IntVal(credit_base) * 15, 100, mode)})["v"]


def _form5695_part2_tentative_cents(case: dict, year: int, mode: str) -> int:
    form = case.get("form5695")
    if not form or not (2022 <= year <= 2025):
        return 0
    def _lin(c: int) -> int:
        return 0 if c <= 0 else concrete_cents({"v": _line_nonneg(IntVal(c), mode)})["v"]

    def _pct(c: int, r: int) -> int:
        return 0 if c <= 0 else concrete_cents({"v": _round_nonneg(_line_nonneg(IntVal(c), mode) * r, 100, mode)})["v"]
    sec_a = (
        form.get("mainHomeInUs", True) and form.get("originalUser", True)
        and form.get("expectedUseAtLeast5Years", True) and not form.get("relatedToNewConstruction", False)
    )
    sec_b = form.get("residenceInUs", True) and form.get("originallyPlacedInServiceByTaxpayer", True)
    hp_keys = ("heatPumpCostCents", "heatPumpWaterHeaterCostCents", "biomassStoveOrBoilerCostCents")
    hp_cost = sum(_lin(form.get(k, 0)) for k in hp_keys) if sec_b else 0
    if year == 2022:
        prior_life = max(_lin(form.get("priorYearLifetimeSection25cCreditCents", 0)), _lin(form.get("priorYearLifetimeWindowsCreditCents", 0)))
        rem_life = max(0, 50_000 - prior_life)
        rem_win = max(0, 20_000 - _lin(form.get("priorYearLifetimeWindowsCreditCents", 0)))
        env = (_pct(form.get("insulationAndAirSealingCostCents", 0), 10) + min(_pct(form.get("windowsAndSkylightsCostCents", 0), 10), rem_win)) if sec_a else 0
        hp_each = sum(min(_lin(form.get(k, 0)), 30_000) for k in hp_keys) if sec_b else 0
        prop = (min(_lin(form.get("centralAirConditionerCostCents", 0)), 30_000) + min(_lin(form.get("waterHeaterCostCents", 0)), 30_000)
                + min(_lin(form.get("furnaceOrBoilerCostCents", 0)), 15_000) + hp_each) if sec_b else 0
        return min(env + prop, rem_life)
    audit_ok = form.get("homeEnergyAuditCertified", True) and form.get("mainHomeInUs", True)
    general_items = (
        (sec_a, "insulationAndAirSealingCostCents", 120_000), (sec_a, "windowsAndSkylightsCostCents", 60_000),
        (sec_b, "centralAirConditionerCostCents", 60_000), (sec_b, "waterHeaterCostCents", 60_000),
        (sec_b, "furnaceOrBoilerCostCents", 60_000), (audit_ok, "homeEnergyAuditCostCents", 15_000),
    )
    general_capped = min(sum(min(_pct(form.get(k, 0), 30), cap) for ok, k, cap in general_items if ok), 120_000)
    return general_capped + (min(_pct(hp_cost, 30), 200_000) if hp_cost > 0 else 0)


def _form5695_part1_tentative_cents(case: dict, year: int, mode: str) -> int:
    form = case.get("form5695")
    if not form:
        return 0
    keys = ["solarElectricCostCents", "solarWaterHeatingCostCents", "smallWindEnergyCostCents", "geothermalHeatPumpCostCents"]
    if 2023 <= year <= 2025 and form.get("batteryStorageAtLeast3Kwh", True):
        keys.append("batteryStorageCostCents")
    clean_cost = sum(concrete_cents({"v": _line_nonneg(IntVal(form.get(k, 0)), mode)})["v"] for k in keys) if year <= 2025 else 0
    clean_credit = concrete_cents({"v": _round_nonneg(IntVal(clean_cost) * 30, 100, mode)})["v"] if clean_cost > 0 else 0
    prior_cf = concrete_cents({"v": _line_nonneg(IntVal(form.get("priorYearCarryforwardCents", 0)), mode)})["v"]
    return clean_credit + prior_cf


def _excess_aptc_cents(case: dict, agi: int) -> int:
    f8962 = case.get("form8962")
    if not f8962:
        return 0
    return form_8962_expected({
        "year": case["year"], "status": case["status"], "mode": case["mode"], "region": f8962["region"],
        "familySize": f8962["familySize"], "agi": agi, "taxExemptInt": 0,
        "depMagi": f8962.get("dependentModifiedAgiCents", 0),
        "mfsException": f8962.get("mfsDomesticAbuseOrAbandonmentException", False),
        "nontaxableSs": 0, "annual": f8962.get("annual"), "months": f8962.get("months"),
    })["excessAptcRepaymentCents"]


def _care_tentative_cents(case: dict, primary_wages: int, spouse_wages: int, agi: int, tax_after_foreign: int) -> int:
    care_res = form_2441_expected({
        "year": case["year"], "status": case["status"], "mode": case["mode"], "expenses": case["dependentCareExpensesCents"],
        "explicitBenefits": 0, "box10Benefits": 0, "qualifyingPersons": 1, "mfsException": False,
        "primaryWages": primary_wages, "primarySe": 0, "primaryHalfSe": 0, "primaryMonths": 0,
        "spouseWages": spouse_wages, "spouseSe": 0, "spouseHalfSe": 0, "spouseMonths": 0,
        "agi": agi, "taxAfterFtc": tax_after_foreign,
    })
    return care_res["tentativeCreditCents"] if care_res else 0


def _savers_input(case: dict, spouse_claimable: bool) -> dict:
    if "saversContributionsCents" not in case:
        return {}
    savers = {"primary": {"contributionsCents": case["saversContributionsCents"], "distributionsCents": 0,
                          "ineligible": bool(case.get("primaryClaimable")) or case.get("primaryAge", 18) < 18}}
    if "spouseSaversContributionsCents" in case:
        savers["spouse"] = {"contributionsCents": case["spouseSaversContributionsCents"], "distributionsCents": 0,
                            "ineligible": spouse_claimable or case.get("spouseAge", 18) < 18}
    return savers


_HOUSEHOLD_KEYS = (
    "educationNonrefundableCreditCents", "scheduleRCreditCents", "saversCreditCents",
    "form5695PartIICreditCents", "childTaxCreditAndOdcCents", "mortgageInterestCreditCents",
    "adoptionNonrefundableCreditCents", "form5695PartICreditCents", "oasdiOvercollectionWarningCount",
)
_WATERFALL_KEYS = (
    "amtCents", "excessAptcRepaymentCents", "priorYearMinTaxCreditCents", "taxAfterForeignCreditCents",
    "childAndDependentCareCreditCents", "educationNonrefundableCreditCents", "scheduleRCreditCents",
    "saversCreditCents", "form5695PartIICreditCents", "childTaxCreditAndOdcCents", "mortgageInterestCreditCents",
    "adoptionNonrefundableCreditCents", "form5695PartICreditCents", "priorYearAmtCreditUsedCents",
    "federalIncomeTaxAfterCreditsCents",
)


def _oasdi_overcollection_warning_count(extra_w2s: list[dict], year: int, joint: bool) -> int:
    max_tax = OASDI_BASES[year] * 62 // 1000
    warned = 0
    for owner in ("primary", "spouse") if joint else ("primary",):
        by_employer = {"synthetic": 0}
        for w2 in extra_w2s:
            if w2["owner"] == owner:
                key = " ".join(w2["employer"].strip().lower().split())
                by_employer[key] = by_employer.get(key, 0) + w2["ssWithheldCents"]
        overcollected = sum(by_employer.values()) - sum(min(v, max_tax) for v in by_employer.values())
        warned += len(by_employer) >= 2 and overcollected > 0
    return warned


def credit_waterfall_expected(case: dict, table: dict) -> dict[str, int]:
    """Compose the proven sub-AST evaluators for a full-engine (calculateReturn) case."""
    mode, status, year = case["mode"], case["status"], case["year"]

    def _lined(cents: int) -> int:
        return concrete_cents({"v": _line_nonneg(IntVal(cents), mode)})["v"]

    primary_wages = _lined(case["primaryWages"])
    spouse_wages = _lined(case["spouseWages"]) if status == "mfj" else 0
    agi = _lined(case["primaryWages"] + (case["spouseWages"] if status == "mfj" else 0))
    prior_mtc = _lined(case["priorYearAmtCreditCents"])
    std_ded = table["stdDed"]
    spouse_claimable = status == "mfj" and bool(case.get("spouseClaimable"))
    claimable = bool(case.get("primaryClaimable")) or spouse_claimable
    if claimable:
        std_ded = _dependent_standard_deduction(std_ded, year, agi)
    primary_65 = (case.get("primaryAge") or 0) >= 65
    spouse_65 = status == "mfj" and (case.get("spouseAge") or 0) >= 65
    aged_boxes = int(primary_65) + int(spouse_65)
    if aged_boxes:
        std_ded += aged_boxes * AGED_ADD_STD_DED[year][0 if status in ("mfj", "mfs") else 1]
    senior_ded = 0
    if aged_boxes and year >= 2025:
        obbb_res = obbb_model(
            IntVal(0), IntVal(0), BoolVal(primary_65), BoolVal(spouse_65),
            IntVal(0), IntVal(0), IntVal(agi), BoolVal(True), year, status, mode,
        )
        senior_ded = concrete_cents({"v": obbb_res["seniorDeductionCents"]})["v"]
    ti_before_floor = agi - std_ded - senior_ded
    taxable = max(0, ti_before_floor)
    regular = qdcg_expected(taxable, 0, table["ordinary"], table["ltcg"], mode)["incomeTaxCents"]
    aptc = _excess_aptc_cents(case, agi)
    amt_res = form_6251_expected({
        "year": year, "status": status, "mode": mode, "iso": case["isoBargainElementCents"],
        "priorMtc": prior_mtc, "tiBeforeFloor": ti_before_floor,
        "ti": taxable, "ncg": 0, "deductionUsed": "standard", "deduction": std_ded,
        "senior": senior_ded, "saltCapped": 0, "ftc": 0, "taxAfterFtc": regular, "ctcOdc": 0,
    }, table["ltcg"])
    tmt = amt_res["tentativeMinimumTaxCents"] if amt_res else 0
    amt = amt_res["amtCents"] if amt_res else 0
    tax_after_foreign = regular + amt + aptc
    t_care = _care_tentative_cents(case, primary_wages, spouse_wages, agi, tax_after_foreign)
    t_edu = 0 if claimable else form_8863_expected({
        "year": year, "status": status, "mode": mode, "agi": agi, "taxLimit": tax_after_foreign,
        "underAge24KiddieTaxIneligible": False, "students": case["educationStudents"],
    })["tentativeNonrefundableCents"]
    t_schedule_r = _schedule_r_tentative_cents(case, agi, status, mode)
    savers = _savers_input(case, spouse_claimable)
    t_savers = form_8880_expected({"year": year, "status": status, "mode": mode, "agi": agi, "taxLimit": 0, **savers})["tentativeCreditCents"]
    t_f5695_p2 = _form5695_part2_tentative_cents(case, year, mode)
    t_mortgage = _mortgage_tentative_cents(
        case["mortgageInterestPaidCents"], case["certificateCreditRatePercent"], mode) if "mortgageInterestPaidCents" in case else 0
    t_adoption = form_8839_expected({
        "year": year, "status": status, "mode": mode, "magi": agi, "taxLimit": 10**12,
        "carryforwards": case["adoptionCarryforwards"], "children": [],
    })["nonrefundableAvailableCents"]
    t_f5695_p1 = _form5695_part1_tentative_cents(case, year, mode)
    prelim = credit_waterfall_model(
        IntVal(regular), IntVal(tmt), IntVal(aptc), IntVal(t_care), IntVal(t_edu),
        IntVal(t_savers), IntVal(0), IntVal(t_mortgage), IntVal(t_adoption),
        IntVal(prior_mtc),
        t_schedule_r=IntVal(t_schedule_r), t_form5695_part2=IntVal(t_f5695_p2), t_form5695_part1=IntVal(t_f5695_p1),
    )
    tax_after_f5695_p2 = concrete_cents({"v": prelim["taxAfterForm5695PartIICents"]})["v"]
    dep_model = dependent_credits_model(
        IntVal(year), IntVal(agi), IntVal(40_000_000 if status == "mfj" else 20_000_000),
        IntVal(0), IntVal(case["dependentOthers"]), IntVal(tax_after_f5695_p2),
        IntVal(agi), IntVal(0), IntVal(0), mode,
    )
    t_ctc = 0 if claimable else concrete_cents({"v": dep_model["nonrefundable"]})["v"]
    model = credit_waterfall_model(
        IntVal(regular), IntVal(tmt), IntVal(aptc), IntVal(t_care), IntVal(t_edu),
        IntVal(t_savers), IntVal(t_ctc), IntVal(t_mortgage), IntVal(t_adoption),
        IntVal(prior_mtc),
        t_schedule_r=IntVal(t_schedule_r), t_form5695_part2=IntVal(t_f5695_p2), t_form5695_part1=IntVal(t_f5695_p1),
    )
    row = {
        **concrete_cents({k: model[k] for k in _WATERFALL_KEYS}),
        "oasdiOvercollectionWarningCount": _oasdi_overcollection_warning_count(case.get("extraW2s", []), year, status == "mfj"),
    }
    return {**row, "composedHousehold": {k: row[k] for k in _HOUSEHOLD_KEYS}}

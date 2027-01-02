"""Concrete Z3 expected-value evaluators for worksheet Bun-sync cases."""

from __future__ import annotations

from z3 import BoolVal, If, IntVal, is_true, simplify

from common import CheckError, OASDI_BASES, SCHEDULE_A_EXPENSES, concrete_cents, nonnegative_line, rate_nonnegative, zmax, zmin
from dependent_credits import dependent_credits_model
from form_8582 import form_8582_model
from form_8889 import hsa_case_expected
from schedule_a import boat_or_rv_qualified_z3, salt_params, schedule_a_model
from se import misc_se_expected, se_model


def worksheet_expected(module: str, case: dict) -> dict:
    year, mode = case["year"], case["mode"]
    if module == "scheduleA":
        expenses = [IntVal(case["expenses"][field]) for field in SCHEDULE_A_EXPENSES]
        expenses[0] = zmax(expenses[0], IntVal(case["expenses"].get("stateAndLocalGeneralSalesTaxCents", 0)))
        mfs = case["status"] == "mfs"
        has_explicit_pre2017 = "mortgagePreDec2017AverageBalanceCents" in case["expenses"]
        grandfathered = has_explicit_pre2017 or bool(case["expenses"].get("mortgagePreDec2017Grandfathered", False))
        post_lim = 37_500_000 if mfs else 75_000_000
        gf_lim = 50_000_000 if mfs else 100_000_000
        mort_lim = gf_lim if grandfathered else post_lim
        avg_bal = case["expenses"].get(
            "mortgagePreDec2017AverageBalanceCents",
            case["expenses"].get("mortgageAverageBalanceCents", 0),
        )
        post_bal = case["expenses"].get("mortgagePostDec2017AverageBalanceCents", 0)
        boat = case["expenses"].get("secondHomeBoatOrRv")
        boat_qual = boat_or_rv_qualified_z3(
            BoolVal(boat is not None),
            BoolVal(bool(boat and boat.get("hasSleepingSpace", False))),
            BoolVal(bool(boat and boat.get("hasCookingFacilities", False))),
            BoolVal(bool(boat and boat.get("hasToiletFacilities", False))),
            BoolVal(bool(boat and boat.get("rentedDuringYear", False))),
            IntVal(boat.get("rentalDays", 0) if boat else 0),
            IntVal(boat.get("personalUseDays", 0) if boat else 0),
        )
        # Medical additions (home improvements; LTC modeled in specialty_income_calculators)
        home_imp_entered = IntVal(0)
        home_imp_allowed = IntVal(0)
        home_imp_offset = IntVal(0)
        for item in case["expenses"].get("medicalHomeImprovements", []):
            cost_l = nonnegative_line(IntVal(item.get("costCents", 0)), mode)
            val_inc = IntVal(0) if item.get("disabilityAccessibility", False) else nonnegative_line(IntVal(item.get("homeValueIncreaseCents", 0)), mode)
            allowed_i = zmax(0, cost_l - val_inc)
            home_imp_entered = home_imp_entered + cost_l
            home_imp_allowed = home_imp_allowed + allowed_i
            home_imp_offset = home_imp_offset + (cost_l - allowed_i)
        med_add_z3 = {
            "ltcEnteredCents": IntVal(0),
            "ltcAllowedCents": IntVal(0),
            "ltcDisallowedCents": IntVal(0),
            "homeImprovementsEnteredCents": home_imp_entered,
            "homeImprovementsAllowedCents": home_imp_allowed,
            "homeImprovementsValueOffsetCents": home_imp_offset,
            "totalAdditionalMedicalCents": home_imp_allowed,
        }
        # Specialized charity (volunteer miles + conservation easement; full calculator modeled in deduction_election_calculators)
        vol_miles = max(0, int(case["expenses"].get("charitableVolunteerMiles", 0)))
        vol_cents = nonnegative_line(IntVal(vol_miles * 14), mode)
        ce = case["expenses"].get("conservationEasement")
        ce_current = nonnegative_line(IntVal(ce.get("fairMarketValueCents", 0)), mode) if ce else IntVal(0)
        ce_carry = nonnegative_line(IntVal(ce.get("priorYearCarryforwardCents", 0)), mode) if ce else IntVal(0)
        ce_pool = ce_current + ce_carry
        ce_100 = bool(ce and ce.get("qualifiedFarmerOrRancher", False))
        life = case["expenses"].get("lifeInsuranceGift", {})
        life_cents = zmin(*(nonnegative_line(IntVal(life.get(key, 0)), mode) for key in ("fairMarketValueCents", "costBasisCents")))
        spec_charity_z3 = {
            "volunteerMileageCents": vol_cents,
            "giftAnnuityCashCents": IntVal(0),
            "giftAnnuityNonCash30Cents": IntVal(0),
            "giftAnnuityNonCash50Cents": IntVal(0),
            "giftAnnuityBargainSaleGainCents": IntVal(0),
            "residenceRemainder30Cents": IntVal(0),
            "residenceRemainder50Cents": IntVal(0),
            "museumArt30Cents": IntVal(0),
            "museumArt50Cents": IntVal(0),
            "lifeInsurance50Cents": life_cents,
            "conservationCurrentCents": ce_current,
            "conservationCarryforwardInCents": ce_carry,
            "conservationPoolCents": ce_pool,
            "additionalCash60Cents": vol_cents,
            "additionalNonCash30Cents": IntVal(0),
            "additionalNonCash50Cents": life_cents,
        }
        sa = schedule_a_model(
            IntVal(case["agi"]), expenses, salt_params(case), year, mode, IntVal(case["ordinary"][-1]),
            income_before_itemizing=IntVal(case["incomeBeforeItemizing"]),
            mortgage_debt_limit=IntVal(mort_lim),
            mortgage_avg_balance=IntVal(avg_bal),
            mortgage_post2017_avg_balance=IntVal(post_bal),
            mortgage_grandfathered=grandfathered,
            post2017_limit=IntVal(post_lim),
            grandfathered_limit=IntVal(gf_lim),
            real_estate=IntVal(case["expenses"].get("realEstateTaxesCents", 0)),
            personal_property=IntVal(case["expenses"].get("personalPropertyTaxesCents", 0)),
            gambling_losses=IntVal(case["expenses"].get("gamblingLossesCents", 0)),
            gambling_winnings=IntVal(case.get("gamblingWinningsCents", 0)),
            investment_interest=IntVal(case.get("investmentInterestCents", 0)),
            other_taxes=IntVal(case["expenses"].get("otherTaxesCents", 0)),
            pmi_premiums=IntVal(case["expenses"].get("mortgageInsurancePremiumsCents", 0)),
            is_mfs=mfs,
            additional_medical=home_imp_allowed,
            additional_cash60=vol_cents,
            additional_noncash50=life_cents,
            conservation_current=ce_current,
            conservation_carryforward=ce_carry,
            conservation_is_100=ce_100,
            second_home_qualified=boat_qual,
            second_home_interest=IntVal(boat.get("interestCents", 0) if boat else 0),
            second_home_balance=IntVal(boat.get("averageBalanceCents", 0) if boat else 0),
            second_home_grandfathered=bool(boat and boat.get("preDec2017Grandfathered", False)),
        )
        del sa["mortConstraints"]
        boat_qual_bool = is_true(simplify(sa.pop("secondHomeBoatOrRvQualified")))
        salts_line = nonnegative_line(IntVal(case["expenses"]["stateAndLocalTaxesCents"]), mode)
        sales_line = nonnegative_line(IntVal(case["expenses"].get("stateAndLocalGeneralSalesTaxCents", 0)), mode)
        sa["stateAndLocalIncomeTaxCents"] = salts_line
        sa["stateAndLocalGeneralSalesTaxCents"] = sales_line
        sa["saltLine5aCents"] = If(sales_line > salts_line, sales_line, salts_line)
        sa["saltMagiCents"] = IntVal(case["agi"]) + sum(
            nonnegative_line(IntVal(case["expenses"].get(key, 0)), mode)
            for key in ("foreignEarnedIncomeExclusionCents", "foreignHousingExclusionCents", "foreignHousingDeductionCents",
                        "possessionIncomeExclusionCents")
        )
        alloc_line = nonnegative_line(IntVal(case["expenses"].get("niitAllocableStateTaxCents", 0)), mode)
        deductible_income = If(sales_line > salts_line, IntVal(0), If(salts_line < sa["saltCappedCents"], salts_line, sa["saltCappedCents"]))
        sa["niitAllocableStateTaxCents"] = If(alloc_line < deductible_income, alloc_line, deductible_income)
        sa["mortgageInterestCreditReductionCents"] = IntVal(0)
        out = concrete_cents(sa)
        out["directSalt"] = {"magiCents": out["saltMagiCents"], "limitCents": out["saltLimitCents"]}
        out["saltElection"] = "sales" if out["stateAndLocalGeneralSalesTaxCents"] > out["stateAndLocalIncomeTaxCents"] else "income"
        raw_inv = out["investmentInterestCents"]
        raw_state = out["niitAllocableStateTaxCents"]
        if year >= 2026:
            allocable = raw_inv + raw_state
            allowed = min(allocable, max(0, out["itemizedDeductionsCents"]))
            if allocable <= 0 or allowed >= allocable:
                allowed_inv, allowed_state = raw_inv, raw_state
            else:
                shares = [0, 0]
                cum = 0
                prev = 0
                for idx, weight in enumerate((raw_inv, raw_state)):
                    cum += weight
                    if mode == "wholeDollar":
                        cum_alloc = min(allowed, ((2 * allowed * cum + 100 * allocable) // (200 * allocable)) * 100)
                    else:
                        cum_alloc = min(allowed, (2 * allowed * cum + allocable) // (2 * allocable))
                    share = min(weight, max(0, cum_alloc - prev))
                    shares[idx] = share
                    prev += share
                remainder = allowed - sum(shares)
                if remainder:
                    for idx in (1, 0):
                        if (raw_inv, raw_state)[idx] > 0:
                            shares[idx] += remainder
                            break
                allowed_inv, allowed_state = shares
        else:
            allowed_inv, allowed_state = raw_inv, raw_state
        out["niitAllowedInvestmentInterestCents"] = allowed_inv
        out["niitAllowedStateLocalForeignTaxCents"] = allowed_state
        re_pp = concrete_cents({
            "re": nonnegative_line(IntVal(case["expenses"].get("realEstateTaxesCents", 0)), mode),
            "pp": nonnegative_line(IntVal(case["expenses"].get("personalPropertyTaxesCents", 0)), mode),
        })
        salt_paid = out["saltLine5aCents"] + re_pp["re"] + re_pp["pp"]
        non_income_salt = salt_paid if out["saltElection"] == "sales" else re_pp["re"] + re_pp["pp"]
        def _rr(num: int, den: int) -> int:
            return ((2 * num + 100 * den) // (200 * den)) * 100 if mode == "wholeDollar" else (2 * num + den) // (2 * den)
        l3a_salt = (
            (non_income_salt if salt_paid <= out["saltLimitCents"] else _rr(out["saltCappedCents"] * non_income_salt, salt_paid))
            if salt_paid > 0 and non_income_salt > 0 else 0
        )
        l3a_before = (
            l3a_salt + out["medicalDeductibleCents"] + out["gamblingLossesCents"] + out["otherTaxesCents"]
            + out["otherItemizedCents"] + out["impairmentRelatedWorkExpensesCents"]
            + out["irc1341DeductionCents"] + out["excessEducatorExpensesCents"]
        )
        l3a_sec68 = (
            min(l3a_before, _rr(out["section68ReductionCents"] * l3a_before, out["itemizedBeforeSection68Cents"]))
            if out["section68ReductionCents"] > 0 and out["itemizedBeforeSection68Cents"] > 0 and l3a_before > 0 else 0
        )
        out["form1116Line3aSaltCents"] = l3a_salt
        out["form1116Line3aBeforeSection68Cents"] = l3a_before
        out["form1116Line3aDeductionCents"] = l3a_before - l3a_sec68
        out["secondHomeBoatOrRvQualified"] = boat_qual_bool
        out["medicalAdditions"] = concrete_cents(med_add_z3)
        out["specializedCharity"] = {**concrete_cents(spec_charity_z3), "conservationIs100Pct": ce_100}
        return out
    if module == "hsa":
        return hsa_case_expected(case, mode)
    if module == "form8582":
        mfs = case["status"] == "mfs"
        max_allow = 1_250_000 if mfs else 2_500_000
        zero_at = 7_500_000 if mfs else 15_000_000
        active_ok = bool(case["active"] and (not mfs or case["livedApart"]))
        res = form_8582_model(
            IntVal(case["rentalRaw"]), IntVal(case["additionalRental"]), IntVal(case["royalties"]),
            IntVal(case["incomeBefore"]), IntVal(case["adjustments"]),
            IntVal(max_allow), IntVal(zero_at), BoolVal(active_ok), mode,
            prior_suspended=IntVal(case.get("priorSuspended", 0)),
            prior_non_active=IntVal(case.get("priorNonActive", 0)),
            prior_active_ok=bool(case.get("priorActive", True)),
            half_se=IntVal(case.get("halfSe", 0)),
            tax_year=year,
            disposed_all=bool(case.get("disposedAll", False)),
        )
        return concrete_cents({
            "scheduleEOrdinaryIncomeCents": res["scheduleEOrdinaryIncomeCents"],
            "scheduleEBusinessNetCents": res["scheduleEOrdinaryIncomeCents"] - case["royalties"],
            "passiveLossAllowedCents": res["passiveLossAllowedCents"],
            "passiveLossDisallowedCents": res["passiveLossDisallowedCents"],
        })
    if module == "dependent":
        ss_wh = nonnegative_line(IntVal(case.get("ssWithheld", 0)), mode)
        med_wh = nonnegative_line(IntVal(case.get("medicareWithheld", 0)), mode)
        half_addl_med_se = rate_nonnegative(IntVal(case.get("addlMedSe", 0)), 1, 2, mode)
        payroll_tax = zmax(
            0,
            ss_wh
            + med_wh
            - IntVal(case.get("addlMedWithheld", 0))
            + IntVal(case.get("addlMedWage", 0))
            + half_addl_med_se,
        )
        line24 = IntVal(case.get("eic", 0) + case.get("excessSs", 0))
        credit = dependent_credits_model(
            IntVal(year), IntVal(case["agi"]), IntVal(40_000_000 if case["status"] == "mfj" else 20_000_000),
            IntVal(case["children"]), IntVal(case["others"]), IntVal(case["tax"]),
            IntVal(case["wages"]), IntVal(case["profit"]), IntVal(case["halfSe"]), mode,
            payroll_tax=payroll_tax, line24=line24,
        )
        result = concrete_cents({
            **{key: credit[key] for key in ("nonrefundable", "actc", "phaseoutReductionCents")},
            "partIibLine25": If(credit["partIibActive"], credit["line25"], 0),
        })
        if is_true(simplify(credit["unsupported"])):
            result["finding"] = "tax_year"
        return result
    if module == "se":
        if case.get("kind") == "misc":
            return misc_se_expected(case)
        p_se = se_model(IntVal(case["primaryProfit"]), IntVal(case["primaryBox3"]), IntVal(OASDI_BASES[year]), mode)
        s_se = se_model(IntVal(case["spouseProfit"]), IntVal(case["spouseBox3"]), IntVal(OASDI_BASES[year]), mode)
        return concrete_cents({
            "seNetEarningsCents": p_se["seNetEarningsCents"] + s_se["seNetEarningsCents"],
            "seTaxCents": p_se["seTaxCents"] + s_se["seTaxCents"],
            "deductibleHalfSeTaxCents": p_se["deductibleHalfSeTaxCents"] + s_se["deductibleHalfSeTaxCents"],
            "primaryDeductibleHalfSeTaxCents": p_se["deductibleHalfSeTaxCents"],
            "spouseDeductibleHalfSeTaxCents": s_se["deductibleHalfSeTaxCents"],
        })
    raise CheckError(5, f"unexpected worksheet for Bun sync: {module}")

from extra_form_cases import extra_form_cases as extra_form_cases  # noqa: E402

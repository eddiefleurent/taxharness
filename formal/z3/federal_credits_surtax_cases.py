"""Concrete Bun-sync test case generators for the eight federal Z3 proof modules."""

from __future__ import annotations

from common import CheckError, ROUNDING_MODES
from credit_waterfall_cases import assert_credit_waterfall_witnesses, extra_credit_waterfall_cases
from eic import EIC_PARAMS
from form_8839 import ADOPTION_PARAMS
from form_8863 import FORM_8863_PHASEOUT
from form_8880 import SAVERS_LIMITS
from form_8959 import FORM_8959_THRESHOLDS


def federal_credits_surtax_cases(tables: list[dict]) -> dict[str, list[dict]]:
    cases: dict[str, list[dict]] = {
        k: [] for k in ("form8959", "form8960", "form8949", "form8880", "form8863", "form8839", "eic", "creditWaterfall")
    }
    for mode in ROUNDING_MODES:
        for spec in (
            {"kind": "espp", "fmv": 500_000, "purchasePrice": 400_000},
            {"kind": "espp", "fmv": 400_000, "purchasePrice": 400_000},
            {"kind": "espp", "fmv": 350_000, "purchasePrice": 400_000},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 0},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 0},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 250_000, "esppOrdinaryIncomeCents": 0},
            {"kind": "lot", "proceedsCents": 1_200_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 100_000, "esppOrdinaryIncomeCents": 0},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 0, "esppOrdinaryIncomeCents": 150_000},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 200_000, "esppOrdinaryIncomeCents": 150_000},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 400_000, "esppOrdinaryIncomeCents": 150_000},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 150_000, "adjustmentCents": 120_000, "adjustmentCode": "W"},
            # Below-cap explicit W: 40_000 < economic loss 100_000 and != wash 80_000, so effectiveWashSaleCents must be 40_000.
            {"kind": "lot", "proceedsCents": 100_000, "costBasisCents": 200_000, "washSaleDisallowedCents": 80_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": 40_000, "adjustmentCode": "W"},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 150_000, "adjustmentCents": -80_000, "adjustmentCode": "B"},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 250_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": -80_000, "adjustmentCode": "B"},
            {"kind": "lot", "proceedsCents": 900_000, "costBasisCents": 1_000_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": 0},
            {"kind": "lot", "proceedsCents": 100_000, "costBasisCents": 200_000, "washSaleDisallowedCents": 50_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": 50_000},
            # Explicit BW: signed net column differs from separately reported washSaleDisallowedCents, which effectiveWashSale preserves.
            {"kind": "lot", "proceedsCents": 830_000, "costBasisCents": 0, "washSaleDisallowedCents": 100_000, "esppOrdinaryIncomeCents": 0, "adjustmentCents": -50_000, "adjustmentCode": "BW"},
        ):
            cases["form8949"].append({"mode": mode, **spec})

    for table in tables:
        year, status = table["year"], table["status"]
        thr = FORM_8959_THRESHOLDS[status]
        fifty, twenty, ten = SAVERS_LIMITS[(year, status)]
        _, p8863_start, p8863_end = FORM_8863_PHASEOUT[status]
        _, a_start, a_end, _ = ADOPTION_PARAMS[year]
        eic_p = EIC_PARAMS[year]
        eic_start = eic_p["startJoint"] if status == "mfj" else eic_p["startOther"]
        eic_end = eic_p["endJoint"] if status == "mfj" else eic_p["endOther"]
        for mode in ROUNDING_MODES:
            row = {"year": year, "status": status, "mode": mode}

            for w2s, se_net in (
                ([{"box1WagesCents": thr + 100_000, "rrtaCompensationCents": thr + 100_000}], 50_000),
                ([{"box1WagesCents": 1, "rrtaCompensationCents": 1}], thr),
                ([{"box1WagesCents": thr - 100_000, "box6MedicareWithheldCents": 200_000}], 50_000),
                ([{"box1WagesCents": thr - 500_050, "box6MedicareWithheldCents": 350_050}], 1_200_050),
                ([
                    {"box1WagesCents": 10_000_000, "box5MedicareWagesCents": thr + 1_500_050, "box6MedicareWithheldCents": 500_050},
                    {"box1WagesCents": 250_050, "box6MedicareWithheldCents": 0},
                ], 800_000),
            ):
                cases["form8959"].append({**row, "w2s": w2s, "seNetEarnings": se_net})

            # Form 8960 replayed through calculateReturnWithState: wages make AGI
            # reachable, the Z3 model symbolically caps the raw Schedule A claim at
            # eligible investment income and gates it (with allocable state tax) on
            # itemization; investmentInterestCents records the expected capped amount.
            for interest, divs, cap, agi, inv_eff, inv_raw, elect, qual, pref, election_cents in (
                (500_050, 300_050, 200_000, thr, 0, 0, False, 0, 0, 0),
                (500_050, 300_050, 200_000, thr + 400_050, 0, 0, False, 0, 0, 0),
                (500_050, 300_050, 200_000, thr + 5_000_050, 0, 0, False, 0, 0, 0),
                (100_000, 50_000, 0, thr + 5_000_000, 0, 0, False, 0, 0, 0),
                (1_000_000, 0, 0, thr + 1_000_000, 400_000, 400_000, True, 0, 0, 0),
                (1_000_000, 0, 200_000, thr + 1_200_000, 1_000_000, 1_500_000, True, 0, 200_000, 0),
                (1_000_000, 0, 0, thr + 1_000_000, 0, 400_000, False, 0, 0, 0),
                (100_000, 1_000_000, 0, thr + 1_100_000, 100_000, 400_000, True, 1_000_000, 0, 0),
                (100_000, 1_000_000, 0, thr + 1_100_000, 400_000, 400_000, True, 1_000_000, 0, 1_000_000),
            ):
                cases["form8960"].append({
                    **row, "interest": interest, "dividends": divs, "capGain": cap, "scheduleE": 0, "agi": agi,
                    "wages": agi - interest - divs - cap,
                    "investmentInterestCents": inv_eff, "investmentInterestExpensesCents": inv_raw,
                    "qualifiedDividendsCents": qual, "preferentialCapGainCents": pref, "electionCents": election_cents,
                    "electionWitness": qual > 0, "electItemized": elect,
                })
            for interest, alloc, sales, elect in ((1_000_000, 500_000, 0, True), (1_000_000, 500_000, 0, False), (8_000_000, 6_000_000, 0, True), (8_000_000, 6_000_000, 7_000_000, True)):
                cases["form8960"].append({**row, "interest": interest, "dividends": 0, "capGain": 0, "scheduleE": 0, "agi": thr + interest, "wages": thr, "investmentInterestCents": 0, "investmentInterestExpensesCents": 0, "allocableStateTaxCents": alloc, "stateTaxCents": alloc, "salesTaxCents": sales, "electItemized": elect})
            for cap_gain, sch_e, sec162, agi in (
                (-(150_000 if status == "mfs" else 300_000), 0, 0, thr + 1_000_000),
                (200_000, 0, 0, thr + 5_000_050),
                (0, 400_000, 0, thr + 2_000_000),
                (0, 0, 400_000, thr + 2_000_000),
            ):
                cases["form8960"].append({
                    **row, "interest": 1_000_000, "dividends": 0, "capGain": cap_gain,
                    "scheduleE": sch_e, "section162RentalCents": sec162, "agi": agi,
                    "wages": agi - 1_000_000 - cap_gain - sch_e - sec162,
                    "investmentInterestCents": 0, "investmentInterestExpensesCents": 0, "electItemized": False,
                })

            # Form 8880
            for agi, tlim, p_c, p_d, p_in, s_c, s_d, s_in in (
                (fifty, 500_000, 250_050, 10_050, False, 180_050, 0, False),
                (fifty + 1, 500_000, 150_050, 200_000, False, 220_050, 0, False),
                (twenty, 50_000, 200_000, 0, False, 200_000, 0, False),
                (ten, 500_000, 150_050, 0, True, 150_050, 0, False),
                (ten + 1, 500_000, 200_000, 0, False, 200_000, 0, False),
            ):
                cases["form8880"].append({
                    **row, "agi": agi, "taxLimit": tlim,
                    "primary": {"contributionsCents": p_c, "distributionsCents": p_d, "ineligible": p_in},
                    "spouse": {"contributionsCents": s_c, "distributionsCents": s_d, "ineligible": s_in},
                })

            # Form 8863
            mid_8863 = (p8863_start + p8863_end) // 2 + 50_050
            for agi, tlim, kiddie, students in (
                (5_000_000, 500_000, False, [
                    {"id": "s1", "creditType": "aotc", "qualifiedExpensesCents": 350_050, "meetsAotcEligibility": True},
                    {"id": "s2", "creditType": "llc", "qualifiedExpensesCents": 1_200_050, "meetsAotcEligibility": True},
                ]),
                (mid_8863, 80_000, False, [
                    {"id": "s1", "creditType": "aotc", "qualifiedExpensesCents": 450_000, "meetsAotcEligibility": True},
                    {"id": "s2", "creditType": "aotc", "qualifiedExpensesCents": 300_000, "meetsAotcEligibility": False},
                ]),
                (5_000_000, 500_000, True, [
                    {"id": "s1", "creditType": "aotc", "qualifiedExpensesCents": 400_000, "meetsAotcEligibility": True},
                ]),
                # Two eligible AOTC students: $4,000 each -> $2,500 tentative each,
                # $5,000 combined (not capped at the $2,500 single-student maximum).
                (5_000_000, 500_000, False, [
                    {"id": "s1", "creditType": "aotc", "qualifiedExpensesCents": 400_000, "meetsAotcEligibility": True},
                    {"id": "s2", "creditType": "aotc", "qualifiedExpensesCents": 400_000, "meetsAotcEligibility": True},
                ]),
                # Asymmetric two-student cap: $4,000 expenses -> $2,500 tentative for
                # the first student, $1,000 expenses -> $1,000 for the second,
                # $3,500 combined (asserted keyed/ordered by student ID in bun_sync.py).
                (5_000_000, 500_000, False, [
                    {"id": "asym-s1", "creditType": "aotc", "qualifiedExpensesCents": 400_000, "meetsAotcEligibility": True},
                    {"id": "asym-s2", "creditType": "aotc", "qualifiedExpensesCents": 100_000, "meetsAotcEligibility": True},
                ]),
                # Two LLC students: $6,000 each ($12,000 combined, each under the
                # return-wide $10,000 LLC expense cap) -> capped expenses $10,000 and
                # tentative LLC credit $2,000 (not $2,400); asserted cross-row by
                # assert_federal_replay_witnesses below.
                (5_000_000, 500_000, False, [
                    {"id": "llc-cap-s1", "creditType": "llc", "qualifiedExpensesCents": 600_000, "meetsAotcEligibility": True},
                    {"id": "llc-cap-s2", "creditType": "llc", "qualifiedExpensesCents": 600_000, "meetsAotcEligibility": True},
                ]),
            ):
                cases["form8863"].append({
                    **row, "agi": agi, "taxLimit": tlim, "underAge24KiddieTaxIneligible": kiddie, "students": students,
                })

            # Form 8839
            for magi, tlim, cfs, chs, mfs_exc in (
                (
                    a_start + 1_000_050, 900_000,
                    [
                        {"originYear": year, "amountCents": 100_000, "fromPriorJointReturn": True},
                        {"originYear": year - 6, "amountCents": 200_000, "fromPriorJointReturn": True},
                        {"originYear": year - 5, "amountCents": 300_050, "fromPriorJointReturn": True},
                        {"originYear": year - 2, "amountCents": 400_050, "fromPriorJointReturn": False},
                    ],
                    [
                        {"id": "c1", "qualifiedExpensesCents": 1_500_050, "priorYearExpensesCents": 100_000, "specialNeedsFinalized": False},
                        {"id": "c2", "qualifiedExpensesCents": 0, "priorYearExpensesCents": 0, "specialNeedsFinalized": True, "maxCreditShareCents": 800_050},
                    ], False,
                ),
                (
                    a_end + 100_000, 200_000,
                    [{"originYear": year - 5, "amountCents": 350_000, "fromPriorJointReturn": True}],
                    [{"id": "c1", "qualifiedExpensesCents": 1_000_000, "priorYearExpensesCents": 0, "specialNeedsFinalized": False}], False,
                ),
                # Unsorted prior buckets with limited liability: production sorts by originYear
                # and consumes FIFO across the reordered buckets.
                (
                    a_start - 100_000, 250_050,
                    [
                        {"originYear": year - 1, "amountCents": 300_000, "fromPriorJointReturn": True},
                        {"originYear": year - 3, "amountCents": 200_000, "fromPriorJointReturn": False},
                        {"originYear": year - 2, "amountCents": 250_050, "fromPriorJointReturn": True},
                    ],
                    [], False,
                ),
                # Current-year remainder becomes a new carryforward bucket (MFJ: fromPriorJointReturn; MFS apart: allowed + non-joint carryforward).
                (
                    a_start - 100_000, 100_000,
                    [{"originYear": year - 2, "amountCents": 50_000, "fromPriorJointReturn": False}],
                    [{"id": "c1", "qualifiedExpensesCents": 1_500_000, "priorYearExpensesCents": 0, "specialNeedsFinalized": False}], True,
                ),
            ):
                cases["form8839"].append({**row, "magi": magi, "taxLimit": tlim, "carryforwards": cfs, "children": chs, "mfsLivedApartException": mfs_exc})

            # Schedule EIC
            for ch_cnt, earned, agi, inv, combat, elect_c, ssn, age, mfs_sep in (
                (0, eic_p["eiAmt"][0] // 2 + 50, eic_p["eiAmt"][0] // 2 + 50, 0, 0, False, True, True, False),
                (1, eic_start[1] + 250_050, eic_start[1] + 500_050, 100_000, 0, False, True, True, True),
                (5, eic_p["eiAmt"][3] - 50_050, eic_start[3] + 100_050, 0, 100_050, True, True, True, True),
                (2, eic_end[2], eic_end[2], 0, 0, False, True, True, True),
                (1, 1_500_000, 1_500_000, eic_p["invLimit"] + 100, 0, False, True, True, True),
                # Exact investment-income cutoff: at the limit the filer is allowed,
                # at limit + 1 cent/cent-equivalent the credit is disqualified to 0.
                (1, 1_500_000, 1_500_000, eic_p["invLimit"], 0, False, True, True, True),
                (1, 1_500_000, 1_500_000, eic_p["invLimit"] + 1, 0, False, True, True, True),
                # One-child phase-in: $8,000 earned/AGI is below the phase-in endpoint
                # (eiAmt[1], ~$11k-$13k by year), so credit sits on the 34% phase-in
                # ramp; the paired $8,020 whole-dollar fixture below shares its $50
                # band and must yield identical credit (asserted cross-row below).
                (1, 800_000, 800_000, 0, 0, False, True, True, True),
            ):
                cases["eic"].append({
                    **row, "qualifyingChildrenCount": ch_cnt, "earnedIncomeCents": earned, "agiCents": agi,
                    "investmentIncomeCents": inv, "combatPayCents": combat, "electNontaxableCombatPay": elect_c,
                    "allRequiredSsnsValidForEmployment": ssn, "meetsAgeAndResidencyRules": age,
                    "mfsSeparatedSpouseException": mfs_sep,
                })
            if mode == "wholeDollar":
                cases["eic"].append({
                    **row, "qualifyingChildrenCount": 1, "earnedIncomeCents": 802_000, "agiCents": 802_000,
                    "investmentIncomeCents": 0, "combatPayCents": 0, "electNontaxableCombatPay": False,
                    "allRequiredSsnsValidForEmployment": True, "meetsAgeAndResidencyRules": True,
                    "mfsSeparatedSpouseException": True,
                })

            # Disqualification precedence (eic.ts disqualificationFor order): each fixture stacks every later disqualifier under the expected winner.
            # Third row is status-dependent: the MFS restriction only bites for mfs filers, otherwise investment income wins.
            inv_over = eic_p["invLimit"] + 100
            for ssn_v, age_v, mfs_v, inv_v, exp_reason in (
                (False, False, False, inv_over, "missing_valid_ssn"),
                (True, False, False, inv_over, "age_or_residency"),
                (True, True, False, inv_over, None),
                (True, True, True, inv_over, "investment_income_limit"),
                (True, True, True, 0, "no_earned_income"),
            ):
                expected_reason = exp_reason or ("mfs_ineligible" if status == "mfs" else "investment_income_limit")
                cases["eic"].append({
                    **row, "qualifyingChildrenCount": 1, "earnedIncomeCents": 0, "agiCents": 0,
                    "investmentIncomeCents": inv_v, "combatPayCents": 0, "electNontaxableCombatPay": False,
                    "allRequiredSsnsValidForEmployment": ssn_v, "meetsAgeAndResidencyRules": age_v,
                    "mfsSeparatedSpouseException": mfs_v,
                    "eicDisqualPrecedenceWitness": True, "expectedDisqualifiedReason": expected_reason,
                })

            # Nonrefundable credit waterfall, replayed end-to-end through the real
            # core-engine calculateReturnWithState calculation. The high-income MFJ
            # ($100,000) scenario exercises a nonzero Form 8396 mortgage interest
            # credit competing with the Form 8839 adoption carryforward ahead of
            # Form 8801 (asserted in bun_sync.py); lower-income scenarios may
            # exhaust regular tax on care + education credits before mortgage.
            for primary_wages, spouse_wages, iso, prior_mtc, care_exp, mortgage_paid, adoption_amt, f8962 in (
                (4_000_000, 2_000_000, 0, 200_000, 300_000, 400_000, 150_000, None),
                (12_000_000, 0, 5_000_000, 300_000, 200_000, 250_000, 150_000, {
                    "familySize": 1, "region": "contiguous", "dependentModifiedAgiCents": 0,
                    "mfsDomesticAbuseOrAbandonmentException": False,
                    "annual": {"enrollmentPremiumsCents": 600_000, "slcspCents": 500_000, "aptcCents": 900_000},
                }),
                # Taxable income above the standard deduction (replaces the former
                # $25,000 MFJ fixture whose mortgage credit was 0): the nonzero
                # Form 8396 credit is consumed before Form 8839, so it actively
                # caps adoption usage below the $7,000 carryforward tentative.
                (9_000_000, 1_000_000, 0, 200_000, 100_000, 400_000, 700_000, None),
            ):
                cw_case = {
                    **row,
                    "primaryWages": primary_wages,
                    "spouseWages": spouse_wages,
                    "isoBargainElementCents": iso,
                    "priorYearAmtCreditCents": prior_mtc,
                    "dependentCareExpensesCents": care_exp,
                    "educationStudents": [
                        {"id": "cw-s1", "creditType": "llc", "qualifiedExpensesCents": 1_200_000, "meetsAotcEligibility": True},
                    ],
                    "saversContributionsCents": 200_000,
                    "dependentOthers": 1,
                    "mortgageInterestPaidCents": mortgage_paid,
                    "certificateCreditRatePercent": 20,
                    "adoptionCarryforwards": [
                        {"originYear": year - 1, "amountCents": adoption_amt, "fromPriorJointReturn": True},
                    ],
                    **({"form8962": f8962} if f8962 else {}),
                }
                if adoption_amt == 700_000 and status == "mfj":
                    cw_case["mortgageReducesAdoptionWitness"] = True
                cases["creditWaterfall"].append(cw_case)
            cases["creditWaterfall"].extend(extra_credit_waterfall_cases(row, year, status))
    return cases


def assert_federal_replay_witnesses(extra_forms: dict[str, list[dict]], actual: dict[str, list], expected_for) -> None:
    """Cross-row replay assertions single-row engine==model checks cannot express.

    Kept here (not bun_sync.py, which is at the 400-line limit): the Schedule EIC
    $50-band pair must produce identical whole-dollar credit, and the two-LLC-student
    Form 8863 fixture must hit the return-wide $10,000 expense cap ($2,000 tentative
    LLC credit, not $2,400) in both the Bun engine and the Z3 AST.
    """
    band: dict[tuple[int, str], dict[int, int]] = {}
    for case, got, want in zip(extra_forms["eic"], actual["eic"], expected_for("eic"), strict=True):
        if (case["mode"] != "wholeDollar" or case["qualifyingChildrenCount"] != 1
                or case["earnedIncomeCents"] not in (800_000, 802_000)
                or case["agiCents"] != case["earnedIncomeCents"]):
            continue
        if got != want:
            raise CheckError(5, f"eic phase-in band model mismatch {case}: engine {got} model {want}")
        band.setdefault((case["year"], case["status"]), {})[case["earnedIncomeCents"]] = got["creditCents"]
    if not band:
        raise CheckError(5, "eic phase-in $50-band fixtures missing from replay rows")
    for key, credits in band.items():
        if credits.get(800_000) is None or credits.get(800_000) != credits.get(802_000) or not credits[800_000] > 0:
            raise CheckError(5, f"eic phase-in $50-band credit mismatch {key}: {credits}")
    llc_cap_rows = 0
    for case, got, want in zip(extra_forms["form8863"], actual["form8863"], expected_for("form8863"), strict=True):
        if ([s["qualifiedExpensesCents"] for s in case["students"]] != [600_000, 600_000]
                or not all(s["creditType"] == "llc" for s in case["students"])):
            continue
        llc_cap_rows += 1
        if (got != want or got["llcQualifiedExpensesCents"] != 1_000_000
                or want["llcQualifiedExpensesCents"] != 1_000_000
                or got["tentativeLlcCents"] != 200_000 or want["tentativeLlcCents"] != 200_000):
            raise CheckError(5, f"form8863 return-wide LLC cap replay mismatch {case}: engine {got} model {want}")
    if llc_cap_rows == 0:
        raise CheckError(5, "form8863 two-LLC-student cap fixtures missing from replay rows")
    inv_int_rows = 0
    for case, got, want in zip(extra_forms["form8960"], actual["form8960"], expected_for("form8960"), strict=True):
        if (case["interest"] != 1_000_000 or case["investmentInterestCents"] != 400_000
                or case["dividends"] != 0 or case["capGain"] != 0 or case["scheduleE"] != 0):
            continue
        inv_int_rows += 1
        if got != want or got["niitCents"] != 22_800 or want["niitCents"] != 22_800:
            raise CheckError(5, f"form8960 investment interest replay mismatch {case}: engine {got} model {want}")
    if inv_int_rows == 0:
        raise CheckError(5, "form8960 investment interest fixtures missing from replay rows")
    cap_rows = 0
    for case, got, want in zip(extra_forms["form8960"], actual["form8960"], expected_for("form8960"), strict=True):
        if (case["interest"] != 1_000_000 or case["capGain"] != 200_000
                or case["investmentInterestExpensesCents"] != 1_500_000
                or case["investmentInterestCents"] != 1_000_000):
            continue
        cap_rows += 1
        if got != want or got["niitCents"] != 7_600 or want["niitCents"] != 7_600:
            raise CheckError(5, f"form8960 Form 4952 cap replay mismatch {case}: engine {got} model {want}")
    if cap_rows == 0:
        raise CheckError(5, "form8960 Form 4952 cap fixtures missing from replay rows")
    gate_rows = 0
    for case, got, want in zip(extra_forms["form8960"], actual["form8960"], expected_for("form8960"), strict=True):
        if (case["interest"] != 1_000_000 or case["investmentInterestExpensesCents"] != 400_000
                or case["investmentInterestCents"] != 0 or case["electItemized"]):
            continue
        gate_rows += 1
        if got != want or got["niitCents"] != 38_000 or want["niitCents"] != 38_000:
            raise CheckError(5, f"form8960 standard-deduction gate replay mismatch {case}: engine {got} model {want}")
    if gate_rows == 0:
        raise CheckError(5, "form8960 standard-deduction gate fixtures missing from replay rows")
    derived_rows = 0
    for case, got, want in zip(extra_forms["form8960"], actual["form8960"], expected_for("form8960"), strict=True):
        if not case.get("standardDeductionCents"):
            continue
        derived_rows += 1
        expected_niit = 38_000 if case["interest"] == 3_000_000 else 76_000
        if got != want or want["niitCents"] != expected_niit:
            raise CheckError(5, f"form8960 derived itemization replay mismatch {case}: engine {got} model {want}")
    if derived_rows != 4:
        raise CheckError(5, "form8960 derived itemization fixtures missing from replay rows")
    elect = {c["electionCents"]: g["investmentInterestCents"] for c, g, w in zip(extra_forms["form8960"], actual["form8960"], expected_for("form8960"), strict=True) if c.get("electionWitness") and g == w}
    if elect.get(0) != 100_000 or elect.get(1_000_000) != 400_000:
        raise CheckError(5, f"form8960 election boundary replay mismatch: {elect}")
    replay_kinds = {"neg_cap": 0, "pos_cap": 0, "rental": 0, "sec162": 0}
    for case, got, want in zip(extra_forms["form8960"], actual["form8960"], expected_for("form8960"), strict=True):
        kinds = [
            ("neg_cap", case["capGain"] < 0),
            ("pos_cap", case["capGain"] == 200_000 and case["interest"] == 1_000_000),
            ("rental", case["scheduleE"] == 400_000),
            ("sec162", case.get("section162RentalCents", 0) == 400_000),
        ]
        hit = [name for name, matched in kinds if matched]
        if not hit:
            continue
        for name in hit:
            replay_kinds[name] += 1
        if got != want or want["niitCents"] <= 0:
            raise CheckError(5, f"form8960 capital/rental replay mismatch {case}: engine {got} model {want}")
    missing = [name for name, count in replay_kinds.items() if count == 0]
    if missing:
        raise CheckError(5, f"form8960 capital/rental fixtures missing from replay rows: {missing}")
    alloc_rows = {"small": 0, "over_cap": 0, "sales": 0}
    for case, got, want in zip(extra_forms["form8960"], actual["form8960"], expected_for("form8960"), strict=True):
        if not case.get("allocableStateTaxCents"):
            continue
        kind = "small" if case["interest"] == 1_000_000 else "sales" if case.get("salesTaxCents") else "over_cap"
        alloc_rows[kind] += 1
        small_ok = want["niitCents"] == (19_000 if case["electItemized"] else 38_000)
        capped_ok = 0 < want["allocableStateTaxCents"] < case["allocableStateTaxCents"] and want["niitCents"] > 76_000
        if got != want or not {"small": small_ok, "over_cap": capped_ok, "sales": want == {**got, "allocableStateTaxCents": 0, "niitCents": 304_000}}[kind]:
            raise CheckError(5, f"form8960 allocable state tax replay mismatch {case}: engine {got} model {want}")
    if not all(alloc_rows.values()):
        raise CheckError(5, f"form8960 allocable state tax fixtures missing from replay rows: {alloc_rows}")
    assert_credit_waterfall_witnesses(extra_forms["creditWaterfall"], actual["creditWaterfall"], expected_for("creditWaterfall"))

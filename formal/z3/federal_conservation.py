"""Cross-worksheet conservation, marginal step bounds and production replay inputs."""

from z3 import BoolVal, If, Ints, IntVal, Or

from common import ROUNDING_MODES, expect_counterexample, prove
from form_8880 import SAVERS_LIMITS, form_8880_model
from form_8949_adjustments import form_8949_lot_model
from form_8959 import FORM_8959_THRESHOLDS, form_8959_model
from form_8960 import form_8960_model
from form_8962 import FORM_8962_FPL, form_8962_model
from schedule_d import schedule_d_model


def prove_lot_carry():
    loss, wash, other, taxable, cap, ordinary = Ints("loss wash other taxable cap ordinary")
    # An automatic W on an ESPP-adjusted short-term loss; the other term can have either sign.
    lot = form_8949_lot_model(0, loss - ordinary, wash, ordinary, False, 0, False)
    recognized = lot["form8949GainLossCents"]
    deferred = lot["effectiveWashSaleCents"]
    for short, long, label in ((recognized, other, "short"), (other, recognized, "long")):
        result = schedule_d_model(short, long, taxable, cap)
        residual_gain = If(result["combined"] > 0, result["combined"], 0)
        accounted = deferred + result["used"] + result["st"] + result["lt"] - residual_gain
        prove(f"8949 to Schedule D {label} wash + used + carry net of gains", [
            loss >= 0, ordinary >= 0, ordinary <= loss, wash >= 0, cap > 0,
            Or(accounted != loss - other, deferred > loss, recognized > 0),
        ])
        broken_lot = form_8949_lot_model(0, loss - ordinary, wash, 0, False, 0, False)
        b_rec = broken_lot["form8949GainLossCents"]
        b_def = broken_lot["effectiveWashSaleCents"]
        b_short, b_long = (b_rec, other) if label == "short" else (other, b_rec)
        b_res = schedule_d_model(b_short, b_long, taxable, cap)
        b_resid = If(b_res["combined"] > 0, b_res["combined"], 0)
        b_acc = b_def + b_res["used"] + b_res["st"] + b_res["lt"] - b_resid
        expect_counterexample(f"8949 to Schedule D {label} omit ESPP ordinary adjustment mutant", [
            loss >= 0, ordinary >= 0, ordinary <= loss, wash >= 0, cap > 0,
            Or(b_acc != loss - other, b_def > loss, b_rec > 0),
        ])


def prove_surtaxes(mode):
    wage, se, interest = Ints("wage se interest")
    unit = 1 if mode == "cents" else 100
    dom = [wage >= 0, se >= 0, interest >= 0]
    zero = IntVal(0)
    for status in FORM_8959_THRESHOLDS:
        med = form_8959_model(wage, zero, se, status, mode)
        # One unit of SE earnings can cross only one rounded Medicare step.
        increased = form_8959_model(wage, zero, se + unit, status, mode)
        delta = increased["additionalMedicareTaxCents"] - med["additionalMedicareTaxCents"]
        prove(f"8959 SE marginal step {status} {mode}", [*dom, delta != 0, delta != unit])
        oversized = form_8959_model(wage, zero, se + 200 * unit, status, mode)
        bad_delta = oversized["additionalMedicareTaxCents"] - med["additionalMedicareTaxCents"]
        expect_counterexample(f"8959 SE marginal step {status} {mode} 200-unit step mutant", [
            *dom, bad_delta != 0, bad_delta != unit,
        ])
        # Holding AGI fixed, reclassify wage income as interest on a wage/interest-only return.
        shift = Ints("shift")[0]
        agi = wage + interest
        before = form_8960_model(interest, zero, zero, zero, agi, status, mode)
        after = form_8960_model(interest + shift, zero, zero, zero, agi, status, mode)
        diff = after["niitBaseCents"] - before["niitBaseCents"]
        above = wage - before["thresholdCents"]
        expected = If(above <= 0, 0, If(above < shift, above, shift))
        prove(f"8960 AGI-neutral interest shift {status} {mode}", [*dom, shift >= 0, shift <= wage, diff != expected])
        after_non_neutral = form_8960_model(interest + shift, zero, zero, zero, agi + shift, status, mode)
        bad_diff = after_non_neutral["niitBaseCents"] - before["niitBaseCents"]
        expect_counterexample(f"8960 AGI-neutral interest shift {status} {mode} shifted-AGI mutant", [
            *dom, shift >= 0, shift <= wage, bad_diff != expected,
        ])


def prove_savers(mode):
    deposit, distribution, tax, contribution, agi = Ints("deposit distribution tax contribution agi")
    zero = IntVal(0)
    eligible = BoolVal(False)
    for year in (2022, 2023, 2024, 2025, 2026):
        def credit(a, b, c, d, year=year):
            return form_8880_model(a, b, eligible, c, d, eligible, agi, tax, year, "mfj", mode)

        left = credit(deposit, distribution, contribution, zero)
        right = credit(contribution, zero, deposit, distribution)
        prove(f"8880 MFJ swap invariance {year} {mode}", [
            deposit >= 0, distribution >= 0, tax >= 0, contribution >= 0,
            Or(left["creditCents"] != right["creditCents"],
               left["primaryContributionBaseCents"] != right["spouseContributionBaseCents"]),
        ])
        right_drop_dist = credit(contribution, zero, deposit, zero)
        expect_counterexample(f"8880 MFJ swap invariance {year} {mode} drop spouse distribution mutant", [
            deposit >= 0, distribution >= 0, tax >= 0, contribution >= 0,
            Or(left["creditCents"] != right_drop_dist["creditCents"],
               left["primaryContributionBaseCents"] != right_drop_dist["spouseContributionBaseCents"]),
        ])


def prove_ptc(mode):
    advance, enrollment, benchmark = Ints("advance enrollment benchmark")
    zero = IntVal(0)
    for year in (2025, 2026):
        income = IntVal(FORM_8962_FPL[year]["contiguous"][0] * 2)
        month = (enrollment, benchmark, advance)
        result = form_8962_model(year, "single", "contiguous", IntVal(1), income,
                                 zero, zero, BoolVal(False), mode, months=[month] * 12)
        balance = result["totalAptcCents"] - result["totalPtcCents"]
        net = result["netPremiumTaxCreditCents"]
        repayment = result["excessAptcRepaymentCents"]
        cap = result["repaymentCapCents"]
        forgiven = If(cap >= 0, If(balance > cap, balance - cap, 0), 0)
        prove(f"8962 twelve-month advance settlement {year} {mode}", [
            advance >= 0, enrollment >= 0, benchmark >= 0,
            Or(repayment + forgiven - net != balance, repayment < 0, net < 0,
               result["totalPtcCents"] > result["totalEnrollmentPremiumsCents"]),
        ])
        expect_counterexample(f"8962 twelve-month advance settlement {year} {mode} inverted net PTC sign mutant", [
            advance >= 0, enrollment >= 0, benchmark >= 0,
            Or(repayment + forgiven + net != balance, repayment < 0, net < 0,
               result["totalPtcCents"] > result["totalEnrollmentPremiumsCents"]),
        ])


def prove_conservation():
    prove_lot_carry()
    for mode in ROUNDING_MODES:
        prove_surtaxes(mode)
        prove_savers(mode)
        prove_ptc(mode)


def add_conservation_rows(forms, carry):
    for mode in ROUNDING_MODES:
        unit = 1 if mode == "cents" else 100
        for status, threshold in FORM_8959_THRESHOLDS.items():
            row = {"year": 2025, "status": status, "mode": mode}
            for offset in (-unit, 0, unit):
                wage = threshold + offset
                forms["form8959"].append({**row, "w2s": [{"box1WagesCents": wage, "box6MedicareWithheldCents": 0}], "seNetEarnings": 50_000})
                forms["form8960"].append({**row, "wages": wage, "interest": 50_000 - offset,
                                          "dividends": 0, "capGain": 0, "scheduleE": 0, "agi": threshold + 50_000,
                                          "investmentInterestCents": 0, "investmentInterestExpensesCents": 0, "electItemized": False})
            cap = 150_000 if status == "mfs" else 300_000
            for wash in (cap - unit, cap, cap + unit):
                forms["form8949"].append({"kind": "lot", "mode": mode, "proceedsCents": 0,
                                          "costBasisCents": 2 * cap, "washSaleDisallowedCents": wash, "esppOrdinaryIncomeCents": 0})
                for st, lt in ((wash - 2 * cap, 0), (0, wash - 2 * cap)):
                    carry.append({**row, "st": st, "lt": lt, "ti": -cap + unit, "cap": cap})
        a = {"contributionsCents": 250_000, "distributionsCents": 70_000, "ineligible": False}
        b = {"contributionsCents": 110_000, "distributionsCents": 0, "ineligible": False}
        for year in FORM_8962_FPL:
            for primary, spouse in ((a, b), (b, a)):
                forms["form8880"].append({"year": year, "mode": mode, "status": "mfj", "agi": SAVERS_LIMITS[year, "mfj"][1],
                                          "taxLimit": 55_000, "primary": primary, "spouse": spouse})
            month = {"enrollmentPremiumsCents": 60_000, "slcspCents": 80_000, "aptcCents": 90_000}
            forms["form8962"].append({"year": year, "mode": mode, "status": "single", "region": "contiguous", "familySize": 1,
                                      "agi": 2 * FORM_8962_FPL[year]["contiguous"][0], "taxExemptInt": 0,
                                      "depMagi": 0, "mfsException": False, "months": [month] * 12})

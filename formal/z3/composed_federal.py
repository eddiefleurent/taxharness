"""Compose the engine's federal settlement for covered 2026 single-filer profiles."""

from z3 import And, BoolVal, If, Implies, IntVal, Or, simplify

from common import SALT_LIMITS, _line_nonneg as line, _max0 as pos, _min2 as low, _round_nonneg as rate
from credit_waterfall import credit_waterfall_model
from form_1116 import form_1116_model
from form_6251 import AMT_PARAMS, form_6251_model
from form_8959 import form_8959_model
from form_8960 import form_8960_model
from form_8962 import form_8962_model
from obbb import obbb_model
from qdcg import qdcg_model
from schedule_a import schedule_a_model
from se import se_model

YEAR, STATUS = 2026, "single"
STANDARD, SS_CAP = 1_610_000, 18_450_000
# Wages, SE profit, interest, ordinary/Q dividends, mortgage, charity, ISO.
PROFILES = {
    "market-standard": (3_500_049, 1_000_050, 100_049, 70_050, 30_049, 1_200_000, 102_050, 0),
    "market-amt-counterexample": (3_500_049, 1_000_050, 100_049, 70_050, 30_049, 1_200_000, 102_050, 10_000_000),
    "market-itemized": (3_600_050, 900_049, 105_050, 72_049, 40_050, 2_000_000, 105_049, 0),
    "top-bracket-amt": (68_000_049, 5_000_050, 810_049, 170_050, 110_049, 2_500_000, 520_050, 38_000_000),
}


def federal_model(profile, money, mode, table, *, mutant=None, force=False):
    z = IntVal(0)
    wage, profit, interest, div, qdiv, mort, charity, iso = map(IntVal, profile)
    foreign_tax, mtc, aptc, withheld, estimate = money
    wages, interest, dividends, gains = (line(v, mode) for v in (wage, interest, div, qdiv))
    biz = line(profit, mode)
    se = se_model(biz, wage, SS_CAP, mode)
    gross = simplify(wages + interest + dividends + biz)
    agi = simplify(gross - se["deductibleHalfSeTaxCents"])
    ordinary, ltcg = ([IntVal(v) for v in table[key]] for key in ("ordinary", "ltcg"))

    standard_obbb = obbb_model(z, z, False, False, z, charity, agi, BoolVal(True), YEAR, STATUS, mode)
    std_extra = simplify(standard_obbb["totalDeductionCents"])
    sa = schedule_a_model(agi, (z, z, charity, z, mort, z), SALT_LIMITS[YEAR][0], YEAR, mode, ordinary[-1])
    item_before = simplify(sa["itemizedBeforeSection68Cents"])

    def qbi(base):
        # These profiles are either below threshold or fully phased in with
        # no business W-2/UBIA and no material-participation claim.
        if profile == PROFILES["top-bracket-amt"]:
            return z
        business_qbi = pos(biz - se["deductibleHalfSeTaxCents"])
        return low(rate(business_qbi, 5, mode), rate(pos(base - gains), 5, mode))

    q_std = simplify(qbi(agi - STANDARD - std_extra))
    q_item = simplify(qbi(agi - item_before))
    reduction = simplify(schedule_a_model(
        agi, (z, z, charity, z, mort, z), SALT_LIMITS[YEAR][0], YEAR, mode, ordinary[-1], agi - q_item,
    )["section68ReductionCents"])
    item_net = item_before - reduction
    choose_item = simplify(Or(BoolVal(force), item_net > STANDARD + std_extra))
    if mutant == "deduction":
        choose_item = simplify(Or(BoolVal(force), item_net < STANDARD + std_extra))
    ded = simplify(If(choose_item, item_net, STANDARD))
    extra = simplify(If(choose_item, z, std_extra))
    q = simplify(If(choose_item, q_item, q_std))
    taxable_raw = simplify(agi - ded - extra - q)
    taxable = pos(taxable_raw)
    regular = simplify(qdcg_model(taxable, gains, ordinary, ltcg, mode)["income"])

    # General basket with entered foreign gross equal to worldwide gross and no foreign QDCG:
    # no passive AMT carryovers or numerator adjustment, but line 18 still drops the
    # worldwide rate differential unless ordinary income is within the 24% bracket.
    f1116_qdcg = {
        "foreignQdcg": z, "worldwideNcg": gains, "l1": ltcg[0], "l2": ltcg[1],
        "exception": pos(taxable - gains) <= ordinary[3],
    }
    section68_mort = low(mort, rate(reduction * mort, item_before.as_long(), mode))
    ftc = form_1116_model(
        foreign_tax, gross, taxable_raw, regular, mode, worldwide_gross=gross, deduction=simplify(If(choose_item, z, STANDARD)), qdcg=f1116_qdcg,
        home_mortgage_interest=simplify(If(choose_item, mort - section68_mort, z)),
    )
    allowed_ftc = simplify(line(foreign_tax, mode) if mutant == "ftc-cap" else ftc["allowedCreditCents"])
    net_regular = simplify(regular - allowed_ftc)
    exemption, phaseout, tier, pct = AMT_PARAMS[YEAR, STATUS]
    amt = form_6251_model(
        iso, mtc, taxable_raw, taxable, gains, If(choose_item, -reduction, STANDARD),
        exemption, phaseout, tier, pct, ltcg, z, net_regular, z, mode, pab=z,
        amt_f1116_passive={
            "paid": foreign_tax, "foreignPassive": gross, "worldwideGross": gross, "qdcg": f1116_qdcg,
            "homeMortgageInterest": simplify(If(choose_item, mort, z)),
        },
        amt_deduction=z,
    )
    ptc = form_8962_model(YEAR, STATUS, "contiguous", IntVal(1), agi, z, z, BoolVal(False), mode,
                          annual=(IntVal(900_000), IntVal(850_000), aptc))
    net_ptc = simplify(ptc["netPremiumTaxCreditCents"])
    repayment = simplify(ptc["excessAptcRepaymentCents"])
    waterfall = credit_waterfall_model(
        net_regular, simplify(amt["tentativeMinimumTaxCents"]), repayment, z, z, z, z, z, z, line(mtc, mode),
    )
    net_tax = simplify(waterfall["federalIncomeTaxAfterCreditsCents"])
    nii = form_8960_model(interest, div, z, z, agi, STATUS, mode)
    medicare = form_8959_model(wage, rate(wages * 145, 10_000, mode), se["seNetEarningsCents"], STATUS, mode)
    niit = simplify(nii["niitCents"])
    addmed = simplify(medicare["additionalMedicareTaxCents"])
    med_wh = simplify(medicare["additionalMedicareWithheldCents"])
    se_tax = simplify(se["seTaxCents"])
    total = net_tax + se_tax + niit + addmed - (repayment if mutant == "repayment" else 0)
    payments = line(withheld, mode) + med_wh + line(estimate, mode) + (0 if mutant == "refund" else net_ptc)
    balance = payments - total
    refund, owed = pos(balance), pos(-balance if mutant != "sign" else balance)
    fields = {
        "deductibleHalfSeTaxCents": se["deductibleHalfSeTaxCents"],
        "totalIncomeCents": gross, "agiCents": agi, "deductionCents": ded,
        "obbbDeductionsCents": extra, "qbiDeductionCents": q, "netPremiumTaxCreditCents": net_ptc, "taxableIncomeCents": taxable,
        "incomeTaxCents": regular, "foreignTaxCreditCents": allowed_ftc,
        "form1116General.limitationCents": ftc["limitationCents"],
        "amtCents": amt["amtCents"], "priorYearAmtCreditUsedCents": waterfall["priorYearAmtCreditUsedCents"],
        "seTaxCents": se_tax, "niitCents": niit, "additionalMedicareTaxCents": addmed,
        "totalWithheldCents": line(withheld, mode) + med_wh,
        "estimatedPaymentsCents": line(estimate, mode), "totalPaymentsCents": payments, "totalTaxCents": total, "refundOrOwedCents": balance,
        "form8962.netPremiumTaxCreditCents": net_ptc, "form8962.excessAptcRepaymentCents": repayment,
        "scheduleA.section68ReductionCents": reduction,
    }
    law = And(
        total >= 0, payments >= 0, refund >= 0, owed >= 0, Or(refund == 0, owed == 0),
        refund - owed == balance, allowed_ftc >= 0, allowed_ftc <= regular,
        refund + regular + amt["amtCents"] + repayment + se_tax + niit + addmed
        == owed + line(withheld, mode) + med_wh + line(estimate, mode) + net_ptc
        + allowed_ftc + waterfall["priorYearAmtCreditUsedCents"],
        Implies(BoolVal(not force), ded + extra == If(item_net > STANDARD + std_extra, item_net, STANDARD + std_extra)),
    )
    return fields, simplify(law)

"""Federal worksheet kernels. Same expressions serve both proofs and engine replay."""

from z3 import And, If, Implies, IntVal, Or

from common import _line_nonneg as line, _max0 as pos, _min2 as low, _round_nonneg as rate
from qdcg import qdcg_model


def depreciation(xs, mode, broken, table):
    cost, election, prior, profit, date, mfs = xs
    cost, election, prior, profit = (line(x, mode) for x in xs[:4])
    phase = pos(cost - 400_000_000)
    pre_split = pos(250_000_000 - phase)
    cap = pre_split if broken == "no_mfs_split" else If(mfs == 1, rate(pre_split * 50, 100, mode), pre_split)
    current = low(low(cost, election), cap)
    tentative = current + prior
    bonus = If(date == 0, 0, If(date == 1, rate((cost - current) * 40, 100, mode), cost - current))
    book = cost - current - bonus
    macrs = low(book, rate(book, 5, mode))
    limit = pos(profit - bonus - macrs)
    eff_limit = low(limit, cap)
    allowed = tentative if broken is True else low(eff_limit, tentative)
    carry = tentative - allowed
    fields = dict(section179PhaseoutReductionCents=phase, section179ReducedDollarLimitCents=cap,
                  section179TentativeCents=tentative, section179AllowedCents=allowed,
                  section179CarryforwardOutCents=carry, section179BusinessIncomeLimitCents=limit,
                  bonusDepreciationCents=bonus, macrsDepreciationCents=macrs,
                  totalDepreciationCents=allowed + bonus + macrs)
    law = And(current <= cap, current <= cost, current <= election, allowed <= limit, allowed <= cap,
              cap <= pre_split,
              Implies(mfs == 0, cap == pre_split),
              Implies(mfs == 1, cap == rate(pre_split * 50, 100, mode)),
              allowed >= 0, carry >= 0, allowed + carry == prior + current,
              allowed + bonus + macrs <= cost + prior, Or(allowed == eff_limit, carry == 0),
              Implies(cost >= 650_000_000, current == 0))
    return fields, law


def home_office(xs, mode, broken, table):
    area, income = xs
    tentative = line((area if broken else low(area, IntVal(300))) * 500, mode)
    allowed = low(tentative, income)
    denied = tentative - allowed
    return dict(tentativeDeductionCents=tentative, deductionCents=allowed,
                disallowedByIncomeLimitCents=denied), And(
        allowed <= 150_000, allowed <= income, allowed >= 0, denied >= 0,
        allowed + denied == low(area * 500, IntVal(150_000)),
        Implies(income >= 150_000, denied == 0))


def actual_office(xs, mode, broken, table):
    income, tier1, operating, prior, depreciation, dep_prior, casualty = (line(x, mode) for x in xs)
    room = pos(income - tier1)
    op = operating + prior
    dep = depreciation + dep_prior
    use_op = low(op, room)
    use_dep = low(dep, room if broken else room - use_op)
    before = tier1 + use_op + use_dep
    deduction = pos(before - casualty)
    return dict(deductionCents=deduction, operatingCarryoverOutCents=op - use_op,
                depreciationCarryoverOutCents=dep - use_dep,
                disallowedByIncomeLimitCents=op + dep - use_op - use_dep), And(
        use_op + use_dep == low(room, op + dep), use_dep >= 0,
        Implies(use_dep > 0, op == use_op), deduction >= 0,
        deduction + low(before, casualty) == before)


def installment(xs, mode, broken, table):
    price, basis, mortgage, recapture, payments, previous, sale = xs
    price, basis, mortgage, recapture, payments, previous = (line(x, mode) for x in xs[:6])
    rec = low(recapture, pos(price - basis))
    adjusted = basis + rec
    gross = pos(price - adjusted)
    excess = pos(mortgage - adjusted)
    contract = pos(price - mortgage + excess)
    before = If(sale == 1, 0, previous)
    collected = payments + If(sale == 1, excess, 0)
    def recognize(paid):
        if broken:
            return IntVal(0)
        return If(contract > 0, low(gross, rate(paid * low(gross, contract), contract, mode)), 0)

    def due(paid):
        rounded = rate(paid * low(gross, contract), contract, mode)
        return If(contract == 0, 0, If(rounded >= gross, gross, rounded))
    old = recognize(before)
    cumulative = recognize(before + collected)
    recognized = pos(cumulative - old)
    deferred = pos(gross - cumulative)
    ordinary = If(sale == 1, rec, 0)
    return dict(grossProfitCents=gross, contractPriceCents=contract, ordinaryRecaptureCents=ordinary,
                recognizedInstallmentGainCents=recognized, remainingDeferredGainCents=deferred,
                totalRecognizedGainCents=ordinary + recognized), And(
        old == due(before), cumulative == due(before + collected),
        gross <= contract, recognized >= 0, deferred >= 0,
        old + recognized + deferred + rec == pos(price - basis),
        Implies(And(sale == 0, payments == 0), recognized == 0))


def exchange(xs, mode, broken, table):
    basis, fmv, cash, paid, relieved, assumed, costs, requested = (line(x, mode) for x in xs)
    boot = pos(cash + pos(relieved - assumed - paid) - costs)
    realized = fmv + cash + relieved - basis - paid - assumed - costs
    recognized = pos(realized) if broken else low(pos(realized), boot)
    gain, loss = pos(realized) - recognized, pos(-realized)
    new = basis + paid + assumed + costs + recognized - cash - relieved
    recapture = low(requested, recognized)
    return dict(netBootReceivedCents=boot, realizedGainOrLossCents=realized,
                recognizedGainCents=recognized, ordinaryRecaptureCents=recapture,
                recognizedLongTermGainCents=recognized - recapture,
                deferredGainCents=gain, deferredLossCents=loss, newBasisCents=new), And(
        recognized <= boot, recognized >= 0, recognized >= recapture,
        recognized + gain - loss == realized, new + gain - loss == fmv,
        Implies(realized <= 0, recognized == 0))


def investment(xs, mode, broken, table):
    expense, prior, requested, costs = (line(x, mode) for x in xs[:4])
    interest, ordinary_only, qualified, combined, long_term, royalties, royalty_expenses = xs[4:]
    preferential = low(combined, long_term)
    elected = low(requested, preferential + qualified)
    gross = interest + ordinary_only + royalties + combined - preferential
    total_costs = costs + royalty_expenses
    net = pos(gross + elected - total_costs)
    total = expense + prior
    allowed = total if broken else low(total, net)
    carry = total - allowed
    return dict(portfolioRoyaltiesGrossCents=royalties, portfolioRoyaltyExpensesCents=royalty_expenses,
                grossInvestmentIncomeCents=gross, electedQualifiedDividendsAndLtcgCents=elected,
                investmentExpensesCents=total_costs, netInvestmentIncomeCents=net,
                deductibleCents=allowed, carryforwardOutCents=carry), And(
        allowed >= 0, allowed <= net, carry >= 0, allowed + carry == total,
        Or(allowed == net, carry == 0), elected <= qualified + long_term,
        gross + elected <= interest + ordinary_only + royalties + qualified + combined,
        net <= pos(gross + elected - royalty_expenses))


def sibling_share(difference, net, siblings, mode, broken):
    return difference if broken else rate(difference * net, net + siblings, mode)


def _prorate(amount, num, den, mode):
    clamped = low(num, den)
    return If(Or(amount <= 0, num <= 0, den <= 0), IntVal(0), rate(amount * clamped, den, mode))


def _clamp(val, lo, hi):
    return low(hi, If(val > lo, val, lo))


def line5_worksheet_pref(qd, ncg, line1, line2, line3, line5, base, second_thr, direct, agi, ws3_ded, mode):
    pref_total = qd + ncg
    direct_qd = _prorate(direct, qd, pref_total, mode)
    qd_after = pos(qd - direct_qd)
    ncg_after = pos(ncg - direct + direct_qd)
    line15 = If(agi > 0, _prorate(ws3_ded, pref_total, agi, mode), IntVal(0))
    qd_share = _prorate(line15, qd, pref_total, mode)
    b1_qd = _clamp(qd_after - qd_share, IntVal(0), line5)
    b1_ncg = _clamp(ncg_after - line15 + qd_share, IntVal(0), line5 - b1_qd)
    b2_qd = _clamp(qd - _prorate(second_thr, qd, line1, mode), IntVal(0), line5)
    b2_ncg = _clamp(ncg - _prorate(second_thr, ncg, line1, mode), IntVal(0), line5 - b2_qd)
    b3_qd = _clamp(qd_after - _prorate(base, qd, line1, mode), IntVal(0), line5)
    ncg_num = low(ncg, pos(line1 - qd))
    b3_ncg = _clamp(ncg_after - _prorate(base, ncg_num, line1, mode), IntVal(0), line5 - b3_qd)
    zero = IntVal(0)
    qd_out = If(Or(pref_total <= 0, line5 <= 0), zero, If(line5 < line3, b1_qd, If(line2 <= second_thr, b2_qd, b3_qd)))
    ncg_out = If(Or(pref_total <= 0, line5 <= 0), zero, If(line5 < line3, b1_ncg, If(line2 <= second_thr, b2_ncg, b3_ncg)))
    return qd_out, ncg_out


def child(xs, mode, broken, table, symbolic_pref=False):
    unearned, taxable, direct, parent, siblings, regular = (line(x, mode) for x in xs[:6])
    eligible, supplied, child_qd, child_ncg, child_agi, ws3_ded, sib_qd, sib_ncg = xs[6:]
    threshold = 270_000 + pos(direct - 135_000)
    excess = pos(unearned - threshold)
    net = low(taxable, excess)
    applies = And(eligible == 1, unearned > 270_000, taxable > 0)
    active = And(applies, supplied == 1)
    if symbolic_pref:
        qd_in_net = low(child_qd, net)
        ncg_in_net = low(child_ncg, pos(net - qd_in_net))
    else:
        qd_in_net, ncg_in_net = line5_worksheet_pref(
            child_qd, child_ncg, unearned, threshold, excess, net,
            IntVal(135_000), IntVal(270_000), direct, child_agi, ws3_ded, mode,
        )
    pref_in_net = qd_in_net + ncg_in_net
    child_pref = low(taxable, child_qd + child_ncg)
    sib_pref = line(sib_qd, mode) + line(sib_ncg, mode)
    pref_on_line8 = low(parent + net + siblings, pref_in_net + sib_pref)
    child_base = taxable - net
    pref_outside = pos(low(child_base, child_pref - pref_in_net))

    def tax_with_pref(amount, pref):
        return qdcg_model(amount, pref, [IntVal(x) for x in table["ordinary"]],
                          [IntVal(x) for x in table["ltcg"]], mode)["income"]

    difference = pos(tax_with_pref(parent + net + siblings, pref_on_line8) - tax_with_pref(parent, IntVal(0)))
    pool = net + siblings
    share = If(And(active, pool > 0), sibling_share(difference, net, siblings, mode, broken), 0)
    stacked = share + If(active, tax_with_pref(child_base, pref_outside), 0)
    final = If(active, regular + pos(stacked - regular), regular)
    return dict(
        line2StandardOrItemizedBaseCents=threshold,
        line3ExcessUnearnedIncomeCents=excess,
        line5NetUnearnedIncomeCents=net,
        applies=applies,
        line13AllocableParentalTaxCents=share,
        line14ChildTaxAtChildRateBaseCents=child_base,
        line18FinalTaxCents=final,
        childQualifiedDividendsInNetUnearnedCents=qd_in_net,
        childNetCapitalGainInNetUnearnedCents=ncg_in_net,
        childPreferentialInNetUnearnedCents=pref_in_net,
    ), And(
        Implies(And(active, pool > 0), share == rate(difference * net, pool, mode)),
        Implies(Or(pool == 0, supplied == 0, eligible == 0), share == 0),
        Implies(And(active, net == 0), share == 0),
        difference >= 0, difference % (1 if mode == "cents" else 100) == 0,
        net >= 0, net <= taxable, net <= excess, net + child_base == taxable,
        qd_in_net >= 0, ncg_in_net >= 0, pref_in_net <= net, pref_on_line8 <= parent + net + siblings,
        Implies(unearned <= 270_000, net == 0), final >= regular,
        Implies(active, final >= stacked), Implies(supplied == 0, final == regular))


def household(xs, mode, broken, table):
    a, b, qa, qb, withholding, fa = (line(x, mode) for x in xs)
    def subject(wages):
        return If(wages >= 280_000, wages, 0)
    medicare = subject(a) + subject(b)
    social = low(subject(a), IntVal(17_610_000)) + low(subject(b), IntVal(17_610_000))
    if broken is True:
        social = low(medicare, IntVal(17_610_000))
    qfa = qa if broken == "uncapped_exempt_quarter" else low(qa, fa)
    qfb = low(qb, b)
    if broken == "per_employee_futa":
        unemployment = If(qfa >= 100_000, low(fa, IntVal(700_000)), 0) + If(qfb >= 100_000, low(b, IntVal(700_000)), 0)
    else:
        unemployment = If(qfa + qfb >= 100_000, low(fa, IntVal(700_000)) + low(b, IntVal(700_000)), 0)
    ss = rate(social * 124, 1000, mode)
    med = rate(medicare * 29, 1000, mode)
    ui = rate(unemployment * 60, 10000, mode)
    total = ss + med + ui + withholding
    return dict(ssTaxableWagesCents=social, medicareTaxableWagesCents=medicare,
                futaTaxableWagesCents=unemployment, socialSecurityTaxCents=ss,
                medicareTaxCents=med, futaTaxCents=ui, totalTaxCents=total, netTaxCents=total), And(
        social <= medicare, social <= 35_220_000, unemployment <= 1_400_000,
        Implies(And(a >= 17_610_000, b >= 17_610_000), social == 35_220_000),
        Implies(low(qa, fa) + low(qb, b) < 100_000, unemployment == 0),
        Implies(low(qa, fa) + low(qb, b) >= 100_000, unemployment == low(fa, IntVal(700_000)) + low(b, IntVal(700_000))),
        Implies(And(low(qa, fa) + low(qb, b) >= 100_000, fa >= 700_000, b >= 700_000), unemployment == 1_400_000),
        Implies(And(fa == 0, qb < 100_000), unemployment == 0),
        Implies(And(a < 280_000, b < 280_000), social + medicare == 0),
        total >= withholding)

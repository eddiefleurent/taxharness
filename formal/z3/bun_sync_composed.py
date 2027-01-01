"""Run composed federal proofs, then replay concrete witnesses in the live engine."""

import json
import shutil
import subprocess
from pathlib import Path

from z3 import And, If, Int, IntVal, Not, Or, simplify, substitute

from anchors import AnchorDrift, check_snippets
from common import (
    CheckError, ROOT, ROUNDING_MODES, _line_nonneg as line, _round_nonneg as rate,
    _max0 as pos, concrete_values, expect_counterexample, prove, read,
)
from composed_federal import PROFILES, SS_CAP, STATUS, YEAR, federal_model

# Paid foreign tax, unused AMT credit, advance subsidy, withholding, estimates.
WITNESSES = (
    (0, 0, 0, 0, 0),
    (50_049, 30_050, 100_049, 550_050, 40_049),
    (100_050, 850_049, 850_000, 0, 0),
    (100_050, 0, 850_000, 45_000_050, 50_049),
    (40_000_000, 0, 850_000, 0, 0),
)


def draft(profile, money, mode, force):
    wages, profit, interest, ordinary, qualified, mortgage, gifts, iso = profile
    ftc, mtc, aptc, withheld, estimates = money
    # Medicare withholding is chosen in the active rounding mode so
    # external wage records contain no unintended additional withholding.
    medicare_wh = simplify(rate(line(IntVal(wages), mode) * 145, 10_000, mode)).as_long()
    gross = simplify(sum(line(IntVal(v), mode) for v in (wages, profit, interest, ordinary))).as_long()
    return {
        "taxYear": YEAR, "filingStatus": STATUS, "state": "none", "roundingMode": mode,
        "w2s": [{
            "id": "w", "employer": "Synthetic", "owner": "primary", "box1WagesCents": wages,
            "box2FedWithheldCents": withheld, "box3SsWagesCents": min(wages, SS_CAP),
            "box5MedicareWagesCents": wages, "box6MedicareWithheldCents": medicare_wh,
        }],
        "form1099Ints": [{"id": "i", "payer": "Synthetic", "box1InterestCents": interest}],
        "form1099Divs": [{
            "id": "d", "payer": "Synthetic", "box1aOrdinaryDividendsCents": ordinary,
            "box1bQualifiedDividendsCents": qualified,
        }],
        "scheduleCNetProfitCents": profit, "qbiMaterialParticipation": False,
        "scheduleA": {"mortgageInterestCents": mortgage, "charitableCashCents": gifts},
        "electItemized": force, "isoBargainElementCents": iso, "priorYearAmtCreditCents": mtc,
        "foreignGeneralIncomeCents": gross, "foreignGeneralTaxPaidCents": ftc,
        "fedEstimatedPaymentsCents": estimates,
        "form8962": {"familySize": 1, "annual": {
            "enrollmentPremiumsCents": 900_000, "slcspCents": 850_000, "aptcCents": aptc,
        }},
    }


GIFT_ANNUITIES = ((5_000_000, 2_000_049, 2_000_000), (3_000_050, 100_000, 4_000_000), (1_000_000, 0, 600_000))


def gift_annuity_rows(mode):
    fmv, basis, value = Int("cga_fmv"), Int("cga_basis"), Int("cga_value")
    capped = If(value < fmv, value, fmv)
    lined_fmv, lined_basis, lined_capped = (line(v, mode) for v in (fmv, basis, capped))
    gain = pos(lined_capped - rate(lined_basis * lined_capped, lined_fmv, mode))
    prove(f"composed gift annuity {mode} gain is non-negative and bounded by the annuity value", [
        fmv >= 100, basis >= 0, value >= 0, basis <= fmv, Not(And(gain >= 0, gain <= lined_capped)),
    ])
    rows = []
    for index, (transfer, adjusted, annuity) in enumerate(GIFT_ANNUITIES):
        expected = simplify(substitute(gain, (fmv, IntVal(transfer)), (basis, IntVal(adjusted)), (value, IntVal(annuity))))
        base = {"taxYear": YEAR, "filingStatus": STATUS, "state": "none", "roundingMode": mode}
        gift = {"charitableGiftAnnuity": {
            "propertyType": "appreciated_property", "transferFmvCents": transfer,
            "adjustedBasisCents": adjusted, "annuityPresentValueCents": annuity,
        }}
        rows.append(dict(
            name=f"gift annuity gain {mode} {index}", input={**base, "scheduleA": gift}, baselineInput=base,
            expected={"federal.totalIncomeCents": expected.as_long()},
        ))
    return rows


def check_composed_anchors():
    snippets = {
        "src/tax/oil-gas-fixed-point.ts": [
            "const taxableBeforeQbiCents = sumSafeCents([adj.agiCents, -ded.deductionCents, -ded.obbbDeductionsCents]);",
            "const taxableIncomeBeforeFloorCents = sumSafeCents([taxableBeforeQbiCents, -ded.qbiDeductionCents]);",
        ],
        "src/tax/core-engine.ts": [
            "const taxAfterForeignCreditCents = sumSafeCents([regularTaxAfterForeignCreditCents, amtCents, excessAptcRepaymentCents]);",
            "const refundOrOwedCents = totalPaymentsCents - totalTaxCents;",
        ],
        "src/tax/deduction-selection.ts": [
            "const standardPathCents = sumSafeCents([standardDeductionCents, standardCharityCents]);",
            "itemizedDeductionsCents > standardPathCents;",
            "regularMortgageInterestCents: scaleItemizedInterestForSection68(",
        ],
        "src/tax/form-6251.ts": [
            "sumSafeCents([inputs.saltCappedCents, inputs.otherTaxesCents ?? 0, -(inputs.section68ReductionCents ?? 0)]);",
            'amtForm1116MortgageInterestCents: inputs.deductionUsed === "standard" ? 0 : (inputs.form1116Itemized?.mortgageInterestCents ?? 0),',
            "const amtCents = Math.max(0, sumSafeCents([tentativeMinimumTaxCents, -inputs.taxAfterForeignCreditCents]));",
        ],
    }
    try:
        check_snippets(snippets, {path: read(path) for path in snippets})
    except AnchorDrift as exc:
        raise CheckError(3, str(exc)) from exc


def prove_composed_federal(tables):
    check_composed_anchors()
    table = next(t for t in tables if t["year"] == YEAR and t["status"] == STATUS)
    rows = []
    for mode in ROUNDING_MODES:
        rows.extend(gift_annuity_rows(mode))
        mode_rows = []
        for name, profile in PROFILES.items():
            xs = [Int(f"settlement_{i}") for i in range(5)]
            bounds = (100_000_000, 100_000_000, 850_000, 100_000_000, 100_000_000)
            domain = [And(x >= 0, x <= cap) for x, cap in zip(xs, bounds)]
            label = f"composed federal {name} {mode}"
            fields, law = federal_model(profile, xs, mode, table)
            prove(label, [*domain, Not(law)])
            forced, forced_law = federal_model(profile, xs, mode, table, force=True)
            prove(f"{label} elected itemizing", [*domain, Not(forced_law)])
            if name == "market-amt-counterexample":
                expect_counterexample(f"{label}: automatic choice need not minimize total tax", [
                    *domain, *(x == 0 for x in xs),
                    forced["taxableIncomeCents"] > fields["taxableIncomeCents"],
                    forced["totalTaxCents"] < fields["totalTaxCents"],
                ])
            candidates = Or(*(And(*(x == v for x, v in zip(xs, w))) for w in WITNESSES))
            mutants = ("sign", "deduction", "repayment", "ftc-cap") + (("refund",) if name.startswith("market") else ())
            for mutant in mutants:
                _, broken = federal_model(profile, xs, mode, table, mutant=mutant)
                expect_counterexample(f"{label}: {mutant}", [*domain, candidates, Not(broken)])
            for idx, money in enumerate(WITNESSES):
                for force in (False, True):
                    fields, _ = federal_model(profile, list(map(IntVal, money)), mode, table, force=force)
                    expected = {f"federal.{k}": v for k, v in concrete_values(fields).items()}
                    mode_rows.append(expected)
                    rows.append(dict(name=f"{label} {idx} force={force}", input=draft(profile, money, mode, force), expected=expected))
        for path in (
            "amtCents", "foreignTaxCreditCents", "priorYearAmtCreditUsedCents", "qbiDeductionCents",
            "obbbDeductionsCents", "seTaxCents", "niitCents", "additionalMedicareTaxCents",
            "scheduleA.section68ReductionCents", "netPremiumTaxCreditCents", "form8962.excessAptcRepaymentCents",
        ):
            if not any(record[f"federal.{path}"] > 0 for record in mode_rows):
                raise CheckError(3, f"{mode} composed fixtures do not activate {path}")
        balances = [record["federal.refundOrOwedCents"] for record in mode_rows]
        if not min(balances) < 0 < max(balances):
            raise CheckError(3, f"{mode} composed fixtures must include both refund and owed outcomes")
    bun = shutil.which("bun") or str(Path.home() / ".bun" / "bin" / "bun")
    script = Path(__file__).with_name("bun_sync_composed.js")
    result = subprocess.run([bun, str(script)], input=json.dumps(rows), cwd=ROOT, capture_output=True, text=True, timeout=60)
    if result.returncode or result.stdout.strip() != str(len(rows)):
        raise CheckError(3, f"composed federal Bun replay: {result.stderr or result.stdout}")
    print(f"sync: {len(rows)} composed settlement rows")
